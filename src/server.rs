// 主服务 HTTP 路由、静态资源协商缓存与请求边界（与旧 src/http/*.mjs 契约一致）。
use crate::app::{App, AppError};
use crate::http_core::{
    parse_json_body, read_http_request, write_response, HttpRequest, ReadReqError, Response,
};
use crate::util::{base64url_nopad, http_date, sha256, unix_ms};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

#[derive(Clone)]
pub(crate) struct StaticEntry {
    mtime_ns: u128,
    size: u64,
    etag: String,
    content_type: String,
    last_modified: String,
    body: Vec<u8>,
}

pub struct StaticCache {
    pub(crate) map: Mutex<HashMap<String, StaticEntry>>,
}

impl StaticCache {
    pub fn new() -> StaticCache {
        StaticCache {
            map: Mutex::new(HashMap::new()),
        }
    }
}

fn rel_is_allowed(rel: &str, ext: &str) -> bool {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.contains("..")
        || rel.contains('\\')
        || !rel.ends_with(ext)
    {
        return false;
    }
    rel.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '/' | '-'))
}

fn resolve_static(public_dir: &Path, pathname: &str) -> Option<PathBuf> {
    if pathname == "/" || pathname == "/index.html" {
        return Some(public_dir.join("index.html"));
    }
    if pathname == "/style.css" {
        return Some(public_dir.join("style.css"));
    }
    if let Some(rel) = pathname.strip_prefix("/shared/") {
        if !rel_is_allowed(rel, ".mjs") {
            return None;
        }
        return Some(public_dir.join("shared").join(rel));
    }
    if let Some(rel) = pathname.strip_prefix("/js/") {
        if !rel_is_allowed(rel, ".js") {
            return None;
        }
        return Some(public_dir.join("js").join(rel));
    }
    None
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn etag_matches(header: Option<&String>, etag: &str) -> bool {
    let Some(header) = header else {
        return false;
    };
    let weak = format!("W/{}", etag);
    header.split(',').any(|raw| {
        let tag = raw.trim();
        tag == "*" || tag == etag || tag == weak
    })
}

fn try_serve_static(app: &App, req: &HttpRequest) -> Option<Response> {
    let fp = resolve_static(&app.cfg.public_dir, &req.path)?;
    let meta = fs::metadata(&fp).ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.len();
    let modified = meta.modified().unwrap_or(UNIX_EPOCH);
    let mtime_ns = modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let key = fp.to_string_lossy().to_string();
    let cached: Option<StaticEntry> = {
        let map = app.static_cache.map.lock().ok()?;
        map.get(&key)
            .filter(|e| e.mtime_ns == mtime_ns && e.size == size)
            .cloned()
    };
    let entry = match cached {
        Some(e) => e,
        None => {
            let body = fs::read(&fp).ok()?;
            let digest = sha256(&body);
            let b64 = base64url_nopad(&digest);
            let etag = format!("\"{}\"", &b64[..16.min(b64.len())]);
            let entry = StaticEntry {
                mtime_ns,
                size,
                etag,
                content_type: mime_for(&fp).to_string(),
                last_modified: http_date(modified),
                body,
            };
            if let Ok(mut map) = app.static_cache.map.lock() {
                map.insert(key, entry.clone());
            }
            entry
        }
    };
    let base_headers = vec![
        ("Content-Type".to_string(), entry.content_type.clone()),
        ("Cache-Control".to_string(), "no-cache".to_string()),
        ("ETag".to_string(), entry.etag.clone()),
        ("Last-Modified".to_string(), entry.last_modified.clone()),
        ("X-Content-Type-Options".to_string(), "nosniff".to_string()),
    ];
    if etag_matches(req.headers.get("if-none-match"), &entry.etag) {
        return Some(Response {
            status: 304,
            headers: base_headers,
            body: Vec::new(),
            include_body: false,
        });
    }
    let is_head = req.method == "HEAD";
    let mut headers = base_headers;
    headers.push(("Content-Length".to_string(), entry.body.len().to_string()));
    Some(Response {
        status: 200,
        headers,
        body: entry.body,
        include_body: !is_head,
    })
}

fn parse_json_ok(req: &HttpRequest) -> Result<Value, AppError> {
    match parse_json_body(req) {
        Ok(v) => Ok(v),
        Err(e) => Err(AppError::new(400, e.message())),
    }
}

fn route(app: &App, req: &HttpRequest) -> Response {
    let is_head = req.method == "HEAD";
    match req.method.as_str() {
        "GET" | "HEAD" => match req.path.as_str() {
            "/health" => Response::json(200, &json!({"ok": true, "ts": unix_ms()}), is_head),
            "/api/metrics" => Response::json(200, &app.get_metrics(), is_head),
            "/api/storage" => {
                let storage = app.get_storage();
                Response::json(
                    200,
                    &json!({"ok": true, "ts": unix_ms(), "storage": storage}),
                    is_head,
                )
            }
            _ => {
                if let Some(resp) = try_serve_static(app, req) {
                    resp
                } else {
                    Response::json(
                        404,
                        &json!({"ok": false, "error": "not found"}),
                        is_head,
                    )
                }
            }
        },
        "POST" => {
            let cross_site = req
                .headers
                .get("sec-fetch-site")
                .map(|v| v.trim().eq_ignore_ascii_case("cross-site"))
                .unwrap_or(false);
            if cross_site {
                return Response::json(
                    403,
                    &json!({"ok": false, "error": "禁止跨站写入"}),
                    false,
                );
            }
            let result: Result<Value, AppError> = match req.path.as_str() {
                "/api/notices/ignore" => parse_json_ok(req)
                    .and_then(|body| app.ignore_notice(body.get("id"))),
                "/api/notices/restore" => {
                    // 恢复接口不要求请求体：非法/过大 JSON 直接忽略
                    let _ = parse_json_body(req);
                    app.restore_notices()
                }
                "/api/docker/hide" => parse_json_ok(req)
                    .and_then(|body| app.hide_docker(body.get("name"))),
                "/api/docker/unhide" => {
                    parse_json_ok(req).and_then(|body| app.unhide_docker(&body))
                }
                _ => {
                    return Response::json(
                        404,
                        &json!({"ok": false, "error": "not found"}),
                        false,
                    )
                }
            };
            match result {
                Ok(v) => Response::json(200, &v, false),
                Err(e) => Response::json(
                    e.status,
                    &json!({"ok": false, "error": e.message}),
                    false,
                ),
            }
        }
        _ => Response::json_with_allow(
            405,
            &json!({"ok": false, "error": "method not allowed"}),
            is_head,
        ),
    }
}

pub fn handle_connection(app: Arc<App>, mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let req = match read_http_request(&mut stream) {
        Ok(r) => r,
        Err(ReadReqError::TooLarge) => {
            let resp = Response::json(400, &json!({"ok": false, "error": "请求头过大"}), false);
            let _ = write_response(&mut stream, &resp);
            return;
        }
        Err(_) => return,
    };
    let resp = route(&app, &req);
    let _ = write_response(&mut stream, &resp);
    let _ = stream.shutdown(std::net::Shutdown::Both);
}


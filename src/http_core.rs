// 内置 HTTP/1.1 服务端解析与响应输出（原始 TcpStream / UnixStream 通用）。
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, Read, Write};

pub const MAX_JSON_BODY_BYTES: usize = 4096;

#[derive(Debug)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    /// 请求体（最多保留前 8192 字节）
    pub body: Vec<u8>,
}

#[derive(Debug)]
pub enum ReadReqError {
    Incomplete,
    TooLarge,
    Io,
}

impl From<io::Error> for ReadReqError {
    fn from(_e: io::Error) -> Self {
        ReadReqError::Io
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

pub fn read_http_request<R: Read>(reader: &mut R) -> Result<HttpRequest, ReadReqError> {
    let mut buf: Vec<u8> = Vec::with_capacity(2048);
    let mut tmp = [0u8; 4096];
    let header_end;
    loop {
        if let Some(pos) = find_header_end(&buf) {
            header_end = pos;
            break;
        }
        if buf.len() > 65536 {
            return Err(ReadReqError::TooLarge);
        }
        let n = reader.read(&mut tmp)?;
        if n == 0 {
            return Err(ReadReqError::Incomplete);
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    if method.is_empty() {
        return Err(ReadReqError::Incomplete);
    }
    let mut headers: HashMap<String, String> = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key.is_empty() {
                continue;
            }
            headers
                .entry(key)
                .and_modify(|old| {
                    old.push_str(", ");
                    old.push_str(&val);
                })
                .or_insert(val);
        }
    }
    let content_length = headers
        .get("content-length")
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let existing_body = &buf[header_end + 4..];
    let mut body: Vec<u8> = Vec::new();
    let keep = MAX_JSON_BODY_BYTES + 4096;
    body.extend_from_slice(&existing_body[..existing_body.len().min(keep)]);
    let mut received = existing_body.len();
    // 排空剩余请求体（避免客户端收到 RST）；最多读取 8MB，超出后停止
    let cap_drain: usize = 8 * 1024 * 1024;
    while received < content_length && received < cap_drain {
        let want = (content_length - received).min(tmp.len());
        let n = reader.read(&mut tmp[..want])?;
        if n == 0 {
            break;
        }
        if body.len() < keep {
            let room = keep - body.len();
            body.extend_from_slice(&tmp[..n.min(room)]);
        }
        received += n;
    }
    // 目标路径：去掉协议/域名与查询串（与原 URL(req.url, "http://localhost").pathname 一致）
    let mut target_path = target.clone();
    if let Some(rest) = target_path.strip_prefix("http://").or_else(|| target_path.strip_prefix("https://")) {
        if let Some(idx) = rest.find('/') {
            target_path = rest[idx..].to_string();
        } else {
            target_path = "/".to_string();
        }
    }
    let path = target_path
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();
    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub include_body: bool,
}

impl Response {
    pub fn json(status: u16, value: &Value, is_head: bool) -> Response {
        let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        Response {
            status,
            headers: vec![
                (
                    "Content-Type".to_string(),
                    "application/json; charset=utf-8".to_string(),
                ),
                ("Cache-Control".to_string(), "no-store".to_string()),
                ("X-Content-Type-Options".to_string(), "nosniff".to_string()),
            ],
            body,
            include_body: !is_head,
        }
    }

    pub fn json_with_allow(status: u16, value: &Value, is_head: bool) -> Response {
        let mut r = Response::json(status, value, is_head);
        r.headers
            .push(("Allow".to_string(), "GET, HEAD, POST".to_string()));
        r
    }
}

pub fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        304 => "Not Modified",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

pub fn write_response<W: Write>(writer: &mut W, resp: &Response) -> io::Result<()> {
    let mut out = Vec::with_capacity(resp.body.len() + 256);
    out.extend_from_slice(
        format!("HTTP/1.1 {} {}\r\n", resp.status, status_text(resp.status)).as_bytes(),
    );
    let mut has_len = false;
    let mut has_conn = false;
    for (k, v) in &resp.headers {
        if k.eq_ignore_ascii_case("content-length") {
            has_len = true;
        }
        if k.eq_ignore_ascii_case("connection") {
            has_conn = true;
        }
        out.extend_from_slice(format!("{}: {}\r\n", k, v).as_bytes());
    }
    if !has_len && resp.status != 304 {
        out.extend_from_slice(format!("Content-Length: {}\r\n", resp.body.len()).as_bytes());
    }
    if !has_conn {
        out.extend_from_slice(b"Connection: close\r\n");
    }
    out.extend_from_slice(b"\r\n");
    if resp.include_body {
        out.extend_from_slice(&resp.body);
    }
    writer.write_all(&out)?;
    writer.flush()
}

#[derive(Debug)]
pub enum BodyParseError {
    TooLarge,
    InvalidJson,
}

impl BodyParseError {
    pub fn message(&self) -> &'static str {
        match self {
            BodyParseError::TooLarge => "请求体过大",
            BodyParseError::InvalidJson => "请求体不是合法 JSON",
        }
    }
}

/// 与旧 readJsonBody 一致：上限 4096 字节；空/空白体按 {}；非法 JSON 报错。
pub fn parse_json_body(req: &HttpRequest) -> Result<Value, BodyParseError> {
    if req.body.len() > MAX_JSON_BODY_BYTES {
        return Err(BodyParseError::TooLarge);
    }
    let text = String::from_utf8_lossy(&req.body);
    if text.trim().is_empty() {
        return Ok(Value::Object(serde_json::Map::new()));
    }
    serde_json::from_str::<Value>(&text).map_err(|_| BodyParseError::InvalidJson)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_simple_request_and_body() {
        let raw = b"POST /api/docker/hide?a=1 HTTP/1.1\r\nHost: x\r\nContent-Length: 16\r\nSec-Fetch-Site: same-origin\r\n\r\n{\"name\":\"redis\"}";
        let mut cursor = std::io::Cursor::new(&raw[..]);
        let req = read_http_request(&mut cursor).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/api/docker/hide");
        assert_eq!(req.headers.get("sec-fetch-site").map(|s| s.as_str()), Some("same-origin"));
        let v = parse_json_body(&req).unwrap();
        assert_eq!(v["name"], "redis");
    }
}

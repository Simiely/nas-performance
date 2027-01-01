// Tools Center 工具列表 / 版本读取（与旧 src/adapters/tools-center.mjs 一致）。
use crate::config::Config;
use crate::http_client::http_get_url;
use crate::util::{encode_uri_component, get, str_of, str_or, str_or_empty, truthy, truthy_opt};
use serde_json::{json, Map, Value};

fn fetch_json(url: &str, timeout_ms: u64) -> Option<Value> {
    let resp = http_get_url(url, timeout_ms, 8 * 1024 * 1024).ok()?;
    if !(200..300).contains(&resp.status) {
        return None;
    }
    serde_json::from_slice(&resp.body).ok()
}

fn unavailable() -> Value {
    json!({
        "available": false,
        "total": 0,
        "running": 0,
        "healthy": 0,
        "items": [],
        "error": "无法读取 Tools Center 工具列表",
    })
}

pub fn collect_tools(cfg: &Config) -> Value {
    let j = fetch_json(&cfg.tc_api_url, 1600);
    let j = match j {
        Some(v) if matches!(get(&v, "ok"), Some(Value::Bool(true))) => v,
        _ => return unavailable(),
    };
    let tools = match get(&j, "tools").and_then(|v| v.as_array()) {
        Some(a) => a.clone(),
        None => return unavailable(),
    };
    let mut items: Vec<Value> = Vec::new();
    for t in tools {
        if !t.is_object() {
            continue;
        }
        let status_obj = t.get("status");
        let status = {
            let s = status_obj.and_then(|s| s.get("status"));
            if truthy_opt(s) {
                str_of(s.unwrap())
            } else {
                "unknown".to_string()
            }
        };
        let health = {
            let h = status_obj.and_then(|s| s.get("health"));
            if truthy_opt(h) {
                str_of(h.unwrap())
            } else {
                "unknown".to_string()
            }
        };
        let id_val = t.get("id").cloned().unwrap_or(Value::Null);
        let id_str = str_or_empty(t.get("id"));
        let name = if truthy_opt(t.get("name")) {
            str_or(t.get("name"), "")
        } else {
            id_str.clone()
        };
        let desc = str_or_empty(t.get("desc"));
        let ty = if truthy_opt(t.get("type")) {
            str_or(t.get("type"), "")
        } else {
            "unknown".to_string()
        };
        let paused = status_obj
            .and_then(|s| s.get("paused"))
            .map(truthy)
            .unwrap_or(false);
        let port = match t.get("port") {
            Some(v) if truthy(v) => v.clone(),
            _ => Value::Null,
        };
        let valid = !matches!(t.get("valid"), Some(Value::Bool(false)));
        let url = if ty == "link" {
            str_or_empty(t.get("url"))
        } else {
            format!("/tool/{}/", encode_uri_component(&id_str))
        };
        let online = status == "running" || status == "static";
        let mut obj = Map::new();
        obj.insert("id".to_string(), id_val);
        obj.insert("name".to_string(), json!(name));
        obj.insert("desc".to_string(), json!(desc));
        obj.insert("type".to_string(), json!(ty));
        obj.insert("status".to_string(), json!(status));
        obj.insert("health".to_string(), json!(health));
        obj.insert("online".to_string(), json!(online));
        obj.insert("paused".to_string(), json!(paused));
        obj.insert("port".to_string(), port);
        obj.insert("valid".to_string(), json!(valid));
        obj.insert("url".to_string(), json!(url));
        items.push(Value::Object(obj));
    }
    let total = items.len();
    let running = items
        .iter()
        .filter(|t| {
            t.get("status").and_then(|v| v.as_str()) == Some("running")
                && !matches!(t.get("paused"), Some(Value::Bool(true)))
        })
        .count();
    let online = items
        .iter()
        .filter(|t| {
            matches!(t.get("online"), Some(Value::Bool(true)))
                && !matches!(t.get("paused"), Some(Value::Bool(true)))
        })
        .count();
    let healthy = items
        .iter()
        .filter(|t| t.get("health").and_then(|v| v.as_str()) == Some("ok"))
        .count();
    json!({
        "available": true,
        "total": total,
        "running": running,
        "online": online,
        "healthy": healthy,
        "items": items,
    })
}

pub fn fetch_tc_version(cfg: &Config) -> Option<Value> {
    fetch_json(&cfg.tc_version_url, 1600)
}

/// tcVersion: ver && ver.version ? ver.version : null
pub fn tc_version_value(ver: Option<&Value>) -> Value {
    match ver.and_then(|v| v.get("version")) {
        Some(v) if truthy(v) => v.clone(),
        _ => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tc_version_extract() {
        assert_eq!(tc_version_value(Some(&json!({"version":"0.19.0"}))), json!("0.19.0"));
        assert_eq!(tc_version_value(Some(&json!({"version":""}))), Value::Null);
        assert_eq!(tc_version_value(None), Value::Null);
    }
}

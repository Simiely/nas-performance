// 外挂硬盘领域逻辑：容量标签与归一化（与旧 src/domain/storage.mjs 一致）。
use crate::util::{get, js_number_opt, js_round, jsn, str_or, str_or_empty};
use serde_json::{json, Map, Value};

pub fn format_disk_label(total_bytes: f64, key: &str) -> String {
    let bytes = if total_bytes.is_finite() { total_bytes } else { 0.0 };
    if bytes >= 1e12 {
        format!("{}T 外挂硬盘", js_round(bytes / 1e12) as i64)
    } else if bytes >= 1e9 {
        format!("{}G 外挂硬盘", js_round(bytes / 1e9) as i64)
    } else if key == "host" {
        "外挂硬盘".to_string()
    } else {
        format!("{} 外挂硬盘", key)
    }
}

fn sanitize_key(raw: &str) -> String {
    let replaced: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if replaced.is_empty() {
        "disk".to_string()
    } else {
        replaced
    }
}

pub fn normalize_host_disk(disk: &Value) -> Value {
    let is_obj = disk.is_object();
    let ok = is_obj && !matches!(get(disk, "ok"), Some(Value::Bool(false)));
    let key_raw = str_or(get(disk, "key"), "disk");
    let key = sanitize_key(&key_raw);
    let num_or_zero = |field: &str| -> f64 {
        let n = js_number_opt(get(disk, field));
        match n {
            Some(v) if v.is_finite() => v.max(0.0),
            _ => 0.0,
        }
    };
    let total = num_or_zero("totalBytes");
    let used = num_or_zero("usedBytes");
    let free = num_or_zero("freeBytes");
    let pct = js_number_opt(get(disk, "usagePct"))
        .map(|p| p.clamp(0.0, 100.0))
        .unwrap_or(0.0);
    let label = format_disk_label(total, &key);
    let path = str_or_empty(get(disk, "path"));
    let mut obj = Map::new();
    obj.insert("key".to_string(), json!(key));
    obj.insert("label".to_string(), json!(label));
    obj.insert("path".to_string(), json!(path));
    obj.insert("ok".to_string(), json!(ok));
    obj.insert("totalBytes".to_string(), json!(if ok { jsn(total) } else { json!(0) }));
    obj.insert("usedBytes".to_string(), json!(if ok { jsn(used) } else { json!(0) }));
    obj.insert("freeBytes".to_string(), json!(if ok { jsn(free) } else { json!(0) }));
    obj.insert("usagePct".to_string(), json!(if ok { jsn(pct) } else { json!(0) }));
    if !ok {
        let err = str_or(get(disk, "error"), "外挂硬盘不可读");
        obj.insert("error".to_string(), json!(err));
    }
    Value::Object(obj)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_and_normalize() {
        assert_eq!(format_disk_label(16e12, "usb2"), "16T 外挂硬盘");
        assert_eq!(format_disk_label(4e12, "usb1"), "4T 外挂硬盘");
        assert_eq!(format_disk_label(0.0, "host"), "外挂硬盘");
        let ok = normalize_host_disk(&json!({
            "key": "usb2", "totalBytes": 16e12, "usedBytes": 8e12, "freeBytes": 8e12,
            "usagePct": 50, "path": "/mnt/usb2"
        }));
        assert_eq!(ok["label"], "16T 外挂硬盘");
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["usagePct"], 50);
        assert!(ok.get("error").is_none());
        let bad = normalize_host_disk(&json!({"key":"usb1","ok":false,"error":"未挂载"}));
        assert_eq!(bad["ok"], false);
        assert_eq!(bad["error"], "未挂载");
        assert_eq!(bad["totalBytes"], 0);
        assert_eq!(bad["label"], "usb1 外挂硬盘");
    }
}

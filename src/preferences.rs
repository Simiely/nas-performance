// 提醒忽略 / 容器隐藏：校验与数据文件持久化（与旧 src/domain/preferences.mjs、src/adapters/preferences-store.mjs 一致）。
use crate::config::Config;
use crate::util::{str_or_empty};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

pub const MAX_IGNORED_NOTICES: usize = 200;
pub const MAX_HIDDEN_CONTAINERS: usize = 200;

pub fn is_valid_notice_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 160
        && b.iter().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-')
        })
}

pub fn is_valid_container_name(name: &str) -> bool {
    let b = name.as_bytes();
    if b.is_empty() || b.len() > 128 {
        return false;
    }
    if !b[0].is_ascii_alphanumeric() {
        return false;
    }
    b[1..].iter().all(|c| {
        c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-')
    })
}

pub fn sanitize_ids(values: Vec<String>, max: usize, validator: fn(&str) -> bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in values {
        if out.len() >= max {
            break;
        }
        if validator(&v) && !out.iter().any(|x| x == &v) {
            out.push(v);
        }
    }
    out
}

fn read_string_array(file: &Path, key: &str, max: usize, validator: fn(&str) -> bool) -> Vec<String> {
    let text = match fs::read_to_string(file) {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    let parsed: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr: Vec<String> = if let Some(a) = parsed.as_array() {
        a.iter()
            .filter_map(|x| x.as_str().map(|s| s.to_string()))
            .collect()
    } else if let Some(a) = parsed.get(key).and_then(|v| v.as_array()) {
        a.iter()
            .filter_map(|x| x.as_str().map(|s| s.to_string()))
            .collect()
    } else {
        return Vec::new();
    };
    sanitize_ids(arr, max, validator)
}

fn write_string_array(file: &Path, data_dir: &Path, key: &str, values: &[String]) -> std::io::Result<()> {
    fs::create_dir_all(data_dir)?;
    let mut obj = serde_json::Map::new();
    obj.insert("version".to_string(), json!(1));
    obj.insert(
        key.to_string(),
        Value::Array(values.iter().map(|v| json!(v)).collect()),
    );
    let text = serde_json::to_string_pretty(&Value::Object(obj))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let tmp = format!("{}.tmp-{}", file.to_string_lossy(), std::process::id());
    fs::write(&tmp, text)?;
    fs::rename(&tmp, file)?;
    Ok(())
}

pub fn read_ignored_notice_ids(cfg: &Config) -> Vec<String> {
    read_string_array(&cfg.ignored_notices_path, "ids", MAX_IGNORED_NOTICES, is_valid_notice_id)
}

pub fn write_ignored_notice_ids(cfg: &Config, ids: &[String]) -> std::io::Result<Vec<String>> {
    let clean = sanitize_ids(ids.to_vec(), MAX_IGNORED_NOTICES, is_valid_notice_id);
    write_string_array(&cfg.ignored_notices_path, &cfg.data_dir, "ids", &clean)?;
    Ok(clean)
}

pub fn read_hidden_container_names(cfg: &Config) -> Vec<String> {
    read_string_array(
        &cfg.hidden_containers_path,
        "names",
        MAX_HIDDEN_CONTAINERS,
        is_valid_container_name,
    )
}

pub fn write_hidden_container_names(cfg: &Config, names: &[String]) -> std::io::Result<Vec<String>> {
    let clean = sanitize_ids(names.to_vec(), MAX_HIDDEN_CONTAINERS, is_valid_container_name);
    write_string_array(&cfg.hidden_containers_path, &cfg.data_dir, "names", &clean)?;
    Ok(clean)
}

pub fn raw_id_of(value: Option<&Value>) -> String {
    str_or_empty(value).trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validators() {
        assert!(is_valid_notice_id("cpu:high"));
        assert!(!is_valid_notice_id("../bad"));
        assert!(!is_valid_notice_id("bad id!"));
        assert!(!is_valid_notice_id(""));
        assert!(is_valid_container_name("tools-center"));
        assert!(!is_valid_container_name("-bad"));
        assert!(!is_valid_container_name(""));
        let many: Vec<String> = (0..210).map(|i| format!("n{}", i)).collect();
        assert_eq!(sanitize_ids(many, MAX_IGNORED_NOTICES, is_valid_notice_id).len(), 200);
        let dedup = sanitize_ids(
            vec!["a".into(), "a".into(), "bad id".into(), "b".into()],
            MAX_IGNORED_NOTICES,
            is_valid_notice_id,
        );
        assert_eq!(dedup, vec!["a", "b"]);
    }
}

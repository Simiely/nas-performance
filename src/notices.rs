// 「值得注意」提醒策略（与旧 src/domain/health-policy.mjs 一致）。
use crate::util::{js_number_opt, js_round, str_or, str_or_empty, truthy, truthy_opt};
use serde_json::{json, Value};
use std::collections::HashSet;

pub const THRESHOLD_CPU_WARN: f64 = 90.0;
pub const THRESHOLD_CPU_CRITICAL: f64 = 95.0;
pub const THRESHOLD_MEMORY_WARN: f64 = 90.0;
pub const THRESHOLD_MEMORY_CRITICAL: f64 = 95.0;
pub const THRESHOLD_THERMAL_WARN: f64 = 70.0;
pub const THRESHOLD_THERMAL_CRITICAL: f64 = 85.0;
pub const THRESHOLD_STORAGE_WARN: f64 = 90.0;
pub const THRESHOLD_STORAGE_CRITICAL: f64 = 95.0;

pub fn severity_rank(s: &str) -> i32 {
    match s {
        "critical" => 0,
        "warning" => 1,
        "info" => 2,
        _ => 9,
    }
}

pub fn format_bytes_short(n: f64) -> String {
    let v0 = n;
    if !v0.is_finite() {
        return "--".to_string();
    }
    if v0.abs() < 1024.0 {
        return format!("{} B", js_round(v0) as i64);
    }
    let units = ["KB", "MB", "GB", "TB", "PB"];
    let mut v = v0;
    let mut i: i32 = -1;
    loop {
        v /= 1024.0;
        i += 1;
        if !(v.abs() >= 1024.0 && i < (units.len() as i32 - 1)) {
            break;
        }
    }
    let digits = if v.abs() >= 100.0 {
        0
    } else if v.abs() >= 10.0 {
        1
    } else {
        2
    };
    format!("{:.*} {}", digits, v, units[i as usize])
}

struct Collector {
    list: Vec<Value>,
    seen: HashSet<String>,
}

impl Collector {
    fn new() -> Collector {
        Collector {
            list: Vec::new(),
            seen: HashSet::new(),
        }
    }

    fn add(&mut self, id: &str, severity: &str, category: &str, title: &str, detail: &str) {
        if id.is_empty() || self.seen.contains(id) {
            return;
        }
        self.seen.insert(id.to_string());
        self.list.push(json!({
            "id": id,
            "severity": severity,
            "category": category,
            "title": title,
            "detail": detail,
        }));
    }
}

fn field_str<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|o| o.get(key))
}

fn is_false(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Bool(false)))
}

pub fn build_notices(
    cpu: &Value,
    memory: &Value,
    storage: &Value,
    network: &Value,
    thermal: &Value,
    tools: &Value,
    docker: &Value,
    hidden_containers: &[String],
) -> Vec<Value> {
    let mut c = Collector::new();
    let hidden: HashSet<&str> = hidden_containers.iter().map(|s| s.as_str()).collect();

    if is_false(docker.get("available")) {
        c.add(
            "docker:unavailable",
            "warning",
            "docker",
            "Docker 数据不可用",
            &str_or(field_str(docker, "error"), "无法读取 Docker 容器列表"),
        );
    }
    let containers: Vec<Value> = docker
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut stats_failed: Vec<(String, String)> = Vec::new();
    for item in &containers {
        if !item.is_object() {
            continue;
        }
        let name = if truthy_opt(item.get("name")) {
            str_or(item.get("name"), "")
        } else if truthy_opt(item.get("id")) {
            str_or(item.get("id"), "")
        } else {
            "未知容器".to_string()
        };
        if hidden.contains(name.as_str()) {
            continue;
        }
        let state = str_or_empty(item.get("state"));
        let health = str_or_empty(item.get("health"));
        match state.as_str() {
            "running" => {
                if health == "unhealthy" {
                    c.add(
                        &format!("docker:unhealthy:{}", name),
                        "critical",
                        "docker",
                        &format!("容器健康异常：{}", name),
                        &str_or(item.get("status"), "健康检查未通过"),
                    );
                }
                if is_false(item.get("statsAvailable")) {
                    stats_failed.push((
                        name.clone(),
                        str_or(item.get("statsError"), "无法读取资源统计"),
                    ));
                }
            }
            "restarting" => {
                c.add(
                    &format!("docker:restarting:{}", name),
                    "critical",
                    "docker",
                    &format!("容器反复重启：{}", name),
                    &str_or(item.get("status"), "restarting"),
                );
            }
            "paused" => {
                c.add(
                    &format!("docker:paused:{}", name),
                    "warning",
                    "docker",
                    &format!("容器已暂停：{}", name),
                    &str_or(item.get("status"), "paused"),
                );
            }
            "exited" | "dead" => {
                c.add(
                    &format!("docker:stopped:{}", name),
                    "info",
                    "docker",
                    &format!("容器已停止：{}", name),
                    &if truthy_opt(item.get("status")) {
                        str_or(item.get("status"), "")
                    } else {
                        state.clone()
                    },
                );
            }
            _ => {}
        }
    }
    if !stats_failed.is_empty() {
        let names = stats_failed
            .iter()
            .take(3)
            .map(|(n, _)| n.as_str())
            .collect::<Vec<_>>()
            .join("、");
        let more = if stats_failed.len() > 3 {
            format!(" 等 {} 个", stats_failed.len())
        } else {
            String::new()
        };
        c.add(
            "docker:stats",
            "warning",
            "docker",
            "部分容器资源统计失败",
            &format!("{}{}：{}", names, more, stats_failed[0].1),
        );
    }

    if is_false(tools.get("available")) {
        c.add(
            "tools:unavailable",
            "warning",
            "tools",
            "Tools Center 工具状态不可用",
            &str_or(field_str(tools, "error"), "无法读取工具列表"),
        );
    }
    if is_false(network.get("available")) {
        let detail = if truthy_opt(network.get("error")) {
            str_or(network.get("error"), "")
        } else if truthy_opt(network.get("note")) {
            str_or(network.get("note"), "")
        } else {
            "WAN 采集器未连接".to_string()
        };
        c.add(
            "wan:unavailable",
            "warning",
            "network",
            "WAN 流量不可用",
            &detail,
        );
    }

    if truthy_opt(thermal.get("available")) {
        if let Some(t) = js_number_opt(thermal.get("maxCelsius")) {
            if t.is_finite() && t >= THRESHOLD_THERMAL_WARN {
                let top_name = thermal
                    .get("sensors")
                    .and_then(|s| s.as_array())
                    .map(|arr| {
                        let mut sorted: Vec<&Value> = arr.iter().collect();
                        sorted.sort_by(|a, b| {
                            let av = js_number_opt(a.get("celsius")).unwrap_or(f64::NEG_INFINITY);
                            let bv = js_number_opt(b.get("celsius")).unwrap_or(f64::NEG_INFINITY);
                            bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
                        });
                        sorted
                            .first()
                            .and_then(|x| x.get("name"))
                            .filter(|n| truthy(n))
                            .map(|n| crate::util::str_of(n))
                    })
                    .unwrap_or(None);
                let critical = t >= THRESHOLD_THERMAL_CRITICAL;
                let detail = match top_name {
                    Some(n) if !n.is_empty() => format!("最高 {:.1}°C（{}）", t, n),
                    _ => format!("最高 {:.1}°C", t),
                };
                c.add(
                    "thermal:high",
                    if critical { "critical" } else { "warning" },
                    "temperature",
                    if critical { "温度告警" } else { "温度偏高" },
                    &detail,
                );
            }
        }
    }

    if let Some(mem_pct) = js_number_opt(memory.get("usagePct")) {
        if mem_pct.is_finite() && mem_pct >= THRESHOLD_MEMORY_WARN {
            let critical = mem_pct >= THRESHOLD_MEMORY_CRITICAL;
            c.add(
                "memory:high",
                if critical { "critical" } else { "warning" },
                "memory",
                if critical {
                    "内存即将耗尽"
                } else {
                    "内存使用率偏高"
                },
                &format!("当前使用率 {:.1}%", mem_pct),
            );
        }
    }
    if let Some(cpu_pct) = js_number_opt(cpu.get("usagePct")) {
        if cpu_pct.is_finite() && cpu_pct >= THRESHOLD_CPU_WARN {
            let critical = cpu_pct >= THRESHOLD_CPU_CRITICAL;
            c.add(
                "cpu:high",
                if critical { "critical" } else { "warning" },
                "cpu",
                if critical {
                    "CPU 使用率告警"
                } else {
                    "CPU 使用率偏高"
                },
                &format!("当前使用率 {:.1}%", cpu_pct),
            );
        }
    }

    if let Some(storage_arr) = storage.as_array() {
        for st in storage_arr {
            if !truthy(st) {
                continue;
            }
            let key_raw = if truthy_opt(st.get("key")) {
                str_or(st.get("key"), "")
            } else if truthy_opt(st.get("label")) {
                str_or(st.get("label"), "")
            } else {
                "storage".to_string()
            };
            let key: String = key_raw
                .chars()
                .map(|ch| {
                    if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '-') {
                        ch
                    } else {
                        '_'
                    }
                })
                .collect();
            let label = if truthy_opt(st.get("label")) {
                str_or(st.get("label"), "")
            } else {
                key.clone()
            };
            if is_false(st.get("ok")) {
                c.add(
                    &format!("storage:unavailable:{}", key),
                    "warning",
                    "storage",
                    &format!("硬盘挂载异常：{}", label),
                    &str_or(st.get("error"), "无法读取挂载点容量"),
                );
                continue;
            }
            let pct = match js_number_opt(st.get("usagePct")) {
                Some(p) if p.is_finite() => p,
                _ => continue,
            };
            if pct < THRESHOLD_STORAGE_WARN {
                continue;
            }
            let critical = pct >= THRESHOLD_STORAGE_CRITICAL;
            let free = js_number_opt(st.get("freeBytes")).unwrap_or(f64::NAN);
            c.add(
                &format!("storage:high:{}", key),
                if critical { "critical" } else { "warning" },
                "storage",
                &format!("存储空间不足：{}", label),
                &format!(
                    "使用率 {:.1}%，剩余 {}",
                    pct,
                    format_bytes_short(free)
                ),
            );
        }
    }

    c.list.sort_by(|a, b| {
        let sa = a.get("severity").and_then(|v| v.as_str()).unwrap_or("");
        let sb = b.get("severity").and_then(|v| v.as_str()).unwrap_or("");
        let rank = severity_rank(sa).cmp(&severity_rank(sb));
        if rank != std::cmp::Ordering::Equal {
            return rank;
        }
        let ta = a.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let tb = b.get("title").and_then(|v| v.as_str()).unwrap_or("");
        ta.cmp(tb)
    });
    c.list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thresholds_and_sorting() {
        let list = build_notices(
            &json!({"usagePct": 96}),
            &json!({"usagePct": 91}),
            &json!([{"key":"usb2","label":"16T 外挂硬盘","ok":true,"usagePct":96,"freeBytes":1e12}]),
            &json!({"available": false, "error": "WAN 采集器未连接"}),
            &json!({"available": true, "maxCelsius": 86, "sensors": [{"name":"cpu","celsius":86}]}),
            &json!({"available": true}),
            &json!({"available": true, "items": [
                {"name":"bad","state":"running","health":"unhealthy","status":"unhealthy"},
                {"name":"hidden","state":"exited","status":"exited"}
            ]}),
            &["hidden".to_string()],
        );
        let mut ids: Vec<String> = list
            .iter()
            .map(|n| n["id"].as_str().unwrap().to_string())
            .collect();
        ids.sort();
        let mut expected = vec![
            "cpu:high",
            "docker:unhealthy:bad",
            "memory:high",
            "storage:high:usb2",
            "thermal:high",
            "wan:unavailable",
        ];
        expected.sort();
        assert_eq!(ids, expected);
        let ranks: Vec<i32> = list
            .iter()
            .map(|n| severity_rank(n["severity"].as_str().unwrap()))
            .collect();
        let mut sorted_ranks = ranks.clone();
        sorted_ranks.sort();
        assert_eq!(ranks, sorted_ranks);
        let cpu = list.iter().find(|n| n["id"] == "cpu:high").unwrap();
        assert_eq!(cpu["severity"], "critical");
        let mem = list.iter().find(|n| n["id"] == "memory:high").unwrap();
        assert_eq!(mem["severity"], "warning");
        assert!(!list.iter().any(|n| n["id"].as_str().unwrap().contains("hidden")));

        let below = build_notices(
            &json!({"usagePct": 89}),
            &json!({"usagePct": 89}),
            &json!([{"key":"usb","ok":true,"usagePct":89,"freeBytes":1}]),
            &json!({}),
            &json!({"available": true, "maxCelsius": 69, "sensors": []}),
            &json!({}),
            &json!({"available": true, "items": []}),
            &[],
        );
        assert!(below.is_empty());
    }

    #[test]
    fn bytes_short_format() {
        assert_eq!(format_bytes_short(1024.0), "1.00 KB");
        assert_eq!(format_bytes_short(0.0), "0 B");
        assert_eq!(format_bytes_short(f64::NAN), "--");
    }
}

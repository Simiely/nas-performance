// Docker 只读代理采集（与旧 src/adapters/docker-proxy.mjs 一致）。
use crate::config::Config;
use crate::http_client::{http_get_url, HttpErrKind};
use crate::util::{
    encode_uri_component, js_number_opt, js_round, opt_jsn, round1, str_of, str_or_empty, truthy,
    truthy_opt, unix_ms,
};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone, Default)]
pub struct DockerPrev {
    pub at: i64,
    pub cpu_total: Option<f64>,
    pub sys_cpu: Option<f64>,
    pub rx: Option<f64>,
    pub tx: Option<f64>,
}

pub fn docker_health_from_status(status: &str) -> Option<String> {
    let s = status.to_ascii_lowercase();
    if s.contains("(unhealthy)") {
        return Some("unhealthy".to_string());
    }
    if s.contains("(health: starting)") {
        return Some("starting".to_string());
    }
    if s.contains("(healthy)") {
        return Some("healthy".to_string());
    }
    None
}

pub fn format_docker_image(image: &str) -> String {
    if image.starts_with("sha256:") {
        return image.chars().skip(7).take(12).collect();
    }
    if let Some(at) = image.find('@') {
        if at > 0 {
            return image[..at].to_string();
        }
    }
    image.to_string()
}

fn nested_cpu_field(stats: &Value, section: &str, field: &str) -> Option<f64> {
    let cur = stats.get(section).filter(|v| truthy(v));
    let cur = cur?;
    let usage = cur.get("cpu_usage").filter(|v| truthy(v))?;
    js_number_opt(usage.get(field))
}

fn section_sys_field(stats: &Value, section: &str) -> Option<f64> {
    let cur = stats.get(section).filter(|v| truthy(v))?;
    js_number_opt(cur.get("system_cpu_usage"))
}

pub fn calc_container_cpu(stats: &Value, prev: Option<&DockerPrev>) -> Option<f64> {
    let cur_total = nested_cpu_field(stats, "cpu_stats", "total_usage");
    let cur_sys = section_sys_field(stats, "cpu_stats");
    let mut cpu_delta: Option<f64> = None;
    let mut sys_delta: Option<f64> = None;
    if let Some(p) = prev {
        if let (Some(pt), Some(ps)) = (p.cpu_total, p.sys_cpu) {
            if pt.is_finite() && ps.is_finite() {
                cpu_delta = cur_total.map(|c| c - pt);
                sys_delta = cur_sys.map(|c| c - ps);
            }
        }
    }
    let fallback = match (cpu_delta, sys_delta) {
        (Some(cd), Some(sd)) => !cd.is_finite() || !sd.is_finite() || sd <= 0.0,
        _ => true,
    };
    if fallback {
        let pre_total = nested_cpu_field(stats, "precpu_stats", "total_usage");
        let pre_sys = section_sys_field(stats, "precpu_stats");
        cpu_delta = match (cur_total, pre_total) {
            (Some(c), Some(p)) => Some(c - p),
            _ => None,
        };
        sys_delta = match (cur_sys, pre_sys) {
            (Some(c), Some(p)) => Some(c - p),
            _ => None,
        };
    }
    let (cd, sd) = (cpu_delta?, sys_delta?);
    if !cd.is_finite() || !sd.is_finite() || cd < 0.0 || sd <= 0.0 {
        return None;
    }
    Some(((cd / sd) * 100.0).clamp(0.0, 100.0))
}

pub struct MemCalc {
    pub used: f64,
    pub limit: Option<f64>,
    pub pct: Option<f64>,
}

pub fn calc_container_memory(stats: &Value) -> Option<MemCalc> {
    let m = stats.get("memory_stats").filter(|v| truthy(v))?;
    let usage = js_number_opt(m.get("usage")).filter(|v| v.is_finite())?;
    let st = m.get("stats").filter(|v| truthy(v));
    let mut cache_bytes: Option<f64> = None;
    if let Some(st) = st {
        for key in ["total_inactive_file", "inactive_file", "cache"] {
            if let Some(v) = js_number_opt(st.get(key)) {
                if v.is_finite() {
                    cache_bytes = Some(v);
                    break;
                }
            }
        }
    }
    let cache = cache_bytes.unwrap_or(0.0);
    let used = (usage - cache).max(0.0);
    let limit = js_number_opt(m.get("limit"))
        .filter(|v| v.is_finite() && *v > 0.0 && *v < 1e15);
    let pct = limit.map(|l| ((used / l) * 100.0).clamp(0.0, 100.0));
    Some(MemCalc { used, limit, pct })
}

pub fn calc_container_network(stats: &Value) -> (Option<f64>, Option<f64>) {
    let nets = match stats.get("networks").filter(|v| truthy(v)) {
        Some(v) => v,
        None => return (None, None),
    };
    let values: Vec<&Value> = if let Some(arr) = nets.as_array() {
        arr.iter().collect()
    } else if let Some(obj) = nets.as_object() {
        obj.values().collect()
    } else {
        return (None, None);
    };
    let mut rx = 0.0;
    let mut tx = 0.0;
    let mut seen = false;
    for n in values {
        let r = js_number_opt(n.get("rx_bytes"));
        let t = js_number_opt(n.get("tx_bytes"));
        if r.is_some() || t.is_some() {
            seen = true;
        }
        if let Some(r) = r {
            rx += r;
        }
        if let Some(t) = t {
            tx += t;
        }
    }
    if seen {
        (Some(rx), Some(tx))
    } else {
        (None, None)
    }
}

#[derive(Debug, Clone)]
struct DockerItem {
    id: String,
    name: String,
    image: String,
    state: String,
    status: String,
    health: Option<String>,
    stats_available: bool,
    cpu_pct: Option<f64>,
    mem_bytes: Option<f64>,
    mem_limit_bytes: Option<f64>,
    mem_pct: Option<f64>,
    net_rx: Option<f64>,
    net_tx: Option<f64>,
    net_rx_ps: Option<f64>,
    net_tx_ps: Option<f64>,
    stats_error: Option<String>,
}

impl DockerItem {
    fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("id".to_string(), json!(self.id));
        m.insert("name".to_string(), json!(self.name));
        m.insert("image".to_string(), json!(self.image));
        m.insert("state".to_string(), json!(self.state));
        m.insert("status".to_string(), json!(self.status));
        m.insert(
            "health".to_string(),
            self.health.clone().map(Value::String).unwrap_or(Value::Null),
        );
        m.insert("statsAvailable".to_string(), json!(self.stats_available));
        m.insert("cpuPct".to_string(), opt_jsn(self.cpu_pct));
        m.insert("memBytes".to_string(), opt_jsn(self.mem_bytes));
        m.insert("memLimitBytes".to_string(), opt_jsn(self.mem_limit_bytes));
        m.insert("memPct".to_string(), opt_jsn(self.mem_pct));
        m.insert("netRxBytes".to_string(), opt_jsn(self.net_rx));
        m.insert("netTxBytes".to_string(), opt_jsn(self.net_tx));
        m.insert("netRxBytesPerSec".to_string(), opt_jsn(self.net_rx_ps));
        m.insert("netTxBytesPerSec".to_string(), opt_jsn(self.net_tx_ps));
        if let Some(e) = &self.stats_error {
            m.insert("statsError".to_string(), json!(e));
        }
        Value::Object(m)
    }
}

fn docker_rank(c: &DockerItem) -> i32 {
    if c.state == "running" {
        return match c.health.as_deref() {
            Some("unhealthy") => 0,
            Some("starting") => 1,
            _ => 3,
        };
    }
    match c.state.as_str() {
        "restarting" => 2,
        "paused" => 4,
        "exited" | "dead" => 5,
        _ => 6,
    }
}

fn sort_docker_items(items: &mut [DockerItem]) {
    items.sort_by(|a, b| {
        docker_rank(a)
            .cmp(&docker_rank(b))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
}

fn fetch_docker_json(cfg: &Config, pathname: &str, timeout_ms: u64) -> Result<Value, String> {
    let url = format!("{}{}", cfg.docker_proxy_url, pathname);
    let resp = match http_get_url(&url, timeout_ms, 16 * 1024 * 1024) {
        Ok(r) => r,
        Err(e) => {
            return Err(match e.kind {
                HttpErrKind::Timeout => "Docker 代理请求超时".to_string(),
                HttpErrKind::Dns => {
                    "未找到 docker-proxy 服务（请确认只读代理已添加并与 Tools Center 处于同一 compose 网络）"
                        .to_string()
                }
                HttpErrKind::Refused => "Docker 只读代理未启动或端口不可达".to_string(),
                _ => {
                    if e.message.is_empty() {
                        "无法连接 Docker 只读代理".to_string()
                    } else {
                        format!("无法连接 Docker 只读代理：{}", e.message)
                    }
                }
            });
        }
    };
    if resp.status == 403 {
        return Err("只读代理拒绝访问（需 CONTAINERS=1 且 POST=0）".to_string());
    }
    if !(200..300).contains(&resp.status) {
        return Err(format!("Docker 代理返回 HTTP {}", resp.status));
    }
    serde_json::from_slice(&resp.body)
        .map_err(|e| format!("无法连接 Docker 只读代理：{}", e))
}

fn docker_unavailable(error: String) -> Value {
    json!({
        "available": false,
        "source": "docker-socket-proxy",
        "error": error,
        "total": 0,
        "running": 0,
        "healthy": 0,
        "unhealthy": 0,
        "pending": 0,
        "stopped": 0,
        "items": [],
    })
}

pub fn collect_docker(cfg: &Config, prev_map: &Mutex<HashMap<String, DockerPrev>>) -> Value {
    if cfg.docker_proxy_url.is_empty() {
        return docker_unavailable("未配置 Docker 只读代理（DOCKER_PROXY_URL=off）".to_string());
    }
    let list = match fetch_docker_json(cfg, "/containers/json?all=1", 1800) {
        Ok(v) => v,
        Err(e) => return docker_unavailable(e),
    };
    let containers = match list.as_array() {
        Some(a) => a,
        None => return docker_unavailable("无法读取 Docker 容器列表".to_string()),
    };
    let now = unix_ms();
    let mut items: Vec<DockerItem> = Vec::new();
    for c in containers {
        if !c.is_object() {
            continue;
        }
        let id_raw = if truthy_opt(c.get("Id")) {
            str_of(c.get("Id").unwrap())
        } else if truthy_opt(c.get("ID")) {
            str_of(c.get("ID").unwrap())
        } else {
            String::new()
        };
        let id: String = id_raw.chars().take(12).collect();
        let raw_name = match c.get("Names") {
            Some(Value::Array(arr)) if !arr.is_empty() => str_of(&arr[0]),
            Some(Value::Array(_)) | None | Some(Value::Null) => id.clone(),
            Some(v) if truthy(v) => str_of(v),
            _ => id.clone(),
        };
        let stripped = raw_name.trim_start_matches('/').to_string();
        let name = if stripped.is_empty() { id.clone() } else { stripped };
        let image = format_docker_image(&str_or_empty(c.get("Image")));
        let state = if truthy_opt(c.get("State")) {
            str_of(c.get("State").unwrap()).to_lowercase()
        } else {
            "unknown".to_string()
        };
        let status = str_or_empty(c.get("Status"));
        let health = docker_health_from_status(&status);
        items.push(DockerItem {
            id: id.clone(),
            name,
            image,
            state,
            status,
            health,
            stats_available: false,
            cpu_pct: None,
            mem_bytes: None,
            mem_limit_bytes: None,
            mem_pct: None,
            net_rx: None,
            net_tx: None,
            net_rx_ps: None,
            net_tx_ps: None,
            stats_error: None,
        });
    }

    let running: Vec<(usize, String)> = items
        .iter()
        .enumerate()
        .filter(|(_, c)| c.state == "running")
        .map(|(i, c)| (i, c.id.clone()))
        .collect();

    let results: Mutex<Vec<(usize, Result<Value, String>)>> = Mutex::new(Vec::new());
    let next_idx = AtomicUsize::new(0);
    if !running.is_empty() {
        let workers = 4usize.min(running.len());
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let wi = next_idx.fetch_add(1, Ordering::SeqCst);
                    if wi >= running.len() {
                        break;
                    }
                    let (idx, id) = &running[wi];
                    let path = format!(
                        "/containers/{}/stats?stream=false&one-shot=1",
                        encode_uri_component(id)
                    );
                    let r = fetch_docker_json(cfg, &path, 3000);
                    results.lock().unwrap().push((*idx, r));
                });
            }
        });
    }
    let mut results = results.into_inner().unwrap();
    results.sort_by_key(|(i, _)| *i);
    let mut pm = prev_map.lock().unwrap();
    for (idx, result) in results {
        match result {
            Err(e) => {
                let item = &mut items[idx];
                item.stats_error = Some(if e.is_empty() {
                    "性能采样失败".to_string()
                } else {
                    e
                });
            }
            Ok(data) => {
                let item = &mut items[idx];
                item.stats_available = true;
                let prev = pm.get(&item.id).cloned();
                item.cpu_pct = calc_container_cpu(&data, prev.as_ref()).map(round1);
                if let Some(mem) = calc_container_memory(&data) {
                    item.mem_bytes = Some(mem.used);
                    item.mem_limit_bytes = mem.limit;
                    item.mem_pct = mem.pct.map(round1);
                }
                let (rx, tx) = calc_container_network(&data);
                item.net_rx = rx;
                item.net_tx = tx;
                if let (Some(p), Some(rxv), Some(txv)) = (prev.as_ref(), rx, tx) {
                    if now > p.at {
                        let dt = (now - p.at) as f64 / 1000.0;
                        if dt >= 0.2 {
                            item.net_rx_ps = Some(js_round(
                                ((rxv - p.rx.unwrap_or(0.0)) / dt).max(0.0),
                            ));
                            item.net_tx_ps = Some(js_round(
                                ((txv - p.tx.unwrap_or(0.0)) / dt).max(0.0),
                            ));
                        }
                    }
                }
                let cpu_stats = data
                    .get("cpu_stats")
                    .filter(|v| truthy(v))
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let cur_cpu_total = cpu_stats
                    .get("cpu_usage")
                    .filter(|v| truthy(v))
                    .and_then(|u| js_number_opt(u.get("total_usage")));
                let cur_sys = js_number_opt(cpu_stats.get("system_cpu_usage"));
                let fallback_prev = prev.as_ref();
                pm.insert(
                    item.id.clone(),
                    DockerPrev {
                        at: now,
                        cpu_total: cur_cpu_total.or(fallback_prev.and_then(|p| p.cpu_total)),
                        sys_cpu: cur_sys.or(fallback_prev.and_then(|p| p.sys_cpu)),
                        rx: rx.or(fallback_prev.and_then(|p| p.rx)),
                        tx: tx.or(fallback_prev.and_then(|p| p.tx)),
                    },
                );
            }
        }
    }
    let all_ids: HashSet<&str> = items.iter().map(|i| i.id.as_str()).collect();
    pm.retain(|id, _| all_ids.contains(id.as_str()));
    drop(pm);

    sort_docker_items(&mut items);
    let total = items.len();
    let running_count = items.iter().filter(|c| c.state == "running").count();
    let unhealthy = items
        .iter()
        .filter(|c| c.state == "running" && c.health.as_deref() == Some("unhealthy"))
        .count();
    let pending = items
        .iter()
        .filter(|c| c.state == "running" && c.health.as_deref() == Some("starting"))
        .count();
    let healthy = items
        .iter()
        .filter(|c| {
            c.state == "running"
                && c.health.as_deref() != Some("unhealthy")
                && c.health.as_deref() != Some("starting")
        })
        .count();
    let item_values: Vec<Value> = items.iter().map(|i| i.to_value()).collect();
    json!({
        "available": true,
        "source": "docker-socket-proxy",
        "total": total,
        "running": running_count,
        "healthy": healthy,
        "unhealthy": unhealthy,
        "pending": pending,
        "stopped": total - running_count,
        "items": item_values,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_and_image_helpers() {
        assert_eq!(docker_health_from_status("Up 2 hours (unhealthy)"), Some("unhealthy".to_string()));
        assert_eq!(docker_health_from_status("Up 5s (health: starting)"), Some("starting".to_string()));
        assert_eq!(docker_health_from_status("Up 2 hours (healthy)"), Some("healthy".to_string()));
        assert_eq!(docker_health_from_status("Up 2 hours"), None);
        assert_eq!(format_docker_image("sha256:0123456789abcdef"), "0123456789ab");
        assert_eq!(format_docker_image("ghcr.io/a/b:1@sha256:xyz"), "ghcr.io/a/b:1");
        assert_eq!(format_docker_image("nginx:1.27"), "nginx:1.27");
    }

    #[test]
    fn cpu_memory_network_calc() {
        let stats = json!({
            "cpu_stats": {"cpu_usage": {"total_usage": 200}, "system_cpu_usage": 1000},
            "precpu_stats": {"cpu_usage": {"total_usage": 100}, "system_cpu_usage": 500},
            "memory_stats": {"usage": 300, "limit": 1000, "stats": {"total_inactive_file": 50}},
            "networks": {"eth0": {"rx_bytes": 10, "tx_bytes": 20}, "eth1": {"rx_bytes": 5, "tx_bytes": 6}}
        });
        let cpu = calc_container_cpu(&stats, None).unwrap();
        assert!((cpu - 20.0).abs() < 1e-9);
        let mem = calc_container_memory(&stats).unwrap();
        assert_eq!(mem.used, 250.0);
        assert_eq!(mem.limit, Some(1000.0));
        assert!((mem.pct.unwrap() - 25.0).abs() < 1e-9);
        let (rx, tx) = calc_container_network(&stats);
        assert_eq!(rx, Some(15.0));
        assert_eq!(tx, Some(26.0));
        let empty = json!({});
        assert_eq!(calc_container_cpu(&empty, None), None);
        assert!(calc_container_memory(&empty).is_none());
        assert_eq!(calc_container_network(&empty), (None, None));
    }
}

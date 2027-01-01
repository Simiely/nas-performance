// host 网络 sidecar 客户端（/net 与 /disks，经 Unix socket）。
use crate::config::Config;
use crate::http_client::{unix_http_get, HttpErr, HttpErrKind};
use crate::storage::normalize_host_disk;
use crate::util::{js_number_opt, jsn, str_of, str_or_empty, truthy_opt};
use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct SidecarErr {
    pub message: String,
    pub code: Option<&'static str>,
}

impl SidecarErr {
    fn from_http(e: HttpErr) -> SidecarErr {
        match e.kind {
            HttpErrKind::Timeout => SidecarErr {
                message: "timeout".to_string(),
                code: None,
            },
            HttpErrKind::NotFound => SidecarErr {
                message: "connect ENOENT".to_string(),
                code: Some("ENOENT"),
            },
            HttpErrKind::Refused => SidecarErr {
                message: "connect ECONNREFUSED".to_string(),
                code: Some("ECONNREFUSED"),
            },
            HttpErrKind::TooLarge => SidecarErr {
                message: "采集器响应过大".to_string(),
                code: None,
            },
            _ => SidecarErr {
                message: e.message,
                code: None,
            },
        }
    }
}

pub fn fetch_host_socket(cfg: &Config, req_path: &str) -> Result<Value, SidecarErr> {
    let resp = unix_http_get(&cfg.host_net_socket, req_path, 1500, 65536)
        .map_err(SidecarErr::from_http)?;
    let parsed: Option<Value> = serde_json::from_slice(&resp.body).ok();
    let failed = resp.status != 200
        || parsed.is_none()
        || matches!(parsed.as_ref().and_then(|p| p.get("ok")), Some(Value::Bool(false)))
        || matches!(
            parsed.as_ref().and_then(|p| p.get("available")),
            Some(Value::Bool(false))
        );
    if failed {
        let message = parsed
            .as_ref()
            .and_then(|p| p.get("error"))
            .filter(|e| truthy_opt(Some(e)))
            .map(str_of)
            .unwrap_or_else(|| "采集器返回异常".to_string());
        return Err(SidecarErr {
            message,
            code: None,
        });
    }
    Ok(parsed.unwrap())
}

pub fn host_net_error_message(e: &SidecarErr) -> String {
    if e.message == "timeout" {
        return "WAN 采集器响应超时".to_string();
    }
    if matches!(e.code, Some("ENOENT") | Some("ECONNREFUSED")) {
        return "WAN 采集器未连接（请确认 nas-net-collector 已启动）".to_string();
    }
    if e.message.contains("WAN") || e.message.contains("接口") || e.message.contains("采集器") {
        return e.message.clone();
    }
    "无法读取 WAN 流量".to_string()
}

pub fn host_disks_error_message(e: &SidecarErr) -> String {
    if e.message == "timeout" {
        return "外挂硬盘采集器响应超时".to_string();
    }
    if matches!(e.code, Some("ENOENT") | Some("ECONNREFUSED")) {
        return "外挂硬盘采集器未连接（请确认 nas-net-collector 已启动）".to_string();
    }
    if e.message == "采集器响应过大" {
        return "外挂硬盘采集器响应过大".to_string();
    }
    if e.message.contains("外挂硬盘") || e.message.contains("宿主机") || e.message.contains("采集器") {
        return e.message.clone();
    }
    "无法读取外挂硬盘信息".to_string()
}

#[derive(Debug, Clone)]
pub struct NetPrev {
    pub ts: i64,
    pub iface: String,
    pub rx: f64,
    pub tx: f64,
}

fn net_unavailable(error: String) -> Value {
    json!({
        "scope": "wan",
        "available": false,
        "interface": "",
        "rxBytesPerSec": Value::Null,
        "txBytesPerSec": Value::Null,
        "rxTotalBytes": 0,
        "txTotalBytes": 0,
        "interfaces": [],
        "error": error.clone(),
        "note": error,
    })
}

pub fn sample_network(cfg: &Config, prev: &mut Option<NetPrev>) -> Value {
    let data = match fetch_host_socket(cfg, "/net") {
        Ok(d) => d,
        Err(e) => return net_unavailable(host_net_error_message(&e)),
    };
    let iface = str_or_empty(data.get("interface")).trim().to_string();
    let rx = js_number_opt(data.get("rxTotalBytes"));
    let tx = js_number_opt(data.get("txTotalBytes"));
    let (rx, tx) = match (iface.is_empty(), rx, tx) {
        (false, Some(r), Some(t)) if r.is_finite() && t.is_finite() => (r, t),
        _ => return net_unavailable("WAN 采集器返回数据不完整".to_string()),
    };
    let now = crate::util::unix_ms();
    let mut rx_rate: Option<f64> = None;
    let mut tx_rate: Option<f64> = None;
    if let Some(p) = prev.as_ref() {
        if p.iface == iface && now > p.ts {
            let dt = (now - p.ts) as f64 / 1000.0;
            if dt >= 0.2 {
                rx_rate = Some(((rx - p.rx) / dt).max(0.0));
                tx_rate = Some(((tx - p.tx) / dt).max(0.0));
            }
        }
    }
    *prev = Some(NetPrev {
        ts: now,
        iface: iface.clone(),
        rx,
        tx,
    });
    let interfaces = match data.get("interfaces").and_then(|v| v.as_array()) {
        Some(arr) => Value::Array(arr.clone()),
        None => json!([iface.clone()]),
    };
    let note = format!(
        "路由器 WAN 口（{}）实时出入流量，由宿主机网络命名空间只读采集",
        iface
    );
    json!({
        "scope": "wan",
        "available": true,
        "interface": iface,
        "rxBytesPerSec": rx_rate.map(jsn).unwrap_or(Value::Null),
        "txBytesPerSec": tx_rate.map(jsn).unwrap_or(Value::Null),
        "rxTotalBytes": jsn(rx),
        "txTotalBytes": jsn(tx),
        "interfaces": interfaces,
        "note": note,
    })
}

pub fn fetch_storage_fresh(cfg: &Config) -> Vec<Value> {
    match fetch_host_socket(cfg, "/disks") {
        Ok(data) => {
            let disks = data
                .get("disks")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            disks.iter().map(normalize_host_disk).collect()
        }
        Err(e) => vec![json!({
            "key": "host",
            "label": "外挂硬盘",
            "path": "/mnt",
            "ok": false,
            "error": host_disks_error_message(&e),
            "totalBytes": 0,
            "usedBytes": 0,
            "freeBytes": 0,
            "usagePct": 0,
        })],
    }
}

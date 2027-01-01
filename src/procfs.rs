// /proc 与 cgroup 采集（CPU / 内存 / 运行时间 / 负载 / CPU 型号）。
use crate::util::{jsn, opt_jsn, round1, round2};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::time::{Duration, Instant};

/* ------------------------------ CPU ------------------------------ */

#[derive(Debug, Clone, Copy, Default)]
pub struct CpuTotal {
    pub idle: f64,
    pub total: f64,
}

pub struct ProcStat {
    pub total: CpuTotal,
    pub cores: Vec<CpuTotal>,
}

fn parse_stat_line(line: &str) -> CpuTotal {
    let mut nums: Vec<f64> = line
        .split_whitespace()
        .skip(1)
        .map(|x| x.parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0))
        .collect();
    nums.resize(8, 0.0);
    let idle = nums[3] + nums[4];
    let total = nums[0] + nums[1] + nums[2] + nums[3] + nums[4] + nums[5] + nums[6] + nums[7];
    CpuTotal { idle, total }
}

pub fn read_proc_stat() -> Option<ProcStat> {
    let text = fs::read_to_string("/proc/stat").ok()?;
    let mut total_line: Option<CpuTotal> = None;
    let mut cores: Vec<CpuTotal> = Vec::new();
    for line in text.split('\n') {
        if let Some(rest) = line.strip_prefix("cpu") {
            if rest.starts_with(char::is_whitespace) {
                if total_line.is_none() {
                    total_line = Some(parse_stat_line(line));
                }
                continue;
            }
            let digits_len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
            if digits_len > 0 {
                let after = &rest[digits_len..];
                if after.starts_with(char::is_whitespace) {
                    cores.push(parse_stat_line(line));
                }
            }
        }
    }
    total_line.map(|total| ProcStat { total, cores })
}

pub fn usage_between(prev: Option<&CpuTotal>, cur: Option<&CpuTotal>) -> Option<f64> {
    let (prev, cur) = (prev?, cur?);
    let dt = cur.total - prev.total;
    let di = cur.idle - prev.idle;
    if dt <= 0.0 {
        return None;
    }
    Some(((1.0 - di / dt) * 100.0).clamp(0.0, 100.0))
}

pub struct CpuState {
    prev: Option<ProcStat>,
    prev_at: Instant,
    last_usage: Option<f64>,
    last_per_core: Vec<f64>,
}

impl CpuState {
    pub fn new() -> CpuState {
        CpuState {
            prev: read_proc_stat(),
            prev_at: Instant::now(),
            last_usage: None,
            last_per_core: Vec::new(),
        }
    }

    /// 与旧 sampleCpu() 一致：250ms 采样窗口，窗口内复用上次结果
    pub fn sample(&mut self) -> (Option<f64>, Vec<f64>) {
        let cur = read_proc_stat();
        let now = Instant::now();
        if let Some(cur) = cur {
            if self.prev.is_some() && now.duration_since(self.prev_at) >= Duration::from_millis(250) {
                let prev = self.prev.as_ref().unwrap();
                if let Some(usage) = usage_between(Some(&prev.total), Some(&cur.total)) {
                    let per_core: Vec<f64> = cur
                        .cores
                        .iter()
                        .enumerate()
                        .map(|(i, c)| {
                            usage_between(prev.cores.get(i), Some(c))
                                .map(round1)
                                .unwrap_or(0.0)
                        })
                        .collect();
                    self.last_usage = Some(usage);
                    self.last_per_core = per_core;
                }
                self.prev = Some(cur);
                self.prev_at = now;
            } else if self.prev.is_none() {
                self.prev = Some(cur);
                self.prev_at = now;
            }
        }
        (self.last_usage, self.last_per_core.clone())
    }
}

pub fn cpu_cores() -> usize {
    if let Some(stat) = read_proc_stat() {
        if !stat.cores.is_empty() {
            return stat.cores.len();
        }
    }
    #[cfg(unix)]
    {
        let n = unsafe { libc::sysconf(libc::_SC_NPROCESSORS_ONLN) };
        if n > 0 {
            return n as usize;
        }
    }
    1
}

pub fn read_cpu_model() -> String {
    let text = fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let mut hardware: Option<String> = None;
    for line in text.lines() {
        for key in ["model name", "Hardware"] {
            if let Some(rest) = line.strip_prefix(key) {
                let rest = rest.trim_start();
                if let Some(rest) = rest.strip_prefix(':') {
                    let val = rest.trim();
                    if !val.is_empty() {
                        if key == "model name" {
                            return val.to_string();
                        }
                        if hardware.is_none() {
                            hardware = Some(val.to_string());
                        }
                    }
                }
            }
        }
    }
    hardware.unwrap_or_else(|| "Unknown CPU".to_string())
}

/* ------------------------------ Memory ------------------------------ */

pub fn parse_meminfo(text: &str) -> Option<Value> {
    let mut map: HashMap<String, f64> = HashMap::new();
    for line in text.split('\n') {
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '(' || c == ')')
        {
            continue;
        }
        let rest = rest.trim_start();
        let digits_len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits_len == 0 {
            continue;
        }
        let digits = &rest[..digits_len];
        let after = rest[digits_len..].trim_start();
        if !after.starts_with("kB") {
            continue;
        }
        if let Ok(v) = digits.parse::<f64>() {
            map.insert(key.to_string(), v * 1024.0);
        }
    }
    let total = *map.get("MemTotal").unwrap_or(&0.0);
    if total <= 0.0 {
        return None;
    }
    let eval = |k: &str| *map.get(k).unwrap_or(&0.0);
    let available = if map.contains_key("MemAvailable") {
        map["MemAvailable"]
    } else {
        (eval("MemFree") + eval("Buffers") + eval("Cached") + eval("SReclaimable")).max(0.0)
    };
    let swap_total = eval("SwapTotal");
    let swap_free = eval("SwapFree");
    Some(json!({
        "totalBytes": jsn(total),
        "usedBytes": jsn((total - available).max(0.0)),
        "availableBytes": jsn(available),
        "usagePct": jsn((((total - available) / total) * 100.0).clamp(0.0, 100.0)),
        "swapTotalBytes": jsn(swap_total),
        "swapUsedBytes": jsn((swap_total - swap_free).max(0.0)),
    }))
}

fn read_num_file(path: &str) -> Option<f64> {
    let text = fs::read_to_string(path).ok()?;
    let v = text.trim();
    if v.is_empty() || v == "max" {
        return None;
    }
    v.parse::<f64>().ok().filter(|n| n.is_finite())
}

pub fn read_cgroup_memory() -> Value {
    let limit = read_num_file("/sys/fs/cgroup/memory.max");
    let current = read_num_file("/sys/fs/cgroup/memory.current");
    if (limit.is_some() || current.is_some()) && limit.map(|l| l < 1e15).unwrap_or(true) {
        return json!({
            "limitBytes": opt_jsn(limit),
            "usageBytes": opt_jsn(current),
            "usagePct": match (limit, current) {
                (Some(l), Some(c)) if l != 0.0 => jsn(((c / l) * 100.0).clamp(0.0, 100.0)),
                _ => Value::Null,
            },
        });
    }
    let l1 = read_num_file("/sys/fs/cgroup/memory/memory.limit_in_bytes");
    let c1 = read_num_file("/sys/fs/cgroup/memory/memory.usage_in_bytes");
    if let Some(l1v) = l1 {
        if l1v < 1e15 {
            return json!({
                "limitBytes": jsn(l1v),
                "usageBytes": opt_jsn(c1),
                "usagePct": c1.map(|c| jsn(((c / l1v) * 100.0).clamp(0.0, 100.0))).unwrap_or(Value::Null),
            });
        }
    }
    json!({
        "limitBytes": Value::Null,
        "usageBytes": opt_jsn(c1.or(current)),
        "usagePct": Value::Null,
    })
}

#[cfg(unix)]
fn sysinfo_snapshot() -> Option<libc::sysinfo> {
    let mut info: libc::sysinfo = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::sysinfo(&mut info) };
    if rc == 0 {
        Some(info)
    } else {
        None
    }
}

pub fn read_memory() -> Value {
    let mut mem = parse_meminfo(&fs::read_to_string("/proc/meminfo").unwrap_or_default());
    if mem.is_none() {
        let (total, free, swap_total, swap_free) = sysinfo_mem().unwrap_or((0.0, 0.0, 0.0, 0.0));
        let used = (total - free).max(0.0);
        let pct = if total > 0.0 {
            ((total - free) / total) * 100.0
        } else {
            0.0
        };
        mem = Some(json!({
            "totalBytes": jsn(total),
            "usedBytes": jsn(used),
            "availableBytes": jsn(free),
            "usagePct": jsn(pct),
            "swapTotalBytes": jsn(swap_total),
            "swapUsedBytes": jsn((swap_total - swap_free).max(0.0)),
        }));
    }
    let mut obj: Map<String, Value> = mem.unwrap().as_object().cloned().unwrap_or_default();
    obj.insert("cgroup".to_string(), read_cgroup_memory());
    Value::Object(obj)
}

#[cfg(unix)]
fn sysinfo_mem() -> Option<(f64, f64, f64, f64)> {
    let info = sysinfo_snapshot()?;
    let unit = info.mem_unit as f64;
    Some((
        info.totalram as f64 * unit,
        info.freeram as f64 * unit,
        info.totalswap as f64 * unit,
        info.freeswap as f64 * unit,
    ))
}

#[cfg(not(unix))]
fn sysinfo_mem() -> Option<(f64, f64, f64, f64)> {
    None
}

/* --------------------------- Uptime / Load --------------------------- */

pub fn read_uptime_sec() -> f64 {
    if let Ok(text) = fs::read_to_string("/proc/uptime") {
        if let Some(first) = text.trim().split_whitespace().next() {
            if let Ok(n) = first.parse::<f64>() {
                if n.is_finite() {
                    return n;
                }
            }
        }
    }
    #[cfg(unix)]
    {
        if let Some(info) = sysinfo_snapshot() {
            return info.uptime as f64;
        }
    }
    0.0
}

pub fn read_loadavg() -> [f64; 3] {
    if let Ok(text) = fs::read_to_string("/proc/loadavg") {
        let vals: Vec<f64> = text
            .split_whitespace()
            .take(3)
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if vals.len() == 3 {
            return [vals[0], vals[1], vals[2]];
        }
    }
    #[cfg(unix)]
    {
        if let Some(info) = sysinfo_snapshot() {
            return [
                info.loads[0] as f64 / 65536.0,
                info.loads[1] as f64 / 65536.0,
                info.loads[2] as f64 / 65536.0,
            ];
        }
    }
    [0.0, 0.0, 0.0]
}

pub fn rounded_loadavg(load: [f64; 3]) -> Value {
    json!([jsn(round2(load[0])), jsn(round2(load[1])), jsn(round2(load[2]))])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_meminfo_fallback_available() {
        let text = "MemTotal:       1000 kB\nMemFree:         100 kB\nBuffers:          20 kB\nCached:          200 kB\nSReclaimable:     30 kB\nSwapTotal:       500 kB\nSwapFree:        400 kB\n";
        let v = parse_meminfo(text).unwrap();
        assert_eq!(v["totalBytes"], 1024000);
        assert_eq!(v["availableBytes"], (100 + 20 + 200 + 30) * 1024);
        assert_eq!(v["usedBytes"], (1000 - 350) * 1024);
        assert_eq!(v["swapUsedBytes"], 100 * 1024);
    }

    #[test]
    fn cpu_usage_between_bounds() {
        let prev = CpuTotal { idle: 100.0, total: 200.0 };
        let cur = CpuTotal { idle: 150.0, total: 300.0 };
        let usage = usage_between(Some(&prev), Some(&cur)).unwrap();
        assert!((usage - 50.0).abs() < 1e-9);
        assert!(usage_between(Some(&prev), Some(&prev)).is_none());
    }

    #[test]
    fn parse_stat_lines() {
        let total = parse_stat_line("cpu  10 0 5 100 5 0 0 0 0 0");
        assert_eq!(total.idle, 105.0);
        assert_eq!(total.total, 120.0);
    }
}

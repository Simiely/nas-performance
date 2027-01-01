// 温度采集：/sys/class/thermal 与 /sys/class/hwmon。
use crate::util::round1;
use serde_json::{json, Value};
use std::fs;

fn safe_read(path: &str) -> Option<String> {
    fs::read_to_string(path).ok()
}

fn read_dir_names(path: &str) -> Vec<String> {
    let mut names = Vec::new();
    if let Ok(rd) = fs::read_dir(path) {
        for ent in rd.flatten() {
            if let Some(name) = ent.file_name().to_str() {
                names.push(name.to_string());
            }
        }
    }
    names
}

fn temp_input_index(name: &str) -> Option<&str> {
    // ^temp\d+_input$
    let rest = name.strip_prefix("temp")?;
    let digits_len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits_len == 0 {
        return None;
    }
    let after = &rest[digits_len..];
    if after == "_input" {
        Some(&name[..name.len() - "_input".len()])
    } else {
        None
    }
}

pub fn read_thermal() -> Value {
    let mut sensors: Vec<Value> = Vec::new();
    for z in read_dir_names("/sys/class/thermal") {
        if !z.starts_with("thermal_zone") {
            continue;
        }
        let base = format!("/sys/class/thermal/{}", z);
        let temp_raw = match safe_read(&format!("{}/temp", base)) {
            Some(t) => t,
            None => continue,
        };
        let c = match temp_raw.trim().parse::<f64>() {
            Ok(n) => n / 1000.0,
            Err(_) => continue,
        };
        if !c.is_finite() || !(-40.0..=200.0).contains(&c) {
            continue;
        }
        let ty = safe_read(&format!("{}/type", base))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| z.clone());
        sensors.push(json!({
            "name": ty,
            "celsius": crate::util::jsn(round1(c)),
            "source": "thermal",
        }));
    }
    for h in read_dir_names("/sys/class/hwmon") {
        if !h.starts_with("hwmon") {
            continue;
        }
        let base = format!("/sys/class/hwmon/{}", h);
        let chip = safe_read(&format!("{}/name", base))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| h.clone());
        for f in read_dir_names(&base) {
            let Some(idx) = temp_input_index(&f) else {
                continue;
            };
            let raw = match safe_read(&format!("{}/{}", base, f)) {
                Some(r) => r,
                None => continue,
            };
            let n = match raw.trim().parse::<f64>() {
                Ok(v) if v.is_finite() => v,
                _ => continue,
            };
            let c = if n > 200.0 { n / 1000.0 } else { n };
            if !(-40.0..=200.0).contains(&c) {
                continue;
            }
            let label = safe_read(&format!("{}/{}_label", base, idx))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| idx.to_string());
            sensors.push(json!({
                "name": format!("{} / {}", chip, label),
                "celsius": crate::util::jsn(round1(c)),
                "source": "hwmon",
            }));
        }
    }
    if sensors.is_empty() {
        return json!({
            "available": false,
            "reason": "容器内未暴露温度传感器（需挂载宿主机 /sys/class/thermal）",
            "sensors": [],
        });
    }
    let max_c = sensors
        .iter()
        .filter_map(|s| s.get("celsius").and_then(|v| v.as_f64()))
        .fold(f64::NEG_INFINITY, f64::max);
    let sensors_limited: Vec<Value> = sensors.into_iter().take(12).collect();
    json!({
        "available": true,
        "sensors": sensors_limited,
        "maxCelsius": crate::util::jsn(max_c),
    })
}

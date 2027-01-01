// nas-performance net-exporter sidecar：在 host 网络命名空间读取 /proc/net/* 与宿主机外挂盘，
// 经共享数据卷 Unix socket 响应 /net、/disks、/health（与旧 net-exporter.mjs 协议一致）。
#[cfg(unix)]
use crate::http_core::{read_http_request, write_response};
use crate::http_core::{HttpRequest, Response};
use crate::util::{jsn, unix_ms};
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct ExporterConfig {
    pub socket_path: PathBuf,
    pub proc_net_dev: PathBuf,
    pub proc_net_route: PathBuf,
    pub forced_iface: String,
    pub host_mnt_dir: PathBuf,
    pub host_mnt_prefix: String,
    pub disk_name_re: String,
    pub proc_mounts: PathBuf,
}

fn env_nonempty(key: &str) -> Option<String> {
    env::var(key).ok().filter(|v| !v.is_empty())
}

impl ExporterConfig {
    pub fn from_env() -> ExporterConfig {
        ExporterConfig {
            socket_path: env_nonempty("NET_SOCKET")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/app/data/host-net.sock")),
            proc_net_dev: env_nonempty("PROC_NET_DEV")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/proc/net/dev")),
            proc_net_route: env_nonempty("PROC_NET_ROUTE")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/proc/net/route")),
            forced_iface: env::var("WAN_IFACE").unwrap_or_default().trim().to_string(),
            host_mnt_dir: env_nonempty("HOST_MNT_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/host/mnt")),
            host_mnt_prefix: env::var("HOST_MNT_PREFIX")
                .unwrap_or_else(|_| "/mnt".to_string())
                .trim_end_matches('/')
                .to_string(),
            disk_name_re: env::var("HOST_DISK_NAME_RE").unwrap_or_else(|_| "^usb".to_string()),
            proc_mounts: env_nonempty("PROC_MOUNTS")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/proc/self/mounts")),
        }
    }
}

#[derive(Debug, Clone)]
pub struct NetDevEntry {
    pub name: String,
    pub rx: f64,
    pub tx: f64,
}

/// 解析 /proc/net/dev（跳过前两行表头；rx=第 1 列，tx=第 9 列）
pub fn parse_net_dev(text: &str) -> Vec<NetDevEntry> {
    let mut out: Vec<NetDevEntry> = Vec::new();
    for raw in text.split('\n').skip(2) {
        let Some(idx) = raw.find(':') else {
            continue;
        };
        let name = raw[..idx].trim().to_string();
        if name.is_empty() {
            continue;
        }
        let cols: Vec<&str> = raw[idx + 1..].split_whitespace().collect();
        let rx = cols
            .get(0)
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite());
        let tx = cols
            .get(8)
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite());
        let (Some(rx), Some(tx)) = (rx, tx) else {
            continue;
        };
        if let Some(existing) = out.iter_mut().find(|e| e.name == name) {
            existing.rx = rx;
            existing.tx = tx;
        } else {
            out.push(NetDevEntry { name, rx, tx });
        }
    }
    out
}

/// 解析 /proc/net/route 默认路由（Dest/Mask 均为 00000000 且 RTF_UP），按 metric 升序返回接口名
pub fn parse_default_route_ifaces(text: &str) -> Vec<String> {
    let mut routes: Vec<(String, f64)> = Vec::new();
    for raw in text.split('\n').skip(1) {
        let cols: Vec<&str> = raw.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let iface = cols[0];
        let dest = cols[1];
        let flags_hex = cols[3];
        let metric_raw = cols[6];
        let mask = cols[7];
        if iface.is_empty() || dest != "00000000" || mask != "00000000" {
            continue;
        }
        let clean_hex = flags_hex.trim_start_matches("0x").trim_start_matches("0X");
        let flags = match i64::from_str_radix(clean_hex, 16) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if flags & 0x1 == 0 {
            continue;
        }
        let metric = metric_raw
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        routes.push((iface.to_string(), metric));
    }
    routes.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    routes.into_iter().map(|(iface, _)| iface).collect()
}

/// 噪声接口：lo / dockerN / br-xxxx / veth* / virbr* / zt* / tunl* / sit* / gre* / ...（忽略大小写）
pub fn is_noise_iface(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    if n == "lo" {
        return true;
    }
    if let Some(rest) = n.strip_prefix("docker") {
        if rest.chars().all(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    if let Some(rest) = n.strip_prefix("br-") {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_hexdigit()) {
            return true;
        }
    }
    const PREFIXES: [&str; 12] = [
        "veth", "virbr", "zt", "tunl", "sit", "gre", "gretap", "erspan", "ip6", "dummy", "teql",
        "siit",
    ];
    PREFIXES.iter().any(|p| n.starts_with(p))
}

pub fn pick_wan_interface<'a>(
    forced_iface: &str,
    dev: &'a [NetDevEntry],
    route_text: &str,
) -> Option<&'a NetDevEntry> {
    if !forced_iface.is_empty() {
        if let Some(e) = dev.iter().find(|e| e.name == forced_iface) {
            return Some(e);
        }
    }
    for iface in parse_default_route_ifaces(route_text) {
        if let Some(e) = dev.iter().find(|e| e.name == iface) {
            return Some(e);
        }
    }
    if let Some(e) = dev.iter().find(|e| e.name == "eth0") {
        return Some(e);
    }
    dev.iter().find(|e| !is_noise_iface(&e.name))
}

#[derive(Debug, Clone)]
pub struct MountEntry {
    pub device: String,
    pub mountpoint: String,
    pub fstype: String,
}

pub fn parse_mount_entries(text: &str) -> Vec<MountEntry> {
    let mut out = Vec::new();
    for raw in text.split('\n') {
        let cols: Vec<&str> = raw.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let mountpoint = cols[1].replace("\\040", " ").replace("\\011", "\t");
        if mountpoint.is_empty() || !mountpoint.starts_with('/') {
            continue;
        }
        out.push(MountEntry {
            device: cols[0].to_string(),
            mountpoint,
            fstype: cols[2].to_string(),
        });
    }
    out
}

/// 外挂盘目录名匹配（兼容旧 HOST_DISK_NAME_RE 的默认 "^usb" 忽略大小写；支持 ^/$/.* 简单正则）。
pub fn disk_name_matches(pattern: &str, name: &str) -> bool {
    let mut p = pattern;
    let anchored_start = p.starts_with('^');
    if anchored_start {
        p = &p[1..];
    }
    let anchored_end = p.ends_with('$');
    if anchored_end {
        p = &p[..p.len() - 1];
    }
    let p = p.strip_suffix(".*").unwrap_or(p);
    let p = p.strip_prefix(".*").unwrap_or(p);
    let n = name.to_ascii_lowercase();
    let p = p.to_ascii_lowercase();
    if anchored_start && anchored_end {
        n == p
    } else if anchored_start {
        n.starts_with(&p)
    } else if anchored_end {
        n.ends_with(&p)
    } else {
        n.contains(&p)
    }
}

#[cfg(unix)]
fn statfs_bytes(target: &str) -> Result<(f64, f64, f64), String> {
    use std::ffi::CString;
    let c = CString::new(target).map_err(|e| e.to_string())?;
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statfs(c.as_ptr(), &mut st) };
    if rc != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let bsize = {
        let b = st.f_bsize as f64;
        if b != 0.0 && b.is_finite() {
            b
        } else {
            4096.0
        }
    };
    let total = st.f_blocks as f64 * bsize;
    let free = st.f_bavail as f64 * bsize;
    let used = (total - st.f_bfree as f64 * bsize).max(0.0);
    Ok((total, used, free))
}

#[cfg(not(unix))]
fn statfs_bytes(_target: &str) -> Result<(f64, f64, f64), String> {
    Err("statfs unavailable on this platform".to_string())
}

fn stat_host_disk(
    key: &str,
    display_path: &str,
    device: &str,
    fstype: &str,
    target: &str,
) -> Value {
    match statfs_bytes(target) {
        Ok((total, used, free)) => {
            let denom = used + free;
            let pct = if denom > 0.0 {
                ((used / denom) * 100.0).clamp(0.0, 100.0)
            } else {
                0.0
            };
            json!({
                "key": key,
                "path": display_path,
                "device": device,
                "fstype": fstype,
                "ok": true,
                "totalBytes": jsn(total),
                "usedBytes": jsn(used),
                "freeBytes": jsn(free),
                "usagePct": jsn(pct),
            })
        }
        Err(e) => json!({
            "key": key,
            "path": display_path,
            "device": device,
            "fstype": fstype,
            "ok": false,
            "error": e,
            "totalBytes": 0,
            "usedBytes": 0,
            "freeBytes": 0,
            "usagePct": 0,
        }),
    }
}

fn disk_ok(d: &Value) -> bool {
    !matches!(d.get("ok"), Some(Value::Bool(false)))
}

pub fn read_host_disks(cfg: &ExporterConfig) -> Value {
    let mount_text = match fs::read_to_string(&cfg.proc_mounts) {
        Ok(t) => t,
        Err(e) => {
            return json!({
                "ok": false,
                "available": false,
                "error": format!("无法读取容器挂载表：{}", e),
            })
        }
    };
    let dir_entries: Vec<(String, bool)> = match fs::read_dir(&cfg.host_mnt_dir) {
        Ok(rd) => rd
            .flatten()
            .map(|ent| {
                let name = ent.file_name().to_string_lossy().to_string();
                let is_dir = ent.file_type().map(|t| t.is_dir()).unwrap_or(false);
                (name, is_dir)
            })
            .collect(),
        Err(_) => {
            return json!({
                "ok": false,
                "available": false,
                "error": format!(
                    "未挂载宿主机 /mnt（需为 nas-net-collector 只读挂载 /mnt:{}）",
                    cfg.host_mnt_dir.display()
                ),
            })
        }
    };
    let dir_str = cfg.host_mnt_dir.to_string_lossy().to_string();
    let prefix_with_slash = format!("{}/", dir_str);
    let mut mounted: Vec<(String, MountEntry)> = Vec::new();
    for entry in parse_mount_entries(&mount_text) {
        if !entry.mountpoint.starts_with(&prefix_with_slash) {
            continue;
        }
        let name = entry.mountpoint[prefix_with_slash.len()..].to_string();
        if name.is_empty()
            || name.contains('/')
            || !disk_name_matches(&cfg.disk_name_re, &name)
        {
            continue;
        }
        if let Some(slot) = mounted.iter_mut().find(|(k, _)| k == &name) {
            slot.1 = entry;
        } else {
            mounted.push((name, entry));
        }
    }
    let mut names: Vec<String> = mounted.iter().map(|(k, _)| k.clone()).collect();
    for (name, is_dir) in dir_entries {
        if is_dir && disk_name_matches(&cfg.disk_name_re, &name) && !names.iter().any(|n| n == &name) {
            names.push(name);
        }
    }
    let mut disks: Vec<Value> = Vec::new();
    for name in names {
        let display_path = format!("{}/{}", cfg.host_mnt_prefix, name);
        match mounted.iter().find(|(k, _)| k == &name) {
            None => disks.push(json!({
                "key": name,
                "path": display_path,
                "ok": false,
                "error": "未挂载",
                "totalBytes": 0,
                "usedBytes": 0,
                "freeBytes": 0,
                "usagePct": 0,
            })),
            Some((_, entry)) => disks.push(stat_host_disk(
                &name,
                &display_path,
                &entry.device,
                &entry.fstype,
                &entry.mountpoint,
            )),
        }
    }
    disks.sort_by(|a, b| {
        let aok = disk_ok(a);
        let bok = disk_ok(b);
        bok.cmp(&aok).then_with(|| {
            let at = a.get("totalBytes").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let bt = b.get("totalBytes").and_then(|v| v.as_f64()).unwrap_or(0.0);
            bt.partial_cmp(&at)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    let ak = a.get("key").and_then(|v| v.as_str()).unwrap_or("");
                    let bk = b.get("key").and_then(|v| v.as_str()).unwrap_or("");
                    ak.cmp(bk)
                })
        })
    });
    json!({
        "ok": true,
        "available": true,
        "disks": disks,
    })
}

fn handle_exporter_request(cfg: &ExporterConfig, req: &HttpRequest) -> Response {
    let is_head = req.method == "HEAD";
    if req.method != "GET" && req.method != "HEAD" {
        return Response::json(405, &json!({"ok": false, "error": "method not allowed"}), is_head);
    }
    match req.path.as_str() {
        "/health" => Response::json(200, &json!({"ok": true, "ts": unix_ms()}), is_head),
        "/disks" => {
            let result = read_host_disks(cfg);
            let ok = matches!(result.get("ok"), Some(Value::Bool(true)));
            let available = matches!(result.get("available"), Some(Value::Bool(true)));
            if !ok || !available {
                let error = result
                    .get("error")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("外挂硬盘不可用")
                    .to_string();
                return Response::json(
                    503,
                    &json!({"ok": false, "available": false, "error": error}),
                    is_head,
                );
            }
            Response::json(
                200,
                &json!({
                    "ok": true,
                    "scope": "host-disks",
                    "available": true,
                    "disks": result.get("disks").cloned().unwrap_or(json!([])),
                    "ts": unix_ms(),
                }),
                is_head,
            )
        }
        "/net" => {
            let dev_text = match fs::read_to_string(&cfg.proc_net_dev) {
                Ok(t) => t,
                Err(e) => {
                    return Response::json(
                        500,
                        &json!({"ok": false, "available": false, "error": e.to_string()}),
                        is_head,
                    )
                }
            };
            let route_text = fs::read_to_string(&cfg.proc_net_route).unwrap_or_default();
            let dev = parse_net_dev(&dev_text);
            let wan = match pick_wan_interface(&cfg.forced_iface, &dev, &route_text) {
                Some(w) => w,
                None => {
                    return Response::json(
                        503,
                        &json!({"ok": false, "available": false, "error": "未找到 WAN 默认路由接口"}),
                        is_head,
                    )
                }
            };
            let interfaces: Vec<String> = dev.iter().map(|e| e.name.clone()).collect();
            Response::json(
                200,
                &json!({
                    "ok": true,
                    "scope": "wan",
                    "available": true,
                    "interface": wan.name,
                    "rxTotalBytes": jsn(wan.rx),
                    "txTotalBytes": jsn(wan.tx),
                    "interfaces": interfaces,
                    "ts": unix_ms(),
                }),
                is_head,
            )
        }
        _ => Response::json(404, &json!({"ok": false, "error": "not found"}), is_head),
    }
}

#[cfg(unix)]
fn handle_exporter_connection(cfg: ExporterConfig, mut stream: std::os::unix::net::UnixStream) {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(5)));
    let req = match read_http_request(&mut stream) {
        Ok(r) => r,
        Err(_) => {
            let resp = Response::json(400, &json!({"ok": false, "error": "bad request"}), false);
            let _ = write_response(&mut stream, &resp);
            return;
        }
    };
    let resp = handle_exporter_request(&cfg, &req);
    let _ = write_response(&mut stream, &resp);
}

#[cfg(unix)]
static EXPORTER_STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn exporter_on_signal(_sig: libc::c_int) {
    EXPORTER_STOP.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(unix)]
pub fn serve_exporter(cfg: ExporterConfig) {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;
    use std::sync::atomic::Ordering;
    if let Some(parent) = cfg.socket_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::remove_file(&cfg.socket_path);
    let listener = match UnixListener::bind(&cfg.socket_path) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[net-exporter] listen failed: {}", e);
            std::process::exit(1);
        }
    };
    let _ = fs::set_permissions(&cfg.socket_path, fs::Permissions::from_mode(0o666));
    if let Err(e) = listener.set_nonblocking(true) {
        eprintln!("[net-exporter] set_nonblocking failed: {}", e);
        std::process::exit(1);
    }
    unsafe {
        libc::signal(libc::SIGTERM, exporter_on_signal as *const () as usize);
        libc::signal(libc::SIGINT, exporter_on_signal as *const () as usize);
    }
    println!("[net-exporter] listening on {}", cfg.socket_path.display());
    loop {
        if EXPORTER_STOP.load(Ordering::SeqCst) {
            break;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let cfg = cfg.clone();
                std::thread::spawn(move || handle_exporter_connection(cfg, stream));
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(_) => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
    let _ = fs::remove_file(&cfg.socket_path);
}

#[cfg(not(unix))]
pub fn serve_exporter(_cfg: ExporterConfig) {
    eprintln!("[net-exporter] unix socket server is only supported on unix");
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_net_dev_and_route() {
        let dev_text = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n  eth0: 1000 5 0 0 0 0 0 0 2000 6 0 0 0 0 0 0\n";
        let dev = parse_net_dev(dev_text);
        assert_eq!(dev.len(), 2);
        assert_eq!(dev[1].name, "eth0");
        assert_eq!(dev[1].rx, 1000.0);
        assert_eq!(dev[1].tx, 2000.0);
        let route_text = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\neth0\t00000000\t010000A8\t0003\t0\t0\t100\t00000000\t0\t0\t0\neth1\t00000000\t010000A8\t0003\t0\t0\t50\t00000000\t0\t0\t0\n";
        assert_eq!(parse_default_route_ifaces(route_text), vec!["eth1", "eth0"]);
        let wan = pick_wan_interface("", &dev, route_text).unwrap();
        // eth1 默认路由 metric 更小但不在 dev 中，选中 dev 里存在的 eth0
        assert_eq!(wan.name, "eth0");
    }

    #[test]
    fn parse_mounts_and_disk_name_match() {
        let text = "/dev/nvme0n1p4 /host/mnt/locadocker ext4 ro 0 0\n/dev/sda1 /host/mnt/usb2 ext4 ro 0 0\ntmpfs /host/mnt tmpfs ro 0 0\n/dev/sdb1 /host/mnt/usb\\040disk ext4 ro 0 0\n";
        let entries = parse_mount_entries(text);
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[3].mountpoint, "/host/mnt/usb disk");
        assert!(disk_name_matches("^usb", "usb1"));
        assert!(disk_name_matches("^usb", "USB2"));
        assert!(!disk_name_matches("^usb", "locadocker"));
    }

    #[cfg(unix)]
    #[test]
    fn read_host_disks_discovers_usb_mounts_and_unmounted_dirs() {
        let root = std::env::temp_dir().join(format!(
            "nas-perf-disks-{}-{}",
            std::process::id(),
            unix_ms()
        ));
        let host_mnt = root.join("host-mnt");
        fs::create_dir_all(host_mnt.join("usb1")).unwrap();
        fs::create_dir_all(host_mnt.join("usb2")).unwrap();
        fs::create_dir_all(host_mnt.join("usb9")).unwrap();
        fs::create_dir_all(host_mnt.join("locadocker")).unwrap();
        let mounts = root.join("mounts");
        let text = format!(
            "/dev/nvme0n1p4 {h}/locadocker ext4 ro 0 0\n/dev/sda1 {h}/usb2 ext4 ro 0 0\n/dev/sdb1 {h}/usb1 ext4 ro 0 0\ntmpfs {h} tmpfs ro 0 0\n",
            h = host_mnt.display()
        );
        fs::write(&mounts, text).unwrap();
        let cfg = ExporterConfig {
            socket_path: root.join("sock"),
            proc_net_dev: root.join("dev"),
            proc_net_route: root.join("route"),
            forced_iface: String::new(),
            host_mnt_dir: host_mnt.clone(),
            host_mnt_prefix: "/mnt".to_string(),
            disk_name_re: "^usb".to_string(),
            proc_mounts: mounts,
        };
        let result = read_host_disks(&cfg);
        assert_eq!(result["ok"], true);
        let disks = result["disks"].as_array().unwrap();
        let mut keys: Vec<String> = disks
            .iter()
            .map(|d| d["key"].as_str().unwrap().to_string())
            .collect();
        keys.sort();
        assert_eq!(keys, vec!["usb1", "usb2", "usb9"]);
        let find = |k: &str| disks.iter().find(|d| d["key"] == k).unwrap();
        assert_eq!(find("usb1")["ok"], true);
        assert_eq!(find("usb1")["path"], "/mnt/usb1");
        assert_eq!(find("usb2")["ok"], true);
        assert_eq!(find("usb2")["device"], "/dev/sda1");
        assert_eq!(find("usb9")["ok"], false);
        assert_eq!(find("usb9")["error"], "未挂载");
        assert!(!disks.iter().any(|d| d["key"] == "locadocker"));
        let _ = fs::remove_dir_all(&root);
    }
}

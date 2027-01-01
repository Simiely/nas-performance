// 端到端集成测试：启动真实二进制，使用 mock sidecar / Tools Center / Docker 只读代理。
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// 允许在 Linux 容器内运行交叉编译的测试二进制（NAS_PERF_BIN / NAS_PERF_ROOT 覆盖）。
fn bin_path() -> String {
    std::env::var("NAS_PERF_BIN").unwrap_or_else(|_| env!("CARGO_BIN_EXE_nas-performance").to_string())
}

fn root_dir() -> String {
    std::env::var("NAS_PERF_ROOT").unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").to_string())
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

static TEMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn temp_dir(prefix: &str) -> PathBuf {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let p = std::env::temp_dir().join(format!(
        "{}-{}-{}-{}",
        prefix,
        std::process::id(),
        unix_ms(),
        seq
    ));
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn free_port() -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.local_addr().unwrap().port()
}

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn spawn_server(port: u16, envs: Vec<(&str, String)>) -> ChildGuard {
    let root = root_dir();
    let mut cmd = Command::new(bin_path());
    cmd.arg(port.to_string())
        .current_dir(&root)
        .env("PORT", port.to_string())
        .env("NAS_PERF_ROOT", &root)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (k, v) in envs {
        cmd.env(k, v);
    }
    ChildGuard(cmd.spawn().expect("spawn nas-performance"))
}

fn wait_health(port: u16) {
    for _ in 0..80 {
        if let Ok(r) = request(port, "GET", "/health", &[], None) {
            if r.status == 200 {
                return;
            }
        }
        thread::sleep(Duration::from_millis(80));
    }
    panic!("server did not become healthy on port {}", port);
}

struct Resp {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl Resp {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|e| panic!("invalid json ({}): {:?}", e, String::from_utf8_lossy(&self.body)))
    }
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).to_string()
    }
    fn header(&self, name: &str) -> Option<&String> {
        self.headers.get(&name.to_ascii_lowercase())
    }
}

fn request(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&[u8]>,
) -> Result<Resp, String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let mut req = format!(
        "{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n",
        method, path, port
    );
    for (k, v) in headers {
        req.push_str(&format!("{}: {}\r\n", k, v));
    }
    if let Some(b) = body {
        req.push_str(&format!("Content-Length: {}\r\n", b.len()));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    if let Some(b) = body {
        stream.write_all(b).map_err(|e| e.to_string())?;
    }
    stream.flush().map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let idx = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "invalid http response".to_string())?;
    let head = String::from_utf8_lossy(&raw[..idx]).to_string();
    let mut lines = head.split("\r\n");
    let status: u16 = lines
        .next()
        .unwrap_or("")
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "invalid status line".to_string())?;
    let mut hm = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            hm.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Ok(Resp {
        status,
        headers: hm,
        body: raw[idx + 4..].to_vec(),
    })
}

fn get_json(port: u16, path: &str) -> Value {
    request(port, "GET", path, &[], None).unwrap().json()
}

fn post_json(port: u16, path: &str, body: &Value) -> (u16, Value) {
    let text = serde_json::to_vec(body).unwrap();
    let r = request(
        port,
        "POST",
        path,
        &[
            ("Content-Type", "application/json"),
            ("Sec-Fetch-Site", "same-origin"),
        ],
        Some(&text),
    )
    .unwrap();
    let v = r.json();
    (r.status, v)
}

/* --------------------------- Mock TCP HTTP server --------------------------- */

struct MockTcp {
    port: u16,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockTcp {
    fn start<F>(handler: F) -> MockTcp
    where
        F: Fn(&str) -> (u16, String) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = Arc::clone(&stop);
        let handle = thread::spawn(move || {
            let handler = Arc::new(handler);
            while !stop2.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                        let handler = Arc::clone(&handler);
                        thread::spawn(move || {
                            let mut buf = [0u8; 4096];
                            let mut raw = Vec::new();
                            loop {
                                match stream.read(&mut buf) {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        raw.extend_from_slice(&buf[..n]);
                                        if raw.windows(4).any(|w| w == b"\r\n\r\n") {
                                            break;
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                            let head = String::from_utf8_lossy(&raw);
                            let path = head
                                .lines()
                                .next()
                                .and_then(|l| l.split_whitespace().nth(1))
                                .unwrap_or("/")
                                .to_string();
                            let (status, body) = handler(&path);
                            let resp = format!(
                                "HTTP/1.1 {} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                status,
                                body.as_bytes().len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(3));
                    }
                    Err(_) => thread::sleep(Duration::from_millis(3)),
                }
            }
        });
        MockTcp {
            port,
            stop,
            handle: Some(handle),
        }
    }
}

impl Drop for MockTcp {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

/* ------------------------ Mock Unix socket HTTP server ---------------------- */

#[cfg(unix)]
struct MockUnix {
    path: PathBuf,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

#[cfg(unix)]
impl MockUnix {
    fn start<F>(path: PathBuf, handler: F) -> MockUnix
    where
        F: Fn(&str) -> (u16, String) + Send + Sync + 'static,
    {
        use std::os::unix::net::UnixListener;
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = Arc::clone(&stop);
        let handle = thread::spawn(move || {
            let handler = Arc::new(handler);
            while !stop2.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                        let handler = Arc::clone(&handler);
                        thread::spawn(move || {
                            let mut buf = [0u8; 4096];
                            let mut raw = Vec::new();
                            loop {
                                match stream.read(&mut buf) {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        raw.extend_from_slice(&buf[..n]);
                                        if raw.windows(4).any(|w| w == b"\r\n\r\n") {
                                            break;
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                            let head = String::from_utf8_lossy(&raw);
                            let req_path = head
                                .lines()
                                .next()
                                .and_then(|l| l.split_whitespace().nth(1))
                                .unwrap_or("/")
                                .to_string();
                            let (status, body) = handler(&req_path);
                            let resp = format!(
                                "HTTP/1.1 {} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                status,
                                body.as_bytes().len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(3));
                    }
                    Err(_) => thread::sleep(Duration::from_millis(3)),
                }
            }
        });
        MockUnix {
            path,
            stop,
            handle: Some(handle),
        }
    }
}

#[cfg(unix)]
impl Drop for MockUnix {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

/* --------------------------------- Tests ---------------------------------- */

#[test]
fn api_basic_without_sidecar_validates_and_persists() {
    let data_dir = temp_dir("nas-perf-basic");
    let port = free_port();
    let missing_sock = data_dir.join("missing-host.sock");
    let _child = spawn_server(
        port,
        vec![
            ("DATA_DIR", data_dir.to_string_lossy().to_string()),
            (
                "HOST_NET_SOCKET",
                missing_sock.to_string_lossy().to_string(),
            ),
            ("STORAGE_CACHE_MS", "0".to_string()),
            ("DOCKER_PROXY_URL", "off".to_string()),
            (
                "TC_API_URL",
                "http://127.0.0.1:9/api/tools".to_string(),
            ),
            (
                "TC_VERSION_URL",
                "http://127.0.0.1:9/api/version".to_string(),
            ),
        ],
    );
    wait_health(port);

    let m = get_json(port, "/api/metrics");
    assert_eq!(m["ok"], true);
    assert!(m["system"]["uptimeSec"].is_number());
    assert!(m["cpu"]["usagePct"].is_null() || m["cpu"]["usagePct"].is_number());
    assert!(m["memory"]["totalBytes"].is_number());
    assert_eq!(m["network"]["scope"], "wan");
    assert_eq!(m["network"]["available"], false);
    assert!(m["network"]["error"].as_str().unwrap().contains("未连接"));
    assert_eq!(m["storage"][0]["key"], "host");
    assert_eq!(m["storage"][0]["ok"], false);
    assert!(m["storage"][0]["error"].as_str().unwrap().contains("未连接"));
    assert_eq!(m["docker"]["available"], false);
    assert!(m["docker"]["error"].as_str().unwrap().contains("未配置"));
    assert_eq!(m["tools"]["available"], false);
    let notice_ids: Vec<&str> = m["notices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect();
    assert!(notice_ids.contains(&"docker:unavailable"));
    assert!(notice_ids.contains(&"wan:unavailable"));
    assert!(notice_ids.contains(&"tools:unavailable"));
    assert!(m["docker"].get("online").is_none());

    // 非法 ID 校验
    let (st, _) = post_json(port, "/api/notices/ignore", &json!({"id": "bad id!"}));
    assert_eq!(st, 400);
    let target = "docker:unavailable";
    let (st, ig) = post_json(port, "/api/notices/ignore", &json!({"id": target}));
    assert_eq!(st, 200);
    assert_eq!(ig["ok"], true);
    assert_eq!(ig["ignoredNoticeCount"], 1);
    // 写入后缓存失效：立即反映
    let m2 = get_json(port, "/api/metrics");
    assert!(!m2["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == target));
    assert_eq!(m2["ignoredNoticeCount"], 1);
    let saved: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("ignored-notices.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved["ids"], json!([target]));
    let (st, rs) = post_json(port, "/api/notices/restore", &json!({}));
    assert_eq!(st, 200);
    assert_eq!(rs["ignoredNoticeCount"], 0);
    let m3 = get_json(port, "/api/metrics");
    assert!(m3["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == target));

    // 隐藏容器：校验、持久化、幂等、恢复单个与全部
    let (st, _) = post_json(port, "/api/docker/hide", &json!({"name": "../bad"}));
    assert_eq!(st, 400);
    let (st, hide1) = post_json(port, "/api/docker/hide", &json!({"name": "navidrome"}));
    assert_eq!(st, 200);
    assert_eq!(hide1["hiddenContainers"], json!(["navidrome"]));
    assert_eq!(hide1["hiddenContainerCount"], 1);
    let (st, hide_dup) = post_json(port, "/api/docker/hide", &json!({"name": "navidrome"}));
    assert_eq!(st, 200);
    assert_eq!(hide_dup["hiddenContainers"], json!(["navidrome"]));
    let (st, hide2) = post_json(port, "/api/docker/hide", &json!({"name": "redis"}));
    assert_eq!(st, 200);
    assert_eq!(
        hide2["hiddenContainers"],
        json!(["navidrome", "redis"])
    );
    let mh = get_json(port, "/api/metrics");
    assert_eq!(mh["hiddenContainers"], json!(["navidrome", "redis"]));
    let saved_hidden: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("hidden-containers.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved_hidden["names"], json!(["navidrome", "redis"]));

    let (st, _) = post_json(port, "/api/docker/unhide", &json!({"name": ""}));
    assert_eq!(st, 400);
    let (st, uh1) = post_json(port, "/api/docker/unhide", &json!({"name": "navidrome"}));
    assert_eq!(st, 200);
    assert_eq!(uh1["hiddenContainers"], json!(["redis"]));
    let (st, uhall) = post_json(port, "/api/docker/unhide", &json!({"all": true}));
    assert_eq!(st, 200);
    assert_eq!(uhall["hiddenContainers"], json!([]));
    let saved_hidden: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("hidden-containers.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved_hidden["names"], json!([]));
    let mc = get_json(port, "/api/metrics");
    assert_eq!(mc["hiddenContainers"], json!([]));

    let _ = std::fs::remove_dir_all(&data_dir);
}

#[cfg(unix)]
#[test]
fn api_metrics_sidecar_storage_notices_flow() {
    let data_dir = temp_dir("nas-perf-api");
    let sock = data_dir.join("host.sock");
    let disks_mode = Arc::new(std::sync::Mutex::new("ok".to_string()));
    let count = Arc::new(AtomicUsize::new(0));
    let disks_mode2 = Arc::clone(&disks_mode);
    let count2 = Arc::clone(&count);
    let mock = MockUnix::start(sock.clone(), move |path| {
        let c = count2.fetch_add(1, Ordering::SeqCst) + 1;
        if path.starts_with("/disks") {
            let mode = disks_mode2.lock().unwrap().clone();
            if mode == "error" {
                (
                    503,
                    json!({"ok":false,"available":false,"error":"未挂载宿主机 /mnt（测试）"}).to_string(),
                )
            } else {
                let disks = if mode == "partial" {
                    json!([
                        {"key":"usb2","path":"/mnt/usb2","device":"/dev/sda1","fstype":"ext4","ok":true,"totalBytes":16_000_000_000_000u64,"usedBytes":8_000_000_000_000u64,"freeBytes":8_000_000_000_000u64,"usagePct":50},
                        {"key":"usb1","path":"/mnt/usb1","device":"/dev/sdb1","fstype":"ext4","ok":false,"error":"未挂载","totalBytes":0,"usedBytes":0,"freeBytes":0,"usagePct":0}
                    ])
                } else {
                    json!([
                        {"key":"usb2","path":"/mnt/usb2","device":"/dev/sda1","fstype":"ext4","ok":true,"totalBytes":16_000_000_000_000u64,"usedBytes":8_000_000_000_000u64,"freeBytes":8_000_000_000_000u64,"usagePct":50},
                        {"key":"usb1","path":"/mnt/usb1","device":"/dev/sdb1","fstype":"ext4","ok":true,"totalBytes":4_000_000_000_000u64,"usedBytes":3_000_000_000_000u64,"freeBytes":1_000_000_000_000u64,"usagePct":75}
                    ])
                };
                (
                    200,
                    json!({"ok":true,"scope":"host-disks","available":true,"disks":disks,"ts":1}).to_string(),
                )
            }
        } else {
            (
                200,
                json!({"ok":true,"scope":"wan","available":true,"interface":"eth0","rxTotalBytes":1_000_000 + c as u64 * 100_000,"txTotalBytes":500_000 + c as u64 * 50_000,"interfaces":["eth0","eth1","br-lan"],"ts":1}).to_string(),
            )
        }
    });
    let port = free_port();
    let _child = spawn_server(
        port,
        vec![
            ("DATA_DIR", data_dir.to_string_lossy().to_string()),
            ("HOST_NET_SOCKET", sock.to_string_lossy().to_string()),
            ("STORAGE_CACHE_MS", "0".to_string()),
            ("DOCKER_PROXY_URL", "off".to_string()),
            ("TC_API_URL", "http://127.0.0.1:9/api/tools".to_string()),
            ("TC_VERSION_URL", "http://127.0.0.1:9/api/version".to_string()),
        ],
    );
    wait_health(port);

    let m1 = get_json(port, "/api/metrics");
    assert_eq!(m1["ok"], true);
    assert_eq!(m1["network"]["scope"], "wan");
    assert_eq!(m1["network"]["available"], true);
    assert_eq!(m1["network"]["interface"], "eth0");
    assert!(m1["network"]["rxTotalBytes"].as_u64().unwrap() >= 1_100_000);
    let storage = m1["storage"].as_array().unwrap();
    assert!(!storage.is_empty());
    assert!(storage.iter().all(|s| s["ok"] == true));
    let keys: Vec<&str> = storage.iter().map(|s| s["key"].as_str().unwrap()).collect();
    assert_eq!(keys, vec!["usb2", "usb1"]);
    assert_eq!(m1["hiddenContainers"], json!([]));

    let st1 = get_json(port, "/api/storage");
    assert_eq!(st1["ok"], true);
    let st_arr = st1["storage"].as_array().unwrap();
    assert_eq!(
        st_arr.iter().map(|s| s["key"].as_str().unwrap()).collect::<Vec<_>>(),
        vec!["usb2", "usb1"]
    );
    assert_eq!(
        st_arr.iter().map(|s| s["label"].as_str().unwrap()).collect::<Vec<_>>(),
        vec!["16T 外挂硬盘", "4T 外挂硬盘"]
    );
    for st in st_arr {
        assert_eq!(st["ok"], true);
        assert!(st["label"].as_str().unwrap().contains('/') == false);
        assert_eq!(
            st["path"],
            if st["key"] == "usb2" { "/mnt/usb2" } else { "/mnt/usb1" }
        );
        assert!(st["usedBytes"].is_number());
        assert!(st["totalBytes"].is_number());
        assert!(st["freeBytes"].is_number());
        assert!(st["usagePct"].is_number());
    }

    // 忽略提醒 + 恢复
    let (st, _) = post_json(port, "/api/notices/ignore", &json!({"id": "bad id!"}));
    assert_eq!(st, 400);
    let target = m1["notices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] != "wan:unavailable")
        .map(|n| n["id"].as_str().unwrap().to_string())
        .expect("expected at least one generated notice");
    let (st, ig) = post_json(port, "/api/notices/ignore", &json!({"id": target}));
    assert_eq!(st, 200);
    assert_eq!(ig["ignoredNoticeCount"], 1);
    let m2 = get_json(port, "/api/metrics");
    assert!(!m2["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == target.as_str()));
    assert_eq!(m2["ignoredNoticeCount"], 1);
    let persisted: Value = serde_json::from_str(
        &std::fs::read_to_string(data_dir.join("ignored-notices.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(persisted["ids"], json!([target]));
    let (st, rs) = post_json(port, "/api/notices/restore", &json!({}));
    assert_eq!(st, 200);
    assert_eq!(rs["ignoredNoticeCount"], 0);
    let m3 = get_json(port, "/api/metrics");
    assert!(m3["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == target.as_str()));

    // 隐藏容器流程
    let (st, _) = post_json(port, "/api/docker/hide", &json!({"name": "../bad"}));
    assert_eq!(st, 400);
    let (st, hide1) = post_json(port, "/api/docker/hide", &json!({"name": "navidrome"}));
    assert_eq!(st, 200);
    assert_eq!(hide1["hiddenContainers"], json!(["navidrome"]));
    let (st, hide2) = post_json(port, "/api/docker/hide", &json!({"name": "redis"}));
    assert_eq!(st, 200);
    assert_eq!(hide2["hiddenContainers"], json!(["navidrome", "redis"]));
    let mh = get_json(port, "/api/metrics");
    assert_eq!(mh["hiddenContainers"], json!(["navidrome", "redis"]));
    let (st, _) = post_json(port, "/api/docker/unhide", &json!({"name": ""}));
    assert_eq!(st, 400);
    let (st, uh1) = post_json(port, "/api/docker/unhide", &json!({"name": "navidrome"}));
    assert_eq!(st, 200);
    assert_eq!(uh1["hiddenContainers"], json!(["redis"]));
    let (st, uhall) = post_json(port, "/api/docker/unhide", &json!({"all": true}));
    assert_eq!(st, 200);
    assert_eq!(uhall["hiddenContainers"], json!([]));

    // 外挂盘部分异常：storage.ok=false 且生成 storage:unavailable 提醒
    *disks_mode.lock().unwrap() = "partial".to_string();
    let m_nomount = get_json(port, "/api/metrics");
    let usb1 = m_nomount["storage"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["key"] == "usb1")
        .unwrap();
    assert_eq!(usb1["ok"], false);
    assert_eq!(usb1["error"], "未挂载");
    assert!(m_nomount["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "storage:unavailable:usb1"));
    let st_nomount = get_json(port, "/api/storage");
    let arr = st_nomount["storage"].as_array().unwrap();
    assert_eq!(
        arr.iter().find(|s| s["key"] == "usb1").unwrap()["ok"],
        false
    );
    assert_eq!(
        arr.iter().find(|s| s["key"] == "usb2").unwrap()["ok"],
        true
    );

    // 采集器不可用：不回退容器目录，而是外挂硬盘读取失败项
    *disks_mode.lock().unwrap() = "error".to_string();
    let st_down = get_json(port, "/api/storage");
    let arr = st_down["storage"].as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["key"], "host");
    assert_eq!(arr[0]["ok"], false);
    assert!(arr[0]["error"].as_str().unwrap().contains("宿主机 /mnt"));

    drop(mock);
    let _ = std::fs::remove_dir_all(&data_dir);
}

#[test]
fn hidden_containers_excluded_from_docker_notices_but_raw_counts_unchanged() {
    let proxy = MockTcp::start(|path| {
        if path.starts_with("/containers/json") {
            (
                200,
                json!([
                    {"Id":"111111111111aaaa","Names":["/app"],"Image":"app:latest","State":"running","Status":"Up 2 hours (healthy)"},
                    {"Id":"222222222222bbbb","Names":["/stopped-a"],"Image":"redis:7","State":"exited","Status":"Exited (0) 2 hours ago"},
                    {"Id":"333333333333cccc","Names":["/stopped-b"],"Image":"nginx:1.27","State":"exited","Status":"Exited (1) 3 hours ago"}
                ])
                .to_string(),
            )
        } else if path.contains("/stats") {
            (200, "{}".to_string())
        } else {
            (404, "{}".to_string())
        }
    });
    let data_dir = temp_dir("nas-perf-hidden");
    let port = free_port();
    let _child = spawn_server(
        port,
        vec![
            ("DATA_DIR", data_dir.to_string_lossy().to_string()),
            (
                "HOST_NET_SOCKET",
                data_dir.join("missing-host.sock").to_string_lossy().to_string(),
            ),
            ("STORAGE_CACHE_MS", "0".to_string()),
            (
                "DOCKER_PROXY_URL",
                format!("http://127.0.0.1:{}", proxy.port),
            ),
            ("TC_API_URL", "http://127.0.0.1:9/api/tools".to_string()),
            (
                "TC_VERSION_URL",
                "http://127.0.0.1:9/api/version".to_string(),
            ),
        ],
    );
    wait_health(port);

    let m1 = get_json(port, "/api/metrics");
    assert_eq!(m1["docker"]["available"], true);
    assert_eq!(m1["docker"]["total"], 3);
    assert_eq!(m1["docker"]["running"], 1);
    assert_eq!(m1["docker"]["stopped"], 2);
    assert!(m1["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "docker:stopped:stopped-a"));
    assert!(m1["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "docker:stopped:stopped-b"));

    let (st, _) = post_json(port, "/api/docker/hide", &json!({"name":"stopped-a"}));
    assert_eq!(st, 200);
    let (st, _) = post_json(port, "/api/docker/hide", &json!({"name":"stopped-b"}));
    assert_eq!(st, 200);
    let m2 = get_json(port, "/api/metrics");
    assert_eq!(m2["hiddenContainers"], json!(["stopped-a", "stopped-b"]));
    assert_eq!(m2["docker"]["total"], 3);
    assert_eq!(m2["docker"]["running"], 1);
    assert_eq!(m2["docker"]["stopped"], 2);
    assert!(!m2["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"].as_str().unwrap().starts_with("docker:stopped:")));

    let (st, _) = post_json(port, "/api/docker/unhide", &json!({"all": true}));
    assert_eq!(st, 200);
    let m3 = get_json(port, "/api/metrics");
    assert!(m3["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "docker:stopped:stopped-a"));
    assert!(m3["notices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "docker:stopped:stopped-b"));

    drop(proxy);
    let _ = std::fs::remove_dir_all(&data_dir);
}

#[cfg(unix)]
#[test]
fn host_storage_cache_single_flight_ttl_and_down_not_cached() {
    let data_dir = temp_dir("nas-perf-storage");
    let sock = data_dir.join("host.sock");
    let disks_calls = Arc::new(AtomicUsize::new(0));
    let mode = Arc::new(std::sync::Mutex::new("ok".to_string()));
    let disks_calls2 = Arc::clone(&disks_calls);
    let mode2 = Arc::clone(&mode);
    let mock = MockUnix::start(sock.clone(), move |path| {
        if path.starts_with("/disks") {
            disks_calls2.fetch_add(1, Ordering::SeqCst);
            let mode = mode2.lock().unwrap().clone();
            let (status, payload) = if mode == "down" {
                (
                    503,
                    json!({"ok":false,"available":false,"error":"未挂载宿主机 /mnt（测试模拟）"}),
                )
            } else {
                (
                    200,
                    json!({"ok":true,"scope":"host-disks","available":true,"disks":[
                        {"key":"usb2","path":"/mnt/usb2","device":"/dev/sda1","fstype":"ext4","ok":true,"totalBytes":16_000_000_000_000u64,"usedBytes":8_000_000_000_000u64,"freeBytes":8_000_000_000_000u64,"usagePct":50}
                    ],"ts":1}),
                )
            };
            thread::sleep(Duration::from_millis(80));
            (status, payload.to_string())
        } else if path.starts_with("/net") {
            thread::sleep(Duration::from_millis(5));
            (
                200,
                json!({"ok":true,"scope":"wan","available":true,"interface":"eth0","rxTotalBytes":1000,"txTotalBytes":500,"interfaces":["eth0"]}).to_string(),
            )
        } else {
            (404, json!({"ok":false}).to_string())
        }
    });
    let port = free_port();
    let _child = spawn_server(
        port,
        vec![
            ("DATA_DIR", data_dir.to_string_lossy().to_string()),
            ("HOST_NET_SOCKET", sock.to_string_lossy().to_string()),
            ("STORAGE_CACHE_MS", "400".to_string()),
            ("DOCKER_PROXY_URL", "off".to_string()),
            ("TC_API_URL", "http://127.0.0.1:9/api/tools".to_string()),
            ("TC_VERSION_URL", "http://127.0.0.1:9/api/version".to_string()),
        ],
    );
    wait_health(port);

    // 冷启动并发：6 个 /api/storage + 1 个 /api/metrics 共享同一 in-flight 采集
    let mut handles = Vec::new();
    for _ in 0..6 {
        let h = thread::spawn(move || get_json(port, "/api/storage"));
        handles.push(h);
    }
    let hm = thread::spawn(move || get_json(port, "/api/metrics"));
    for h in handles {
        let r = h.join().unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(r["storage"][0]["key"], "usb2");
    }
    let rm = hm.join().unwrap();
    assert_eq!(rm["storage"][0]["key"], "usb2");
    assert_eq!(
        disks_calls.load(Ordering::SeqCst),
        1,
        "并发请求应只触发一次 /disks 采集"
    );

    // TTL 内命中缓存
    let cached = get_json(port, "/api/storage");
    assert_eq!(cached["storage"][0]["key"], "usb2");
    assert_eq!(disks_calls.load(Ordering::SeqCst), 1);

    // TTL 过期且采集器不可用：失败不写缓存
    thread::sleep(Duration::from_millis(520));
    *mode.lock().unwrap() = "down".to_string();
    let down = get_json(port, "/api/storage");
    assert_eq!(disks_calls.load(Ordering::SeqCst), 2);
    assert_eq!(down["storage"].as_array().unwrap().len(), 1);
    assert_eq!(down["storage"][0]["key"], "host");
    assert_eq!(down["storage"][0]["ok"], false);
    assert!(down["storage"][0]["error"]
        .as_str()
        .unwrap()
        .contains("宿主机 /mnt"));

    // 恢复后立即生效
    *mode.lock().unwrap() = "ok".to_string();
    let recovered = get_json(port, "/api/storage");
    assert_eq!(disks_calls.load(Ordering::SeqCst), 3);
    assert_eq!(recovered["storage"][0]["key"], "usb2");
    assert_eq!(recovered["storage"][0]["ok"], true);

    // 成功结果重新进入 TTL 缓存
    let again = get_json(port, "/api/storage");
    assert_eq!(again["storage"][0]["key"], "usb2");
    assert_eq!(disks_calls.load(Ordering::SeqCst), 3);

    drop(mock);
    let _ = std::fs::remove_dir_all(&data_dir);
}

#[test]
fn http_static_negotiation_boundaries_and_cross_site() {
    let port = free_port();
    let data_dir = temp_dir("nas-perf-http");
    let _child = spawn_server(
        port,
        vec![
            ("DATA_DIR", data_dir.to_string_lossy().to_string()),
            (
                "HOST_NET_SOCKET",
                data_dir.join("missing.sock").to_string_lossy().to_string(),
            ),
            ("STORAGE_CACHE_MS", "0".to_string()),
            ("DOCKER_PROXY_URL", "off".to_string()),
            ("TC_API_URL", "http://127.0.0.1:9/api/tools".to_string()),
            (
                "TC_VERSION_URL",
                "http://127.0.0.1:9/api/version".to_string(),
            ),
        ],
    );
    wait_health(port);

    // GET /：强 ETag、Last-Modified、no-cache、Content-Length
    let r1 = request(port, "GET", "/", &[], None).unwrap();
    assert_eq!(r1.status, 200);
    assert!(r1.header("content-type").unwrap().contains("text/html"));
    let etag = r1.header("etag").cloned().unwrap();
    assert_eq!(etag.len(), 18);
    assert!(etag.starts_with('"') && etag.ends_with('"'));
    let inner = &etag[1..etag.len() - 1];
    assert!(inner
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
    assert_eq!(r1.header("cache-control").unwrap(), "no-cache");
    assert!(r1.header("last-modified").is_some());
    let html = r1.text();
    assert!(html.contains("NAS 性能监控"));
    assert_eq!(
        r1.header("content-length").unwrap().parse::<usize>().unwrap(),
        r1.body.len()
    );

    // If-None-Match 弱匹配返回 304
    let r304 = request(
        port,
        "GET",
        "/",
        &[("If-None-Match", &format!("W/{}", etag))],
        None,
    )
    .unwrap();
    assert_eq!(r304.status, 304);
    assert!(r304.body.is_empty());

    // HEAD 返回头与 Content-Length、无 body
    let rh = request(port, "HEAD", "/", &[], None).unwrap();
    assert_eq!(rh.status, 200);
    assert_eq!(rh.header("etag").cloned().unwrap(), etag);
    assert_eq!(
        rh.header("content-length").unwrap().parse::<usize>().unwrap(),
        r1.body.len()
    );
    assert!(rh.body.is_empty());

    // 静态 JS 缓存 ETag 稳定
    let js1 = request(port, "GET", "/js/main.js", &[], None).unwrap();
    let js2 = request(port, "GET", "/js/main.js", &[], None).unwrap();
    assert_eq!(js1.status, 200);
    assert_eq!(js1.header("etag"), js2.header("etag"));
    assert!(js1.header("content-type").unwrap().contains("javascript"));

    // 目录穿越与未知路径拒绝
    let trav = request(port, "GET", "/js/..%2f..%2fserver.mjs", &[], None).unwrap();
    assert_eq!(trav.status, 404);
    assert_eq!(request(port, "GET", "/api/nope", &[], None).unwrap().status, 404);
    assert_eq!(
        request(port, "GET", "/not-exist.css", &[], None).unwrap().status,
        404
    );

    // 方法不允许
    let r405 = request(port, "PATCH", "/health", &[], None).unwrap();
    assert_eq!(r405.status, 405);
    assert_eq!(r405.header("allow").unwrap(), "GET, HEAD, POST");

    // 非法 JSON：400 不断连
    let bad = request(
        port,
        "POST",
        "/api/docker/hide",
        &[("Content-Type", "application/json")],
        Some(b"{bad"),
    )
    .unwrap();
    assert_eq!(bad.status, 400);
    assert!(bad.json()["error"].as_str().unwrap().contains("合法 JSON"));

    // 超大请求体：400 JSON "请求体过大"
    let big_payload = json!({"name": "x".repeat(4096 + 4096)}).to_string();
    let big = request(
        port,
        "POST",
        "/api/docker/hide",
        &[("Content-Type", "application/json")],
        Some(big_payload.as_bytes()),
    )
    .unwrap();
    assert_eq!(big.status, 400);
    assert_eq!(big.json()["error"], "请求体过大");

    // 跨站写入拒绝
    let cross = request(
        port,
        "POST",
        "/api/notices/restore",
        &[
            ("Content-Type", "application/json"),
            ("Sec-Fetch-Site", "cross-site"),
        ],
        Some(b"{}"),
    )
    .unwrap();
    assert_eq!(cross.status, 403);
    assert_eq!(cross.json()["error"], "禁止跨站写入");

    // 正常写入可用
    let ok = request(
        port,
        "POST",
        "/api/notices/restore",
        &[
            ("Content-Type", "application/json"),
            ("Sec-Fetch-Site", "same-origin"),
        ],
        Some(b"{}"),
    )
    .unwrap();
    assert_eq!(ok.status, 200);
    assert_eq!(ok.json()["ok"], true);

    let _ = std::fs::remove_dir_all(&data_dir);
}

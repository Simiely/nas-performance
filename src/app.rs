// 应用状态与用例编排：指标 / 存储 / Docker 缓存单飞、提醒策略、偏好写入。
use crate::config::Config;
use crate::docker::{self, DockerPrev};
use crate::host_sidecar::{self, NetPrev};
use crate::notices;
use crate::preferences::{self, MAX_HIDDEN_CONTAINERS, MAX_IGNORED_NOTICES};
use crate::procfs::{self, CpuState};
use crate::server::StaticCache;
use crate::thermal;
use crate::tools_center;
use crate::util::{jsn, opt_jsn, round2, str_of, truthy_opt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct AppError {
    pub status: u16,
    pub message: String,
}

impl AppError {
    pub fn new(status: u16, message: impl Into<String>) -> AppError {
        AppError {
            status,
            message: message.into(),
        }
    }
}

struct MetricsState {
    generation: u64,
    cache: Option<(Instant, Value)>,
    in_flight: bool,
}

struct StorageState {
    cache: Option<(Instant, Vec<Value>)>,
    in_flight: bool,
    seq: u64,
    last_result: Option<Vec<Value>>,
}

struct DockerState {
    cache: Option<(Instant, Value)>,
    in_flight: bool,
}

pub struct App {
    pub cfg: Config,
    metrics: Mutex<MetricsState>,
    metrics_cv: Condvar,
    storage: Mutex<StorageState>,
    storage_cv: Condvar,
    docker: Mutex<DockerState>,
    docker_cv: Condvar,
    docker_prev: Mutex<HashMap<String, DockerPrev>>,
    cpu: Mutex<CpuState>,
    cpu_model: Mutex<Option<String>>,
    net_prev: Mutex<Option<NetPrev>>,
    prefs_lock: Mutex<()>,
    pub static_cache: StaticCache,
}

impl App {
    pub fn new(cfg: Config) -> App {
        App {
            cfg,
            metrics: Mutex::new(MetricsState {
                generation: 0,
                cache: None,
                in_flight: false,
            }),
            metrics_cv: Condvar::new(),
            storage: Mutex::new(StorageState {
                cache: None,
                in_flight: false,
                seq: 0,
                last_result: None,
            }),
            storage_cv: Condvar::new(),
            docker: Mutex::new(DockerState {
                cache: None,
                in_flight: false,
            }),
            docker_cv: Condvar::new(),
            docker_prev: Mutex::new(HashMap::new()),
            cpu: Mutex::new(CpuState::new()),
            cpu_model: Mutex::new(None),
            net_prev: Mutex::new(None),
            prefs_lock: Mutex::new(()),
            static_cache: StaticCache::new(),
        }
    }

    pub fn invalidate_metrics(&self) {
        if let Ok(mut st) = self.metrics.lock() {
            st.generation += 1;
            st.cache = None;
        }
    }

    pub fn get_metrics(&self) -> Value {
        let mut st = self.metrics.lock().unwrap();
        loop {
            if let Some((at, data)) = &st.cache {
                if at.elapsed() < Duration::from_millis(500) {
                    return data.clone();
                }
            }
            if st.in_flight {
                st = self.metrics_cv.wait(st).unwrap();
                continue;
            }
            let gen = st.generation;
            st.in_flight = true;
            drop(st);
            let data = self.compute_metrics();
            let mut st = self.metrics.lock().unwrap();
            st.in_flight = false;
            if st.generation == gen {
                st.cache = Some((Instant::now(), data.clone()));
            }
            self.metrics_cv.notify_all();
            return data;
        }
    }

    fn compute_metrics(&self) -> Value {
        let cpu_model = {
            let mut m = self.cpu_model.lock().unwrap();
            if m.is_none() {
                *m = Some(procfs::read_cpu_model());
            }
            m.clone().unwrap_or_default()
        };
        let cores = procfs::cpu_cores();
        let load = procfs::read_loadavg();
        let (usage, per_core) = {
            let mut cpu = self.cpu.lock().unwrap();
            cpu.sample()
        };
        let memory = procfs::read_memory();
        let thermal = thermal::read_thermal();

        let (storage_items, network, tools, ver, docker) = std::thread::scope(|scope| {
            let hs = scope.spawn(|| self.get_storage());
            let hn = scope.spawn(|| {
                let mut prev = self.net_prev.lock().unwrap();
                host_sidecar::sample_network(&self.cfg, &mut prev)
            });
            let ht = scope.spawn(|| tools_center::collect_tools(&self.cfg));
            let hv = scope.spawn(|| tools_center::fetch_tc_version(&self.cfg));
            let hd = scope.spawn(|| self.get_docker());
            (
                hs.join().unwrap_or_default(),
                hn.join().unwrap_or(Value::Null),
                ht.join().unwrap_or_else(|_| json!({})),
                hv.join().unwrap_or(None),
                hd.join().unwrap_or(Value::Null),
            )
        });

        let cpu_val = json!({
            "usagePct": opt_jsn(usage),
            "perCorePct": per_core.iter().map(|v| jsn(*v)).collect::<Vec<_>>(),
            "load1": jsn(round2(load[0])),
            "load5": jsn(round2(load[1])),
            "load15": jsn(round2(load[2])),
            "cores": cores,
        });
        let storage_val = Value::Array(storage_items.clone());
        let ignored_ids = preferences::read_ignored_notice_ids(&self.cfg);
        let ignored_set: HashSet<&str> = ignored_ids.iter().map(|s| s.as_str()).collect();
        let hidden = preferences::read_hidden_container_names(&self.cfg);
        let all_notices = notices::build_notices(
            &cpu_val,
            &memory,
            &storage_val,
            &network,
            &thermal,
            &tools,
            &docker,
            &hidden,
        );
        let visible_notices: Vec<Value> = all_notices
            .into_iter()
            .filter(|n| {
                n.get("id")
                    .and_then(|v| v.as_str())
                    .map(|id| !ignored_set.contains(id))
                    .unwrap_or(true)
            })
            .collect();

        let net_available = matches!(network.get("available"), Some(Value::Bool(true)));
        let net_note = if net_available {
            format!(
                "网络统计路由器 WAN 口（{}）实时出入流量，由宿主机网络命名空间只读采集",
                network
                    .get("interface")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
            )
        } else {
            let err = network
                .get("error")
                .filter(|v| truthy_opt(Some(v)))
                .map(str_of)
                .unwrap_or_else(|| "采集器未连接".to_string());
            format!("WAN 流量暂不可用：{}", err)
        };
        let platform = if cfg!(target_os = "linux") {
            "linux"
        } else if cfg!(windows) {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            std::env::consts::OS
        };
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            "x86" => "ia32",
            other => other,
        };
        json!({
            "ok": true,
            "ts": crate::util::unix_ms(),
            "generatedAt": crate::util::iso_utc_now(),
            "system": {
                "runtime": "Tools Center Docker 容器",
                "platform": platform,
                "arch": arch,
                "node": Value::Null,
                "cpuModel": cpu_model,
                "cores": cores,
                "loadavg": procfs::rounded_loadavg(load),
                "uptimeSec": jsn(procfs::read_uptime_sec()),
                "tcVersion": tools_center::tc_version_value(ver.as_ref()),
            },
            "cpu": cpu_val,
            "memory": memory,
            "storage": storage_items,
            "network": network,
            "thermal": thermal,
            "smart": {
                "available": false,
                "reason": "容器内无 smartctl / 磁盘设备访问权限（需宿主机采集）",
                "disks": [],
            },
            "tools": tools,
            "docker": docker,
            "notices": visible_notices,
            "ignoredNoticeCount": ignored_ids.len(),
            "hiddenContainers": hidden,
            "notes": [
                "CPU / 内存来自整机 /proc 视图；Docker 容器数据经只读代理读取，CPU 为整机占比",
                net_note,
                "温度取容器可见 thermal / hwmon 最高值；外挂硬盘容量由宿主机只读 sidecar 采集 /mnt/usb* 挂载点，SMART 需宿主机权限",
            ],
        })
    }

    pub fn get_storage(&self) -> Vec<Value> {
        let ttl = self.cfg.storage_cache_ms;
        let mut st = self.storage.lock().unwrap();
        loop {
            if ttl > 0 {
                if let Some((at, data)) = &st.cache {
                    if at.elapsed() < Duration::from_millis(ttl as u64) {
                        return data.clone();
                    }
                }
            }
            if st.in_flight {
                let seen_seq = st.seq;
                let next = self.storage_cv.wait(st).unwrap();
                st = next;
                if st.seq != seen_seq {
                    if let Some(r) = &st.last_result {
                        return r.clone();
                    }
                }
                continue;
            }
            st.in_flight = true;
            drop(st);
            let data = host_sidecar::fetch_storage_fresh(&self.cfg);
            let sidecar_down = data.len() == 1
                && data[0].get("key").and_then(|v| v.as_str()) == Some("host")
                && matches!(data[0].get("ok"), Some(Value::Bool(false)));
            let mut st = self.storage.lock().unwrap();
            st.in_flight = false;
            st.seq = st.seq.wrapping_add(1);
            st.last_result = Some(data.clone());
            if !sidecar_down {
                st.cache = Some((Instant::now(), data.clone()));
            }
            self.storage_cv.notify_all();
            return data;
        }
    }

    pub fn get_docker(&self) -> Value {
        let mut st = self.docker.lock().unwrap();
        loop {
            if let Some((at, data)) = &st.cache {
                if at.elapsed() < Duration::from_millis(3000) {
                    return data.clone();
                }
            }
            if st.in_flight {
                st = self.docker_cv.wait(st).unwrap();
                continue;
            }
            st.in_flight = true;
            drop(st);
            let data = docker::collect_docker(&self.cfg, &self.docker_prev);
            let mut st = self.docker.lock().unwrap();
            st.in_flight = false;
            st.cache = Some((Instant::now(), data.clone()));
            self.docker_cv.notify_all();
            return data;
        }
    }

    pub fn ignore_notice(&self, raw_id: Option<&Value>) -> Result<Value, AppError> {
        let _guard = self.prefs_lock.lock().unwrap();
        let id = preferences::raw_id_of(raw_id);
        if !preferences::is_valid_notice_id(&id) {
            return Err(AppError::new(400, "无效的提醒 ID"));
        }
        let mut ids = preferences::read_ignored_notice_ids(&self.cfg);
        if !ids.iter().any(|x| x == &id) {
            if ids.len() >= MAX_IGNORED_NOTICES {
                return Err(AppError::new(
                    400,
                    format!("忽略列表已满（最多 {} 项）", MAX_IGNORED_NOTICES),
                ));
            }
            ids.push(id.clone());
            if preferences::write_ignored_notice_ids(&self.cfg, &ids).is_err() {
                return Err(AppError::new(500, "保存忽略设置失败"));
            }
        }
        self.invalidate_metrics();
        Ok(json!({
            "ok": true,
            "id": id,
            "ignoredNoticeCount": ids.len(),
        }))
    }

    pub fn restore_notices(&self) -> Result<Value, AppError> {
        let _guard = self.prefs_lock.lock().unwrap();
        if preferences::write_ignored_notice_ids(&self.cfg, &[]).is_err() {
            return Err(AppError::new(500, "恢复忽略设置失败"));
        }
        self.invalidate_metrics();
        Ok(json!({"ok": true, "ignoredNoticeCount": 0}))
    }

    pub fn hide_docker(&self, raw_name: Option<&Value>) -> Result<Value, AppError> {
        let _guard = self.prefs_lock.lock().unwrap();
        let name = preferences::raw_id_of(raw_name);
        if !preferences::is_valid_container_name(&name) {
            return Err(AppError::new(400, "无效的容器名"));
        }
        let mut names = preferences::read_hidden_container_names(&self.cfg);
        if !names.iter().any(|x| x == &name) {
            if names.len() >= MAX_HIDDEN_CONTAINERS {
                return Err(AppError::new(
                    400,
                    format!("隐藏列表已满（最多 {} 项）", MAX_HIDDEN_CONTAINERS),
                ));
            }
            names.push(name.clone());
            if preferences::write_hidden_container_names(&self.cfg, &names).is_err() {
                return Err(AppError::new(500, "保存隐藏设置失败"));
            }
        }
        self.invalidate_metrics();
        Ok(json!({
            "ok": true,
            "name": name,
            "hiddenContainers": names,
            "hiddenContainerCount": names.len(),
        }))
    }

    pub fn unhide_docker(&self, body: &Value) -> Result<Value, AppError> {
        let _guard = self.prefs_lock.lock().unwrap();
        let all = matches!(body.get("all"), Some(Value::Bool(true)));
        let names: Vec<String> = if all {
            Vec::new()
        } else {
            let name = preferences::raw_id_of(body.get("name"));
            if !preferences::is_valid_container_name(&name) {
                return Err(AppError::new(400, "无效的容器名"));
            }
            preferences::read_hidden_container_names(&self.cfg)
                .into_iter()
                .filter(|x| x != &name)
                .collect()
        };
        let clean = match preferences::write_hidden_container_names(&self.cfg, &names) {
            Ok(c) => c,
            Err(_) => return Err(AppError::new(500, "保存隐藏设置失败")),
        };
        self.invalidate_metrics();
        Ok(json!({
            "ok": true,
            "hiddenContainers": clean,
            "hiddenContainerCount": clean.len(),
        }))
    }
}



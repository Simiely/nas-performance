// 环境变量与路径配置（与旧 src/config.mjs 语义一致）。
use crate::util::parse_int_prefix;
use std::env;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub public_dir: PathBuf,
    pub data_dir: PathBuf,
    pub ignored_notices_path: PathBuf,
    pub hidden_containers_path: PathBuf,
    pub tc_api_url: String,
    pub tc_version_url: String,
    pub docker_proxy_url: String,
    pub storage_cache_ms: i64,
    pub host_net_socket: PathBuf,
}

fn env_string(key: &str) -> Option<String> {
    env::var(key).ok().filter(|v| !v.is_empty())
}

fn resolve_public_dir() -> PathBuf {
    if let Some(root) = env_string("NAS_PERF_ROOT") {
        return PathBuf::from(root).join("public");
    }
    if let Some(pub_dir) = env_string("PUBLIC_DIR") {
        return PathBuf::from(pub_dir);
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            if parent.file_name().map(|n| n == "bin").unwrap_or(false) {
                if let Some(root) = parent.parent() {
                    return root.join("public");
                }
            }
        }
    }
    env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("public")
}

impl Config {
    pub fn from_env(port_override: Option<u16>) -> Config {
        let env_port = env_string("PORT").and_then(|s| s.trim().parse::<u16>().ok());
        let port = port_override.or(env_port).unwrap_or(8140);
        let tc_port = env_string("TC_PORT")
            .or_else(|| env_string("TOOLS_CENTER_PORT"))
            .unwrap_or_else(|| "8080".to_string());
        let tc_api_url = env_string("TC_API_URL")
            .unwrap_or_else(|| format!("http://127.0.0.1:{}/api/tools", tc_port));
        let tc_version_url = env_string("TC_VERSION_URL")
            .unwrap_or_else(|| format!("http://127.0.0.1:{}/api/version", tc_port));
        let data_dir = env_string("DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/app/data"));
        let docker_proxy_url = match env::var("DOCKER_PROXY_URL").ok().as_deref() {
            Some("off") | Some("false") | Some("0") => String::new(),
            Some(other) if !other.is_empty() => other.trim_end_matches('/').to_string(),
            _ => "http://docker-proxy:2375".to_string(),
        };
        let storage_cache_ms = env::var("STORAGE_CACHE_MS")
            .ok()
            .map(|raw| parse_int_prefix(&raw).unwrap_or(5000).max(0))
            .unwrap_or(5000);
        let host_net_socket = env_string("HOST_NET_SOCKET")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/app/data/host-net.sock"));
        Config {
            port,
            public_dir: resolve_public_dir(),
            ignored_notices_path: data_dir.join("ignored-notices.json"),
            hidden_containers_path: data_dir.join("hidden-containers.json"),
            data_dir,
            tc_api_url,
            tc_version_url,
            docker_proxy_url,
            storage_cache_ms,
            host_net_socket,
        }
    }
}

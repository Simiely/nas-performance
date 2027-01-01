// nas-performance 入口：
//   nas-performance <port>          → 主服务（127.0.0.1:<port>）
//   nas-performance net-exporter    → host 网络命名空间 sidecar（Unix socket）
#![cfg_attr(not(unix), allow(dead_code))]
mod app;
mod config;
mod docker;
mod exporter;
mod host_sidecar;
mod http_client;
mod http_core;
mod notices;
mod preferences;
mod procfs;
mod server;
mod storage;
mod thermal;
mod tools_center;
mod util;

use app::App;
use config::Config;
use std::env;
use std::net::TcpListener;
use std::sync::Arc;

fn main() {
    let args: Vec<String> = env::args().collect();
    if let Some(mode) = args.get(1) {
        if mode == "net-exporter" || mode == "--net-exporter" {
            let cfg = exporter::ExporterConfig::from_env();
            exporter::serve_exporter(cfg);
            return;
        }
    }
    let port_override = args
        .get(1)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<u16>().ok());
    let config = Config::from_env(port_override);
    let port = config.port;
    let app = Arc::new(App::new(config));
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap_or_else(|e| {
        eprintln!("[nas-performance] 无法监听 127.0.0.1:{}: {}", port, e);
        std::process::exit(1);
    });
    println!("[nas-performance] listening on http://127.0.0.1:{}", port);
    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let app = Arc::clone(&app);
                std::thread::spawn(move || server::handle_connection(app, stream));
            }
            Err(_) => continue,
        }
    }
}

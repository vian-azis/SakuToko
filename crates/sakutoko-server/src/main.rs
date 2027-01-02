use std::path::PathBuf;

use sakutoko_core::db::Database;
use sakutoko_server::state::detect_lan_ips;
use sakutoko_server::{ServerConfig, WifiServerManager};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("sakutoko_server=info,tower_http=info")),
        )
        .init();

    let cfg = parse_args();
    let db = match cfg.data_dir.as_deref() {
        Some(dir) => Database::open_at_dir(dir),
        None => Database::open_default(),
    };
    let db = match db {
        Ok(d) => d,
        Err(e) => {
            eprintln!("Gagal membuka database SakuToko: {e}");
            std::process::exit(1);
        }
    };

    let web_dist = cfg.web_dist.or_else(auto_detect_web_dist);
    let manager = match WifiServerManager::new(db, web_dist.clone(), cfg.host.clone(), cfg.port) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("Gagal menginisialisasi server SakuToko: {e}");
            std::process::exit(1);
        }
    };

    let status = match manager.start_with_host(&cfg.host, cfg.port).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "Gagal menjalankan server pada {}:{} - {e}",
                cfg.host, cfg.port
            );
            std::process::exit(1);
        }
    };

    let lan_ips = detect_lan_ips();
    println!("╔══════════════════════════════════════════════════════════╗");
    println!("║              SakuToko Server Siap Digunakan              ║");
    println!("╠══════════════════════════════════════════════════════════╣");
    println!("║ Lokal   : http://127.0.0.1:{:<29} ║", status.port);
    for ip in &lan_ips {
        let line = format!("http://{ip}:{}", status.port);
        println!("║ WiFi LAN: {:<46} ║", line);
    }
    println!(
        "║ Data Dir: {:<46} ║",
        truncate_display(&manager.state().db.data_dir().to_string_lossy(), 46)
    );
    if let Some(dist) = web_dist {
        println!(
            "║ Web Dist: {:<46} ║",
            truncate_display(&dist.to_string_lossy(), 46)
        );
    } else {
        println!("║ Web Dist: (API saja - gunakan --web-dist untuk UI)       ║");
    }
    println!("╚══════════════════════════════════════════════════════════╝");
    println!("Tekan Ctrl+C untuk menghentikan server dengan aman.");

    shutdown_signal().await;
    let _ = manager.shutdown().await;
    println!("Server SakuToko berhenti dengan aman.");
}

struct CliArgs {
    host: String,
    port: u16,
    data_dir: Option<PathBuf>,
    web_dist: Option<PathBuf>,
}

fn parse_args() -> CliArgs {
    let mut host = std::env::var("SAKUTOKO_HOST")
        .or_else(|_| std::env::var("TOKOLOKA_HOST"))
        .unwrap_or_else(|_| "0.0.0.0".to_string());
    let mut port: u16 = std::env::var("SAKUTOKO_PORT")
        .or_else(|_| std::env::var("TOKOLOKA_PORT"))
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8787);
    let mut data_dir = None;
    let mut web_dist = std::env::var_os("SAKUTOKO_WEB_DIST")
        .or_else(|| std::env::var_os("TOKOLOKA_WEB_DIST"))
        .map(PathBuf::from);

    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--host" => {
                if let Some(v) = args.get(i + 1) {
                    host = v.clone();
                    i += 1;
                }
            }
            "--port" => {
                if let Some(v) = args.get(i + 1) {
                    if let Ok(p) = v.parse() {
                        port = p;
                    } else {
                        eprintln!("Port tidak valid: {v}");
                        std::process::exit(2);
                    }
                    i += 1;
                }
            }
            "--data-dir" => {
                if let Some(v) = args.get(i + 1) {
                    data_dir = Some(PathBuf::from(v));
                    i += 1;
                }
            }
            "--web-dist" => {
                if let Some(v) = args.get(i + 1) {
                    web_dist = Some(PathBuf::from(v));
                    i += 1;
                }
            }
            "--help" | "-h" => {
                let defaults = ServerConfig::default();
                println!(
                    "Pemakaian: sakutoko-server [--host {}] [--port {}] [--data-dir PATH] [--web-dist PATH]",
                    defaults.host, defaults.port
                );
                std::process::exit(0);
            }
            other => {
                eprintln!("Argumen tidak dikenal: {other}. Gunakan --help untuk panduan.");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    CliArgs {
        host,
        port,
        data_dir,
        web_dist,
    }
}

fn auto_detect_web_dist() -> Option<PathBuf> {
    let candidates = [PathBuf::from("web/dist"), PathBuf::from("../web/dist")];
    candidates
        .into_iter()
        .find(|p| p.join("index.html").exists())
}

fn truncate_display(s: &str, max_len: usize) -> String {
    if s.chars().count() <= max_len {
        s.to_string()
    } else {
        let keep = max_len.saturating_sub(3);
        let tail: String = s
            .chars()
            .rev()
            .take(keep)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        format!("...{tail}")
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

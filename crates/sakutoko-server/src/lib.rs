pub mod auth_mw;
pub mod error;
pub mod routes;
pub mod state;
pub mod ws;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use sakutoko_core::auth;
use sakutoko_core::db::Database;
use sakutoko_core::error::{AppError, AppResult};
use sakutoko_core::models::{AuthContext, PairedDevice, UserRole};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};
use tokio::task::JoinHandle;

pub use state::{
    detect_lan_ips, AppState, ListPrintersHook, PairingCodeResponse, RemotePrintHook,
    WifiServerStatus,
};

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub web_dist: Option<PathBuf>,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: "0.0.0.0".to_string(),
            port: 8787,
            web_dist: None,
        }
    }
}

struct RunningServer {
    shutdown_tx: oneshot::Sender<()>,
    task: JoinHandle<()>,
    host: String,
    port: u16,
}

/// Pengelola lifecycle server HTTP/WebSocket WiFi lokal SakuToko.
#[derive(Clone)]
pub struct WifiServerManager {
    state: AppState,
    running: Arc<Mutex<Option<RunningServer>>>,
}

impl WifiServerManager {
    pub fn new(
        db: Database,
        web_dist: Option<PathBuf>,
        default_host: impl Into<String>,
        default_port: u16,
    ) -> AppResult<Self> {
        let state = AppState::new(db, web_dist, default_host.into(), default_port)?;
        Ok(Self {
            state,
            running: Arc::new(Mutex::new(None)),
        })
    }

    pub fn state(&self) -> AppState {
        self.state.clone()
    }

    pub fn router(&self) -> Router {
        routes::build_router(self.state.clone())
    }

    pub async fn start(&self, port: u16) -> AppResult<WifiServerStatus> {
        self.start_with_host("0.0.0.0", port).await
    }

    /// Mencoba port utama lalu otomatis mencari port kosong berikutnya bila port utama sedang dipakai.
    pub async fn start_auto_port(
        &self,
        host: &str,
        preferred_port: u16,
        max_attempts: u16,
    ) -> AppResult<WifiServerStatus> {
        let attempts = max_attempts.max(1);
        let mut last_err = None;
        for offset in 0..attempts {
            let candidate = preferred_port.saturating_add(offset);
            if candidate == 0 {
                continue;
            }
            match self.start_with_host(host, candidate).await {
                Ok(status) => return Ok(status),
                Err(err) => last_err = Some(err),
            }
        }
        Err(last_err.unwrap_or_else(|| {
            AppError::Io(format!(
                "Tidak ditemukan port kosong mulai dari {preferred_port}"
            ))
        }))
    }

    pub fn set_remote_print_hook(&self, hook: RemotePrintHook) {
        self.state.set_remote_print_hook(hook);
    }

    pub fn set_list_printers_hook(&self, hook: ListPrintersHook) {
        self.state.set_list_printers_hook(hook);
    }

    pub fn set_startup_notice(&self, notice: Option<String>) {
        self.state.set_startup_notice(notice);
    }

    async fn stop_running_server(&self, mut server: RunningServer) {
        let _ = self.state.ws_shutdown_tx.send(());
        let _ = server.shutdown_tx.send(());
        if tokio::time::timeout(std::time::Duration::from_secs(3), &mut server.task)
            .await
            .is_err()
        {
            server.task.abort();
            let _ = server.task.await;
        }
        self.state.clear_connected_devices();
    }

    async fn spawn_listener(&self, host: &str, port: u16) -> AppResult<RunningServer> {
        let bind_addr: SocketAddr = format!("{host}:{port}").parse().map_err(|e| {
            tracing::error!("Alamat bind jaringan tidak valid ({host}:{port}): {e}");
            AppError::Validation(format!("Alamat jaringan tidak valid ({host}:{port})."))
        })?;

        let listener = TcpListener::bind(bind_addr).await.map_err(|e| {
            tracing::warn!("Gagal membuka TCP listener pada {host}:{port}: {e}");
            AppError::Io(format!(
                "Port {port} tidak dapat digunakan karena sedang dipakai aplikasi lain."
            ))
        })?;
        let actual_port = listener.local_addr()?.port();
        let router = self.router();

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let serve = axum::serve(listener, service).with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            });
            if let Err(err) = serve.await {
                tracing::error!("Kesalahan server HTTP/WS SakuToko: {err}");
            }
        });

        Ok(RunningServer {
            shutdown_tx,
            task,
            host: host.to_string(),
            port: actual_port,
        })
    }

    pub async fn start_with_host(&self, host: &str, port: u16) -> AppResult<WifiServerStatus> {
        let mut guard = self.running.lock().await;
        let want_lan = state::is_lan_host(host);
        if let Some(ref active) = *guard {
            let rt = self.state.runtime_info();
            if active.port == port
                && active.host == host
                && rt.running
                && rt.lan_enabled == want_lan
            {
                return self.state.build_wifi_status();
            }
        }

        // Hentikan listener sebelumnya (termasuk mode loopback) secara bersih sebelum bind baru.
        let prev = guard.take();
        let prev_port = prev.as_ref().map(|p| p.port);
        if let Some(prev_server) = prev {
            self.stop_running_server(prev_server).await;
        }

        match self.spawn_listener(host, port).await {
            Ok(server) => {
                let actual_port = server.port;
                self.state
                    .set_running_mode(true, want_lan, host.to_string(), actual_port);
                *guard = Some(server);
                self.state.build_wifi_status()
            }
            Err(err) => {
                // Upaya terbaik memulihkan listener loopback lokal agar fitur Desktop tetap hidup.
                if let Some(restore_port) = prev_port {
                    if let Ok(restored) = self.spawn_listener("127.0.0.1", restore_port).await {
                        let local_port = restored.port;
                        self.state.set_running_mode(
                            false,
                            false,
                            "127.0.0.1".to_string(),
                            local_port,
                        );
                        *guard = Some(restored);
                        return Err(err);
                    }
                }
                self.state
                    .set_running_mode(false, false, host.to_string(), port);
                Err(err)
            }
        }
    }

    /// Mematikan akses WiFi LAN (`0.0.0.0`) dan beralih ke mode loopback lokal (`127.0.0.1`)
    /// agar endpoint Desktop (/api/media, struk, label, Excel, unggah) tetap berfungsi penuh
    /// sementara seluruh koneksi HP jarak jauh diputus.
    pub async fn stop(&self) -> AppResult<WifiServerStatus> {
        let mut guard = self.running.lock().await;
        if let Some(ref active) = *guard {
            let rt = self.state.runtime_info();
            if active.host == "127.0.0.1" && !rt.running && !rt.lan_enabled {
                return self.state.build_wifi_status();
            }
        }

        let prev = guard.take();
        let target_port = prev
            .as_ref()
            .map(|p| p.port)
            .unwrap_or_else(|| self.state.runtime_info().port);

        if let Some(server) = prev {
            self.stop_running_server(server).await;
        }

        let loopback_server = match self.spawn_listener("127.0.0.1", target_port).await {
            Ok(srv) => Some(srv),
            Err(_) => self.spawn_listener("127.0.0.1", 0).await.ok(),
        };

        if let Some(srv) = loopback_server {
            let local_port = srv.port;
            self.state
                .set_running_mode(false, false, "127.0.0.1".to_string(), local_port);
            *guard = Some(srv);
        } else {
            self.state
                .set_running_mode(false, false, "127.0.0.1".to_string(), target_port);
        }

        self.state.build_wifi_status()
    }

    /// Menghentikan server HTTP/WS secara penuh tanpa menyalakan ulang listener loopback
    /// (digunakan saat proses standalone berhenti lewat Ctrl+C / SIGTERM).
    pub async fn shutdown(&self) -> AppResult<WifiServerStatus> {
        let prev = self.running.lock().await.take();
        if let Some(server) = prev {
            let prev_host = server.host.clone();
            let prev_port = server.port;
            self.stop_running_server(server).await;
            self.state
                .set_running_mode(false, false, prev_host, prev_port);
            return self.state.build_wifi_status();
        }
        let rt = self.state.runtime_info();
        self.state.set_running_mode(false, false, rt.host, rt.port);
        self.state.build_wifi_status()
    }

    pub fn status(&self) -> AppResult<WifiServerStatus> {
        self.state.build_wifi_status()
    }

    pub fn create_pairing_code(
        &self,
        actor: &AuthContext,
        role: UserRole,
        permissions: Vec<String>,
        ttl_secs: Option<i64>,
        preferred_ip: Option<&str>,
    ) -> AppResult<PairingCodeResponse> {
        self.state
            .create_pairing_code(actor, role, permissions, ttl_secs, preferred_ip)
    }

    pub fn list_devices(&self) -> AppResult<Vec<PairedDevice>> {
        let mut devices = auth::list_paired_devices(&self.state.db)?;
        for dev in &mut devices {
            dev.online = self.state.is_device_online(&dev.id);
        }
        Ok(devices)
    }

    pub fn revoke_device(&self, actor: &AuthContext, device_id: &str) -> AppResult<()> {
        auth::revoke_paired_device(&self.state.db, actor, device_id)?;
        self.state.notify_device_revoked(device_id);
        Ok(())
    }
}

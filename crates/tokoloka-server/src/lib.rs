pub mod auth_mw;
pub mod error;
pub mod routes;
pub mod state;
pub mod ws;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use chrono::Utc;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};
use tokio::task::JoinHandle;
use tokoloka_core::auth;
use tokoloka_core::db::Database;
use tokoloka_core::error::{AppError, AppResult};
use tokoloka_core::models::{AuthContext, PairedDevice, UserRole};

pub use state::{detect_lan_ips, AppState, PairingCodeResponse, RemotePrintHook, WifiServerStatus};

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

/// Pengelola lifecycle server HTTP/WebSocket WiFi lokal TokoLoka.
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

    pub fn set_startup_notice(&self, notice: Option<String>) {
        self.state.set_startup_notice(notice);
    }

    pub async fn start_with_host(&self, host: &str, port: u16) -> AppResult<WifiServerStatus> {
        let mut guard = self.running.lock().await;
        if let Some(ref active) = *guard {
            if active.port == port && active.host == host {
                return self.build_status(true, &active.host, active.port);
            }
            // Stop previous listener cleanly before binding the new port.
            if let Some(prev) = guard.take() {
                let _ = prev.shutdown_tx.send(());
                let _ = prev.task.await;
                self.state.set_running(false, prev.host, prev.port);
            }
        }

        let bind_addr: SocketAddr = format!("{host}:{port}").parse().map_err(|e| {
            AppError::Validation(format!("Alamat bind tidak valid ({host}:{port}): {e}"))
        })?;

        let listener = TcpListener::bind(bind_addr).await.map_err(|e| {
            AppError::Io(format!(
                "Tidak dapat membuka port {port} di {host} (mungkin sudah dipakai aplikasi lain): {e}"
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
                tracing::error!("Kesalahan server HTTP/WS TokoLoka: {err}");
            }
        });

        self.state.set_running(true, host.to_string(), actual_port);
        *guard = Some(RunningServer {
            shutdown_tx,
            task,
            host: host.to_string(),
            port: actual_port,
        });

        self.build_status(true, host, actual_port)
    }

    pub async fn stop(&self) -> AppResult<WifiServerStatus> {
        let prev = self.running.lock().await.take();
        if let Some(server) = prev {
            let _ = server.shutdown_tx.send(());
            let _ = server.task.await;
            self.state
                .set_running(false, server.host.clone(), server.port);
            return self.build_status(false, &server.host, server.port);
        }
        let rt = self.state.runtime_info();
        self.state.set_running(false, rt.host.clone(), rt.port);
        self.build_status(false, &rt.host, rt.port)
    }

    pub fn status(&self) -> AppResult<WifiServerStatus> {
        let rt = self.state.runtime_info();
        self.build_status(rt.running, &rt.host, rt.port)
    }

    fn build_status(&self, running: bool, host: &str, port: u16) -> AppResult<WifiServerStatus> {
        let lan_ips = detect_lan_ips();
        let primary_ip = lan_ips
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let url = format!("http://{primary_ip}:{port}");
        let active_devices = auth::list_paired_devices(&self.state.db)?
            .into_iter()
            .filter(|d| d.approved && d.revoked_at.is_none())
            .count();

        Ok(WifiServerStatus {
            running,
            host: host.to_string(),
            port,
            lan_ips,
            primary_ip,
            url,
            connected_clients: self.state.connected_ws_count(),
            active_devices,
        })
    }

    pub fn create_pairing_code(
        &self,
        actor: &AuthContext,
        role: UserRole,
        permissions: Vec<String>,
        ttl_secs: Option<i64>,
        preferred_ip: Option<&str>,
    ) -> AppResult<PairingCodeResponse> {
        let ttl = ttl_secs.unwrap_or(300).clamp(60, 900);
        let safe_perms = state::sanitize_permissions(&permissions);
        let expires_at = (Utc::now() + chrono::Duration::seconds(ttl))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();

        // Buat kode 6 digit unik yang di-HMAC (plaintext tidak pernah disimpan di DB).
        let mut last_err = None;
        let mut chosen_code = String::new();
        let mut chosen_id = String::new();
        for _ in 0..8 {
            let code = state::generate_6_digit_code();
            let code_hmac = self.state.hmac_pairing_code(&code)?;
            match auth::create_pairing_code_record(
                &self.state.db,
                &code_hmac,
                role,
                &safe_perms,
                &actor.user_id,
                &expires_at,
            ) {
                Ok(rec) => {
                    chosen_code = code;
                    chosen_id = rec.id;
                    last_err = None;
                    break;
                }
                Err(e) => {
                    last_err = Some(e);
                }
            }
        }
        if let Some(err) = last_err {
            return Err(err);
        }

        let lan_ips = detect_lan_ips();
        let chosen_ip = preferred_ip
            .filter(|ip| lan_ips.iter().any(|cand| cand == ip))
            .map(str::to_string)
            .or_else(|| lan_ips.first().cloned())
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let rt = self.state.runtime_info();
        let url = format!("http://{chosen_ip}:{}/pair?code={chosen_code}", rt.port);
        let qr_svg = state::render_qr_svg(&url)?;

        Ok(PairingCodeResponse {
            id: chosen_id,
            pairing_code: chosen_code,
            url,
            qr_svg,
            expires_at,
            ttl_secs: ttl,
            role,
            permissions: safe_perms,
            lan_ips,
        })
    }

    pub fn list_devices(&self) -> AppResult<Vec<PairedDevice>> {
        auth::list_paired_devices(&self.state.db)
    }

    pub fn revoke_device(&self, actor: &AuthContext, device_id: &str) -> AppResult<()> {
        auth::revoke_paired_device(&self.state.db, actor, device_id)?;
        self.state.notify_device_revoked(device_id);
        Ok(())
    }
}

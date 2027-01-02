use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use parking_lot::{Mutex, RwLock};
use qrcode::render::svg;
use qrcode::QrCode;
use rand::rngs::OsRng;
use rand::RngCore;
use sakutoko_core::auth;
use sakutoko_core::db::{now_iso, Database};
use sakutoko_core::error::{AppError, AppResult};
use sakutoko_core::models::{AuthContext, UserRole};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;

type HmacSha256 = Hmac<Sha256>;

const KV_HMAC_SECRET: &str = "wifi_hmac_secret";
const KV_DISPLAY_TOKEN: &str = "wifi_display_token";
const SESSION_TTL_SECS: i64 = 60 * 60 * 24; // 24 jam
const PAIR_MAX_ATTEMPTS: usize = 10;
const PAIR_WINDOW: Duration = Duration::from_secs(300);
const PAIR_REPLAY_WINDOW: Duration = Duration::from_secs(15);
const PAIR_REPLAY_MAX_USES: u8 = 2;
const AUTH_FAILURE_WINDOW: Duration = Duration::from_secs(300);
const DEVICE_TOUCH_INTERVAL: Duration = Duration::from_secs(30);

pub const ALLOWED_PERMISSIONS: &[&str] = &[
    "scanner_only",
    "stock_view",
    "stock_opname",
    "mobile_pos",
    "customer_display",
];

#[derive(Debug, Clone)]
pub struct SessionEntry {
    pub context: AuthContext,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct ServerRuntimeInfo {
    pub running: bool,
    pub lan_enabled: bool,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WifiServerStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub bind_addr: String,
    pub lan_ips: Vec<String>,
    pub primary_ip: String,
    pub url: String,
    pub connected_clients: usize,
    pub active_devices: usize,
    pub is_loopback_only: bool,
    pub lan_enabled: bool,
    pub local_port: u16,
}

pub fn is_lan_host(host: &str) -> bool {
    let h = host.trim();
    !h.is_empty() && h != "127.0.0.1" && h != "::1" && !h.eq_ignore_ascii_case("localhost")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingCodeResponse {
    pub id: String,
    pub pairing_code: String,
    pub url: String,
    pub qr_svg: String,
    pub expires_at: String,
    pub ttl_secs: i64,
    pub role: UserRole,
    pub permissions: Vec<String>,
    pub lan_ips: Vec<String>,
}

#[derive(Debug, Default)]
struct PairAttemptTracker {
    by_ip: HashMap<String, Vec<Instant>>,
}

impl PairAttemptTracker {
    fn check_and_record(&mut self, ip: &str) -> bool {
        let now = Instant::now();
        let entry = self.by_ip.entry(ip.to_string()).or_default();
        entry.retain(|t| now.duration_since(*t) < PAIR_WINDOW);
        if entry.len() >= PAIR_MAX_ATTEMPTS {
            return false;
        }
        entry.push(now);
        true
    }

    fn reset(&mut self, ip: &str) {
        self.by_ip.remove(ip);
    }
}

#[derive(Debug, Default)]
struct AuthFailureTracker {
    by_key: HashMap<String, Vec<Instant>>,
}

impl AuthFailureTracker {
    fn is_limited(&mut self, key: &str, max_failures: usize) -> bool {
        let now = Instant::now();
        let Some(entries) = self.by_key.get_mut(key) else {
            return false;
        };
        entries.retain(|t| now.duration_since(*t) < AUTH_FAILURE_WINDOW);
        if entries.is_empty() {
            self.by_key.remove(key);
            return false;
        }
        entries.len() >= max_failures
    }

    fn record_failure(&mut self, key: &str) {
        let now = Instant::now();
        let entries = self.by_key.entry(key.to_string()).or_default();
        entries.retain(|t| now.duration_since(*t) < AUTH_FAILURE_WINDOW);
        entries.push(now);
    }

    fn reset(&mut self, key: &str) {
        self.by_key.remove(key);
    }
}

/// Cache singkat di memori untuk menoleransi double-submit atau reload otomatis
/// browser HP (mis. iOS Safari) tepat setelah pairing berhasil, tanpa melemahkan
/// keamanan single-use lintas perangkat atau lintas IP.
#[derive(Debug, Clone)]
struct RecentPairingReplay {
    client_ip: String,
    user_agent: String,
    device_name: String,
    device_id: String,
    token: String,
    paired_at: Instant,
    replays_used: u8,
}

pub type RemotePrintHook = Arc<dyn Fn(&str, &str, &[u8]) -> Result<Value, String> + Send + Sync>;
pub type ListPrintersHook = Arc<dyn Fn() -> Vec<String> + Send + Sync>;

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub web_dist: Option<PathBuf>,
    pub sessions: Arc<RwLock<HashMap<String, SessionEntry>>>,
    pub events_tx: broadcast::Sender<String>,
    pub revoked_tx: broadcast::Sender<String>,
    pub ws_shutdown_tx: broadcast::Sender<()>,
    pub connected_ws: Arc<AtomicUsize>,
    pub runtime: Arc<RwLock<ServerRuntimeInfo>>,
    pub startup_notice: Arc<RwLock<Option<String>>>,
    last_display_snapshot: Arc<RwLock<Option<(Value, Instant)>>>,
    connected_devices: Arc<RwLock<HashMap<String, usize>>>,
    remote_print_hook: Arc<RwLock<Option<RemotePrintHook>>>,
    list_printers_hook: Arc<RwLock<Option<ListPrintersHook>>>,
    pair_attempts: Arc<Mutex<PairAttemptTracker>>,
    auth_failures: Arc<Mutex<AuthFailureTracker>>,
    recent_pairings: Arc<Mutex<HashMap<String, RecentPairingReplay>>>,
    last_device_touch: Arc<Mutex<HashMap<String, Instant>>>,
}

impl AppState {
    pub fn new(
        db: Database,
        web_dist: Option<PathBuf>,
        host: String,
        port: u16,
    ) -> AppResult<Self> {
        // Pastikan rahasia HMAC sudah diinisialisasi secara atomik di SQLite sejak awal.
        let _ = load_or_create_hmac_secret(&db)?;
        let (events_tx, _) = broadcast::channel(512);
        let (revoked_tx, _) = broadcast::channel(64);
        let (ws_shutdown_tx, _) = broadcast::channel(16);
        Ok(Self {
            db,
            web_dist,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            events_tx,
            revoked_tx,
            ws_shutdown_tx,
            connected_ws: Arc::new(AtomicUsize::new(0)),
            runtime: Arc::new(RwLock::new(ServerRuntimeInfo {
                running: false,
                lan_enabled: false,
                host,
                port,
            })),
            startup_notice: Arc::new(RwLock::new(None)),
            last_display_snapshot: Arc::new(RwLock::new(None)),
            connected_devices: Arc::new(RwLock::new(HashMap::new())),
            remote_print_hook: Arc::new(RwLock::new(None)),
            list_printers_hook: Arc::new(RwLock::new(None)),
            pair_attempts: Arc::new(Mutex::new(PairAttemptTracker::default())),
            auth_failures: Arc::new(Mutex::new(AuthFailureTracker::default())),
            recent_pairings: Arc::new(Mutex::new(HashMap::new())),
            last_device_touch: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn set_display_snapshot(&self, snapshot: Value) {
        *self.last_display_snapshot.write() = Some((snapshot, Instant::now()));
    }

    /// Mengembalikan snapshot layar pembeli terakhir bila masih relevan untuk replay:
    /// - mode `paid`: valid < 15 detik
    /// - mode `cart`: valid < 30 menit
    /// - mode `idle`: selalu valid agar tablet yang baru reconnect ikut bersih
    pub fn get_recent_display_snapshot(&self) -> Option<Value> {
        let guard = self.last_display_snapshot.read();
        let (snapshot, updated_at) = guard.as_ref()?;
        let elapsed = updated_at.elapsed();
        let mode = snapshot
            .get("mode")
            .and_then(|v| v.as_str())
            .unwrap_or("cart")
            .to_ascii_lowercase();
        let fresh = match mode.as_str() {
            "paid" => elapsed < Duration::from_secs(15),
            "cart" => elapsed < Duration::from_secs(30 * 60),
            "idle" => true,
            _ => elapsed < Duration::from_secs(30 * 60),
        };
        if fresh {
            Some(snapshot.clone())
        } else {
            None
        }
    }

    pub fn mark_device_connected(&self, device_id: &str) {
        let mut map = self.connected_devices.write();
        *map.entry(device_id.to_string()).or_insert(0) += 1;
    }

    pub fn mark_device_disconnected(&self, device_id: &str) {
        let mut map = self.connected_devices.write();
        if let Some(cnt) = map.get_mut(device_id) {
            if *cnt <= 1 {
                map.remove(device_id);
            } else {
                *cnt -= 1;
            }
        }
    }

    pub fn is_device_online(&self, device_id: &str) -> bool {
        self.connected_devices
            .read()
            .get(device_id)
            .copied()
            .unwrap_or(0)
            > 0
    }

    pub fn online_device_count(&self) -> usize {
        self.connected_devices
            .read()
            .values()
            .filter(|&&cnt| cnt > 0)
            .count()
    }

    pub fn clear_connected_devices(&self) {
        self.connected_devices.write().clear();
    }

    pub fn set_startup_notice(&self, notice: Option<String>) {
        *self.startup_notice.write() = notice;
    }

    pub fn get_startup_notice(&self) -> Option<String> {
        self.startup_notice.read().clone()
    }

    pub fn set_remote_print_hook(&self, hook: RemotePrintHook) {
        *self.remote_print_hook.write() = Some(hook);
    }

    pub fn has_remote_print_hook(&self) -> bool {
        self.remote_print_hook.read().is_some()
    }

    pub fn invoke_remote_print(
        &self,
        printer_name: &str,
        doc_name: &str,
        data: &[u8],
    ) -> Option<Result<Value, String>> {
        let hook = self.remote_print_hook.read().clone()?;
        Some(hook(printer_name, doc_name, data))
    }

    pub fn set_list_printers_hook(&self, hook: ListPrintersHook) {
        *self.list_printers_hook.write() = Some(hook);
    }

    pub fn list_printers(&self) -> Vec<String> {
        let Some(hook) = self.list_printers_hook.read().clone() else {
            return Vec::new();
        };
        hook()
    }

    pub fn create_session(&self, context: AuthContext) -> String {
        self.create_session_with_prefix("ses", context)
    }

    pub fn create_mobile_staff_session(&self, context: AuthContext) -> String {
        self.create_session_with_prefix("mbs", context)
    }

    fn create_session_with_prefix(&self, prefix: &str, context: AuthContext) -> String {
        let token = generate_bearer_token(prefix);
        let hash = sha256_hex(&token);
        let entry = SessionEntry {
            context,
            expires_at: Utc::now() + chrono::Duration::seconds(SESSION_TTL_SECS),
        };
        let mut sessions = self.sessions.write();
        let now = Utc::now();
        sessions.retain(|_, v| v.expires_at > now);
        sessions.insert(hash, entry);
        token
    }

    pub fn lookup_session(&self, token: &str) -> Option<AuthContext> {
        let hash = sha256_hex(token);
        let now = Utc::now();
        let mut sessions = self.sessions.write();
        if let Some(entry) = sessions.get(&hash) {
            if entry.expires_at > now {
                return Some(entry.context.clone());
            }
            sessions.remove(&hash);
        }
        None
    }

    pub fn remove_session(&self, token: &str) {
        let hash = sha256_hex(token);
        self.sessions.write().remove(&hash);
    }

    pub fn invalidate_user_sessions(&self, user_id: &str) {
        let mut sessions = self.sessions.write();
        sessions.retain(|_, entry| entry.context.user_id != user_id);
    }

    /// Selalu memuat rahasia HMAC dari SQLite agar desktop Tauri, standalone server,
    /// dan database pasca-restore tidak pernah mengalami ketidaksinkronan HMAC.
    pub fn hmac_pairing_code(&self, code: &str) -> AppResult<String> {
        let secret = load_or_create_hmac_secret(&self.db)?;
        let mut mac = HmacSha256::new_from_slice(&secret).map_err(|e| {
            tracing::error!("Gagal menginisialisasi HMAC pairing: {e}");
            AppError::Internal("Gagal memproses kode sambung perangkat.".to_string())
        })?;
        mac.update(code.trim().as_bytes());
        Ok(hex::encode(mac.finalize().into_bytes()))
    }

    pub fn create_pairing_code(
        &self,
        actor: &AuthContext,
        role: UserRole,
        permissions: Vec<String>,
        ttl_secs: Option<i64>,
        preferred_ip: Option<&str>,
    ) -> AppResult<PairingCodeResponse> {
        if actor.role != UserRole::Owner && role == UserRole::Owner {
            return Err(AppError::Forbidden(
                "Hanya Pemilik yang dapat membuat perangkat dengan peran Pemilik.".to_string(),
            ));
        }
        let ttl = ttl_secs.unwrap_or(300).clamp(60, 900);
        let safe_perms = sanitize_permissions(&permissions);
        let expires_at = (Utc::now() + chrono::Duration::seconds(ttl))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();

        // Buat kode 6 digit unik yang di-HMAC (plaintext tidak pernah disimpan di DB).
        let mut last_err = None;
        let mut chosen_code = String::new();
        let mut chosen_id = String::new();
        for _ in 0..8 {
            let code = generate_6_digit_code();
            let code_hmac = self.hmac_pairing_code(&code)?;
            match auth::create_pairing_code_record(
                &self.db,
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
            .map(str::trim)
            .filter(|ip| {
                !ip.is_empty()
                    && (lan_ips.iter().any(|cand| cand == ip)
                        || *ip == "127.0.0.1"
                        || *ip == "localhost")
            })
            .map(str::to_string)
            .or_else(|| lan_ips.first().cloned())
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let rt = self.runtime_info();
        let url = format!("http://{chosen_ip}:{}/pair?code={chosen_code}", rt.port);
        let qr_svg = render_qr_svg(&url)?;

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

    pub fn record_recent_pairing(
        &self,
        code_hmac: String,
        client_ip: String,
        user_agent: String,
        device_name: String,
        device_id: String,
        token: String,
    ) {
        let now = Instant::now();
        let mut cache = self.recent_pairings.lock();
        cache.retain(|_, v| now.duration_since(v.paired_at) <= PAIR_REPLAY_WINDOW);
        cache.insert(
            code_hmac,
            RecentPairingReplay {
                client_ip,
                user_agent,
                device_name,
                device_id,
                token,
                paired_at: now,
                replays_used: 0,
            },
        );
    }

    pub fn lookup_recent_pairing(
        &self,
        code_hmac: &str,
        client_ip: &str,
        user_agent: &str,
        device_name: &str,
    ) -> Option<(String, String)> {
        let now = Instant::now();
        let mut cache = self.recent_pairings.lock();
        cache.retain(|_, v| now.duration_since(v.paired_at) <= PAIR_REPLAY_WINDOW);
        let entry = cache.get_mut(code_hmac)?;
        if entry.client_ip != client_ip
            || entry.user_agent != user_agent
            || entry.device_name != device_name
            || entry.replays_used >= PAIR_REPLAY_MAX_USES
        {
            return None;
        }
        entry.replays_used += 1;
        Some((entry.token.clone(), entry.device_id.clone()))
    }

    pub fn check_pair_rate_limit(&self, ip: &str) -> bool {
        self.pair_attempts.lock().check_and_record(ip)
    }

    pub fn reset_pair_rate_limit(&self, ip: &str) {
        self.pair_attempts.lock().reset(ip);
    }

    pub fn is_auth_rate_limited(&self, key: &str, max_failures: usize) -> bool {
        self.auth_failures.lock().is_limited(key, max_failures)
    }

    pub fn record_auth_failure(&self, key: &str) {
        self.auth_failures.lock().record_failure(key);
    }

    pub fn reset_auth_failures(&self, key: &str) {
        self.auth_failures.lock().reset(key);
    }

    pub fn touch_device_seen_throttled(&self, device_id: &str) {
        let now = Instant::now();
        let should_write = {
            let mut map = self.last_device_touch.lock();
            match map.get(device_id) {
                Some(prev) if now.duration_since(*prev) < DEVICE_TOUCH_INTERVAL => false,
                _ => {
                    map.insert(device_id.to_string(), now);
                    true
                }
            }
        };
        if should_write {
            let _ = auth::touch_device_seen(&self.db, device_id, None);
        }
    }

    pub fn broadcast_event(&self, event: &str, mut payload: Value) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("event".to_string(), json!(event));
            obj.entry("ts".to_string())
                .or_insert_with(|| json!(now_iso()));
        } else {
            payload = json!({
                "event": event,
                "data": payload,
                "ts": now_iso(),
            });
        }
        if let Ok(text) = serde_json::to_string(&payload) {
            let _ = self.events_tx.send(text);
        }
    }

    pub fn notify_device_revoked(&self, device_id: &str) {
        // Putuskan langsung seluruh sesi petugas PIN yang menempel pada perangkat ini.
        {
            let mut sessions = self.sessions.write();
            sessions.retain(|_, entry| entry.context.device_id.as_deref() != Some(device_id));
        }
        {
            let mut cache = self.recent_pairings.lock();
            cache.retain(|_, entry| entry.device_id != device_id);
        }
        self.last_device_touch.lock().remove(device_id);
        let _ = self.revoked_tx.send(device_id.to_string());
        self.broadcast_event("device_revoked", json!({ "device_id": device_id }));
    }

    /// Bersihkan cache memori & sesi yang tidak lagi cocok setelah restore backup.
    pub fn on_database_restored(&self) {
        self.recent_pairings.lock().clear();
        self.last_device_touch.lock().clear();
        *self.last_display_snapshot.write() = None;

        let active_devices: std::collections::HashSet<String> = auth::list_paired_devices(&self.db)
            .unwrap_or_default()
            .into_iter()
            .filter(|d| d.approved && d.revoked_at.is_none())
            .map(|d| d.id)
            .collect();

        let mut dropped_device_ids = Vec::new();
        {
            let mut sessions = self.sessions.write();
            sessions.retain(|_, entry| {
                if let Some(ref dev_id) = entry.context.device_id {
                    if !active_devices.contains(dev_id) {
                        dropped_device_ids.push(dev_id.clone());
                        return false;
                    }
                }
                if !entry.context.user_id.starts_with("device:") {
                    matches!(auth::get_user(&self.db, &entry.context.user_id), Ok(u) if u.is_active)
                } else {
                    true
                }
            });
        }
        for dev_id in dropped_device_ids {
            let _ = self.revoked_tx.send(dev_id);
        }
        self.broadcast_event("stock_updated", json!({ "reason": "backup_restored" }));
    }

    pub fn set_running(&self, running: bool, host: String, port: u16) {
        let lan_enabled = running && is_lan_host(&host);
        self.set_running_mode(running, lan_enabled, host, port);
    }

    pub fn set_running_mode(&self, running: bool, lan_enabled: bool, host: String, port: u16) {
        let mut rt = self.runtime.write();
        rt.running = running;
        rt.lan_enabled = lan_enabled;
        rt.host = host;
        rt.port = port;
    }

    pub fn runtime_info(&self) -> ServerRuntimeInfo {
        self.runtime.read().clone()
    }

    pub fn connected_ws_count(&self) -> usize {
        self.connected_ws.load(Ordering::Relaxed)
    }

    pub fn build_wifi_status(&self) -> AppResult<WifiServerStatus> {
        let rt = self.runtime_info();
        let lan_ips = detect_lan_ips();
        let primary_ip = lan_ips
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let is_loopback_only = !rt.lan_enabled || primary_ip == "127.0.0.1";
        let url = if rt.lan_enabled && primary_ip != "127.0.0.1" {
            format!("http://{primary_ip}:{}", rt.port)
        } else {
            format!("http://127.0.0.1:{}", rt.port)
        };
        let active_devices = auth::list_paired_devices(&self.db)?
            .into_iter()
            .filter(|d| d.approved && d.revoked_at.is_none())
            .count();
        let connected_clients = if rt.running && rt.lan_enabled {
            self.online_device_count()
        } else {
            0
        };
        Ok(WifiServerStatus {
            running: rt.running,
            host: rt.host.clone(),
            port: rt.port,
            bind_addr: format!("{}:{}", rt.host, rt.port),
            lan_ips,
            primary_ip,
            url,
            connected_clients,
            active_devices,
            is_loopback_only,
            lan_enabled: rt.lan_enabled,
            local_port: rt.port,
        })
    }

    pub fn get_or_create_display_token(&self) -> AppResult<String> {
        if let Some(existing) = self.db.get_kv(KV_DISPLAY_TOKEN)? {
            let trimmed = existing.trim();
            if trimmed.len() >= 32 {
                return Ok(trimmed.to_string());
            }
        }
        let token = generate_bearer_token("dsp");
        self.db.set_kv(KV_DISPLAY_TOKEN, &token)?;
        Ok(token)
    }

    pub fn is_valid_display_token(&self, candidate: &str) -> bool {
        let Ok(Some(stored)) = self.db.get_kv(KV_DISPLAY_TOKEN) else {
            return false;
        };
        if stored.is_empty() || candidate.is_empty() {
            return false;
        }
        // Bandingkan SHA-256 hash agar waktu perbandingan konstan pada panjang tetap.
        let a = sha256_hex(stored.trim());
        let b = sha256_hex(candidate.trim());
        a.as_bytes()
            .iter()
            .zip(b.as_bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
    }
}

fn load_or_create_hmac_secret(db: &Database) -> AppResult<Vec<u8>> {
    if let Some(existing_hex) = db.get_kv(KV_HMAC_SECRET)? {
        if let Ok(bytes) = hex::decode(existing_hex.trim()) {
            if bytes.len() >= 32 {
                return Ok(bytes);
            }
        }
    }
    // Gunakan transaksi IMMEDIATE agar dua proses bersamaan tidak saling menimpa secret.
    db.with_tx(|tx| {
        let existing: Option<String> = tx
            .query_row(
                "SELECT value FROM app_kv WHERE key = ?1",
                [KV_HMAC_SECRET],
                |row| row.get(0),
            )
            .ok();
        if let Some(existing_hex) = existing {
            if let Ok(bytes) = hex::decode(existing_hex.trim()) {
                if bytes.len() >= 32 {
                    return Ok(bytes);
                }
            }
        }
        let mut secret = vec![0u8; 32];
        OsRng.fill_bytes(&mut secret);
        let secret_hex = hex::encode(&secret);
        let now = now_iso();
        tx.execute(
            "INSERT INTO app_kv (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            [KV_HMAC_SECRET, &secret_hex, &now],
        )?;
        Ok(secret)
    })
}

pub fn generate_bearer_token(prefix: &str) -> String {
    let mut raw = [0u8; 32];
    OsRng.fill_bytes(&mut raw);
    format!("{prefix}_{}", hex::encode(raw))
}

pub fn generate_6_digit_code() -> String {
    // Rejection sampling agar distribusi 000000..999999 seragam tanpa modulo bias.
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let mut bytes = [0u8; 4];
        OsRng.fill_bytes(&mut bytes);
        let v = u32::from_le_bytes(bytes);
        if v < LIMIT {
            return format!("{:06}", v % 1_000_000);
        }
    }
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn sanitize_permissions(perms: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for p in perms {
        let trimmed = p.trim().to_ascii_lowercase();
        if ALLOWED_PERMISSIONS.contains(&trimmed.as_str()) && !out.contains(&trimmed) {
            out.push(trimmed);
        }
    }
    if out.is_empty() {
        out.push("scanner_only".to_string());
    }
    out
}

/// Deteksi semua alamat IPv4 LAN lokal secara cerdas (memprioritaskan WiFi/Ethernet asli
/// dan menurunkan skor adapter virtual seperti VirtualBox, VMware, WSL, Hyper-V, Docker, VPN).
pub fn detect_lan_ips() -> Vec<String> {
    let default_route_ip = probe_default_route_ipv4();
    let mut candidates: Vec<(i32, String)> = Vec::new();

    if let Ok(interfaces) = local_ip_address::list_afinet_netifas() {
        for (name, ip) in interfaces {
            if let IpAddr::V4(v4) = ip {
                if !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() {
                    let ip_str = v4.to_string();
                    let score = score_lan_interface(&name, &ip_str, default_route_ip.as_deref());
                    if let Some(existing) = candidates.iter_mut().find(|(_, s)| s == &ip_str) {
                        if score < existing.0 {
                            existing.0 = score;
                        }
                    } else {
                        candidates.push((score, ip_str));
                    }
                }
            }
        }
    }

    if let Some(ref primary) = default_route_ip {
        if !candidates.iter().any(|(_, s)| s == primary) {
            candidates.push((0, primary.clone()));
        }
    }

    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut ips: Vec<String> = candidates.into_iter().map(|(_, ip)| ip).collect();

    if ips.is_empty() {
        ips.push("127.0.0.1".to_string());
    }
    ips
}

fn probe_default_route_ipv4() -> Option<String> {
    // Gunakan socket UDP baru per target agar binding lokal Windows akurat;
    // cek rute default dulu lalu subnet LAN umum untuk jaringan 100% offline.
    for target in [
        "1.1.1.1:80",
        "8.8.8.8:80",
        "192.168.1.1:80",
        "192.168.0.1:80",
        "10.0.0.1:80",
    ] {
        let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
            continue;
        };
        if sock.connect(target).is_ok() {
            if let Ok(addr) = sock.local_addr() {
                if let IpAddr::V4(v4) = addr.ip() {
                    if !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() {
                        return Some(v4.to_string());
                    }
                }
            }
        }
    }
    None
}

fn score_lan_interface(name: &str, ip: &str, default_route_ip: Option<&str>) -> i32 {
    let lower = name.to_ascii_lowercase();
    let is_virtual = [
        "vethernet",
        "default switch",
        "virtual",
        "virtualbox",
        "vbox",
        "vmware",
        "vmnet",
        "vnic",
        "docker",
        "wsl",
        "hyper-v",
        "tailscale",
        "zerotier",
        "hamachi",
        "radmin",
        "openvpn",
        "wireguard",
        "nordlynx",
        "proton",
        "cloudflare",
        "warp",
        "loopback",
        "npcap",
        "bridge",
        "utun",
        "wg",
        "tun",
        "tap",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
        || ip.starts_with("192.168.56.")
        || ip.starts_with("169.254.")
        || ip.starts_with("100.");

    let mut score = if is_virtual { 120 } else { 0 };

    if default_route_ip == Some(ip) {
        score -= 40;
    }

    if lower.contains("wi-fi")
        || lower.contains("wifi")
        || lower.contains("wlan")
        || lower.contains("wireless")
    {
        score -= 10;
    } else if lower.contains("ethernet") || lower.starts_with("eth") || lower.starts_with("en") {
        score -= 5;
    }

    if ip.starts_with("192.168.") {
        score += 0;
    } else if ip.starts_with("10.") {
        score += 10;
    } else if ip.starts_with("172.") {
        score += 20;
    } else {
        score += 40;
    }

    score
}

pub fn render_qr_svg(content: &str) -> AppResult<String> {
    let code = QrCode::new(content.as_bytes())
        .map_err(|e| AppError::Internal(format!("Gagal membuat QR code: {e}")))?;
    let svg_xml = code
        .render::<svg::Color<'_>>()
        .min_dimensions(260, 260)
        .quiet_zone(true)
        .dark_color(svg::Color("#0f172a"))
        .light_color(svg::Color("#ffffff"))
        .build();
    Ok(svg_xml)
}

pub fn is_valid_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name.trim() == name
        && !name.starts_with('.')
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains('\0')
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, ':' | '"' | '\'' | '<' | '>' | '|' | '?' | '*'))
}

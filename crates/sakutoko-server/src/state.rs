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
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WifiServerStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub lan_ips: Vec<String>,
    pub primary_ip: String,
    pub url: String,
    pub connected_clients: usize,
    pub active_devices: usize,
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

pub type RemotePrintHook = Arc<dyn Fn(&str, &str, &[u8]) -> Result<Value, String> + Send + Sync>;

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub web_dist: Option<PathBuf>,
    pub sessions: Arc<RwLock<HashMap<String, SessionEntry>>>,
    pub events_tx: broadcast::Sender<String>,
    pub revoked_tx: broadcast::Sender<String>,
    pub connected_ws: Arc<AtomicUsize>,
    pub runtime: Arc<RwLock<ServerRuntimeInfo>>,
    pub startup_notice: Arc<RwLock<Option<String>>>,
    remote_print_hook: Arc<RwLock<Option<RemotePrintHook>>>,
    hmac_secret: Arc<Vec<u8>>,
    pair_attempts: Arc<Mutex<PairAttemptTracker>>,
}

impl AppState {
    pub fn new(
        db: Database,
        web_dist: Option<PathBuf>,
        host: String,
        port: u16,
    ) -> AppResult<Self> {
        let hmac_secret = load_or_create_hmac_secret(&db)?;
        let (events_tx, _) = broadcast::channel(512);
        let (revoked_tx, _) = broadcast::channel(64);
        Ok(Self {
            db,
            web_dist,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            events_tx,
            revoked_tx,
            connected_ws: Arc::new(AtomicUsize::new(0)),
            runtime: Arc::new(RwLock::new(ServerRuntimeInfo {
                running: false,
                host,
                port,
            })),
            startup_notice: Arc::new(RwLock::new(None)),
            remote_print_hook: Arc::new(RwLock::new(None)),
            hmac_secret: Arc::new(hmac_secret),
            pair_attempts: Arc::new(Mutex::new(PairAttemptTracker::default())),
        })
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

    pub fn hmac_pairing_code(&self, code: &str) -> AppResult<String> {
        let mut mac = HmacSha256::new_from_slice(&self.hmac_secret)
            .map_err(|e| AppError::Internal(format!("Gagal menginisialisasi HMAC: {e}")))?;
        mac.update(code.trim().as_bytes());
        Ok(hex::encode(mac.finalize().into_bytes()))
    }

    pub fn check_pair_rate_limit(&self, ip: &str) -> bool {
        self.pair_attempts.lock().check_and_record(ip)
    }

    pub fn reset_pair_rate_limit(&self, ip: &str) {
        self.pair_attempts.lock().reset(ip);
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
        let _ = self.revoked_tx.send(device_id.to_string());
        self.broadcast_event("device_revoked", json!({ "device_id": device_id }));
    }

    pub fn set_running(&self, running: bool, host: String, port: u16) {
        let mut rt = self.runtime.write();
        rt.running = running;
        rt.host = host;
        rt.port = port;
    }

    pub fn runtime_info(&self) -> ServerRuntimeInfo {
        self.runtime.read().clone()
    }

    pub fn connected_ws_count(&self) -> usize {
        self.connected_ws.load(Ordering::Relaxed)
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
    let mut secret = vec![0u8; 32];
    OsRng.fill_bytes(&mut secret);
    db.set_kv(KV_HMAC_SECRET, &hex::encode(&secret))?;
    Ok(secret)
}

pub fn generate_bearer_token(prefix: &str) -> String {
    let mut raw = [0u8; 32];
    OsRng.fill_bytes(&mut raw);
    format!("{prefix}_{}", hex::encode(raw))
}

pub fn generate_6_digit_code() -> String {
    let mut bytes = [0u8; 4];
    OsRng.fill_bytes(&mut bytes);
    let n = u32::from_le_bytes(bytes) % 1_000_000;
    format!("{n:06}")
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
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    for target in ["192.168.1.1:80", "1.1.1.1:80", "8.8.8.8:80"] {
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
        "virtualbox",
        "vbox",
        "vmware",
        "vmnet",
        "docker",
        "wsl",
        "hyper-v",
        "tailscale",
        "zerotier",
        "hamachi",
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
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains('\0')
}

use std::sync::atomic::Ordering;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use sakutoko_core::auth;
use sakutoko_core::db::now_iso;
use sakutoko_core::models::AuthContext;
use sakutoko_core::products;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast::error::RecvError;

use crate::auth_mw::{resolve_auth_context, scrub_product_detail_cost_always};
use crate::error::ApiError;
use crate::state::AppState;

const WS_MAX_MESSAGE_BYTES: usize = 64 * 1024;
const MAX_BARCODE_LEN: usize = 128;

#[derive(Debug, Deserialize)]
pub struct WsQuery {
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WsIncoming {
    #[serde(default)]
    action: String,
    #[serde(default)]
    event: String,
    #[serde(default)]
    barcode: String,
    #[serde(default = "default_mode")]
    mode: String,
    #[serde(default)]
    snapshot: Option<serde_json::Value>,
}

fn default_mode() -> String {
    "pos".to_string()
}

/// Guard RAII agar penghitung koneksi WebSocket dan status online perangkat
/// selalu turun walau task dibatalkan.
struct WsConnectionGuard {
    state: AppState,
    device_id: Option<String>,
}

impl WsConnectionGuard {
    fn acquire(state: AppState, device_id: Option<String>) -> Self {
        state.connected_ws.fetch_add(1, Ordering::Relaxed);
        if let Some(ref dev_id) = device_id {
            state.mark_device_connected(dev_id);
        }
        Self { state, device_id }
    }
}

impl Drop for WsConnectionGuard {
    fn drop(&mut self) {
        self.state.connected_ws.fetch_sub(1, Ordering::Relaxed);
        if let Some(ref dev_id) = self.device_id {
            self.state.mark_device_disconnected(dev_id);
        }
    }
}

fn is_device_still_active(state: &AppState, device_id: &str) -> bool {
    auth::list_paired_devices(&state.db)
        .ok()
        .and_then(|list| list.into_iter().find(|d| d.id == device_id))
        .map(|d| d.approved && d.revoked_at.is_none())
        .unwrap_or(false)
}

fn should_deliver_event_to_caller(caller: &AuthContext, text: &str) -> bool {
    if caller.device_id.is_none() {
        return true;
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    let Some(ev) = val.get("event").and_then(|e| e.as_str()) else {
        return false;
    };
    match ev {
        "device_revoked" => {
            val.get("device_id").and_then(|v| v.as_str()) == caller.device_id.as_deref()
        }
        "barcode_scanned" => {
            caller.has_permission("scanner_only")
                || caller.has_permission("stock_view")
                || caller.has_permission("stock_opname")
                || caller.has_permission("mobile_pos")
        }
        "stock_updated" => {
            caller.has_permission("stock_view")
                || caller.has_permission("stock_opname")
                || caller.has_permission("mobile_pos")
        }
        "sale_created" | "held_sales_updated" => caller.has_permission("mobile_pos"),
        "opname_submitted" => caller.has_permission("stock_opname"),
        "display_cart_updated" => caller.has_permission("customer_display"),
        // Event internal desktop (`device_paired`, `mobile_staff_switched`, dll.) tidak dikirim ke HP.
        _ => false,
    }
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<WsQuery>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    let token = q.token.unwrap_or_default();
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err(ApiError::unauthorized(
            "Koneksi pembaruan langsung memerlukan sesi masuk yang valid.",
        ));
    }

    let ws = ws
        .max_message_size(WS_MAX_MESSAGE_BYTES)
        .max_frame_size(WS_MAX_MESSAGE_BYTES);

    if state.is_valid_display_token(trimmed) {
        return Ok(ws
            .on_upgrade(move |socket| handle_display_socket(socket, state))
            .into_response());
    }

    let caller = resolve_auth_context(&state, trimmed)?;
    let display_only = caller.device_id.is_some()
        && !caller.permissions.is_empty()
        && caller.permissions.iter().all(|p| p == "customer_display");
    if display_only {
        return Ok(ws
            .on_upgrade(move |socket| handle_display_device_socket(socket, state, caller.device_id))
            .into_response());
    }

    Ok(ws
        .on_upgrade(move |socket| handle_socket(socket, state, caller))
        .into_response())
}

async fn handle_display_socket(socket: WebSocket, state: AppState) {
    handle_display_device_socket(socket, state, None).await;
}

async fn handle_display_device_socket(
    socket: WebSocket,
    state: AppState,
    device_id: Option<String>,
) {
    let _guard = WsConnectionGuard::acquire(state.clone(), device_id.clone());
    let (mut sender, mut receiver) = socket.split();
    let mut events_rx = state.events_tx.subscribe();
    let mut revoked_rx = state.revoked_tx.subscribe();
    let mut shutdown_rx = state.ws_shutdown_tx.subscribe();

    let welcome = json!({
        "event": "connected",
        "client_type": "display",
        "device_id": device_id,
        "ts": now_iso(),
    });
    if let Ok(text) = serde_json::to_string(&welcome) {
        if sender.send(Message::Text(text.into())).await.is_err() {
            return;
        }
    }

    // Kirim ulang snapshot layar pembeli terbaru agar tablet yang baru reconnect langsung sinkron.
    if let Some(snapshot) = state.get_recent_display_snapshot() {
        let replay = json!({
            "event": "display_cart_updated",
            "snapshot": snapshot,
            "replayed": true,
            "ts": now_iso(),
        });
        if let Ok(text) = serde_json::to_string(&replay) {
            if sender.send(Message::Text(text.into())).await.is_err() {
                return;
            }
        }
    }

    loop {
        tokio::select! {
            _ = shutdown_rx.recv() => {
                let _ = sender.send(Message::Close(Some(CloseFrame {
                    code: 1001,
                    reason: "Server jaringan sedang dimuat ulang".into(),
                }))).await;
                break;
            }
            ev = events_rx.recv() => {
                match ev {
                    Ok(text) => {
                        // Hanya kirim event display_cart_updated ke layar pembeli (bukan event internal/penjualan/perangkat).
                        let is_display = serde_json::from_str::<serde_json::Value>(&text)
                            .ok()
                            .and_then(|v| v.get("event").and_then(|e| e.as_str()).map(|s| s == "display_cart_updated"))
                            .unwrap_or(false);
                        if is_display && sender.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
            rev = revoked_rx.recv() => {
                match rev {
                    Ok(revoked_id) => {
                        if device_id.as_deref() == Some(revoked_id.as_str()) {
                            let _ = sender.send(Message::Close(Some(CloseFrame {
                                code: 4001,
                                reason: "Akses perangkat telah dicabut".into(),
                            }))).await;
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => {
                        if let Some(ref my_id) = device_id {
                            if !is_device_still_active(&state, my_id) {
                                let _ = sender.send(Message::Close(Some(CloseFrame {
                                    code: 4001,
                                    reason: "Akses perangkat telah dicabut".into(),
                                }))).await;
                                break;
                            }
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsIncoming>(&text) {
                            let kind = if !cmd.action.is_empty() { cmd.action.as_str() } else { cmd.event.as_str() };
                            if kind == "ping" {
                                let pong = json!({ "event": "pong", "ts": now_iso() });
                                if let Ok(s) = serde_json::to_string(&pong) {
                                    let _ = sender.send(Message::Text(s.into())).await;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

async fn handle_socket(socket: WebSocket, state: AppState, caller: AuthContext) {
    let _guard = WsConnectionGuard::acquire(state.clone(), caller.device_id.clone());
    let (mut sender, mut receiver) = socket.split();
    let mut events_rx = state.events_tx.subscribe();
    let mut revoked_rx = state.revoked_tx.subscribe();
    let mut shutdown_rx = state.ws_shutdown_tx.subscribe();

    let client_type = if caller.device_id.is_some() {
        "device"
    } else {
        "desktop"
    };

    let welcome = json!({
        "event": "connected",
        "client_type": client_type,
        "device_id": caller.device_id,
        "device_name": caller.full_name,
        "permissions": caller.permissions,
        "ts": now_iso(),
    });
    if let Ok(text) = serde_json::to_string(&welcome) {
        if sender.send(Message::Text(text.into())).await.is_err() {
            return;
        }
    }

    loop {
        tokio::select! {
            _ = shutdown_rx.recv() => {
                let _ = sender.send(Message::Close(Some(CloseFrame {
                    code: 1001,
                    reason: "Server jaringan sedang dimuat ulang".into(),
                }))).await;
                break;
            }
            ev = events_rx.recv() => {
                match ev {
                    Ok(text) => {
                        if should_deliver_event_to_caller(&caller, &text)
                            && sender.send(Message::Text(text.into())).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
            rev = revoked_rx.recv() => {
                match rev {
                    Ok(revoked_id) => {
                        if caller.device_id.as_deref() == Some(revoked_id.as_str()) {
                            let _ = sender.send(Message::Close(Some(CloseFrame {
                                code: 4001,
                                reason: "Akses perangkat telah dicabut".into(),
                            }))).await;
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => {
                        if let Some(ref my_id) = caller.device_id {
                            if !is_device_still_active(&state, my_id) {
                                let _ = sender.send(Message::Close(Some(CloseFrame {
                                    code: 4001,
                                    reason: "Akses perangkat telah dicabut".into(),
                                }))).await;
                                break;
                            }
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsIncoming>(&text) {
                            let kind = if !cmd.action.is_empty() { cmd.action.as_str() } else { cmd.event.as_str() };
                            if kind == "barcode_scan" || kind == "barcode_scanned" {
                                let can_scan = caller.device_id.is_none()
                                    || caller.has_permission("scanner_only")
                                    || caller.has_permission("stock_view")
                                    || caller.has_permission("stock_opname")
                                    || caller.has_permission("mobile_pos");
                                let code = cmd.barcode.trim();
                                if can_scan && !code.is_empty() && code.len() <= MAX_BARCODE_LEN {
                                    // Pastikan perangkat belum dicabut sebelum memproses scan.
                                    if let Some(ref dev_id) = caller.device_id {
                                        if !is_device_still_active(&state, dev_id) {
                                            let _ = sender.send(Message::Close(Some(CloseFrame {
                                                code: 4001,
                                                reason: "Akses perangkat telah dicabut".into(),
                                            }))).await;
                                            break;
                                        }
                                        let _ = auth::increment_device_scan(&state.db, dev_id);
                                    }
                                    let mut product_opt = products::lookup_by_barcode(&state.db, code).ok();
                                    if let Some(ref mut found) = product_opt {
                                        // Event broadcast lintas perangkat tidak pernah memuat HPP/harga beli.
                                        scrub_product_detail_cost_always(&mut found.product);
                                    }
                                    state.broadcast_event(
                                        "barcode_scanned",
                                        json!({
                                            "barcode": code,
                                            "device_id": caller.device_id,
                                            "device_name": caller.full_name,
                                            "mode": cmd.mode,
                                            "product": product_opt.as_ref().map(|f| &f.product),
                                            "matched_unit": product_opt.as_ref().and_then(|f| f.matched_unit.as_ref()),
                                        }),
                                    );
                                }
                            } else if kind == "display_cart_updated" && caller.device_id.is_none() {
                                if let Some(snapshot) = cmd.snapshot {
                                    state.set_display_snapshot(snapshot.clone());
                                    state.broadcast_event(
                                        "display_cart_updated",
                                        json!({ "snapshot": snapshot }),
                                    );
                                }
                            } else if kind == "ping" {
                                let pong = json!({ "event": "pong", "ts": now_iso() });
                                if let Ok(s) = serde_json::to_string(&pong) {
                                    let _ = sender.send(Message::Text(s.into())).await;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

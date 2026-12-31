use std::sync::atomic::Ordering;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast::error::RecvError;
use tokoloka_core::auth;
use tokoloka_core::db::now_iso;
use tokoloka_core::models::AuthContext;
use tokoloka_core::products;

use crate::auth_mw::{resolve_auth_context, scrub_product_detail_cost_if_needed};
use crate::error::ApiError;
use crate::state::AppState;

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

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<WsQuery>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    let token = q.token.unwrap_or_default();
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err(ApiError::unauthorized(
            "Token WebSocket wajib dikirim melalui parameter ?token=...",
        ));
    }

    if state.is_valid_display_token(trimmed) {
        return Ok(ws
            .on_upgrade(move |socket| handle_display_socket(socket, state))
            .into_response());
    }

    let caller = resolve_auth_context(&state, trimmed)?;
    let display_only =
        caller.device_id.is_some() && caller.permissions.iter().all(|p| p == "customer_display");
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
    let (mut sender, mut receiver) = socket.split();
    let mut events_rx = state.events_tx.subscribe();
    let mut revoked_rx = state.revoked_tx.subscribe();

    state.connected_ws.fetch_add(1, Ordering::Relaxed);

    let welcome = json!({
        "event": "connected",
        "client_type": "display",
        "device_id": device_id,
        "ts": now_iso(),
    });
    if let Ok(text) = serde_json::to_string(&welcome) {
        let _ = sender.send(Message::Text(text.into())).await;
    }

    loop {
        tokio::select! {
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
                if let (Ok(revoked_id), Some(ref my_id)) = (rev, &device_id) {
                    if *my_id == revoked_id {
                        let _ = sender.send(Message::Close(Some(CloseFrame {
                            code: 4001,
                            reason: "Akses perangkat telah dicabut".into(),
                        }))).await;
                        break;
                    }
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

    state.connected_ws.fetch_sub(1, Ordering::Relaxed);
}

async fn handle_socket(socket: WebSocket, state: AppState, caller: AuthContext) {
    let (mut sender, mut receiver) = socket.split();
    let mut events_rx = state.events_tx.subscribe();
    let mut revoked_rx = state.revoked_tx.subscribe();

    state.connected_ws.fetch_add(1, Ordering::Relaxed);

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
        let _ = sender.send(Message::Text(text.into())).await;
    }

    loop {
        tokio::select! {
            ev = events_rx.recv() => {
                match ev {
                    Ok(text) => {
                        if sender.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
            rev = revoked_rx.recv() => {
                if let Ok(revoked_id) = rev {
                    if caller.device_id.as_deref() == Some(revoked_id.as_str()) {
                        let _ = sender.send(Message::Close(Some(CloseFrame {
                            code: 4001,
                            reason: "Akses perangkat telah dicabut".into(),
                        }))).await;
                        break;
                    }
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(cmd) = serde_json::from_str::<WsIncoming>(&text) {
                            let kind = if !cmd.action.is_empty() { cmd.action.as_str() } else { cmd.event.as_str() };
                            if kind == "barcode_scan" || kind == "barcode_scanned" {
                                let code = cmd.barcode.trim();
                                if !code.is_empty() {
                                    // Pastikan perangkat belum dicabut sebelum memproses scan.
                                    if let Some(ref dev_id) = caller.device_id {
                                        let still_active = auth::list_paired_devices(&state.db)
                                            .ok()
                                            .and_then(|list| list.into_iter().find(|d| d.id == *dev_id))
                                            .map(|d| d.approved && d.revoked_at.is_none())
                                            .unwrap_or(false);
                                        if !still_active {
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
                                        scrub_product_detail_cost_if_needed(&caller, &mut found.product);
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

    state.connected_ws.fetch_sub(1, Ordering::Relaxed);
}

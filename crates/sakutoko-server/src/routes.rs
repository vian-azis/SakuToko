use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use axum::body::Body;
use axum::extract::{
    ConnectInfo, DefaultBodyLimit, FromRequestParts, Multipart, Path, Query, State,
};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, Method, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use sakutoko_core::db::now_iso;
use sakutoko_core::error::AppError;
use sakutoko_core::models::*;
use sakutoko_core::{
    auth, backup, excel, inventory, media, printer, products, reports, sales, store,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::auth_mw::{
    require_desktop, require_desktop_or_device_perm, require_role, resolve_auth_context,
    resolve_sale_actor, scrub_dashboard_cost_if_needed, scrub_opname_cost_if_needed,
    scrub_opname_detail_cost_if_needed, scrub_product_detail_cost_always,
    scrub_product_detail_cost_if_needed, scrub_sale_cost_if_needed,
    scrub_sale_detail_cost_if_needed, scrub_sale_return_detail_cost_if_needed,
    scrub_sales_summary_cost_if_needed, scrub_stock_movement_cost_if_needed, Caller,
};
use crate::error::{ApiError, ApiResult, TooManyRequests};
use crate::state::{
    detect_lan_ips, generate_bearer_token, is_valid_safe_filename, render_qr_svg, sha256_hex,
    AppState, PairingCodeResponse, WifiServerStatus,
};
use crate::ws::ws_handler;

const MAX_IMAGE_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
const MAX_EXCEL_UPLOAD_BYTES: usize = 25 * 1024 * 1024;
const MAX_AUTH_FAILURES_PER_WINDOW: usize = 15;
const MAX_STAFF_PIN_FAILURES_PER_WINDOW: usize = 10;

/// Ekstraktor IP klien yang membaca `ConnectInfo<SocketAddr>` bila tersedia
/// (dan jatuh kembali ke `127.0.0.1` pada uji router langsung tanpa TCP socket).
struct ClientIp(String);

impl<S> FromRequestParts<S> for ClientIp
where
    S: Send + Sync,
{
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0.ip().to_string())
            .unwrap_or_else(|| "127.0.0.1".to_string());
        Ok(Self(ip))
    }
}

pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        // Public health, onboarding, auth, pairing, media
        .route("/health", get(health_handler))
        .route("/onboarding/status", get(onboarding_status_handler))
        .route("/onboarding/complete", post(onboarding_complete_handler))
        .route(
            "/onboarding/restore-backup",
            post(onboarding_restore_backup_handler)
                .layer(DefaultBodyLimit::max(backup::MAX_UPLOAD_BACKUP_BYTES)),
        )
        .route("/auth/login", post(login_password_handler))
        .route("/auth/pin", post(login_pin_handler))
        .route("/auth/logout", post(logout_handler))
        .route("/auth/me", get(auth_me_handler))
        .route("/auth/verify-pin", post(verify_pin_handler))
        .route("/wifi/pair", post(wifi_pair_handler))
        .route("/media/{*path}", get(serve_media_handler))
        .route("/display/payment-info", get(display_payment_info_handler))
        // Store, Bank Accounts, Loyalty, Users, Audit, System
        .route("/store", get(get_store_handler).put(update_store_handler))
        .route(
            "/store/logo",
            post(upload_store_logo_handler).delete(delete_store_logo_handler),
        )
        .route(
            "/store/qris-image",
            post(upload_store_qris_handler).delete(delete_store_qris_handler),
        )
        .route(
            "/bank-accounts",
            get(list_bank_accounts_handler).post(create_bank_account_handler),
        )
        .route(
            "/bank-accounts/{id}",
            put(update_bank_account_handler).delete(delete_bank_account_handler),
        )
        .route("/store/seed-demo", post(seed_demo_handler))
        .route("/store/clear-demo", post(clear_demo_handler))
        .route(
            "/store/loyalty",
            get(get_loyalty_settings_handler).put(update_loyalty_settings_handler),
        )
        .route("/users", get(list_users_handler).post(create_user_handler))
        .route(
            "/users/{id}",
            get(get_user_handler).put(update_user_handler),
        )
        .route("/audit", get(list_audit_handler))
        // Categories, Suppliers, Customers
        .route(
            "/categories",
            get(list_categories_handler).post(create_category_handler),
        )
        .route(
            "/categories/{id}",
            put(update_category_handler).delete(delete_category_handler),
        )
        .route(
            "/suppliers",
            get(list_suppliers_handler).post(create_supplier_handler),
        )
        .route(
            "/suppliers/{id}",
            get(get_supplier_handler).put(update_supplier_handler),
        )
        .route(
            "/customers",
            get(list_customers_handler).post(create_customer_handler),
        )
        .route(
            "/customers/{id}",
            get(get_customer_handler).put(update_customer_handler),
        )
        .route("/customers/{id}/points", get(list_customer_points_handler))
        // Products, Multi-units, Barcodes, Media upload/cleanup
        .route(
            "/products",
            get(list_products_handler).post(create_product_handler),
        )
        .route("/products/generate-sku", get(generate_sku_handler))
        .route("/products/generate-ean13", get(generate_ean13_handler))
        .route("/products/barcode/{code}", get(lookup_barcode_handler))
        .route(
            "/products/{id}",
            get(get_product_handler)
                .put(update_product_handler)
                .delete(delete_product_handler),
        )
        .route("/barcode-svg/{code}", get(barcode_svg_handler))
        .route("/media/product", post(upload_product_image_handler))
        .route("/media/cleanup", post(cleanup_media_handler))
        // Shifts
        .route("/shifts", get(list_shifts_handler))
        .route("/shifts/active", get(active_shift_handler))
        .route("/shifts/open", post(open_shift_handler))
        .route("/shifts/{id}/close", post(close_shift_handler))
        // Sales, Holds, Void, Returns
        .route("/sales", get(list_sales_handler))
        .route("/sales/checkout", post(checkout_handler))
        .route("/sales/hold", post(hold_sale_handler))
        .route("/sales/held", get(list_held_sales_handler))
        .route("/sales/held/{id}", delete(delete_held_sale_handler))
        .route("/sales/returns", post(create_sale_return_handler))
        .route("/sales/{id}", get(get_sale_handler))
        .route("/sales/{id}/void", post(void_sale_handler))
        .route("/sales/{id}/returns", get(list_sale_returns_handler))
        // Inventory, Purchases, Stock Movements, Opname, Debt Payments, Cash Entries
        .route(
            "/purchases",
            get(list_purchases_handler).post(create_purchase_handler),
        )
        .route("/purchases/{id}", get(get_purchase_handler))
        .route("/stock-movements", get(list_stock_movements_handler))
        .route("/stock-movements/adjust", post(adjust_stock_handler))
        .route(
            "/opname",
            get(list_opnames_handler).post(create_opname_handler),
        )
        .route("/opname/{id}", get(get_opname_handler))
        .route("/opname/{id}/count", post(upsert_opname_count_handler))
        .route("/opname/{id}/finalize", post(finalize_opname_handler))
        .route("/opname/{id}/cancel", post(cancel_opname_handler))
        .route(
            "/debt-payments",
            get(list_debt_payments_handler).post(create_debt_payment_handler),
        )
        .route(
            "/cash-entries",
            get(list_cash_entries_handler).post(create_cash_entry_handler),
        )
        .route("/cash-entries/{id}", delete(delete_cash_entry_handler))
        // Reports
        .route("/reports/dashboard", get(dashboard_report_handler))
        .route("/reports/profit-loss", get(profit_loss_report_handler))
        .route("/reports/sales-summary", get(sales_summary_report_handler))
        .route(
            "/reports/inventory-valuation",
            get(inventory_valuation_handler),
        )
        .route("/reports/debts", get(debt_summary_handler))
        .route(
            "/reports/reorder-suggestions",
            get(reorder_suggestions_handler),
        )
        // Excel Import / Export
        .route("/excel/template/{kind}", get(excel_template_handler))
        .route("/excel/preview", post(excel_preview_handler))
        .route("/excel/commit", post(excel_commit_handler))
        .route("/excel/export/{kind}", get(excel_export_handler))
        .route(
            "/excel/export-reorder-po",
            get(excel_export_reorder_po_handler),
        )
        // Printer, ESC/POS Diagnostics & WhatsApp
        .route("/printer/list", get(list_printers_handler))
        .route("/printer/receipt-html/{sale_id}", get(receipt_html_handler))
        .route("/printer/invoice-html/{sale_id}", get(invoice_html_handler))
        .route("/printer/escpos/{sale_id}", get(escpos_handler))
        .route("/printer/labels-html", post(labels_html_handler))
        .route("/printer/escpos-test-page", get(printer_test_page_handler))
        .route("/printer/drawer-kick", post(printer_drawer_kick_handler))
        .route(
            "/printer/whatsapp-receipt/{sale_id}",
            get(whatsapp_receipt_handler),
        )
        .route(
            "/printer/whatsapp-debt-reminder/{customer_id}",
            get(whatsapp_debt_handler),
        )
        .route(
            "/printer/remote-print/{sale_id}",
            post(remote_print_sale_handler),
        )
        // Backups & Storage
        .route("/backups/stats", get(storage_stats_handler))
        .route("/backups/health", get(backup_health_handler))
        .route("/backups/optimize-db", post(optimize_db_handler))
        .route(
            "/backups",
            get(list_backups_handler).post(create_backup_handler),
        )
        .route("/backups/verify", post(verify_backup_handler))
        .route("/backups/restore", post(restore_backup_handler))
        .route(
            "/backups/upload-restore",
            post(upload_restore_backup_handler)
                .layer(DefaultBodyLimit::max(backup::MAX_UPLOAD_BACKUP_BYTES)),
        )
        .route(
            "/backups/download/{file_name}",
            get(download_backup_handler),
        )
        // WiFi Companion Management, Mobile Staff PIN, Diagnostics, Display Relay & Scan Push
        .route("/wifi/status", get(wifi_status_handler))
        .route("/wifi/diagnostics", get(wifi_diagnostics_handler))
        .route("/wifi/start", post(wifi_start_handler))
        .route("/wifi/stop", post(wifi_stop_handler))
        .route("/wifi/pairing-code", post(wifi_create_pairing_handler))
        .route("/wifi/devices", get(wifi_list_devices_handler))
        .route("/wifi/devices/{id}", delete(wifi_revoke_device_handler))
        .route("/wifi/staff-pin", post(wifi_staff_pin_handler))
        .route("/wifi/staff-logout", post(wifi_staff_logout_handler))
        .route("/wifi/me", get(wifi_me_handler))
        .route("/wifi/scan", post(wifi_scan_handler))
        .route("/wifi/display-info", get(wifi_display_info_handler))
        .route("/wifi/display", post(wifi_display_broadcast_handler));

    // Izinkan CORS hanya dari same-origin / loopback / jaringan LAN privat (RFC 1918).
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin: &HeaderValue, _req| {
            let Ok(s) = origin.to_str() else {
                return false;
            };
            is_lan_or_local_origin(s)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT]);

    Router::new()
        .nest("/api", api)
        .route("/ws", get(ws_handler))
        .fallback(static_or_spa_handler)
        .with_state(state)
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024))
        .layer(CompressionLayer::new().gzip(true).br(true))
        .layer(cors)
        .layer(middleware::from_fn(security_headers_mw))
        .layer(TraceLayer::new_for_http())
}

pub(crate) fn is_lan_or_local_origin(origin: &str) -> bool {
    if origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin == "https://tauri.localhost"
    {
        return true;
    }
    let Some(authority) = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
    else {
        return false;
    };
    if authority.is_empty()
        || authority.contains('/')
        || authority.contains('@')
        || authority.contains('?')
        || authority.contains('#')
    {
        return false;
    }

    // Dukung IPv6 loopback dalam tanda kurung: http://[::1]:8787
    if let Some(rest) = authority.strip_prefix("[::1]") {
        return rest.is_empty()
            || rest
                .strip_prefix(':')
                .is_some_and(|p| !p.is_empty() && p.parse::<u16>().is_ok());
    }

    let (host, port_opt) = match authority.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (authority, None),
    };
    if let Some(port) = port_opt {
        if port.is_empty() || port.parse::<u16>().is_err() {
            return false;
        }
    }

    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }

    // Parse ketat sebagai IPv4 agar domain palsu seperti `10.evil.com` atau `192.168.evil.com` ditolak.
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return v4.is_loopback() || v4.is_private();
    }

    false
}

async fn security_headers_mw(req: Request<Body>, next: Next) -> Response {
    let is_api_path = req.uri().path().starts_with("/api/");
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    // Pastikan respons JSON API (termasuk /api/wifi/me) tidak pernah di-cache usang oleh browser HP.
    if is_api_path && !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    resp
}

// ---------------------------------------------------------------------------
// Static file serving + SPA fallback (for web/dist & Mobile Companion /pair)
// ---------------------------------------------------------------------------

async fn static_or_spa_handler(State(state): State<AppState>, req: Request<Body>) -> Response {
    let path = req.uri().path().to_string();
    if path == "/api" || path.starts_with("/api/") {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "code": "NOT_FOUND",
                "message": "Layanan yang diminta tidak ditemukan."
            })),
        )
            .into_response();
    }

    let Some(web_dist) = state.web_dist.as_ref() else {
        return (
            StatusCode::OK,
            Html("<h1>SakuToko API Server</h1><p>Server aktif. Bangun frontend di <code>web/dist</code> untuk membuka antarmuka web.</p>"),
        )
            .into_response();
    };

    let rel = path.trim_start_matches('/');
    if !rel.is_empty() && !rel.contains("..") && !rel.contains('\\') && !rel.contains('\0') {
        let candidate = web_dist.join(rel);
        if candidate.is_file() {
            if let (Ok(canon_root), Ok(canon_cand)) = (
                std::fs::canonicalize(web_dist),
                std::fs::canonicalize(&candidate),
            ) {
                if canon_cand.starts_with(&canon_root) {
                    return serve_static_file(&canon_cand, rel.starts_with("assets/")).await;
                }
            }
        }
    }

    // SPA fallback ke index.html (termasuk /pair?code=..., /mobile, dll.)
    let index_path = web_dist.join("index.html");
    if index_path.is_file() {
        return serve_static_file(&index_path, false).await;
    }

    (
        StatusCode::NOT_FOUND,
        Html("<h1>Frontend belum dibangun</h1><p>Jalankan <code>pnpm --dir web build</code> terlebih dahulu.</p>"),
    )
        .into_response()
}

async fn serve_static_file(file_path: &PathBuf, immutable: bool) -> Response {
    match tokio::fs::read(file_path).await {
        Ok(bytes) => {
            let mime = mime_guess::from_path(file_path).first_or_octet_stream();
            let cache = if immutable {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, mime.as_ref().to_string()),
                    (header::CACHE_CONTROL, cache.to_string()),
                ],
                bytes,
            )
                .into_response()
        }
        Err(_) => (StatusCode::NOT_FOUND, "Berkas tidak ditemukan.").into_response(),
    }
}

// ---------------------------------------------------------------------------
// Health, Onboarding & Auth
// ---------------------------------------------------------------------------

async fn health_handler(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let ob = auth::onboarding_status(&state.db)?;
    let schema_version = state.db.schema_version().unwrap_or(0);
    let rt = state.runtime_info();
    Ok(Json(json!({
        "ok": true,
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "store_name": ob.store_name,
        "initialized": ob.onboarding_completed,
        "portable_mode": ob.portable_mode,
        "schema_version": schema_version,
        "server_running": rt.running,
        "port": rt.port,
        "remote_print_available": state.has_remote_print_hook(),
        "startup_notice": state.get_startup_notice(),
        "ts": now_iso(),
    })))
}

async fn onboarding_status_handler(
    State(state): State<AppState>,
) -> ApiResult<Json<OnboardingStatus>> {
    Ok(Json(auth::onboarding_status(&state.db)?))
}

async fn onboarding_complete_handler(
    State(state): State<AppState>,
    Json(req): Json<OnboardingRequest>,
) -> ApiResult<Json<LoginResponse>> {
    let mut resp = auth::complete_onboarding(&state.db, &req)?;
    let token = state.create_session(resp.context.clone());
    resp.token = Some(token);
    Ok(Json(resp))
}

async fn onboarding_restore_backup_handler(
    State(state): State<AppState>,
    multipart: Multipart,
) -> ApiResult<Json<BackupManifest>> {
    if auth::onboarding_status(&state.db)?.onboarding_completed {
        return Err(ApiError::forbidden(
            "Toko sudah selesai disiapkan. Gunakan menu Pengaturan untuk memulihkan backup.",
        ));
    }
    let bytes = extract_backup_zip_multipart(multipart).await?;
    let manifest = backup::save_and_restore_uploaded_backup(&state.db, &bytes)?;
    state.on_database_restored();
    Ok(Json(manifest))
}

async fn login_password_handler(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(req): Json<LoginPasswordRequest>,
) -> ApiResult<Json<LoginResponse>> {
    let key = format!("login:{ip}");
    if state.is_auth_rate_limited(&key, MAX_AUTH_FAILURES_PER_WINDOW) {
        return Err(ApiError::too_many_requests(
            "Terlalu banyak percobaan masuk gagal. Silakan tunggu 5 menit lalu coba lagi.",
        ));
    }
    match auth::login_password(&state.db, &req) {
        Ok(mut resp) => {
            state.reset_auth_failures(&key);
            let token = state.create_session(resp.context.clone());
            resp.token = Some(token);
            Ok(Json(resp))
        }
        Err(err) => {
            if matches!(err, AppError::Unauthorized(_) | AppError::Forbidden(_)) {
                state.record_auth_failure(&key);
            }
            Err(err.into())
        }
    }
}

async fn login_pin_handler(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Json(req): Json<LoginPinRequest>,
) -> ApiResult<Json<LoginResponse>> {
    let key = format!("login-pin:{ip}");
    if state.is_auth_rate_limited(&key, MAX_AUTH_FAILURES_PER_WINDOW) {
        return Err(ApiError::too_many_requests(
            "Terlalu banyak percobaan PIN gagal. Silakan tunggu 5 menit lalu coba lagi.",
        ));
    }
    match auth::login_pin(&state.db, &req) {
        Ok(mut resp) => {
            state.reset_auth_failures(&key);
            let token = state.create_session(resp.context.clone());
            resp.token = Some(token);
            Ok(Json(resp))
        }
        Err(err) => {
            if matches!(err, AppError::Unauthorized(_) | AppError::Forbidden(_)) {
                state.record_auth_failure(&key);
            }
            Err(err.into())
        }
    }
}

async fn logout_handler(State(state): State<AppState>, headers: HeaderMap) -> Json<Value> {
    if let Some(auth_hdr) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(tok) = auth_hdr
            .trim()
            .strip_prefix("Bearer ")
            .or_else(|| auth_hdr.trim().strip_prefix("bearer "))
        {
            state.remove_session(tok.trim());
        }
    }
    Json(json!({ "ok": true }))
}

async fn auth_me_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    if caller.device_id.is_none() {
        let user = auth::get_user(&state.db, &caller.user_id)?;
        return Ok(Json(serde_json::to_value(user).map_err(AppError::from)?));
    }
    Ok(Json(json!({
        "id": caller.user_id,
        "username": caller.username,
        "full_name": caller.full_name,
        "role": caller.role,
        "phone": "",
        "has_pin": false,
        "is_active": true,
        "device_id": caller.device_id,
        "permissions": caller.permissions,
        "created_at": now_iso(),
        "updated_at": now_iso(),
    })))
}

#[derive(Debug, Deserialize)]
struct VerifyPinBody {
    pin: String,
}

async fn verify_pin_handler(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Caller(caller): Caller,
    Json(body): Json<VerifyPinBody>,
) -> ApiResult<Json<Value>> {
    require_desktop(&caller)?;
    let key = format!("verify-pin:{ip}");
    if state.is_auth_rate_limited(&key, MAX_AUTH_FAILURES_PER_WINDOW) {
        return Err(ApiError::too_many_requests(
            "Terlalu banyak percobaan PIN otorisasi gagal. Tunggu 5 menit lalu coba lagi.",
        ));
    }
    match auth::verify_supervisor_pin(&state.db, &body.pin) {
        Ok(user) => {
            state.reset_auth_failures(&key);
            Ok(Json(json!({ "valid": true, "user": user })))
        }
        Err(AppError::Unauthorized(_))
        | Err(AppError::Forbidden(_))
        | Err(AppError::Validation(_)) => {
            state.record_auth_failure(&key);
            Ok(Json(json!({ "valid": false, "user": Value::Null })))
        }
        Err(e) => Err(e.into()),
    }
}

// ---------------------------------------------------------------------------
// Store, Users, Audit
// ---------------------------------------------------------------------------

async fn get_store_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<StoreProfile>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    Ok(Json(store::get_store_profile(&state.db)?))
}

async fn update_store_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpdateStoreProfileRequest>,
) -> ApiResult<Json<StoreProfile>> {
    if req.is_qris_only_update() {
        require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    } else {
        require_role(&caller, &[UserRole::Owner])?;
    }
    Ok(Json(store::update_store_profile(&state.db, &caller, &req)?))
}

async fn upload_store_logo_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    multipart: Multipart,
) -> ApiResult<Json<MediaSaveResult>> {
    require_role(&caller, &[UserRole::Owner])?;
    let bytes = extract_multipart_file(multipart, "file", MAX_IMAGE_UPLOAD_BYTES).await?;
    validate_image_magic_bytes(&bytes)?;
    let saved = media::save_store_logo(state.db.data_dir(), &bytes)?;
    let _ = store::update_store_profile(
        &state.db,
        &caller,
        &UpdateStoreProfileRequest {
            logo_path: Some(saved.relative_path.clone()),
            ..Default::default()
        },
    )?;
    Ok(Json(saved))
}

async fn delete_store_logo_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<StoreProfile>> {
    require_role(&caller, &[UserRole::Owner])?;
    Ok(Json(store::clear_store_logo(&state.db, &caller)?))
}

async fn upload_store_qris_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    multipart: Multipart,
) -> ApiResult<Json<MediaSaveResult>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let bytes = extract_multipart_file(multipart, "file", MAX_IMAGE_UPLOAD_BYTES).await?;
    validate_image_magic_bytes(&bytes)?;
    let saved = media::save_qris_image(state.db.data_dir(), &bytes)?;
    let _ = store::set_store_qris_image(&state.db, &caller, &saved.relative_path)?;
    Ok(Json(saved))
}

async fn delete_store_qris_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<StoreProfile>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::clear_store_qris_image(&state.db, &caller)?))
}

async fn list_bank_accounts_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<IncludeInactiveQuery>,
) -> ApiResult<Json<Vec<StoreBankAccount>>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let include_inactive = caller.device_id.is_none() && q.include_inactive.unwrap_or(false);
    Ok(Json(store::list_bank_accounts(
        &state.db,
        include_inactive,
    )?))
}

async fn create_bank_account_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpsertBankAccountRequest>,
) -> ApiResult<Json<StoreBankAccount>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::create_bank_account(&state.db, &caller, &req)?))
}

async fn update_bank_account_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertBankAccountRequest>,
) -> ApiResult<Json<StoreBankAccount>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::update_bank_account(
        &state.db, &caller, &id, &req,
    )?))
}

async fn delete_bank_account_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    store::delete_bank_account(&state.db, &caller, &id)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Default, Deserialize)]
struct DisplayTokenQuery {
    token: Option<String>,
}

/// Endpoint publik aman untuk Layar Pembeli (Customer Display).
/// Menerima `?token=<display_token>`, `?token=<bearer_token>`, atau header `Authorization: Bearer <token>`.
/// Hanya mengembalikan info pembayaran non-sensitif (nama toko, logo, QRIS, rekening aktif).
async fn display_payment_info_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<DisplayTokenQuery>,
) -> ApiResult<Json<DisplayPaymentInfo>> {
    let mut authorized = false;

    if let Some(tok) = q.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if state.is_valid_display_token(tok) || resolve_auth_context(&state, tok).is_ok() {
            authorized = true;
        }
    }

    if !authorized {
        if let Some(raw_auth) = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
        {
            let trimmed = raw_auth.trim();
            if let Some(tok) = trimmed
                .strip_prefix("Bearer ")
                .or_else(|| trimmed.strip_prefix("bearer "))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if state.is_valid_display_token(tok) || resolve_auth_context(&state, tok).is_ok() {
                    authorized = true;
                }
            }
        }
    }

    if !authorized {
        return Err(ApiError::unauthorized(
            "Token layar pembeli tidak valid atau belum terautentikasi.",
        ));
    }

    Ok(Json(store::get_display_payment_info(&state.db)?))
}

async fn seed_demo_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner])?;
    let count = auth::seed_demo_data(&state.db, &caller)?;
    state.broadcast_event("stock_updated", json!({ "reason": "seed_demo" }));
    Ok(Json(json!({ "ok": true, "seeded_products": count })))
}

async fn clear_demo_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner])?;
    let safety_backup = auth::clear_demo_data(&state.db, &caller)?;
    state.broadcast_event("stock_updated", json!({ "reason": "clear_demo" }));
    Ok(Json(json!({
        "ok": true,
        "safety_backup": safety_backup.file_name,
    })))
}

async fn list_users_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Vec<User>>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(auth::list_users(&state.db)?))
}

async fn get_user_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<User>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(auth::get_user(&state.db, &id)?))
}

async fn create_user_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreateUserRequest>,
) -> ApiResult<Json<User>> {
    require_role(&caller, &[UserRole::Owner])?;
    Ok(Json(auth::create_user(&state.db, &caller, &req)?))
}

async fn update_user_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpdateUserRequest>,
) -> ApiResult<Json<User>> {
    require_role(&caller, &[UserRole::Owner])?;
    let cred_changed = req.password.as_deref().is_some_and(|s| !s.is_empty())
        || req.pin.as_deref().is_some_and(|s| !s.trim().is_empty())
        || req.clear_pin == Some(true);
    let updated = auth::update_user(&state.db, &caller, &id, &req)?;
    if !updated.is_active || (cred_changed && id != caller.user_id) {
        state.invalidate_user_sessions(&id);
    }
    Ok(Json(updated))
}

async fn list_audit_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<AuditFilter>,
) -> ApiResult<Json<PagedResult<AuditLog>>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(auth::list_audit_logs(&state.db, &filter)?))
}

// ---------------------------------------------------------------------------
// Categories, Suppliers, Customers
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct IncludeInactiveQuery {
    include_inactive: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct PartyListQuery {
    search: Option<String>,
    include_inactive: Option<bool>,
}

async fn list_categories_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<IncludeInactiveQuery>,
) -> ApiResult<Json<Vec<Category>>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    Ok(Json(store::list_categories(
        &state.db,
        q.include_inactive.unwrap_or(false),
    )?))
}

async fn create_category_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpsertCategoryRequest>,
) -> ApiResult<Json<Category>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::create_category(&state.db, &caller, &req)?))
}

async fn update_category_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertCategoryRequest>,
) -> ApiResult<Json<Category>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::update_category(&state.db, &caller, &id, &req)?))
}

async fn delete_category_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    store::delete_category(&state.db, &caller, &id)?;
    Ok(Json(json!({ "ok": true })))
}

async fn list_suppliers_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<PartyListQuery>,
) -> ApiResult<Json<Vec<Supplier>>> {
    require_desktop(&caller)?;
    Ok(Json(store::list_suppliers(
        &state.db,
        q.search.as_deref(),
        q.include_inactive.unwrap_or(false),
    )?))
}

async fn get_supplier_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Supplier>> {
    require_desktop(&caller)?;
    Ok(Json(store::get_supplier(&state.db, &id)?))
}

async fn create_supplier_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpsertSupplierRequest>,
) -> ApiResult<Json<Supplier>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::create_supplier(&state.db, &caller, &req)?))
}

async fn update_supplier_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertSupplierRequest>,
) -> ApiResult<Json<Supplier>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::update_supplier(&state.db, &caller, &id, &req)?))
}

async fn list_customers_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<PartyListQuery>,
) -> ApiResult<Json<Vec<Customer>>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    Ok(Json(store::list_customers(
        &state.db,
        q.search.as_deref(),
        q.include_inactive.unwrap_or(false),
    )?))
}

async fn get_customer_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Customer>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    Ok(Json(store::get_customer(&state.db, &id)?))
}

async fn create_customer_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpsertCustomerRequest>,
) -> ApiResult<Json<Customer>> {
    require_desktop(&caller)?;
    Ok(Json(store::create_customer(&state.db, &caller, &req)?))
}

async fn update_customer_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertCustomerRequest>,
) -> ApiResult<Json<Customer>> {
    require_desktop(&caller)?;
    Ok(Json(store::update_customer(&state.db, &caller, &id, &req)?))
}

// ---------------------------------------------------------------------------
// Products, Multi-units, Barcodes, Media
// ---------------------------------------------------------------------------

async fn list_products_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<ProductFilter>,
) -> ApiResult<Json<PagedResult<ProductDetail>>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    let mut res = products::list_products(&state.db, &filter)?;
    for item in &mut res.items {
        scrub_product_detail_cost_if_needed(&caller, item);
    }
    Ok(Json(res))
}

async fn get_product_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<ProductDetail>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    let mut detail = products::get_product_detail(&state.db, &id)?;
    scrub_product_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn lookup_barcode_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(code): Path<String>,
) -> ApiResult<Json<BarcodeLookupResult>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    let mut res = products::lookup_by_barcode(&state.db, &code)?;
    scrub_product_detail_cost_if_needed(&caller, &mut res.product);
    Ok(Json(res))
}

async fn create_product_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<UpsertProductRequest>,
) -> ApiResult<Json<ProductDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let detail = products::create_product(&state.db, &caller, &req)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "product_created", "product_ids": [detail.product.id] }),
    );
    Ok(Json(detail))
}

async fn update_product_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertProductRequest>,
) -> ApiResult<Json<ProductDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let detail = products::update_product(&state.db, &caller, &id, &req)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "product_updated", "product_ids": [detail.product.id] }),
    );
    Ok(Json(detail))
}

async fn delete_product_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    products::delete_product(&state.db, &caller, &id)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "product_deleted", "product_ids": [id] }),
    );
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Default, Deserialize)]
struct PrefixQuery {
    prefix: Option<String>,
}

async fn generate_sku_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<PrefixQuery>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let sku = products::generate_sku(&state.db, q.prefix.as_deref())?;
    Ok(Json(json!({ "sku": sku })))
}

async fn generate_ean13_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let barcode = products::generate_ean13(&state.db)?;
    Ok(Json(json!({ "barcode": barcode })))
}

async fn barcode_svg_handler(
    Caller(caller): Caller,
    Path(code): Path<String>,
) -> Result<Response, ApiError> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    let svg = printer::render_barcode_svg(&code);
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        svg,
    )
        .into_response())
}

async fn upload_product_image_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    multipart: Multipart,
) -> ApiResult<Json<MediaSaveResult>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let bytes = extract_multipart_file(multipart, "file", MAX_IMAGE_UPLOAD_BYTES).await?;
    validate_image_magic_bytes(&bytes)?;
    Ok(Json(media::save_product_image(
        state.db.data_dir(),
        &bytes,
    )?))
}

async fn cleanup_media_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner])?;
    let deleted = media::delete_orphan_media(&state.db)?;
    Ok(Json(json!({ "deleted": deleted })))
}

async fn serve_media_handler(
    State(state): State<AppState>,
    Path(path): Path<String>,
) -> Result<Response, ApiError> {
    let rel = path.trim_start_matches('/');
    let bytes = media::read_media_bytes(state.db.data_dir(), rel)?;
    // Batasi Content-Type hanya ke tipe gambar aman agar tidak pernah melayani HTML/SVG aktif.
    let guessed = mime_guess::from_path(rel).first_or_octet_stream();
    let safe_mime = match guessed.as_ref() {
        "image/webp" | "image/png" | "image/jpeg" | "image/gif" | "image/bmp" => guessed.as_ref(),
        _ => "application/octet-stream",
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, safe_mime.to_string()),
            (
                header::CACHE_CONTROL,
                "public, max-age=31536000, immutable".to_string(),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct ShiftListQuery {
    date_from: Option<String>,
    date_to: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn active_shift_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Option<CashierShift>>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    Ok(Json(sales::get_active_shift(&state.db, &caller.user_id)?))
}

async fn open_shift_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<OpenShiftRequest>,
) -> ApiResult<Json<CashierShift>> {
    require_desktop(&caller)?;
    Ok(Json(sales::open_shift(&state.db, &caller, &req)?))
}

async fn close_shift_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<CloseShiftRequest>,
) -> ApiResult<Json<CashierShift>> {
    require_desktop(&caller)?;
    Ok(Json(sales::close_shift(&state.db, &caller, &id, &req)?))
}

async fn list_shifts_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<ShiftListQuery>,
) -> ApiResult<Json<PagedResult<CashierShift>>> {
    require_desktop(&caller)?;
    let all = sales::list_shifts(&state.db, q.date_from.as_deref(), q.date_to.as_deref(), 500)?;
    let page = q.page.unwrap_or(1).max(1);
    let page_size = q.page_size.unwrap_or(25).clamp(1, 200);
    let total = all.len() as i64;
    let start = ((page - 1) * page_size) as usize;
    let items: Vec<CashierShift> = all
        .into_iter()
        .skip(start)
        .take(page_size as usize)
        .collect();
    Ok(Json(PagedResult::new(items, total, page, page_size)))
}

// ---------------------------------------------------------------------------
// Sales, Holds, Void, Returns
// ---------------------------------------------------------------------------

async fn list_sales_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<SaleFilter>,
) -> ApiResult<Json<PagedResult<Sale>>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let mut page = sales::list_sales(&state.db, &filter)?;
    for s in &mut page.items {
        scrub_sale_cost_if_needed(&caller, s);
    }
    Ok(Json(page))
}

async fn get_sale_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<SaleDetail>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let mut detail = sales::get_sale_detail(&state.db, &id)?;
    scrub_sale_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn checkout_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CheckoutRequest>,
) -> ApiResult<Json<SaleDetail>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let had_hold = req.hold_sale_id.is_some();
    let sale_actor = resolve_sale_actor(&state.db, &caller)?;
    let mut detail = sales::checkout(&state.db, &sale_actor, &req)?;
    let product_ids: Vec<String> = detail.items.iter().map(|i| i.product_id.clone()).collect();
    state.broadcast_event(
        "sale_created",
        json!({
            "sale_id": detail.sale.id,
            "invoice_no": detail.sale.invoice_no,
            "grand_total": detail.sale.grand_total,
            "device_id": caller.device_id,
            "user_name": caller.full_name,
        }),
    );
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "sale_checkout", "product_ids": product_ids }),
    );
    if had_hold {
        state.broadcast_event(
            "held_sales_updated",
            json!({ "action": "resumed_checkout", "sale_id": detail.sale.id }),
        );
    }
    scrub_sale_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn hold_sale_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<HoldSaleRequest>,
) -> ApiResult<Json<SaleDetail>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let sale_actor = resolve_sale_actor(&state.db, &caller)?;
    let mut detail = sales::hold_sale(&state.db, &sale_actor, &req)?;
    state.broadcast_event(
        "held_sales_updated",
        json!({
            "action": "created",
            "sale_id": detail.sale.id,
            "invoice_no": detail.sale.invoice_no,
            "customer_name": detail.sale.customer_name,
            "user_name": caller.full_name,
            "grand_total": detail.sale.grand_total,
            "notes": detail.sale.notes,
            "device_id": caller.device_id,
        }),
    );
    scrub_sale_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn list_held_sales_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Vec<Sale>>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let details = sales::list_held_sales(&state.db)?;
    let list = details
        .into_iter()
        .map(|mut d| {
            scrub_sale_cost_if_needed(&caller, &mut d.sale);
            d.sale
        })
        .collect();
    Ok(Json(list))
}

async fn delete_held_sale_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    sales::delete_held_sale(&state.db, &caller, &id)?;
    state.broadcast_event(
        "held_sales_updated",
        json!({ "action": "deleted", "sale_id": id }),
    );
    Ok(Json(json!({ "ok": true })))
}

async fn void_sale_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<VoidSaleRequest>,
) -> ApiResult<Json<SaleDetail>> {
    require_desktop(&caller)?;
    let mut detail = sales::void_sale(&state.db, &caller, &id, &req)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "sale_void", "sale_id": detail.sale.id }),
    );
    scrub_sale_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn create_sale_return_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreateSaleReturnRequest>,
) -> ApiResult<Json<SaleReturnDetail>> {
    require_desktop(&caller)?;
    let mut detail = sales::create_sale_return(&state.db, &caller, &req)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "sale_return", "sale_id": detail.sale_return.sale_id }),
    );
    scrub_sale_return_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn list_sale_returns_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<SaleReturn>>> {
    require_desktop(&caller)?;
    let details = sales::list_sale_returns(&state.db, Some(&id))?;
    Ok(Json(details.into_iter().map(|d| d.sale_return).collect()))
}

// ---------------------------------------------------------------------------
// Purchases, Stock Movements, Opname, Debt Payments, Cash Entries
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct PurchaseListQuery {
    date_from: Option<String>,
    date_to: Option<String>,
    supplier_id: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn list_purchases_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<PurchaseListQuery>,
) -> ApiResult<Json<PurchaseListResult>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(inventory::list_purchases(
        &state.db,
        q.date_from.as_deref(),
        q.date_to.as_deref(),
        q.supplier_id.as_deref(),
        q.page.unwrap_or(1),
        q.page_size.unwrap_or(25),
    )?))
}

async fn get_purchase_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<PurchaseDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(inventory::get_purchase_detail(&state.db, &id)?))
}

async fn create_purchase_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreatePurchaseRequest>,
) -> ApiResult<Json<PurchaseDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let detail = inventory::create_purchase(&state.db, &caller, &req)?;
    let product_ids: Vec<String> = detail.items.iter().map(|i| i.product_id.clone()).collect();
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "purchase_created", "product_ids": product_ids }),
    );
    Ok(Json(detail))
}

async fn list_stock_movements_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<StockMovementFilter>,
) -> ApiResult<Json<PagedResult<StockMovement>>> {
    require_desktop(&caller)?;
    let mut page = inventory::list_stock_movements(&state.db, &filter)?;
    for mv in &mut page.items {
        scrub_stock_movement_cost_if_needed(&caller, mv);
    }
    Ok(Json(page))
}

async fn adjust_stock_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<ManualStockAdjustRequest>,
) -> ApiResult<Json<Product>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let _new_qty = inventory::adjust_stock(&state.db, &caller, &req)?;
    let detail = products::get_product_detail(&state.db, &req.product_id)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "manual_adjust", "product_ids": [detail.product.id] }),
    );
    Ok(Json(detail.product))
}

#[derive(Debug, Default, Deserialize)]
struct OpnameListQuery {
    status: Option<String>,
}

async fn list_opnames_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<OpnameListQuery>,
) -> ApiResult<Json<Vec<StockOpname>>> {
    require_desktop_or_device_perm(&caller, &["stock_opname"])?;
    let mut items = inventory::list_opnames(&state.db, q.status.as_deref())?;
    for op in &mut items {
        scrub_opname_cost_if_needed(&caller, op);
    }
    Ok(Json(items))
}

async fn create_opname_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreateOpnameRequest>,
) -> ApiResult<Json<StockOpnameDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(inventory::create_opname(&state.db, &caller, &req)?))
}

async fn get_opname_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<StockOpnameDetail>> {
    require_desktop_or_device_perm(&caller, &["stock_opname"])?;
    let mut detail = inventory::get_opname_detail(&state.db, &id)?;
    scrub_opname_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn upsert_opname_count_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Json(req): Json<UpsertOpnameCountRequest>,
) -> ApiResult<Json<StockOpnameDetail>> {
    require_desktop_or_device_perm(&caller, &["stock_opname"])?;
    let mut detail = inventory::upsert_opname_count(&state.db, &caller, &id, &req)?;
    state.broadcast_event(
        "opname_submitted",
        json!({
            "opname_id": id,
            "product_id": req.product_id,
            "counted_qty": req.counted_qty,
            "device_id": caller.device_id,
            "device_name": caller.full_name,
        }),
    );
    scrub_opname_detail_cost_if_needed(&caller, &mut detail);
    Ok(Json(detail))
}

async fn finalize_opname_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<StockOpnameDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let detail = inventory::finalize_opname(&state.db, &caller, &id)?;
    state.broadcast_event(
        "stock_updated",
        json!({ "reason": "opname_finalized", "opname_id": id }),
    );
    Ok(Json(detail))
}

async fn cancel_opname_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<StockOpnameDetail>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let _ = inventory::cancel_opname(&state.db, &caller, &id)?;
    Ok(Json(inventory::get_opname_detail(&state.db, &id)?))
}

#[derive(Debug, Default, Deserialize)]
struct DebtListQuery {
    party_type: Option<String>,
    party_id: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn list_debt_payments_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<DebtListQuery>,
) -> ApiResult<Json<PagedResult<DebtPayment>>> {
    require_desktop(&caller)?;
    Ok(Json(inventory::list_debt_payments(
        &state.db,
        q.party_type.as_deref(),
        q.party_id.as_deref(),
        q.page.unwrap_or(1),
        q.page_size.unwrap_or(25),
    )?))
}

async fn create_debt_payment_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreateDebtPaymentRequest>,
) -> ApiResult<Json<DebtPayment>> {
    require_desktop(&caller)?;
    Ok(Json(inventory::create_debt_payment(
        &state.db, &caller, &req,
    )?))
}

async fn list_cash_entries_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<CashEntryFilter>,
) -> ApiResult<Json<CashListResult>> {
    require_desktop(&caller)?;
    Ok(Json(inventory::list_cash_entries(&state.db, &filter)?))
}

async fn create_cash_entry_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<CreateCashEntryRequest>,
) -> ApiResult<Json<CashEntry>> {
    require_desktop(&caller)?;
    Ok(Json(inventory::create_cash_entry(
        &state.db, &caller, &req,
    )?))
}

async fn delete_cash_entry_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    inventory::delete_cash_entry(&state.db, &caller, &id)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

async fn dashboard_report_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<ReportFilter>,
) -> ApiResult<Json<DashboardSummary>> {
    let is_mobile_staff_manager = caller.device_id.is_some()
        && !caller.user_id.starts_with("device:")
        && caller.role.can_view_cost();
    if caller.device_id.is_some() && !is_mobile_staff_manager {
        return Err(ApiError::forbidden(
            "Masuk dengan PIN Pemilik atau Manajer di HP untuk melihat ringkasan toko.",
        ));
    }
    let mut summary = reports::dashboard_summary(&state.db, &filter)?;
    // Pertahankan kebijakan keamanan: HPP dan margin modal tidak pernah dikirim ke kasir atau perangkat HP.
    scrub_dashboard_cost_if_needed(&caller, &mut summary);
    Ok(Json(summary))
}

async fn profit_loss_report_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<ReportFilter>,
) -> ApiResult<Json<ProfitLossReport>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(reports::profit_loss_report(&state.db, &filter)?))
}

async fn sales_summary_report_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(filter): Query<ReportFilter>,
) -> ApiResult<Json<SalesSummaryReport>> {
    require_desktop(&caller)?;
    let mut report = reports::sales_summary_report(&state.db, &filter)?;
    scrub_sales_summary_cost_if_needed(&caller, &mut report);
    Ok(Json(report))
}

async fn inventory_valuation_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<InventoryValuationReport>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(reports::inventory_valuation_report(&state.db)?))
}

async fn debt_summary_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<DebtSummaryReport>> {
    require_desktop(&caller)?;
    Ok(Json(reports::debt_summary_report(&state.db)?))
}

// ---------------------------------------------------------------------------
// Excel Import / Export
// ---------------------------------------------------------------------------

const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

fn parse_template_kind(raw: &str) -> Result<TemplateKind, ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "products" => Ok(TemplateKind::Products),
        "categories_suppliers" => Ok(TemplateKind::CategoriesSuppliers),
        "customers" => Ok(TemplateKind::Customers),
        "stock_opname" => Ok(TemplateKind::StockOpname),
        _ => Err(ApiError::bad_request(format!(
            "Jenis template Excel tidak dikenal: {raw}"
        ))),
    }
}

fn parse_export_kind(raw: &str) -> Result<ExportKind, ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "products" => Ok(ExportKind::Products),
        "sales_summary" => Ok(ExportKind::SalesSummary),
        "sales_detail" => Ok(ExportKind::SalesDetail),
        "purchases" => Ok(ExportKind::Purchases),
        "stock_ledger" => Ok(ExportKind::StockLedger),
        "debts" => Ok(ExportKind::Debts),
        "profit_loss" => Ok(ExportKind::ProfitLoss),
        "shifts" => Ok(ExportKind::Shifts),
        "expenses" => Ok(ExportKind::Expenses),
        _ => Err(ApiError::bad_request(format!(
            "Jenis export Excel tidak dikenal: {raw}"
        ))),
    }
}

fn template_kind_slug(kind: TemplateKind) -> &'static str {
    match kind {
        TemplateKind::Products => "products",
        TemplateKind::CategoriesSuppliers => "categories_suppliers",
        TemplateKind::Customers => "customers",
        TemplateKind::StockOpname => "stock_opname",
    }
}

fn export_kind_slug(kind: ExportKind) -> &'static str {
    match kind {
        ExportKind::Products => "products",
        ExportKind::SalesSummary => "sales_summary",
        ExportKind::SalesDetail => "sales_detail",
        ExportKind::Purchases => "purchases",
        ExportKind::StockLedger => "stock_ledger",
        ExportKind::Debts => "debts",
        ExportKind::ProfitLoss => "profit_loss",
        ExportKind::Shifts => "shifts",
        ExportKind::Expenses => "expenses",
    }
}

async fn excel_template_handler(
    Caller(caller): Caller,
    Path(kind_str): Path<String>,
) -> Result<Response, ApiError> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let kind = parse_template_kind(&kind_str)?;
    let bytes = excel::generate_template(kind)?;
    let fname = format!("template_sakutoko_{}.xlsx", template_kind_slug(kind));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, XLSX_MIME.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{fname}\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn excel_preview_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    mut multipart: Multipart,
) -> ApiResult<Json<ImportPreview>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let mut kind_raw = None;
    let mut file_bytes = None;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        tracing::warn!("Gagal membaca multipart import Excel: {e}");
        ApiError::bad_request("Gagal membaca berkas Excel yang diunggah. Coba unggah ulang.")
    })? {
        match field.name() {
            Some("kind") => {
                kind_raw = Some(field.text().await.map_err(|e| {
                    tracing::warn!("Gagal membaca jenis import Excel: {e}");
                    ApiError::bad_request("Gagal membaca jenis import yang dipilih.")
                })?);
            }
            Some("file") => {
                let data = field.bytes().await.map_err(|e| {
                    tracing::warn!("Gagal membaca isi berkas Excel: {e}");
                    ApiError::bad_request("Gagal membaca isi berkas Excel.")
                })?;
                if data.is_empty() {
                    return Err(ApiError::bad_request("File Excel yang diunggah kosong."));
                }
                if data.len() > MAX_EXCEL_UPLOAD_BYTES {
                    return Err(ApiError::bad_request(
                        "Ukuran file Excel melebihi batas maksimal 25 MB.",
                    ));
                }
                file_bytes = Some(data.to_vec());
            }
            _ => {}
        }
    }

    let kind = parse_template_kind(kind_raw.as_deref().unwrap_or("products"))?;
    let bytes = file_bytes.ok_or_else(|| ApiError::bad_request("File Excel wajib diunggah."))?;
    validate_spreadsheet_upload_bytes(&bytes)?;
    Ok(Json(excel::preview_import(&state.db, kind, &bytes)?))
}

async fn excel_commit_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<ImportCommitRequest>,
) -> ApiResult<Json<ImportCommitResult>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let res = excel::commit_import(&state.db, &caller, req)?;
    state.broadcast_event("stock_updated", json!({ "reason": "excel_import" }));
    Ok(Json(res))
}

async fn excel_export_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(kind_str): Path<String>,
    Query(filter): Query<ReportFilter>,
) -> Result<Response, ApiError> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let kind = parse_export_kind(&kind_str)?;
    let bytes = excel::export_excel(&state.db, kind, &filter)?;
    let fname = format!("export_sakutoko_{}.xlsx", export_kind_slug(kind));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, XLSX_MIME.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{fname}\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Printer & Receipts
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct ReceiptQuery {
    width: Option<String>,
    paper_width: Option<String>,
    paper_width_mm: Option<u32>,
    open_drawer: Option<bool>,
}

async fn list_printers_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_desktop(&caller)?;
    let printers = state.list_printers();
    Ok(Json(json!({ "printers": printers })))
}

async fn receipt_html_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(sale_id): Path<String>,
    Query(q): Query<ReceiptQuery>,
) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id)?;
    let mut cfg = ReceiptConfig::from(&store_profile);
    if let Some(w) = q.width.or(q.paper_width) {
        cfg.paper_width = w;
    }
    let html = printer::render_receipt_html(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
        &cfg,
        Some(state.db.data_dir()),
    );
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        html,
    )
        .into_response())
}

async fn invoice_html_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(sale_id): Path<String>,
) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id)?;
    let html = printer::render_invoice_a4_html(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
    );
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        html,
    )
        .into_response())
}

async fn escpos_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(sale_id): Path<String>,
    Query(q): Query<ReceiptQuery>,
) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id)?;
    let mut cfg = ReceiptConfig::from(&store_profile);
    if let Some(w) = q.width.or(q.paper_width) {
        cfg.paper_width = w;
    }
    if let Some(open) = q.open_drawer {
        cfg.open_cash_drawer = open;
    }
    let bytes = printer::build_escpos_receipt(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
        &cfg,
    );
    let safe_inv: String = detail
        .sale
        .invoice_no
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let safe_inv = if safe_inv.is_empty() {
        "nota".to_string()
    } else {
        safe_inv
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"struk_{safe_inv}.bin\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
struct LabelsHtmlBody {
    items: Vec<BarcodeLabelItem>,
    #[serde(default)]
    config: Option<BarcodeLabelConfig>,
}

async fn labels_html_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<LabelsHtmlBody>,
) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let cfg = body.config.unwrap_or(BarcodeLabelConfig {
        store_name: store_profile.name,
        show_store_name: true,
        show_price: true,
        show_rack: false,
        columns: 3,
    });
    let html = printer::render_barcode_labels_html(&body.items, &cfg);
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        html,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// Backups & Storage
// ---------------------------------------------------------------------------

async fn storage_stats_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<StorageStats>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(state.db.storage_stats()?))
}

async fn list_backups_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Vec<BackupInfo>>> {
    require_role(&caller, &[UserRole::Owner])?;
    Ok(Json(backup::list_backups(state.db.data_dir())?))
}

#[derive(Debug, Default, Deserialize)]
struct CreateBackupBody {
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    dest_dir: Option<String>,
}

async fn create_backup_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    body: Option<Json<CreateBackupBody>>,
) -> ApiResult<Json<BackupInfo>> {
    require_role(&caller, &[UserRole::Owner])?;
    let payload = body.map(|b| b.0).unwrap_or_default();
    let note = payload.note.as_deref().unwrap_or("Backup manual");
    // Lewat HTTP, tolak tujuan direktori eksternal untuk mencegah arbitrary file write.
    if let Some(ref dest_str) = payload.dest_dir {
        let trimmed = dest_str.trim();
        if !trimmed.is_empty() {
            let backups_dir = state.db.backups_dir();
            let same_dir = std::fs::canonicalize(trimmed)
                .ok()
                .zip(std::fs::canonicalize(&backups_dir).ok())
                .is_some_and(|(a, b)| a == b);
            if !same_dir {
                return Err(ApiError::bad_request(
                    "Folder tujuan backup khusus tidak tersedia pada akses jaringan ini.",
                ));
            }
        }
    }
    Ok(Json(backup::create_backup(&state.db, None, note, false)?))
}

#[derive(Debug, Deserialize)]
struct BackupRefBody {
    file_name: Option<String>,
    file_path: Option<String>,
}

fn resolve_backup_path(state: &AppState, body: &BackupRefBody) -> Result<PathBuf, ApiError> {
    let backups_dir = state.db.backups_dir();
    if let Some(ref name) = body.file_name {
        if !is_valid_safe_filename(name) || !name.to_ascii_lowercase().ends_with(".zip") {
            return Err(ApiError::bad_request("Nama berkas backup tidak valid."));
        }
        return Ok(backups_dir.join(name));
    }
    if let Some(ref p) = body.file_path {
        let candidate = PathBuf::from(p);
        let name = candidate.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if !is_valid_safe_filename(name) || !name.to_ascii_lowercase().ends_with(".zip") {
            return Err(ApiError::bad_request("Lokasi berkas backup tidak valid."));
        }
        let canon_dir = std::fs::canonicalize(&backups_dir)
            .map_err(|_| ApiError::not_found("Folder backup tidak ditemukan."))?;
        let canon_target = std::fs::canonicalize(&candidate).map_err(|_| {
            ApiError::bad_request(
                "Lokasi berkas backup tidak valid atau berada di luar folder backup.",
            )
        })?;
        if canon_target.parent() != Some(canon_dir.as_path()) || !canon_target.is_file() {
            return Err(ApiError::bad_request(
                "Lokasi berkas backup harus berada di dalam folder backup SakuToko.",
            ));
        }
        return Ok(canon_target);
    }
    Err(ApiError::bad_request(
        "Nama berkas backup wajib disertakan.",
    ))
}

async fn verify_backup_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<BackupRefBody>,
) -> ApiResult<Json<BackupManifest>> {
    require_role(&caller, &[UserRole::Owner])?;
    let path = resolve_backup_path(&state, &body)?;
    Ok(Json(backup::verify_backup(&path)?))
}

async fn restore_backup_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<BackupRefBody>,
) -> ApiResult<Json<BackupManifest>> {
    require_role(&caller, &[UserRole::Owner])?;
    let path = resolve_backup_path(&state, &body)?;
    let manifest = backup::restore_backup(&state.db, &path)?;
    state.on_database_restored();
    Ok(Json(manifest))
}

async fn extract_backup_zip_multipart(mut multipart: Multipart) -> Result<Vec<u8>, ApiError> {
    let mut uploaded: Option<Vec<u8>> = None;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        tracing::warn!("Gagal membaca multipart unggahan backup: {e}");
        ApiError::bad_request("Gagal membaca berkas backup yang diunggah. Coba unggah ulang.")
    })? {
        if field.name() == Some("file") {
            if let Some(fname) = field.file_name() {
                if !fname.to_ascii_lowercase().ends_with(".zip") {
                    return Err(ApiError::bad_request(
                        "Berkas backup yang diunggah harus berformat .zip.",
                    ));
                }
            }
            let bytes = field.bytes().await.map_err(|e| {
                tracing::warn!("Gagal membaca isi berkas backup: {e}");
                ApiError::bad_request("Gagal membaca isi berkas backup.")
            })?;
            if bytes.is_empty() {
                return Err(ApiError::bad_request("Berkas backup yang diunggah kosong."));
            }
            if bytes.len() > backup::MAX_UPLOAD_BACKUP_BYTES {
                return Err(ApiError::bad_request(
                    "Ukuran berkas backup melebihi batas maksimal 100 MB.",
                ));
            }
            if bytes.len() < 4 || &bytes[0..4] != b"PK\x03\x04" {
                return Err(ApiError::bad_request(
                    "Format berkas tidak valid. Unggah arsip backup SakuToko berekstensi .zip.",
                ));
            }
            uploaded = Some(bytes.to_vec());
            break;
        }
    }

    uploaded.ok_or_else(|| {
        ApiError::bad_request("Berkas backup (.zip) pada kolom \"file\" wajib disertakan.")
    })
}

async fn upload_restore_backup_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    multipart: Multipart,
) -> ApiResult<Json<BackupManifest>> {
    require_role(&caller, &[UserRole::Owner])?;
    let bytes = extract_backup_zip_multipart(multipart).await?;
    let manifest = backup::save_and_restore_uploaded_backup(&state.db, &bytes)?;
    state.on_database_restored();
    Ok(Json(manifest))
}

async fn download_backup_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(file_name): Path<String>,
) -> Result<Response, ApiError> {
    require_role(&caller, &[UserRole::Owner])?;
    if !is_valid_safe_filename(&file_name) || !file_name.to_ascii_lowercase().ends_with(".zip") {
        return Err(ApiError::bad_request("Nama berkas backup tidak valid."));
    }
    let backups_dir = state.db.backups_dir();
    let candidate = backups_dir.join(&file_name);
    let canon_dir = std::fs::canonicalize(&backups_dir)
        .map_err(|_| ApiError::not_found("Folder backup tidak ditemukan."))?;
    let canon_target = std::fs::canonicalize(&candidate)
        .map_err(|_| ApiError::not_found("Berkas backup tidak ditemukan."))?;
    if canon_target.parent() != Some(canon_dir.as_path()) || !canon_target.is_file() {
        return Err(ApiError::bad_request("Nama berkas backup tidak valid."));
    }
    let bytes = tokio::fs::read(&canon_target)
        .await
        .map_err(|_| ApiError::not_found("Berkas backup tidak ditemukan."))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{file_name}\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---------------------------------------------------------------------------
// WiFi Companion Management, Pairing & Scan Push
// ---------------------------------------------------------------------------

async fn wifi_status_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<WifiServerStatus>> {
    require_desktop(&caller)?;
    Ok(Json(state.build_wifi_status()?))
}

#[derive(Debug, Default, Deserialize)]
struct WifiStartBody {
    port: Option<u16>,
}

async fn wifi_start_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    body: Option<Json<WifiStartBody>>,
) -> ApiResult<Json<WifiServerStatus>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let rt = state.runtime_info();
    // Validasi port jika disertakan, namun jangan timpa port aktif listener standalone
    // karena server HTTP ini sedang terikat pada `rt.port`.
    if let Some(Json(b)) = body {
        if let Some(p) = b.port {
            if p < 1024 {
                return Err(ApiError::bad_request(
                    "Nomor port harus di antara 1024 sampai 65535.",
                ));
            }
        }
    }
    state.set_running(true, rt.host.clone(), rt.port);
    wifi_status_handler(State(state), Caller(caller)).await
}

async fn wifi_stop_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<WifiServerStatus>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    // Catatan: jika dipanggil melalui HTTP standalone, menghentikan listener sendiri akan memutus koneksi;
    // manajemen stop penuh tersedia di desktop wrapper (Tauri WifiServerManager::stop).
    wifi_status_handler(State(state), Caller(caller)).await
}

#[derive(Debug, Deserialize)]
struct CreatePairingBody {
    #[serde(default = "default_cashier_role")]
    role: UserRole,
    #[serde(default)]
    permissions: Vec<String>,
    #[serde(default)]
    ttl_secs: Option<i64>,
    #[serde(default, alias = "preferred_ip")]
    selected_ip: Option<String>,
}

fn default_cashier_role() -> UserRole {
    UserRole::Cashier
}

async fn wifi_create_pairing_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<CreatePairingBody>,
) -> ApiResult<Json<PairingCodeResponse>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let resp = state.create_pairing_code(
        &caller,
        body.role,
        body.permissions,
        body.ttl_secs,
        body.selected_ip.as_deref(),
    )?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct PairDeviceBody {
    #[serde(alias = "code")]
    pairing_code: String,
    #[serde(default)]
    device_name: String,
}

async fn wifi_pair_handler(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    Json(body): Json<PairDeviceBody>,
) -> Response {
    if !state.check_pair_rate_limit(&client_ip) {
        return TooManyRequests(
            "Terlalu banyak percobaan kode pairing. Silakan tunggu 5 menit lalu coba lagi."
                .to_string(),
        )
        .into_response();
    }

    let code = body.pairing_code.trim();
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return ApiError::bad_request("Kode pairing harus berupa 6 digit angka.").into_response();
    }

    let code_hmac = match state.hmac_pairing_code(code) {
        Ok(h) => h,
        Err(e) => return ApiError::from(e).into_response(),
    };
    let bearer_token = generate_bearer_token("tlk");
    let token_hash = sha256_hex(&bearer_token);
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .chars()
        .take(200)
        .collect::<String>();

    let dev_name = if body.device_name.trim().is_empty() {
        "HP Kasir".to_string()
    } else {
        body.device_name.trim().chars().take(60).collect::<String>()
    };

    match auth::consume_pairing_code_and_register_device(
        &state.db,
        &code_hmac,
        &dev_name,
        &token_hash,
        &client_ip,
        &user_agent,
    ) {
        Ok(device) => {
            state.reset_pair_rate_limit(&client_ip);
            state.record_recent_pairing(
                code_hmac,
                client_ip,
                user_agent,
                dev_name,
                device.id.clone(),
                bearer_token.clone(),
            );
            state.broadcast_event(
                "device_paired",
                json!({ "device": device, "device_name": device.device_name }),
            );
            let (store_name, store_logo_path) = store::get_store_profile(&state.db)
                .map(|s| (s.name, s.logo_path))
                .unwrap_or_else(|_| (String::new(), None));
            (
                StatusCode::OK,
                Json(json!({
                    "token": bearer_token,
                    "device": device,
                    "store_name": store_name,
                    "store_logo_path": store_logo_path,
                    "server_time": now_iso(),
                })),
            )
                .into_response()
        }
        Err(e) => {
            // Toleransi idempoten singkat (<= 15 detik) jika HP yang persis sama
            // (IP + User-Agent + nama perangkat identik) melakukan double-submit atau
            // reload otomatis browser tepat setelah pairing berhasil, selama perangkat masih aktif.
            if let Some((cached_token, cached_device_id)) =
                state.lookup_recent_pairing(&code_hmac, &client_ip, &user_agent, &dev_name)
            {
                let cached_hash = sha256_hex(&cached_token);
                if let Ok(Some(device)) =
                    auth::find_active_device_by_token_hash(&state.db, &cached_hash)
                {
                    if device.id == cached_device_id
                        && device.approved
                        && device.revoked_at.is_none()
                    {
                        state.reset_pair_rate_limit(&client_ip);
                        let (store_name, store_logo_path) = store::get_store_profile(&state.db)
                            .map(|s| (s.name, s.logo_path))
                            .unwrap_or_else(|_| (String::new(), None));
                        return (
                            StatusCode::OK,
                            Json(json!({
                                "token": cached_token,
                                "device": device,
                                "store_name": store_name,
                                "store_logo_path": store_logo_path,
                                "server_time": now_iso(),
                                "replayed": true,
                            })),
                        )
                            .into_response();
                    }
                }
            }
            ApiError::from(e).into_response()
        }
    }
}

async fn wifi_list_devices_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Vec<PairedDevice>>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let mut devices = auth::list_paired_devices(&state.db)?;
    for dev in &mut devices {
        dev.online = state.is_device_online(&dev.id);
    }
    Ok(Json(devices))
}

async fn wifi_revoke_device_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    auth::revoke_paired_device(&state.db, &caller, &id)?;
    state.notify_device_revoked(&id);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
struct ScanPushBody {
    barcode: String,
    #[serde(default = "default_scan_mode")]
    mode: String,
}

fn default_scan_mode() -> String {
    "pos".to_string()
}

async fn wifi_scan_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<ScanPushBody>,
) -> ApiResult<Json<Value>> {
    require_desktop_or_device_perm(
        &caller,
        &["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
    )?;
    let barcode = body.barcode.trim();
    if barcode.is_empty() {
        return Err(ApiError::bad_request("Barcode tidak boleh kosong."));
    }

    let scan_count = if let Some(ref dev_id) = caller.device_id {
        auth::increment_device_scan(&state.db, dev_id)?
    } else {
        0
    };

    let mut found = products::lookup_by_barcode(&state.db, barcode).ok();
    let broadcast_product = found.as_ref().map(|f| {
        let mut p = f.product.clone();
        scrub_product_detail_cost_always(&mut p);
        p
    });
    if let Some(ref mut f) = found {
        scrub_product_detail_cost_if_needed(&caller, &mut f.product);
    }

    let product_detail = found.as_ref().map(|f| &f.product);
    let matched_unit = found.as_ref().and_then(|f| f.matched_unit.as_ref());

    state.broadcast_event(
        "barcode_scanned",
        json!({
            "barcode": barcode,
            "device_id": caller.device_id,
            "device_name": caller.full_name,
            "mode": body.mode,
            "product": broadcast_product,
            "matched_unit": matched_unit,
        }),
    );

    Ok(Json(json!({
        "ok": true,
        "barcode": barcode,
        "scan_count": scan_count,
        "product": product_detail,
        "matched_unit": matched_unit,
    })))
}

// ---------------------------------------------------------------------------
// Phase 2 R&D Handlers (Loyalty, PO Suggestions, DB Optimizer, Backup Health,
// WhatsApp Receipts/Debt Reminders, ESC/POS Diagnostics, Customer Display)
// ---------------------------------------------------------------------------

async fn get_loyalty_settings_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<LoyaltySettings>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    Ok(Json(store::get_loyalty_settings(&state.db)?))
}

async fn update_loyalty_settings_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(req): Json<LoyaltySettings>,
) -> ApiResult<Json<LoyaltySettings>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(store::update_loyalty_settings(
        &state.db, &caller, &req,
    )?))
}

#[derive(Debug, Default, Deserialize)]
struct PointsLimitQuery {
    limit: Option<i64>,
}

async fn list_customer_points_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(id): Path<String>,
    Query(q): Query<PointsLimitQuery>,
) -> ApiResult<Json<Vec<PointTransaction>>> {
    require_desktop(&caller)?;
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    Ok(Json(store::list_point_transactions(&state.db, &id, limit)?))
}

async fn optimize_db_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<DbDiagnostics>> {
    require_role(&caller, &[UserRole::Owner])?;
    Ok(Json(sakutoko_core::db::optimize_database(&state.db)?))
}

async fn reorder_suggestions_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Vec<SupplierReorderGroup>>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(reports::reorder_suggestions(&state.db)?))
}

async fn excel_export_reorder_po_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> Result<Response, ApiError> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let store_profile = store::get_store_profile(&state.db)?;
    let groups = reports::reorder_suggestions(&state.db)?;
    let bytes = excel::export_reorder_po_excel(&store_profile, &groups)?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, XLSX_MIME.to_string()),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"draft_po_sakutoko.xlsx\"".to_string(),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn backup_health_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<backup::BackupHealth>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    Ok(Json(backup::backup_health(state.db.data_dir())?))
}

async fn printer_test_page_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Query(q): Query<ReceiptQuery>,
) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let width_mm: u32 = if let Some(mm) = q.paper_width_mm {
        if mm <= 60 {
            58
        } else {
            80
        }
    } else {
        let width_str = q
            .width
            .or(q.paper_width)
            .unwrap_or_else(|| store_profile.receipt_paper_width.clone());
        if width_str.contains("58") {
            58
        } else {
            80
        }
    };
    let bytes = printer::build_escpos_test_page(&store_profile, width_mm);
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"tes_printer_{width_mm}mm.bin\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn printer_drawer_kick_handler(Caller(caller): Caller) -> Result<Response, ApiError> {
    require_desktop(&caller)?;
    let bytes = printer::build_escpos_drawer_kick();
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"buka_laci_kas.bin\"".to_string(),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn whatsapp_receipt_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(sale_id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let store_profile = store::get_store_profile(&state.db)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id)?;
    let phone = detail
        .sale
        .customer_id
        .as_deref()
        .and_then(|cid| store::get_customer(&state.db, cid).ok())
        .map(|c| c.phone)
        .unwrap_or_default();
    let text = printer::format_whatsapp_receipt(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
    );
    let wa_url = build_wa_share_url(&phone, &text);
    Ok(Json(json!({
        "text": text,
        "phone": normalize_wa_phone(&phone),
        "wa_url": wa_url,
    })))
}

#[derive(Debug, Default, Deserialize)]
struct RemotePrintBody {
    #[serde(default)]
    open_drawer: Option<bool>,
}

async fn remote_print_sale_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(sale_id): Path<String>,
    body: Option<Json<RemotePrintBody>>,
) -> ApiResult<Json<Value>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let store_profile = store::get_store_profile(&state.db)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id)?;
    let mut cfg = ReceiptConfig::from(&store_profile);
    if let Some(Json(b)) = body {
        if let Some(open) = b.open_drawer {
            cfg.open_cash_drawer = open;
        }
    }
    let bytes = printer::build_escpos_receipt(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
        &cfg,
    );
    let doc_name = format!("SakuToko {}", detail.sale.invoice_no);
    match state.invoke_remote_print(&store_profile.printer_name, &doc_name, &bytes) {
        Some(Ok(result)) => Ok(Json(result)),
        Some(Err(err_msg)) => Err(ApiError::bad_request(err_msg)),
        None => Ok(Json(json!({
            "sent": false,
            "bytes_written": bytes.len(),
            "printer_name": store_profile.printer_name,
            "message": "Cetak langsung ke printer kasir hanya tersedia saat aplikasi desktop SakuToko (.exe) berjalan di Windows dengan printer thermal terhubung.",
        }))),
    }
}

#[derive(Debug, Deserialize)]
struct MobileStaffPinBody {
    pin: String,
}

async fn wifi_staff_pin_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<MobileStaffPinBody>,
) -> ApiResult<Json<Value>> {
    let device_id = caller.device_id.clone().ok_or_else(|| {
        ApiError::bad_request(
            "Fitur ini hanya dapat digunakan dari HP petugas yang sudah terhubung.",
        )
    })?;
    let device = auth::list_paired_devices(&state.db)?
        .into_iter()
        .find(|d| d.id == device_id && d.approved && d.revoked_at.is_none())
        .ok_or_else(|| {
            ApiError::unauthorized("Akses perangkat HP ini sudah dicabut atau berakhir.")
        })?;
    let rate_key = format!("staff-pin:{device_id}");
    if state.is_auth_rate_limited(&rate_key, MAX_STAFF_PIN_FAILURES_PER_WINDOW) {
        return Err(ApiError::too_many_requests(
            "Terlalu banyak percobaan PIN petugas gagal pada HP ini. Tunggu 5 menit lalu coba lagi.",
        ));
    }
    let login = match auth::login_pin(
        &state.db,
        &LoginPinRequest {
            pin: body.pin.trim().to_string(),
            username: None,
        },
    ) {
        Ok(res) => {
            state.reset_auth_failures(&rate_key);
            res
        }
        Err(err) => {
            if matches!(err, AppError::Unauthorized(_) | AppError::Forbidden(_)) {
                state.record_auth_failure(&rate_key);
            }
            return Err(err.into());
        }
    };
    let staff_ctx = AuthContext {
        user_id: login.user.id.clone(),
        username: login.user.username.clone(),
        full_name: login.user.full_name.clone(),
        role: login.user.role,
        device_id: Some(device.id.clone()),
        permissions: device.permissions.clone(),
    };
    let staff_token = state.create_mobile_staff_session(staff_ctx);
    state.broadcast_event(
        "mobile_staff_switched",
        json!({
            "device_id": device.id,
            "user_id": login.user.id,
            "user_name": login.user.full_name,
            "role": login.user.role,
        }),
    );
    Ok(Json(json!({
        "token": staff_token,
        "user": login.user,
        "device_id": device.id,
        "permissions": device.permissions,
    })))
}

async fn wifi_staff_logout_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Caller(_caller): Caller,
) -> ApiResult<Json<Value>> {
    if let Some(raw) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = raw.trim();
        if let Some(tok) = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
        {
            state.remove_session(tok.trim());
        }
    }
    Ok(Json(json!({ "ok": true })))
}

async fn wifi_me_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    let device_id = caller.device_id.clone().ok_or_else(|| {
        ApiError::unauthorized(
            "Sesi perangkat HP tidak valid. Silakan pindai QR baru di komputer kasir.",
        )
    })?;
    let mut device = auth::list_paired_devices(&state.db)?
        .into_iter()
        .find(|d| d.id == device_id && d.approved && d.revoked_at.is_none())
        .ok_or_else(|| {
            ApiError::unauthorized("Akses perangkat HP ini sudah dicabut atau berakhir.")
        })?;
    device.online = state.is_device_online(&device.id);
    let _ = auth::touch_device_seen(&state.db, &device.id, None);
    let staff_user = if !caller.user_id.starts_with("device:") {
        auth::get_user(&state.db, &caller.user_id)
            .ok()
            .filter(|u| u.is_active)
    } else {
        None
    };
    let (store_name, store_logo_path) = store::get_store_profile(&state.db)
        .map(|s| (s.name, s.logo_path))
        .unwrap_or_else(|_| (String::new(), None));
    Ok(Json(json!({
        "ok": true,
        "device": device,
        "staff_user": staff_user,
        "store_name": store_name,
        "store_logo_path": store_logo_path,
        "server_time": now_iso(),
    })))
}

async fn wifi_diagnostics_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_role(&caller, &[UserRole::Owner, UserRole::Manager])?;
    let st = state.build_wifi_status()?;
    let web_dist_ok = state
        .web_dist
        .as_ref()
        .map(|p| p.join("index.html").exists())
        .unwrap_or(false);
    let store_profile = store::get_store_profile(&state.db)?;
    let firewall_cmd = format!(
        "New-NetFirewallRule -DisplayName 'SakuToko WiFi LAN' -Direction Inbound -Protocol TCP -LocalPort {} -Profile Private -Action Allow",
        st.port
    );
    let firewall_cmd_netsh = format!(
        "netsh advfirewall firewall add rule name=\"SakuToko WiFi LAN\" dir=in action=allow protocol=TCP localport={} profile=private",
        st.port
    );

    Ok(Json(json!({
        "server_running": st.running,
        "lan_enabled": st.lan_enabled,
        "host": st.host,
        "port": st.port,
        "local_port": st.local_port,
        "bind_addr": st.bind_addr,
        "primary_ip": st.primary_ip,
        "lan_ips": st.lan_ips,
        "url": st.url,
        "web_dist_ready": web_dist_ok,
        "connected_clients": st.connected_clients,
        "connected_ws_clients": st.connected_clients,
        "active_devices": st.active_devices,
        "remote_print_available": state.has_remote_print_hook(),
        "printer_name": store_profile.printer_name,
        "startup_notice": state.get_startup_notice(),
        "firewall_ps_command": firewall_cmd,
        "firewall_cmd_command": firewall_cmd_netsh,
        "is_loopback_only": st.is_loopback_only,
    })))
}

async fn whatsapp_debt_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Path(customer_id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_desktop(&caller)?;
    let store_profile = store::get_store_profile(&state.db)?;
    let customer = store::get_customer(&state.db, &customer_id)?;
    let unpaid = sales::list_sales(
        &state.db,
        &SaleFilter {
            customer_id: Some(customer_id),
            debt_only: Some(true),
            page: Some(1),
            page_size: Some(100),
            ..Default::default()
        },
    )?;
    let text = printer::format_whatsapp_debt_reminder(&store_profile, &customer, &unpaid.items);
    let wa_url = build_wa_share_url(&customer.phone, &text);
    Ok(Json(json!({
        "text": text,
        "phone": normalize_wa_phone(&customer.phone),
        "wa_url": wa_url,
    })))
}

async fn wifi_display_info_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
) -> ApiResult<Json<Value>> {
    require_desktop(&caller)?;
    let display_token = state.get_or_create_display_token()?;
    let lan_ips = detect_lan_ips();
    let primary_ip = lan_ips
        .first()
        .cloned()
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let rt = state.runtime_info();
    let url = format!(
        "http://{primary_ip}:{}/display?token={display_token}",
        rt.port
    );
    let qr_svg = render_qr_svg(&url)?;
    Ok(Json(json!({
        "display_token": display_token,
        "url": url,
        "qr_svg": qr_svg,
        "lan_ips": lan_ips,
    })))
}

async fn wifi_display_broadcast_handler(
    State(state): State<AppState>,
    Caller(caller): Caller,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    require_desktop_or_device_perm(&caller, &["mobile_pos"])?;
    let snapshot = body.get("snapshot").cloned().unwrap_or(body);
    state.set_display_snapshot(snapshot.clone());
    state.broadcast_event("display_cart_updated", json!({ "snapshot": snapshot }));
    Ok(Json(json!({ "ok": true })))
}

fn normalize_wa_phone(raw: &str) -> String {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return String::new();
    }
    if let Some(rest) = digits.strip_prefix("00") {
        rest.to_string()
    } else if let Some(rest) = digits.strip_prefix('0') {
        format!("62{rest}")
    } else if digits.starts_with('8') {
        format!("62{digits}")
    } else {
        digits
    }
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

fn build_wa_share_url(phone: &str, text: &str) -> String {
    let normalized = normalize_wa_phone(phone);
    let encoded = percent_encode_query(text);
    if normalized.is_empty() {
        format!("https://wa.me/?text={encoded}")
    } else {
        format!("https://wa.me/{normalized}?text={encoded}")
    }
}

// ---------------------------------------------------------------------------
// Multipart & magic-byte validation helpers
// ---------------------------------------------------------------------------

async fn extract_multipart_file(
    mut multipart: Multipart,
    field_name: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, ApiError> {
    while let Some(field) = multipart.next_field().await.map_err(|e| {
        tracing::warn!("Gagal membaca data unggahan multipart: {e}");
        ApiError::bad_request("Gagal membaca data unggahan. Coba unggah ulang.")
    })? {
        if field.name() == Some(field_name) {
            let bytes = field.bytes().await.map_err(|e| {
                tracing::warn!("Gagal membaca isi berkas unggahan: {e}");
                ApiError::bad_request("Gagal membaca isi berkas yang diunggah.")
            })?;
            if bytes.is_empty() {
                return Err(ApiError::bad_request("Berkas yang diunggah kosong."));
            }
            if bytes.len() > max_bytes {
                return Err(ApiError::bad_request(format!(
                    "Ukuran berkas melebihi batas maksimal {} MB.",
                    max_bytes / (1024 * 1024)
                )));
            }
            return Ok(bytes.to_vec());
        }
    }
    Err(ApiError::bad_request(format!(
        "Kolom unggahan \"{field_name}\" tidak ditemukan."
    )))
}

fn validate_image_magic_bytes(bytes: &[u8]) -> Result<(), ApiError> {
    let is_jpeg = bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;
    let is_png = bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n";
    let is_webp = bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    let is_gif = bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a");
    let is_bmp = bytes.len() >= 2 && &bytes[0..2] == b"BM";
    if is_jpeg || is_png || is_webp || is_gif || is_bmp {
        Ok(())
    } else {
        Err(ApiError::bad_request(
            "Format berkas gambar tidak valid. Gunakan JPEG, PNG, WebP, GIF, atau BMP.",
        ))
    }
}

fn validate_spreadsheet_upload_bytes(bytes: &[u8]) -> Result<(), ApiError> {
    // Izinkan ZIP (.xlsx/.ods), OLE2 (.xls), atau teks CSV UTF-8; tolak file biner lain.
    let is_zip = bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04";
    let is_ole2 = bytes.len() >= 8 && &bytes[0..8] == b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1";
    if is_zip || is_ole2 {
        return Ok(());
    }
    let is_disallowed_binary = (bytes.len() >= 2 && &bytes[0..2] == b"MZ")
        || (bytes.len() >= 4 && &bytes[0..4] == b"\x7FELF")
        || (bytes.len() >= 4 && &bytes[0..4] == b"%PDF")
        || (bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n")
        || (bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
        || bytes.contains(&0);
    if is_disallowed_binary || std::str::from_utf8(bytes).is_err() {
        return Err(ApiError::bad_request(
            "Format berkas tidak valid. Unggah berkas Excel (.xlsx, .xls, .ods) atau CSV UTF-8.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cors_origin_validation_blocks_spoofed_domains_and_allows_private_lan() {
        assert!(is_lan_or_local_origin("http://localhost:5173"));
        assert!(is_lan_or_local_origin("http://127.0.0.1:8787"));
        assert!(is_lan_or_local_origin("http://[::1]:8787"));
        assert!(is_lan_or_local_origin("http://192.168.1.25:8787"));
        assert!(is_lan_or_local_origin("http://10.0.0.12:8787"));
        assert!(is_lan_or_local_origin("http://172.16.5.9:8787"));
        assert!(is_lan_or_local_origin("tauri://localhost"));
        assert!(is_lan_or_local_origin("https://tauri.localhost"));

        // Domain spoofing MUST be rejected
        assert!(!is_lan_or_local_origin("http://10.evil.com"));
        assert!(!is_lan_or_local_origin("http://192.168.evil.com"));
        assert!(!is_lan_or_local_origin("http://172.16.evil.com"));
        assert!(!is_lan_or_local_origin("http://172.15.0.1:8787"));
        assert!(!is_lan_or_local_origin("http://172.32.0.1:8787"));
        assert!(!is_lan_or_local_origin("https://example.com"));
        assert!(!is_lan_or_local_origin("http://localhost@evil.com"));
        assert!(!is_lan_or_local_origin("http://192.168.1.1/evil"));
    }
}

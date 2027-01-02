use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use sakutoko_core::auth;
use sakutoko_core::db::Database;
use sakutoko_core::error::AppError;
use sakutoko_core::models::{
    AuthContext, DashboardSummary, Product, ProductDetail, Sale, SaleDetail, SaleReturnDetail,
    SalesSummaryReport, StockMovement, StockOpname, StockOpnameDetail, UserRole,
};

use crate::error::ApiError;
use crate::state::{sha256_hex, AppState};

/// Mengekstrak bearer token dari header `Authorization: Bearer <token>`.
pub fn extract_bearer_token(parts: &Parts) -> Option<String> {
    let raw = parts.headers.get(AUTHORIZATION)?.to_str().ok()?;
    let trimmed = raw.trim();
    if let Some(tok) = trimmed
        .strip_prefix("Bearer ")
        .or_else(|| trimmed.strip_prefix("bearer "))
    {
        let t = tok.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    None
}

/// Memvalidasi token sesi desktop, token petugas PIN mobile (`mbs_...`),
/// ATAU token perangkat WiFi permanen (`tlk_...`) yang masih aktif di SQLite.
pub fn resolve_auth_context(state: &AppState, token: &str) -> Result<AuthContext, AppError> {
    if let Some(mut ctx) = state.lookup_session(token) {
        // Sesi petugas PIN di perangkat HP (`mbs_...`): wajib pastikan perangkat belum dicabut
        // dan akun petugas masih aktif di SQLite (sinkronkan role & izin terbaru).
        if let Some(ref device_id) = ctx.device_id {
            let active_device = auth::list_paired_devices(&state.db)?
                .into_iter()
                .find(|d| d.id == *device_id && d.approved && d.revoked_at.is_none());
            let Some(device) = active_device else {
                state.remove_session(token);
                return Err(AppError::Unauthorized(
                    "Akses perangkat ini telah dicabut.".to_string(),
                ));
            };
            if !ctx.user_id.starts_with("device:") {
                let user = match auth::get_user(&state.db, &ctx.user_id) {
                    Ok(u) if u.is_active => u,
                    _ => {
                        state.remove_session(token);
                        return Err(AppError::Unauthorized(
                            "Sesi petugas tidak aktif atau sudah berakhir. Silakan masuk ulang."
                                .to_string(),
                        ));
                    }
                };
                ctx.role = user.role;
                ctx.username = user.username;
                ctx.full_name = user.full_name;
            }
            ctx.permissions = device.permissions;
            state.touch_device_seen_throttled(&device.id);
            return Ok(ctx);
        }

        // Sesi desktop (`ses_...`): pastikan akun masih aktif & role terbaru sinkron.
        let user = match auth::get_user(&state.db, &ctx.user_id) {
            Ok(u) if u.is_active => u,
            _ => {
                state.remove_session(token);
                return Err(AppError::Unauthorized(
                    "Sesi tidak valid atau akun telah dinonaktifkan. Silakan masuk kembali."
                        .to_string(),
                ));
            }
        };
        ctx.role = user.role;
        ctx.username = user.username;
        ctx.full_name = user.full_name;
        return Ok(ctx);
    }

    let token_hash = sha256_hex(token);
    if let Some(device) = auth::find_active_device_by_token_hash(&state.db, &token_hash)? {
        if !device.approved || device.revoked_at.is_some() {
            return Err(AppError::Unauthorized(
                "Akses perangkat ini telah dicabut.".to_string(),
            ));
        }
        state.touch_device_seen_throttled(&device.id);
        return Ok(AuthContext {
            user_id: format!("device:{}", device.id),
            username: format!(
                "hp-{}",
                device.device_name.to_ascii_lowercase().replace(' ', "-")
            ),
            full_name: device.device_name,
            role: device.role,
            device_id: Some(device.id),
            permissions: device.permissions,
        });
    }

    Err(AppError::Unauthorized(
        "Sesi tidak valid atau sudah berakhir. Silakan masuk kembali.".to_string(),
    ))
}

/// Menjamin `user_id` valid terhadap foreign key `sales.user_id REFERENCES users(id)`
/// saat perangkat HP yang terhubung melakukan transaksi/tahan keranjang tanpa PIN petugas.
/// Nama kasir pada nota (`full_name`) tetap memakai nama perangkat HP agar jelas di riwayat.
pub fn resolve_sale_actor(db: &Database, caller: &AuthContext) -> Result<AuthContext, AppError> {
    if caller.device_id.is_none() || !caller.user_id.starts_with("device:") {
        return Ok(caller.clone());
    }

    let device_id = caller.device_id.as_deref().unwrap_or("");
    let paired_by = auth::list_paired_devices(db)?
        .into_iter()
        .find(|d| d.id == device_id && d.approved && d.revoked_at.is_none())
        .and_then(|d| d.paired_by);

    let resolved_user_id = if let Some(ref uid) = paired_by {
        if auth::get_user(db, uid).is_ok() {
            Some(uid.clone())
        } else {
            None
        }
    } else {
        None
    }
    .or_else(|| {
        let users = auth::list_users(db).ok()?;
        users
            .iter()
            .find(|u| u.is_active && u.role == UserRole::Owner)
            .or_else(|| users.iter().find(|u| u.is_active))
            .or_else(|| users.first())
            .map(|u| u.id.clone())
    })
    .ok_or_else(|| {
        AppError::Unauthorized(
            "Akun kasir belum tersedia. Selesaikan pengaturan awal di komputer kasir.".to_string(),
        )
    })?;

    let mut actor = caller.clone();
    actor.user_id = resolved_user_id;
    Ok(actor)
}

/// Extractor Axum wajib terautentikasi (desktop atau perangkat WiFi aktif).
#[derive(Debug, Clone)]
pub struct Caller(pub AuthContext);

impl FromRequestParts<AppState> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = extract_bearer_token(parts).ok_or_else(|| {
            ApiError::unauthorized(
                "Token autentikasi tidak ditemukan. Silakan login terlebih dahulu.",
            )
        })?;
        let ctx = resolve_auth_context(state, &token)?;
        Ok(Caller(ctx))
    }
}

/// Pastikan pemanggil adalah sesi Desktop (bukan perangkat HP companion).
pub fn require_desktop(ctx: &AuthContext) -> Result<(), ApiError> {
    if ctx.device_id.is_some() {
        return Err(ApiError::forbidden(
            "Perangkat WiFi tidak memiliki izin untuk mengakses fitur administrasi desktop ini.",
        ));
    }
    Ok(())
}

/// Pastikan pemanggil Desktop memiliki salah satu role yang diizinkan.
pub fn require_role(ctx: &AuthContext, allowed: &[UserRole]) -> Result<(), ApiError> {
    require_desktop(ctx)?;
    if allowed.contains(&ctx.role) {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "Peran akun Anda tidak memiliki izin untuk melakukan tindakan ini.",
        ))
    }
}

/// Izinkan sesi Desktop ATAU perangkat WiFi yang punya minimal satu izin dari `perms`.
pub fn require_desktop_or_device_perm(ctx: &AuthContext, perms: &[&str]) -> Result<(), ApiError> {
    if ctx.device_id.is_none() {
        return Ok(());
    }
    if perms.iter().any(|p| ctx.has_permission(p)) {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "Perangkat HP ini tidak memiliki izin untuk fitur tersebut.",
        ))
    }
}

/// Hanya Pemilik/Manajer di komputer Desktop yang boleh melihat HPP & harga beli modal.
pub fn can_view_cost(ctx: &AuthContext) -> bool {
    ctx.device_id.is_none() && ctx.role.can_view_cost()
}

/// Sembunyikan harga beli / HPP dari kasir & perangkat HP.
pub fn scrub_product_cost_if_needed(ctx: &AuthContext, product: &mut Product) {
    if !can_view_cost(ctx) {
        product.buy_price_avg = 0;
        product.buy_price_last = 0;
    }
}

/// Sembunyikan harga beli / HPP produk beserta seluruh komponen paket (bundle).
pub fn scrub_product_detail_cost_if_needed(ctx: &AuthContext, detail: &mut ProductDetail) {
    if !can_view_cost(ctx) {
        scrub_product_detail_cost_always(detail);
    }
}

/// Selalu sembunyikan HPP produk (dipakai pada broadcast WebSocket lintas perangkat).
pub fn scrub_product_detail_cost_always(detail: &mut ProductDetail) {
    detail.product.buy_price_avg = 0;
    detail.product.buy_price_last = 0;
    for comp in &mut detail.bundle_items {
        comp.component_buy_price_avg = 0;
    }
}

pub fn scrub_sale_cost_if_needed(ctx: &AuthContext, sale: &mut Sale) {
    if !can_view_cost(ctx) {
        sale.hpp_total = 0;
    }
}

pub fn scrub_sale_detail_cost_if_needed(ctx: &AuthContext, detail: &mut SaleDetail) {
    if !can_view_cost(ctx) {
        detail.sale.hpp_total = 0;
        for item in &mut detail.items {
            item.unit_cost_snapshot = 0;
        }
    }
}

pub fn scrub_sale_return_detail_cost_if_needed(ctx: &AuthContext, detail: &mut SaleReturnDetail) {
    if !can_view_cost(ctx) {
        for item in &mut detail.items {
            item.unit_cost_snapshot = 0;
        }
    }
}

pub fn scrub_stock_movement_cost_if_needed(ctx: &AuthContext, movement: &mut StockMovement) {
    if !can_view_cost(ctx) {
        movement.unit_cost = 0;
    }
}

pub fn scrub_opname_cost_if_needed(ctx: &AuthContext, opname: &mut StockOpname) {
    if !can_view_cost(ctx) {
        opname.total_diff_value = 0;
    }
}

pub fn scrub_opname_detail_cost_if_needed(ctx: &AuthContext, detail: &mut StockOpnameDetail) {
    if !can_view_cost(ctx) {
        detail.opname.total_diff_value = 0;
        for item in &mut detail.items {
            item.unit_cost = 0;
            item.diff_value = 0;
        }
    }
}

pub fn scrub_dashboard_cost_if_needed(ctx: &AuthContext, summary: &mut DashboardSummary) {
    if !can_view_cost(ctx) {
        summary.gross_profit = 0;
        summary.net_profit = 0;
        for pt in &mut summary.daily_series {
            pt.hpp = 0;
            pt.gross_profit = 0;
        }
        for top in &mut summary.top_products {
            top.gross_profit = 0;
        }
        for sm in &mut summary.slow_moving {
            sm.stock_value = 0;
        }
    }
}

pub fn scrub_sales_summary_cost_if_needed(ctx: &AuthContext, report: &mut SalesSummaryReport) {
    if !can_view_cost(ctx) {
        report.gross_profit = 0;
        for sale in &mut report.items {
            sale.hpp_total = 0;
        }
    }
}

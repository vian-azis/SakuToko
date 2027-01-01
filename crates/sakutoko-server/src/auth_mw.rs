use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use sakutoko_core::auth;
use sakutoko_core::error::AppError;
use sakutoko_core::models::{AuthContext, Product, UserRole};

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

/// Memvalidasi token sesi desktop ATAU token perangkat WiFi yang masih aktif.
pub fn resolve_auth_context(state: &AppState, token: &str) -> Result<AuthContext, AppError> {
    if let Some(ctx) = state.lookup_session(token) {
        return Ok(ctx);
    }

    let token_hash = sha256_hex(token);
    if let Some(device) = auth::find_active_device_by_token_hash(&state.db, &token_hash)? {
        if !device.approved || device.revoked_at.is_some() {
            return Err(AppError::Unauthorized(
                "Akses perangkat ini telah dicabut.".to_string(),
            ));
        }
        let _ = auth::touch_device_seen(&state.db, &device.id, None);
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

/// Sembunyikan harga beli / HPP dari kasir & perangkat HP scanner.
pub fn scrub_product_cost_if_needed(ctx: &AuthContext, product: &mut Product) {
    let can_view = ctx.device_id.is_none() && ctx.role.can_view_cost();
    if !can_view {
        product.buy_price_avg = 0;
        product.buy_price_last = 0;
    }
}

/// Sembunyikan harga beli / HPP produk beserta seluruh komponen paket (bundle).
pub fn scrub_product_detail_cost_if_needed(
    ctx: &AuthContext,
    detail: &mut sakutoko_core::models::ProductDetail,
) {
    let can_view = ctx.device_id.is_none() && ctx.role.can_view_cost();
    if !can_view {
        detail.product.buy_price_avg = 0;
        detail.product.buy_price_last = 0;
        for comp in &mut detail.bundle_items {
            comp.component_buy_price_avg = 0;
        }
    }
}

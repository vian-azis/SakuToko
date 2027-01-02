pub mod printer_win;

use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::RwLock;
use sakutoko_core::db::Database;
use sakutoko_core::error::AppError;
use sakutoko_core::models::*;
use sakutoko_core::{auth, backup, excel, inventory, printer, products, reports, sales, store};
use sakutoko_server::auth_mw::{
    scrub_dashboard_cost_if_needed, scrub_opname_cost_if_needed,
    scrub_opname_detail_cost_if_needed, scrub_product_detail_cost_if_needed,
    scrub_sale_cost_if_needed, scrub_sale_detail_cost_if_needed,
    scrub_sale_return_detail_cost_if_needed, scrub_sales_summary_cost_if_needed,
    scrub_stock_movement_cost_if_needed,
};
use sakutoko_server::{PairingCodeResponse, WifiServerManager, WifiServerStatus};
use serde::Deserialize;
use tauri::State;
use tracing_subscriber::EnvFilter;

pub struct DesktopState {
    pub db: Database,
    pub wifi: WifiServerManager,
    pub current_actor: Arc<RwLock<Option<AuthContext>>>,
    pub current_session_token: Arc<RwLock<Option<String>>>,
}

impl DesktopState {
    fn set_active_session(&self, context: AuthContext) -> String {
        if let Some(prev) = self.current_session_token.write().take() {
            self.wifi.state().remove_session(&prev);
        }
        let token = self.wifi.state().create_session(context.clone());
        *self.current_actor.write() = Some(context);
        *self.current_session_token.write() = Some(token.clone());
        token
    }

    fn clear_active_session(&self) {
        if let Some(prev) = self.current_session_token.write().take() {
            self.wifi.state().remove_session(&prev);
        }
        *self.current_actor.write() = None;
    }

    fn require_actor(&self) -> Result<AuthContext, String> {
        let mut actor = self
            .current_actor
            .read()
            .clone()
            .ok_or_else(|| "Sesi belum masuk. Silakan login terlebih dahulu.".to_string())?;
        // Verifikasi akun masih aktif di SQLite & sinkronkan peran terbaru.
        match auth::get_user(&self.db, &actor.user_id) {
            Ok(user) if user.is_active => {
                actor.role = user.role;
                actor.username = user.username;
                actor.full_name = user.full_name;
                Ok(actor)
            }
            _ => {
                self.clear_active_session();
                Err(
                    "Sesi tidak valid atau akun telah dinonaktifkan. Silakan masuk kembali."
                        .to_string(),
                )
            }
        }
    }

    fn require_role(&self, allowed: &[UserRole]) -> Result<AuthContext, String> {
        let actor = self.require_actor()?;
        if allowed.contains(&actor.role) {
            Ok(actor)
        } else {
            Err("Peran akun Anda tidak memiliki izin untuk tindakan ini.".to_string())
        }
    }
}

fn err_str(e: AppError) -> String {
    e.to_string()
}

fn resolve_safe_backup_file(db: &Database, file_name: &str) -> Result<PathBuf, String> {
    if !sakutoko_server::state::is_valid_safe_filename(file_name)
        || !file_name.to_ascii_lowercase().ends_with(".zip")
    {
        return Err("Nama berkas backup tidak valid.".to_string());
    }
    let backups_dir = db.backups_dir();
    let candidate = backups_dir.join(file_name);
    let canon_dir = std::fs::canonicalize(&backups_dir)
        .map_err(|_| "Folder backup tidak ditemukan.".to_string())?;
    let canon_target = std::fs::canonicalize(&candidate)
        .map_err(|_| "Berkas backup tidak ditemukan.".to_string())?;
    if canon_target.parent() != Some(canon_dir.as_path()) || !canon_target.is_file() {
        return Err("Nama berkas backup tidak valid.".to_string());
    }
    Ok(canon_target)
}

// ---------------------------------------------------------------------------
// Health, Onboarding & Auth (shared session token with embedded HTTP/WS server)
// ---------------------------------------------------------------------------

#[tauri::command]
fn health_check(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let ob = auth::onboarding_status(&state.db).map_err(err_str)?;
    let rt = state.wifi.state().runtime_info();
    Ok(serde_json::json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "store_name": ob.store_name,
        "initialized": ob.onboarding_completed,
        "portable_mode": ob.portable_mode,
        "data_dir": ob.data_dir,
        "server_running": rt.running,
        "lan_enabled": rt.lan_enabled,
        "is_loopback_only": !rt.lan_enabled,
        "local_port": rt.port,
        "port": rt.port,
        "remote_print_available": state.wifi.state().has_remote_print_hook(),
        "startup_notice": state.wifi.state().get_startup_notice(),
    }))
}

#[tauri::command]
fn onboarding_status(state: State<'_, DesktopState>) -> Result<OnboardingStatus, String> {
    auth::onboarding_status(&state.db).map_err(err_str)
}

#[tauri::command]
fn complete_onboarding(
    state: State<'_, DesktopState>,
    req: OnboardingRequest,
) -> Result<LoginResponse, String> {
    let mut resp = auth::complete_onboarding(&state.db, &req).map_err(err_str)?;
    let token = state.set_active_session(resp.context.clone());
    resp.token = Some(token);
    Ok(resp)
}

#[tauri::command]
fn onboarding_restore_backup(
    state: State<'_, DesktopState>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<BackupManifest, String> {
    let status = auth::onboarding_status(&state.db).map_err(err_str)?;
    if status.onboarding_completed {
        return Err(
            "Toko sudah selesai disiapkan. Gunakan menu Pengaturan untuk memulihkan backup."
                .to_string(),
        );
    }
    if !file_name.trim().is_empty() && !file_name.to_ascii_lowercase().ends_with(".zip") {
        return Err("Berkas backup yang diunggah harus berformat .zip.".to_string());
    }
    let manifest = backup::save_and_restore_uploaded_backup(&state.db, &bytes).map_err(err_str)?;
    state.wifi.state().on_database_restored();
    Ok(manifest)
}

#[tauri::command]
fn login_password(
    state: State<'_, DesktopState>,
    req: LoginPasswordRequest,
) -> Result<LoginResponse, String> {
    let mut resp = auth::login_password(&state.db, &req).map_err(err_str)?;
    let token = state.set_active_session(resp.context.clone());
    resp.token = Some(token);
    Ok(resp)
}

#[tauri::command]
fn login_pin(
    state: State<'_, DesktopState>,
    req: LoginPinRequest,
) -> Result<LoginResponse, String> {
    let mut resp = auth::login_pin(&state.db, &req).map_err(err_str)?;
    let token = state.set_active_session(resp.context.clone());
    resp.token = Some(token);
    Ok(resp)
}

#[tauri::command]
fn logout(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    state.clear_active_session();
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn get_current_user(state: State<'_, DesktopState>) -> Result<User, String> {
    let actor = state.require_actor()?;
    auth::get_user(&state.db, &actor.user_id).map_err(err_str)
}

#[tauri::command]
fn verify_supervisor_pin(
    state: State<'_, DesktopState>,
    pin: String,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    match auth::verify_supervisor_pin(&state.db, &pin) {
        Ok(user) => Ok(serde_json::json!({ "valid": true, "user": user })),
        Err(AppError::Unauthorized(_))
        | Err(AppError::Forbidden(_))
        | Err(AppError::Validation(_)) => {
            Ok(serde_json::json!({ "valid": false, "user": serde_json::Value::Null }))
        }
        Err(e) => Err(err_str(e)),
    }
}

#[tauri::command]
fn seed_demo_data(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner])?;
    let count = auth::seed_demo_data(&state.db, &actor).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "seed_demo" }),
    );
    Ok(serde_json::json!({ "ok": true, "seeded_products": count }))
}

#[tauri::command]
fn clear_demo_data(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner])?;
    let safety_backup = auth::clear_demo_data(&state.db, &actor).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "clear_demo" }),
    );
    Ok(serde_json::json!({
        "ok": true,
        "safety_backup": safety_backup.file_name,
    }))
}

// ---------------------------------------------------------------------------
// Store, Users, Audit
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_store_profile(state: State<'_, DesktopState>) -> Result<StoreProfile, String> {
    let _ = state.require_actor()?;
    store::get_store_profile(&state.db).map_err(err_str)
}

#[tauri::command]
fn update_store_profile(
    state: State<'_, DesktopState>,
    req: UpdateStoreProfileRequest,
) -> Result<StoreProfile, String> {
    let actor = if req.is_qris_only_update() {
        state.require_role(&[UserRole::Owner, UserRole::Manager])?
    } else {
        state.require_role(&[UserRole::Owner])?
    };
    store::update_store_profile(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn delete_store_logo(state: State<'_, DesktopState>) -> Result<StoreProfile, String> {
    let actor = state.require_role(&[UserRole::Owner])?;
    store::clear_store_logo(&state.db, &actor).map_err(err_str)
}

#[tauri::command]
fn clear_store_qris_image(state: State<'_, DesktopState>) -> Result<StoreProfile, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::clear_store_qris_image(&state.db, &actor).map_err(err_str)
}

#[tauri::command]
fn list_bank_accounts(
    state: State<'_, DesktopState>,
    include_inactive: Option<bool>,
) -> Result<Vec<StoreBankAccount>, String> {
    let _ = state.require_actor()?;
    store::list_bank_accounts(&state.db, include_inactive.unwrap_or(false)).map_err(err_str)
}

#[tauri::command]
fn create_bank_account(
    state: State<'_, DesktopState>,
    req: UpsertBankAccountRequest,
) -> Result<StoreBankAccount, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::create_bank_account(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn update_bank_account(
    state: State<'_, DesktopState>,
    id: String,
    req: UpsertBankAccountRequest,
) -> Result<StoreBankAccount, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::update_bank_account(&state.db, &actor, &id, &req).map_err(err_str)
}

#[tauri::command]
fn delete_bank_account(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::delete_bank_account(&state.db, &actor, &id).map_err(err_str)?;
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn list_users(state: State<'_, DesktopState>) -> Result<Vec<User>, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    auth::list_users(&state.db).map_err(err_str)
}

#[tauri::command]
fn get_user(state: State<'_, DesktopState>, id: String) -> Result<User, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    auth::get_user(&state.db, &id).map_err(err_str)
}

#[tauri::command]
fn create_user(state: State<'_, DesktopState>, req: CreateUserRequest) -> Result<User, String> {
    let actor = state.require_role(&[UserRole::Owner])?;
    auth::create_user(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn update_user(
    state: State<'_, DesktopState>,
    id: String,
    req: UpdateUserRequest,
) -> Result<User, String> {
    let actor = state.require_role(&[UserRole::Owner])?;
    let cred_changed = req.password.as_deref().is_some_and(|s| !s.is_empty())
        || req.pin.as_deref().is_some_and(|s| !s.trim().is_empty())
        || req.clear_pin == Some(true);
    let updated = auth::update_user(&state.db, &actor, &id, &req).map_err(err_str)?;
    if !updated.is_active || (cred_changed && id != actor.user_id) {
        state.wifi.state().invalidate_user_sessions(&id);
    }
    Ok(updated)
}

#[tauri::command]
fn list_audit_logs(
    state: State<'_, DesktopState>,
    filter: Option<AuditFilter>,
) -> Result<PagedResult<AuditLog>, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    auth::list_audit_logs(&state.db, &filter.unwrap_or_default()).map_err(err_str)
}

// ---------------------------------------------------------------------------
// Categories, Suppliers, Customers
// ---------------------------------------------------------------------------

#[tauri::command]
fn list_categories(
    state: State<'_, DesktopState>,
    include_inactive: Option<bool>,
) -> Result<Vec<Category>, String> {
    let _ = state.require_actor()?;
    store::list_categories(&state.db, include_inactive.unwrap_or(false)).map_err(err_str)
}

#[tauri::command]
fn create_category(
    state: State<'_, DesktopState>,
    req: UpsertCategoryRequest,
) -> Result<Category, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::create_category(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn update_category(
    state: State<'_, DesktopState>,
    id: String,
    req: UpsertCategoryRequest,
) -> Result<Category, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::update_category(&state.db, &actor, &id, &req).map_err(err_str)
}

#[tauri::command]
fn delete_category(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::delete_category(&state.db, &actor, &id).map_err(err_str)?;
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn list_suppliers(
    state: State<'_, DesktopState>,
    search: Option<String>,
    include_inactive: Option<bool>,
) -> Result<Vec<Supplier>, String> {
    let _ = state.require_actor()?;
    store::list_suppliers(
        &state.db,
        search.as_deref(),
        include_inactive.unwrap_or(false),
    )
    .map_err(err_str)
}

#[tauri::command]
fn get_supplier(state: State<'_, DesktopState>, id: String) -> Result<Supplier, String> {
    let _ = state.require_actor()?;
    store::get_supplier(&state.db, &id).map_err(err_str)
}

#[tauri::command]
fn create_supplier(
    state: State<'_, DesktopState>,
    req: UpsertSupplierRequest,
) -> Result<Supplier, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::create_supplier(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn update_supplier(
    state: State<'_, DesktopState>,
    id: String,
    req: UpsertSupplierRequest,
) -> Result<Supplier, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::update_supplier(&state.db, &actor, &id, &req).map_err(err_str)
}

#[tauri::command]
fn list_customers(
    state: State<'_, DesktopState>,
    search: Option<String>,
    include_inactive: Option<bool>,
) -> Result<Vec<Customer>, String> {
    let _ = state.require_actor()?;
    store::list_customers(
        &state.db,
        search.as_deref(),
        include_inactive.unwrap_or(false),
    )
    .map_err(err_str)
}

#[tauri::command]
fn get_customer(state: State<'_, DesktopState>, id: String) -> Result<Customer, String> {
    let _ = state.require_actor()?;
    store::get_customer(&state.db, &id).map_err(err_str)
}

#[tauri::command]
fn create_customer(
    state: State<'_, DesktopState>,
    req: UpsertCustomerRequest,
) -> Result<Customer, String> {
    let actor = state.require_actor()?;
    store::create_customer(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn update_customer(
    state: State<'_, DesktopState>,
    id: String,
    req: UpsertCustomerRequest,
) -> Result<Customer, String> {
    let actor = state.require_actor()?;
    store::update_customer(&state.db, &actor, &id, &req).map_err(err_str)
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

#[tauri::command]
fn list_products(
    state: State<'_, DesktopState>,
    filter: Option<ProductFilter>,
) -> Result<PagedResult<ProductDetail>, String> {
    let actor = state.require_actor()?;
    let mut res =
        products::list_products(&state.db, &filter.unwrap_or_default()).map_err(err_str)?;
    for p in &mut res.items {
        scrub_product_detail_cost_if_needed(&actor, p);
    }
    Ok(res)
}

#[tauri::command]
fn get_product_detail(state: State<'_, DesktopState>, id: String) -> Result<ProductDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = products::get_product_detail(&state.db, &id).map_err(err_str)?;
    scrub_product_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn lookup_by_barcode(
    state: State<'_, DesktopState>,
    code: String,
) -> Result<BarcodeLookupResult, String> {
    let actor = state.require_actor()?;
    let mut found = products::lookup_by_barcode(&state.db, &code).map_err(err_str)?;
    scrub_product_detail_cost_if_needed(&actor, &mut found.product);
    Ok(found)
}

#[tauri::command]
fn create_product(
    state: State<'_, DesktopState>,
    req: UpsertProductRequest,
) -> Result<ProductDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let detail = products::create_product(&state.db, &actor, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "product_created", "product_ids": [detail.product.id] }),
    );
    Ok(detail)
}

#[tauri::command]
fn update_product(
    state: State<'_, DesktopState>,
    id: String,
    req: UpsertProductRequest,
) -> Result<ProductDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let detail = products::update_product(&state.db, &actor, &id, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "product_updated", "product_ids": [detail.product.id] }),
    );
    Ok(detail)
}

#[tauri::command]
fn delete_product(state: State<'_, DesktopState>, id: String) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    products::delete_product(&state.db, &actor, &id).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "product_deleted", "product_ids": [id] }),
    );
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn generate_sku(
    state: State<'_, DesktopState>,
    prefix: Option<String>,
) -> Result<serde_json::Value, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let sku = products::generate_sku(&state.db, prefix.as_deref()).map_err(err_str)?;
    Ok(serde_json::json!({ "sku": sku }))
}

#[tauri::command]
fn generate_ean13(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let barcode = products::generate_ean13(&state.db).map_err(err_str)?;
    Ok(serde_json::json!({ "barcode": barcode }))
}

// ---------------------------------------------------------------------------
// Shifts & Sales
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_active_shift(state: State<'_, DesktopState>) -> Result<Option<CashierShift>, String> {
    let actor = state.require_actor()?;
    sales::get_active_shift(&state.db, &actor.user_id).map_err(err_str)
}

#[derive(Debug, Default, Deserialize)]
struct ShiftFilterInput {
    date_from: Option<String>,
    date_to: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

#[tauri::command]
fn list_shifts(
    state: State<'_, DesktopState>,
    filter: Option<ShiftFilterInput>,
) -> Result<PagedResult<CashierShift>, String> {
    let _ = state.require_actor()?;
    let f = filter.unwrap_or_default();
    let all = sales::list_shifts(&state.db, f.date_from.as_deref(), f.date_to.as_deref(), 500)
        .map_err(err_str)?;
    let page = f.page.unwrap_or(1).max(1);
    let page_size = f.page_size.unwrap_or(25).clamp(1, 200);
    let total = all.len() as i64;
    let start = ((page - 1) * page_size) as usize;
    let items: Vec<CashierShift> = all
        .into_iter()
        .skip(start)
        .take(page_size as usize)
        .collect();
    Ok(PagedResult::new(items, total, page, page_size))
}

#[tauri::command]
fn open_shift(
    state: State<'_, DesktopState>,
    req: OpenShiftRequest,
) -> Result<CashierShift, String> {
    let actor = state.require_actor()?;
    sales::open_shift(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn close_shift(
    state: State<'_, DesktopState>,
    shift_id: String,
    req: CloseShiftRequest,
) -> Result<CashierShift, String> {
    let actor = state.require_actor()?;
    sales::close_shift(&state.db, &actor, &shift_id, &req).map_err(err_str)
}

#[tauri::command]
fn list_sales(
    state: State<'_, DesktopState>,
    filter: Option<SaleFilter>,
) -> Result<PagedResult<Sale>, String> {
    let actor = state.require_actor()?;
    let mut page = sales::list_sales(&state.db, &filter.unwrap_or_default()).map_err(err_str)?;
    for s in &mut page.items {
        scrub_sale_cost_if_needed(&actor, s);
    }
    Ok(page)
}

#[tauri::command]
fn get_sale_detail(state: State<'_, DesktopState>, id: String) -> Result<SaleDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = sales::get_sale_detail(&state.db, &id).map_err(err_str)?;
    scrub_sale_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn checkout(state: State<'_, DesktopState>, req: CheckoutRequest) -> Result<SaleDetail, String> {
    let actor = state.require_actor()?;
    let had_hold = req.hold_sale_id.is_some();
    let mut detail = sales::checkout(&state.db, &actor, &req).map_err(err_str)?;
    let product_ids: Vec<String> = detail.items.iter().map(|i| i.product_id.clone()).collect();
    state.wifi.state().broadcast_event(
        "sale_created",
        serde_json::json!({
            "sale_id": detail.sale.id,
            "invoice_no": detail.sale.invoice_no,
            "grand_total": detail.sale.grand_total,
            "user_name": actor.full_name,
        }),
    );
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "sale_checkout", "product_ids": product_ids }),
    );
    if had_hold {
        state.wifi.state().broadcast_event(
            "held_sales_updated",
            serde_json::json!({ "action": "resumed_checkout", "sale_id": detail.sale.id }),
        );
    }
    scrub_sale_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn hold_sale(state: State<'_, DesktopState>, req: HoldSaleRequest) -> Result<SaleDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = sales::hold_sale(&state.db, &actor, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "held_sales_updated",
        serde_json::json!({
            "action": "created",
            "sale_id": detail.sale.id,
            "invoice_no": detail.sale.invoice_no,
            "customer_name": detail.sale.customer_name,
            "user_name": actor.full_name,
            "grand_total": detail.sale.grand_total,
            "notes": detail.sale.notes,
        }),
    );
    scrub_sale_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn list_held_sales(state: State<'_, DesktopState>) -> Result<Vec<Sale>, String> {
    let actor = state.require_actor()?;
    let list = sales::list_held_sales(&state.db).map_err(err_str)?;
    Ok(list
        .into_iter()
        .map(|mut d| {
            scrub_sale_cost_if_needed(&actor, &mut d.sale);
            d.sale
        })
        .collect())
}

#[tauri::command]
fn delete_held_sale(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let actor = state.require_actor()?;
    sales::delete_held_sale(&state.db, &actor, &id).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "held_sales_updated",
        serde_json::json!({ "action": "deleted", "sale_id": id }),
    );
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
fn void_sale(
    state: State<'_, DesktopState>,
    sale_id: String,
    req: VoidSaleRequest,
) -> Result<SaleDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = sales::void_sale(&state.db, &actor, &sale_id, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "sale_void", "sale_id": detail.sale.id }),
    );
    scrub_sale_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn create_sale_return(
    state: State<'_, DesktopState>,
    req: CreateSaleReturnRequest,
) -> Result<SaleReturnDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = sales::create_sale_return(&state.db, &actor, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "sale_return", "sale_id": detail.sale_return.sale_id }),
    );
    scrub_sale_return_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn list_sale_returns(
    state: State<'_, DesktopState>,
    sale_id: String,
) -> Result<Vec<SaleReturn>, String> {
    let _ = state.require_actor()?;
    let details = sales::list_sale_returns(&state.db, Some(&sale_id)).map_err(err_str)?;
    Ok(details.into_iter().map(|d| d.sale_return).collect())
}

// ---------------------------------------------------------------------------
// Purchases, Inventory, Opname, Debts, Cash Entries
// ---------------------------------------------------------------------------

#[tauri::command]
fn list_purchases(
    state: State<'_, DesktopState>,
    date_from: Option<String>,
    date_to: Option<String>,
    supplier_id: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
) -> Result<PurchaseListResult, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    inventory::list_purchases(
        &state.db,
        date_from.as_deref(),
        date_to.as_deref(),
        supplier_id.as_deref(),
        page.unwrap_or(1),
        page_size.unwrap_or(25),
    )
    .map_err(err_str)
}

#[tauri::command]
fn get_purchase_detail(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<PurchaseDetail, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    inventory::get_purchase_detail(&state.db, &id).map_err(err_str)
}

#[tauri::command]
fn create_purchase(
    state: State<'_, DesktopState>,
    req: CreatePurchaseRequest,
) -> Result<PurchaseDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let detail = inventory::create_purchase(&state.db, &actor, &req).map_err(err_str)?;
    let product_ids: Vec<String> = detail.items.iter().map(|i| i.product_id.clone()).collect();
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "purchase_created", "product_ids": product_ids }),
    );
    Ok(detail)
}

#[tauri::command]
fn list_stock_movements(
    state: State<'_, DesktopState>,
    filter: Option<StockMovementFilter>,
) -> Result<PagedResult<StockMovement>, String> {
    let actor = state.require_actor()?;
    let mut page =
        inventory::list_stock_movements(&state.db, &filter.unwrap_or_default()).map_err(err_str)?;
    for mv in &mut page.items {
        scrub_stock_movement_cost_if_needed(&actor, mv);
    }
    Ok(page)
}

#[tauri::command]
fn adjust_stock(
    state: State<'_, DesktopState>,
    req: ManualStockAdjustRequest,
) -> Result<Product, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let _ = inventory::adjust_stock(&state.db, &actor, &req).map_err(err_str)?;
    let detail = products::get_product_detail(&state.db, &req.product_id).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "manual_adjust", "product_ids": [detail.product.id] }),
    );
    Ok(detail.product)
}

#[tauri::command]
fn list_opnames(
    state: State<'_, DesktopState>,
    status: Option<String>,
) -> Result<Vec<StockOpname>, String> {
    let actor = state.require_actor()?;
    let mut items = inventory::list_opnames(&state.db, status.as_deref()).map_err(err_str)?;
    for op in &mut items {
        scrub_opname_cost_if_needed(&actor, op);
    }
    Ok(items)
}

#[tauri::command]
fn get_opname_detail(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<StockOpnameDetail, String> {
    let actor = state.require_actor()?;
    let mut detail = inventory::get_opname_detail(&state.db, &id).map_err(err_str)?;
    scrub_opname_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn create_opname(
    state: State<'_, DesktopState>,
    req: CreateOpnameRequest,
) -> Result<StockOpnameDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    inventory::create_opname(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn upsert_opname_count(
    state: State<'_, DesktopState>,
    opname_id: String,
    req: UpsertOpnameCountRequest,
) -> Result<StockOpnameDetail, String> {
    let actor = state.require_actor()?;
    let mut detail =
        inventory::upsert_opname_count(&state.db, &actor, &opname_id, &req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "opname_submitted",
        serde_json::json!({
            "opname_id": opname_id,
            "product_id": req.product_id,
            "counted_qty": req.counted_qty,
            "device_id": actor.device_id,
            "device_name": actor.full_name,
        }),
    );
    scrub_opname_detail_cost_if_needed(&actor, &mut detail);
    Ok(detail)
}

#[tauri::command]
fn finalize_opname(
    state: State<'_, DesktopState>,
    opname_id: String,
) -> Result<StockOpnameDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let detail = inventory::finalize_opname(&state.db, &actor, &opname_id).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "opname_finalized", "opname_id": opname_id }),
    );
    Ok(detail)
}

#[tauri::command]
fn cancel_opname(
    state: State<'_, DesktopState>,
    opname_id: String,
) -> Result<StockOpnameDetail, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let _ = inventory::cancel_opname(&state.db, &actor, &opname_id).map_err(err_str)?;
    inventory::get_opname_detail(&state.db, &opname_id).map_err(err_str)
}

#[tauri::command(rename_all = "snake_case")]
fn list_debt_payments(
    state: State<'_, DesktopState>,
    party_type: Option<String>,
    party_id: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
) -> Result<PagedResult<DebtPayment>, String> {
    let _ = state.require_actor()?;
    inventory::list_debt_payments(
        &state.db,
        party_type.as_deref(),
        party_id.as_deref(),
        page.unwrap_or(1),
        page_size.unwrap_or(25),
    )
    .map_err(err_str)
}

#[tauri::command]
fn create_debt_payment(
    state: State<'_, DesktopState>,
    req: CreateDebtPaymentRequest,
) -> Result<DebtPayment, String> {
    let actor = state.require_actor()?;
    inventory::create_debt_payment(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn list_cash_entries(
    state: State<'_, DesktopState>,
    filter: Option<CashEntryFilter>,
) -> Result<CashListResult, String> {
    let _ = state.require_actor()?;
    inventory::list_cash_entries(&state.db, &filter.unwrap_or_default()).map_err(err_str)
}

#[tauri::command]
fn create_cash_entry(
    state: State<'_, DesktopState>,
    req: CreateCashEntryRequest,
) -> Result<CashEntry, String> {
    let actor = state.require_actor()?;
    inventory::create_cash_entry(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn delete_cash_entry(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    inventory::delete_cash_entry(&state.db, &actor, &id).map_err(err_str)?;
    Ok(serde_json::json!({ "ok": true }))
}

// ---------------------------------------------------------------------------
// Reports, Excel Commit, Native Raw ESC/POS Printer, Backups
// ---------------------------------------------------------------------------

#[tauri::command]
fn dashboard_summary(
    state: State<'_, DesktopState>,
    filter: Option<ReportFilter>,
) -> Result<DashboardSummary, String> {
    let actor = state.require_actor()?;
    let mut summary =
        reports::dashboard_summary(&state.db, &filter.unwrap_or_default()).map_err(err_str)?;
    scrub_dashboard_cost_if_needed(&actor, &mut summary);
    Ok(summary)
}

#[tauri::command]
fn profit_loss_report(
    state: State<'_, DesktopState>,
    filter: Option<ReportFilter>,
) -> Result<ProfitLossReport, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    reports::profit_loss_report(&state.db, &filter.unwrap_or_default()).map_err(err_str)
}

#[tauri::command]
fn sales_summary_report(
    state: State<'_, DesktopState>,
    filter: Option<ReportFilter>,
) -> Result<SalesSummaryReport, String> {
    let actor = state.require_actor()?;
    let mut report =
        reports::sales_summary_report(&state.db, &filter.unwrap_or_default()).map_err(err_str)?;
    scrub_sales_summary_cost_if_needed(&actor, &mut report);
    Ok(report)
}

#[tauri::command]
fn inventory_valuation_report(
    state: State<'_, DesktopState>,
) -> Result<InventoryValuationReport, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    reports::inventory_valuation_report(&state.db).map_err(err_str)
}

#[tauri::command]
fn debt_summary_report(state: State<'_, DesktopState>) -> Result<DebtSummaryReport, String> {
    let _ = state.require_actor()?;
    reports::debt_summary_report(&state.db).map_err(err_str)
}

#[tauri::command]
fn commit_import(
    state: State<'_, DesktopState>,
    req: ImportCommitRequest,
) -> Result<ImportCommitResult, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let res = excel::commit_import(&state.db, &actor, req).map_err(err_str)?;
    state.wifi.state().broadcast_event(
        "stock_updated",
        serde_json::json!({ "reason": "excel_import" }),
    );
    Ok(res)
}

#[tauri::command]
fn list_printers(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    Ok(serde_json::json!({
        "printers": printer_win::list_windows_printers(),
    }))
}

#[tauri::command]
fn print_sale_escpos(
    state: State<'_, DesktopState>,
    sale_id: String,
    open_drawer: Option<bool>,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id).map_err(err_str)?;
    let mut cfg = ReceiptConfig::from(&store_profile);
    if let Some(open) = open_drawer {
        cfg.open_cash_drawer = open;
    }
    let bytes = printer::build_escpos_receipt(
        &store_profile,
        &detail.sale,
        &detail.items,
        &detail.payments,
        &cfg,
    );
    let result = printer_win::send_raw_escpos(
        &store_profile.printer_name,
        &format!("Struk {}", detail.sale.invoice_no),
        &bytes,
    )?;
    Ok(serde_json::json!({
        "ok": result.sent,
        "bytes_len": bytes.len(),
        "printer_name": result.printer_name,
        "message": result.message,
    }))
}

#[tauri::command]
fn get_storage_stats(state: State<'_, DesktopState>) -> Result<StorageStats, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    state.db.storage_stats().map_err(err_str)
}

#[tauri::command]
fn list_backups(state: State<'_, DesktopState>) -> Result<Vec<BackupInfo>, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    backup::list_backups(state.db.data_dir()).map_err(err_str)
}

#[tauri::command]
fn create_backup(
    state: State<'_, DesktopState>,
    note: Option<String>,
) -> Result<BackupInfo, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    backup::create_backup(
        &state.db,
        None,
        note.as_deref().unwrap_or("Backup manual"),
        false,
    )
    .map_err(err_str)
}

#[tauri::command]
fn verify_backup(
    state: State<'_, DesktopState>,
    file_name: String,
) -> Result<BackupManifest, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    let path = resolve_safe_backup_file(&state.db, &file_name)?;
    backup::verify_backup(&path).map_err(err_str)
}

#[tauri::command]
fn restore_backup(
    state: State<'_, DesktopState>,
    file_name: String,
) -> Result<BackupManifest, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    let path = resolve_safe_backup_file(&state.db, &file_name)?;
    let manifest = backup::restore_backup(&state.db, &path).map_err(err_str)?;
    state.wifi.state().on_database_restored();
    Ok(manifest)
}

#[tauri::command]
fn upload_restore_backup(
    state: State<'_, DesktopState>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<BackupManifest, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    if !file_name.trim().is_empty() && !file_name.to_ascii_lowercase().ends_with(".zip") {
        return Err("Berkas backup yang diunggah harus berformat .zip.".to_string());
    }
    let manifest = backup::save_and_restore_uploaded_backup(&state.db, &bytes).map_err(err_str)?;
    state.wifi.state().on_database_restored();
    Ok(manifest)
}

#[tauri::command]
fn restore_backup_from_path(
    state: State<'_, DesktopState>,
    path: String,
) -> Result<BackupManifest, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    let trimmed = path.trim();
    if trimmed.is_empty() || !trimmed.to_ascii_lowercase().ends_with(".zip") {
        return Err("Pilih berkas backup SakuToko berformat .zip yang valid.".to_string());
    }
    let bytes = std::fs::read(trimmed)
        .map_err(|e| format!("Gagal membaca berkas backup dari lokasi yang dipilih: {e}"))?;
    let manifest = backup::save_and_restore_uploaded_backup(&state.db, &bytes).map_err(err_str)?;
    state.wifi.state().on_database_restored();
    Ok(manifest)
}

// ---------------------------------------------------------------------------
// Local WiFi Companion Manager commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn wifi_status(state: State<'_, DesktopState>) -> Result<WifiServerStatus, String> {
    let _ = state.require_actor()?;
    state.wifi.status().map_err(err_str)
}

#[tauri::command]
fn wifi_diagnostics(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let st = state.wifi.status().map_err(err_str)?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let web_dist_ready = state
        .wifi
        .state()
        .web_dist
        .as_ref()
        .map(|p| p.join("index.html").exists())
        .unwrap_or(false);
    let firewall_cmd = format!(
        "New-NetFirewallRule -DisplayName 'SakuToko WiFi LAN' -Direction Inbound -Protocol TCP -LocalPort {} -Profile Private -Action Allow",
        st.port
    );
    let firewall_cmd_netsh = format!(
        "netsh advfirewall firewall add rule name=\"SakuToko WiFi LAN\" dir=in action=allow protocol=TCP localport={} profile=private",
        st.port
    );
    Ok(serde_json::json!({
        "server_running": st.running,
        "lan_enabled": st.lan_enabled,
        "host": st.host,
        "port": st.port,
        "local_port": st.local_port,
        "bind_addr": st.bind_addr,
        "primary_ip": st.primary_ip,
        "lan_ips": st.lan_ips,
        "url": st.url,
        "web_dist_ready": web_dist_ready,
        "connected_clients": st.connected_clients,
        "connected_ws_clients": st.connected_clients,
        "active_devices": st.active_devices,
        "remote_print_available": state.wifi.state().has_remote_print_hook(),
        "printer_name": store_profile.printer_name,
        "startup_notice": state.wifi.state().get_startup_notice(),
        "firewall_ps_command": firewall_cmd,
        "firewall_cmd_command": firewall_cmd_netsh,
        "is_loopback_only": st.is_loopback_only,
    }))
}

#[tauri::command]
async fn wifi_allow_firewall(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    tokio::task::spawn_blocking(firewall_win::allow_sakutoko_wifi_lan)
        .await
        .map_err(|e| format!("Gagal menyelesaikan proses pengaturan Windows Firewall: {e}"))?
}

#[tauri::command]
async fn wifi_start(
    state: State<'_, DesktopState>,
    port: Option<u16>,
) -> Result<WifiServerStatus, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    let target_port = match port {
        Some(p) if p < 1024 => {
            return Err("Nomor port harus di antara 1024 sampai 65535.".to_string());
        }
        Some(p) => p,
        None => state.wifi.state().runtime_info().port,
    };
    state.wifi.start(target_port).await.map_err(err_str)
}

#[tauri::command]
async fn wifi_stop(state: State<'_, DesktopState>) -> Result<WifiServerStatus, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    state.wifi.stop().await.map_err(err_str)
}

#[derive(Debug, Deserialize)]
struct WifiPairingReq {
    #[serde(default = "default_cashier")]
    role: UserRole,
    #[serde(default)]
    permissions: Vec<String>,
    #[serde(default)]
    ttl_secs: Option<i64>,
    #[serde(default, alias = "preferred_ip")]
    selected_ip: Option<String>,
}

fn default_cashier() -> UserRole {
    UserRole::Cashier
}

#[tauri::command]
fn wifi_create_pairing(
    state: State<'_, DesktopState>,
    req: WifiPairingReq,
) -> Result<PairingCodeResponse, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    state
        .wifi
        .create_pairing_code(
            &actor,
            req.role,
            req.permissions,
            req.ttl_secs,
            req.selected_ip.as_deref(),
        )
        .map_err(err_str)
}

#[tauri::command]
fn wifi_list_devices(state: State<'_, DesktopState>) -> Result<Vec<PairedDevice>, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    state.wifi.list_devices().map_err(err_str)
}

#[tauri::command]
fn wifi_revoke_device(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    state.wifi.revoke_device(&actor, &id).map_err(err_str)?;
    Ok(serde_json::json!({ "ok": true }))
}

// ---------------------------------------------------------------------------
// Phase 2 R&D commands (Loyalty, PO Suggestions, DB Optimizer, Backup Health,
// WhatsApp Receipts/Reminders, ESC/POS Diagnostics, Customer Display)
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_loyalty_settings(state: State<'_, DesktopState>) -> Result<LoyaltySettings, String> {
    let _ = state.require_actor()?;
    store::get_loyalty_settings(&state.db).map_err(err_str)
}

#[tauri::command]
fn update_loyalty_settings(
    state: State<'_, DesktopState>,
    req: LoyaltySettings,
) -> Result<LoyaltySettings, String> {
    let actor = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    store::update_loyalty_settings(&state.db, &actor, &req).map_err(err_str)
}

#[tauri::command]
fn list_point_transactions(
    state: State<'_, DesktopState>,
    customer_id: String,
    limit: Option<i64>,
) -> Result<Vec<PointTransaction>, String> {
    let _ = state.require_actor()?;
    store::list_point_transactions(&state.db, &customer_id, limit.unwrap_or(50).clamp(1, 500))
        .map_err(err_str)
}

#[tauri::command]
fn reorder_suggestions(
    state: State<'_, DesktopState>,
) -> Result<Vec<SupplierReorderGroup>, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    reports::reorder_suggestions(&state.db).map_err(err_str)
}

#[tauri::command]
fn optimize_database(state: State<'_, DesktopState>) -> Result<DbDiagnostics, String> {
    let _ = state.require_role(&[UserRole::Owner])?;
    sakutoko_core::db::optimize_database(&state.db).map_err(err_str)
}

#[tauri::command]
fn backup_health(state: State<'_, DesktopState>) -> Result<backup::BackupHealth, String> {
    let _ = state.require_role(&[UserRole::Owner, UserRole::Manager])?;
    backup::backup_health(state.db.data_dir()).map_err(err_str)
}

#[tauri::command]
fn format_whatsapp_receipt(
    state: State<'_, DesktopState>,
    sale_id: String,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let detail = sales::get_sale_detail(&state.db, &sale_id).map_err(err_str)?;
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
    let norm = normalize_wa_phone(&phone);
    Ok(serde_json::json!({
        "text": text,
        "phone": norm,
        "wa_url": build_wa_share_url(&norm, &text),
    }))
}

#[tauri::command]
fn format_whatsapp_debt_reminder(
    state: State<'_, DesktopState>,
    customer_id: String,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let customer = store::get_customer(&state.db, &customer_id).map_err(err_str)?;
    let unpaid = sales::list_sales(
        &state.db,
        &SaleFilter {
            customer_id: Some(customer_id),
            debt_only: Some(true),
            page: Some(1),
            page_size: Some(100),
            ..Default::default()
        },
    )
    .map_err(err_str)?;
    let text = printer::format_whatsapp_debt_reminder(&store_profile, &customer, &unpaid.items);
    let norm = normalize_wa_phone(&customer.phone);
    Ok(serde_json::json!({
        "text": text,
        "phone": norm,
        "wa_url": build_wa_share_url(&norm, &text),
    }))
}

#[tauri::command]
fn print_raw_escpos_test_page(
    state: State<'_, DesktopState>,
    paper_width_mm: Option<u32>,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let width_mm = paper_width_mm.unwrap_or_else(|| {
        if store_profile.receipt_paper_width.contains("58") {
            58
        } else {
            80
        }
    });
    let bytes = printer::build_escpos_test_page(&store_profile, width_mm);
    let result =
        printer_win::send_raw_escpos(&store_profile.printer_name, "Tes Printer SakuToko", &bytes)?;
    Ok(serde_json::json!({
        "ok": result.sent,
        "bytes_len": bytes.len(),
        "printer_name": result.printer_name,
        "message": result.message,
    }))
}

#[tauri::command]
fn open_cash_drawer(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let store_profile = store::get_store_profile(&state.db).map_err(err_str)?;
    let bytes = printer::build_escpos_drawer_kick();
    let result =
        printer_win::send_raw_escpos(&store_profile.printer_name, "Buka Laci Kas", &bytes)?;
    Ok(serde_json::json!({
        "ok": result.sent,
        "bytes_len": bytes.len(),
        "printer_name": result.printer_name,
        "message": result.message,
    }))
}

#[tauri::command]
fn get_display_info(state: State<'_, DesktopState>) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    let display_token = state
        .wifi
        .state()
        .get_or_create_display_token()
        .map_err(err_str)?;
    let lan_ips = sakutoko_server::detect_lan_ips();
    let primary_ip = lan_ips
        .first()
        .cloned()
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let rt = state.wifi.state().runtime_info();
    let url = format!(
        "http://{primary_ip}:{}/display?token={display_token}",
        rt.port
    );
    let qr_svg = sakutoko_server::state::render_qr_svg(&url).map_err(err_str)?;
    Ok(serde_json::json!({
        "display_token": display_token,
        "url": url,
        "qr_svg": qr_svg,
        "lan_ips": lan_ips,
    }))
}

#[tauri::command]
fn get_display_payment_info(state: State<'_, DesktopState>) -> Result<DisplayPaymentInfo, String> {
    store::get_display_payment_info(&state.db).map_err(err_str)
}

#[tauri::command]
fn publish_display_snapshot(
    state: State<'_, DesktopState>,
    snapshot: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let _ = state.require_actor()?;
    state.wifi.state().set_display_snapshot(snapshot.clone());
    state.wifi.state().broadcast_event(
        "display_cart_updated",
        serde_json::json!({ "snapshot": snapshot }),
    );
    Ok(serde_json::json!({ "ok": true }))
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

fn build_wa_share_url(normalized_phone: &str, text: &str) -> String {
    let mut encoded = String::with_capacity(text.len() * 2);
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(b as char);
            }
            _ => {
                encoded.push('%');
                encoded.push_str(&format!("{b:02X}"));
            }
        }
    }
    if normalized_phone.is_empty() {
        format!("https://wa.me/?text={encoded}")
    } else {
        format!("https://wa.me/{normalized_phone}?text={encoded}")
    }
}

fn resolve_bundled_web_dist() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("web-dist"));
            candidates.push(exe_dir.join("resources").join("web-dist"));
            candidates.push(exe_dir.join("web").join("dist"));
        }
    }
    candidates.push(PathBuf::from("web-dist"));
    candidates.push(PathBuf::from("web/dist"));
    candidates.push(PathBuf::from("../web/dist"));
    candidates
        .into_iter()
        .find(|p| p.join("index.html").exists())
}

#[cfg(target_os = "windows")]
mod single_instance {
    use std::ffi::c_void;
    use std::ptr;

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *const c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn GetLastError() -> u32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> *mut c_void;
        fn ShowWindow(h_wnd: *mut c_void, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(h_wnd: *mut c_void) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub struct Guard(*mut c_void);

    impl Drop for Guard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    /// Menjamin hanya 1 jendela SakuToko aktif per pengguna Windows.
    /// Jika sudah berjalan, fokuskan jendela lama lalu kembalikan None.
    pub fn acquire_or_focus_existing() -> Option<Guard> {
        let name = to_wide("Local\\SakuTokoPosDesktopSingleInstance");
        unsafe {
            let handle = CreateMutexW(ptr::null(), 1, name.as_ptr());
            if handle.is_null() {
                return Some(Guard(ptr::null_mut()));
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                for title in ["SakuToko - Aplikasi Kasir & Manajemen Toko", "SakuToko"] {
                    let w = to_wide(title);
                    let hwnd = FindWindowW(ptr::null(), w.as_ptr());
                    if !hwnd.is_null() {
                        ShowWindow(hwnd, SW_RESTORE);
                        SetForegroundWindow(hwnd);
                        break;
                    }
                }
                return None;
            }
            Some(Guard(handle))
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod single_instance {
    pub struct Guard;
    pub fn acquire_or_focus_existing() -> Option<Guard> {
        Some(Guard)
    }
}

#[cfg(target_os = "windows")]
mod firewall_win {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;

    const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
    const SEE_MASK_NOASYNC: u32 = 0x0000_0100;
    const SW_HIDE: i32 = 0;
    const ERROR_CANCELLED: u32 = 1223;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT_MS: u32 = 15_000;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: *mut c_void,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: *mut c_void,
        lp_id_list: *mut c_void,
        lp_class: *const u16,
        hkey_class: *mut c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: *mut c_void,
        h_process: *mut c_void,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteExW(p_exec_info: *mut ShellExecuteInfoW) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLastError() -> u32;
        fn WaitForSingleObject(h_handle: *mut c_void, dw_milliseconds: u32) -> u32;
        fn GetExitCodeProcess(h_process: *mut c_void, lp_exit_code: *mut u32) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn allow_sakutoko_wifi_lan() -> Result<serde_json::Value, String> {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Gagal menemukan lokasi program SakuToko: {e}"))?;
        let raw_exe = exe_path.to_string_lossy().to_string();
        let clean_exe = raw_exe
            .strip_prefix(r"\\?\")
            .unwrap_or(&raw_exe)
            .to_string();
        if clean_exe.is_empty()
            || clean_exe.contains('"')
            || clean_exe.contains('\0')
            || clean_exe.contains('\r')
            || clean_exe.contains('\n')
        {
            return Err("Lokasi program SakuToko tidak valid untuk aturan Firewall.".to_string());
        }

        let rule_name = "SakuToko WiFi LAN";
        let params_str = format!(
            "/D /C \"netsh advfirewall firewall delete rule name=\"{rule_name}\" >nul 2>&1 & netsh advfirewall firewall add rule name=\"{rule_name}\" dir=in action=allow program=\"{clean_exe}\" enable=yes profile=private\""
        );

        let verb_w = to_wide("runas");
        let file_w = to_wide("cmd.exe");
        let params_w = to_wide(&params_str);

        let mut sei = ShellExecuteInfoW {
            cb_size: size_of::<ShellExecuteInfoW>() as u32,
            f_mask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            hwnd: ptr::null_mut(),
            lp_verb: verb_w.as_ptr(),
            lp_file: file_w.as_ptr(),
            lp_parameters: params_w.as_ptr(),
            lp_directory: ptr::null(),
            n_show: SW_HIDE,
            h_inst_app: ptr::null_mut(),
            lp_id_list: ptr::null_mut(),
            lp_class: ptr::null(),
            hkey_class: ptr::null_mut(),
            dw_hot_key: 0,
            h_icon_or_monitor: ptr::null_mut(),
            h_process: ptr::null_mut(),
        };

        unsafe {
            let ok = ShellExecuteExW(&mut sei);
            if ok == 0 {
                let err_code = GetLastError();
                if err_code == ERROR_CANCELLED {
                    return Err(
                        "Permintaan izin Administrator dibatalkan. Aturan Windows Firewall belum ditambahkan."
                            .to_string(),
                    );
                }
                if (sei.h_inst_app as usize) <= 32 {
                    return Err(format!(
                        "Gagal membuka konfirmasi Administrator Windows Firewall (kode {err_code})."
                    ));
                }
                return Err(format!(
                    "Gagal menjalankan pengaturan Windows Firewall (kode {err_code})."
                ));
            }

            if !sei.h_process.is_null() {
                let wait_res = WaitForSingleObject(sei.h_process, WAIT_TIMEOUT_MS);
                let mut exit_code: u32 = 1;
                let got_code = if wait_res == WAIT_OBJECT_0 {
                    GetExitCodeProcess(sei.h_process, &mut exit_code) != 0
                } else {
                    false
                };
                CloseHandle(sei.h_process);

                if wait_res != WAIT_OBJECT_0 {
                    return Err(
                        "Pengaturan Windows Firewall memakan waktu terlalu lama. Silakan cek status Firewall secara manual."
                            .to_string(),
                    );
                }
                if !got_code || exit_code != 0 {
                    return Err(format!(
                        "Perintah Windows Firewall gagal diterapkan (kode keluar {exit_code})."
                    ));
                }
            }
        }

        Ok(serde_json::json!({
            "ok": true,
            "rule_name": rule_name,
            "program": clean_exe,
            "message": "Akses WiFi LAN berhasil diizinkan di Windows Firewall.",
        }))
    }
}

#[cfg(not(target_os = "windows"))]
mod firewall_win {
    pub fn allow_sakutoko_wifi_lan() -> Result<serde_json::Value, String> {
        Ok(serde_json::json!({
            "ok": false,
            "unsupported": true,
            "message": "Pengaturan Windows Firewall otomatis hanya tersedia di sistem operasi Windows.",
        }))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("sakutoko=info,sakutoko_server=info")),
        )
        .try_init();

    let _single_instance_guard = match single_instance::acquire_or_focus_existing() {
        Some(g) => g,
        None => {
            tracing::info!("SakuToko sudah aktif di jendela lain; memfokuskan jendela lama.");
            return;
        }
    };

    // Database::open_resilient() otomatis menangani folder read-only, korup mati lampu,
    // dan auto-restore backup terbaru agar aplikasi .exe selalu berhasil terbuka.
    let (db, startup_notice) = match Database::open_resilient() {
        Ok(outcome) => (outcome.db, outcome.notice),
        Err(err) => {
            tracing::error!(
                "Gagal membuka DB permanen ({err}); beralih ke mode darurat sementara."
            );
            let fallback_db =
                Database::open_in_memory().expect("Gagal menyiapkan database darurat di memori");
            (
                fallback_db,
                Some(
                    "Folder penyimpanan belum bisa diakses saat ini. SakuToko dibuka dalam mode sementara agar Anda tetap dapat memeriksa atau memulihkan backup."
                        .to_string(),
                ),
            )
        }
    };

    // Rotasi backup otomatis harian jika diaktifkan.
    if let Ok(profile) = store::get_store_profile(&db) {
        if profile.auto_backup_enabled {
            let keep = profile.auto_backup_keep.clamp(3, 90) as usize;
            let _ = backup::auto_backup_rotate(&db, keep);
        }
    }

    let wifi = WifiServerManager::new(db.clone(), resolve_bundled_web_dist(), "0.0.0.0", 8787)
        .expect("Gagal menyiapkan server WiFi lokal SakuToko");

    wifi.set_startup_notice(startup_notice.clone());
    wifi.set_remote_print_hook(Arc::new(|printer_name, doc_name, bytes| {
        let res = printer_win::send_raw_escpos(printer_name, doc_name, bytes)?;
        serde_json::to_value(res).map_err(|e| e.to_string())
    }));
    wifi.set_list_printers_hook(Arc::new(printer_win::list_windows_printers));

    // Jalankan server HTTP/WS lokal dengan auto-port fallback (8787..8801) secara sinkron
    // saat startup agar port aktif (termasuk fallback) langsung tersedia sebelum UI memuat health_check.
    let wifi_boot = wifi.clone();
    let app_state = DesktopState {
        db,
        wifi,
        current_actor: Arc::new(RwLock::new(None)),
        current_session_token: Arc::new(RwLock::new(None)),
    };

    tauri::Builder::default()
        .manage(app_state)
        .setup(move |_app| {
            match tauri::async_runtime::block_on(wifi_boot.start_auto_port("0.0.0.0", 8787, 15)) {
                Ok(st) => {
                    tracing::info!("Server WiFi lokal SakuToko aktif di {}", st.url);
                }
                Err(err) => {
                    tracing::error!("Server WiFi lokal tidak bisa dibuka otomatis: {err}");
                    let _ = tauri::async_runtime::block_on(
                        wifi_boot.start_auto_port("127.0.0.1", 8787, 15),
                    );
                    if wifi_boot.state().get_startup_notice().is_none() {
                        wifi_boot.set_startup_notice(Some(
                            "Sambungan Kasir HP (WiFi) belum aktif otomatis. Anda bisa mencobanya lagi di menu Kasir HP (WiFi)."
                                .to_string(),
                        ));
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            health_check,
            onboarding_status,
            complete_onboarding,
            onboarding_restore_backup,
            login_password,
            login_pin,
            logout,
            get_current_user,
            verify_supervisor_pin,
            seed_demo_data,
            clear_demo_data,
            get_store_profile,
            update_store_profile,
            delete_store_logo,
            clear_store_qris_image,
            list_bank_accounts,
            create_bank_account,
            update_bank_account,
            delete_bank_account,
            list_users,
            get_user,
            create_user,
            update_user,
            list_audit_logs,
            list_categories,
            create_category,
            update_category,
            delete_category,
            list_suppliers,
            get_supplier,
            create_supplier,
            update_supplier,
            list_customers,
            get_customer,
            create_customer,
            update_customer,
            list_products,
            get_product_detail,
            lookup_by_barcode,
            create_product,
            update_product,
            delete_product,
            generate_sku,
            generate_ean13,
            get_active_shift,
            list_shifts,
            open_shift,
            close_shift,
            list_sales,
            get_sale_detail,
            checkout,
            hold_sale,
            list_held_sales,
            delete_held_sale,
            void_sale,
            create_sale_return,
            list_sale_returns,
            list_purchases,
            get_purchase_detail,
            create_purchase,
            list_stock_movements,
            adjust_stock,
            list_opnames,
            get_opname_detail,
            create_opname,
            upsert_opname_count,
            finalize_opname,
            cancel_opname,
            list_debt_payments,
            create_debt_payment,
            list_cash_entries,
            create_cash_entry,
            delete_cash_entry,
            dashboard_summary,
            profit_loss_report,
            sales_summary_report,
            inventory_valuation_report,
            debt_summary_report,
            commit_import,
            list_printers,
            print_sale_escpos,
            get_storage_stats,
            list_backups,
            create_backup,
            verify_backup,
            restore_backup,
            upload_restore_backup,
            restore_backup_from_path,
            wifi_status,
            wifi_diagnostics,
            wifi_allow_firewall,
            wifi_start,
            wifi_stop,
            wifi_create_pairing,
            wifi_list_devices,
            wifi_revoke_device,
            get_loyalty_settings,
            update_loyalty_settings,
            list_point_transactions,
            reorder_suggestions,
            optimize_database,
            backup_health,
            format_whatsapp_receipt,
            format_whatsapp_debt_reminder,
            print_raw_escpos_test_page,
            open_cash_drawer,
            get_display_info,
            get_display_payment_info,
            publish_display_snapshot,
        ])
        .run(tauri::generate_context!())
        .expect("Gagal menjalankan aplikasi desktop SakuToko");
}

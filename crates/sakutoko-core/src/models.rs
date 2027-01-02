use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Generic pagination
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PagedResult<T> {
    pub items: Vec<T>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
    #[serde(default)]
    pub fuzzy_matched: bool,
}

impl<T> PagedResult<T> {
    pub fn new(items: Vec<T>, total: i64, page: i64, page_size: i64) -> Self {
        let safe_size = page_size.max(1);
        let safe_page = page.max(1);
        let total_pages = if total <= 0 {
            1
        } else {
            (total + safe_size - 1) / safe_size
        };
        Self {
            items,
            total,
            page: safe_page,
            page_size: safe_size,
            total_pages,
            fuzzy_matched: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashListResult {
    pub items: Vec<CashEntry>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
    #[serde(default)]
    pub fuzzy_matched: bool,
    #[serde(default)]
    pub total_in: i64,
    #[serde(default)]
    pub total_out: i64,
    #[serde(default)]
    pub net: i64,
}

impl CashListResult {
    pub fn new(
        items: Vec<CashEntry>,
        total: i64,
        page: i64,
        page_size: i64,
        total_in: i64,
        total_out: i64,
    ) -> Self {
        let paged = PagedResult::new(items, total, page, page_size);
        Self {
            items: paged.items,
            total: paged.total,
            page: paged.page,
            page_size: paged.page_size,
            total_pages: paged.total_pages,
            fuzzy_matched: paged.fuzzy_matched,
            total_in,
            total_out,
            net: total_in - total_out,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseListResult {
    pub items: Vec<Purchase>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
    #[serde(default)]
    pub fuzzy_matched: bool,
    #[serde(default)]
    pub total_amount: i64,
    #[serde(default)]
    pub total_paid: i64,
    #[serde(default)]
    pub total_debt: i64,
}

impl PurchaseListResult {
    pub fn new(
        items: Vec<Purchase>,
        total: i64,
        page: i64,
        page_size: i64,
        total_amount: i64,
        total_paid: i64,
        total_debt: i64,
    ) -> Self {
        let paged = PagedResult::new(items, total, page, page_size);
        Self {
            items: paged.items,
            total: paged.total,
            page: paged.page,
            page_size: paged.page_size,
            total_pages: paged.total_pages,
            fuzzy_matched: paged.fuzzy_matched,
            total_amount,
            total_paid,
            total_debt,
        }
    }
}

// ---------------------------------------------------------------------------
// Roles, Auth & Users
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UserRole {
    Owner,
    Manager,
    Cashier,
}

impl UserRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            UserRole::Owner => "OWNER",
            UserRole::Manager => "MANAGER",
            UserRole::Cashier => "CASHIER",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "OWNER" | "PEMILIK" => Some(UserRole::Owner),
            "MANAGER" | "SUPERVISOR" | "MANAJER" => Some(UserRole::Manager),
            "CASHIER" | "KASIR" => Some(UserRole::Cashier),
            _ => None,
        }
    }

    pub fn can_manage_catalog(&self) -> bool {
        matches!(self, UserRole::Owner | UserRole::Manager)
    }

    pub fn can_view_cost(&self) -> bool {
        matches!(self, UserRole::Owner | UserRole::Manager)
    }

    pub fn can_approve_sensitive(&self) -> bool {
        matches!(self, UserRole::Owner | UserRole::Manager)
    }

    pub fn is_owner(&self) -> bool {
        matches!(self, UserRole::Owner)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthContext {
    pub user_id: String,
    pub username: String,
    pub full_name: String,
    pub role: UserRole,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
}

impl AuthContext {
    pub fn system() -> Self {
        Self {
            user_id: "system".to_string(),
            username: "system".to_string(),
            full_name: "Sistem".to_string(),
            role: UserRole::Owner,
            device_id: None,
            permissions: vec!["*".to_string()],
        }
    }

    pub fn has_permission(&self, perm: &str) -> bool {
        if self.device_id.is_none() {
            return true;
        }
        self.permissions.iter().any(|p| p == "*" || p == perm)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub full_name: String,
    pub role: UserRole,
    pub phone: String,
    pub has_pin: bool,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateUserRequest {
    pub username: String,
    pub full_name: String,
    pub role: UserRole,
    pub password: String,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub phone: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateUserRequest {
    #[serde(default)]
    pub full_name: Option<String>,
    #[serde(default)]
    pub role: Option<UserRole>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub clear_pin: Option<bool>,
    #[serde(default)]
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoginPasswordRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoginPinRequest {
    pub pin: String,
    #[serde(default)]
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginResponse {
    pub user: User,
    pub token: Option<String>,
    pub context: AuthContext,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OnboardingStatus {
    pub initialized: bool,
    pub has_users: bool,
    pub onboarding_completed: bool,
    pub store_name: String,
    #[serde(default)]
    pub logo_path: Option<String>,
    pub portable_mode: bool,
    pub data_dir: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OnboardingRequest {
    pub store_name: String,
    #[serde(default)]
    pub tagline: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub phone: String,
    pub owner_name: String,
    pub owner_username: String,
    pub owner_password: String,
    #[serde(default)]
    pub owner_pin: Option<String>,
    #[serde(default)]
    pub seed_demo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLog {
    pub id: i64,
    pub user_id: Option<String>,
    pub username: String,
    pub user_role: String,
    pub action: String,
    pub entity_type: String,
    pub entity_id: Option<String>,
    pub summary: String,
    pub details_json: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AuditFilter {
    pub search: Option<String>,
    pub action: Option<String>,
    pub user_id: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

// ---------------------------------------------------------------------------
// Store Profile & Settings
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HppMethod {
    Average,
    Last,
}

impl HppMethod {
    pub fn as_str(&self) -> &'static str {
        match self {
            HppMethod::Average => "AVERAGE",
            HppMethod::Last => "LAST",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_uppercase().as_str() {
            "LAST" | "TERAKHIR" => HppMethod::Last,
            _ => HppMethod::Average,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreProfile {
    pub id: i64,
    pub name: String,
    pub tagline: String,
    pub address: String,
    pub phone: String,
    pub npwp: String,
    pub logo_path: Option<String>,
    pub qris_image_path: Option<String>,
    #[serde(default)]
    pub qris_text: String,
    pub currency: String,
    pub tax_enabled: bool,
    pub tax_percent: f64,
    pub receipt_header: String,
    pub receipt_footer: String,
    pub receipt_paper_width: String,
    pub receipt_show_logo: bool,
    pub receipt_show_cashier: bool,
    pub receipt_show_barcode: bool,
    pub receipt_show_qr: bool,
    pub receipt_qr_text: String,
    pub printer_mode: String,
    pub printer_name: String,
    pub open_cash_drawer: bool,
    pub auto_backup_enabled: bool,
    pub auto_backup_keep: i64,
    pub last_auto_backup_at: Option<String>,
    pub hpp_method: HppMethod,
    pub onboarding_completed: bool,
    pub invoice_prefix: String,
    pub purchase_prefix: String,
    pub return_prefix: String,
    pub opname_prefix: String,
    pub updated_at: String,
    #[serde(default)]
    pub has_demo_data: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateStoreProfileRequest {
    pub name: Option<String>,
    pub tagline: Option<String>,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub npwp: Option<String>,
    pub logo_path: Option<String>,
    pub qris_image_path: Option<String>,
    #[serde(default)]
    pub clear_qris_image: Option<bool>,
    #[serde(default)]
    pub qris_text: Option<String>,
    pub tax_enabled: Option<bool>,
    pub tax_percent: Option<f64>,
    pub receipt_header: Option<String>,
    pub receipt_footer: Option<String>,
    pub receipt_paper_width: Option<String>,
    pub receipt_show_logo: Option<bool>,
    pub receipt_show_cashier: Option<bool>,
    pub receipt_show_barcode: Option<bool>,
    pub receipt_show_qr: Option<bool>,
    pub receipt_qr_text: Option<String>,
    pub printer_mode: Option<String>,
    pub printer_name: Option<String>,
    pub open_cash_drawer: Option<bool>,
    pub auto_backup_enabled: Option<bool>,
    pub auto_backup_keep: Option<i64>,
    pub hpp_method: Option<HppMethod>,
    pub invoice_prefix: Option<String>,
    pub purchase_prefix: Option<String>,
    pub return_prefix: Option<String>,
    pub opname_prefix: Option<String>,
}

impl UpdateStoreProfileRequest {
    /// True apabila perubahan hanya menyentuh pengaturan QRIS (diizinkan juga bagi Manajer).
    pub fn is_qris_only_update(&self) -> bool {
        self.name.is_none()
            && self.tagline.is_none()
            && self.address.is_none()
            && self.phone.is_none()
            && self.npwp.is_none()
            && self.logo_path.is_none()
            && self.tax_enabled.is_none()
            && self.tax_percent.is_none()
            && self.receipt_header.is_none()
            && self.receipt_footer.is_none()
            && self.receipt_paper_width.is_none()
            && self.receipt_show_logo.is_none()
            && self.receipt_show_cashier.is_none()
            && self.receipt_show_barcode.is_none()
            && self.receipt_show_qr.is_none()
            && self.printer_mode.is_none()
            && self.printer_name.is_none()
            && self.open_cash_drawer.is_none()
            && self.auto_backup_enabled.is_none()
            && self.auto_backup_keep.is_none()
            && self.hpp_method.is_none()
            && self.invoice_prefix.is_none()
            && self.purchase_prefix.is_none()
            && self.return_prefix.is_none()
            && self.opname_prefix.is_none()
            && (self.qris_image_path.is_some()
                || self.clear_qris_image.is_some()
                || self.qris_text.is_some()
                || self.receipt_qr_text.is_some())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreBankAccount {
    pub id: String,
    pub bank_name: String,
    pub account_number: String,
    pub account_holder: String,
    pub notes: String,
    pub is_default: bool,
    pub is_active: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertBankAccountRequest {
    pub bank_name: String,
    pub account_number: String,
    pub account_holder: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default)]
    pub sort_order: i64,
}

/// Informasi pembayaran publik non-sensitif untuk Layar Pembeli (Customer Display).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisplayPaymentInfo {
    pub store_name: String,
    pub store_tagline: String,
    pub logo_path: Option<String>,
    pub qris_image_path: Option<String>,
    #[serde(default)]
    pub qris_text: String,
    pub receipt_qr_text: String,
    pub bank_accounts: Vec<StoreBankAccount>,
}

// ---------------------------------------------------------------------------
// Categories, Suppliers, Customers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Category {
    pub id: String,
    pub name: String,
    pub description: String,
    pub sort_order: i64,
    pub is_active: bool,
    pub product_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertCategoryRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Supplier {
    pub id: String,
    pub code: String,
    pub name: String,
    pub contact_person: String,
    pub phone: String,
    pub address: String,
    pub notes: String,
    pub total_debt: i64,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertSupplierRequest {
    #[serde(default)]
    pub code: Option<String>,
    pub name: String,
    #[serde(default)]
    pub contact_person: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Customer {
    pub id: String,
    pub code: String,
    pub name: String,
    pub phone: String,
    pub address: String,
    pub notes: String,
    pub credit_limit: i64,
    pub total_debt: i64,
    pub points: i64,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertCustomerRequest {
    #[serde(default)]
    pub code: Option<String>,
    pub name: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub credit_limit: i64,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

// ---------------------------------------------------------------------------
// Products, Multi-Units, Wholesale Price Tiers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductUnit {
    pub id: String,
    pub product_id: String,
    pub unit_name: String,
    pub conversion_factor: f64,
    pub barcode: Option<String>,
    pub sell_price: i64,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriceTier {
    pub id: String,
    pub product_id: String,
    pub unit_name: Option<String>,
    pub min_qty: f64,
    pub price: i64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductBundleItem {
    pub component_product_id: String,
    pub component_sku: String,
    pub component_name: String,
    pub component_base_unit: String,
    pub component_stock_qty: f64,
    pub component_buy_price_avg: i64,
    pub qty: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertBundleComponentInput {
    pub component_product_id: String,
    pub qty: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub id: String,
    pub sku: String,
    pub barcode: Option<String>,
    pub name: String,
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub base_unit: String,
    pub buy_price_avg: i64,
    pub buy_price_last: i64,
    pub sell_price: i64,
    pub stock_qty: f64,
    pub min_stock: f64,
    pub rack_location: String,
    pub description: String,
    pub image_path: Option<String>,
    pub thumb_path: Option<String>,
    pub expired_date: Option<String>,
    #[serde(default)]
    pub is_bundle: bool,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductDetail {
    #[serde(flatten)]
    pub product: Product,
    pub units: Vec<ProductUnit>,
    pub price_tiers: Vec<PriceTier>,
    #[serde(default)]
    pub bundle_items: Vec<ProductBundleItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BarcodeLookupResult {
    pub product: ProductDetail,
    pub matched_unit: Option<ProductUnit>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProductFilter {
    pub search: Option<String>,
    pub category_id: Option<String>,
    pub low_stock_only: Option<bool>,
    pub expiring_within_days: Option<i64>,
    pub include_inactive: Option<bool>,
    pub sort_by: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertProductUnitInput {
    pub unit_name: String,
    pub conversion_factor: f64,
    #[serde(default)]
    pub barcode: Option<String>,
    pub sell_price: i64,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertPriceTierInput {
    #[serde(default)]
    pub unit_name: Option<String>,
    pub min_qty: f64,
    pub price: i64,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertProductRequest {
    #[serde(default)]
    pub sku: Option<String>,
    #[serde(default)]
    pub barcode: Option<String>,
    pub name: String,
    #[serde(default)]
    pub category_id: Option<String>,
    #[serde(default = "default_unit")]
    pub base_unit: String,
    #[serde(default)]
    pub buy_price_avg: i64,
    #[serde(default)]
    pub buy_price_last: Option<i64>,
    pub sell_price: i64,
    #[serde(default)]
    pub stock_qty: f64,
    #[serde(default)]
    pub min_stock: f64,
    #[serde(default)]
    pub rack_location: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub image_path: Option<String>,
    #[serde(default)]
    pub thumb_path: Option<String>,
    #[serde(default)]
    pub expired_date: Option<String>,
    #[serde(default)]
    pub is_bundle: bool,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default)]
    pub units: Option<Vec<UpsertProductUnitInput>>,
    #[serde(default)]
    pub price_tiers: Option<Vec<UpsertPriceTierInput>>,
    #[serde(default)]
    pub bundle_items: Option<Vec<UpsertBundleComponentInput>>,
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashierShift {
    pub id: String,
    pub user_id: String,
    pub user_name: String,
    pub status: String,
    pub opening_cash: i64,
    pub expected_cash: Option<i64>,
    pub closing_cash: Option<i64>,
    pub discrepancy: Option<i64>,
    pub total_sales_count: i64,
    pub total_sales_amount: i64,
    pub total_cash_sales: i64,
    pub total_non_cash_sales: i64,
    pub total_debt_sales: i64,
    pub total_returns_amount: i64,
    pub total_cash_in: i64,
    pub total_cash_out: i64,
    pub notes: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OpenShiftRequest {
    pub opening_cash: i64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CloseShiftRequest {
    pub closing_cash: i64,
    #[serde(default)]
    pub notes: String,
}

// ---------------------------------------------------------------------------
// Sales, Payments, Returns
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SaleStatus {
    Completed,
    Hold,
    Void,
    PartialReturn,
    Returned,
}

impl SaleStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            SaleStatus::Completed => "COMPLETED",
            SaleStatus::Hold => "HOLD",
            SaleStatus::Void => "VOID",
            SaleStatus::PartialReturn => "PARTIAL_RETURN",
            SaleStatus::Returned => "RETURNED",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PaymentMethod {
    Cash,
    Transfer,
    Qris,
    Debt,
}

impl PaymentMethod {
    pub fn as_str(&self) -> &'static str {
        match self {
            PaymentMethod::Cash => "CASH",
            PaymentMethod::Transfer => "TRANSFER",
            PaymentMethod::Qris => "QRIS",
            PaymentMethod::Debt => "DEBT",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "CASH" | "TUNAI" => Some(PaymentMethod::Cash),
            "TRANSFER" | "BANK" => Some(PaymentMethod::Transfer),
            "QRIS" => Some(PaymentMethod::Qris),
            "DEBT" | "KASBON" | "PIUTANG" | "KREDIT" => Some(PaymentMethod::Debt),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiscountType {
    Amount,
    Percent,
}

impl DiscountType {
    pub fn as_str(&self) -> &'static str {
        match self {
            DiscountType::Amount => "AMOUNT",
            DiscountType::Percent => "PERCENT",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sale {
    pub id: String,
    pub invoice_no: String,
    pub shift_id: Option<String>,
    pub user_id: String,
    pub user_name: String,
    pub customer_id: Option<String>,
    pub customer_name: String,
    pub status: String,
    pub subtotal: i64,
    pub item_discount_total: i64,
    pub cart_discount_type: String,
    pub cart_discount_value: f64,
    pub cart_discount_amount: i64,
    pub tax_percent: f64,
    pub tax_amount: i64,
    pub grand_total: i64,
    pub hpp_total: i64,
    pub paid_total: i64,
    pub debt_amount: i64,
    pub change_amount: i64,
    pub returned_amount: i64,
    #[serde(default)]
    pub points_earned: i64,
    #[serde(default)]
    pub points_redeemed: i64,
    #[serde(default)]
    pub points_discount_amount: i64,
    pub due_date: Option<String>,
    pub hold_label: Option<String>,
    pub notes: String,
    pub void_reason: Option<String>,
    pub voided_by: Option<String>,
    pub voided_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleItem {
    pub id: String,
    pub sale_id: String,
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub unit_name: String,
    pub conversion_factor: f64,
    pub qty: f64,
    pub base_qty: f64,
    pub unit_price: i64,
    pub unit_cost_snapshot: i64,
    pub tier_applied: Option<String>,
    pub discount_amount: i64,
    pub line_total: i64,
    pub returned_qty: f64,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalePayment {
    pub id: String,
    pub sale_id: String,
    pub method: String,
    pub amount: i64,
    pub reference: String,
    #[serde(default)]
    pub bank_account_id: Option<String>,
    #[serde(default)]
    pub bank_account_label: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleDetail {
    pub sale: Sale,
    pub items: Vec<SaleItem>,
    pub payments: Vec<SalePayment>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CheckoutItemInput {
    pub product_id: String,
    #[serde(default)]
    pub unit_name: Option<String>,
    pub qty: f64,
    #[serde(default)]
    pub unit_price: Option<i64>,
    #[serde(default)]
    pub discount_amount: i64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CheckoutPaymentInput {
    pub method: PaymentMethod,
    pub amount: i64,
    #[serde(default)]
    pub reference: String,
    #[serde(default)]
    pub bank_account_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CheckoutRequest {
    pub items: Vec<CheckoutItemInput>,
    #[serde(default)]
    pub payments: Vec<CheckoutPaymentInput>,
    #[serde(default)]
    pub customer_id: Option<String>,
    #[serde(default = "default_discount_type")]
    pub cart_discount_type: DiscountType,
    #[serde(default)]
    pub cart_discount_value: f64,
    #[serde(default)]
    pub apply_tax: Option<bool>,
    #[serde(default)]
    pub tax_percent: Option<f64>,
    #[serde(default)]
    pub redeem_points: Option<i64>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub hold_sale_id: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub supervisor_pin: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct HoldSaleRequest {
    pub items: Vec<CheckoutItemInput>,
    #[serde(default)]
    pub customer_id: Option<String>,
    #[serde(default)]
    pub hold_label: Option<String>,
    #[serde(default = "default_discount_type")]
    pub cart_discount_type: DiscountType,
    #[serde(default)]
    pub cart_discount_value: f64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VoidSaleRequest {
    pub reason: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub supervisor_pin: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SaleFilter {
    pub search: Option<String>,
    pub status: Option<String>,
    pub customer_id: Option<String>,
    pub user_id: Option<String>,
    pub shift_id: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub debt_only: Option<bool>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleReturn {
    pub id: String,
    pub return_no: String,
    pub sale_id: String,
    pub invoice_no: String,
    pub user_id: String,
    pub user_name: String,
    pub approved_by: String,
    pub refund_method: String,
    pub total_refund: i64,
    pub reason: String,
    pub shift_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleReturnItem {
    pub id: String,
    pub return_id: String,
    pub sale_item_id: String,
    pub product_id: String,
    pub product_name: String,
    pub unit_name: String,
    pub conversion_factor: f64,
    pub qty: f64,
    pub base_qty: f64,
    pub unit_price: i64,
    pub unit_cost_snapshot: i64,
    pub refund_amount: i64,
    pub restock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleReturnDetail {
    pub sale_return: SaleReturn,
    pub items: Vec<SaleReturnItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaleReturnItemInput {
    pub sale_item_id: String,
    pub qty: f64,
    #[serde(default = "default_true")]
    pub restock: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSaleReturnRequest {
    pub sale_id: String,
    pub items: Vec<SaleReturnItemInput>,
    #[serde(default = "default_refund_cash")]
    pub refund_method: String,
    pub reason: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub supervisor_pin: String,
}

// ---------------------------------------------------------------------------
// Purchases, Stock Movements, Stock Opname, Debts, Cash Entries
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Purchase {
    pub id: String,
    pub purchase_no: String,
    pub supplier_id: Option<String>,
    pub supplier_name: String,
    pub user_id: String,
    pub user_name: String,
    pub invoice_ref: String,
    pub status: String,
    pub hpp_method: String,
    pub payment_method: String,
    pub subtotal: i64,
    pub discount_amount: i64,
    pub tax_amount: i64,
    pub grand_total: i64,
    pub paid_amount: i64,
    pub debt_amount: i64,
    pub due_date: Option<String>,
    pub notes: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseItem {
    pub id: String,
    pub purchase_id: String,
    pub product_id: String,
    pub product_name: String,
    pub unit_name: String,
    pub conversion_factor: f64,
    pub qty: f64,
    pub base_qty: f64,
    pub unit_cost: i64,
    pub base_unit_cost: i64,
    pub line_total: i64,
    pub expired_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurchaseDetail {
    pub purchase: Purchase,
    pub items: Vec<PurchaseItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PurchaseItemInput {
    pub product_id: String,
    #[serde(default)]
    pub unit_name: Option<String>,
    pub qty: f64,
    pub unit_cost: i64,
    #[serde(default)]
    pub expired_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreatePurchaseRequest {
    #[serde(default)]
    pub supplier_id: Option<String>,
    #[serde(default)]
    pub invoice_ref: String,
    #[serde(default)]
    pub hpp_method: Option<HppMethod>,
    #[serde(default = "default_cash_str")]
    pub payment_method: String,
    #[serde(default)]
    pub discount_amount: i64,
    #[serde(default)]
    pub tax_amount: i64,
    #[serde(default)]
    pub paid_amount: Option<i64>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub notes: String,
    pub items: Vec<PurchaseItemInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockMovement {
    pub id: i64,
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub base_unit: String,
    pub movement_type: String,
    pub qty_before: f64,
    pub qty_delta: f64,
    pub qty_after: f64,
    pub unit_cost: i64,
    pub reference_type: Option<String>,
    pub reference_id: Option<String>,
    pub reference_no: Option<String>,
    pub notes: String,
    pub user_id: Option<String>,
    pub user_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct StockMovementFilter {
    pub product_id: Option<String>,
    pub movement_type: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ManualStockAdjustRequest {
    pub product_id: String,
    pub qty_delta: f64,
    pub notes: String,
    #[serde(default)]
    pub unit_cost: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockOpname {
    pub id: String,
    pub opname_no: String,
    pub status: String,
    pub title: String,
    pub notes: String,
    pub user_id: String,
    pub user_name: String,
    pub finalized_by: Option<String>,
    pub total_items: i64,
    pub total_diff_qty: f64,
    pub total_diff_value: i64,
    pub created_at: String,
    pub finalized_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockOpnameItem {
    pub id: String,
    pub opname_id: String,
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub base_unit: String,
    pub system_qty: f64,
    pub counted_qty: f64,
    pub diff_qty: f64,
    pub unit_cost: i64,
    pub diff_value: i64,
    pub notes: String,
    pub updated_at: String,
    pub updated_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockOpnameDetail {
    pub opname: StockOpname,
    pub items: Vec<StockOpnameItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateOpnameRequest {
    pub title: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertOpnameCountRequest {
    pub product_id: String,
    pub counted_qty: f64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebtPayment {
    pub id: String,
    pub receipt_no: String,
    pub party_type: String,
    pub party_id: String,
    pub party_name: String,
    pub sale_id: Option<String>,
    pub purchase_id: Option<String>,
    pub method: String,
    pub amount: i64,
    pub balance_before: i64,
    pub balance_after: i64,
    pub notes: String,
    pub user_id: String,
    pub user_name: String,
    pub shift_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateDebtPaymentRequest {
    pub party_type: String,
    pub party_id: String,
    #[serde(default)]
    pub sale_id: Option<String>,
    #[serde(default)]
    pub purchase_id: Option<String>,
    #[serde(default = "default_cash_str")]
    pub method: String,
    pub amount: i64,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashEntry {
    pub id: String,
    pub entry_type: String,
    pub category: String,
    pub amount: i64,
    pub payment_method: String,
    pub description: String,
    pub entry_date: String,
    pub shift_id: Option<String>,
    pub user_id: String,
    pub user_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateCashEntryRequest {
    pub entry_type: String,
    pub category: String,
    pub amount: i64,
    #[serde(default = "default_cash_str")]
    pub payment_method: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub entry_date: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CashEntryFilter {
    pub entry_type: Option<String>,
    pub category: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

// ---------------------------------------------------------------------------
// Reports & Dashboard
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReportFilter {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub category_id: Option<String>,
    pub customer_id: Option<String>,
    pub supplier_id: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyRevenuePoint {
    pub date: String,
    pub revenue: i64,
    pub hpp: i64,
    pub gross_profit: i64,
    pub transactions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopProductRow {
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub base_unit: String,
    pub qty_sold: f64,
    pub revenue: i64,
    pub gross_profit: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlowMovingRow {
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub base_unit: String,
    pub stock_qty: f64,
    pub stock_value: i64,
    pub last_sold_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LowStockAlertRow {
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub base_unit: String,
    pub stock_qty: f64,
    pub min_stock: f64,
    pub rack_location: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExpiryAlertRow {
    pub product_id: String,
    pub product_sku: String,
    pub product_name: String,
    pub stock_qty: f64,
    pub base_unit: String,
    pub expired_date: String,
    pub days_left: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DueDebtRow {
    pub party_type: String,
    pub party_id: String,
    pub party_name: String,
    pub doc_id: String,
    pub doc_no: String,
    pub debt_amount: i64,
    pub due_date: Option<String>,
    pub overdue: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentMethodSummary {
    pub method: String,
    pub amount: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashierPerformanceRow {
    pub user_id: String,
    pub user_name: String,
    pub transactions: i64,
    pub revenue: i64,
    pub avg_basket: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HourlySalesPoint {
    pub hour: i64,
    pub transactions: i64,
    pub revenue: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeldOrderBrief {
    pub id: String,
    pub invoice_no: String,
    pub customer_name: String,
    pub user_name: String,
    pub grand_total: i64,
    pub notes: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub period_from: String,
    pub period_to: String,
    pub revenue_total: i64,
    pub transactions_count: i64,
    pub avg_basket: i64,
    pub gross_profit: i64,
    pub expenses_total: i64,
    pub net_profit: i64,
    pub active_products: i64,
    pub low_stock_count: i64,
    pub expiring_count: i64,
    pub customer_debt_total: i64,
    pub supplier_debt_total: i64,
    pub held_orders_count: i64,
    pub daily_series: Vec<DailyRevenuePoint>,
    pub top_products: Vec<TopProductRow>,
    pub slow_moving: Vec<SlowMovingRow>,
    pub low_stock_alerts: Vec<LowStockAlertRow>,
    pub expiry_alerts: Vec<ExpiryAlertRow>,
    pub due_debts: Vec<DueDebtRow>,
    #[serde(default)]
    pub prev_revenue_total: i64,
    #[serde(default)]
    pub prev_transactions_count: i64,
    #[serde(default)]
    pub revenue_change_pct: Option<f64>,
    #[serde(default)]
    pub payment_breakdown: Vec<PaymentMethodSummary>,
    #[serde(default)]
    pub cashier_performance: Vec<CashierPerformanceRow>,
    #[serde(default)]
    pub hourly_distribution: Vec<HourlySalesPoint>,
    #[serde(default)]
    pub recent_held_orders: Vec<HeldOrderBrief>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfitLossReport {
    pub period_from: String,
    pub period_to: String,
    pub gross_sales: i64,
    pub item_discounts: i64,
    pub cart_discounts: i64,
    pub returns_total: i64,
    pub net_sales: i64,
    pub tax_collected: i64,
    pub hpp_total: i64,
    pub gross_profit: i64,
    pub other_income: i64,
    pub operating_expenses: i64,
    pub expense_breakdown: Vec<CategoryAmountRow>,
    pub net_profit: i64,
    pub gross_margin_percent: f64,
    pub net_margin_percent: f64,
    pub transactions_count: i64,
    pub daily_series: Vec<DailyRevenuePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryAmountRow {
    pub category: String,
    pub amount: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InventoryValuationReport {
    pub total_sku: i64,
    pub total_units: f64,
    pub total_cost_value: i64,
    pub total_sell_value: i64,
    pub potential_profit: i64,
    pub low_stock_count: i64,
    pub out_of_stock_count: i64,
    pub slow_moving: Vec<SlowMovingRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebtSummaryReport {
    pub customer_debt_total: i64,
    pub supplier_debt_total: i64,
    pub overdue_receivables: i64,
    pub overdue_payables: i64,
    pub customer_rows: Vec<DueDebtRow>,
    pub supplier_rows: Vec<DueDebtRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalesSummaryReport {
    pub period_from: String,
    pub period_to: String,
    pub transactions_count: i64,
    pub gross_sales: i64,
    pub discounts_total: i64,
    pub tax_total: i64,
    pub returns_total: i64,
    pub net_sales: i64,
    pub cash_total: i64,
    pub transfer_total: i64,
    pub qris_total: i64,
    pub debt_total: i64,
    pub gross_profit: i64,
    pub items: Vec<Sale>,
}

// ---------------------------------------------------------------------------
// WiFi Companion Paired Devices
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedDevice {
    pub id: String,
    pub device_name: String,
    pub role: UserRole,
    pub permissions: Vec<String>,
    pub approved: bool,
    pub ip_address: String,
    pub user_agent: String,
    pub scan_count: i64,
    pub paired_by: Option<String>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub revoked_at: Option<String>,
    #[serde(default)]
    pub online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingCodeRecord {
    pub id: String,
    pub code_hmac: String,
    pub role: UserRole,
    pub permissions: Vec<String>,
    pub created_by: Option<String>,
    pub expires_at: String,
    pub used_at: Option<String>,
    pub used_by_device_id: Option<String>,
    pub created_at: String,
}

// ---------------------------------------------------------------------------
// Shared I/O contracts (Excel, Media, Printer, Backup - implemented by core-io)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TemplateKind {
    Products,
    CategoriesSuppliers,
    Customers,
    StockOpname,
}

pub type ImportKind = TemplateKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateStrategy {
    Skip,
    Update,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportKind {
    Products,
    SalesSummary,
    SalesDetail,
    Purchases,
    StockLedger,
    Debts,
    ProfitLoss,
    Shifts,
    Expenses,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportRowError {
    pub row: usize,
    pub column: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportPreviewRow {
    pub row: usize,
    pub data: Value,
    pub is_valid: bool,
    pub is_duplicate: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportPreview {
    pub kind: ImportKind,
    pub total_rows: usize,
    pub valid_rows: usize,
    pub error_rows: usize,
    pub duplicate_rows: usize,
    pub missing_categories: Vec<String>,
    pub errors: Vec<ImportRowError>,
    pub rows: Vec<ImportPreviewRow>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ImportCommitRequest {
    pub kind: ImportKind,
    pub rows: Vec<Value>,
    #[serde(default = "default_skip")]
    pub duplicate_strategy: DuplicateStrategy,
    #[serde(default = "default_true")]
    pub auto_create_categories: bool,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportCommitResult {
    pub inserted: usize,
    pub updated: usize,
    pub skipped: usize,
    pub failed: usize,
    pub categories_created: usize,
    pub errors: Vec<ImportRowError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaSaveResult {
    pub relative_path: String,
    pub thumb_path: Option<String>,
    pub sha256: String,
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub thumb_bytes: usize,
    pub saved_percent: f64,
    pub width: u32,
    pub height: u32,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageStats {
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub media_files: usize,
    pub media_bytes: u64,
    pub backup_files: usize,
    pub backup_bytes: u64,
    pub data_dir: String,
    pub portable_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptConfig {
    pub paper_width: String,
    pub show_logo: bool,
    pub show_cashier: bool,
    pub show_barcode: bool,
    pub show_qr: bool,
    pub qr_text: String,
    pub open_cash_drawer: bool,
}

impl From<&StoreProfile> for ReceiptConfig {
    fn from(s: &StoreProfile) -> Self {
        Self {
            paper_width: s.receipt_paper_width.clone(),
            show_logo: s.receipt_show_logo,
            show_cashier: s.receipt_show_cashier,
            show_barcode: s.receipt_show_barcode,
            show_qr: s.receipt_show_qr,
            qr_text: s.receipt_qr_text.clone(),
            open_cash_drawer: s.open_cash_drawer,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BarcodeLabelItem {
    pub product_id: String,
    pub name: String,
    pub sku: String,
    pub barcode: String,
    pub sell_price: i64,
    pub base_unit: String,
    pub rack_location: String,
    pub quantity: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BarcodeLabelConfig {
    #[serde(default)]
    pub store_name: String,
    #[serde(default = "default_true")]
    pub show_store_name: bool,
    #[serde(default = "default_true")]
    pub show_price: bool,
    #[serde(default)]
    pub show_rack: bool,
    #[serde(default = "default_label_cols")]
    pub columns: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupManifest {
    pub app_version: String,
    pub created_at: String,
    pub note: String,
    pub schema_version: i64,
    pub row_counts: BTreeMap<String, i64>,
    pub files: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupInfo {
    pub file_name: String,
    pub file_path: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub note: String,
    pub is_auto: bool,
    pub sha256: Option<String>,
}

// ---------------------------------------------------------------------------
// Phase 2 R&D: Loyalty Points, Smart Reorder PO, DB Optimizer & Diagnostics
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoyaltySettings {
    pub enabled: bool,
    pub earn_per_rp: i64,
    pub point_value_rp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PointTransaction {
    pub id: String,
    pub customer_id: String,
    pub sale_id: Option<String>,
    pub delta: i64,
    pub balance_after: i64,
    pub reason: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReorderSuggestionItem {
    pub product_id: String,
    pub sku: String,
    pub name: String,
    pub base_unit: String,
    pub stock_qty: f64,
    pub min_stock: f64,
    pub suggested_qty: f64,
    pub last_buy_price: i64,
    pub estimated_cost: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupplierReorderGroup {
    pub supplier_id: Option<String>,
    pub supplier_name: String,
    pub supplier_phone: String,
    pub items: Vec<ReorderSuggestionItem>,
    pub total_items: usize,
    pub total_estimated_cost: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbTableCount {
    pub table: String,
    pub rows: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbDiagnostics {
    pub db_path: String,
    pub journal_mode: String,
    pub schema_version: i64,
    pub integrity_status: String,
    pub size_before_bytes: u64,
    pub size_after_bytes: u64,
    pub freelist_before: i64,
    pub freelist_after: i64,
    pub page_size: i64,
    pub page_count: i64,
    pub index_count: i64,
    pub table_counts: Vec<DbTableCount>,
    pub optimized_at: String,
}

fn default_true() -> bool {
    true
}

fn default_unit() -> String {
    "Pcs".to_string()
}

fn default_discount_type() -> DiscountType {
    DiscountType::Amount
}

fn default_refund_cash() -> String {
    "CASH".to_string()
}

fn default_cash_str() -> String {
    "CASH".to_string()
}

fn default_skip() -> DuplicateStrategy {
    DuplicateStrategy::Skip
}

fn default_label_cols() -> u32 {
    3
}

fn deserialize_null_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

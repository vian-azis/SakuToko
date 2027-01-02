export type UserRole = 'OWNER' | 'MANAGER' | 'CASHIER';
export type HppMethod = 'AVERAGE' | 'LAST';
export type SaleStatus = 'COMPLETED' | 'HOLD' | 'VOID' | 'PARTIAL_RETURN' | 'RETURNED';
export type PaymentMethod = 'CASH' | 'TRANSFER' | 'QRIS' | 'DEBT';
export type DiscountType = 'AMOUNT' | 'PERCENT';

export type NavRoute =
  | 'dashboard'
  | 'pos'
  | 'cash'
  | 'products'
  | 'categories'
  | 'inventory'
  | 'excel'
  | 'reports'
  | 'wifi'
  | 'settings';

export type WifiPermission = 'scanner_only' | 'stock_view' | 'stock_opname' | 'mobile_pos';

export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  fuzzy_matched?: boolean;
}

export interface AuthContext {
  user_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  device_id?: string | null;
  permissions: string[];
}

export interface User {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
  phone: string;
  has_pin: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateUserRequest {
  username: string;
  full_name: string;
  role: UserRole;
  password: string;
  pin?: string;
  phone?: string;
}

export interface UpdateUserRequest {
  full_name?: string;
  role?: UserRole;
  phone?: string;
  password?: string;
  pin?: string;
  clear_pin?: boolean;
  is_active?: boolean;
}

export interface LoginPasswordRequest {
  username: string;
  password: string;
}

export interface LoginPinRequest {
  pin: string;
  username?: string;
}

export interface LoginResponse {
  user: User;
  token: string | null;
  context: AuthContext;
}

export interface OnboardingStatus {
  initialized: boolean;
  has_users: boolean;
  onboarding_completed: boolean;
  store_name: string;
  logo_path?: string | null;
  portable_mode: boolean;
  data_dir: string;
}

export interface OnboardingRequest {
  store_name: string;
  tagline?: string;
  address?: string;
  phone?: string;
  owner_name: string;
  owner_username: string;
  owner_password: string;
  owner_pin?: string;
  seed_demo?: boolean;
}

export interface AuditLog {
  id: number;
  user_id: string | null;
  username: string;
  user_role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  details_json: string | null;
  created_at: string;
}

export interface AuditFilter {
  search?: string;
  action?: string;
  user_id?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

export interface StoreProfile {
  id: number;
  name: string;
  tagline: string;
  address: string;
  phone: string;
  npwp: string;
  logo_path: string | null;
  qris_image_path: string | null;
  currency: string;
  tax_enabled: boolean;
  tax_percent: number;
  receipt_header: string;
  receipt_footer: string;
  receipt_paper_width: '58mm' | '80mm' | string;
  receipt_show_logo: boolean;
  receipt_show_cashier: boolean;
  receipt_show_barcode: boolean;
  receipt_show_qr: boolean;
  receipt_qr_text: string;
  qris_text?: string;
  printer_mode: 'browser' | 'escpos' | string;
  printer_name: string;
  open_cash_drawer: boolean;
  auto_backup_enabled: boolean;
  auto_backup_keep: number;
  last_auto_backup_at: string | null;
  hpp_method: HppMethod;
  onboarding_completed: boolean;
  has_demo_data?: boolean;
  invoice_prefix: string;
  purchase_prefix: string;
  return_prefix: string;
  opname_prefix: string;
  updated_at: string;
}

export interface UpdateStoreProfileRequest {
  name?: string;
  tagline?: string;
  address?: string;
  phone?: string;
  npwp?: string;
  logo_path?: string | null;
  qris_image_path?: string | null;
  clear_qris_image?: boolean;
  tax_enabled?: boolean;
  tax_percent?: number;
  receipt_header?: string;
  receipt_footer?: string;
  receipt_paper_width?: '58mm' | '80mm' | string;
  receipt_show_logo?: boolean;
  receipt_show_cashier?: boolean;
  receipt_show_barcode?: boolean;
  receipt_show_qr?: boolean;
  receipt_qr_text?: string;
  qris_text?: string;
  printer_mode?: 'browser' | 'escpos' | string;
  printer_name?: string;
  open_cash_drawer?: boolean;
  auto_backup_enabled?: boolean;
  auto_backup_keep?: number;
  hpp_method?: HppMethod;
  invoice_prefix?: string;
  purchase_prefix?: string;
  return_prefix?: string;
  opname_prefix?: string;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  sort_order: number;
  is_active: boolean;
  product_count: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertCategoryRequest {
  name: string;
  description?: string;
  sort_order?: number;
  is_active?: boolean;
}

export interface Supplier {
  id: string;
  code: string;
  name: string;
  contact_person: string;
  phone: string;
  address: string;
  notes: string;
  total_debt: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UpsertSupplierRequest {
  code?: string;
  name: string;
  contact_person?: string;
  phone?: string;
  address?: string;
  notes?: string;
  is_active?: boolean;
}

export interface Customer {
  id: string;
  code: string;
  name: string;
  phone: string;
  address: string;
  notes: string;
  credit_limit: number;
  total_debt: number;
  points: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerRequest {
  code?: string;
  name: string;
  phone?: string;
  address?: string;
  notes?: string;
  credit_limit?: number;
  is_active?: boolean;
}

export interface ProductUnit {
  id: string;
  product_id: string;
  unit_name: string;
  conversion_factor: number;
  barcode: string | null;
  sell_price: number;
  is_default: boolean;
}

export interface PriceTier {
  id: string;
  product_id: string;
  unit_name: string | null;
  min_qty: number;
  price: number;
  label: string;
}

export interface ProductBundleItem {
  component_product_id: string;
  component_sku: string;
  component_name: string;
  component_base_unit: string;
  component_stock_qty: number;
  component_buy_price_avg: number;
  qty: number;
}

export interface UpsertBundleComponentInput {
  component_product_id: string;
  qty: number;
}

export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string | null;
  category_name: string | null;
  base_unit: string;
  buy_price_avg: number;
  buy_price_last: number;
  sell_price: number;
  stock_qty: number;
  min_stock: number;
  rack_location: string;
  description: string;
  image_path: string | null;
  thumb_path: string | null;
  expired_date: string | null;
  is_bundle?: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductDetail extends Product {
  units: ProductUnit[];
  price_tiers: PriceTier[];
  bundle_items?: ProductBundleItem[];
}

export interface BarcodeLookupResult {
  product: ProductDetail;
  matched_unit: ProductUnit | null;
}

export interface ProductFilter {
  search?: string;
  category_id?: string;
  low_stock_only?: boolean;
  expiring_within_days?: number;
  include_inactive?: boolean;
  sort_by?: string;
  page?: number;
  page_size?: number;
}

export interface UpsertProductUnitInput {
  unit_name: string;
  conversion_factor: number;
  barcode?: string | null;
  sell_price: number;
  is_default?: boolean;
}

export interface UpsertPriceTierInput {
  unit_name?: string | null;
  min_qty: number;
  price: number;
  label?: string;
}

export interface UpsertProductRequest {
  sku?: string;
  barcode?: string | null;
  name: string;
  category_id?: string | null;
  base_unit: string;
  buy_price_avg?: number;
  buy_price_last?: number;
  sell_price: number;
  stock_qty?: number;
  min_stock?: number;
  rack_location?: string;
  description?: string;
  image_path?: string | null;
  thumb_path?: string | null;
  expired_date?: string | null;
  is_bundle?: boolean;
  is_active?: boolean;
  units?: UpsertProductUnitInput[];
  price_tiers?: UpsertPriceTierInput[];
  bundle_items?: UpsertBundleComponentInput[];
}

export interface CashierShift {
  id: string;
  user_id: string;
  user_name: string;
  status: 'OPEN' | 'CLOSED' | string;
  opening_cash: number;
  expected_cash: number | null;
  closing_cash: number | null;
  discrepancy: number | null;
  total_sales_count: number;
  total_sales_amount: number;
  total_cash_sales: number;
  total_non_cash_sales: number;
  total_debt_sales: number;
  total_returns_amount: number;
  total_cash_in: number;
  total_cash_out: number;
  notes: string;
  opened_at: string;
  closed_at: string | null;
}

export interface OpenShiftRequest {
  opening_cash: number;
  notes?: string;
}

export interface CloseShiftRequest {
  closing_cash: number;
  notes?: string;
}

export interface Sale {
  id: string;
  invoice_no: string;
  shift_id: string | null;
  user_id: string;
  user_name: string;
  customer_id: string | null;
  customer_name: string;
  status: SaleStatus | string;
  subtotal: number;
  item_discount_total: number;
  cart_discount_type: DiscountType | string;
  cart_discount_value: number;
  cart_discount_amount: number;
  tax_percent: number;
  tax_amount: number;
  grand_total: number;
  hpp_total: number;
  paid_total: number;
  debt_amount: number;
  change_amount: number;
  returned_amount: number;
  points_earned?: number;
  points_redeemed?: number;
  points_discount_amount?: number;
  due_date: string | null;
  hold_label: string | null;
  notes: string;
  void_reason: string | null;
  voided_by: string | null;
  voided_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
  id: string;
  sale_id: string;
  product_id: string;
  product_sku: string;
  product_name: string;
  unit_name: string;
  conversion_factor: number;
  qty: number;
  base_qty: number;
  unit_price: number;
  unit_cost_snapshot: number;
  tier_applied: string | null;
  discount_amount: number;
  line_total: number;
  returned_qty: number;
  notes: string;
}

export interface SalePayment {
  id: string;
  sale_id: string;
  method: PaymentMethod | string;
  amount: number;
  reference: string;
  bank_account_id?: string | null;
  bank_account_label?: string;
  created_at: string;
}

export interface StoreBankAccount {
  id: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  notes: string;
  is_default: boolean;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertBankAccountRequest {
  bank_name: string;
  account_number: string;
  account_holder: string;
  notes?: string;
  is_default?: boolean;
  is_active?: boolean;
  sort_order?: number;
}

export interface DisplayPaymentInfo {
  store_name: string;
  store_tagline: string;
  logo_path: string | null;
  qris_image_path: string | null;
  qris_text?: string;
  receipt_qr_text: string;
  bank_accounts: StoreBankAccount[];
}

export interface SaleDetail {
  sale: Sale;
  items: SaleItem[];
  payments: SalePayment[];
}

export interface CheckoutItemInput {
  product_id: string;
  unit_name?: string;
  qty: number;
  unit_price?: number;
  discount_amount?: number;
  notes?: string;
}

export interface CheckoutPaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string;
  bank_account_id?: string | null;
}

export interface CheckoutRequest {
  items: CheckoutItemInput[];
  payments: CheckoutPaymentInput[];
  customer_id?: string | null;
  cart_discount_type?: DiscountType;
  cart_discount_value?: number;
  apply_tax?: boolean;
  tax_percent?: number;
  redeem_points?: number;
  due_date?: string | null;
  hold_sale_id?: string | null;
  notes?: string;
  supervisor_pin?: string;
}

export interface HoldSaleRequest {
  items: CheckoutItemInput[];
  customer_id?: string | null;
  hold_label?: string;
  cart_discount_type?: DiscountType;
  cart_discount_value?: number;
  notes?: string;
}

export interface VoidSaleRequest {
  reason: string;
  supervisor_pin?: string;
}

export interface SaleFilter {
  search?: string;
  status?: string;
  customer_id?: string;
  user_id?: string;
  shift_id?: string;
  date_from?: string;
  date_to?: string;
  debt_only?: boolean;
  page?: number;
  page_size?: number;
}

export interface SaleReturn {
  id: string;
  return_no: string;
  sale_id: string;
  invoice_no: string;
  user_id: string;
  user_name: string;
  approved_by: string;
  refund_method: string;
  total_refund: number;
  reason: string;
  shift_id: string | null;
  created_at: string;
}

export interface SaleReturnItem {
  id: string;
  return_id: string;
  sale_item_id: string;
  product_id: string;
  product_name: string;
  unit_name: string;
  conversion_factor: number;
  qty: number;
  base_qty: number;
  unit_price: number;
  unit_cost_snapshot: number;
  refund_amount: number;
  restock: boolean;
}

export interface SaleReturnDetail {
  sale_return: SaleReturn;
  items: SaleReturnItem[];
}

export interface SaleReturnItemInput {
  sale_item_id: string;
  qty: number;
  restock?: boolean;
}

export interface CreateSaleReturnRequest {
  sale_id: string;
  items: SaleReturnItemInput[];
  refund_method: 'CASH' | 'TRANSFER' | 'DEBT_REDUCE';
  reason: string;
  supervisor_pin?: string;
}

export interface Purchase {
  id: string;
  purchase_no: string;
  supplier_id: string | null;
  supplier_name: string;
  user_id: string;
  user_name: string;
  invoice_ref: string;
  status: string;
  hpp_method: string;
  payment_method: string;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  grand_total: number;
  paid_amount: number;
  debt_amount: number;
  due_date: string | null;
  notes: string;
  created_at: string;
}

export interface PurchaseItem {
  id: string;
  purchase_id: string;
  product_id: string;
  product_name: string;
  unit_name: string;
  conversion_factor: number;
  qty: number;
  base_qty: number;
  unit_cost: number;
  base_unit_cost: number;
  line_total: number;
  expired_date: string | null;
}

export interface PurchaseDetail {
  purchase: Purchase;
  items: PurchaseItem[];
}

export interface PurchaseListSummary {
  total_amount?: number;
  total_paid?: number;
  total_debt?: number;
}

export type PurchaseListResult = PagedResult<Purchase> & {
  total_amount?: number;
  total_paid?: number;
  total_debt?: number;
  summary?: PurchaseListSummary;
};

export interface PurchaseItemInput {
  product_id: string;
  unit_name?: string;
  qty: number;
  unit_cost: number;
  expired_date?: string | null;
}

export interface CreatePurchaseRequest {
  supplier_id?: string | null;
  invoice_ref?: string;
  hpp_method?: HppMethod;
  payment_method: 'CASH' | 'TRANSFER' | 'DEBT';
  discount_amount?: number;
  tax_amount?: number;
  paid_amount?: number;
  due_date?: string | null;
  notes?: string;
  items: PurchaseItemInput[];
}

export type StockMovementType =
  | 'OPENING'
  | 'SALE'
  | 'SALE_VOID'
  | 'SALE_RETURN'
  | 'PURCHASE'
  | 'PURCHASE_VOID'
  | 'OPNAME'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'IMPORT';

export interface StockMovement {
  id: number;
  product_id: string;
  product_sku: string;
  product_name: string;
  base_unit: string;
  movement_type: StockMovementType | string;
  qty_before: number;
  qty_delta: number;
  qty_after: number;
  unit_cost: number;
  reference_type: string | null;
  reference_id: string | null;
  reference_no: string | null;
  notes: string;
  user_id: string | null;
  user_name: string;
  created_at: string;
}

export interface StockMovementFilter {
  product_id?: string;
  movement_type?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

export interface ManualStockAdjustRequest {
  product_id: string;
  qty_delta: number;
  notes: string;
  unit_cost?: number;
}

export interface StockOpname {
  id: string;
  opname_no: string;
  status: 'DRAFT' | 'FINALIZED' | 'CANCELLED' | string;
  title: string;
  notes: string;
  user_id: string;
  user_name: string;
  finalized_by: string | null;
  total_items: number;
  total_diff_qty: number;
  total_diff_value: number;
  created_at: string;
  finalized_at: string | null;
}

export interface StockOpnameItem {
  id: string;
  opname_id: string;
  product_id: string;
  product_sku: string;
  product_name: string;
  base_unit: string;
  system_qty: number;
  counted_qty: number;
  diff_qty: number;
  unit_cost: number;
  diff_value: number;
  notes: string;
  updated_at: string;
  updated_by: string;
}

export interface StockOpnameDetail {
  opname: StockOpname;
  items: StockOpnameItem[];
}

export interface CreateOpnameRequest {
  title: string;
  notes?: string;
}

export interface UpsertOpnameCountRequest {
  product_id: string;
  counted_qty: number;
  notes?: string;
}

export interface DebtPayment {
  id: string;
  receipt_no: string;
  party_type: 'CUSTOMER' | 'SUPPLIER' | string;
  party_id: string;
  party_name: string;
  sale_id: string | null;
  purchase_id: string | null;
  method: string;
  amount: number;
  balance_before: number;
  balance_after: number;
  notes: string;
  user_id: string;
  user_name: string;
  shift_id: string | null;
  created_at: string;
}

export interface CreateDebtPaymentRequest {
  party_type: 'CUSTOMER' | 'SUPPLIER';
  party_id: string;
  sale_id?: string | null;
  purchase_id?: string | null;
  method: 'CASH' | 'TRANSFER' | 'QRIS';
  amount: number;
  notes?: string;
}

export interface CashEntry {
  id: string;
  entry_type: 'EXPENSE' | 'INCOME' | string;
  category: string;
  amount: number;
  payment_method: string;
  description: string;
  entry_date: string;
  shift_id: string | null;
  user_id: string;
  user_name: string;
  created_at: string;
}

export interface CreateCashEntryRequest {
  entry_type: 'EXPENSE' | 'INCOME';
  category: string;
  amount: number;
  payment_method: 'CASH' | 'TRANSFER' | 'QRIS';
  description?: string;
  entry_date?: string;
}

export interface CashEntryFilter {
  entry_type?: string;
  category?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

export interface CashListSummary {
  total_in?: number;
  total_out?: number;
  net?: number;
}

export type CashListResult = PagedResult<CashEntry> & {
  total_in?: number;
  total_out?: number;
  net?: number;
  summary?: CashListSummary;
};

export interface ReportFilter {
  date_from?: string;
  date_to?: string;
  category_id?: string;
  customer_id?: string;
  supplier_id?: string;
  status?: string;
}

export interface DailyRevenuePoint {
  date: string;
  revenue: number;
  hpp: number;
  gross_profit: number;
  transactions: number;
}

export interface TopProductRow {
  product_id: string;
  product_sku: string;
  product_name: string;
  base_unit: string;
  qty_sold: number;
  revenue: number;
  gross_profit: number;
}

export interface SlowMovingRow {
  product_id: string;
  product_sku: string;
  product_name: string;
  base_unit: string;
  stock_qty: number;
  stock_value: number;
  last_sold_at: string | null;
}

export interface LowStockAlertRow {
  product_id: string;
  product_sku: string;
  product_name: string;
  base_unit: string;
  stock_qty: number;
  min_stock: number;
  rack_location: string;
}

export interface ExpiryAlertRow {
  product_id: string;
  product_sku: string;
  product_name: string;
  stock_qty: number;
  base_unit: string;
  expired_date: string;
  days_left: number;
}

export interface DueDebtRow {
  party_type: 'CUSTOMER' | 'SUPPLIER' | string;
  party_id: string;
  party_name: string;
  doc_id: string;
  doc_no: string;
  debt_amount: number;
  due_date: string | null;
  overdue: boolean;
}

export type ColorThemeId = 'sage' | 'rose' | 'ocean' | 'clay' | 'plum';

export interface PaymentMethodSummary {
  method: string;
  amount: number;
  count: number;
}

export interface CashierPerformanceRow {
  user_id: string;
  user_name: string;
  transactions: number;
  revenue: number;
  avg_basket: number;
}

export interface HourlySalesPoint {
  hour: number;
  transactions: number;
  revenue: number;
}

export interface HeldOrderBrief {
  id: string;
  invoice_no: string;
  customer_name: string;
  user_name: string;
  grand_total: number;
  notes: string;
  created_at: string;
}

export interface DashboardSummary {
  period_from: string;
  period_to: string;
  revenue_total: number;
  transactions_count: number;
  avg_basket: number;
  gross_profit: number;
  expenses_total: number;
  net_profit: number;
  active_products: number;
  low_stock_count: number;
  expiring_count: number;
  customer_debt_total: number;
  supplier_debt_total: number;
  held_orders_count: number;
  daily_series: DailyRevenuePoint[];
  top_products: TopProductRow[];
  slow_moving: SlowMovingRow[];
  low_stock_alerts: LowStockAlertRow[];
  expiry_alerts: ExpiryAlertRow[];
  due_debts: DueDebtRow[];
  prev_revenue_total?: number;
  prev_transactions_count?: number;
  revenue_change_pct?: number | null;
  payment_breakdown?: PaymentMethodSummary[];
  cashier_performance?: CashierPerformanceRow[];
  hourly_distribution?: HourlySalesPoint[];
  recent_held_orders?: HeldOrderBrief[];
}

export interface CategoryAmountRow {
  category: string;
  amount: number;
}

export interface ProfitLossReport {
  period_from: string;
  period_to: string;
  gross_sales: number;
  item_discounts: number;
  cart_discounts: number;
  returns_total: number;
  net_sales: number;
  tax_collected: number;
  hpp_total: number;
  gross_profit: number;
  other_income: number;
  operating_expenses: number;
  expense_breakdown: CategoryAmountRow[];
  net_profit: number;
  gross_margin_percent: number;
  net_margin_percent: number;
  transactions_count: number;
  daily_series: DailyRevenuePoint[];
}

export interface InventoryValuationReport {
  total_sku: number;
  total_units: number;
  total_cost_value: number;
  total_sell_value: number;
  potential_profit: number;
  low_stock_count: number;
  out_of_stock_count: number;
  slow_moving: SlowMovingRow[];
}

export interface DebtSummaryReport {
  customer_debt_total: number;
  supplier_debt_total: number;
  overdue_receivables: number;
  overdue_payables: number;
  customer_rows: DueDebtRow[];
  supplier_rows: DueDebtRow[];
}

export interface SalesSummaryReport {
  period_from: string;
  period_to: string;
  transactions_count: number;
  gross_sales: number;
  discounts_total: number;
  tax_total: number;
  returns_total: number;
  net_sales: number;
  cash_total: number;
  transfer_total: number;
  qris_total: number;
  debt_total: number;
  gross_profit: number;
  items: Sale[];
}

export type TemplateKind = 'products' | 'categories_suppliers' | 'customers' | 'stock_opname';
export type DuplicateStrategy = 'skip' | 'update';
export type ExportKind =
  | 'products'
  | 'sales_summary'
  | 'sales_detail'
  | 'purchases'
  | 'stock_ledger'
  | 'debts'
  | 'profit_loss'
  | 'shifts'
  | 'expenses';

export interface ImportRowError {
  row: number;
  column: string;
  message: string;
}

export interface ImportPreviewRow {
  row: number;
  data: Record<string, unknown>;
  is_valid: boolean;
  is_duplicate: boolean;
  errors: string[];
}

export interface ImportPreview {
  kind: TemplateKind;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  duplicate_rows: number;
  missing_categories: string[];
  errors: ImportRowError[];
  rows: ImportPreviewRow[];
  warnings: string[];
}

export interface ImportCommitRequest {
  kind: TemplateKind;
  rows: Record<string, unknown>[];
  duplicate_strategy: DuplicateStrategy;
  auto_create_categories: boolean;
  note?: string;
}

export interface ImportCommitResult {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  categories_created: number;
  errors: ImportRowError[];
}

export interface MediaSaveResult {
  relative_path: string;
  thumb_path: string | null;
  sha256: string;
  original_bytes: number;
  compressed_bytes: number;
  thumb_bytes: number;
  saved_percent: number;
  width: number;
  height: number;
  deduplicated: boolean;
}

export interface StorageStats {
  db_bytes: number;
  wal_bytes: number;
  media_files: number;
  media_bytes: number;
  backup_files: number;
  backup_bytes: number;
  data_dir: string;
  portable_mode: boolean;
}

export interface BarcodeLabelItem {
  product_id: string;
  name: string;
  sku: string;
  barcode: string;
  sell_price: number;
  base_unit: string;
  rack_location: string;
  quantity: number;
}

export interface BarcodeLabelConfig {
  store_name?: string;
  show_store_name?: boolean;
  show_price?: boolean;
  show_rack?: boolean;
  columns?: number;
}

export interface BackupManifest {
  app_version: string;
  created_at: string;
  note: string;
  schema_version: number;
  row_counts: Record<string, number>;
  files: Record<string, string>;
}

export interface BackupInfo {
  file_name: string;
  file_path: string;
  size_bytes: number;
  created_at: string;
  note: string;
  is_auto: boolean;
  sha256: string | null;
}

export interface PairedDevice {
  id: string;
  device_name: string;
  role: UserRole;
  permissions: string[];
  approved: boolean;
  ip_address: string;
  user_agent: string;
  scan_count: number;
  paired_by: string | null;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  online?: boolean;
}

export interface WifiServerStatus {
  running: boolean;
  host?: string;
  port: number;
  local_port?: number;
  lan_ips: string[];
  primary_ip?: string;
  url?: string;
  bind_addr?: string;
  connected_clients: number;
  connected_ws_clients?: number;
  active_devices?: number;
  paired_device_count?: number;
  uptime_secs?: number;
  is_loopback_only?: boolean;
  lan_enabled?: boolean;
}

export interface WifiFirewallResult {
  ok: boolean;
  message?: string;
}

export interface PairingCodeResponse {
  url: string;
  qr_svg: string;
  pairing_code: string;
  expires_at: string;
  lan_ips: string[];
  role?: UserRole;
  permissions?: string[];
}

export interface PairExchangeResponse {
  token: string;
  device: PairedDevice;
  store_name?: string;
  store_logo_path?: string | null;
}

export interface MobileMeResponse {
  ok: boolean;
  device: PairedDevice;
  staff_user?: User | null;
  store_name?: string;
  store_logo_path?: string | null;
  server_time?: string;
}

export interface LoyaltySettings {
  enabled: boolean;
  earn_per_rp: number;
  point_value_rp: number;
}

export interface PointTransaction {
  id: number;
  customer_id: string;
  sale_id: string | null;
  delta: number;
  balance_after: number;
  reason: string;
  created_at: string;
}

export interface ReorderSuggestionItem {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  min_stock: number;
  suggested_qty: number;
  last_buy_price: number;
  estimated_cost: number;
}

export interface SupplierReorderGroup {
  supplier_id: string | null;
  supplier_name: string;
  supplier_phone: string;
  items: ReorderSuggestionItem[];
  total_items: number;
  total_estimated_cost: number;
}

export interface DbTableCount {
  table: string;
  rows: number;
}

export interface DbDiagnostics {
  db_path: string;
  journal_mode: string;
  schema_version: number;
  integrity_status: string;
  size_before_bytes: number;
  size_after_bytes: number;
  freelist_before: number;
  freelist_after: number;
  page_size: number;
  page_count: number;
  index_count: number;
  table_counts: DbTableCount[];
  optimized_at: string;
}

export interface BackupHealth {
  latest_file_name: string | null;
  latest_created_at: string | null;
  age_hours: number | null;
  total_backups: number;
  total_bytes: number;
  needs_backup: boolean;
}

export interface WhatsappMessageResponse {
  text: string;
  phone: string;
  wa_url: string;
}

export interface DisplayInfoResponse {
  display_token: string;
  url: string;
  qr_svg: string;
  lan_ips: string[];
}

export interface RawPrinterActionResult {
  ok: boolean;
  bytes_len?: number;
  printer_name?: string;
  message?: string;
  blob?: Blob;
}

export interface WifiDiagnostics {
  server_running: boolean;
  host: string;
  port: number;
  primary_ip: string;
  lan_ips: string[];
  url: string;
  web_dist_ready: boolean;
  connected_ws_clients: number;
  active_devices: number;
  remote_print_available: boolean;
  printer_name: string;
  startup_notice: string | null;
  firewall_ps_command: string;
  is_loopback_only: boolean;
}

export interface MobileStaffPinResponse {
  token: string;
  user: User;
  device_id: string;
  permissions: string[];
}

export interface RemotePrintResult {
  sent: boolean;
  bytes_written: number;
  printer_name: string;
  message: string;
}

export interface RealtimeEvent {
  event:
    | 'barcode_scanned'
    | 'sale_created'
    | 'stock_updated'
    | 'held_sales_updated'
    | 'mobile_staff_switched'
    | 'opname_submitted'
    | 'device_paired'
    | 'device_revoked'
    | 'display_cart_updated'
    | 'ping'
    | string;
  barcode?: string;
  device_name?: string;
  device_id?: string;
  device?: PairedDevice;
  user_name?: string;
  customer_name?: string;
  grand_total?: number;
  notes?: string;
  action?: string;
  mode?: string;
  sale_id?: string;
  invoice_no?: string;
  product_id?: string;
  opname_id?: string;
  counted_qty?: number;
  snapshot?: unknown;
  ts?: string;
  [key: string]: unknown;
}

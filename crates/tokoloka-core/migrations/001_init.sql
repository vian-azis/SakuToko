-- TokoLoka Core Schema v1
-- Uses UTC ISO-8601 timestamps (TEXT), Rupiah integer amounts (INTEGER),
-- and floating-point quantities (REAL) to support kg/liter/gram retail sales.

CREATE TABLE IF NOT EXISTS store_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL DEFAULT 'Toko Saya',
    tagline TEXT NOT NULL DEFAULT 'Belanja Hemat & Lengkap',
    address TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    npwp TEXT NOT NULL DEFAULT '',
    logo_path TEXT,
    currency TEXT NOT NULL DEFAULT 'IDR',
    tax_enabled INTEGER NOT NULL DEFAULT 0 CHECK (tax_enabled IN (0, 1)),
    tax_percent REAL NOT NULL DEFAULT 0 CHECK (tax_percent >= 0 AND tax_percent <= 100),
    receipt_header TEXT NOT NULL DEFAULT '',
    receipt_footer TEXT NOT NULL DEFAULT 'Terima kasih telah berbelanja!',
    receipt_paper_width TEXT NOT NULL DEFAULT '58mm' CHECK (receipt_paper_width IN ('58mm', '80mm')),
    receipt_show_logo INTEGER NOT NULL DEFAULT 1 CHECK (receipt_show_logo IN (0, 1)),
    receipt_show_cashier INTEGER NOT NULL DEFAULT 1 CHECK (receipt_show_cashier IN (0, 1)),
    receipt_show_barcode INTEGER NOT NULL DEFAULT 0 CHECK (receipt_show_barcode IN (0, 1)),
    receipt_show_qr INTEGER NOT NULL DEFAULT 1 CHECK (receipt_show_qr IN (0, 1)),
    receipt_qr_text TEXT NOT NULL DEFAULT '',
    printer_mode TEXT NOT NULL DEFAULT 'browser' CHECK (printer_mode IN ('browser', 'escpos')),
    printer_name TEXT NOT NULL DEFAULT '',
    open_cash_drawer INTEGER NOT NULL DEFAULT 0 CHECK (open_cash_drawer IN (0, 1)),
    auto_backup_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_backup_enabled IN (0, 1)),
    auto_backup_keep INTEGER NOT NULL DEFAULT 14 CHECK (auto_backup_keep >= 1 AND auto_backup_keep <= 365),
    last_auto_backup_at TEXT,
    hpp_method TEXT NOT NULL DEFAULT 'AVERAGE' CHECK (hpp_method IN ('AVERAGE', 'LAST')),
    onboarding_completed INTEGER NOT NULL DEFAULT 0 CHECK (onboarding_completed IN (0, 1)),
    invoice_prefix TEXT NOT NULL DEFAULT 'INV',
    purchase_prefix TEXT NOT NULL DEFAULT 'PO',
    return_prefix TEXT NOT NULL DEFAULT 'RET',
    opname_prefix TEXT NOT NULL DEFAULT 'OPN',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT OR IGNORE INTO store_profile (id) VALUES (1);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER')),
    password_hash TEXT NOT NULL,
    pin_hash TEXT,
    phone TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    username TEXT NOT NULL,
    user_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    summary TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'Log audit bersifat permanen dan tidak dapat diubah');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'Log audit bersifat permanen dan tidak dapat dihapus');
END;

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    contact_person TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    total_debt INTEGER NOT NULL DEFAULT 0 CHECK (total_debt >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    credit_limit INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
    total_debt INTEGER NOT NULL DEFAULT 0 CHECK (total_debt >= 0),
    points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    sku TEXT NOT NULL UNIQUE,
    barcode TEXT,
    name TEXT NOT NULL,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    base_unit TEXT NOT NULL DEFAULT 'Pcs',
    buy_price_avg INTEGER NOT NULL DEFAULT 0 CHECK (buy_price_avg >= 0),
    buy_price_last INTEGER NOT NULL DEFAULT 0 CHECK (buy_price_last >= 0),
    sell_price INTEGER NOT NULL DEFAULT 0 CHECK (sell_price >= 0),
    stock_qty REAL NOT NULL DEFAULT 0,
    min_stock REAL NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
    rack_location TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    image_path TEXT,
    thumb_path TEXT,
    expired_date TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS product_units (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    unit_name TEXT NOT NULL,
    conversion_factor REAL NOT NULL CHECK (conversion_factor > 0),
    barcode TEXT,
    sell_price INTEGER NOT NULL CHECK (sell_price >= 0),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    UNIQUE(product_id, unit_name)
);

CREATE TABLE IF NOT EXISTS price_tiers (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    unit_name TEXT,
    min_qty REAL NOT NULL CHECK (min_qty > 0),
    price INTEGER NOT NULL CHECK (price >= 0),
    label TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS cashier_shifts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
    opening_cash INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
    expected_cash INTEGER,
    closing_cash INTEGER,
    discrepancy INTEGER,
    total_sales_count INTEGER NOT NULL DEFAULT 0,
    total_sales_amount INTEGER NOT NULL DEFAULT 0,
    total_cash_sales INTEGER NOT NULL DEFAULT 0,
    total_non_cash_sales INTEGER NOT NULL DEFAULT 0,
    total_debt_sales INTEGER NOT NULL DEFAULT 0,
    total_returns_amount INTEGER NOT NULL DEFAULT 0,
    total_cash_in INTEGER NOT NULL DEFAULT 0,
    total_cash_out INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    closed_at TEXT
);

CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY,
    invoice_no TEXT NOT NULL UNIQUE,
    shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE SET NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL DEFAULT 'Pelanggan Umum',
    status TEXT NOT NULL CHECK (status IN ('COMPLETED', 'HOLD', 'VOID', 'PARTIAL_RETURN', 'RETURNED')),
    subtotal INTEGER NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
    item_discount_total INTEGER NOT NULL DEFAULT 0 CHECK (item_discount_total >= 0),
    cart_discount_type TEXT NOT NULL DEFAULT 'AMOUNT' CHECK (cart_discount_type IN ('AMOUNT', 'PERCENT')),
    cart_discount_value REAL NOT NULL DEFAULT 0 CHECK (cart_discount_value >= 0),
    cart_discount_amount INTEGER NOT NULL DEFAULT 0 CHECK (cart_discount_amount >= 0),
    tax_percent REAL NOT NULL DEFAULT 0 CHECK (tax_percent >= 0),
    tax_amount INTEGER NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    grand_total INTEGER NOT NULL DEFAULT 0 CHECK (grand_total >= 0),
    hpp_total INTEGER NOT NULL DEFAULT 0 CHECK (hpp_total >= 0),
    paid_total INTEGER NOT NULL DEFAULT 0 CHECK (paid_total >= 0),
    debt_amount INTEGER NOT NULL DEFAULT 0 CHECK (debt_amount >= 0),
    change_amount INTEGER NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
    returned_amount INTEGER NOT NULL DEFAULT 0 CHECK (returned_amount >= 0),
    due_date TEXT,
    hold_label TEXT,
    notes TEXT NOT NULL DEFAULT '',
    void_reason TEXT,
    voided_by TEXT,
    voided_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sale_items (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    product_sku TEXT NOT NULL,
    product_name TEXT NOT NULL,
    unit_name TEXT NOT NULL,
    conversion_factor REAL NOT NULL DEFAULT 1 CHECK (conversion_factor > 0),
    qty REAL NOT NULL CHECK (qty > 0),
    base_qty REAL NOT NULL CHECK (base_qty > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    unit_cost_snapshot INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_snapshot >= 0),
    tier_applied TEXT,
    discount_amount INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    line_total INTEGER NOT NULL DEFAULT 0 CHECK (line_total >= 0),
    returned_qty REAL NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sale_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('CASH', 'TRANSFER', 'QRIS', 'DEBT')),
    amount INTEGER NOT NULL CHECK (amount >= 0),
    reference TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sale_returns (
    id TEXT PRIMARY KEY,
    return_no TEXT NOT NULL UNIQUE,
    sale_id TEXT NOT NULL REFERENCES sales(id),
    invoice_no TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    refund_method TEXT NOT NULL CHECK (refund_method IN ('CASH', 'TRANSFER', 'DEBT_REDUCE')),
    total_refund INTEGER NOT NULL DEFAULT 0 CHECK (total_refund >= 0),
    reason TEXT NOT NULL DEFAULT '',
    shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sale_return_items (
    id TEXT PRIMARY KEY,
    return_id TEXT NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
    sale_item_id TEXT NOT NULL REFERENCES sale_items(id),
    product_id TEXT NOT NULL REFERENCES products(id),
    product_name TEXT NOT NULL,
    unit_name TEXT NOT NULL,
    conversion_factor REAL NOT NULL DEFAULT 1,
    qty REAL NOT NULL CHECK (qty > 0),
    base_qty REAL NOT NULL CHECK (base_qty > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    unit_cost_snapshot INTEGER NOT NULL DEFAULT 0,
    refund_amount INTEGER NOT NULL CHECK (refund_amount >= 0),
    restock INTEGER NOT NULL DEFAULT 1 CHECK (restock IN (0, 1))
);

CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    purchase_no TEXT NOT NULL UNIQUE,
    supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    invoice_ref TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'VOID')),
    hpp_method TEXT NOT NULL DEFAULT 'AVERAGE' CHECK (hpp_method IN ('AVERAGE', 'LAST')),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'TRANSFER', 'DEBT')),
    subtotal INTEGER NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
    discount_amount INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_amount INTEGER NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    grand_total INTEGER NOT NULL DEFAULT 0 CHECK (grand_total >= 0),
    paid_amount INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
    debt_amount INTEGER NOT NULL DEFAULT 0 CHECK (debt_amount >= 0),
    due_date TEXT,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS purchase_items (
    id TEXT PRIMARY KEY,
    purchase_id TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    product_name TEXT NOT NULL,
    unit_name TEXT NOT NULL,
    conversion_factor REAL NOT NULL DEFAULT 1 CHECK (conversion_factor > 0),
    qty REAL NOT NULL CHECK (qty > 0),
    base_qty REAL NOT NULL CHECK (base_qty > 0),
    unit_cost INTEGER NOT NULL CHECK (unit_cost >= 0),
    base_unit_cost INTEGER NOT NULL CHECK (base_unit_cost >= 0),
    line_total INTEGER NOT NULL CHECK (line_total >= 0),
    expired_date TEXT
);

CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id TEXT NOT NULL REFERENCES products(id),
    movement_type TEXT NOT NULL CHECK (movement_type IN (
        'OPENING', 'SALE', 'SALE_VOID', 'SALE_RETURN',
        'PURCHASE', 'PURCHASE_VOID', 'OPNAME',
        'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'IMPORT'
    )),
    qty_before REAL NOT NULL,
    qty_delta REAL NOT NULL,
    qty_after REAL NOT NULL,
    unit_cost INTEGER NOT NULL DEFAULT 0,
    reference_type TEXT,
    reference_id TEXT,
    reference_no TEXT,
    notes TEXT NOT NULL DEFAULT '',
    user_id TEXT,
    user_name TEXT NOT NULL DEFAULT 'Sistem',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN
    SELECT RAISE(ABORT, 'Kartu stok bersifat permanen dan tidak dapat diubah');
END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN
    SELECT RAISE(ABORT, 'Kartu stok bersifat permanen dan tidak dapat dihapus');
END;

CREATE TABLE IF NOT EXISTS stock_opnames (
    id TEXT PRIMARY KEY,
    opname_no TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'FINALIZED', 'CANCELLED')),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL REFERENCES users(id),
    user_name TEXT NOT NULL,
    finalized_by TEXT,
    total_items INTEGER NOT NULL DEFAULT 0,
    total_diff_qty REAL NOT NULL DEFAULT 0,
    total_diff_value INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    finalized_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_opname_items (
    id TEXT PRIMARY KEY,
    opname_id TEXT NOT NULL REFERENCES stock_opnames(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    product_sku TEXT NOT NULL,
    product_name TEXT NOT NULL,
    base_unit TEXT NOT NULL,
    system_qty REAL NOT NULL,
    counted_qty REAL NOT NULL,
    diff_qty REAL NOT NULL,
    unit_cost INTEGER NOT NULL DEFAULT 0,
    diff_value INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_by TEXT NOT NULL DEFAULT 'Sistem',
    UNIQUE(opname_id, product_id)
);

CREATE TABLE IF NOT EXISTS debt_payments (
    id TEXT PRIMARY KEY,
    receipt_no TEXT NOT NULL UNIQUE,
    party_type TEXT NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER')),
    party_id TEXT NOT NULL,
    party_name TEXT NOT NULL,
    sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
    purchase_id TEXT REFERENCES purchases(id) ON DELETE SET NULL,
    method TEXT NOT NULL CHECK (method IN ('CASH', 'TRANSFER', 'QRIS')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    balance_before INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS cash_entries (
    id TEXT PRIMARY KEY,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('EXPENSE', 'INCOME')),
    category TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH', 'TRANSFER', 'QRIS')),
    description TEXT NOT NULL DEFAULT '',
    entry_date TEXT NOT NULL,
    shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE SET NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS doc_sequences (
    seq_key TEXT PRIMARY KEY,
    last_val INTEGER NOT NULL DEFAULT 0
);

-- SakuToko Performance & Covering Indexes (Migration v5)
-- Idempotent migration adding missing composite, covering, and partial indexes
-- for hot filters, sorts, batched lookups, reports, and mobile WiFi auth.

-- 1. Products: hot listing sorts, category filters, low-stock non-bundle, SKU & barcode lookups
CREATE INDEX IF NOT EXISTS idx_products_active_created
    ON products(is_active, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_products_category_active_created
    ON products(category_id, is_active, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_products_active_updated
    ON products(is_active, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_products_active_price
    ON products(is_active, sell_price ASC, name ASC);

CREATE INDEX IF NOT EXISTS idx_products_active_stock
    ON products(is_active, stock_qty ASC, name ASC);

CREATE INDEX IF NOT EXISTS idx_products_low_stock_nonbundle
    ON products(stock_qty, min_stock, name)
    WHERE is_active = 1 AND is_bundle = 0 AND stock_qty <= min_stock;

CREATE INDEX IF NOT EXISTS idx_products_sku_upper
    ON products(UPPER(sku));

CREATE INDEX IF NOT EXISTS idx_product_units_product_sort
    ON product_units(product_id, conversion_factor ASC, unit_name ASC);

-- 2. Sales, Sale Items, Payments, and Returns
CREATE INDEX IF NOT EXISTS idx_sales_status_created
    ON sales(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_customer_debt
    ON sales(customer_id, debt_amount)
    WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0;

CREATE INDEX IF NOT EXISTS idx_sales_user_created
    ON sales(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_shift_created
    ON sales(shift_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sale_items_sale_product
    ON sale_items(sale_id, product_id);

CREATE INDEX IF NOT EXISTS idx_sale_payments_sale_method
    ON sale_payments(sale_id, method, amount);

CREATE INDEX IF NOT EXISTS idx_sale_return_items_return
    ON sale_return_items(return_id);

CREATE INDEX IF NOT EXISTS idx_sale_return_items_sale_item
    ON sale_return_items(sale_item_id);

-- 3. Purchases & Reorder lookups
CREATE INDEX IF NOT EXISTS idx_purchases_status_created
    ON purchases(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchases_supplier_debt
    ON purchases(supplier_id, debt_amount)
    WHERE status = 'RECEIVED' AND debt_amount > 0;

CREATE INDEX IF NOT EXISTS idx_purchase_items_product_purchase
    ON purchase_items(product_id, purchase_id);

-- 4. Stock Movements, Opnames, Shifts, Cash Entries, Debt Payments, Audit Logs
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_id
    ON stock_movements(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created_id
    ON stock_movements(product_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_type_created_id
    ON stock_movements(movement_type, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_opened
    ON cashier_shifts(opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_opnames_created
    ON stock_opnames(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_opnames_status_created
    ON stock_opnames(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_opname_items_opname_updated
    ON stock_opname_items(opname_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_cash_entries_type_date
    ON cash_entries(entry_type, entry_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debt_payments_created
    ON debt_payments(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debt_payments_type_created
    ON debt_payments(party_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_id
    ON audit_logs(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created_id
    ON audit_logs(action, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created_id
    ON audit_logs(user_id, created_at DESC, id DESC);

-- 5. WiFi Companion Auth, Users, and Master Entities
CREATE INDEX IF NOT EXISTS idx_paired_devices_token_active
    ON paired_devices(token_hash)
    WHERE approved = 1 AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pairing_codes_hmac_unused
    ON pairing_codes(code_hmac, expires_at)
    WHERE used_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_users_active_role
    ON users(is_active, role);

CREATE INDEX IF NOT EXISTS idx_categories_active_sort
    ON categories(is_active, sort_order ASC, created_at DESC, name ASC);

CREATE INDEX IF NOT EXISTS idx_suppliers_active_created
    ON suppliers(is_active, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_customers_active_created
    ON customers(is_active, created_at DESC, id DESC);

-- Refresh SQLite query planner statistics
ANALYZE;

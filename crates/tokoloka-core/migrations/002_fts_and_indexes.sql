-- TokoLoka FTS5 Full-Text Search & Performance Indexes

-- External-content FTS5 virtual table for instant product search (25,000+ SKUs in <2ms)
CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
    name,
    sku,
    barcode,
    rack_location,
    description,
    content='products',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

-- Keep products_fts synchronized with products
CREATE TRIGGER IF NOT EXISTS trg_products_fts_ai
AFTER INSERT ON products
BEGIN
    INSERT INTO products_fts(rowid, name, sku, barcode, rack_location, description)
    VALUES (new.rowid, new.name, new.sku, new.barcode, new.rack_location, new.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_products_fts_ad
AFTER DELETE ON products
BEGIN
    INSERT INTO products_fts(products_fts, rowid, name, sku, barcode, rack_location, description)
    VALUES ('delete', old.rowid, old.name, old.sku, old.barcode, old.rack_location, old.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_products_fts_au
AFTER UPDATE OF name, sku, barcode, rack_location, description ON products
BEGIN
    INSERT INTO products_fts(products_fts, rowid, name, sku, barcode, rack_location, description)
    VALUES ('delete', old.rowid, old.name, old.sku, old.barcode, old.rack_location, old.description);
    INSERT INTO products_fts(rowid, name, sku, barcode, rack_location, description)
    VALUES (new.rowid, new.name, new.sku, new.barcode, new.rack_location, new.description);
END;

-- Composite indexes for fast dashboards, reports, and ledgers
CREATE INDEX IF NOT EXISTS idx_sales_created_status
    ON sales(created_at DESC, status);
CREATE INDEX IF NOT EXISTS idx_sales_customer_created
    ON sales(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_shift_status
    ON sales(shift_id, status);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale
    ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_product
    ON sale_items(product_id, sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_payments_sale
    ON sale_payments(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_created
    ON sale_returns(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale
    ON sale_returns(sale_id);

CREATE INDEX IF NOT EXISTS idx_purchases_created_status
    ON purchases(created_at DESC, status);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier_created
    ON purchases(supplier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase
    ON purchase_items(purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_product
    ON purchase_items(product_id);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created
    ON stock_movements(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_type
    ON stock_movements(created_at DESC, movement_type);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref
    ON stock_movements(reference_type, reference_id);

CREATE INDEX IF NOT EXISTS idx_cash_entries_date_type
    ON cash_entries(entry_date DESC, entry_type);
CREATE INDEX IF NOT EXISTS idx_debt_payments_party_created
    ON debt_payments(party_type, party_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_action
    ON audit_logs(created_at DESC, action);

CREATE INDEX IF NOT EXISTS idx_products_category_active
    ON products(category_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_products_active_name
    ON products(is_active, name);
CREATE INDEX IF NOT EXISTS idx_product_units_product
    ON product_units(product_id);
CREATE INDEX IF NOT EXISTS idx_price_tiers_product
    ON price_tiers(product_id, min_qty ASC);
CREATE INDEX IF NOT EXISTS idx_opname_items_opname
    ON stock_opname_items(opname_id);

-- Partial indexes (compact, high-selectivity operational alerts & lookups)
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_active_barcode
    ON products(barcode)
    WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_product_units_barcode
    ON product_units(barcode)
    WHERE barcode IS NOT NULL AND barcode != '';

CREATE INDEX IF NOT EXISTS idx_products_low_stock
    ON products(stock_qty, min_stock)
    WHERE is_active = 1 AND stock_qty <= min_stock;

CREATE INDEX IF NOT EXISTS idx_products_expiry
    ON products(expired_date)
    WHERE is_active = 1 AND expired_date IS NOT NULL AND expired_date != '';

CREATE INDEX IF NOT EXISTS idx_sales_pending_debt
    ON sales(due_date, customer_id)
    WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0;

CREATE INDEX IF NOT EXISTS idx_sales_held
    ON sales(created_at DESC)
    WHERE status = 'HOLD';

CREATE INDEX IF NOT EXISTS idx_purchases_pending_debt
    ON purchases(due_date, supplier_id)
    WHERE status = 'RECEIVED' AND debt_amount > 0;

CREATE INDEX IF NOT EXISTS idx_shifts_open
    ON cashier_shifts(user_id)
    WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_customers_debt
    ON customers(total_debt DESC)
    WHERE is_active = 1 AND total_debt > 0;

CREATE INDEX IF NOT EXISTS idx_suppliers_debt
    ON suppliers(total_debt DESC)
    WHERE is_active = 1 AND total_debt > 0;

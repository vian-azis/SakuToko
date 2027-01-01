-- SakuToko Phase 2 R&D Migration
-- Adds: Product Bundling (BOM sederhana), Customer Loyalty Points ledger,
--       Loyalty settings in app_kv, and SALE_BUNDLE movement type.

-- 1. Bundle flag on products
ALTER TABLE products
    ADD COLUMN is_bundle INTEGER NOT NULL DEFAULT 0 CHECK (is_bundle IN (0, 1));

-- 2. Loyalty point tracking columns on sales (enables exact void reversal)
ALTER TABLE sales ADD COLUMN points_earned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN points_redeemed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN points_discount_amount INTEGER NOT NULL DEFAULT 0;

-- 3. Product bundles (single-level BOM: component must be a regular non-bundle product)
CREATE TABLE IF NOT EXISTS product_bundles (
    bundle_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    component_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty REAL NOT NULL CHECK (qty > 0),
    PRIMARY KEY (bundle_product_id, component_product_id),
    CHECK (bundle_product_id != component_product_id)
);

CREATE INDEX IF NOT EXISTS idx_product_bundles_component
    ON product_bundles(component_product_id);

-- 4. Customer loyalty point transactions ledger
CREATE TABLE IF NOT EXISTS point_transactions (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
    delta INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_point_transactions_customer
    ON point_transactions(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_point_transactions_sale
    ON point_transactions(sale_id);

-- 5. Default loyalty settings in app_kv
INSERT OR IGNORE INTO app_kv (key, value, updated_at)
VALUES ('loyalty_enabled', '1', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO app_kv (key, value, updated_at)
VALUES ('loyalty_earn_per_rp', '10000', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO app_kv (key, value, updated_at)
VALUES ('loyalty_point_value_rp', '100', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

-- 6. Rebuild stock_movements to allow 'SALE_BUNDLE' movement type while preserving all rows
DROP TRIGGER IF EXISTS trg_stock_movements_no_update;
DROP TRIGGER IF EXISTS trg_stock_movements_no_delete;

CREATE TABLE stock_movements_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id TEXT NOT NULL REFERENCES products(id),
    movement_type TEXT NOT NULL CHECK (movement_type IN (
        'OPENING', 'SALE', 'SALE_BUNDLE', 'SALE_VOID', 'SALE_RETURN',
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

INSERT INTO stock_movements_new (
    id, product_id, movement_type, qty_before, qty_delta, qty_after,
    unit_cost, reference_type, reference_id, reference_no, notes,
    user_id, user_name, created_at
)
SELECT
    id, product_id, movement_type, qty_before, qty_delta, qty_after,
    unit_cost, reference_type, reference_id, reference_no, notes,
    user_id, user_name, created_at
FROM stock_movements;

DROP TABLE stock_movements;
ALTER TABLE stock_movements_new RENAME TO stock_movements;

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created
    ON stock_movements(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_type
    ON stock_movements(created_at DESC, movement_type);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref
    ON stock_movements(reference_type, reference_id);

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

-- SakuToko Core Schema v6
-- Store Bank Accounts, Store QRIS Image, & Immutable Bank Account Snapshot on Sale Payments

ALTER TABLE store_profile ADD COLUMN qris_image_path TEXT;

CREATE TABLE IF NOT EXISTS store_bank_accounts (
    id TEXT PRIMARY KEY,
    bank_name TEXT NOT NULL,
    account_number TEXT NOT NULL,
    account_holder TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_store_bank_accounts_active_order
    ON store_bank_accounts(is_active, is_default DESC, sort_order ASC, created_at DESC);

ALTER TABLE sale_payments ADD COLUMN bank_account_id TEXT;
ALTER TABLE sale_payments ADD COLUMN bank_account_label TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sale_payments_bank_account
    ON sale_payments(bank_account_id) WHERE bank_account_id IS NOT NULL;

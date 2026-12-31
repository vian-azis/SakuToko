-- TokoLoka WiFi Companion Devices, Pairing Codes, and Extensions

CREATE TABLE IF NOT EXISTS paired_devices (
    id TEXT PRIMARY KEY,
    device_name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'CASHIER' CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER')),
    permissions_json TEXT NOT NULL DEFAULT '["scanner_only"]',
    approved INTEGER NOT NULL DEFAULT 1 CHECK (approved IN (0, 1)),
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    scan_count INTEGER NOT NULL DEFAULT 0 CHECK (scan_count >= 0),
    paired_by TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_seen_at TEXT,
    revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS pairing_codes (
    id TEXT PRIMARY KEY,
    code_hmac TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'CASHIER' CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER')),
    permissions_json TEXT NOT NULL DEFAULT '["scanner_only"]',
    created_by TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by_device_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS app_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_paired_devices_active
    ON paired_devices(last_seen_at DESC)
    WHERE revoked_at IS NULL AND approved = 1;

CREATE INDEX IF NOT EXISTS idx_pairing_codes_active
    ON pairing_codes(expires_at)
    WHERE used_at IS NULL;

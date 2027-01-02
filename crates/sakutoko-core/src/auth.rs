use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::db::{
    date_range_upper_exclusive, new_id, now_iso, record_stock_movement, today_ymd, write_audit,
    Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuditFilter, AuditLog, AuthContext, BackupInfo, CreateUserRequest, LoginPasswordRequest,
    LoginPinRequest, LoginResponse, OnboardingRequest, OnboardingStatus, PagedResult, PairedDevice,
    PairingCodeRecord, UpdateUserRequest, User, UserRole,
};

fn argon2_instance() -> AppResult<Argon2<'static>> {
    // Parameter aman & cepat (~19 MiB, 2 iterasi) agar tetap responsif di PC kasir Windows kelas ringan.
    let params = Params::new(19 * 1024, 2, 1, None)
        .map_err(|_| AppError::Internal("Gagal menyiapkan keamanan kata sandi.".to_string()))?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

pub fn hash_password(plain: &str) -> AppResult<String> {
    if plain.trim().is_empty() {
        return Err(AppError::Validation(
            "Kata sandi atau PIN tidak boleh kosong.".to_string(),
        ));
    }
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = argon2_instance()?;
    argon2
        .hash_password(plain.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| AppError::Internal("Gagal mengamankan kata sandi.".to_string()))
}

pub fn verify_password(plain: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    let Ok(argon2) = argon2_instance() else {
        return false;
    };
    argon2.verify_password(plain.as_bytes(), &parsed).is_ok()
}

pub fn validate_pin(pin: &str) -> AppResult<()> {
    let trimmed = pin.trim();
    if trimmed.len() < 4 || trimmed.len() > 6 || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::Validation(
            "PIN harus berupa 4 sampai 6 digit angka.".to_string(),
        ));
    }
    Ok(())
}

pub fn validate_password(password: &str) -> AppResult<()> {
    if password.chars().count() < 6 {
        return Err(AppError::Validation(
            "Kata sandi minimal 6 karakter.".to_string(),
        ));
    }
    Ok(())
}

fn map_user(row: &Row<'_>) -> rusqlite::Result<User> {
    let role_str: String = row.get("role")?;
    let role = UserRole::parse(&role_str).unwrap_or(UserRole::Cashier);
    let pin_hash: Option<String> = row.get("pin_hash")?;
    Ok(User {
        id: row.get("id")?,
        username: row.get("username")?,
        full_name: row.get("full_name")?,
        role,
        phone: row.get("phone")?,
        has_pin: pin_hash.as_deref().is_some_and(|s| !s.is_empty()),
        is_active: row.get::<_, i64>("is_active")? != 0,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn onboarding_status(db: &Database) -> AppResult<OnboardingStatus> {
    db.with_conn(|conn| {
        let user_count: i64 = conn.query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))?;
        let (store_name, completed, logo_path): (String, i64, Option<String>) = conn.query_row(
            "SELECT name, onboarding_completed, logo_path FROM store_profile WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        Ok(OnboardingStatus {
            initialized: user_count > 0 && completed != 0,
            has_users: user_count > 0,
            onboarding_completed: completed != 0,
            store_name,
            logo_path,
            portable_mode: db.is_portable(),
            data_dir: db.data_dir().to_string_lossy().to_string(),
        })
    })
}

pub fn complete_onboarding(db: &Database, req: &OnboardingRequest) -> AppResult<LoginResponse> {
    let store_name = req.store_name.trim();
    if store_name.is_empty() {
        return Err(AppError::Validation("Nama toko wajib diisi.".to_string()));
    }
    let owner_name = req.owner_name.trim();
    if owner_name.is_empty() {
        return Err(AppError::Validation(
            "Nama pemilik wajib diisi.".to_string(),
        ));
    }
    let username = req.owner_username.trim().to_lowercase();
    if username.len() < 3
        || !username
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        return Err(AppError::Validation(
            "Username pemilik minimal 3 karakter (huruf, angka, titik, garis bawah).".to_string(),
        ));
    }
    validate_password(&req.owner_password)?;
    let pin_hash = match req
        .owner_pin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(pin) => {
            validate_pin(pin)?;
            Some(hash_password(pin)?)
        }
        None => None,
    };
    let password_hash = hash_password(&req.owner_password)?;
    let user_id = new_id();
    let now = now_iso();

    let (user, context) = db.with_tx(|tx| {
        let existing_users: i64 =
            tx.query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))?;
        if existing_users > 0 {
            return Err(AppError::Conflict(
                "Toko sudah selesai disiapkan. Silakan masuk menggunakan akun yang ada.".to_string(),
            ));
        }

        tx.execute(
            "UPDATE store_profile
             SET name = ?1, tagline = ?2, address = ?3, phone = ?4, onboarding_completed = 1, updated_at = ?5
             WHERE id = 1",
            params![
                store_name,
                req.tagline.trim(),
                req.address.trim(),
                req.phone.trim(),
                now
            ],
        )?;

        tx.execute(
            "INSERT INTO users (id, username, full_name, role, password_hash, pin_hash, phone, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'OWNER', ?4, ?5, ?6, 1, ?7, ?7)",
            params![
                user_id,
                username,
                owner_name,
                password_hash,
                pin_hash,
                req.phone.trim(),
                now
            ],
        )?;

        let user = tx.query_row(
            "SELECT * FROM users WHERE id = ?1",
            params![user_id],
            map_user,
        )?;
        let context = AuthContext {
            user_id: user.id.clone(),
            username: user.username.clone(),
            full_name: user.full_name.clone(),
            role: user.role,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        write_audit(
            tx,
            &context,
            "ONBOARDING_COMPLETE",
            "store_profile",
            Some("1"),
            &format!("Inisialisasi toko \"{store_name}\" oleh {owner_name}"),
            Some(&json!({ "seed_demo": req.seed_demo })),
        )?;

        Ok((user, context))
    })?;

    if req.seed_demo {
        seed_demo_data(db, &context)?;
    }

    Ok(LoginResponse {
        user,
        token: None,
        context,
    })
}

pub fn login_password(db: &Database, req: &LoginPasswordRequest) -> AppResult<LoginResponse> {
    let username = req.username.trim();
    if username.is_empty() || req.password.is_empty() {
        return Err(AppError::Validation(
            "Username dan kata sandi wajib diisi.".to_string(),
        ));
    }

    let (user, password_hash) = db.with_conn(|conn| {
        let res = conn
            .query_row(
                "SELECT * FROM users WHERE username = ?1 AND is_active = 1",
                params![username],
                |row| Ok((map_user(row)?, row.get::<_, String>("password_hash")?)),
            )
            .optional()?;
        res.ok_or_else(|| {
            AppError::Unauthorized("Username atau kata sandi tidak sesuai.".to_string())
        })
    })?;

    if !verify_password(&req.password, &password_hash) {
        return Err(AppError::Unauthorized(
            "Username atau kata sandi tidak sesuai.".to_string(),
        ));
    }

    let context = AuthContext {
        user_id: user.id.clone(),
        username: user.username.clone(),
        full_name: user.full_name.clone(),
        role: user.role,
        device_id: None,
        permissions: vec!["*".to_string()],
    };

    let _ = db.with_conn(|conn| {
        write_audit(
            conn,
            &context,
            "LOGIN",
            "user",
            Some(&user.id),
            &format!("{} masuk menggunakan kata sandi", user.full_name),
            None,
        )
    });

    Ok(LoginResponse {
        user,
        token: None,
        context,
    })
}

pub fn login_pin(db: &Database, req: &LoginPinRequest) -> AppResult<LoginResponse> {
    let pin = req.pin.trim();
    validate_pin(pin)?;

    let candidates: Vec<(User, String)> = db.with_conn(|conn| {
        let mut out = Vec::new();
        if let Some(username) = req.username.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let mut stmt = conn.prepare(
                "SELECT * FROM users WHERE username = ?1 AND is_active = 1 AND pin_hash IS NOT NULL AND pin_hash != ''",
            )?;
            let rows = stmt.query_map(params![username], |row| {
                Ok((map_user(row)?, row.get::<_, String>("pin_hash")?))
            })?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT * FROM users WHERE is_active = 1 AND pin_hash IS NOT NULL AND pin_hash != ''",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((map_user(row)?, row.get::<_, String>("pin_hash")?))
            })?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    })?;

    for (user, pin_hash) in candidates {
        if verify_password(pin, &pin_hash) {
            let context = AuthContext {
                user_id: user.id.clone(),
                username: user.username.clone(),
                full_name: user.full_name.clone(),
                role: user.role,
                device_id: None,
                permissions: vec!["*".to_string()],
            };
            let _ = db.with_conn(|conn| {
                write_audit(
                    conn,
                    &context,
                    "LOGIN_PIN",
                    "user",
                    Some(&user.id),
                    &format!("{} masuk cepat menggunakan PIN", user.full_name),
                    None,
                )
            });
            return Ok(LoginResponse {
                user,
                token: None,
                context,
            });
        }
    }

    Err(AppError::Unauthorized(
        "PIN tidak valid atau pengguna tidak aktif.".to_string(),
    ))
}

/// Memverifikasi PIN milik OWNER atau MANAGER untuk otorisasi void, retur, atau ubah harga sensitif.
pub fn verify_supervisor_pin_conn(conn: &Connection, pin: &str) -> AppResult<User> {
    let trimmed = pin.trim();
    validate_pin(trimmed)?;

    let mut stmt = conn.prepare(
        "SELECT * FROM users
         WHERE is_active = 1
           AND role IN ('OWNER', 'MANAGER')
           AND pin_hash IS NOT NULL
           AND pin_hash != ''",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((map_user(row)?, row.get::<_, String>("pin_hash")?))
    })?;

    for item in rows {
        let (user, pin_hash) = item?;
        if verify_password(trimmed, &pin_hash) {
            return Ok(user);
        }
    }

    Err(AppError::Forbidden(
        "PIN otorisasi Pemilik/Manajer salah atau belum diatur.".to_string(),
    ))
}

pub fn verify_supervisor_pin(db: &Database, pin: &str) -> AppResult<User> {
    db.with_conn(|conn| verify_supervisor_pin_conn(conn, pin))
}

pub fn list_users(db: &Database) -> AppResult<Vec<User>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT * FROM users ORDER BY CASE role WHEN 'OWNER' THEN 0 WHEN 'MANAGER' THEN 1 ELSE 2 END, full_name ASC",
        )?;
        let rows = stmt.query_map([], map_user)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get_user(db: &Database, id: &str) -> AppResult<User> {
    db.with_conn(|conn| {
        conn.query_row("SELECT * FROM users WHERE id = ?1", params![id], map_user)
            .optional()?
            .ok_or_else(|| AppError::NotFound("Pengguna tidak ditemukan.".to_string()))
    })
}

pub fn create_user(db: &Database, actor: &AuthContext, req: &CreateUserRequest) -> AppResult<User> {
    if !actor.role.is_owner() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik yang dapat menambah pengguna baru.".to_string(),
        ));
    }
    let username = req.username.trim().to_lowercase();
    if username.len() < 3
        || !username
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        return Err(AppError::Validation(
            "Username minimal 3 karakter (huruf, angka, titik, garis bawah, atau tanda hubung)."
                .to_string(),
        ));
    }
    let full_name = req.full_name.trim();
    if full_name.is_empty() {
        return Err(AppError::Validation(
            "Nama lengkap wajib diisi.".to_string(),
        ));
    }
    validate_password(&req.password)?;
    let password_hash = hash_password(&req.password)?;
    let pin_hash = match req.pin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pin) => {
            validate_pin(pin)?;
            Some(hash_password(pin)?)
        }
        None => None,
    };

    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        tx.execute(
            "INSERT INTO users (id, username, full_name, role, password_hash, pin_hash, phone, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8)",
            params![
                id,
                username,
                full_name,
                req.role.as_str(),
                password_hash,
                pin_hash,
                req.phone.trim(),
                now
            ],
        )?;
        let user = tx.query_row("SELECT * FROM users WHERE id = ?1", params![id], map_user)?;
        write_audit(
            tx,
            actor,
            "USER_CREATE",
            "user",
            Some(&id),
            &format!("Tambah pengguna {full_name} ({})", req.role.as_str()),
            Some(&json!({ "username": username, "role": req.role.as_str() })),
        )?;
        Ok(user)
    })
}

pub fn update_user(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpdateUserRequest,
) -> AppResult<User> {
    if !actor.role.is_owner() && actor.user_id != id {
        return Err(AppError::Forbidden(
            "Anda tidak memiliki izin mengubah akun pengguna ini.".to_string(),
        ));
    }

    db.with_tx(|tx| {
        let existing: User = tx
            .query_row("SELECT * FROM users WHERE id = ?1", params![id], map_user)
            .optional()?
            .ok_or_else(|| AppError::NotFound("Pengguna tidak ditemukan.".to_string()))?;

        let new_full_name = req
            .full_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.full_name)
            .to_string();

        let new_role = if actor.role.is_owner() {
            req.role.unwrap_or(existing.role)
        } else {
            existing.role
        };

        let new_phone = req
            .phone
            .as_deref()
            .map(str::trim)
            .unwrap_or(&existing.phone)
            .to_string();

        let new_active = if actor.role.is_owner() {
            req.is_active.unwrap_or(existing.is_active)
        } else {
            existing.is_active
        };

        // Pastikan tidak menonaktifkan pemilik terakhir
        if existing.role == UserRole::Owner && (new_role != UserRole::Owner || !new_active) {
            let other_owners: i64 = tx.query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'OWNER' AND is_active = 1 AND id != ?1",
                params![id],
                |row| row.get(0),
            )?;
            if other_owners == 0 {
                return Err(AppError::Validation(
                    "Minimal harus ada satu akun Pemilik yang aktif.".to_string(),
                ));
            }
        }

        let now = now_iso();
        tx.execute(
            "UPDATE users SET full_name = ?1, role = ?2, phone = ?3, is_active = ?4, updated_at = ?5 WHERE id = ?6",
            params![
                new_full_name,
                new_role.as_str(),
                new_phone,
                i64::from(new_active),
                now,
                id
            ],
        )?;

        if let Some(pw) = req.password.as_deref().filter(|s| !s.is_empty()) {
            validate_password(pw)?;
            let hash = hash_password(pw)?;
            tx.execute(
                "UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
                params![hash, now, id],
            )?;
        }

        if req.clear_pin.unwrap_or(false) {
            tx.execute(
                "UPDATE users SET pin_hash = NULL, updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
        } else if let Some(pin) = req.pin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            validate_pin(pin)?;
            let pin_hash = hash_password(pin)?;
            tx.execute(
                "UPDATE users SET pin_hash = ?1, updated_at = ?2 WHERE id = ?3",
                params![pin_hash, now, id],
            )?;
        }

        let updated = tx.query_row("SELECT * FROM users WHERE id = ?1", params![id], map_user)?;
        write_audit(
            tx,
            actor,
            "USER_UPDATE",
            "user",
            Some(id),
            &format!("Perbarui pengguna {}", updated.full_name),
            Some(&json!({ "role": updated.role.as_str(), "is_active": updated.is_active })),
        )?;
        Ok(updated)
    })
}

pub fn list_audit_logs(db: &Database, filter: &AuditFilter) -> AppResult<PagedResult<AuditLog>> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;

    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(search) = filter.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("(summary LIKE ? OR username LIKE ? OR action LIKE ?)".to_string());
            let like = format!("%{search}%");
            args.push(Box::new(like.clone()));
            args.push(Box::new(like.clone()));
            args.push(Box::new(like));
        }
        if let Some(action) = filter.action.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("action = ?".to_string());
            args.push(Box::new(action.to_string()));
        }
        if let Some(user_id) = filter.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("user_id = ?".to_string());
            args.push(Box::new(user_id.to_string()));
        }
        if let Some(df) = filter.date_from.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("created_at >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = filter.date_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("created_at < ?".to_string());
            args.push(Box::new(date_range_upper_exclusive(dt)));
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };

        let count_sql = format!("SELECT COUNT(*) FROM audit_logs {where_sql}");
        let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, params_refs.as_slice(), |row| row.get(0))?;

        let data_sql = format!(
            "SELECT id, user_id, username, user_role, action, entity_type, entity_id, summary, details_json, created_at
             FROM audit_logs {where_sql}
             ORDER BY created_at DESC, id DESC
             LIMIT ? OFFSET ?"
        );
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let params_refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();

        let mut stmt = conn.prepare(&data_sql)?;
        let rows = stmt.query_map(params_refs2.as_slice(), |row| {
            Ok(AuditLog {
                id: row.get(0)?,
                user_id: row.get(1)?,
                username: row.get(2)?,
                user_role: row.get(3)?,
                action: row.get(4)?,
                entity_type: row.get(5)?,
                entity_id: row.get(6)?,
                summary: row.get(7)?,
                details_json: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r?);
        }
        Ok(PagedResult::new(items, total, page, page_size))
    })
}

// ---------------------------------------------------------------------------
// WiFi Paired Devices & Single-Use Pairing Code Persistence
// ---------------------------------------------------------------------------

fn map_paired_device(row: &Row<'_>) -> rusqlite::Result<PairedDevice> {
    let role_str: String = row.get("role")?;
    let perms_raw: String = row.get("permissions_json")?;
    let permissions: Vec<String> = serde_json::from_str(&perms_raw).unwrap_or_default();
    Ok(PairedDevice {
        id: row.get("id")?,
        device_name: row.get("device_name")?,
        role: UserRole::parse(&role_str).unwrap_or(UserRole::Cashier),
        permissions,
        approved: row.get::<_, i64>("approved")? != 0,
        ip_address: row.get("ip_address")?,
        user_agent: row.get("user_agent")?,
        scan_count: row.get("scan_count")?,
        paired_by: row.get("paired_by")?,
        created_at: row.get("created_at")?,
        last_seen_at: row.get("last_seen_at")?,
        revoked_at: row.get("revoked_at")?,
        online: false,
    })
}

fn normalize_utc_iso(raw: &str) -> String {
    DateTime::parse_from_rfc3339(raw.trim())
        .map(|dt| {
            dt.with_timezone(&Utc)
                .format("%Y-%m-%dT%H:%M:%SZ")
                .to_string()
        })
        .unwrap_or_else(|_| raw.trim().to_string())
}

fn is_timestamp_expired(expires_at: &str, now_utc: DateTime<Utc>, now_iso_str: &str) -> bool {
    if let Ok(exp_dt) = DateTime::parse_from_rfc3339(expires_at.trim()) {
        exp_dt.with_timezone(&Utc) < now_utc
    } else {
        expires_at.trim() < now_iso_str
    }
}

pub fn create_pairing_code_record(
    db: &Database,
    code_hmac: &str,
    role: UserRole,
    permissions: &[String],
    created_by: &str,
    expires_at: &str,
) -> AppResult<PairingCodeRecord> {
    if code_hmac.trim().is_empty() {
        return Err(AppError::Validation(
            "Kode pairing tidak valid.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    let normalized_expires = normalize_utc_iso(expires_at);
    let prune_before = (Utc::now() - Duration::hours(24))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let perms_json = serde_json::to_string(permissions)?;
    db.with_conn(|conn| {
        // Bersihkan kode pairing kadaluwarsa lama agar tabel tetap ramping
        let _ = conn.execute(
            "DELETE FROM pairing_codes WHERE used_at IS NULL AND expires_at < ?1",
            params![prune_before],
        );
        conn.execute(
            "INSERT INTO pairing_codes (id, code_hmac, role, permissions_json, created_by, expires_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                code_hmac,
                role.as_str(),
                perms_json,
                created_by,
                normalized_expires,
                now
            ],
        )?;
        Ok(PairingCodeRecord {
            id,
            code_hmac: code_hmac.to_string(),
            role,
            permissions: permissions.to_vec(),
            created_by: Some(created_by.to_string()),
            expires_at: normalized_expires,
            used_at: None,
            used_by_device_id: None,
            created_at: now,
        })
    })
}

#[allow(clippy::too_many_arguments)]
pub fn consume_pairing_code_and_register_device(
    db: &Database,
    code_hmac: &str,
    device_name: &str,
    token_hash: &str,
    ip_address: &str,
    user_agent: &str,
) -> AppResult<PairedDevice> {
    if code_hmac.trim().is_empty() || token_hash.trim().is_empty() {
        return Err(AppError::Unauthorized(
            "Kode pairing atau token perangkat tidak valid.".to_string(),
        ));
    }
    let now_utc = Utc::now();
    let now = now_utc.format("%Y-%m-%dT%H:%M:%SZ").to_string();
    db.with_tx(|tx| {
        struct PairingCodeLookup {
            id: String,
            role: String,
            permissions_json: String,
            created_by: Option<String>,
            expires_at: String,
            used_at: Option<String>,
        }
        let rec: Option<PairingCodeLookup> = tx
            .query_row(
                "SELECT id, role, permissions_json, created_by, expires_at, used_at
                 FROM pairing_codes WHERE code_hmac = ?1",
                params![code_hmac],
                |row| {
                    Ok(PairingCodeLookup {
                        id: row.get(0)?,
                        role: row.get(1)?,
                        permissions_json: row.get(2)?,
                        created_by: row.get(3)?,
                        expires_at: row.get(4)?,
                        used_at: row.get(5)?,
                    })
                },
            )
            .optional()?;

        let PairingCodeLookup {
            id: code_id,
            role: role_str,
            permissions_json: perms_json,
            created_by,
            expires_at,
            used_at,
        } = rec.ok_or_else(|| {
            AppError::Unauthorized("Kode pairing tidak valid atau tidak ditemukan.".to_string())
        })?;

        if used_at.is_some() {
            return Err(AppError::Unauthorized(
                "Kode pairing ini sudah pernah digunakan. Silakan buat QR baru di komputer kasir."
                    .to_string(),
            ));
        }
        if is_timestamp_expired(&expires_at, now_utc, &now) {
            return Err(AppError::Unauthorized(
                "Kode pairing sudah kedaluwarsa. Silakan buat QR baru di komputer kasir."
                    .to_string(),
            ));
        }

        let device_id = new_id();
        let clean_name = if device_name.trim().is_empty() {
            "Perangkat HP"
        } else {
            device_name.trim()
        };

        let updated = tx.execute(
            "UPDATE pairing_codes SET used_at = ?1, used_by_device_id = ?2
             WHERE id = ?3 AND used_at IS NULL",
            params![now, device_id, code_id],
        )?;
        if updated != 1 {
            return Err(AppError::Unauthorized(
                "Kode pairing ini sudah pernah digunakan. Silakan buat QR baru di komputer kasir."
                    .to_string(),
            ));
        }

        tx.execute(
            "INSERT INTO paired_devices (
                id, device_name, token_hash, role, permissions_json, approved,
                ip_address, user_agent, scan_count, paired_by, created_at, last_seen_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, 0, ?8, ?9, ?9)",
            params![
                device_id, clean_name, token_hash, role_str, perms_json, ip_address, user_agent,
                created_by, now
            ],
        )?;

        let device = tx.query_row(
            "SELECT * FROM paired_devices WHERE id = ?1",
            params![device_id],
            map_paired_device,
        )?;

        let sys = AuthContext::system();
        write_audit(
            tx,
            &sys,
            "DEVICE_PAIR",
            "paired_device",
            Some(&device.id),
            &format!("Perangkat WiFi \"{clean_name}\" berhasil terhubung ({ip_address})"),
            Some(&json!({ "permissions": device.permissions, "role": device.role.as_str() })),
        )?;

        Ok(device)
    })
}

pub fn find_active_device_by_token_hash(
    db: &Database,
    token_hash: &str,
) -> AppResult<Option<PairedDevice>> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT * FROM paired_devices WHERE token_hash = ?1 AND approved = 1 AND revoked_at IS NULL",
            params![token_hash],
            map_paired_device,
        )
        .optional()
        .map_err(Into::into)
    })
}

pub fn touch_device_seen(db: &Database, device_id: &str, ip: Option<&str>) -> AppResult<()> {
    let now = now_iso();
    db.with_conn(|conn| {
        if let Some(ip_addr) = ip.filter(|s| !s.is_empty()) {
            conn.execute(
                "UPDATE paired_devices SET last_seen_at = ?1, ip_address = ?2 WHERE id = ?3",
                params![now, ip_addr, device_id],
            )?;
        } else {
            conn.execute(
                "UPDATE paired_devices SET last_seen_at = ?1 WHERE id = ?2",
                params![now, device_id],
            )?;
        }
        Ok(())
    })
}

pub fn increment_device_scan(db: &Database, device_id: &str) -> AppResult<i64> {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE paired_devices SET scan_count = scan_count + 1, last_seen_at = ?1 WHERE id = ?2",
            params![now, device_id],
        )?;
        let count: i64 = conn
            .query_row(
                "SELECT scan_count FROM paired_devices WHERE id = ?1",
                params![device_id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        Ok(count)
    })
}

pub fn list_paired_devices(db: &Database) -> AppResult<Vec<PairedDevice>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT * FROM paired_devices ORDER BY (revoked_at IS NOT NULL) ASC, COALESCE(last_seen_at, created_at) DESC",
        )?;
        let rows = stmt.query_map([], map_paired_device)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn revoke_paired_device(
    db: &Database,
    actor: &AuthContext,
    device_id: &str,
) -> AppResult<PairedDevice> {
    let now = now_iso();
    db.with_tx(|tx| {
        let changed = tx.execute(
            "UPDATE paired_devices SET revoked_at = ?1, approved = 0 WHERE id = ?2 AND revoked_at IS NULL",
            params![now, device_id],
        )?;
        if changed == 0 {
            let exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM paired_devices WHERE id = ?1",
                    params![device_id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(AppError::NotFound("Perangkat tidak ditemukan.".to_string()));
            }
        }
        let dev = tx.query_row(
            "SELECT * FROM paired_devices WHERE id = ?1",
            params![device_id],
            map_paired_device,
        )?;
        write_audit(
            tx,
            actor,
            "DEVICE_REVOKE",
            "paired_device",
            Some(device_id),
            &format!("Akses perangkat WiFi \"{}\" dicabut", dev.device_name),
            None,
        )?;
        Ok(dev)
    })
}

// ---------------------------------------------------------------------------
// Realistic Indonesian Toko Sembako & Pertanian Demo Seeder
// ---------------------------------------------------------------------------

pub fn seed_demo_data(db: &Database, actor: &AuthContext) -> AppResult<usize> {
    let now = now_iso();
    let today = today_ymd();
    let exp_soon = (chrono::Local::now() + chrono::Duration::days(18))
        .format("%Y-%m-%d")
        .to_string();
    let exp_mid = (chrono::Local::now() + chrono::Duration::days(45))
        .format("%Y-%m-%d")
        .to_string();
    let exp_far = (chrono::Local::now() + chrono::Duration::days(240))
        .format("%Y-%m-%d")
        .to_string();

    db.with_tx(|tx| {
        let existing_products: i64 =
            tx.query_row("SELECT COUNT(*) FROM products", [], |row| row.get(0))?;
        if existing_products > 0 {
            return Ok(0);
        }

        // Categories
        let categories = [
            ("Beras & Sembako", "Beras, gula, tepung, telur, dan bahan pokok harian", 1),
            ("Minyak & Bumbu", "Minyak goreng, kecap, saus, garam, dan penyedap rasa", 2),
            ("Mie & Makanan Instan", "Mie instan, bihun, sarden, dan makanan praktis", 3),
            ("Minuman & Susu", "Air mineral, teh, kopi, sirup, dan susu kemasan", 4),
            ("Pupuk & Pertanian", "Pupuk subsidi/non-subsidi, benih, dan obat tanaman", 5),
            ("Kebutuhan Rumah", "Sabun cuci, deterjen, tisu, dan perlengkapan rumah tangga", 6),
        ];
        let mut cat_ids = Vec::new();
        for (name, desc, sort_order) in categories {
            let cid = new_id();
            tx.execute(
                "INSERT OR IGNORE INTO categories (id, name, description, sort_order, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)",
                params![cid, name, desc, sort_order, now],
            )?;
            let actual_id: String = tx.query_row(
                "SELECT id FROM categories WHERE name = ?1",
                params![name],
                |r| r.get(0),
            )?;
            cat_ids.push(actual_id);
        }

        // Suppliers
        let suppliers = [
            ("SUP-001", "PT Sumber Pangan Nusantara", "Pak Hendra", "081234560001", "Jl. Raya Demak KM 12"),
            ("SUP-002", "CV Agro Subur Mandiri", "Bu Nining", "081234560002", "Jl. Lingkar Selatan No. 8"),
            ("SUP-003", "UD Jaya Distribusi", "Pak Wahyu", "081234560003", "Kawasan Pergudangan Blok C2"),
            ("SUP-004", "PT Mitra Konsumen Sejahtera", "Mbak Dina", "081234560004", "Jl. Ahmad Yani No. 45"),
        ];
        let mut sup_ids = Vec::new();
        for (code, name, cp, phone, addr) in suppliers {
            let sid = new_id();
            tx.execute(
                "INSERT OR IGNORE INTO suppliers (id, code, name, contact_person, phone, address, total_debt, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 1, ?7, ?7)",
                params![sid, code, name, cp, phone, addr, now],
            )?;
            sup_ids.push(sid);
        }

        // Customers
        let customers = [
            ("PLG-001", "Warung Bu Sari", "085712340001", "RT 03 / RW 02 Desa Sukamaju", 2_500_000i64, 450_000i64),
            ("PLG-002", "Pak Budi Petani", "085712340002", "Dusun Krajan No. 14", 3_000_000i64, 0i64),
            ("PLG-003", "RM Sederhana Maju", "085712340003", "Jl. Pasar Baru No. 7", 5_000_000i64, 825_000i64),
            ("PLG-004", "Ibu Ratna", "085712340004", "Perum Griya Asri B12", 1_000_000i64, 0i64),
        ];
        let mut cust_ids = Vec::new();
        for (code, name, phone, addr, limit, debt) in customers {
            let cid = new_id();
            tx.execute(
                "INSERT OR IGNORE INTO customers (id, code, name, phone, address, credit_limit, total_debt, points, is_active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 25, 1, ?8, ?8)",
                params![cid, code, name, phone, addr, limit, debt, now],
            )?;
            cust_ids.push((cid, name.to_string()));
        }

        // (sku, barcode, name, cat_idx, base_unit, buy, sell, stock, min_stock, rack, expired_opt, extra_unit_opt, tier_opt)
        #[allow(clippy::type_complexity)]
        let demo_products: Vec<(
            &str,
            &str,
            &str,
            usize,
            &str,
            i64,
            i64,
            f64,
            f64,
            &str,
            Option<&str>,
            Option<(&str, f64, &str, i64)>,
            Option<(f64, i64, &str)>,
        )> = vec![
            ("BRS-001", "8991001000011", "Beras Premium Cap Rojolele", 0, "Kg", 13200, 15000, 185.5, 50.0, "A1", None, Some(("Karung 25kg", 25.0, "8991001000012", 365000)), Some((10.0, 14500, "Grosir 10kg"))),
            ("BRS-002", "8991001000028", "Beras Medium Pulen IR64", 0, "Kg", 11800, 13500, 240.0, 60.0, "A1", None, Some(("Karung 50kg", 50.0, "8991001000029", 650000)), Some((25.0, 13000, "Grosir 25kg"))),
            ("GUL-001", "8991001000035", "Gula Pasir Gulaku Putih", 0, "Kg", 15500, 17500, 68.0, 20.0, "A2", Some(&exp_far), Some(("Karung 50kg", 50.0, "8991001000036", 830000)), Some((5.0, 17000, "Grosir 5kg"))),
            ("TPG-001", "8991001000042", "Tepung Terigu Segitiga Biru 1kg", 0, "Pcs", 11200, 13000, 42.0, 15.0, "A2", Some(&exp_mid), Some(("Dus 12pcs", 12.0, "8991001000043", 150000)), Some((6.0, 12500, "Semi Grosir"))),
            ("TLR-001", "8991001000059", "Telur Ayam Ras Segar", 0, "Kg", 25500, 28500, 14.5, 20.0, "A3", Some(&exp_soon), Some(("Ikat 15kg", 15.0, "8991001000050", 412500)), Some((5.0, 27500, "Grosir 5kg"))),
            ("MYK-001", "8992001000018", "Minyak Goreng Bimoli 1L Pouch", 1, "Pouch", 17800, 20000, 56.0, 24.0, "B1", Some(&exp_far), Some(("Dus 12pcs", 12.0, "8992001000019", 232000)), Some((6.0, 19500, "Grosir 6pcs"))),
            ("MYK-002", "8992001000025", "Minyakita Botol 1L", 1, "Botol", 14200, 15700, 18.0, 24.0, "B1", Some(&exp_far), Some(("Karton 12", 12.0, "8992001000026", 184000)), None),
            ("KCP-001", "8992001000032", "Kecap Manis Bango 520ml", 1, "Pouch", 20500, 23500, 28.0, 10.0, "B2", Some(&exp_far), None, Some((6.0, 22500, "Grosir 6pcs"))),
            ("GRM-001", "8992001000049", "Garam Beryodium Kapal 250g", 1, "Bungkus", 2100, 3000, 95.0, 25.0, "B2", None, Some(("Pak 20pcs", 20.0, "8992001000040", 52000)), None),
            ("PYD-001", "8992001000056", "Royco Kaldu Ayam Renceng", 1, "Renceng", 4800, 6000, 65.0, 20.0, "B3", Some(&exp_far), None, Some((10.0, 5500, "Grosir 10"))),
            ("MIE-001", "8998866200011", "Indomie Goreng Original", 2, "Bungkus", 2750, 3500, 240.0, 80.0, "C1", Some(&exp_mid), Some(("Dus 40pcs", 40.0, "8998866200012", 118000)), Some((10.0, 3200, "Grosir 10"))),
            ("MIE-002", "8998866200028", "Indomie Kari Ayam", 2, "Bungkus", 2850, 3500, 160.0, 60.0, "C1", Some(&exp_mid), Some(("Dus 40pcs", 40.0, "8998866200029", 122000)), Some((10.0, 3300, "Grosir 10"))),
            ("MIE-003", "8998866200035", "Mie Sedaap Soto", 2, "Bungkus", 2650, 3500, 120.0, 40.0, "C1", Some(&exp_far), Some(("Dus 40pcs", 40.0, "8998866200036", 114000)), None),
            ("SRD-001", "8993001000015", "Sarden ABC Saus Tomat 155g", 2, "Kaleng", 9500, 11500, 34.0, 12.0, "C2", Some(&exp_soon), None, Some((6.0, 11000, "Grosir 6"))),
            ("MNM-001", "8994001000012", "Aqua Botol 600ml", 3, "Botol", 2600, 3500, 144.0, 48.0, "D1", Some(&exp_far), Some(("Dus 24btl", 24.0, "8994001000013", 68000)), Some((12.0, 3000, "Grosir 12"))),
            ("MNM-002", "8994001000029", "Teh Celup SariWangi Isi 25", 3, "Kotak", 6200, 7500, 38.0, 12.0, "D2", Some(&exp_far), None, None),
            ("MNM-003", "8994001000036", "Kopi Kapal Api Special Mix Renceng", 3, "Renceng", 13200, 15500, 32.0, 10.0, "D2", Some(&exp_far), None, Some((5.0, 14800, "Grosir 5"))),
            ("MNM-004", "8994001000043", "Susu Kental Manis Frisian Flag 370g", 3, "Kaleng", 11400, 13500, 26.0, 12.0, "D3", Some(&exp_mid), None, None),
            ("PPK-001", "8995001000019", "Pupuk Urea Non-Subsidi", 4, "Kg", 6400, 7800, 320.0, 100.0, "G1", None, Some(("Zak 50kg", 50.0, "8995001000010", 365000)), Some((25.0, 7500, "Grosir 25kg"))),
            ("PPK-002", "8995001000026", "Pupuk NPK Phonska Plus 25kg", 4, "Zak", 172000, 195000, 8.0, 10.0, "G1", None, None, Some((4.0, 189000, "Grosir 4 Zak"))),
            ("BNH-001", "8995001000033", "Benih Padi Inpari 32 5kg", 4, "Pack", 58000, 68000, 22.0, 8.0, "G2", Some(&exp_far), None, Some((5.0, 65000, "Grosir 5"))),
            ("OBT-001", "8995001000040", "Herbisida Roundup 1 Liter", 4, "Liter", 86000, 102000, 14.0, 6.0, "G3", Some(&exp_far), None, None),
            ("RMH-001", "8996001000016", "Sabun Cuci Piring Sunlight 650ml", 5, "Pouch", 10800, 13000, 30.0, 12.0, "E1", None, Some(("Dus 12pcs", 12.0, "8996001000017", 148000)), None),
            ("RMH-002", "8996001000023", "Deterjen Rinso Anti Noda 770g", 5, "Pouch", 19800, 23000, 9.0, 12.0, "E1", None, None, None),
        ];

        let mut product_refs = Vec::new();
        for (sku, barcode, name, cat_idx, unit, buy, sell, stock, min_stock, rack, exp, extra_unit, tier) in demo_products {
            let pid = new_id();
            tx.execute(
                "INSERT INTO products (
                    id, sku, barcode, name, category_id, base_unit,
                    buy_price_avg, buy_price_last, sell_price, stock_qty, min_stock,
                    rack_location, description, expired_date, is_active, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?14, ?14)",
                params![
                    pid,
                    sku,
                    barcode,
                    name,
                    cat_ids[cat_idx],
                    unit,
                    buy,
                    sell,
                    stock,
                    min_stock,
                    rack,
                    format!("Produk contoh SakuToko - {name}"),
                    exp,
                    now
                ],
            )?;

            record_stock_movement(
                tx,
                &pid,
                "OPENING",
                0.0,
                stock,
                stock,
                buy,
                Some("demo_seed"),
                Some(&pid),
                Some("SEED-AWAL"),
                "Stok awal data contoh",
                actor,
            )?;

            if let Some((u_name, factor, u_barcode, u_price)) = extra_unit {
                tx.execute(
                    "INSERT INTO product_units (id, product_id, unit_name, conversion_factor, barcode, sell_price, is_default)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
                    params![new_id(), pid, u_name, factor, u_barcode, u_price],
                )?;
            }
            if let Some((min_qty, price, label)) = tier {
                tx.execute(
                    "INSERT INTO price_tiers (id, product_id, unit_name, min_qty, price, label)
                     VALUES (?1, ?2, NULL, ?3, ?4, ?5)",
                    params![new_id(), pid, min_qty, price, label],
                )?;
            }
            product_refs.push((pid, sku.to_string(), name.to_string(), unit.to_string(), buy, sell));
        }

        // Seed 10 days of realistic sample sales for dashboard charts & P&L
        for days_ago in (0..10).rev() {
            let dt = chrono::Utc::now() - chrono::Duration::days(days_ago);
            let ts = dt.format("%Y-%m-%dT10:15:00Z").to_string();
            let date_compact = dt.format("%Y%m%d").to_string();
            let inv = format!("INV-{date_compact}-90{:02}", days_ago);
            let sale_id = new_id();

            let p1 = &product_refs[(days_ago as usize * 3) % product_refs.len()];
            let p2 = &product_refs[(days_ago as usize * 5 + 1) % product_refs.len()];
            let p3 = &product_refs[(days_ago as usize * 2 + 10) % product_refs.len()];

            let qty1 = 2.0 + (days_ago % 3) as f64;
            let qty2 = 3.0;
            let qty3 = 4.0;
            let l1 = (qty1 * p1.5 as f64).round() as i64;
            let l2 = (qty2 * p2.5 as f64).round() as i64;
            let l3 = (qty3 * p3.5 as f64).round() as i64;
            let grand = l1 + l2 + l3;
            let hpp = ((qty1 * p1.4 as f64) + (qty2 * p2.4 as f64) + (qty3 * p3.4 as f64)).round() as i64;
            let method = match days_ago % 3 {
                0 => "CASH",
                1 => "QRIS",
                _ => "TRANSFER",
            };
            let (cust_id, cust_name) = if days_ago == 1 {
                (Some(cust_ids[0].0.as_str()), cust_ids[0].1.as_str())
            } else {
                (None, "Pelanggan Umum")
            };

            tx.execute(
                "INSERT INTO sales (
                    id, invoice_no, user_id, user_name, customer_id, customer_name,
                    status, subtotal, grand_total, hpp_total, paid_total, debt_amount,
                    change_amount, notes, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'COMPLETED', ?7, ?7, ?8, ?7, 0, 0, 'Transaksi contoh', ?9, ?9)",
                params![sale_id, inv, actor.user_id, actor.full_name, cust_id, cust_name, grand, hpp, ts],
            )?;

            for (p, q, lt) in [(p1, qty1, l1), (p2, qty2, l2), (p3, qty3, l3)] {
                tx.execute(
                    "INSERT INTO sale_items (
                        id, sale_id, product_id, product_sku, product_name, unit_name,
                        conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                        discount_amount, line_total
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7, ?8, ?9, 0, ?10)",
                    params![new_id(), sale_id, p.0, p.1, p.2, p.3, q, p.5, p.4, lt],
                )?;
            }

            tx.execute(
                "INSERT INTO sale_payments (id, sale_id, method, amount, reference, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'DEMO', ?5)",
                params![new_id(), sale_id, method, grand, ts],
            )?;
        }

        // Sample outstanding customer debt record matching Warung Bu Sari
        let debt_sale_id = new_id();
        let debt_due = (chrono::Local::now() + chrono::Duration::days(7))
            .format("%Y-%m-%d")
            .to_string();
        tx.execute(
            "INSERT INTO sales (
                id, invoice_no, user_id, user_name, customer_id, customer_name,
                status, subtotal, grand_total, hpp_total, paid_total, debt_amount,
                change_amount, due_date, notes, created_at, updated_at
            ) VALUES (?1, 'INV-DEMO-KB01', ?2, ?3, ?4, ?5, 'COMPLETED', 450000, 450000, 396000, 0, 450000, 0, ?6, 'Kasbon belanja mingguan warung', ?7, ?7)",
            params![debt_sale_id, actor.user_id, actor.full_name, cust_ids[0].0, cust_ids[0].1, debt_due, now],
        )?;
        tx.execute(
            "INSERT INTO sale_payments (id, sale_id, method, amount, reference, created_at)
             VALUES (?1, ?2, 'DEBT', 450000, 'KASBON', ?3)",
            params![new_id(), debt_sale_id, now],
        )?;

        // Sample cash expenses (proporsional agar Laba Bersih demo positif jelas di semua periode)
        let three_days_ago = (chrono::Local::now() - chrono::Duration::days(3))
            .format("%Y-%m-%d")
            .to_string();
        let expenses = [
            (
                "EXPENSE",
                "Listrik & Air",
                50_000i64,
                "Bayar token listrik toko",
                three_days_ago.as_str(),
            ),
            (
                "EXPENSE",
                "Plastik & Kemasan",
                15_000i64,
                "Kantong kresek & kertas struk thermal",
                today.as_str(),
            ),
            (
                "EXPENSE",
                "Transport",
                10_000i64,
                "Bensin antar pesanan beras",
                today.as_str(),
            ),
        ];
        for (etype, cat, amt, desc, entry_date) in expenses {
            tx.execute(
                "INSERT INTO cash_entries (id, entry_type, category, amount, payment_method, description, entry_date, user_id, user_name, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'CASH', ?5, ?6, ?7, ?8, ?9)",
                params![new_id(), etype, cat, amt, desc, entry_date, actor.user_id, actor.full_name, now],
            )?;
        }

        // Sample supplier payable
        let po_id = new_id();
        tx.execute(
            "INSERT INTO purchases (
                id, purchase_no, supplier_id, supplier_name, user_id, user_name,
                invoice_ref, status, hpp_method, payment_method, subtotal, grand_total,
                paid_amount, debt_amount, due_date, notes, created_at
            ) VALUES (?1, 'PO-DEMO-0001', ?2, 'PT Sumber Pangan Nusantara', ?3, ?4, 'SJ-8821', 'RECEIVED', 'AVERAGE', 'DEBT', 1200000, 1200000, 500000, 700000, ?5, 'Kulakan beras & gula', ?6)",
            params![po_id, sup_ids[0], actor.user_id, actor.full_name, debt_due, now],
        )?;
        tx.execute(
            "UPDATE suppliers SET total_debt = 700000 WHERE id = ?1",
            params![sup_ids[0]],
        )?;

        write_audit(
            tx,
            actor,
            "SEED_DEMO",
            "products",
            None,
            &format!("Memuat {} barang contoh Toko Sembako & Pertanian", product_refs.len()),
            None,
        )?;

        Ok(product_refs.len())
    })
}

/// Daftar SKU produk contoh resmi yang dibuat oleh `seed_demo_data`.
pub const DEMO_PRODUCT_SKUS: &[&str] = &[
    "BRS-001", "BRS-002", "GUL-001", "TPG-001", "TLR-001", "MYK-001", "MYK-002", "KCP-001",
    "GRM-001", "PYD-001", "MIE-001", "MIE-002", "MIE-003", "SRD-001", "MNM-001", "MNM-002",
    "MNM-003", "MNM-004", "PPK-001", "PPK-002", "BNH-001", "OBT-001", "RMH-001", "RMH-002",
];

/// Memeriksa apakah database saat ini masih mengandung data contoh hasil `seed_demo_data`.
/// Mengembalikan `false` pada toko kosong atau setelah `clear_demo_data`, serta menghindari
/// positif palsu bila pemilik toko nyata kebetulan memakai SKU serupa tanpa jejak seeder.
pub fn has_demo_data_conn(conn: &Connection) -> rusqlite::Result<bool> {
    let exists: i64 = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM products
            WHERE sku IN (
                'BRS-001','BRS-002','GUL-001','TPG-001','TLR-001',
                'MYK-001','MYK-002','KCP-001','GRM-001','PYD-001',
                'MIE-001','MIE-002','MIE-003','SRD-001',
                'MNM-001','MNM-002','MNM-003','MNM-004',
                'PPK-001','PPK-002','BNH-001','OBT-001',
                'RMH-001','RMH-002'
            )
            AND description LIKE 'Produk contoh SakuToko - %'
        ) OR EXISTS(
            SELECT 1 FROM stock_movements WHERE reference_type = 'demo_seed'
        ) OR EXISTS(
            SELECT 1 FROM sales WHERE invoice_no = 'INV-DEMO-KB01'
        ) OR EXISTS(
            SELECT 1 FROM purchases WHERE purchase_no = 'PO-DEMO-0001'
        )",
        [],
        |r| r.get(0),
    )?;
    Ok(exists != 0)
}

/// Menghapus seluruh data contoh/transaksional & katalog dalam satu transaksi atomik
/// (hanya untuk Pemilik), sambil mempertahankan profil toko, akun pengguna, rekening toko,
/// perangkat HP terhubung, pengaturan aplikasi (`app_kv`), dan riwayat aktivitas (`audit_logs`).
/// Secara otomatis membuat arsip backup pengaman terlebih dahulu sebelum mengosongkan tabel.
pub fn clear_demo_data(db: &Database, actor: &AuthContext) -> AppResult<BackupInfo> {
    if !actor.role.is_owner() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik yang dapat membersihkan data contoh.".to_string(),
        ));
    }

    // Buat snapshot pengaman penuh sebelum menghapus data operasional.
    let safety_backup = crate::backup::create_backup(
        db,
        None,
        "Backup pengaman otomatis sebelum reset data toko",
        false,
    )?;

    db.with_tx(|tx| {
        // Lepas sementara trigger anti-hapus pada stock_movements di dalam transaksi atomik ini,
        // lalu pasang kembali tepat setelah pembersihan selesai agar integritas kartu stok tetap terjaga.
        tx.execute_batch("DROP TRIGGER IF EXISTS trg_stock_movements_no_delete;")?;

        const TABLES_TO_CLEAR: &[&str] = &[
            "sale_return_items",
            "sale_returns",
            "sale_payments",
            "sale_items",
            "sales",
            "purchase_items",
            "purchases",
            "stock_opname_items",
            "stock_opnames",
            "stock_movements",
            "debt_payments",
            "cash_entries",
            "point_transactions",
            "cashier_shifts",
            "product_bundles",
            "price_tiers",
            "product_units",
            "products",
            "categories",
            "suppliers",
            "customers",
            "doc_sequences",
        ];

        for table in TABLES_TO_CLEAR {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }

        tx.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
             BEFORE DELETE ON stock_movements
             BEGIN
                 SELECT RAISE(ABORT, 'Kartu stok bersifat permanen dan tidak dapat dihapus');
             END;",
        )?;

        write_audit(
            tx,
            actor,
            "CLEAR_DEMO_DATA",
            "store_profile",
            Some("1"),
            "Membersihkan seluruh data contoh (barang, transaksi, dan relasi) untuk mulai dari awal",
            Some(&json!({ "safety_backup": safety_backup.file_name })),
        )?;

        Ok(())
    })?;

    Ok(safety_backup)
}

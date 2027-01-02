use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use serde_json::json;

use crate::db::{new_id, next_doc_no, now_iso, write_audit, Database};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, Category, Customer, DisplayPaymentInfo, HppMethod, LoyaltySettings,
    PointTransaction, StoreBankAccount, StoreProfile, Supplier, UpdateStoreProfileRequest,
    UpsertBankAccountRequest, UpsertCategoryRequest, UpsertCustomerRequest, UpsertSupplierRequest,
};

fn map_store_profile(row: &Row<'_>) -> rusqlite::Result<StoreProfile> {
    let hpp_str: String = row.get("hpp_method")?;
    Ok(StoreProfile {
        id: row.get("id")?,
        name: row.get("name")?,
        tagline: row.get("tagline")?,
        address: row.get("address")?,
        phone: row.get("phone")?,
        npwp: row.get("npwp")?,
        logo_path: row.get("logo_path")?,
        qris_image_path: row.get("qris_image_path")?,
        qris_text: row
            .get::<_, Option<String>>("qris_text")
            .unwrap_or(None)
            .unwrap_or_default(),
        currency: row.get("currency")?,
        tax_enabled: row.get::<_, i64>("tax_enabled")? != 0,
        tax_percent: row.get("tax_percent")?,
        receipt_header: row.get("receipt_header")?,
        receipt_footer: row.get("receipt_footer")?,
        receipt_paper_width: row.get("receipt_paper_width")?,
        receipt_show_logo: row.get::<_, i64>("receipt_show_logo")? != 0,
        receipt_show_cashier: row.get::<_, i64>("receipt_show_cashier")? != 0,
        receipt_show_barcode: row.get::<_, i64>("receipt_show_barcode")? != 0,
        receipt_show_qr: row.get::<_, i64>("receipt_show_qr")? != 0,
        receipt_qr_text: row.get("receipt_qr_text")?,
        printer_mode: row.get("printer_mode")?,
        printer_name: row.get("printer_name")?,
        open_cash_drawer: row.get::<_, i64>("open_cash_drawer")? != 0,
        auto_backup_enabled: row.get::<_, i64>("auto_backup_enabled")? != 0,
        auto_backup_keep: row.get("auto_backup_keep")?,
        last_auto_backup_at: row.get("last_auto_backup_at")?,
        hpp_method: HppMethod::parse(&hpp_str),
        onboarding_completed: row.get::<_, i64>("onboarding_completed")? != 0,
        invoice_prefix: row.get("invoice_prefix")?,
        purchase_prefix: row.get("purchase_prefix")?,
        return_prefix: row.get("return_prefix")?,
        opname_prefix: row.get("opname_prefix")?,
        updated_at: row.get("updated_at")?,
        has_demo_data: false,
    })
}

fn load_store_profile_conn(conn: &Connection) -> AppResult<StoreProfile> {
    let mut profile = conn.query_row(
        "SELECT * FROM store_profile WHERE id = 1",
        [],
        map_store_profile,
    )?;
    profile.has_demo_data = crate::auth::has_demo_data_conn(conn)?;
    Ok(profile)
}

pub fn get_store_profile(db: &Database) -> AppResult<StoreProfile> {
    db.with_conn(load_store_profile_conn)
}

pub fn update_store_profile(
    db: &Database,
    actor: &AuthContext,
    req: &UpdateStoreProfileRequest,
) -> AppResult<StoreProfile> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah pengaturan toko.".to_string(),
        ));
    }

    db.with_tx(|tx| {
        let cur = tx.query_row(
            "SELECT * FROM store_profile WHERE id = 1",
            [],
            map_store_profile,
        )?;

        let tax_percent = req.tax_percent.unwrap_or(cur.tax_percent);
        if !(0.0..=100.0).contains(&tax_percent) {
            return Err(AppError::Validation(
                "Persentase pajak harus antara 0% sampai 100%.".to_string(),
            ));
        }
        let paper_width = req
            .receipt_paper_width
            .as_deref()
            .unwrap_or(&cur.receipt_paper_width);
        if paper_width != "58mm" && paper_width != "80mm" {
            return Err(AppError::Validation(
                "Lebar kertas struk harus 58mm atau 80mm.".to_string(),
            ));
        }
        let printer_mode = req.printer_mode.as_deref().unwrap_or(&cur.printer_mode);
        if printer_mode != "browser" && printer_mode != "escpos" {
            return Err(AppError::Validation(
                "Mode printer harus cetak lewat browser atau cetak langsung printer struk."
                    .to_string(),
            ));
        }
        let keep = req
            .auto_backup_keep
            .unwrap_or(cur.auto_backup_keep)
            .clamp(1, 365);
        let hpp = req.hpp_method.unwrap_or(cur.hpp_method);
        let now = now_iso();

        let new_name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&cur.name);

        let new_qris_image_path: Option<String> = if req.clear_qris_image == Some(true) {
            None
        } else if let Some(ref p) = req.qris_image_path {
            let trimmed = p.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        } else {
            cur.qris_image_path.clone()
        };

        tx.execute(
            "UPDATE store_profile SET
                name = ?1, tagline = ?2, address = ?3, phone = ?4, npwp = ?5,
                logo_path = ?6, qris_image_path = ?7, qris_text = ?8, tax_enabled = ?9, tax_percent = ?10,
                receipt_header = ?11, receipt_footer = ?12, receipt_paper_width = ?13,
                receipt_show_logo = ?14, receipt_show_cashier = ?15,
                receipt_show_barcode = ?16, receipt_show_qr = ?17, receipt_qr_text = ?18,
                printer_mode = ?19, printer_name = ?20, open_cash_drawer = ?21,
                auto_backup_enabled = ?22, auto_backup_keep = ?23, hpp_method = ?24,
                invoice_prefix = ?25, purchase_prefix = ?26, return_prefix = ?27,
                opname_prefix = ?28, updated_at = ?29
             WHERE id = 1",
            params![
                new_name,
                req.tagline.as_deref().unwrap_or(&cur.tagline).trim(),
                req.address.as_deref().unwrap_or(&cur.address).trim(),
                req.phone.as_deref().unwrap_or(&cur.phone).trim(),
                req.npwp.as_deref().unwrap_or(&cur.npwp).trim(),
                req.logo_path.as_ref().or(cur.logo_path.as_ref()),
                new_qris_image_path,
                req.qris_text.as_deref().unwrap_or(&cur.qris_text).trim(),
                i64::from(req.tax_enabled.unwrap_or(cur.tax_enabled)),
                tax_percent,
                req.receipt_header.as_deref().unwrap_or(&cur.receipt_header),
                req.receipt_footer.as_deref().unwrap_or(&cur.receipt_footer),
                paper_width,
                i64::from(req.receipt_show_logo.unwrap_or(cur.receipt_show_logo)),
                i64::from(req.receipt_show_cashier.unwrap_or(cur.receipt_show_cashier)),
                i64::from(req.receipt_show_barcode.unwrap_or(cur.receipt_show_barcode)),
                i64::from(req.receipt_show_qr.unwrap_or(cur.receipt_show_qr)),
                req.receipt_qr_text
                    .as_deref()
                    .unwrap_or(&cur.receipt_qr_text)
                    .trim(),
                printer_mode,
                req.printer_name
                    .as_deref()
                    .unwrap_or(&cur.printer_name)
                    .trim(),
                i64::from(req.open_cash_drawer.unwrap_or(cur.open_cash_drawer)),
                i64::from(req.auto_backup_enabled.unwrap_or(cur.auto_backup_enabled)),
                keep,
                hpp.as_str(),
                req.invoice_prefix
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&cur.invoice_prefix),
                req.purchase_prefix
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&cur.purchase_prefix),
                req.return_prefix
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&cur.return_prefix),
                req.opname_prefix
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&cur.opname_prefix),
                now
            ],
        )?;

        let updated = load_store_profile_conn(tx)?;
        write_audit(
            tx,
            actor,
            "STORE_UPDATE",
            "store_profile",
            Some("1"),
            &format!("Profil & pengaturan toko \"{}\" diperbarui", updated.name),
            None,
        )?;
        Ok(updated)
    })
}

pub fn clear_store_logo(db: &Database, actor: &AuthContext) -> AppResult<StoreProfile> {
    if !actor.role.is_owner() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik yang dapat menghapus logo toko.".to_string(),
        ));
    }
    let now = now_iso();
    let (updated, old_logo_path) = db.with_tx(|tx| {
        let old_path: Option<String> = tx
            .query_row(
                "SELECT logo_path FROM store_profile WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        tx.execute(
            "UPDATE store_profile SET logo_path = NULL, updated_at = ?1 WHERE id = 1",
            params![now],
        )?;
        let updated = load_store_profile_conn(tx)?;
        write_audit(
            tx,
            actor,
            "STORE_LOGO_CLEAR",
            "store_profile",
            Some("1"),
            "Logo toko dihapus",
            old_path
                .as_ref()
                .map(|p| json!({ "previous_logo_path": p }))
                .as_ref(),
        )?;
        Ok((updated, old_path))
    })?;

    if let Some(old_path) = old_logo_path {
        let normalized = old_path.trim().replace('\\', "/");
        let rel = normalized
            .trim_start_matches('/')
            .strip_prefix("media/")
            .unwrap_or(normalized.trim_start_matches('/'));
        if rel.starts_with("store/") {
            let _ = crate::media::delete_media_file_if_safe(db.data_dir(), rel);
        }
    }

    Ok(updated)
}

pub fn set_store_qris_image(
    db: &Database,
    actor: &AuthContext,
    rel_path: &str,
) -> AppResult<StoreProfile> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah gambar QRIS toko.".to_string(),
        ));
    }
    let clean = rel_path.trim();
    if clean.is_empty() {
        return Err(AppError::Validation(
            "Lokasi gambar QRIS tidak boleh kosong.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        tx.execute(
            "UPDATE store_profile SET qris_image_path = ?1, updated_at = ?2 WHERE id = 1",
            params![clean, now],
        )?;
        let updated = load_store_profile_conn(tx)?;
        write_audit(
            tx,
            actor,
            "STORE_QRIS_UPDATE",
            "store_profile",
            Some("1"),
            "Gambar QRIS toko diperbarui",
            Some(&json!({ "qris_image_path": clean })),
        )?;
        Ok(updated)
    })
}

pub fn clear_store_qris_image(db: &Database, actor: &AuthContext) -> AppResult<StoreProfile> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menghapus gambar QRIS toko.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        tx.execute(
            "UPDATE store_profile SET qris_image_path = NULL, updated_at = ?1 WHERE id = 1",
            params![now],
        )?;
        let updated = load_store_profile_conn(tx)?;
        write_audit(
            tx,
            actor,
            "STORE_QRIS_CLEAR",
            "store_profile",
            Some("1"),
            "Gambar QRIS toko dihapus",
            None,
        )?;
        Ok(updated)
    })
}

// ---------------------------------------------------------------------------
// Store Bank Accounts (Rekening Bank & E-Wallet Toko)
// ---------------------------------------------------------------------------

pub fn format_bank_account_label(
    bank_name: &str,
    account_number: &str,
    account_holder: &str,
) -> String {
    format!(
        "{} - {} (a.n. {})",
        bank_name.trim(),
        account_number.trim(),
        account_holder.trim()
    )
}

fn map_bank_account(row: &Row<'_>) -> rusqlite::Result<StoreBankAccount> {
    Ok(StoreBankAccount {
        id: row.get("id")?,
        bank_name: row.get("bank_name")?,
        account_number: row.get("account_number")?,
        account_holder: row.get("account_holder")?,
        notes: row.get("notes")?,
        is_default: row.get::<_, i64>("is_default")? != 0,
        is_active: row.get::<_, i64>("is_active")? != 0,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn validate_bank_account_req(req: &UpsertBankAccountRequest) -> AppResult<(&str, &str, &str)> {
    let bank_name = req.bank_name.trim();
    if bank_name.is_empty() {
        return Err(AppError::Validation(
            "Nama bank atau e-wallet wajib diisi.".to_string(),
        ));
    }
    let account_number = req.account_number.trim();
    if account_number.is_empty() {
        return Err(AppError::Validation(
            "Nomor rekening wajib diisi.".to_string(),
        ));
    }
    let account_holder = req.account_holder.trim();
    if account_holder.is_empty() {
        return Err(AppError::Validation(
            "Atas nama pemilik rekening wajib diisi.".to_string(),
        ));
    }
    Ok((bank_name, account_number, account_holder))
}

/// Memastikan selalu ada tepat satu rekening utama (`is_default = 1`) apabila ada rekening aktif.
fn promote_next_default_if_needed(
    tx: &Transaction<'_>,
    prefer_other_than: Option<&str>,
    now: &str,
) -> AppResult<()> {
    let default_active_count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM store_bank_accounts WHERE is_active = 1 AND is_default = 1",
        [],
        |r| r.get(0),
    )?;
    if default_active_count > 0 {
        return Ok(());
    }

    let next_id: Option<String> = if let Some(excluded) = prefer_other_than {
        tx.query_row(
            "SELECT id FROM store_bank_accounts
             WHERE is_active = 1 AND id != ?1
             ORDER BY sort_order ASC, created_at DESC, id ASC
             LIMIT 1",
            params![excluded],
            |r| r.get(0),
        )
        .optional()?
        .or_else(|| {
            tx.query_row(
                "SELECT id FROM store_bank_accounts
                 WHERE is_active = 1
                 ORDER BY sort_order ASC, created_at DESC, id ASC
                 LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
        })
    } else {
        tx.query_row(
            "SELECT id FROM store_bank_accounts
             WHERE is_active = 1
             ORDER BY sort_order ASC, created_at DESC, id ASC
             LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?
    };

    if let Some(promoted_id) = next_id {
        tx.execute(
            "UPDATE store_bank_accounts SET is_default = 1, updated_at = ?1 WHERE id = ?2",
            params![now, promoted_id],
        )?;
    }
    Ok(())
}

pub fn list_bank_accounts(
    db: &Database,
    include_inactive: bool,
) -> AppResult<Vec<StoreBankAccount>> {
    db.with_conn(|conn| list_bank_accounts_conn(conn, include_inactive))
}

fn list_bank_accounts_conn(
    conn: &Connection,
    include_inactive: bool,
) -> AppResult<Vec<StoreBankAccount>> {
    let sql = if include_inactive {
        "SELECT * FROM store_bank_accounts
         ORDER BY is_active DESC, is_default DESC, sort_order ASC, created_at DESC, id ASC"
    } else {
        "SELECT * FROM store_bank_accounts
         WHERE is_active = 1
         ORDER BY is_default DESC, sort_order ASC, created_at DESC, id ASC"
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt
        .query_map([], map_bank_account)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_bank_account_conn(conn: &Connection, id: &str) -> AppResult<Option<StoreBankAccount>> {
    conn.query_row(
        "SELECT * FROM store_bank_accounts WHERE id = ?1",
        params![id],
        map_bank_account,
    )
    .optional()
    .map_err(Into::into)
}

pub fn get_bank_account(db: &Database, id: &str) -> AppResult<StoreBankAccount> {
    db.with_conn(|conn| {
        get_bank_account_conn(conn, id)?
            .ok_or_else(|| AppError::NotFound("Rekening toko tidak ditemukan.".to_string()))
    })
}

pub fn create_bank_account(
    db: &Database,
    actor: &AuthContext,
    req: &UpsertBankAccountRequest,
) -> AppResult<StoreBankAccount> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menambah rekening toko.".to_string(),
        ));
    }
    let (bank_name, account_number, account_holder) = validate_bank_account_req(req)?;
    let id = new_id();
    let now = now_iso();

    db.with_tx(|tx| {
        let active_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM store_bank_accounts WHERE is_active = 1",
            [],
            |r| r.get(0),
        )?;
        let effective_default = req.is_active && (req.is_default || active_count == 0);
        if effective_default {
            tx.execute(
                "UPDATE store_bank_accounts SET is_default = 0, updated_at = ?1 WHERE is_default = 1",
                params![now],
            )?;
        }

        tx.execute(
            "INSERT INTO store_bank_accounts (
                id, bank_name, account_number, account_holder, notes,
                is_default, is_active, sort_order, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            params![
                id,
                bank_name,
                account_number,
                account_holder,
                req.notes.trim(),
                i64::from(effective_default),
                i64::from(req.is_active),
                req.sort_order,
                now,
            ],
        )?;

        promote_next_default_if_needed(tx, None, &now)?;

        let created = tx.query_row(
            "SELECT * FROM store_bank_accounts WHERE id = ?1",
            params![id],
            map_bank_account,
        )?;
        write_audit(
            tx,
            actor,
            "BANK_ACCOUNT_CREATE",
            "store_bank_account",
            Some(&id),
            &format!(
                "Tambah rekening toko \"{}\"",
                format_bank_account_label(bank_name, account_number, account_holder)
            ),
            Some(&json!({
                "bank_name": bank_name,
                "account_number": account_number,
                "is_default": created.is_default,
                "is_active": created.is_active,
            })),
        )?;
        Ok(created)
    })
}

pub fn update_bank_account(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpsertBankAccountRequest,
) -> AppResult<StoreBankAccount> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah rekening toko.".to_string(),
        ));
    }
    let (bank_name, account_number, account_holder) = validate_bank_account_req(req)?;
    let now = now_iso();

    db.with_tx(|tx| {
        let existing = get_bank_account_conn(tx, id)?
            .ok_or_else(|| AppError::NotFound("Rekening toko tidak ditemukan.".to_string()))?;

        let effective_default = req.is_active && req.is_default;
        if effective_default {
            tx.execute(
                "UPDATE store_bank_accounts SET is_default = 0, updated_at = ?1
                 WHERE is_default = 1 AND id != ?2",
                params![now, id],
            )?;
        }

        tx.execute(
            "UPDATE store_bank_accounts SET
                bank_name = ?1, account_number = ?2, account_holder = ?3, notes = ?4,
                is_default = ?5, is_active = ?6, sort_order = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                bank_name,
                account_number,
                account_holder,
                req.notes.trim(),
                i64::from(effective_default),
                i64::from(req.is_active),
                req.sort_order,
                now,
                id,
            ],
        )?;

        let prefer_other = if existing.is_default && !effective_default {
            Some(id)
        } else {
            None
        };
        promote_next_default_if_needed(tx, prefer_other, &now)?;

        let updated = tx.query_row(
            "SELECT * FROM store_bank_accounts WHERE id = ?1",
            params![id],
            map_bank_account,
        )?;
        write_audit(
            tx,
            actor,
            "BANK_ACCOUNT_UPDATE",
            "store_bank_account",
            Some(id),
            &format!(
                "Perbarui rekening toko \"{}\"",
                format_bank_account_label(bank_name, account_number, account_holder)
            ),
            Some(&json!({
                "bank_name": bank_name,
                "account_number": account_number,
                "is_default": updated.is_default,
                "is_active": updated.is_active,
            })),
        )?;
        Ok(updated)
    })
}

pub fn delete_bank_account(db: &Database, actor: &AuthContext, id: &str) -> AppResult<()> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menghapus rekening toko.".to_string(),
        ));
    }
    let now = now_iso();

    db.with_tx(|tx| {
        let existing = get_bank_account_conn(tx, id)?
            .ok_or_else(|| AppError::NotFound("Rekening toko tidak ditemukan.".to_string()))?;

        tx.execute("DELETE FROM store_bank_accounts WHERE id = ?1", params![id])?;
        if existing.is_default {
            promote_next_default_if_needed(tx, None, &now)?;
        }

        write_audit(
            tx,
            actor,
            "BANK_ACCOUNT_DELETE",
            "store_bank_account",
            Some(id),
            &format!(
                "Hapus rekening toko \"{}\"",
                format_bank_account_label(
                    &existing.bank_name,
                    &existing.account_number,
                    &existing.account_holder
                )
            ),
            None,
        )?;
        Ok(())
    })
}

/// Mengambil informasi pembayaran publik non-sensitif untuk Layar Pembeli (Customer Display).
pub fn get_display_payment_info(db: &Database) -> AppResult<DisplayPaymentInfo> {
    db.with_conn(|conn| {
        let profile = conn.query_row(
            "SELECT * FROM store_profile WHERE id = 1",
            [],
            map_store_profile,
        )?;
        let bank_accounts = list_bank_accounts_conn(conn, false)?;
        Ok(DisplayPaymentInfo {
            store_name: profile.name,
            store_tagline: profile.tagline,
            logo_path: profile.logo_path,
            qris_image_path: profile.qris_image_path,
            qris_text: profile.qris_text.clone(),
            receipt_qr_text: profile.qris_text,
            bank_accounts,
        })
    })
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

pub fn list_categories(db: &Database, include_inactive: bool) -> AppResult<Vec<Category>> {
    db.with_conn(|conn| {
        let sql = if include_inactive {
            "SELECT c.id, c.name, c.description, c.sort_order, c.is_active,
                    COUNT(p.id) AS product_count,
                    c.created_at, c.updated_at
             FROM categories c
             LEFT JOIN products p ON p.category_id = c.id AND p.is_active = 1
             GROUP BY c.id
             ORDER BY c.sort_order ASC, c.created_at DESC, c.name ASC"
        } else {
            "SELECT c.id, c.name, c.description, c.sort_order, c.is_active,
                    COUNT(p.id) AS product_count,
                    c.created_at, c.updated_at
             FROM categories c
             LEFT JOIN products p ON p.category_id = c.id AND p.is_active = 1
             WHERE c.is_active = 1
             GROUP BY c.id
             ORDER BY c.sort_order ASC, c.created_at DESC, c.name ASC"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |row| {
            Ok(Category {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                sort_order: row.get(3)?,
                is_active: row.get::<_, i64>(4)? != 0,
                product_count: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn create_category(
    db: &Database,
    actor: &AuthContext,
    req: &UpsertCategoryRequest,
) -> AppResult<Category> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menambah kategori.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama kategori wajib diisi.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        tx.execute(
            "INSERT INTO categories (id, name, description, sort_order, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, name, req.description.trim(), req.sort_order, i64::from(req.is_active), now],
        )?;
        write_audit(
            tx,
            actor,
            "CATEGORY_CREATE",
            "category",
            Some(&id),
            &format!("Tambah kategori \"{name}\""),
            None,
        )?;
        Ok(Category {
            id,
            name: name.to_string(),
            description: req.description.trim().to_string(),
            sort_order: req.sort_order,
            is_active: req.is_active,
            product_count: 0,
            created_at: now.clone(),
            updated_at: now,
        })
    })
}

pub fn update_category(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpsertCategoryRequest,
) -> AppResult<Category> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah kategori.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama kategori wajib diisi.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let changed = tx.execute(
            "UPDATE categories SET name = ?1, description = ?2, sort_order = ?3, is_active = ?4, updated_at = ?5 WHERE id = ?6",
            params![name, req.description.trim(), req.sort_order, i64::from(req.is_active), now, id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("Kategori tidak ditemukan.".to_string()));
        }
        let product_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM products WHERE category_id = ?1 AND is_active = 1",
            params![id],
            |r| r.get(0),
        )?;
        let created_at: String = tx.query_row(
            "SELECT created_at FROM categories WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        write_audit(
            tx,
            actor,
            "CATEGORY_UPDATE",
            "category",
            Some(id),
            &format!("Perbarui kategori \"{name}\""),
            None,
        )?;
        Ok(Category {
            id: id.to_string(),
            name: name.to_string(),
            description: req.description.trim().to_string(),
            sort_order: req.sort_order,
            is_active: req.is_active,
            product_count,
            created_at,
            updated_at: now,
        })
    })
}

pub fn delete_category(db: &Database, actor: &AuthContext, id: &str) -> AppResult<()> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menghapus kategori.".to_string(),
        ));
    }
    db.with_tx(|tx| {
        let name: Option<String> = tx
            .query_row(
                "SELECT name FROM categories WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(name) = name else {
            return Err(AppError::NotFound("Kategori tidak ditemukan.".to_string()));
        };
        tx.execute(
            "UPDATE products SET category_id = NULL WHERE category_id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM categories WHERE id = ?1", params![id])?;
        write_audit(
            tx,
            actor,
            "CATEGORY_DELETE",
            "category",
            Some(id),
            &format!("Hapus kategori \"{name}\""),
            None,
        )?;
        Ok(())
    })
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

fn map_supplier(row: &Row<'_>) -> rusqlite::Result<Supplier> {
    Ok(Supplier {
        id: row.get("id")?,
        code: row.get("code")?,
        name: row.get("name")?,
        contact_person: row.get("contact_person")?,
        phone: row.get("phone")?,
        address: row.get("address")?,
        notes: row.get("notes")?,
        total_debt: row.get("total_debt")?,
        is_active: row.get::<_, i64>("is_active")? != 0,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn list_suppliers(
    db: &Database,
    search: Option<&str>,
    include_inactive: bool,
) -> AppResult<Vec<Supplier>> {
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if !include_inactive {
            clauses.push("is_active = 1".to_string());
        }
        if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push(
                "(name LIKE ? OR code LIKE ? OR phone LIKE ? OR contact_person LIKE ?)".to_string(),
            );
            let like = format!("%{q}%");
            for _ in 0..4 {
                args.push(Box::new(like.clone()));
            }
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!("SELECT * FROM suppliers {where_sql} ORDER BY created_at DESC, id DESC");
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), map_supplier)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get_supplier(db: &Database, id: &str) -> AppResult<Supplier> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT * FROM suppliers WHERE id = ?1",
            params![id],
            map_supplier,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Suplier tidak ditemukan.".to_string()))
    })
}

pub fn create_supplier(
    db: &Database,
    actor: &AuthContext,
    req: &UpsertSupplierRequest,
) -> AppResult<Supplier> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menambah suplier.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama suplier wajib diisi.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        let code = match req.code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(c) => c.to_string(),
            None => next_doc_no(tx, "SUP")?,
        };
        tx.execute(
            "INSERT INTO suppliers (id, code, name, contact_person, phone, address, notes, total_debt, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?9)",
            params![
                id,
                code,
                name,
                req.contact_person.trim(),
                req.phone.trim(),
                req.address.trim(),
                req.notes.trim(),
                i64::from(req.is_active),
                now
            ],
        )?;
        let sup = tx.query_row("SELECT * FROM suppliers WHERE id = ?1", params![id], map_supplier)?;
        write_audit(
            tx,
            actor,
            "SUPPLIER_CREATE",
            "supplier",
            Some(&id),
            &format!("Tambah suplier \"{name}\""),
            None,
        )?;
        Ok(sup)
    })
}

pub fn update_supplier(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpsertSupplierRequest,
) -> AppResult<Supplier> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah data suplier.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama suplier wajib diisi.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let existing: Supplier = tx
            .query_row("SELECT * FROM suppliers WHERE id = ?1", params![id], map_supplier)
            .optional()?
            .ok_or_else(|| AppError::NotFound("Suplier tidak ditemukan.".to_string()))?;
        let code = req
            .code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.code);
        tx.execute(
            "UPDATE suppliers SET code = ?1, name = ?2, contact_person = ?3, phone = ?4, address = ?5, notes = ?6, is_active = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                code,
                name,
                req.contact_person.trim(),
                req.phone.trim(),
                req.address.trim(),
                req.notes.trim(),
                i64::from(req.is_active),
                now,
                id
            ],
        )?;
        let sup = tx.query_row("SELECT * FROM suppliers WHERE id = ?1", params![id], map_supplier)?;
        write_audit(
            tx,
            actor,
            "SUPPLIER_UPDATE",
            "supplier",
            Some(id),
            &format!("Perbarui suplier \"{name}\""),
            None,
        )?;
        Ok(sup)
    })
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

fn map_customer(row: &Row<'_>) -> rusqlite::Result<Customer> {
    Ok(Customer {
        id: row.get("id")?,
        code: row.get("code")?,
        name: row.get("name")?,
        phone: row.get("phone")?,
        address: row.get("address")?,
        notes: row.get("notes")?,
        credit_limit: row.get("credit_limit")?,
        total_debt: row.get("total_debt")?,
        points: row.get("points")?,
        is_active: row.get::<_, i64>("is_active")? != 0,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn list_customers(
    db: &Database,
    search: Option<&str>,
    include_inactive: bool,
) -> AppResult<Vec<Customer>> {
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if !include_inactive {
            clauses.push("is_active = 1".to_string());
        }
        if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("(name LIKE ? OR code LIKE ? OR phone LIKE ?)".to_string());
            let like = format!("%{q}%");
            for _ in 0..3 {
                args.push(Box::new(like.clone()));
            }
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!("SELECT * FROM customers {where_sql} ORDER BY created_at DESC, id DESC");
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), map_customer)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn get_customer(db: &Database, id: &str) -> AppResult<Customer> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT * FROM customers WHERE id = ?1",
            params![id],
            map_customer,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Pelanggan tidak ditemukan.".to_string()))
    })
}

pub fn create_customer(
    db: &Database,
    actor: &AuthContext,
    req: &UpsertCustomerRequest,
) -> AppResult<Customer> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama pelanggan wajib diisi.".to_string(),
        ));
    }
    if req.credit_limit < 0 {
        return Err(AppError::Validation(
            "Limit kasbon tidak boleh negatif.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        let code = match req.code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(c) => c.to_string(),
            None => next_doc_no(tx, "PLG")?,
        };
        tx.execute(
            "INSERT INTO customers (id, code, name, phone, address, notes, credit_limit, total_debt, points, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, ?8, ?9, ?9)",
            params![
                id,
                code,
                name,
                req.phone.trim(),
                req.address.trim(),
                req.notes.trim(),
                req.credit_limit,
                i64::from(req.is_active),
                now
            ],
        )?;
        let c = tx.query_row("SELECT * FROM customers WHERE id = ?1", params![id], map_customer)?;
        write_audit(
            tx,
            actor,
            "CUSTOMER_CREATE",
            "customer",
            Some(&id),
            &format!("Tambah pelanggan \"{name}\""),
            Some(&json!({ "credit_limit": req.credit_limit })),
        )?;
        Ok(c)
    })
}

pub fn update_customer(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpsertCustomerRequest,
) -> AppResult<Customer> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(
            "Nama pelanggan wajib diisi.".to_string(),
        ));
    }
    if req.credit_limit < 0 {
        return Err(AppError::Validation(
            "Limit kasbon tidak boleh negatif.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let existing: Customer = tx
            .query_row("SELECT * FROM customers WHERE id = ?1", params![id], map_customer)
            .optional()?
            .ok_or_else(|| AppError::NotFound("Pelanggan tidak ditemukan.".to_string()))?;
        let code = req
            .code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.code);
        tx.execute(
            "UPDATE customers SET code = ?1, name = ?2, phone = ?3, address = ?4, notes = ?5, credit_limit = ?6, is_active = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                code,
                name,
                req.phone.trim(),
                req.address.trim(),
                req.notes.trim(),
                req.credit_limit,
                i64::from(req.is_active),
                now,
                id
            ],
        )?;
        let c = tx.query_row("SELECT * FROM customers WHERE id = ?1", params![id], map_customer)?;
        write_audit(
            tx,
            actor,
            "CUSTOMER_UPDATE",
            "customer",
            Some(id),
            &format!("Perbarui pelanggan \"{name}\""),
            Some(&json!({ "credit_limit": req.credit_limit })),
        )?;
        Ok(c)
    })
}

// ---------------------------------------------------------------------------
// Customer Loyalty Points (Poin Member)
// ---------------------------------------------------------------------------

pub fn get_loyalty_settings_conn(conn: &Connection) -> LoyaltySettings {
    let read_kv = |key: &str| -> Option<String> {
        conn.query_row(
            "SELECT value FROM app_kv WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten()
    };

    let enabled = read_kv("loyalty_enabled")
        .map(|v| v != "0" && !v.eq_ignore_ascii_case("false"))
        .unwrap_or(true);
    let earn_per_rp = read_kv("loyalty_earn_per_rp")
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(10_000);
    let point_value_rp = read_kv("loyalty_point_value_rp")
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&v| v >= 0)
        .unwrap_or(100);

    LoyaltySettings {
        enabled,
        earn_per_rp,
        point_value_rp,
    }
}

pub fn get_loyalty_settings(db: &Database) -> AppResult<LoyaltySettings> {
    db.with_conn(|conn| Ok(get_loyalty_settings_conn(conn)))
}

pub fn update_loyalty_settings(
    db: &Database,
    actor: &AuthContext,
    req: &LoyaltySettings,
) -> AppResult<LoyaltySettings> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah pengaturan poin member.".to_string(),
        ));
    }
    if req.earn_per_rp <= 0 {
        return Err(AppError::Validation(
            "Nominal belanja per 1 poin harus lebih dari Rp 0.".to_string(),
        ));
    }
    if req.point_value_rp < 0 {
        return Err(AppError::Validation(
            "Nilai tukar per 1 poin tidak boleh negatif.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let pairs = [
            ("loyalty_enabled", if req.enabled { "1" } else { "0" }.to_string()),
            ("loyalty_earn_per_rp", req.earn_per_rp.to_string()),
            ("loyalty_point_value_rp", req.point_value_rp.to_string()),
        ];
        for (k, v) in pairs {
            tx.execute(
                "INSERT INTO app_kv (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![k, v, now],
            )?;
        }
        write_audit(
            tx,
            actor,
            "LOYALTY_SETTINGS_UPDATE",
            "app_kv",
            Some("loyalty"),
            &format!(
                "Atur poin member: aktif={}, per Rp {}, nilai 1 poin = Rp {}",
                req.enabled, req.earn_per_rp, req.point_value_rp
            ),
            None,
        )?;
        Ok(req.clone())
    })
}

pub fn record_point_transaction(
    conn: &Connection,
    customer_id: &str,
    sale_id: Option<&str>,
    delta: i64,
    balance_after: i64,
    reason: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO point_transactions (id, customer_id, sale_id, delta, balance_after, reason, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            new_id(),
            customer_id,
            sale_id,
            delta,
            balance_after,
            reason,
            now_iso()
        ],
    )?;
    Ok(())
}

pub fn list_point_transactions(
    db: &Database,
    customer_id: &str,
    limit: i64,
) -> AppResult<Vec<PointTransaction>> {
    let lim = limit.clamp(1, 200);
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, customer_id, sale_id, delta, balance_after, reason, created_at
             FROM point_transactions
             WHERE customer_id = ?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![customer_id, lim], |r| {
                Ok(PointTransaction {
                    id: r.get(0)?,
                    customer_id: r.get(1)?,
                    sale_id: r.get(2)?,
                    delta: r.get(3)?,
                    balance_after: r.get(4)?,
                    reason: r.get(5)?,
                    created_at: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::db::{new_id, next_doc_no, now_iso, write_audit, Database};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, Category, Customer, HppMethod, LoyaltySettings, PointTransaction, StoreProfile,
    Supplier, UpdateStoreProfileRequest, UpsertCategoryRequest, UpsertCustomerRequest,
    UpsertSupplierRequest,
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
    })
}

pub fn get_store_profile(db: &Database) -> AppResult<StoreProfile> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT * FROM store_profile WHERE id = 1",
            [],
            map_store_profile,
        )
        .map_err(Into::into)
    })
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
                "Lebar kertas struk harus '58mm' atau '80mm'.".to_string(),
            ));
        }
        let printer_mode = req.printer_mode.as_deref().unwrap_or(&cur.printer_mode);
        if printer_mode != "browser" && printer_mode != "escpos" {
            return Err(AppError::Validation(
                "Mode printer harus 'browser' atau 'escpos'.".to_string(),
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

        tx.execute(
            "UPDATE store_profile SET
                name = ?1, tagline = ?2, address = ?3, phone = ?4, npwp = ?5,
                logo_path = ?6, tax_enabled = ?7, tax_percent = ?8,
                receipt_header = ?9, receipt_footer = ?10, receipt_paper_width = ?11,
                receipt_show_logo = ?12, receipt_show_cashier = ?13,
                receipt_show_barcode = ?14, receipt_show_qr = ?15, receipt_qr_text = ?16,
                printer_mode = ?17, printer_name = ?18, open_cash_drawer = ?19,
                auto_backup_enabled = ?20, auto_backup_keep = ?21, hpp_method = ?22,
                invoice_prefix = ?23, purchase_prefix = ?24, return_prefix = ?25,
                opname_prefix = ?26, updated_at = ?27
             WHERE id = 1",
            params![
                new_name,
                req.tagline.as_deref().unwrap_or(&cur.tagline).trim(),
                req.address.as_deref().unwrap_or(&cur.address).trim(),
                req.phone.as_deref().unwrap_or(&cur.phone).trim(),
                req.npwp.as_deref().unwrap_or(&cur.npwp).trim(),
                req.logo_path.as_ref().or(cur.logo_path.as_ref()),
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

        let updated = tx.query_row(
            "SELECT * FROM store_profile WHERE id = 1",
            [],
            map_store_profile,
        )?;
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

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

pub fn list_categories(db: &Database, include_inactive: bool) -> AppResult<Vec<Category>> {
    db.with_conn(|conn| {
        let sql = if include_inactive {
            "SELECT c.id, c.name, c.description, c.sort_order, c.is_active,
                    COUNT(CASE WHEN p.is_active = 1 THEN 1 END) AS product_count,
                    c.created_at, c.updated_at
             FROM categories c
             LEFT JOIN products p ON p.category_id = c.id
             GROUP BY c.id
             ORDER BY c.sort_order ASC, c.created_at DESC, c.name ASC"
        } else {
            "SELECT c.id, c.name, c.description, c.sort_order, c.is_active,
                    COUNT(CASE WHEN p.is_active = 1 THEN 1 END) AS product_count,
                    c.created_at, c.updated_at
             FROM categories c
             LEFT JOIN products p ON p.category_id = c.id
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
        let sql = format!(
            "SELECT * FROM suppliers {where_sql} ORDER BY created_at DESC, rowid DESC, name ASC"
        );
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
        let sql = format!(
            "SELECT * FROM customers {where_sql} ORDER BY created_at DESC, rowid DESC, name ASC"
        );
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

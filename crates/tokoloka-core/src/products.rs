use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::db::{
    new_id, next_doc_no, now_iso, record_stock_movement, round_qty, write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, BarcodeLookupResult, PagedResult, PriceTier, Product, ProductDetail,
    ProductFilter, ProductUnit, UpsertPriceTierInput, UpsertProductRequest, UpsertProductUnitInput,
};

fn map_product(row: &Row<'_>) -> rusqlite::Result<Product> {
    Ok(Product {
        id: row.get("id")?,
        sku: row.get("sku")?,
        barcode: row.get("barcode")?,
        name: row.get("name")?,
        category_id: row.get("category_id")?,
        category_name: row.get("category_name")?,
        base_unit: row.get("base_unit")?,
        buy_price_avg: row.get("buy_price_avg")?,
        buy_price_last: row.get("buy_price_last")?,
        sell_price: row.get("sell_price")?,
        stock_qty: row.get("stock_qty")?,
        min_stock: row.get("min_stock")?,
        rack_location: row.get("rack_location")?,
        description: row.get("description")?,
        image_path: row.get("image_path")?,
        thumb_path: row.get("thumb_path")?,
        expired_date: row.get("expired_date")?,
        is_active: row.get::<_, i64>("is_active")? != 0,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn load_units(conn: &Connection, product_id: &str) -> AppResult<Vec<ProductUnit>> {
    let mut stmt = conn.prepare(
        "SELECT id, product_id, unit_name, conversion_factor, barcode, sell_price, is_default
         FROM product_units WHERE product_id = ?1 ORDER BY conversion_factor ASC, unit_name ASC",
    )?;
    let rows = stmt.query_map(params![product_id], |row| {
        Ok(ProductUnit {
            id: row.get(0)?,
            product_id: row.get(1)?,
            unit_name: row.get(2)?,
            conversion_factor: row.get(3)?,
            barcode: row.get(4)?,
            sell_price: row.get(5)?,
            is_default: row.get::<_, i64>(6)? != 0,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn load_tiers(conn: &Connection, product_id: &str) -> AppResult<Vec<PriceTier>> {
    let mut stmt = conn.prepare(
        "SELECT id, product_id, unit_name, min_qty, price, label
         FROM price_tiers WHERE product_id = ?1 ORDER BY min_qty ASC",
    )?;
    let rows = stmt.query_map(params![product_id], |row| {
        Ok(PriceTier {
            id: row.get(0)?,
            product_id: row.get(1)?,
            unit_name: row.get(2)?,
            min_qty: row.get(3)?,
            price: row.get(4)?,
            label: row.get(5)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_product_detail_conn(conn: &Connection, id: &str) -> AppResult<ProductDetail> {
    let product = conn
        .query_row(
            "SELECT p.*, c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE p.id = ?1",
            params![id],
            map_product,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Produk tidak ditemukan.".to_string()))?;
    let units = load_units(conn, &product.id)?;
    let price_tiers = load_tiers(conn, &product.id)?;
    Ok(ProductDetail {
        product,
        units,
        price_tiers,
    })
}

pub fn get_product_detail(db: &Database, id: &str) -> AppResult<ProductDetail> {
    db.with_conn(|conn| get_product_detail_conn(conn, id))
}

/// Mengubah input pencarian pengguna menjadi query prefix FTS5 yang aman.
pub fn build_fts_query(raw: &str) -> Option<String> {
    let mut terms = Vec::new();
    for token in raw.split_whitespace() {
        let cleaned: String = token
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !cleaned.is_empty() {
            // Quote token agar karakter '-' tidak ditafsirkan sebagai operator NOT di FTS5.
            terms.push(format!("\"{cleaned}\"*"));
        }
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

pub fn list_products(
    db: &Database,
    filter: &ProductFilter,
) -> AppResult<PagedResult<ProductDetail>> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;

    db.with_conn(|conn| {
        let mut clauses: Vec<String> = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let mut join_fts = false;

        if let Some(search) = filter.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(fts_q) = build_fts_query(search) {
                join_fts = true;
                clauses.push("products_fts MATCH ?".to_string());
                args.push(Box::new(fts_q));
            }
        }

        if !filter.include_inactive.unwrap_or(false) {
            clauses.push("p.is_active = 1".to_string());
        }
        if let Some(cat_id) = filter.category_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("p.category_id = ?".to_string());
            args.push(Box::new(cat_id.to_string()));
        }
        if filter.low_stock_only.unwrap_or(false) {
            clauses.push("p.is_active = 1 AND p.stock_qty <= p.min_stock".to_string());
        }
        if let Some(days) = filter.expiring_within_days {
            let cutoff = (chrono::Local::now() + chrono::Duration::days(days.max(0)))
                .format("%Y-%m-%d")
                .to_string();
            clauses.push("p.is_active = 1 AND p.expired_date IS NOT NULL AND p.expired_date != '' AND p.expired_date <= ?".to_string());
            args.push(Box::new(cutoff));
        }

        let from_sql = if join_fts {
            "FROM products_fts JOIN products p ON p.rowid = products_fts.rowid LEFT JOIN categories c ON c.id = p.category_id"
        } else {
            "FROM products p LEFT JOIN categories c ON c.id = p.category_id"
        };

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };

        let order_sql = match filter.sort_by.as_deref().unwrap_or("") {
            "stock_asc" => "ORDER BY p.stock_qty ASC, p.name ASC",
            "stock_desc" => "ORDER BY p.stock_qty DESC, p.name ASC",
            "price_asc" => "ORDER BY p.sell_price ASC, p.name ASC",
            "price_desc" => "ORDER BY p.sell_price DESC, p.name ASC",
            "updated_desc" => "ORDER BY p.updated_at DESC",
            "expiry_asc" => "ORDER BY (p.expired_date IS NULL OR p.expired_date = '') ASC, p.expired_date ASC",
            _ if join_fts => "ORDER BY bm25(products_fts), p.name ASC",
            _ => "ORDER BY p.name ASC",
        };

        let count_sql = format!("SELECT COUNT(*) {from_sql} {where_sql}");
        let count_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, count_refs.as_slice(), |row| row.get(0))?;

        let data_sql = format!(
            "SELECT p.*, c.name AS category_name {from_sql} {where_sql} {order_sql} LIMIT ? OFFSET ?"
        );
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let data_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();

        let mut stmt = conn.prepare(&data_sql)?;
        let rows = stmt.query_map(data_refs.as_slice(), map_product)?;
        let mut items = Vec::new();
        for r in rows {
            let p = r?;
            let units = load_units(conn, &p.id)?;
            let price_tiers = load_tiers(conn, &p.id)?;
            items.push(ProductDetail {
                product: p,
                units,
                price_tiers,
            });
        }
        Ok(PagedResult::new(items, total, page, page_size))
    })
}

/// Mencari produk menggunakan barcode utama, barcode satuan (mis. dus/karung), atau SKU.
pub fn lookup_by_barcode(db: &Database, code: &str) -> AppResult<BarcodeLookupResult> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("Kode barcode kosong.".to_string()));
    }

    db.with_conn(|conn| {
        // 1. Partial unique index lookup on active products.barcode
        let direct_id: Option<String> = conn
            .query_row(
                "SELECT id FROM products
                 WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '' AND barcode = ?1",
                params![trimmed],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(pid) = direct_id {
            let product = get_product_detail_conn(conn, &pid)?;
            return Ok(BarcodeLookupResult {
                product,
                matched_unit: None,
            });
        }

        // 2. Partial unique index lookup on product_units.barcode (e.g. Dus / Karung)
        let unit_match: Option<(String, String)> = conn
            .query_row(
                "SELECT pu.product_id, pu.id
                 FROM product_units pu
                 JOIN products p ON p.id = pu.product_id
                 WHERE p.is_active = 1 AND pu.barcode IS NOT NULL AND pu.barcode != '' AND pu.barcode = ?1",
                params![trimmed],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((pid, uid)) = unit_match {
            let product = get_product_detail_conn(conn, &pid)?;
            let matched_unit = product.units.iter().find(|u| u.id == uid).cloned();
            return Ok(BarcodeLookupResult {
                product,
                matched_unit,
            });
        }

        // 3. Fallback: SKU exact match
        let sku_id: Option<String> = conn
            .query_row(
                "SELECT id FROM products WHERE is_active = 1 AND sku = ?1",
                params![trimmed],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(pid) = sku_id {
            let product = get_product_detail_conn(conn, &pid)?;
            return Ok(BarcodeLookupResult {
                product,
                matched_unit: None,
            });
        }

        Err(AppError::NotFound(format!(
            "Produk dengan barcode/SKU \"{trimmed}\" tidak ditemukan."
        )))
    })
}

fn save_units_and_tiers(
    conn: &Connection,
    product_id: &str,
    units: Option<&[UpsertProductUnitInput]>,
    tiers: Option<&[UpsertPriceTierInput]>,
) -> AppResult<()> {
    if let Some(unit_list) = units {
        conn.execute(
            "DELETE FROM product_units WHERE product_id = ?1",
            params![product_id],
        )?;
        for u in unit_list {
            let name = u.unit_name.trim();
            if name.is_empty() {
                return Err(AppError::Validation(
                    "Nama satuan tambahan wajib diisi.".to_string(),
                ));
            }
            if u.conversion_factor <= 0.0 {
                return Err(AppError::Validation(format!(
                    "Faktor konversi satuan \"{name}\" harus lebih dari 0."
                )));
            }
            if u.sell_price < 0 {
                return Err(AppError::Validation(format!(
                    "Harga jual satuan \"{name}\" tidak boleh negatif."
                )));
            }
            let bc = u
                .barcode
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            conn.execute(
                "INSERT INTO product_units (id, product_id, unit_name, conversion_factor, barcode, sell_price, is_default)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    new_id(),
                    product_id,
                    name,
                    round_qty(u.conversion_factor),
                    bc,
                    u.sell_price,
                    i64::from(u.is_default),
                ],
            )?;
        }
    }

    if let Some(tier_list) = tiers {
        conn.execute(
            "DELETE FROM price_tiers WHERE product_id = ?1",
            params![product_id],
        )?;
        for t in tier_list {
            if t.min_qty <= 0.0 {
                return Err(AppError::Validation(
                    "Jumlah minimum harga grosir harus lebih dari 0.".to_string(),
                ));
            }
            if t.price < 0 {
                return Err(AppError::Validation(
                    "Harga grosir tidak boleh negatif.".to_string(),
                ));
            }
            let u_name = t
                .unit_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            conn.execute(
                "INSERT INTO price_tiers (id, product_id, unit_name, min_qty, price, label)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    new_id(),
                    product_id,
                    u_name,
                    round_qty(t.min_qty),
                    t.price,
                    t.label.trim(),
                ],
            )?;
        }
    }
    Ok(())
}

pub fn create_product(
    db: &Database,
    actor: &AuthContext,
    req: &UpsertProductRequest,
) -> AppResult<ProductDetail> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menambah produk.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Nama produk wajib diisi.".to_string()));
    }
    if req.buy_price_avg < 0 || req.sell_price < 0 || req.min_stock < 0.0 {
        return Err(AppError::Validation(
            "Harga beli, harga jual, dan stok minimum tidak boleh negatif.".to_string(),
        ));
    }

    let id = new_id();
    let now = now_iso();
    let buy_last = req.buy_price_last.unwrap_or(req.buy_price_avg).max(0);
    let barcode = req
        .barcode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let expired_date = req
        .expired_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let category_id = req
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let base_unit = if req.base_unit.trim().is_empty() {
        "Pcs"
    } else {
        req.base_unit.trim()
    };

    db.with_tx(|tx| {
        let sku = match req.sku.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => s.to_string(),
            None => next_doc_no(tx, "PRD")?,
        };
        let initial_stock = round_qty(req.stock_qty);

        tx.execute(
            "INSERT INTO products (
                id, sku, barcode, name, category_id, base_unit,
                buy_price_avg, buy_price_last, sell_price, stock_qty, min_stock,
                rack_location, description, image_path, thumb_path, expired_date,
                is_active, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)",
            params![
                id,
                sku,
                barcode,
                name,
                category_id,
                base_unit,
                req.buy_price_avg,
                buy_last,
                req.sell_price,
                initial_stock,
                round_qty(req.min_stock),
                req.rack_location.trim(),
                req.description.trim(),
                req.image_path.as_deref().filter(|s| !s.is_empty()),
                req.thumb_path.as_deref().filter(|s| !s.is_empty()),
                expired_date,
                i64::from(req.is_active),
                now,
            ],
        )?;

        save_units_and_tiers(tx, &id, req.units.as_deref(), req.price_tiers.as_deref())?;

        if initial_stock != 0.0 {
            record_stock_movement(
                tx,
                &id,
                "OPENING",
                0.0,
                initial_stock,
                initial_stock,
                req.buy_price_avg,
                Some("product"),
                Some(&id),
                Some(&sku),
                "Stok awal produk baru",
                actor,
            )?;
        }

        write_audit(
            tx,
            actor,
            "PRODUCT_CREATE",
            "product",
            Some(&id),
            &format!("Tambah produk \"{name}\" (SKU: {sku})"),
            Some(&json!({ "sell_price": req.sell_price, "stock_qty": initial_stock })),
        )?;

        get_product_detail_conn(tx, &id)
    })
}

pub fn update_product(
    db: &Database,
    actor: &AuthContext,
    id: &str,
    req: &UpsertProductRequest,
) -> AppResult<ProductDetail> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mengubah data produk.".to_string(),
        ));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("Nama produk wajib diisi.".to_string()));
    }
    if req.buy_price_avg < 0 || req.sell_price < 0 || req.min_stock < 0.0 {
        return Err(AppError::Validation(
            "Harga beli, harga jual, dan stok minimum tidak boleh negatif.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let existing = get_product_detail_conn(tx, id)?.product;
        let sku = req
            .sku
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.sku);
        let barcode = req
            .barcode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let expired_date = req
            .expired_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let category_id = req
            .category_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let base_unit = if req.base_unit.trim().is_empty() {
            &existing.base_unit
        } else {
            req.base_unit.trim()
        };
        let buy_last = req.buy_price_last.unwrap_or(existing.buy_price_last).max(0);
        let image_path = req.image_path.as_ref().or(existing.image_path.as_ref());
        let thumb_path = req.thumb_path.as_ref().or(existing.thumb_path.as_ref());

        tx.execute(
            "UPDATE products SET
                sku = ?1, barcode = ?2, name = ?3, category_id = ?4, base_unit = ?5,
                buy_price_avg = ?6, buy_price_last = ?7, sell_price = ?8, min_stock = ?9,
                rack_location = ?10, description = ?11, image_path = ?12, thumb_path = ?13,
                expired_date = ?14, is_active = ?15, updated_at = ?16
             WHERE id = ?17",
            params![
                sku,
                barcode,
                name,
                category_id,
                base_unit,
                req.buy_price_avg,
                buy_last,
                req.sell_price,
                round_qty(req.min_stock),
                req.rack_location.trim(),
                req.description.trim(),
                image_path,
                thumb_path,
                expired_date,
                i64::from(req.is_active),
                now,
                id,
            ],
        )?;

        save_units_and_tiers(tx, id, req.units.as_deref(), req.price_tiers.as_deref())?;

        if existing.sell_price != req.sell_price || existing.buy_price_avg != req.buy_price_avg {
            write_audit(
                tx,
                actor,
                "PRICE_CHANGE",
                "product",
                Some(id),
                &format!(
                    "Ubah harga \"{name}\": jual {} → {}, HPP {} → {}",
                    existing.sell_price, req.sell_price, existing.buy_price_avg, req.buy_price_avg
                ),
                Some(&json!({
                    "old_sell_price": existing.sell_price,
                    "new_sell_price": req.sell_price,
                    "old_buy_price": existing.buy_price_avg,
                    "new_buy_price": req.buy_price_avg
                })),
            )?;
        } else {
            write_audit(
                tx,
                actor,
                "PRODUCT_UPDATE",
                "product",
                Some(id),
                &format!("Perbarui produk \"{name}\""),
                None,
            )?;
        }

        get_product_detail_conn(tx, id)
    })
}

/// Nonaktifkan produk (soft-delete) agar riwayat penjualan & kartu stok tetap utuh.
pub fn delete_product(db: &Database, actor: &AuthContext, id: &str) -> AppResult<()> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menonaktifkan produk.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let name: Option<String> = tx
            .query_row(
                "SELECT name FROM products WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(name) = name else {
            return Err(AppError::NotFound("Produk tidak ditemukan.".to_string()));
        };
        tx.execute(
            "UPDATE products SET is_active = 0, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        write_audit(
            tx,
            actor,
            "PRODUCT_DELETE",
            "product",
            Some(id),
            &format!("Nonaktifkan produk \"{name}\""),
            None,
        )?;
        Ok(())
    })
}

pub fn generate_sku(db: &Database, prefix: Option<&str>) -> AppResult<String> {
    let pfx = prefix
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("SKU")
        .to_uppercase();
    db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM products", [], |r| r.get(0))?;
        Ok(format!("{pfx}-{:05}", count + 1))
    })
}

/// Menghasilkan barcode EAN-13 internal dengan prefix 899 (Indonesia) & check digit valid.
pub fn generate_ean13(db: &Database) -> AppResult<String> {
    let seq: i64 = db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM products", [], |r| r.get(0))?;
        let rand_part: u32 = rand::random::<u32>() % 1000;
        Ok(count * 1000 + rand_part as i64 + 100_000_000)
    })?;
    let body = format!("899{:09}", seq % 1_000_000_000);
    let check = ean13_check_digit(&body);
    Ok(format!("{body}{check}"))
}

pub fn ean13_check_digit(first_12: &str) -> u32 {
    let sum: u32 = first_12
        .chars()
        .take(12)
        .enumerate()
        .map(|(idx, ch)| {
            let d = ch.to_digit(10).unwrap_or(0);
            if idx % 2 == 0 {
                d
            } else {
                d * 3
            }
        })
        .sum();
    (10 - (sum % 10)) % 10
}

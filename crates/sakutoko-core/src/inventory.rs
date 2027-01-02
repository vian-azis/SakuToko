use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::db::{
    date_range_upper_exclusive, new_id, next_doc_no, now_iso, record_stock_movement, round_qty,
    today_ymd, write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, CashEntry, CashEntryFilter, CashListResult, CreateCashEntryRequest,
    CreateDebtPaymentRequest, CreateOpnameRequest, CreatePurchaseRequest, DebtPayment, HppMethod,
    ManualStockAdjustRequest, PagedResult, Purchase, PurchaseDetail, PurchaseItem,
    PurchaseListResult, StockMovement, StockMovementFilter, StockOpname, StockOpnameDetail,
    StockOpnameItem, UpsertOpnameCountRequest,
};
use crate::sales::get_active_shift_conn;

// ---------------------------------------------------------------------------
// Purchases (Pembelian / Restock & HPP Average/Last Calculation)
// ---------------------------------------------------------------------------

fn map_purchase(row: &Row<'_>) -> rusqlite::Result<Purchase> {
    Ok(Purchase {
        id: row.get("id")?,
        purchase_no: row.get("purchase_no")?,
        supplier_id: row.get("supplier_id")?,
        supplier_name: row.get("supplier_name")?,
        user_id: row.get("user_id")?,
        user_name: row.get("user_name")?,
        invoice_ref: row.get("invoice_ref")?,
        status: row.get("status")?,
        hpp_method: row.get("hpp_method")?,
        payment_method: row.get("payment_method")?,
        subtotal: row.get("subtotal")?,
        discount_amount: row.get("discount_amount")?,
        tax_amount: row.get("tax_amount")?,
        grand_total: row.get("grand_total")?,
        paid_amount: row.get("paid_amount")?,
        debt_amount: row.get("debt_amount")?,
        due_date: row.get("due_date")?,
        notes: row.get("notes")?,
        created_at: row.get("created_at")?,
    })
}

fn map_purchase_item(row: &Row<'_>) -> rusqlite::Result<PurchaseItem> {
    Ok(PurchaseItem {
        id: row.get("id")?,
        purchase_id: row.get("purchase_id")?,
        product_id: row.get("product_id")?,
        product_name: row.get("product_name")?,
        unit_name: row.get("unit_name")?,
        conversion_factor: row.get("conversion_factor")?,
        qty: row.get("qty")?,
        base_qty: row.get("base_qty")?,
        unit_cost: row.get("unit_cost")?,
        base_unit_cost: row.get("base_unit_cost")?,
        line_total: row.get("line_total")?,
        expired_date: row.get("expired_date")?,
    })
}

pub fn get_purchase_detail_conn(conn: &Connection, id: &str) -> AppResult<PurchaseDetail> {
    let purchase = conn
        .query_row(
            "SELECT * FROM purchases WHERE id = ?1",
            params![id],
            map_purchase,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Dokumen pembelian tidak ditemukan.".to_string()))?;
    let mut stmt = conn.prepare("SELECT * FROM purchase_items WHERE purchase_id = ?1")?;
    let items = stmt
        .query_map(params![id], map_purchase_item)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(PurchaseDetail { purchase, items })
}

pub fn get_purchase_detail(db: &Database, id: &str) -> AppResult<PurchaseDetail> {
    db.with_conn(|conn| get_purchase_detail_conn(conn, id))
}

pub fn create_purchase(
    db: &Database,
    actor: &AuthContext,
    req: &CreatePurchaseRequest,
) -> AppResult<PurchaseDetail> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat mencatat pembelian barang.".to_string(),
        ));
    }
    if req.items.is_empty() {
        return Err(AppError::Validation(
            "Daftar barang pembelian tidak boleh kosong.".to_string(),
        ));
    }
    let payment_method = req.payment_method.trim().to_uppercase();
    if !matches!(payment_method.as_str(), "CASH" | "TRANSFER" | "DEBT") {
        return Err(AppError::Validation(
            "Metode pembayaran pembelian harus Tunai, Transfer, atau Tempo.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let (po_prefix, default_hpp_str): (String, String) = tx.query_row(
            "SELECT purchase_prefix, hpp_method FROM store_profile WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let hpp_method = req.hpp_method.unwrap_or_else(|| HppMethod::parse(&default_hpp_str));

        let (supplier_id, supplier_name) =
            if let Some(sid) = req.supplier_id.as_deref().filter(|s| !s.is_empty()) {
                let name: Option<String> = tx
                    .query_row(
                        "SELECT name FROM suppliers WHERE id = ?1 AND is_active = 1",
                        params![sid],
                        |r| r.get(0),
                    )
                    .optional()?;
                let name = name.ok_or_else(|| {
                    AppError::NotFound("Suplier tidak ditemukan.".to_string())
                })?;
                (Some(sid.to_string()), name)
            } else {
                (None, "Suplier Umum".to_string())
            };

        let mut subtotal = 0i64;
        let mut prepared = Vec::new();
        for input in &req.items {
            if input.qty <= 0.0 || !input.qty.is_finite() {
                return Err(AppError::Validation(
                    "Jumlah pembelian harus lebih dari 0.".to_string(),
                ));
            }
            if input.unit_cost < 0 {
                return Err(AppError::Validation(
                    "Harga beli tidak boleh negatif.".to_string(),
                ));
            }
            let prod: Option<(String, String, String, f64, i64, i64)> = tx
                .query_row(
                    "SELECT id, name, base_unit, stock_qty, buy_price_avg, is_bundle FROM products WHERE id = ?1",
                    params![input.product_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .optional()?;
            let (pid, pname, base_unit, _stock, _avg, is_bundle) = prod
                .ok_or_else(|| AppError::NotFound("Produk dalam pembelian tidak ditemukan.".to_string()))?;
            if is_bundle != 0 {
                return Err(AppError::Validation(format!(
                    "Produk paket \"{pname}\" tidak dapat dibeli langsung. Catat pembelian pada produk komponennya."
                )));
            }

            let mut unit_name = base_unit.clone();
            let mut factor = 1.0f64;
            if let Some(req_u) = input.unit_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if !req_u.eq_ignore_ascii_case(&base_unit) {
                    let found: Option<(String, f64)> = tx
                        .query_row(
                            "SELECT unit_name, conversion_factor FROM product_units
                             WHERE product_id = ?1 AND lower(unit_name) = lower(?2)",
                            params![pid, req_u],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    if let Some((un, fc)) = found {
                        unit_name = un;
                        factor = fc;
                    } else {
                        return Err(AppError::Validation(format!(
                            "Satuan \"{req_u}\" tidak terdaftar pada produk \"{pname}\"."
                        )));
                    }
                }
            }

            let base_qty = round_qty(input.qty * factor);
            let line_total = (input.qty * input.unit_cost as f64).round() as i64;
            let base_unit_cost = (input.unit_cost as f64 / factor).round() as i64;
            subtotal += line_total;

            prepared.push((
                pid,
                pname,
                unit_name,
                factor,
                round_qty(input.qty),
                base_qty,
                input.unit_cost,
                base_unit_cost,
                line_total,
                input
                    .expired_date
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            ));
        }

        let discount_amount = req.discount_amount.max(0).min(subtotal);
        let tax_amount = req.tax_amount.max(0);
        let grand_total = (subtotal - discount_amount) + tax_amount;

        let (paid_amount, debt_amount) = if payment_method == "DEBT" {
            let paid = req.paid_amount.unwrap_or(0).clamp(0, grand_total);
            (paid, grand_total - paid)
        } else {
            (grand_total, 0)
        };

        if debt_amount > 0 && supplier_id.is_none() {
            return Err(AppError::Validation(
                "Pilih suplier untuk mencatat pembelian secara hutang.".to_string(),
            ));
        }

        let po_id = new_id();
        let purchase_no = next_doc_no(tx, &po_prefix)?;
        let due_date = if debt_amount > 0 {
            req.due_date
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else {
            None
        };

        tx.execute(
            "INSERT INTO purchases (
                id, purchase_no, supplier_id, supplier_name, user_id, user_name,
                invoice_ref, status, hpp_method, payment_method, subtotal,
                discount_amount, tax_amount, grand_total, paid_amount, debt_amount,
                due_date, notes, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'RECEIVED', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                po_id,
                purchase_no,
                supplier_id,
                supplier_name,
                actor.user_id,
                actor.full_name,
                req.invoice_ref.trim(),
                hpp_method.as_str(),
                payment_method,
                subtotal,
                discount_amount,
                tax_amount,
                grand_total,
                paid_amount,
                debt_amount,
                due_date,
                req.notes.trim(),
                now,
            ],
        )?;

        for (pid, pname, u_name, factor, qty, base_qty, u_cost, base_u_cost, line_total, exp) in
            prepared
        {
            tx.execute(
                "INSERT INTO purchase_items (
                    id, purchase_id, product_id, product_name, unit_name,
                    conversion_factor, qty, base_qty, unit_cost, base_unit_cost,
                    line_total, expired_date
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    new_id(),
                    po_id,
                    pid,
                    pname,
                    u_name,
                    factor,
                    qty,
                    base_qty,
                    u_cost,
                    base_u_cost,
                    line_total,
                    exp,
                ],
            )?;

            // Fetch live stock & HPP inside tx (safe for duplicate product lines)
            let (cur_stock, cur_avg): (f64, i64) = tx.query_row(
                "SELECT stock_qty, buy_price_avg FROM products WHERE id = ?1",
                params![pid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let new_stock = round_qty(cur_stock + base_qty);
            let new_avg = match hpp_method {
                HppMethod::Last => base_u_cost,
                HppMethod::Average => {
                    if cur_stock > 0.0 && (cur_stock + base_qty) > 0.0 {
                        (((cur_stock * cur_avg as f64) + (base_qty * base_u_cost as f64))
                            / (cur_stock + base_qty))
                            .round() as i64
                    } else {
                        base_u_cost
                    }
                }
            };

            if let Some(ref exp_date) = exp {
                tx.execute(
                    "UPDATE products SET stock_qty = ?1, buy_price_avg = ?2, buy_price_last = ?3, expired_date = ?4, updated_at = ?5 WHERE id = ?6",
                    params![new_stock, new_avg, base_u_cost, exp_date, now, pid],
                )?;
            } else {
                tx.execute(
                    "UPDATE products SET stock_qty = ?1, buy_price_avg = ?2, buy_price_last = ?3, updated_at = ?4 WHERE id = ?5",
                    params![new_stock, new_avg, base_u_cost, now, pid],
                )?;
            }

            record_stock_movement(
                tx,
                &pid,
                "PURCHASE",
                cur_stock,
                base_qty,
                new_stock,
                base_u_cost,
                Some("purchase"),
                Some(&po_id),
                Some(&purchase_no),
                &format!("Pembelian {} dari {}", purchase_no, supplier_name),
                actor,
            )?;
        }

        if let Some(ref sid) = supplier_id {
            if debt_amount > 0 {
                tx.execute(
                    "UPDATE suppliers SET total_debt = total_debt + ?1, updated_at = ?2 WHERE id = ?3",
                    params![debt_amount, now, sid],
                )?;
            }
        }

        write_audit(
            tx,
            actor,
            "PURCHASE_CREATE",
            "purchase",
            Some(&po_id),
            &format!("Catat pembelian {purchase_no} dari {supplier_name} (Rp {grand_total})"),
            Some(&json!({ "hpp_method": hpp_method.as_str(), "debt_amount": debt_amount })),
        )?;

        get_purchase_detail_conn(tx, &po_id)
    })
}

pub fn list_purchases(
    db: &Database,
    date_from: Option<&str>,
    date_to: Option<&str>,
    supplier_id: Option<&str>,
    page: i64,
    page_size: i64,
) -> AppResult<PurchaseListResult> {
    let pg = page.max(1);
    let ps = page_size.clamp(1, 200);
    let offset = (pg - 1) * ps;
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("created_at >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("created_at < ?".to_string());
            args.push(Box::new(date_range_upper_exclusive(dt)));
        }
        if let Some(sid) = supplier_id.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("supplier_id = ?".to_string());
            args.push(Box::new(sid.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let agg_sql = format!(
            "SELECT COUNT(*), COALESCE(SUM(grand_total), 0), COALESCE(SUM(paid_amount), 0), COALESCE(SUM(debt_amount), 0) FROM purchases {where_sql}"
        );
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let (total, total_amount, total_paid, total_debt): (i64, i64, i64, i64) =
            conn.query_row(&agg_sql, refs.as_slice(), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?;

        let sql = format!(
            "SELECT * FROM purchases {where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?"
        );
        args.push(Box::new(ps));
        args.push(Box::new(offset));
        let refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let items = stmt
            .query_map(refs2.as_slice(), map_purchase)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(PurchaseListResult::new(
            items,
            total,
            pg,
            ps,
            total_amount,
            total_paid,
            total_debt,
        ))
    })
}

// ---------------------------------------------------------------------------
// Manual Stock Adjustment & Immutable Stock Ledger
// ---------------------------------------------------------------------------

pub fn adjust_stock(
    db: &Database,
    actor: &AuthContext,
    req: &ManualStockAdjustRequest,
) -> AppResult<f64> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat melakukan penyesuaian stok.".to_string(),
        ));
    }
    if req.qty_delta == 0.0 || !req.qty_delta.is_finite() {
        return Err(AppError::Validation(
            "Perubahan stok tidak boleh nol.".to_string(),
        ));
    }
    let notes = req.notes.trim();
    if notes.is_empty() {
        return Err(AppError::Validation(
            "Alasan penyesuaian stok wajib diisi.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let (name, cur_stock, cur_avg, is_bundle): (String, f64, i64, i64) = tx
            .query_row(
                "SELECT name, stock_qty, buy_price_avg, is_bundle FROM products WHERE id = ?1",
                params![req.product_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Produk tidak ditemukan.".to_string()))?;
        if is_bundle != 0 {
            return Err(AppError::Validation(format!(
                "Stok produk paket \"{name}\" dihitung dari komponennya sehingga tidak dapat disesuaikan langsung."
            )));
        }

        let delta = round_qty(req.qty_delta);
        let new_stock = round_qty(cur_stock + delta);
        let mtype = if delta > 0.0 {
            "ADJUSTMENT_IN"
        } else {
            "ADJUSTMENT_OUT"
        };
        let unit_cost = req.unit_cost.unwrap_or(cur_avg).max(0);

        tx.execute(
            "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
            params![new_stock, now, req.product_id],
        )?;
        record_stock_movement(
            tx,
            &req.product_id,
            mtype,
            cur_stock,
            delta,
            new_stock,
            unit_cost,
            Some("manual_adjustment"),
            Some(&req.product_id),
            None,
            notes,
            actor,
        )?;
        write_audit(
            tx,
            actor,
            "STOCK_ADJUST",
            "product",
            Some(&req.product_id),
            &format!("Penyesuaian stok \"{name}\": {cur_stock} → {new_stock} ({notes})"),
            Some(&json!({ "qty_before": cur_stock, "qty_delta": delta, "qty_after": new_stock })),
        )?;
        Ok(new_stock)
    })
}

pub fn list_stock_movements(
    db: &Database,
    filter: &StockMovementFilter,
) -> AppResult<PagedResult<StockMovement>> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;

    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(pid) = filter
            .product_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("sm.product_id = ?".to_string());
            args.push(Box::new(pid.to_string()));
        }
        if let Some(mt) = filter
            .movement_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("sm.movement_type = ?".to_string());
            args.push(Box::new(mt.to_uppercase()));
        }
        if let Some(df) = filter
            .date_from
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("sm.created_at >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = filter
            .date_to
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("sm.created_at < ?".to_string());
            args.push(Box::new(date_range_upper_exclusive(dt)));
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let count_sql = format!("SELECT COUNT(*) FROM stock_movements sm {where_sql}");
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, refs.as_slice(), |r| r.get(0))?;

        let sql = format!(
            "SELECT sm.id, sm.product_id, p.sku, p.name, p.base_unit, sm.movement_type,
                    sm.qty_before, sm.qty_delta, sm.qty_after, sm.unit_cost,
                    sm.reference_type, sm.reference_id, sm.reference_no,
                    sm.notes, sm.user_id, sm.user_name, sm.created_at
             FROM stock_movements sm
             JOIN products p ON p.id = sm.product_id
             {where_sql}
             ORDER BY sm.created_at DESC, sm.id DESC
             LIMIT ? OFFSET ?"
        );
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let items = stmt
            .query_map(refs2.as_slice(), |row| {
                Ok(StockMovement {
                    id: row.get(0)?,
                    product_id: row.get(1)?,
                    product_sku: row.get(2)?,
                    product_name: row.get(3)?,
                    base_unit: row.get(4)?,
                    movement_type: row.get(5)?,
                    qty_before: row.get(6)?,
                    qty_delta: row.get(7)?,
                    qty_after: row.get(8)?,
                    unit_cost: row.get(9)?,
                    reference_type: row.get(10)?,
                    reference_id: row.get(11)?,
                    reference_no: row.get(12)?,
                    notes: row.get(13)?,
                    user_id: row.get(14)?,
                    user_name: row.get(15)?,
                    created_at: row.get(16)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(PagedResult::new(items, total, page, page_size))
    })
}

// ---------------------------------------------------------------------------
// Stock Opname
// ---------------------------------------------------------------------------

fn map_opname(row: &Row<'_>) -> rusqlite::Result<StockOpname> {
    Ok(StockOpname {
        id: row.get("id")?,
        opname_no: row.get("opname_no")?,
        status: row.get("status")?,
        title: row.get("title")?,
        notes: row.get("notes")?,
        user_id: row.get("user_id")?,
        user_name: row.get("user_name")?,
        finalized_by: row.get("finalized_by")?,
        total_items: row.get("total_items")?,
        total_diff_qty: row.get("total_diff_qty")?,
        total_diff_value: row.get("total_diff_value")?,
        created_at: row.get("created_at")?,
        finalized_at: row.get("finalized_at")?,
    })
}

fn map_opname_item(row: &Row<'_>) -> rusqlite::Result<StockOpnameItem> {
    Ok(StockOpnameItem {
        id: row.get("id")?,
        opname_id: row.get("opname_id")?,
        product_id: row.get("product_id")?,
        product_sku: row.get("product_sku")?,
        product_name: row.get("product_name")?,
        base_unit: row.get("base_unit")?,
        system_qty: row.get("system_qty")?,
        counted_qty: row.get("counted_qty")?,
        diff_qty: row.get("diff_qty")?,
        unit_cost: row.get("unit_cost")?,
        diff_value: row.get("diff_value")?,
        notes: row.get("notes")?,
        updated_at: row.get("updated_at")?,
        updated_by: row.get("updated_by")?,
    })
}

pub fn create_opname(
    db: &Database,
    actor: &AuthContext,
    req: &CreateOpnameRequest,
) -> AppResult<StockOpnameDetail> {
    let title = req.title.trim();
    if title.is_empty() {
        return Err(AppError::Validation(
            "Judul sesi cek stok fisik wajib diisi.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        let pfx: String = tx.query_row(
            "SELECT opname_prefix FROM store_profile WHERE id = 1",
            [],
            |r| r.get(0),
        )?;
        let opname_no = next_doc_no(tx, &pfx)?;
        tx.execute(
            "INSERT INTO stock_opnames (id, opname_no, status, title, notes, user_id, user_name, created_at)
             VALUES (?1, ?2, 'DRAFT', ?3, ?4, ?5, ?6, ?7)",
            params![id, opname_no, title, req.notes.trim(), actor.user_id, actor.full_name, now],
        )?;
        let opname = tx.query_row("SELECT * FROM stock_opnames WHERE id = ?1", params![id], map_opname)?;
        write_audit(
            tx,
            actor,
            "OPNAME_CREATE",
            "stock_opname",
            Some(&id),
            &format!("Mulai sesi stock opname {opname_no}: {title}"),
            None,
        )?;
        Ok(StockOpnameDetail {
            opname,
            items: Vec::new(),
        })
    })
}

pub fn list_opnames(db: &Database, status: Option<&str>) -> AppResult<Vec<StockOpname>> {
    db.with_conn(|conn| {
        let sql = if status.is_some_and(|s| !s.trim().is_empty()) {
            "SELECT * FROM stock_opnames WHERE status = ?1 ORDER BY created_at DESC LIMIT 100"
        } else {
            "SELECT * FROM stock_opnames ORDER BY created_at DESC LIMIT 100"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = if let Some(st) = status.filter(|s| !s.trim().is_empty()) {
            stmt.query_map(params![st.to_uppercase()], map_opname)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            stmt.query_map([], map_opname)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(rows)
    })
}

pub fn get_opname_detail_conn(conn: &Connection, id: &str) -> AppResult<StockOpnameDetail> {
    let opname = conn
        .query_row(
            "SELECT * FROM stock_opnames WHERE id = ?1",
            params![id],
            map_opname,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Sesi cek stok fisik tidak ditemukan.".to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT * FROM stock_opname_items WHERE opname_id = ?1 ORDER BY updated_at DESC",
    )?;
    let items = stmt
        .query_map(params![id], map_opname_item)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(StockOpnameDetail { opname, items })
}

pub fn get_opname_detail(db: &Database, id: &str) -> AppResult<StockOpnameDetail> {
    db.with_conn(|conn| get_opname_detail_conn(conn, id))
}

pub fn upsert_opname_count(
    db: &Database,
    actor: &AuthContext,
    opname_id: &str,
    req: &UpsertOpnameCountRequest,
) -> AppResult<StockOpnameDetail> {
    if req.counted_qty < 0.0 || !req.counted_qty.is_finite() {
        return Err(AppError::Validation(
            "Jumlah hitung fisik tidak boleh negatif.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let status: Option<String> = tx
            .query_row(
                "SELECT status FROM stock_opnames WHERE id = ?1",
                params![opname_id],
                |r| r.get(0),
            )
            .optional()?;
        match status.as_deref() {
            Some("DRAFT") => {}
            Some(_) => {
                return Err(AppError::Conflict(
                    "Sesi cek stok fisik ini sudah selesai atau dibatalkan.".to_string(),
                ));
            }
            None => {
                return Err(AppError::NotFound(
                    "Sesi cek stok fisik tidak ditemukan.".to_string(),
                ));
            }
        }

        let (sku, name, base_unit, sys_qty, unit_cost, is_bundle): (
            String,
            String,
            String,
            f64,
            i64,
            i64,
        ) = tx
            .query_row(
                "SELECT sku, name, base_unit, stock_qty, buy_price_avg, is_bundle FROM products WHERE id = ?1",
                params![req.product_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Produk tidak ditemukan.".to_string()))?;
        if is_bundle != 0 {
            return Err(AppError::Validation(format!(
                "Produk paket \"{name}\" tidak memiliki stok fisik sendiri. Hitung stok produk komponennya."
            )));
        }

        let counted = round_qty(req.counted_qty);
        let diff_qty = round_qty(counted - sys_qty);
        let diff_value = (diff_qty * unit_cost as f64).round() as i64;

        tx.execute(
            "INSERT INTO stock_opname_items (
                id, opname_id, product_id, product_sku, product_name, base_unit,
                system_qty, counted_qty, diff_qty, unit_cost, diff_value, notes,
                updated_at, updated_by
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
            ON CONFLICT(opname_id, product_id) DO UPDATE SET
                system_qty = excluded.system_qty,
                counted_qty = excluded.counted_qty,
                diff_qty = excluded.diff_qty,
                unit_cost = excluded.unit_cost,
                diff_value = excluded.diff_value,
                notes = excluded.notes,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by",
            params![
                new_id(),
                opname_id,
                req.product_id,
                sku,
                name,
                base_unit,
                sys_qty,
                counted,
                diff_qty,
                unit_cost,
                diff_value,
                req.notes.trim(),
                now,
                actor.full_name,
            ],
        )?;

        tx.execute(
            "UPDATE stock_opnames SET
                total_items = (SELECT COUNT(*) FROM stock_opname_items WHERE opname_id = ?1),
                total_diff_qty = COALESCE((SELECT SUM(diff_qty) FROM stock_opname_items WHERE opname_id = ?1), 0),
                total_diff_value = COALESCE((SELECT SUM(diff_value) FROM stock_opname_items WHERE opname_id = ?1), 0)
             WHERE id = ?1",
            params![opname_id],
        )?;

        get_opname_detail_conn(tx, opname_id)
    })
}

pub fn finalize_opname(
    db: &Database,
    actor: &AuthContext,
    opname_id: &str,
) -> AppResult<StockOpnameDetail> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menyelesaikan cek stok fisik.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let detail = get_opname_detail_conn(tx, opname_id)?;
        if detail.opname.status != "DRAFT" {
            return Err(AppError::Conflict(
                "Hanya sesi hitung stok berjalan yang dapat diselesaikan.".to_string(),
            ));
        }
        if detail.items.is_empty() {
            return Err(AppError::Validation(
                "Belum ada barang yang dihitung pada sesi cek stok fisik ini.".to_string(),
            ));
        }

        let mut total_diff_qty = 0.0f64;
        let mut total_diff_value = 0i64;
        for item in &detail.items {
            let (cur_stock, cur_cost): (f64, i64) = tx.query_row(
                "SELECT stock_qty, buy_price_avg FROM products WHERE id = ?1",
                params![item.product_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let unit_cost = if cur_cost > 0 { cur_cost } else { item.unit_cost };
            let delta = round_qty(item.counted_qty - cur_stock);
            if delta.abs() > 0.0001 {
                tx.execute(
                    "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                    params![item.counted_qty, now, item.product_id],
                )?;
                record_stock_movement(
                    tx,
                    &item.product_id,
                    "OPNAME",
                    cur_stock,
                    delta,
                    item.counted_qty,
                    unit_cost,
                    Some("stock_opname"),
                    Some(opname_id),
                    Some(&detail.opname.opname_no),
                    &format!("Stock Opname {}", detail.opname.opname_no),
                    actor,
                )?;
            }
            let diff_val = (delta * unit_cost as f64).round() as i64;
            tx.execute(
                "UPDATE stock_opname_items SET system_qty = ?1, diff_qty = ?2, unit_cost = ?3, diff_value = ?4 WHERE id = ?5",
                params![cur_stock, delta, unit_cost, diff_val, item.id],
            )?;
            total_diff_qty = round_qty(total_diff_qty + delta);
            total_diff_value += diff_val;
        }

        tx.execute(
            "UPDATE stock_opnames SET
                status = 'FINALIZED', finalized_by = ?1, finalized_at = ?2,
                total_diff_qty = ?3, total_diff_value = ?4
             WHERE id = ?5",
            params![actor.full_name, now, total_diff_qty, total_diff_value, opname_id],
        )?;

        write_audit(
            tx,
            actor,
            "OPNAME_FINALIZE",
            "stock_opname",
            Some(opname_id),
            &format!(
                "Finalisasi stock opname {} ({} item, selisih nilai Rp {})",
                detail.opname.opname_no,
                detail.items.len(),
                total_diff_value
            ),
            None,
        )?;

        get_opname_detail_conn(tx, opname_id)
    })
}

pub fn cancel_opname(
    db: &Database,
    actor: &AuthContext,
    opname_id: &str,
) -> AppResult<StockOpname> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat membatalkan cek stok fisik.".to_string(),
        ));
    }
    db.with_tx(|tx| {
        let changed = tx.execute(
            "UPDATE stock_opnames SET status = 'CANCELLED' WHERE id = ?1 AND status = 'DRAFT'",
            params![opname_id],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict(
                "Sesi cek stok fisik tidak ditemukan atau sudah tidak berjalan.".to_string(),
            ));
        }
        let opname = tx.query_row(
            "SELECT * FROM stock_opnames WHERE id = ?1",
            params![opname_id],
            map_opname,
        )?;
        write_audit(
            tx,
            actor,
            "OPNAME_CANCEL",
            "stock_opname",
            Some(opname_id),
            &format!("Batalkan sesi opname {}", opname.opname_no),
            None,
        )?;
        Ok(opname)
    })
}

// ---------------------------------------------------------------------------
// Debt Payments (Kasbon Pelanggan & Hutang Suplier)
// ---------------------------------------------------------------------------

pub fn create_debt_payment(
    db: &Database,
    actor: &AuthContext,
    req: &CreateDebtPaymentRequest,
) -> AppResult<DebtPayment> {
    let party_type = req.party_type.trim().to_uppercase();
    if party_type != "CUSTOMER" && party_type != "SUPPLIER" {
        return Err(AppError::Validation(
            "Jenis pihak harus Pelanggan atau Suplier.".to_string(),
        ));
    }
    let method = req.method.trim().to_uppercase();
    if !matches!(method.as_str(), "CASH" | "TRANSFER" | "QRIS") {
        return Err(AppError::Validation(
            "Metode pembayaran harus Tunai, Transfer, atau QRIS.".to_string(),
        ));
    }
    if req.amount <= 0 {
        return Err(AppError::Validation(
            "Nominal pembayaran hutang harus lebih dari 0.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let (party_name, bal_before) = if party_type == "CUSTOMER" {
            tx.query_row(
                "SELECT name, total_debt FROM customers WHERE id = ?1",
                params![req.party_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Pelanggan tidak ditemukan.".to_string()))?
        } else {
            tx.query_row(
                "SELECT name, total_debt FROM suppliers WHERE id = ?1",
                params![req.party_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Suplier tidak ditemukan.".to_string()))?
        };

        if bal_before <= 0 {
            return Err(AppError::Validation(format!(
                "\"{party_name}\" tidak memiliki sisa hutang/piutang saat ini."
            )));
        }
        if req.amount > bal_before {
            return Err(AppError::Validation(format!(
                "Nominal bayar (Rp {}) melebihi sisa tagihan (Rp {bal_before}).",
                req.amount
            )));
        }
        let bal_after = bal_before - req.amount;

        if party_type == "CUSTOMER" {
            if let Some(sid) = req.sale_id.as_deref().filter(|s| !s.is_empty()) {
                let sale_row: Option<(Option<String>, String, i64)> = tx
                    .query_row(
                        "SELECT customer_id, status, debt_amount FROM sales WHERE id = ?1",
                        params![sid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let (sale_cid, sale_status, sale_debt) = sale_row.ok_or_else(|| {
                    AppError::NotFound("Faktur penjualan untuk pelunasan kasbon tidak ditemukan.".to_string())
                })?;
                if sale_cid.as_deref() != Some(req.party_id.as_str()) {
                    return Err(AppError::Validation(
                        "Faktur tersebut bukan milik pelanggan yang dipilih.".to_string(),
                    ));
                }
                if !matches!(sale_status.as_str(), "COMPLETED" | "PARTIAL_RETURN") {
                    return Err(AppError::Validation(
                        "Status faktur tidak valid untuk pembayaran kasbon.".to_string(),
                    ));
                }
                if req.amount > sale_debt {
                    return Err(AppError::Validation(format!(
                        "Nominal bayar (Rp {}) melebihi sisa kasbon pada faktur ini (Rp {sale_debt}).",
                        req.amount
                    )));
                }
                tx.execute(
                    "UPDATE sales SET debt_amount = debt_amount - ?1, paid_total = paid_total + ?1, updated_at = ?2 WHERE id = ?3",
                    params![req.amount, now, sid],
                )?;
            } else {
                // Alokasikan pembayaran gelondongan secara FIFO ke faktur kasbon yang jatuh tempo paling awal
                let mut remaining = req.amount;
                let unpaid: Vec<(String, i64)> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, debt_amount FROM sales
                         WHERE customer_id = ?1
                           AND status IN ('COMPLETED', 'PARTIAL_RETURN')
                           AND debt_amount > 0
                         ORDER BY (due_date IS NULL) ASC, due_date ASC, created_at ASC",
                    )?;
                    let rows = stmt
                        .query_map(params![req.party_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for (sid, sdebt) in unpaid {
                    if remaining <= 0 {
                        break;
                    }
                    let apply = remaining.min(sdebt);
                    tx.execute(
                        "UPDATE sales SET debt_amount = debt_amount - ?1, paid_total = paid_total + ?1, updated_at = ?2 WHERE id = ?3",
                        params![apply, now, sid],
                    )?;
                    remaining -= apply;
                }
            }
            tx.execute(
                "UPDATE customers SET total_debt = ?1, updated_at = ?2 WHERE id = ?3",
                params![bal_after, now, req.party_id],
            )?;
        } else {
            if let Some(pid) = req.purchase_id.as_deref().filter(|s| !s.is_empty()) {
                let po_row: Option<(Option<String>, String, i64)> = tx
                    .query_row(
                        "SELECT supplier_id, status, debt_amount FROM purchases WHERE id = ?1",
                        params![pid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let (po_sid, po_status, po_debt) = po_row.ok_or_else(|| {
                    AppError::NotFound("Dokumen pembelian untuk pelunasan hutang tidak ditemukan.".to_string())
                })?;
                if po_sid.as_deref() != Some(req.party_id.as_str()) {
                    return Err(AppError::Validation(
                        "Dokumen pembelian tersebut bukan milik suplier yang dipilih.".to_string(),
                    ));
                }
                if po_status != "RECEIVED" {
                    return Err(AppError::Validation(
                        "Status dokumen pembelian tidak valid untuk pelunasan hutang.".to_string(),
                    ));
                }
                if req.amount > po_debt {
                    return Err(AppError::Validation(format!(
                        "Nominal bayar (Rp {}) melebihi sisa hutang pada pembelian ini (Rp {po_debt}).",
                        req.amount
                    )));
                }
                tx.execute(
                    "UPDATE purchases SET debt_amount = debt_amount - ?1, paid_amount = paid_amount + ?1 WHERE id = ?2",
                    params![req.amount, pid],
                )?;
            } else {
                let mut remaining = req.amount;
                let unpaid: Vec<(String, i64)> = {
                    let mut stmt = tx.prepare(
                        "SELECT id, debt_amount FROM purchases
                         WHERE supplier_id = ?1
                           AND status = 'RECEIVED'
                           AND debt_amount > 0
                         ORDER BY (due_date IS NULL) ASC, due_date ASC, created_at ASC",
                    )?;
                    let rows = stmt
                        .query_map(params![req.party_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    rows
                };
                for (pid, pdebt) in unpaid {
                    if remaining <= 0 {
                        break;
                    }
                    let apply = remaining.min(pdebt);
                    tx.execute(
                        "UPDATE purchases SET debt_amount = debt_amount - ?1, paid_amount = paid_amount + ?1 WHERE id = ?2",
                        params![apply, pid],
                    )?;
                    remaining -= apply;
                }
            }
            tx.execute(
                "UPDATE suppliers SET total_debt = ?1, updated_at = ?2 WHERE id = ?3",
                params![bal_after, now, req.party_id],
            )?;
        }

        let shift_id = get_active_shift_conn(tx, &actor.user_id)?.map(|s| s.id);
        if method == "CASH" {
            if let Some(ref sh) = shift_id {
                if party_type == "CUSTOMER" {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_in = total_cash_in + ?1 WHERE id = ?2 AND status = 'OPEN'",
                        params![req.amount, sh],
                    )?;
                } else {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_out = total_cash_out + ?1 WHERE id = ?2 AND status = 'OPEN'",
                        params![req.amount, sh],
                    )?;
                }
            }
        }

        let id = new_id();
        let receipt_no = next_doc_no(tx, if party_type == "CUSTOMER" { "KWT" } else { "BYR" })?;
        tx.execute(
            "INSERT INTO debt_payments (
                id, receipt_no, party_type, party_id, party_name, sale_id, purchase_id,
                method, amount, balance_before, balance_after, notes, user_id, user_name,
                shift_id, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                id,
                receipt_no,
                party_type,
                req.party_id,
                party_name,
                req.sale_id,
                req.purchase_id,
                method,
                req.amount,
                bal_before,
                bal_after,
                req.notes.trim(),
                actor.user_id,
                actor.full_name,
                shift_id,
                now
            ],
        )?;

        write_audit(
            tx,
            actor,
            "DEBT_PAYMENT",
            "debt_payment",
            Some(&id),
            &format!("Pembayaran {} \"{}\" Rp {} (sisa Rp {})", if party_type == "CUSTOMER" { "kasbon" } else { "hutang suplier" }, party_name, req.amount, bal_after),
            None,
        )?;

        Ok(DebtPayment {
            id,
            receipt_no,
            party_type,
            party_id: req.party_id.clone(),
            party_name,
            sale_id: req.sale_id.clone(),
            purchase_id: req.purchase_id.clone(),
            method,
            amount: req.amount,
            balance_before: bal_before,
            balance_after: bal_after,
            notes: req.notes.trim().to_string(),
            user_id: actor.user_id.clone(),
            user_name: actor.full_name.clone(),
            shift_id,
            created_at: now,
        })
    })
}

pub fn list_debt_payments(
    db: &Database,
    party_type: Option<&str>,
    party_id: Option<&str>,
    page: i64,
    page_size: i64,
) -> AppResult<PagedResult<DebtPayment>> {
    let pg = page.max(1);
    let ps = page_size.clamp(1, 200);
    let offset = (pg - 1) * ps;
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(pt) = party_type.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("party_type = ?".to_string());
            args.push(Box::new(pt.to_uppercase()));
        }
        if let Some(pid) = party_id.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("party_id = ?".to_string());
            args.push(Box::new(pid.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let count_sql = format!("SELECT COUNT(*) FROM debt_payments {where_sql}");
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, refs.as_slice(), |r| r.get(0))?;

        let sql = format!(
            "SELECT * FROM debt_payments {where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?"
        );
        args.push(Box::new(ps));
        args.push(Box::new(offset));
        let refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let items = stmt
            .query_map(refs2.as_slice(), |row| {
                Ok(DebtPayment {
                    id: row.get("id")?,
                    receipt_no: row.get("receipt_no")?,
                    party_type: row.get("party_type")?,
                    party_id: row.get("party_id")?,
                    party_name: row.get("party_name")?,
                    sale_id: row.get("sale_id")?,
                    purchase_id: row.get("purchase_id")?,
                    method: row.get("method")?,
                    amount: row.get("amount")?,
                    balance_before: row.get("balance_before")?,
                    balance_after: row.get("balance_after")?,
                    notes: row.get("notes")?,
                    user_id: row.get("user_id")?,
                    user_name: row.get("user_name")?,
                    shift_id: row.get("shift_id")?,
                    created_at: row.get("created_at")?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(PagedResult::new(items, total, pg, ps))
    })
}

// ---------------------------------------------------------------------------
// Operational Cash Entries (Pengeluaran & Pemasukan Lain)
// ---------------------------------------------------------------------------

pub fn create_cash_entry(
    db: &Database,
    actor: &AuthContext,
    req: &CreateCashEntryRequest,
) -> AppResult<CashEntry> {
    let entry_type = req.entry_type.trim().to_uppercase();
    if entry_type != "EXPENSE" && entry_type != "INCOME" {
        return Err(AppError::Validation(
            "Jenis catatan kas harus Pengeluaran atau Pemasukan.".to_string(),
        ));
    }
    let category = req.category.trim();
    if category.is_empty() {
        return Err(AppError::Validation(
            "Kategori kas wajib diisi.".to_string(),
        ));
    }
    if req.amount <= 0 {
        return Err(AppError::Validation(
            "Nominal harus lebih dari 0.".to_string(),
        ));
    }
    let method = req.payment_method.trim().to_uppercase();
    if !matches!(method.as_str(), "CASH" | "TRANSFER" | "QRIS") {
        return Err(AppError::Validation(
            "Metode pembayaran harus Tunai, Transfer, atau QRIS.".to_string(),
        ));
    }
    let entry_date = req
        .entry_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(today_ymd);
    let id = new_id();
    let now = now_iso();

    db.with_tx(|tx| {
        let shift_id = get_active_shift_conn(tx, &actor.user_id)?.map(|s| s.id);
        tx.execute(
            "INSERT INTO cash_entries (id, entry_type, category, amount, payment_method, description, entry_date, shift_id, user_id, user_name, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                entry_type,
                category,
                req.amount,
                method,
                req.description.trim(),
                entry_date,
                shift_id,
                actor.user_id,
                actor.full_name,
                now
            ],
        )?;
        if method == "CASH" {
            if let Some(ref sh) = shift_id {
                if entry_type == "EXPENSE" {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_out = total_cash_out + ?1 WHERE id = ?2 AND status = 'OPEN'",
                        params![req.amount, sh],
                    )?;
                } else {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_in = total_cash_in + ?1 WHERE id = ?2 AND status = 'OPEN'",
                        params![req.amount, sh],
                    )?;
                }
            }
        }
        write_audit(
            tx,
            actor,
            "CASH_ENTRY_CREATE",
            "cash_entry",
            Some(&id),
            &format!("Catat {} \"{}\" Rp {}", if entry_type == "EXPENSE" { "pengeluaran" } else { "pemasukan" }, category, req.amount),
            None,
        )?;
        Ok(CashEntry {
            id,
            entry_type,
            category: category.to_string(),
            amount: req.amount,
            payment_method: method,
            description: req.description.trim().to_string(),
            entry_date,
            shift_id,
            user_id: actor.user_id.clone(),
            user_name: actor.full_name.clone(),
            created_at: now,
        })
    })
}

pub fn list_cash_entries(db: &Database, filter: &CashEntryFilter) -> AppResult<CashListResult> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(et) = filter.entry_type.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("entry_type = ?".to_string());
            args.push(Box::new(et.to_uppercase()));
        }
        if let Some(cat) = filter.category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("category = ?".to_string());
            args.push(Box::new(cat.to_string()));
        }
        if let Some(df) = filter.date_from.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("entry_date >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = filter.date_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("entry_date <= ?".to_string());
            args.push(Box::new(dt.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let agg_sql = format!(
            "SELECT COUNT(*), \
             COALESCE(SUM(CASE WHEN entry_type = 'INCOME' THEN amount ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN entry_type = 'EXPENSE' THEN amount ELSE 0 END), 0) \
             FROM cash_entries {where_sql}"
        );
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let (total, total_in, total_out): (i64, i64, i64) =
            conn.query_row(&agg_sql, refs.as_slice(), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?;

        let sql = format!("SELECT * FROM cash_entries {where_sql} ORDER BY entry_date DESC, created_at DESC LIMIT ? OFFSET ?");
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let items = stmt
            .query_map(refs2.as_slice(), |row| {
                Ok(CashEntry {
                    id: row.get("id")?,
                    entry_type: row.get("entry_type")?,
                    category: row.get("category")?,
                    amount: row.get("amount")?,
                    payment_method: row.get("payment_method")?,
                    description: row.get("description")?,
                    entry_date: row.get("entry_date")?,
                    shift_id: row.get("shift_id")?,
                    user_id: row.get("user_id")?,
                    user_name: row.get("user_name")?,
                    created_at: row.get("created_at")?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(CashListResult::new(
            items, total, page, page_size, total_in, total_out,
        ))
    })
}

pub fn delete_cash_entry(db: &Database, actor: &AuthContext, id: &str) -> AppResult<()> {
    if !actor.role.can_manage_catalog() {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat menghapus catatan kas.".to_string(),
        ));
    }
    db.with_tx(|tx| {
        let row: Option<(String, i64, String, Option<String>)> = tx
            .query_row(
                "SELECT entry_type, amount, payment_method, shift_id FROM cash_entries WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((etype, amount, method, shift_id)) = row else {
            return Err(AppError::NotFound("Catatan kas tidak ditemukan.".to_string()));
        };
        if method == "CASH" {
            if let Some(sh) = shift_id {
                if etype == "EXPENSE" {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_out = MAX(0, total_cash_out - ?1) WHERE id = ?2 AND status = 'OPEN'",
                        params![amount, sh],
                    )?;
                } else {
                    tx.execute(
                        "UPDATE cashier_shifts SET total_cash_in = MAX(0, total_cash_in - ?1) WHERE id = ?2 AND status = 'OPEN'",
                        params![amount, sh],
                    )?;
                }
            }
        }
        tx.execute("DELETE FROM cash_entries WHERE id = ?1", params![id])?;
        let etype_label = if etype == "EXPENSE" {
            "pengeluaran"
        } else {
            "pemasukan"
        };
        write_audit(
            tx,
            actor,
            "CASH_ENTRY_DELETE",
            "cash_entry",
            Some(id),
            &format!("Hapus catatan kas {etype_label} Rp {amount}"),
            None,
        )?;
        Ok(())
    })
}

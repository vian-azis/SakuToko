use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::auth::verify_supervisor_pin_conn;
use crate::db::{
    new_id, next_doc_no, now_iso, record_stock_movement, round_qty, write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, CashierShift, CheckoutRequest, CloseShiftRequest, CreateSaleReturnRequest,
    DiscountType, HoldSaleRequest, OpenShiftRequest, PagedResult, PaymentMethod, Sale, SaleDetail,
    SaleFilter, SaleItem, SalePayment, SaleReturn, SaleReturnDetail, SaleReturnItem,
    VoidSaleRequest,
};

// ---------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------

fn map_shift(row: &Row<'_>) -> rusqlite::Result<CashierShift> {
    Ok(CashierShift {
        id: row.get("id")?,
        user_id: row.get("user_id")?,
        user_name: row.get("user_name")?,
        status: row.get("status")?,
        opening_cash: row.get("opening_cash")?,
        expected_cash: row.get("expected_cash")?,
        closing_cash: row.get("closing_cash")?,
        discrepancy: row.get("discrepancy")?,
        total_sales_count: row.get("total_sales_count")?,
        total_sales_amount: row.get("total_sales_amount")?,
        total_cash_sales: row.get("total_cash_sales")?,
        total_non_cash_sales: row.get("total_non_cash_sales")?,
        total_debt_sales: row.get("total_debt_sales")?,
        total_returns_amount: row.get("total_returns_amount")?,
        total_cash_in: row.get("total_cash_in")?,
        total_cash_out: row.get("total_cash_out")?,
        notes: row.get("notes")?,
        opened_at: row.get("opened_at")?,
        closed_at: row.get("closed_at")?,
    })
}

fn map_sale(row: &Row<'_>) -> rusqlite::Result<Sale> {
    Ok(Sale {
        id: row.get("id")?,
        invoice_no: row.get("invoice_no")?,
        shift_id: row.get("shift_id")?,
        user_id: row.get("user_id")?,
        user_name: row.get("user_name")?,
        customer_id: row.get("customer_id")?,
        customer_name: row.get("customer_name")?,
        status: row.get("status")?,
        subtotal: row.get("subtotal")?,
        item_discount_total: row.get("item_discount_total")?,
        cart_discount_type: row.get("cart_discount_type")?,
        cart_discount_value: row.get("cart_discount_value")?,
        cart_discount_amount: row.get("cart_discount_amount")?,
        tax_percent: row.get("tax_percent")?,
        tax_amount: row.get("tax_amount")?,
        grand_total: row.get("grand_total")?,
        hpp_total: row.get("hpp_total")?,
        paid_total: row.get("paid_total")?,
        debt_amount: row.get("debt_amount")?,
        change_amount: row.get("change_amount")?,
        returned_amount: row.get("returned_amount")?,
        due_date: row.get("due_date")?,
        hold_label: row.get("hold_label")?,
        notes: row.get("notes")?,
        void_reason: row.get("void_reason")?,
        voided_by: row.get("voided_by")?,
        voided_at: row.get("voided_at")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn map_sale_item(row: &Row<'_>) -> rusqlite::Result<SaleItem> {
    Ok(SaleItem {
        id: row.get("id")?,
        sale_id: row.get("sale_id")?,
        product_id: row.get("product_id")?,
        product_sku: row.get("product_sku")?,
        product_name: row.get("product_name")?,
        unit_name: row.get("unit_name")?,
        conversion_factor: row.get("conversion_factor")?,
        qty: row.get("qty")?,
        base_qty: row.get("base_qty")?,
        unit_price: row.get("unit_price")?,
        unit_cost_snapshot: row.get("unit_cost_snapshot")?,
        tier_applied: row.get("tier_applied")?,
        discount_amount: row.get("discount_amount")?,
        line_total: row.get("line_total")?,
        returned_qty: row.get("returned_qty")?,
        notes: row.get("notes")?,
    })
}

fn map_sale_payment(row: &Row<'_>) -> rusqlite::Result<SalePayment> {
    Ok(SalePayment {
        id: row.get("id")?,
        sale_id: row.get("sale_id")?,
        method: row.get("method")?,
        amount: row.get("amount")?,
        reference: row.get("reference")?,
        created_at: row.get("created_at")?,
    })
}

pub fn compute_expected_cash(shift: &CashierShift) -> i64 {
    shift.opening_cash + shift.total_cash_sales + shift.total_cash_in
        - shift.total_cash_out
        - shift.total_returns_amount
}

// ---------------------------------------------------------------------------
// Cashier Shifts
// ---------------------------------------------------------------------------

pub fn open_shift(
    db: &Database,
    actor: &AuthContext,
    req: &OpenShiftRequest,
) -> AppResult<CashierShift> {
    if req.opening_cash < 0 {
        return Err(AppError::Validation(
            "Modal kas awal tidak boleh negatif.".to_string(),
        ));
    }
    let id = new_id();
    let now = now_iso();
    db.with_tx(|tx| {
        let existing: Option<String> = tx
            .query_row(
                "SELECT id FROM cashier_shifts WHERE user_id = ?1 AND status = 'OPEN'",
                params![actor.user_id],
                |r| r.get(0),
            )
            .optional()?;
        if existing.is_some() {
            return Err(AppError::Conflict(
                "Anda masih memiliki shift kasir yang sedang aktif. Tutup shift sebelumnya terlebih dahulu."
                    .to_string(),
            ));
        }

        tx.execute(
            "INSERT INTO cashier_shifts (id, user_id, user_name, status, opening_cash, expected_cash, notes, opened_at)
             VALUES (?1, ?2, ?3, 'OPEN', ?4, ?4, ?5, ?6)",
            params![id, actor.user_id, actor.full_name, req.opening_cash, req.notes.trim(), now],
        )?;
        let shift = tx.query_row(
            "SELECT * FROM cashier_shifts WHERE id = ?1",
            params![id],
            map_shift,
        )?;
        write_audit(
            tx,
            actor,
            "SHIFT_OPEN",
            "cashier_shift",
            Some(&id),
            &format!("Buka shift kasir dengan modal awal Rp {}", req.opening_cash),
            None,
        )?;
        Ok(shift)
    })
}

pub fn get_active_shift_conn(conn: &Connection, user_id: &str) -> AppResult<Option<CashierShift>> {
    let mut shift = conn
        .query_row(
            "SELECT * FROM cashier_shifts WHERE user_id = ?1 AND status = 'OPEN' LIMIT 1",
            params![user_id],
            map_shift,
        )
        .optional()?;
    if let Some(ref mut s) = shift {
        s.expected_cash = Some(compute_expected_cash(s));
    }
    Ok(shift)
}

pub fn get_active_shift(db: &Database, user_id: &str) -> AppResult<Option<CashierShift>> {
    db.with_conn(|conn| get_active_shift_conn(conn, user_id))
}

pub fn close_shift(
    db: &Database,
    actor: &AuthContext,
    shift_id: &str,
    req: &CloseShiftRequest,
) -> AppResult<CashierShift> {
    if req.closing_cash < 0 {
        return Err(AppError::Validation(
            "Nominal uang fisik penutupan tidak boleh negatif.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let shift = tx
            .query_row(
                "SELECT * FROM cashier_shifts WHERE id = ?1",
                params![shift_id],
                map_shift,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Shift kasir tidak ditemukan.".to_string()))?;
        if shift.status != "OPEN" {
            return Err(AppError::Conflict(
                "Shift kasir ini sudah ditutup.".to_string(),
            ));
        }
        if shift.user_id != actor.user_id && !actor.role.can_approve_sensitive() {
            return Err(AppError::Forbidden(
                "Hanya kasir pemilik shift atau Pemilik/Manajer yang dapat menutup shift ini."
                    .to_string(),
            ));
        }

        let expected = compute_expected_cash(&shift);
        let discrepancy = req.closing_cash - expected;
        let combined_notes = if req.notes.trim().is_empty() {
            shift.notes.clone()
        } else if shift.notes.trim().is_empty() {
            req.notes.trim().to_string()
        } else {
            format!("{} | Tutup: {}", shift.notes, req.notes.trim())
        };

        tx.execute(
            "UPDATE cashier_shifts SET
                status = 'CLOSED', expected_cash = ?1, closing_cash = ?2,
                discrepancy = ?3, notes = ?4, closed_at = ?5
             WHERE id = ?6",
            params![
                expected,
                req.closing_cash,
                discrepancy,
                combined_notes,
                now,
                shift_id
            ],
        )?;

        let updated = tx.query_row(
            "SELECT * FROM cashier_shifts WHERE id = ?1",
            params![shift_id],
            map_shift,
        )?;
        write_audit(
            tx,
            actor,
            "SHIFT_CLOSE",
            "cashier_shift",
            Some(shift_id),
            &format!(
                "Tutup shift kasir {}: fisik Rp {}, ekspektasi Rp {}, selisih Rp {}",
                updated.user_name, req.closing_cash, expected, discrepancy
            ),
            Some(&json!({
                "opening_cash": updated.opening_cash,
                "expected_cash": expected,
                "closing_cash": req.closing_cash,
                "discrepancy": discrepancy
            })),
        )?;
        Ok(updated)
    })
}

pub fn list_shifts(
    db: &Database,
    date_from: Option<&str>,
    date_to: Option<&str>,
    limit: i64,
) -> AppResult<Vec<CashierShift>> {
    let lim = limit.clamp(1, 200);
    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("substr(opened_at, 1, 10) >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("substr(opened_at, 1, 10) <= ?".to_string());
            args.push(Box::new(dt.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql =
            format!("SELECT * FROM cashier_shifts {where_sql} ORDER BY opened_at DESC LIMIT ?");
        args.push(Box::new(lim));
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), map_shift)?;
        let mut out = Vec::new();
        for r in rows {
            let mut s = r?;
            if s.status == "OPEN" {
                s.expected_cash = Some(compute_expected_cash(&s));
            }
            out.push(s);
        }
        Ok(out)
    })
}

// ---------------------------------------------------------------------------
// Pricing & Line Calculation
// ---------------------------------------------------------------------------

struct ResolvedLine {
    product_id: String,
    product_sku: String,
    product_name: String,
    unit_name: String,
    conversion_factor: f64,
    qty: f64,
    base_qty: f64,
    unit_price: i64,
    unit_cost_snapshot: i64,
    tier_applied: Option<String>,
    discount_amount: i64,
    line_total: i64,
    notes: String,
    stock_before: f64,
}

fn resolve_sale_line(
    conn: &Connection,
    product_id: &str,
    unit_name_req: Option<&str>,
    qty: f64,
    override_price: Option<i64>,
    discount_amount: i64,
    notes: &str,
) -> AppResult<ResolvedLine> {
    if qty <= 0.0 || !qty.is_finite() {
        return Err(AppError::Validation(
            "Jumlah barang harus lebih dari 0.".to_string(),
        ));
    }
    if discount_amount < 0 {
        return Err(AppError::Validation(
            "Diskon item tidak boleh negatif.".to_string(),
        ));
    }

    struct ProductSaleSnapshot {
        id: String,
        sku: String,
        name: String,
        base_unit: String,
        buy_price_avg: i64,
        sell_price: i64,
        stock_qty: f64,
        is_active: i64,
    }
    let prod: Option<ProductSaleSnapshot> = conn
        .query_row(
            "SELECT id, sku, name, base_unit, buy_price_avg, sell_price, stock_qty, is_active
             FROM products WHERE id = ?1",
            params![product_id],
            |row| {
                Ok(ProductSaleSnapshot {
                    id: row.get(0)?,
                    sku: row.get(1)?,
                    name: row.get(2)?,
                    base_unit: row.get(3)?,
                    buy_price_avg: row.get(4)?,
                    sell_price: row.get(5)?,
                    stock_qty: row.get(6)?,
                    is_active: row.get(7)?,
                })
            },
        )
        .optional()?;

    let ProductSaleSnapshot {
        id: pid,
        sku,
        name,
        base_unit,
        buy_price_avg: buy_avg,
        sell_price: base_sell_price,
        stock_qty: stock_before,
        is_active,
    } = prod.ok_or_else(|| AppError::NotFound("Produk tidak ditemukan.".to_string()))?;
    if is_active == 0 {
        return Err(AppError::Validation(format!(
            "Produk \"{name}\" sedang nonaktif dan tidak dapat dijual."
        )));
    }

    // Resolve unit & conversion factor
    let mut unit_name = base_unit.clone();
    let mut conversion_factor = 1.0f64;
    let mut unit_sell_price = base_sell_price;
    let mut is_base_unit = true;

    if let Some(req_unit) = unit_name_req.map(str::trim).filter(|s| !s.is_empty()) {
        if !req_unit.eq_ignore_ascii_case(&base_unit) {
            let found: Option<(String, f64, i64)> = conn
                .query_row(
                    "SELECT unit_name, conversion_factor, sell_price
                     FROM product_units
                     WHERE product_id = ?1 AND lower(unit_name) = lower(?2)",
                    params![pid, req_unit],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            if let Some((u_name, factor, u_price)) = found {
                unit_name = u_name;
                conversion_factor = factor;
                unit_sell_price = u_price;
                is_base_unit = false;
            } else {
                return Err(AppError::Validation(format!(
                    "Satuan \"{req_unit}\" tidak tersedia untuk produk \"{name}\"."
                )));
            }
        }
    }

    // Resolve wholesale price tier (pick highest min_qty <= qty)
    let tier: Option<(i64, String)> = if is_base_unit {
        conn.query_row(
            "SELECT price, label FROM price_tiers
             WHERE product_id = ?1
               AND (unit_name IS NULL OR unit_name = '' OR lower(unit_name) = lower(?2))
               AND min_qty <= ?3
             ORDER BY min_qty DESC LIMIT 1",
            params![pid, unit_name, qty],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
    } else {
        conn.query_row(
            "SELECT price, label FROM price_tiers
             WHERE product_id = ?1
               AND lower(unit_name) = lower(?2)
               AND min_qty <= ?3
             ORDER BY min_qty DESC LIMIT 1",
            params![pid, unit_name, qty],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
    };

    let (resolved_price, tier_applied) = if let Some(manual) = override_price {
        if manual < 0 {
            return Err(AppError::Validation(
                "Harga satuan tidak boleh negatif.".to_string(),
            ));
        }
        (manual, None)
    } else if let Some((tp, lbl)) = tier {
        let label = if lbl.trim().is_empty() {
            "Harga Grosir".to_string()
        } else {
            lbl
        };
        (tp, Some(label))
    } else {
        (unit_sell_price, None)
    };

    let line_gross = (qty * resolved_price as f64).round() as i64;
    if discount_amount > line_gross {
        return Err(AppError::Validation(format!(
            "Diskon pada \"{name}\" melebihi total harga item."
        )));
    }
    let line_total = line_gross - discount_amount;
    let base_qty = round_qty(qty * conversion_factor);

    Ok(ResolvedLine {
        product_id: pid,
        product_sku: sku,
        product_name: name,
        unit_name,
        conversion_factor,
        qty: round_qty(qty),
        base_qty,
        unit_price: resolved_price,
        unit_cost_snapshot: buy_avg,
        tier_applied,
        discount_amount,
        line_total,
        notes: notes.trim().to_string(),
        stock_before,
    })
}

fn calc_cart_discount(after_item_disc: i64, dtype: DiscountType, value: f64) -> AppResult<i64> {
    if value < 0.0 || !value.is_finite() {
        return Err(AppError::Validation(
            "Diskon nota tidak boleh negatif.".to_string(),
        ));
    }
    let raw = match dtype {
        DiscountType::Amount => value.round() as i64,
        DiscountType::Percent => {
            if value > 100.0 {
                return Err(AppError::Validation(
                    "Persentase diskon nota tidak boleh lebih dari 100%.".to_string(),
                ));
            }
            (after_item_disc as f64 * value / 100.0).round() as i64
        }
    };
    Ok(raw.clamp(0, after_item_disc.max(0)))
}

// ---------------------------------------------------------------------------
// Checkout, Hold, List, Detail, Void, Return
// ---------------------------------------------------------------------------

pub fn checkout(
    db: &Database,
    actor: &AuthContext,
    req: &CheckoutRequest,
) -> AppResult<SaleDetail> {
    if req.items.is_empty() {
        return Err(AppError::Validation(
            "Keranjang belanja masih kosong.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        // Load store tax & prefix config
        let (invoice_prefix, store_tax_enabled, store_tax_percent): (String, i64, f64) = tx
            .query_row(
                "SELECT invoice_prefix, tax_enabled, tax_percent FROM store_profile WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;

        // Delete held order if resuming from hold
        if let Some(hold_id) = req.hold_sale_id.as_deref().filter(|s| !s.is_empty()) {
            tx.execute(
                "DELETE FROM sales WHERE id = ?1 AND status = 'HOLD'",
                params![hold_id],
            )?;
        }

        // Resolve customer
        let (customer_id, customer_name, customer_limit, customer_debt) =
            if let Some(cid) = req.customer_id.as_deref().filter(|s| !s.is_empty()) {
                let row: Option<(String, String, i64, i64)> = tx
                    .query_row(
                        "SELECT id, name, credit_limit, total_debt FROM customers WHERE id = ?1 AND is_active = 1",
                        params![cid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .optional()?;
                let (id, name, limit, debt) = row.ok_or_else(|| {
                    AppError::NotFound("Pelanggan yang dipilih tidak ditemukan.".to_string())
                })?;
                (Some(id), name, limit, debt)
            } else {
                (None, "Pelanggan Umum".to_string(), 0, 0)
            };

        // Resolve items
        let mut lines = Vec::with_capacity(req.items.len());
        let mut subtotal = 0i64;
        let mut item_discount_total = 0i64;
        let mut hpp_total = 0i64;

        for item in &req.items {
            let line = resolve_sale_line(
                tx,
                &item.product_id,
                item.unit_name.as_deref(),
                item.qty,
                item.unit_price,
                item.discount_amount,
                &item.notes,
            )?;
            let line_gross = line.line_total + line.discount_amount;
            subtotal += line_gross;
            item_discount_total += line.discount_amount;
            hpp_total += (line.base_qty * line.unit_cost_snapshot as f64).round() as i64;
            lines.push(line);
        }

        let after_item_disc = (subtotal - item_discount_total).max(0);
        let cart_discount_amount =
            calc_cart_discount(after_item_disc, req.cart_discount_type, req.cart_discount_value)?;
        let taxable = (after_item_disc - cart_discount_amount).max(0);

        let use_tax = req.apply_tax.unwrap_or(store_tax_enabled != 0);
        let tax_percent = if use_tax {
            req.tax_percent.unwrap_or(store_tax_percent).clamp(0.0, 100.0)
        } else {
            0.0
        };
        let tax_amount = (taxable as f64 * tax_percent / 100.0).round() as i64;
        let grand_total = taxable + tax_amount;

        // Validate & aggregate split payments
        let mut cash_amount = 0i64;
        let mut non_cash_amount = 0i64;
        let mut debt_amount = 0i64;
        let mut valid_payments = Vec::new();

        for p in &req.payments {
            if p.amount < 0 {
                return Err(AppError::Validation(
                    "Nominal pembayaran tidak boleh negatif.".to_string(),
                ));
            }
            if p.amount == 0 && grand_total > 0 {
                continue;
            }
            match p.method {
                PaymentMethod::Cash => cash_amount += p.amount,
                PaymentMethod::Transfer | PaymentMethod::Qris => non_cash_amount += p.amount,
                PaymentMethod::Debt => debt_amount += p.amount,
            }
            valid_payments.push(p);
        }

        let total_tendered = cash_amount + non_cash_amount + debt_amount;
        if grand_total > 0 && total_tendered < grand_total {
            return Err(AppError::Validation(format!(
                "Pembayaran kurang Rp {} dari total tagihan Rp {}.",
                grand_total - total_tendered,
                grand_total
            )));
        }

        // Enforce customer & credit limit when DEBT is used
        if debt_amount > 0 {
            if customer_id.is_none() {
                return Err(AppError::Validation(
                    "Pilih pelanggan terlebih dahulu untuk transaksi Kasbon / Piutang.".to_string(),
                ));
            }
            if customer_limit <= 0 {
                return Err(AppError::Validation(format!(
                    "Pelanggan \"{customer_name}\" belum memiliki limit kasbon aktif. Atur limit kasbon di menu Pelanggan."
                )));
            }
            if customer_debt + debt_amount > customer_limit {
                let remaining = (customer_limit - customer_debt).max(0);
                return Err(AppError::Validation(format!(
                    "Kasbon melebihi limit kredit \"{customer_name}\". Sisa limit tersedia: Rp {remaining}."
                )));
            }
        }

        let excess = (total_tendered - grand_total).max(0);
        let change_amount = excess.min(cash_amount);
        let net_cash_kept = cash_amount - change_amount;
        let paid_total = net_cash_kept + non_cash_amount;

        // Active shift (optional so quick checkout / API tests still work cleanly if no shift opened)
        let active_shift = get_active_shift_conn(tx, &actor.user_id)?;
        let shift_id = active_shift.as_ref().map(|s| s.id.clone());

        let sale_id = new_id();
        let invoice_no = next_doc_no(tx, &invoice_prefix)?;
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
            "INSERT INTO sales (
                id, invoice_no, shift_id, user_id, user_name, customer_id, customer_name,
                status, subtotal, item_discount_total, cart_discount_type, cart_discount_value,
                cart_discount_amount, tax_percent, tax_amount, grand_total, hpp_total,
                paid_total, debt_amount, change_amount, returned_amount, due_date,
                notes, created_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                'COMPLETED', ?8, ?9, ?10, ?11,
                ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, 0, ?20,
                ?21, ?22, ?22
            )",
            params![
                sale_id,
                invoice_no,
                shift_id,
                actor.user_id,
                actor.full_name,
                customer_id,
                customer_name,
                subtotal,
                item_discount_total,
                req.cart_discount_type.as_str(),
                req.cart_discount_value,
                cart_discount_amount,
                tax_percent,
                tax_amount,
                grand_total,
                hpp_total,
                paid_total,
                debt_amount,
                change_amount,
                due_date,
                req.notes.trim(),
                now,
            ],
        )?;

        // Insert items & deduct stock using live stock inside same transaction
        for line in &lines {
            let item_id = new_id();
            tx.execute(
                "INSERT INTO sale_items (
                    id, sale_id, product_id, product_sku, product_name, unit_name,
                    conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                    tier_applied, discount_amount, line_total, returned_qty, notes
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, ?15)",
                params![
                    item_id,
                    sale_id,
                    line.product_id,
                    line.product_sku,
                    line.product_name,
                    line.unit_name,
                    line.conversion_factor,
                    line.qty,
                    line.base_qty,
                    line.unit_price,
                    line.unit_cost_snapshot,
                    line.tier_applied,
                    line.discount_amount,
                    line.line_total,
                    line.notes,
                ],
            )?;

            // Read latest stock in case same product appears on 2 lines in one cart (e.g. Pcs + Dus!)
            let current_stock: f64 = tx.query_row(
                "SELECT stock_qty FROM products WHERE id = ?1",
                params![line.product_id],
                |r| r.get(0),
            )?;
            let new_stock = round_qty(current_stock - line.base_qty);
            tx.execute(
                "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                params![new_stock, now, line.product_id],
            )?;

            let _ = line.stock_before;
            record_stock_movement(
                tx,
                &line.product_id,
                "SALE",
                current_stock,
                -line.base_qty,
                new_stock,
                line.unit_cost_snapshot,
                Some("sale"),
                Some(&sale_id),
                Some(&invoice_no),
                &format!("Penjualan {} ({} {})", invoice_no, line.qty, line.unit_name),
                actor,
            )?;
        }

        // Insert payment rows
        if valid_payments.is_empty() && grand_total == 0 {
            tx.execute(
                "INSERT INTO sale_payments (id, sale_id, method, amount, reference, created_at)
                 VALUES (?1, ?2, 'CASH', 0, '', ?3)",
                params![new_id(), sale_id, now],
            )?;
        } else {
            for p in valid_payments {
                tx.execute(
                    "INSERT INTO sale_payments (id, sale_id, method, amount, reference, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        new_id(),
                        sale_id,
                        p.method.as_str(),
                        p.amount,
                        p.reference.trim(),
                        now
                    ],
                )?;
            }
        }

        // Update customer debt if kasbon
        if let Some(ref cid) = customer_id {
            if debt_amount > 0 {
                tx.execute(
                    "UPDATE customers SET total_debt = total_debt + ?1, updated_at = ?2 WHERE id = ?3",
                    params![debt_amount, now, cid],
                )?;
            }
            // Award 1 point per Rp 10.000 paid
            let earned_points = paid_total / 10_000;
            if earned_points > 0 {
                tx.execute(
                    "UPDATE customers SET points = points + ?1, updated_at = ?2 WHERE id = ?3",
                    params![earned_points, now, cid],
                )?;
            }
        }

        // Update active shift counters
        if let Some(ref sid) = shift_id {
            tx.execute(
                "UPDATE cashier_shifts SET
                    total_sales_count = total_sales_count + 1,
                    total_sales_amount = total_sales_amount + ?1,
                    total_cash_sales = total_cash_sales + ?2,
                    total_non_cash_sales = total_non_cash_sales + ?3,
                    total_debt_sales = total_debt_sales + ?4
                 WHERE id = ?5",
                params![grand_total, net_cash_kept, non_cash_amount, debt_amount, sid],
            )?;
        }

        write_audit(
            tx,
            actor,
            "SALE_CREATE",
            "sale",
            Some(&sale_id),
            &format!("Transaksi {invoice_no} selesai (Rp {grand_total})"),
            Some(&json!({
                "invoice_no": invoice_no,
                "grand_total": grand_total,
                "debt_amount": debt_amount,
                "items": lines.len()
            })),
        )?;

        get_sale_detail_conn(tx, &sale_id)
    })
}

pub fn hold_sale(
    db: &Database,
    actor: &AuthContext,
    req: &HoldSaleRequest,
) -> AppResult<SaleDetail> {
    if req.items.is_empty() {
        return Err(AppError::Validation(
            "Tidak dapat menahan transaksi kosong.".to_string(),
        ));
    }
    let now = now_iso();
    db.with_tx(|tx| {
        let (customer_id, customer_name) =
            if let Some(cid) = req.customer_id.as_deref().filter(|s| !s.is_empty()) {
                let name: Option<String> = tx
                    .query_row("SELECT name FROM customers WHERE id = ?1", params![cid], |r| {
                        r.get(0)
                    })
                    .optional()?;
                (Some(cid.to_string()), name.unwrap_or_else(|| "Pelanggan Umum".to_string()))
            } else {
                (None, "Pelanggan Umum".to_string())
            };

        let mut lines = Vec::new();
        let mut subtotal = 0i64;
        let mut item_discount_total = 0i64;
        for item in &req.items {
            let line = resolve_sale_line(
                tx,
                &item.product_id,
                item.unit_name.as_deref(),
                item.qty,
                item.unit_price,
                item.discount_amount,
                &item.notes,
            )?;
            subtotal += line.line_total + line.discount_amount;
            item_discount_total += line.discount_amount;
            lines.push(line);
        }
        let after_item_disc = (subtotal - item_discount_total).max(0);
        let cart_disc =
            calc_cart_discount(after_item_disc, req.cart_discount_type, req.cart_discount_value)?;
        let grand_total = (after_item_disc - cart_disc).max(0);

        let sale_id = new_id();
        let hold_no = next_doc_no(tx, "HOLD")?;
        let label = req
            .hold_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&customer_name)
            .to_string();

        tx.execute(
            "INSERT INTO sales (
                id, invoice_no, user_id, user_name, customer_id, customer_name,
                status, subtotal, item_discount_total, cart_discount_type, cart_discount_value,
                cart_discount_amount, grand_total, hold_label, notes, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'HOLD', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
            params![
                sale_id,
                hold_no,
                actor.user_id,
                actor.full_name,
                customer_id,
                customer_name,
                subtotal,
                item_discount_total,
                req.cart_discount_type.as_str(),
                req.cart_discount_value,
                cart_disc,
                grand_total,
                label,
                req.notes.trim(),
                now
            ],
        )?;

        for line in lines {
            tx.execute(
                "INSERT INTO sale_items (
                    id, sale_id, product_id, product_sku, product_name, unit_name,
                    conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                    tier_applied, discount_amount, line_total, returned_qty, notes
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, ?15)",
                params![
                    new_id(),
                    sale_id,
                    line.product_id,
                    line.product_sku,
                    line.product_name,
                    line.unit_name,
                    line.conversion_factor,
                    line.qty,
                    line.base_qty,
                    line.unit_price,
                    line.unit_cost_snapshot,
                    line.tier_applied,
                    line.discount_amount,
                    line.line_total,
                    line.notes,
                ],
            )?;
        }

        get_sale_detail_conn(tx, &sale_id)
    })
}

pub fn list_held_sales(db: &Database) -> AppResult<Vec<SaleDetail>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM sales WHERE status = 'HOLD' ORDER BY created_at DESC LIMIT 100",
        )?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            out.push(get_sale_detail_conn(conn, &id)?);
        }
        Ok(out)
    })
}

pub fn delete_held_sale(db: &Database, _actor: &AuthContext, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "DELETE FROM sales WHERE id = ?1 AND status = 'HOLD'",
            params![id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(
                "Transaksi tertahan tidak ditemukan.".to_string(),
            ));
        }
        Ok(())
    })
}

pub fn get_sale_detail_conn(conn: &Connection, id: &str) -> AppResult<SaleDetail> {
    let sale = conn
        .query_row("SELECT * FROM sales WHERE id = ?1", params![id], map_sale)
        .optional()?
        .ok_or_else(|| AppError::NotFound("Transaksi penjualan tidak ditemukan.".to_string()))?;

    let mut items_stmt =
        conn.prepare("SELECT * FROM sale_items WHERE sale_id = ?1 ORDER BY rowid ASC")?;
    let items = items_stmt
        .query_map(params![id], map_sale_item)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut pay_stmt =
        conn.prepare("SELECT * FROM sale_payments WHERE sale_id = ?1 ORDER BY created_at ASC")?;
    let payments = pay_stmt
        .query_map(params![id], map_sale_payment)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(SaleDetail {
        sale,
        items,
        payments,
    })
}

pub fn get_sale_detail(db: &Database, id: &str) -> AppResult<SaleDetail> {
    db.with_conn(|conn| get_sale_detail_conn(conn, id))
}

pub fn list_sales(db: &Database, filter: &SaleFilter) -> AppResult<PagedResult<Sale>> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;

    db.with_conn(|conn| {
        let mut clauses = Vec::new();
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        if let Some(search) = filter
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push(
                "(invoice_no LIKE ? OR customer_name LIKE ? OR user_name LIKE ?)".to_string(),
            );
            let like = format!("%{search}%");
            args.push(Box::new(like.clone()));
            args.push(Box::new(like.clone()));
            args.push(Box::new(like));
        }
        if let Some(status) = filter
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("status = ?".to_string());
            args.push(Box::new(status.to_uppercase()));
        }
        if let Some(cid) = filter
            .customer_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("customer_id = ?".to_string());
            args.push(Box::new(cid.to_string()));
        }
        if let Some(uid) = filter
            .user_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("user_id = ?".to_string());
            args.push(Box::new(uid.to_string()));
        }
        if let Some(sid) = filter
            .shift_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("shift_id = ?".to_string());
            args.push(Box::new(sid.to_string()));
        }
        if let Some(df) = filter
            .date_from
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("substr(created_at, 1, 10) >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = filter
            .date_to
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("substr(created_at, 1, 10) <= ?".to_string());
            args.push(Box::new(dt.to_string()));
        }
        if filter.debt_only.unwrap_or(false) {
            clauses
                .push("status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0".to_string());
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };

        let count_sql = format!("SELECT COUNT(*) FROM sales {where_sql}");
        let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, refs.as_slice(), |r| r.get(0))?;

        let data_sql =
            format!("SELECT * FROM sales {where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?");
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let refs2: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let mut stmt = conn.prepare(&data_sql)?;
        let items = stmt
            .query_map(refs2.as_slice(), map_sale)?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(PagedResult::new(items, total, page, page_size))
    })
}

pub fn void_sale(
    db: &Database,
    actor: &AuthContext,
    sale_id: &str,
    req: &VoidSaleRequest,
) -> AppResult<SaleDetail> {
    let reason = req.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation(
            "Alasan pembatalan (void) wajib diisi.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let approver = verify_supervisor_pin_conn(tx, &req.supervisor_pin)?;
        let detail = get_sale_detail_conn(tx, sale_id)?;
        if detail.sale.status == "VOID" {
            return Err(AppError::Conflict(
                "Transaksi ini sudah pernah dibatalkan.".to_string(),
            ));
        }
        if detail.sale.status == "HOLD" {
            return Err(AppError::Validation(
                "Gunakan hapus nota tertahan untuk membatalkan HOLD.".to_string(),
            ));
        }

        // Restore remaining unreturned stock
        for item in &detail.items {
            let unreturned_qty = round_qty((item.qty - item.returned_qty).max(0.0));
            if unreturned_qty <= 0.0 {
                continue;
            }
            let restore_base = round_qty(unreturned_qty * item.conversion_factor);
            let cur_stock: f64 = tx.query_row(
                "SELECT stock_qty FROM products WHERE id = ?1",
                params![item.product_id],
                |r| r.get(0),
            )?;
            let new_stock = round_qty(cur_stock + restore_base);
            tx.execute(
                "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                params![new_stock, now, item.product_id],
            )?;
            record_stock_movement(
                tx,
                &item.product_id,
                "SALE_VOID",
                cur_stock,
                restore_base,
                new_stock,
                item.unit_cost_snapshot,
                Some("sale_void"),
                Some(sale_id),
                Some(&detail.sale.invoice_no),
                &format!("Void {} - {}", detail.sale.invoice_no, reason),
                actor,
            )?;
        }

        // Reverse customer debt
        if let Some(ref cid) = detail.sale.customer_id {
            if detail.sale.debt_amount > 0 {
                tx.execute(
                    "UPDATE customers SET total_debt = MAX(0, total_debt - ?1), updated_at = ?2 WHERE id = ?3",
                    params![detail.sale.debt_amount, now, cid],
                )?;
            }
        }

        // Reverse open shift totals if still OPEN
        if let Some(ref sid) = detail.sale.shift_id {
            let cash_sum: i64 = detail
                .payments
                .iter()
                .filter(|p| p.method == "CASH")
                .map(|p| p.amount)
                .sum();
            let non_cash_sum: i64 = detail
                .payments
                .iter()
                .filter(|p| p.method == "TRANSFER" || p.method == "QRIS")
                .map(|p| p.amount)
                .sum();
            let net_cash = (cash_sum - detail.sale.change_amount).max(0);
            tx.execute(
                "UPDATE cashier_shifts SET
                    total_sales_count = MAX(0, total_sales_count - 1),
                    total_sales_amount = MAX(0, total_sales_amount - ?1),
                    total_cash_sales = MAX(0, total_cash_sales - ?2),
                    total_non_cash_sales = MAX(0, total_non_cash_sales - ?3),
                    total_debt_sales = MAX(0, total_debt_sales - ?4)
                 WHERE id = ?5 AND status = 'OPEN'",
                params![
                    detail.sale.grand_total,
                    net_cash,
                    non_cash_sum,
                    detail.sale.debt_amount,
                    sid
                ],
            )?;
        }

        tx.execute(
            "UPDATE sales SET status = 'VOID', void_reason = ?1, voided_by = ?2, voided_at = ?3, debt_amount = 0, updated_at = ?3
             WHERE id = ?4",
            params![reason, approver.full_name, now, sale_id],
        )?;

        write_audit(
            tx,
            actor,
            "SALE_VOID",
            "sale",
            Some(sale_id),
            &format!(
                "Void transaksi {} (disetujui {}): {}",
                detail.sale.invoice_no, approver.full_name, reason
            ),
            Some(&json!({
                "invoice_no": detail.sale.invoice_no,
                "grand_total": detail.sale.grand_total,
                "approved_by": approver.full_name,
                "reason": reason
            })),
        )?;

        get_sale_detail_conn(tx, sale_id)
    })
}

pub fn create_sale_return(
    db: &Database,
    actor: &AuthContext,
    req: &CreateSaleReturnRequest,
) -> AppResult<SaleReturnDetail> {
    if req.items.is_empty() {
        return Err(AppError::Validation(
            "Pilih minimal satu barang untuk diretur.".to_string(),
        ));
    }
    let reason = req.reason.trim();
    if reason.is_empty() {
        return Err(AppError::Validation(
            "Alasan retur wajib diisi.".to_string(),
        ));
    }
    let refund_method = req.refund_method.trim().to_uppercase();
    if !matches!(refund_method.as_str(), "CASH" | "TRANSFER" | "DEBT_REDUCE") {
        return Err(AppError::Validation(
            "Metode pengembalian dana tidak valid (CASH/TRANSFER/DEBT_REDUCE).".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let approver = verify_supervisor_pin_conn(tx, &req.supervisor_pin)?;
        let ret_prefix: String = tx.query_row(
            "SELECT return_prefix FROM store_profile WHERE id = 1",
            [],
            |r| r.get(0),
        )?;
        let detail = get_sale_detail_conn(tx, &req.sale_id)?;
        if !matches!(
            detail.sale.status.as_str(),
            "COMPLETED" | "PARTIAL_RETURN"
        ) {
            return Err(AppError::Validation(
                "Hanya transaksi selesai yang dapat diretur.".to_string(),
            ));
        }

        let return_id = new_id();
        let return_no = next_doc_no(tx, &ret_prefix)?;
        let shift_id = get_active_shift_conn(tx, &actor.user_id)?.map(|s| s.id);
        let mut total_refund = 0i64;
        let mut ret_items = Vec::new();

        for input in &req.items {
            if input.qty <= 0.0 || !input.qty.is_finite() {
                return Err(AppError::Validation(
                    "Jumlah retur harus lebih dari 0.".to_string(),
                ));
            }
            let sale_item = detail
                .items
                .iter()
                .find(|si| si.id == input.sale_item_id)
                .ok_or_else(|| {
                    AppError::NotFound("Item transaksi tidak ditemukan untuk diretur.".to_string())
                })?;
            let max_ret = round_qty(sale_item.qty - sale_item.returned_qty);
            if input.qty > max_ret + 0.0001 {
                return Err(AppError::Validation(format!(
                    "Jumlah retur \"{}\" melebihi sisa yang dapat diretur ({max_ret} {}).",
                    sale_item.product_name, sale_item.unit_name
                )));
            }

            let effective_unit_price = if sale_item.qty > 0.0 {
                (sale_item.line_total as f64 / sale_item.qty).round() as i64
            } else {
                sale_item.unit_price
            };
            let refund_amount = (input.qty * effective_unit_price as f64).round() as i64;
            let base_qty = round_qty(input.qty * sale_item.conversion_factor);
            total_refund += refund_amount;

            ret_items.push((
                new_id(),
                sale_item.clone(),
                round_qty(input.qty),
                base_qty,
                refund_amount,
                input.restock,
            ));
        }

        tx.execute(
            "INSERT INTO sale_returns (
                id, return_no, sale_id, invoice_no, user_id, user_name,
                approved_by, refund_method, total_refund, reason, shift_id, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                return_id,
                return_no,
                detail.sale.id,
                detail.sale.invoice_no,
                actor.user_id,
                actor.full_name,
                approver.full_name,
                refund_method,
                total_refund,
                reason,
                shift_id,
                now
            ],
        )?;

        let mut built_items = Vec::new();
        for (ri_id, si, q, base_q, refund_amt, restock) in ret_items {
            tx.execute(
                "INSERT INTO sale_return_items (
                    id, return_id, sale_item_id, product_id, product_name, unit_name,
                    conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                    refund_amount, restock
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    ri_id,
                    return_id,
                    si.id,
                    si.product_id,
                    si.product_name,
                    si.unit_name,
                    si.conversion_factor,
                    q,
                    base_q,
                    si.unit_price,
                    si.unit_cost_snapshot,
                    refund_amt,
                    i64::from(restock),
                ],
            )?;

            tx.execute(
                "UPDATE sale_items SET returned_qty = returned_qty + ?1 WHERE id = ?2",
                params![q, si.id],
            )?;

            if restock {
                let cur_stock: f64 = tx.query_row(
                    "SELECT stock_qty FROM products WHERE id = ?1",
                    params![si.product_id],
                    |r| r.get(0),
                )?;
                let new_stock = round_qty(cur_stock + base_q);
                tx.execute(
                    "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                    params![new_stock, now, si.product_id],
                )?;
                record_stock_movement(
                    tx,
                    &si.product_id,
                    "SALE_RETURN",
                    cur_stock,
                    base_q,
                    new_stock,
                    si.unit_cost_snapshot,
                    Some("sale_return"),
                    Some(&return_id),
                    Some(&return_no),
                    &format!("Retur {} dari {} - {}", return_no, detail.sale.invoice_no, reason),
                    actor,
                )?;
            }

            built_items.push(SaleReturnItem {
                id: ri_id,
                return_id: return_id.clone(),
                sale_item_id: si.id,
                product_id: si.product_id,
                product_name: si.product_name,
                unit_name: si.unit_name,
                conversion_factor: si.conversion_factor,
                qty: q,
                base_qty: base_q,
                unit_price: si.unit_price,
                unit_cost_snapshot: si.unit_cost_snapshot,
                refund_amount: refund_amt,
                restock,
            });
        }

        // Check if fully returned
        let unreturned_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM sale_items WHERE sale_id = ?1 AND (qty - returned_qty) > 0.0001",
            params![detail.sale.id],
            |r| r.get(0),
        )?;
        let new_status = if unreturned_count == 0 {
            "RETURNED"
        } else {
            "PARTIAL_RETURN"
        };

        let mut new_debt = detail.sale.debt_amount;
        if refund_method == "DEBT_REDUCE" {
            let reduce = total_refund.min(detail.sale.debt_amount);
            new_debt = detail.sale.debt_amount - reduce;
            if let Some(ref cid) = detail.sale.customer_id {
                if reduce > 0 {
                    tx.execute(
                        "UPDATE customers SET total_debt = MAX(0, total_debt - ?1), updated_at = ?2 WHERE id = ?3",
                        params![reduce, now, cid],
                    )?;
                }
            }
        } else if refund_method == "CASH" {
            if let Some(ref sid) = shift_id {
                tx.execute(
                    "UPDATE cashier_shifts SET total_returns_amount = total_returns_amount + ?1 WHERE id = ?2 AND status = 'OPEN'",
                    params![total_refund, sid],
                )?;
            }
        }

        tx.execute(
            "UPDATE sales SET status = ?1, returned_amount = returned_amount + ?2, debt_amount = ?3, updated_at = ?4 WHERE id = ?5",
            params![new_status, total_refund, new_debt, now, detail.sale.id],
        )?;

        write_audit(
            tx,
            actor,
            "SALE_RETURN",
            "sale_return",
            Some(&return_id),
            &format!(
                "Retur {return_no} untuk {} sebesar Rp {total_refund} (disetujui {})",
                detail.sale.invoice_no, approver.full_name
            ),
            Some(&json!({ "refund_method": refund_method, "reason": reason })),
        )?;

        Ok(SaleReturnDetail {
            sale_return: SaleReturn {
                id: return_id,
                return_no,
                sale_id: detail.sale.id,
                invoice_no: detail.sale.invoice_no,
                user_id: actor.user_id.clone(),
                user_name: actor.full_name.clone(),
                approved_by: approver.full_name,
                refund_method,
                total_refund,
                reason: reason.to_string(),
                shift_id,
                created_at: now,
            },
            items: built_items,
        })
    })
}

pub fn list_sale_returns(db: &Database, sale_id: Option<&str>) -> AppResult<Vec<SaleReturnDetail>> {
    db.with_conn(|conn| {
        let mut out = Vec::new();
        let ids: Vec<SaleReturn> = if let Some(sid) = sale_id.filter(|s| !s.is_empty()) {
            let mut stmt = conn.prepare(
                "SELECT * FROM sale_returns WHERE sale_id = ?1 ORDER BY created_at DESC",
            )?;
            let rows = stmt.query_map(params![sid], |row| {
                Ok(SaleReturn {
                    id: row.get("id")?,
                    return_no: row.get("return_no")?,
                    sale_id: row.get("sale_id")?,
                    invoice_no: row.get("invoice_no")?,
                    user_id: row.get("user_id")?,
                    user_name: row.get("user_name")?,
                    approved_by: row.get("approved_by")?,
                    refund_method: row.get("refund_method")?,
                    total_refund: row.get("total_refund")?,
                    reason: row.get("reason")?,
                    shift_id: row.get("shift_id")?,
                    created_at: row.get("created_at")?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            let mut stmt =
                conn.prepare("SELECT * FROM sale_returns ORDER BY created_at DESC LIMIT 100")?;
            let rows = stmt.query_map([], |row| {
                Ok(SaleReturn {
                    id: row.get("id")?,
                    return_no: row.get("return_no")?,
                    sale_id: row.get("sale_id")?,
                    invoice_no: row.get("invoice_no")?,
                    user_id: row.get("user_id")?,
                    user_name: row.get("user_name")?,
                    approved_by: row.get("approved_by")?,
                    refund_method: row.get("refund_method")?,
                    total_refund: row.get("total_refund")?,
                    reason: row.get("reason")?,
                    shift_id: row.get("shift_id")?,
                    created_at: row.get("created_at")?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        for sr in ids {
            let mut stmt = conn.prepare("SELECT * FROM sale_return_items WHERE return_id = ?1")?;
            let items = stmt
                .query_map(params![sr.id], |row| {
                    Ok(SaleReturnItem {
                        id: row.get("id")?,
                        return_id: row.get("return_id")?,
                        sale_item_id: row.get("sale_item_id")?,
                        product_id: row.get("product_id")?,
                        product_name: row.get("product_name")?,
                        unit_name: row.get("unit_name")?,
                        conversion_factor: row.get("conversion_factor")?,
                        qty: row.get("qty")?,
                        base_qty: row.get("base_qty")?,
                        unit_price: row.get("unit_price")?,
                        unit_cost_snapshot: row.get("unit_cost_snapshot")?,
                        refund_amount: row.get("refund_amount")?,
                        restock: row.get::<_, i64>("restock")? != 0,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            out.push(SaleReturnDetail {
                sale_return: sr,
                items,
            });
        }
        Ok(out)
    })
}

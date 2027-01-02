use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::auth::verify_supervisor_pin_conn;
use crate::db::{
    date_range_upper_exclusive, new_id, next_doc_no, now_iso, record_stock_movement, round_qty,
    write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, CashierShift, CheckoutRequest, CloseShiftRequest, CreateSaleReturnRequest,
    DiscountType, HoldSaleRequest, OpenShiftRequest, PagedResult, PaymentMethod, Sale, SaleDetail,
    SaleFilter, SaleItem, SalePayment, SaleReturn, SaleReturnDetail, SaleReturnItem, UserRole,
    VoidSaleRequest,
};
use crate::products::load_bundle_items;
use crate::store::{
    format_bank_account_label, get_bank_account_conn, get_loyalty_settings_conn,
    record_point_transaction,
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
        points_earned: row.get("points_earned").unwrap_or(0),
        points_redeemed: row.get("points_redeemed").unwrap_or(0),
        points_discount_amount: row.get("points_discount_amount").unwrap_or(0),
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
        bank_account_id: row.get("bank_account_id")?,
        bank_account_label: row
            .get::<_, Option<String>>("bank_account_label")?
            .unwrap_or_default(),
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
            clauses.push("opened_at >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("opened_at < ?".to_string());
            args.push(Box::new(date_range_upper_exclusive(dt)));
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

struct BundleComponentSnapshot {
    component_product_id: String,
    qty: f64,
    unit_cost: i64,
}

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
    is_bundle: bool,
    bundle_components: Vec<BundleComponentSnapshot>,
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
        is_bundle: i64,
        is_active: i64,
    }
    let prod: Option<ProductSaleSnapshot> = conn
        .query_row(
            "SELECT id, sku, name, base_unit, buy_price_avg, sell_price, stock_qty, is_bundle, is_active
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
                    is_bundle: row.get(7)?,
                    is_active: row.get(8)?,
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
        is_bundle: is_bundle_int,
        is_active,
    } = prod.ok_or_else(|| AppError::NotFound("Produk tidak ditemukan.".to_string()))?;
    if is_active == 0 {
        return Err(AppError::Validation(format!(
            "Produk \"{name}\" sedang nonaktif dan tidak dapat dijual."
        )));
    }
    let is_bundle = is_bundle_int != 0;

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

    let (unit_cost_snapshot, bundle_components) = if is_bundle {
        let items = load_bundle_items(conn, &pid)?;
        if items.is_empty() {
            return Err(AppError::Validation(format!(
                "Paket/bundle \"{name}\" belum memiliki komponen produk."
            )));
        }
        let hpp_sum: f64 = items
            .iter()
            .map(|c| c.qty * c.component_buy_price_avg as f64)
            .sum();
        let snaps = items
            .into_iter()
            .map(|c| BundleComponentSnapshot {
                component_product_id: c.component_product_id,
                qty: c.qty,
                unit_cost: c.component_buy_price_avg,
            })
            .collect();
        (hpp_sum.round() as i64, snaps)
    } else {
        (buy_avg, Vec::new())
    };

    Ok(ResolvedLine {
        product_id: pid,
        product_sku: sku,
        product_name: name,
        unit_name,
        conversion_factor,
        qty: round_qty(qty),
        base_qty,
        unit_price: resolved_price,
        unit_cost_snapshot,
        tier_applied,
        discount_amount,
        line_total,
        notes: notes.trim().to_string(),
        stock_before,
        is_bundle,
        bundle_components,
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

fn authorize_supervisor_action(
    conn: &Connection,
    actor: &AuthContext,
    supervisor_pin: &str,
) -> AppResult<String> {
    let trimmed = supervisor_pin.trim();
    if trimmed.is_empty() {
        if matches!(actor.role, UserRole::Owner | UserRole::Manager) {
            return Ok(actor.full_name.clone());
        }
        return Err(AppError::Forbidden(
            "PIN otorisasi Pemilik atau Manajer wajib diisi oleh Kasir.".to_string(),
        ));
    }
    let approver = verify_supervisor_pin_conn(conn, trimmed)?;
    Ok(approver.full_name)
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

        // Resolve customer & loyalty settings
        let loyalty = get_loyalty_settings_conn(tx);
        let (customer_id, customer_name, customer_limit, customer_debt, customer_points) =
            if let Some(cid) = req.customer_id.as_deref().filter(|s| !s.is_empty()) {
                let row: Option<(String, String, i64, i64, i64)> = tx
                    .query_row(
                        "SELECT id, name, credit_limit, total_debt, points FROM customers WHERE id = ?1 AND is_active = 1",
                        params![cid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()?;
                let (id, name, limit, debt, points) = row.ok_or_else(|| {
                    AppError::NotFound("Pelanggan yang dipilih tidak ditemukan.".to_string())
                })?;
                (Some(id), name, limit, debt, points)
            } else {
                (None, "Pelanggan Umum".to_string(), 0, 0, 0)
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
        let after_cart_disc = (after_item_disc - cart_discount_amount).max(0);

        // Enforce RBAC: Cashier requires Owner/Manager supervisor PIN for any cart or line discount
        let has_discount =
            req.cart_discount_value > 0.0 || req.items.iter().any(|i| i.discount_amount > 0);
        let discount_approver: Option<String> =
            if actor.role == UserRole::Cashier && has_discount {
                let pin = req
                    .supervisor_pin
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        AppError::Forbidden(
                            "Kasir memerlukan PIN Pemilik atau Manajer untuk memberikan diskon."
                                .to_string(),
                        )
                    })?;
                let approver = verify_supervisor_pin_conn(tx, pin)?;
                Some(approver.full_name)
            } else {
                None
            };

        // Validate & apply loyalty point redemption
        let points_redeemed_req = req.redeem_points.unwrap_or(0);
        if points_redeemed_req < 0 {
            return Err(AppError::Validation(
                "Jumlah poin yang ditukar tidak boleh negatif.".to_string(),
            ));
        }
        let (points_redeemed, points_discount_amount) = if points_redeemed_req > 0 {
            if !loyalty.enabled {
                return Err(AppError::Validation(
                    "Fitur poin member sedang dinonaktifkan di pengaturan toko.".to_string(),
                ));
            }
            if customer_id.is_none() {
                return Err(AppError::Validation(
                    "Pilih pelanggan member terlebih dahulu untuk menukar poin.".to_string(),
                ));
            }
            if loyalty.point_value_rp <= 0 {
                return Err(AppError::Validation(
                    "Nilai tukar poin member belum diatur (harus lebih dari Rp 0).".to_string(),
                ));
            }
            if points_redeemed_req > customer_points {
                return Err(AppError::Validation(format!(
                    "Saldo poin \"{customer_name}\" tidak mencukupi (tersedia {customer_points} poin)."
                )));
            }
            if after_cart_disc <= 0 {
                (0, 0)
            } else {
                // Batasi poin yang dipotong agar pelanggan tidak kehilangan poin melebihi tagihan
                let max_useful_points =
                    (after_cart_disc + loyalty.point_value_rp - 1) / loyalty.point_value_rp;
                let actual_points = points_redeemed_req.min(max_useful_points);
                let discount = actual_points
                    .saturating_mul(loyalty.point_value_rp)
                    .min(after_cart_disc);
                (actual_points, discount)
            }
        } else {
            (0, 0)
        };

        let taxable = (after_cart_disc - points_discount_amount).max(0);

        let use_tax = req.apply_tax.unwrap_or(store_tax_enabled != 0);
        let tax_percent = if use_tax {
            let raw_tax = req.tax_percent.unwrap_or(store_tax_percent);
            if !raw_tax.is_finite() || !(0.0..=100.0).contains(&raw_tax) {
                return Err(AppError::Validation(
                    "Persentase pajak harus antara 0% sampai 100%.".to_string(),
                ));
            }
            raw_tax
        } else {
            0.0
        };
        let tax_amount = (taxable as f64 * tax_percent / 100.0).round() as i64;
        let grand_total = taxable + tax_amount;

        // Validate & aggregate split payments
        struct ResolvedPayment<'a> {
            method: PaymentMethod,
            amount: i64,
            reference: &'a str,
            bank_account_id: Option<String>,
            bank_account_label: String,
        }

        let mut cash_amount = 0i64;
        let mut non_cash_amount = 0i64;
        let mut debt_amount = 0i64;
        let mut valid_payments: Vec<ResolvedPayment<'_>> = Vec::new();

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
                PaymentMethod::Cash => cash_amount = cash_amount.saturating_add(p.amount),
                PaymentMethod::Transfer | PaymentMethod::Qris => {
                    non_cash_amount = non_cash_amount.saturating_add(p.amount);
                }
                PaymentMethod::Debt => debt_amount = debt_amount.saturating_add(p.amount),
            }

            let (bank_account_id, bank_account_label) = match p
                .bank_account_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(acct_id) if matches!(p.method, PaymentMethod::Transfer | PaymentMethod::Qris) => {
                    let acct = get_bank_account_conn(tx, acct_id)?.ok_or_else(|| {
                        AppError::Validation(
                            "Rekening bank toko yang dipilih tidak ditemukan.".to_string(),
                        )
                    })?;
                    if !acct.is_active {
                        return Err(AppError::Validation(format!(
                            "Rekening toko \"{}\" sedang tidak aktif. Pilih rekening aktif lain.",
                            acct.bank_name
                        )));
                    }
                    let label = format_bank_account_label(
                        &acct.bank_name,
                        &acct.account_number,
                        &acct.account_holder,
                    );
                    (Some(acct.id), label)
                }
                _ => (None, String::new()),
            };

            valid_payments.push(ResolvedPayment {
                method: p.method,
                amount: p.amount,
                reference: p.reference.trim(),
                bank_account_id,
                bank_account_label,
            });
        }

        if non_cash_amount.saturating_add(debt_amount) > grand_total {
            return Err(AppError::Validation(format!(
                "Total pembayaran non-tunai/kasbon (Rp {}) tidak boleh melebihi total tagihan (Rp {grand_total}).",
                non_cash_amount.saturating_add(debt_amount)
            )));
        }

        let total_tendered = cash_amount
            .saturating_add(non_cash_amount)
            .saturating_add(debt_amount);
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

        let points_earned = if loyalty.enabled && customer_id.is_some() && loyalty.earn_per_rp > 0 {
            paid_total / loyalty.earn_per_rp
        } else {
            0
        };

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
                paid_total, debt_amount, change_amount, returned_amount,
                points_earned, points_redeemed, points_discount_amount,
                due_date, notes, created_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                'COMPLETED', ?8, ?9, ?10, ?11,
                ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, 0,
                ?20, ?21, ?22,
                ?23, ?24, ?25, ?25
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
                points_earned,
                points_redeemed,
                points_discount_amount,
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

            let _ = line.stock_before;
            if line.is_bundle {
                // Deduct every component's live stock atomically using SALE_BUNDLE movement
                for comp in &line.bundle_components {
                    let deduct = round_qty(line.base_qty * comp.qty);
                    let cur_stock: f64 = tx.query_row(
                        "SELECT stock_qty FROM products WHERE id = ?1",
                        params![comp.component_product_id],
                        |r| r.get(0),
                    )?;
                    let new_stock = round_qty(cur_stock - deduct);
                    tx.execute(
                        "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                        params![new_stock, now, comp.component_product_id],
                    )?;
                    record_stock_movement(
                        tx,
                        &comp.component_product_id,
                        "SALE_BUNDLE",
                        cur_stock,
                        -deduct,
                        new_stock,
                        comp.unit_cost,
                        Some("sale"),
                        Some(&sale_id),
                        Some(&invoice_no),
                        &format!(
                            "Paket {} ({} x {}) pada {}",
                            line.product_name, line.qty, line.unit_name, invoice_no
                        ),
                        actor,
                    )?;
                }
            } else {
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
        }

        // Insert payment rows
        if valid_payments.is_empty() && grand_total == 0 {
            tx.execute(
                "INSERT INTO sale_payments (id, sale_id, method, amount, reference, bank_account_id, bank_account_label, created_at)
                 VALUES (?1, ?2, 'CASH', 0, '', NULL, '', ?3)",
                params![new_id(), sale_id, now],
            )?;
        } else {
            for p in valid_payments {
                tx.execute(
                    "INSERT INTO sale_payments (id, sale_id, method, amount, reference, bank_account_id, bank_account_label, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        new_id(),
                        sale_id,
                        p.method.as_str(),
                        p.amount,
                        p.reference,
                        p.bank_account_id,
                        p.bank_account_label,
                        now
                    ],
                )?;
            }
        }

        // Update customer debt & loyalty points ledger
        if let Some(ref cid) = customer_id {
            if debt_amount > 0 {
                tx.execute(
                    "UPDATE customers SET total_debt = total_debt + ?1, updated_at = ?2 WHERE id = ?3",
                    params![debt_amount, now, cid],
                )?;
            }
            let mut running_points = customer_points;
            if points_redeemed > 0 {
                running_points = (running_points - points_redeemed).max(0);
                record_point_transaction(
                    tx,
                    cid,
                    Some(&sale_id),
                    -points_redeemed,
                    running_points,
                    &format!("Tukar poin transaksi {invoice_no}"),
                )?;
            }
            if points_earned > 0 {
                running_points += points_earned;
                record_point_transaction(
                    tx,
                    cid,
                    Some(&sale_id),
                    points_earned,
                    running_points,
                    &format!("Poin belanja {invoice_no}"),
                )?;
            }
            if points_redeemed > 0 || points_earned > 0 {
                tx.execute(
                    "UPDATE customers SET points = ?1, updated_at = ?2 WHERE id = ?3",
                    params![running_points, now, cid],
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
                "items": lines.len(),
                "discount_approved_by": discount_approver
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
            "SELECT * FROM sales WHERE status = 'HOLD' ORDER BY created_at DESC LIMIT 100",
        )?;
        let sales_list = stmt
            .query_map([], map_sale)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if sales_list.is_empty() {
            return Ok(Vec::new());
        }

        let placeholders: String = (0..sales_list.len())
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sale_ids: Vec<&str> = sales_list.iter().map(|s| s.id.as_str()).collect();

        let items_sql = format!(
            "SELECT * FROM sale_items WHERE sale_id IN ({placeholders}) ORDER BY rowid ASC"
        );
        let mut items_stmt = conn.prepare(&items_sql)?;
        let mut items_map: HashMap<String, Vec<SaleItem>> = HashMap::new();
        for row in items_stmt.query_map(
            rusqlite::params_from_iter(sale_ids.iter().copied()),
            map_sale_item,
        )? {
            let item = row?;
            items_map
                .entry(item.sale_id.clone())
                .or_default()
                .push(item);
        }

        let pay_sql = format!(
            "SELECT * FROM sale_payments WHERE sale_id IN ({placeholders}) ORDER BY created_at ASC"
        );
        let mut pay_stmt = conn.prepare(&pay_sql)?;
        let mut pay_map: HashMap<String, Vec<SalePayment>> = HashMap::new();
        for row in pay_stmt.query_map(
            rusqlite::params_from_iter(sale_ids.iter().copied()),
            map_sale_payment,
        )? {
            let pay = row?;
            pay_map.entry(pay.sale_id.clone()).or_default().push(pay);
        }

        let mut out = Vec::with_capacity(sales_list.len());
        for sale in sales_list {
            let items = items_map.remove(&sale.id).unwrap_or_default();
            let payments = pay_map.remove(&sale.id).unwrap_or_default();
            out.push(SaleDetail {
                sale,
                items,
                payments,
            });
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
            clauses.push("created_at >= ?".to_string());
            args.push(Box::new(df.to_string()));
        }
        if let Some(dt) = filter
            .date_to
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push("created_at < ?".to_string());
            args.push(Box::new(date_range_upper_exclusive(dt)));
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
            "Alasan pembatalan transaksi wajib diisi.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let approver_name = authorize_supervisor_action(tx, actor, &req.supervisor_pin)?;
        let detail = get_sale_detail_conn(tx, sale_id)?;
        if detail.sale.status == "VOID" {
            return Err(AppError::Conflict(
                "Transaksi ini sudah pernah dibatalkan.".to_string(),
            ));
        }
        if detail.sale.status == "HOLD" {
            return Err(AppError::Validation(
                "Gunakan hapus di Pesanan Tertahan untuk membatalkan pesanan ini.".to_string(),
            ));
        }

        // Restore remaining unreturned stock (handling bundle components if is_bundle)
        for item in &detail.items {
            let unreturned_qty = round_qty((item.qty - item.returned_qty).max(0.0));
            if unreturned_qty <= 0.0 {
                continue;
            }
            let restore_base = round_qty(unreturned_qty * item.conversion_factor);
            let is_bundle: i64 = tx
                .query_row(
                    "SELECT is_bundle FROM products WHERE id = ?1",
                    params![item.product_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if is_bundle != 0 {
                let comps = load_bundle_items(tx, &item.product_id)?;
                for comp in comps {
                    let restore_comp = round_qty(restore_base * comp.qty);
                    let cur_stock: f64 = tx.query_row(
                        "SELECT stock_qty FROM products WHERE id = ?1",
                        params![comp.component_product_id],
                        |r| r.get(0),
                    )?;
                    let new_stock = round_qty(cur_stock + restore_comp);
                    tx.execute(
                        "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                        params![new_stock, now, comp.component_product_id],
                    )?;
                    record_stock_movement(
                        tx,
                        &comp.component_product_id,
                        "SALE_VOID",
                        cur_stock,
                        restore_comp,
                        new_stock,
                        comp.component_buy_price_avg,
                        Some("sale_void"),
                        Some(sale_id),
                        Some(&detail.sale.invoice_no),
                        &format!(
                            "Pembatalan paket {} pada {} - {}",
                            item.product_name, detail.sale.invoice_no, reason
                        ),
                        actor,
                    )?;
                }
            } else {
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
                    &format!("Pembatalan {} - {}", detail.sale.invoice_no, reason),
                    actor,
                )?;
            }
        }

        // Reverse customer debt & loyalty points
        if let Some(ref cid) = detail.sale.customer_id {
            if detail.sale.debt_amount > 0 {
                tx.execute(
                    "UPDATE customers SET total_debt = MAX(0, total_debt - ?1), updated_at = ?2 WHERE id = ?3",
                    params![detail.sale.debt_amount, now, cid],
                )?;
            }
            if detail.sale.points_earned > 0 || detail.sale.points_redeemed > 0 {
                let cur_pts: i64 = tx
                    .query_row(
                        "SELECT points FROM customers WHERE id = ?1",
                        params![cid],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                let net_delta = detail.sale.points_redeemed - detail.sale.points_earned;
                let new_pts = (cur_pts + net_delta).max(0);
                tx.execute(
                    "UPDATE customers SET points = ?1, updated_at = ?2 WHERE id = ?3",
                    params![new_pts, now, cid],
                )?;
                record_point_transaction(
                    tx,
                    cid,
                    Some(sale_id),
                    net_delta,
                    new_pts,
                    &format!(
                        "Pengembalian poin akibat pembatalan {} (kembali {}, batal {})",
                        detail.sale.invoice_no,
                        detail.sale.points_redeemed,
                        detail.sale.points_earned
                    ),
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
            params![reason, approver_name, now, sale_id],
        )?;

        write_audit(
            tx,
            actor,
            "SALE_VOID",
            "sale",
            Some(sale_id),
            &format!(
                "Pembatalan transaksi {} (disetujui {}): {}",
                detail.sale.invoice_no, approver_name, reason
            ),
            Some(&json!({
                "invoice_no": detail.sale.invoice_no,
                "grand_total": detail.sale.grand_total,
                "approved_by": approver_name,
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
            "Metode pengembalian dana harus Tunai, Transfer, atau Potong Kasbon.".to_string(),
        ));
    }

    let now = now_iso();
    db.with_tx(|tx| {
        let approver_name = authorize_supervisor_action(tx, actor, &req.supervisor_pin)?;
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
        let mut requested_by_item: HashMap<String, f64> = HashMap::new();

        // Proporsikan diskon nota & poin jika ada agar retur tidak melebihi nominal bayar riil
        let after_item_disc = (detail.sale.subtotal - detail.sale.item_discount_total).max(0);
        let extra_disc = detail
            .sale
            .cart_discount_amount
            .saturating_add(detail.sale.points_discount_amount);
        let net_ratio = if after_item_disc > 0 && extra_disc > 0 {
            ((after_item_disc - extra_disc).max(0) as f64) / (after_item_disc as f64)
        } else {
            1.0
        };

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
            let prev_requested = requested_by_item
                .get(&sale_item.id)
                .copied()
                .unwrap_or(0.0);
            let max_ret = round_qty(sale_item.qty - sale_item.returned_qty - prev_requested);
            if input.qty > max_ret + 0.0001 {
                return Err(AppError::Validation(format!(
                    "Jumlah retur \"{}\" melebihi sisa yang dapat diretur ({max_ret} {}).",
                    sale_item.product_name, sale_item.unit_name
                )));
            }
            requested_by_item.insert(sale_item.id.clone(), round_qty(prev_requested + input.qty));

            let effective_unit_price = if sale_item.qty > 0.0 {
                (sale_item.line_total as f64 / sale_item.qty) * net_ratio
            } else {
                sale_item.unit_price as f64 * net_ratio
            };
            let refund_amount = (input.qty * effective_unit_price).round() as i64;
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

        // Batasi total pengembalian agar akumulasi retur tidak melebihi grand_total transaksi
        let max_refundable = (detail.sale.grand_total - detail.sale.returned_amount).max(0);
        if total_refund > max_refundable {
            let mut excess = total_refund - max_refundable;
            for entry in ret_items.iter_mut().rev() {
                if excess <= 0 {
                    break;
                }
                let cut = entry.4.min(excess);
                entry.4 -= cut;
                excess -= cut;
            }
            total_refund = max_refundable;
        }

        if refund_method == "DEBT_REDUCE" {
            if detail.sale.debt_amount <= 0 {
                return Err(AppError::Validation(
                    "Transaksi ini tidak memiliki sisa kasbon untuk dipotong.".to_string(),
                ));
            }
            if total_refund > detail.sale.debt_amount {
                return Err(AppError::Validation(format!(
                    "Nominal retur (Rp {total_refund}) melebihi sisa kasbon transaksi ini (Rp {}).",
                    detail.sale.debt_amount
                )));
            }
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
                approver_name,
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
                let is_bundle: i64 = tx
                    .query_row(
                        "SELECT is_bundle FROM products WHERE id = ?1",
                        params![si.product_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if is_bundle != 0 {
                    let comps = load_bundle_items(tx, &si.product_id)?;
                    for comp in comps {
                        let restore_comp = round_qty(base_q * comp.qty);
                        let cur_stock: f64 = tx.query_row(
                            "SELECT stock_qty FROM products WHERE id = ?1",
                            params![comp.component_product_id],
                            |r| r.get(0),
                        )?;
                        let new_stock = round_qty(cur_stock + restore_comp);
                        tx.execute(
                            "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                            params![new_stock, now, comp.component_product_id],
                        )?;
                        record_stock_movement(
                            tx,
                            &comp.component_product_id,
                            "SALE_RETURN",
                            cur_stock,
                            restore_comp,
                            new_stock,
                            comp.component_buy_price_avg,
                            Some("sale_return"),
                            Some(&return_id),
                            Some(&return_no),
                            &format!(
                                "Retur paket {} ({}) dari {} - {}",
                                si.product_name, return_no, detail.sale.invoice_no, reason
                            ),
                            actor,
                        )?;
                    }
                } else {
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
                        &format!(
                            "Retur {} dari {} - {}",
                            return_no, detail.sale.invoice_no, reason
                        ),
                        actor,
                    )?;
                }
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
                detail.sale.invoice_no, approver_name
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
                approved_by: approver_name,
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

        if ids.is_empty() {
            return Ok(out);
        }

        let placeholders: String = (0..ids.len()).map(|_| "?").collect::<Vec<_>>().join(",");
        let ret_ids: Vec<&str> = ids.iter().map(|sr| sr.id.as_str()).collect();
        let items_sql = format!(
            "SELECT * FROM sale_return_items WHERE return_id IN ({placeholders}) ORDER BY rowid ASC"
        );
        let mut items_stmt = conn.prepare(&items_sql)?;
        let mut items_map: HashMap<String, Vec<SaleReturnItem>> = HashMap::new();
        for row in
            items_stmt.query_map(rusqlite::params_from_iter(ret_ids.iter().copied()), |row| {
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
        {
            let item = row?;
            items_map
                .entry(item.return_id.clone())
                .or_default()
                .push(item);
        }

        for sr in ids {
            let items = items_map.remove(&sr.id).unwrap_or_default();
            out.push(SaleReturnDetail {
                sale_return: sr,
                items,
            });
        }
        Ok(out)
    })
}

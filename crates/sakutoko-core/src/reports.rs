use std::collections::{BTreeMap, HashMap};

use chrono::{Duration, Local, NaiveDate};
use rusqlite::params;

use crate::db::{date_range_upper_exclusive, today_ymd, Database};
use crate::error::AppResult;
use crate::models::{
    CashierPerformanceRow, CategoryAmountRow, DailyRevenuePoint, DashboardSummary,
    DebtSummaryReport, DueDebtRow, ExpiryAlertRow, HeldOrderBrief, HourlySalesPoint,
    InventoryValuationReport, LowStockAlertRow, PaymentMethodSummary, ProfitLossReport,
    ReorderSuggestionItem, ReportFilter, Sale, SalesSummaryReport, SlowMovingRow,
    SupplierReorderGroup, TopProductRow,
};

fn resolve_date_range(filter: &ReportFilter) -> (String, String) {
    let today = Local::now().date_naive();
    let default_from = (today - Duration::days(29)).format("%Y-%m-%d").to_string();
    let default_to = today.format("%Y-%m-%d").to_string();
    let from = filter
        .date_from
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(default_from);
    let to = filter
        .date_to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(default_to);
    (from, to)
}

pub fn dashboard_summary(db: &Database, filter: &ReportFilter) -> AppResult<DashboardSummary> {
    let (period_from, period_to) = resolve_date_range(filter);
    let period_to_excl = date_range_upper_exclusive(&period_to);
    let today = today_ymd();
    let exp_cutoff = (Local::now().date_naive() + Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();
    let slow_cutoff = (Local::now().date_naive() - Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();

    db.with_conn(|conn| {
        let (revenue_total, transactions_count, hpp_total, returns_total, tax_total, change_total): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT
                COALESCE(SUM(grand_total - returned_amount), 0),
                COUNT(*),
                COALESCE(SUM(hpp_total), 0),
                COALESCE(SUM(returned_amount), 0),
                COALESCE(SUM(tax_amount), 0),
                COALESCE(SUM(change_amount), 0)
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2",
            params![period_from, period_to_excl],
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
        )?;

        let returned_hpp: i64 = conn.query_row(
            "SELECT CAST(COALESCE(ROUND(SUM(sri.base_qty * sri.unit_cost_snapshot)), 0) AS INTEGER)
             FROM sale_return_items sri
             JOIN sale_returns sr ON sr.id = sri.return_id
             JOIN sales s ON s.id = sr.sale_id
             WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND sr.created_at >= ?1 AND sr.created_at < ?2",
            params![period_from, period_to_excl],
            |r| r.get(0),
        )?;

        let net_sales_ex_tax = (revenue_total - tax_total).max(0);
        let net_hpp = (hpp_total - returned_hpp).max(0);
        let gross_profit = net_sales_ex_tax - net_hpp;
        let _ = returns_total;

        let (expenses_total, other_income): (i64, i64) = conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN entry_type = 'EXPENSE' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN entry_type = 'INCOME' THEN amount ELSE 0 END), 0)
             FROM cash_entries
             WHERE entry_date >= ?1 AND entry_date <= ?2",
            params![period_from, period_to],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let net_profit = gross_profit + other_income - expenses_total;
        let avg_basket = if transactions_count > 0 {
            revenue_total / transactions_count
        } else {
            0
        };

        let active_products: i64 = conn.query_row(
            "SELECT COUNT(*) FROM products WHERE is_active = 1",
            [],
            |r| r.get(0),
        )?;
        let low_stock_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM products INDEXED BY idx_products_low_stock_nonbundle
             WHERE is_active = 1 AND is_bundle = 0 AND stock_qty <= min_stock",
            [],
            |r| r.get(0),
        )?;
        let expiring_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM products
             WHERE is_active = 1 AND expired_date IS NOT NULL AND expired_date != '' AND expired_date <= ?1",
            params![exp_cutoff],
            |r| r.get(0),
        )?;
        let customer_debt_total: i64 = conn.query_row(
            "SELECT COALESCE(SUM(total_debt), 0) FROM customers WHERE is_active = 1 AND total_debt > 0",
            [],
            |r| r.get(0),
        )?;
        let supplier_debt_total: i64 = conn.query_row(
            "SELECT COALESCE(SUM(total_debt), 0) FROM suppliers WHERE is_active = 1 AND total_debt > 0",
            [],
            |r| r.get(0),
        )?;
        let held_orders_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sales WHERE status = 'HOLD'",
            [],
            |r| r.get(0),
        )?;

        // Daily revenue series
        let mut ds_stmt = conn.prepare(
            "SELECT substr(created_at, 1, 10) AS d,
                    COALESCE(SUM(grand_total - returned_amount), 0) AS rev,
                    COALESCE(SUM(hpp_total), 0) AS hpp,
                    COALESCE(SUM(tax_amount), 0) AS tax,
                    COUNT(*) AS cnt
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2
             GROUP BY d ORDER BY d ASC",
        )?;
        let daily_series = ds_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                let rev: i64 = r.get(1)?;
                let hpp: i64 = r.get(2)?;
                let tax: i64 = r.get(3)?;
                Ok(DailyRevenuePoint {
                    date: r.get(0)?,
                    revenue: rev,
                    hpp,
                    gross_profit: (rev - tax) - hpp,
                    transactions: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Top 10 products (prorated for partial returns)
        let mut tp_stmt = conn.prepare(
            "SELECT si.product_id, si.product_sku, si.product_name, p.base_unit,
                    SUM(MAX(0.0, si.base_qty - si.returned_qty * si.conversion_factor)) AS qty_sold,
                    CAST(COALESCE(ROUND(SUM(si.line_total * MAX(0.0, (si.qty - si.returned_qty) / si.qty))), 0) AS INTEGER) AS rev,
                    CAST(COALESCE(ROUND(SUM((si.line_total - si.base_qty * si.unit_cost_snapshot) * MAX(0.0, (si.qty - si.returned_qty) / si.qty))), 0) AS INTEGER) AS gp
             FROM sales s
             JOIN sale_items si ON si.sale_id = s.id
             JOIN products p ON p.id = si.product_id
             WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND s.created_at >= ?1 AND s.created_at < ?2
             GROUP BY si.product_id
             HAVING qty_sold > 0.0001
             ORDER BY rev DESC
             LIMIT 10",
        )?;
        let top_products = tp_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                Ok(TopProductRow {
                    product_id: r.get(0)?,
                    product_sku: r.get(1)?,
                    product_name: r.get(2)?,
                    base_unit: r.get(3)?,
                    qty_sold: r.get(4)?,
                    revenue: r.get(5)?,
                    gross_profit: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Slow moving (no sales in last 30 days) - avoids full historical sale_items join
        let mut sm_stmt = conn.prepare(
            "WITH recent_sold AS (
                SELECT DISTINCT si.product_id
                FROM sales s
                JOIN sale_items si ON si.sale_id = s.id
                WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN')
                  AND s.created_at >= ?1
             ),
             candidates AS (
                SELECT p.id, p.sku, p.name, p.base_unit, p.stock_qty,
                       CAST(ROUND(p.stock_qty * p.buy_price_avg) AS INTEGER) AS stock_val
                FROM products p
                WHERE p.is_active = 1 AND p.is_bundle = 0 AND p.stock_qty > 0
                  AND p.id NOT IN (SELECT product_id FROM recent_sold)
                ORDER BY stock_val DESC
                LIMIT 10
             )
             SELECT c.id, c.sku, c.name, c.base_unit, c.stock_qty, c.stock_val,
                    (SELECT MAX(s2.created_at)
                     FROM sale_items si2
                     JOIN sales s2 ON s2.id = si2.sale_id
                     WHERE si2.product_id = c.id
                       AND s2.status IN ('COMPLETED', 'PARTIAL_RETURN')) AS last_sold
             FROM candidates c
             ORDER BY c.stock_val DESC",
        )?;
        let slow_moving = sm_stmt
            .query_map(params![slow_cutoff], |r| {
                Ok(SlowMovingRow {
                    product_id: r.get(0)?,
                    product_sku: r.get(1)?,
                    product_name: r.get(2)?,
                    base_unit: r.get(3)?,
                    stock_qty: r.get(4)?,
                    stock_value: r.get(5)?,
                    last_sold_at: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Low stock alerts (backed by partial index idx_products_low_stock_nonbundle)
        let mut ls_stmt = conn.prepare(
            "SELECT id, sku, name, base_unit, stock_qty, min_stock, rack_location
             FROM products INDEXED BY idx_products_low_stock_nonbundle
             WHERE is_active = 1 AND is_bundle = 0 AND stock_qty <= min_stock
             ORDER BY (stock_qty - min_stock) ASC
             LIMIT 12",
        )?;
        let low_stock_alerts = ls_stmt
            .query_map([], |r| {
                Ok(LowStockAlertRow {
                    product_id: r.get(0)?,
                    product_sku: r.get(1)?,
                    product_name: r.get(2)?,
                    base_unit: r.get(3)?,
                    stock_qty: r.get(4)?,
                    min_stock: r.get(5)?,
                    rack_location: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Expiry alerts (backed by partial index idx_products_expiry)
        let today_naive = Local::now().date_naive();
        let mut ex_stmt = conn.prepare(
            "SELECT id, sku, name, stock_qty, base_unit, expired_date
             FROM products
             WHERE is_active = 1 AND expired_date IS NOT NULL AND expired_date != '' AND expired_date <= ?1
             ORDER BY expired_date ASC
             LIMIT 12",
        )?;
        let expiry_alerts = ex_stmt
            .query_map(params![exp_cutoff], |r| {
                let exp: String = r.get(5)?;
                let days_left = NaiveDate::parse_from_str(&exp, "%Y-%m-%d")
                    .map(|d| (d - today_naive).num_days())
                    .unwrap_or(0);
                Ok(ExpiryAlertRow {
                    product_id: r.get(0)?,
                    product_sku: r.get(1)?,
                    product_name: r.get(2)?,
                    stock_qty: r.get(3)?,
                    base_unit: r.get(4)?,
                    expired_date: exp,
                    days_left,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Due debts (backed by partial indexes idx_sales_pending_debt & idx_purchases_pending_debt)
        let mut due_debts = Vec::new();
        let mut cust_due_count = 0usize;
        let mut tied_cust_debt: HashMap<String, i64> = HashMap::new();
        let mut cd_all_stmt = conn.prepare(
            "SELECT COALESCE(customer_id, ''), customer_name, id, invoice_no, debt_amount, due_date
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0
             ORDER BY (due_date IS NULL) ASC, due_date ASC",
        )?;
        for r in cd_all_stmt.query_map([], |r| {
            let due: Option<String> = r.get(5)?;
            let overdue = due.as_deref().is_some_and(|d| d < today.as_str());
            Ok(DueDebtRow {
                party_type: "CUSTOMER".to_string(),
                party_id: r.get(0)?,
                party_name: r.get(1)?,
                doc_id: r.get(2)?,
                doc_no: r.get(3)?,
                debt_amount: r.get(4)?,
                due_date: due,
                overdue,
            })
        })? {
            let row = r?;
            if !row.party_id.is_empty() {
                *tied_cust_debt.entry(row.party_id.clone()).or_insert(0) += row.debt_amount;
            }
            if cust_due_count < 6 {
                due_debts.push(row);
                cust_due_count += 1;
            }
        }
        if cust_due_count < 6 {
            let mut c_open_stmt = conn.prepare(
                "SELECT id, name, total_debt FROM customers
                 WHERE is_active = 1 AND total_debt > 0
                 ORDER BY total_debt DESC, name ASC",
            )?;
            for r in c_open_stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })? {
                if cust_due_count >= 6 {
                    break;
                }
                let (cid, cname, total_debt) = r?;
                let tied = tied_cust_debt.get(&cid).copied().unwrap_or(0);
                let untied = total_debt - tied;
                if untied > 0 {
                    due_debts.push(DueDebtRow {
                        party_type: "CUSTOMER".to_string(),
                        party_id: cid,
                        party_name: cname,
                        doc_id: String::new(),
                        doc_no: "Saldo Awal / Umum".to_string(),
                        debt_amount: untied,
                        due_date: None,
                        overdue: false,
                    });
                    cust_due_count += 1;
                }
            }
        }

        let mut sup_due_count = 0usize;
        let mut tied_sup_debt: HashMap<String, i64> = HashMap::new();
        let mut sd_all_stmt = conn.prepare(
            "SELECT COALESCE(supplier_id, ''), supplier_name, id, purchase_no, debt_amount, due_date
             FROM purchases
             WHERE status = 'RECEIVED' AND debt_amount > 0
             ORDER BY (due_date IS NULL) ASC, due_date ASC",
        )?;
        for r in sd_all_stmt.query_map([], |r| {
            let due: Option<String> = r.get(5)?;
            let overdue = due.as_deref().is_some_and(|d| d < today.as_str());
            Ok(DueDebtRow {
                party_type: "SUPPLIER".to_string(),
                party_id: r.get(0)?,
                party_name: r.get(1)?,
                doc_id: r.get(2)?,
                doc_no: r.get(3)?,
                debt_amount: r.get(4)?,
                due_date: due,
                overdue,
            })
        })? {
            let row = r?;
            if !row.party_id.is_empty() {
                *tied_sup_debt.entry(row.party_id.clone()).or_insert(0) += row.debt_amount;
            }
            if sup_due_count < 6 {
                due_debts.push(row);
                sup_due_count += 1;
            }
        }
        if sup_due_count < 6 {
            let mut s_open_stmt = conn.prepare(
                "SELECT id, name, total_debt FROM suppliers
                 WHERE is_active = 1 AND total_debt > 0
                 ORDER BY total_debt DESC, name ASC",
            )?;
            for r in s_open_stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })? {
                if sup_due_count >= 6 {
                    break;
                }
                let (sid, sname, total_debt) = r?;
                let tied = tied_sup_debt.get(&sid).copied().unwrap_or(0);
                let untied = total_debt - tied;
                if untied > 0 {
                    due_debts.push(DueDebtRow {
                        party_type: "SUPPLIER".to_string(),
                        party_id: sid,
                        party_name: sname,
                        doc_id: String::new(),
                        doc_no: "Saldo Awal / Umum".to_string(),
                        debt_amount: untied,
                        due_date: None,
                        overdue: false,
                    });
                    sup_due_count += 1;
                }
            }
        }

        // Previous period comparison (only computes delta % when previous period has real revenue)
        let (prev_revenue_total, prev_transactions_count, revenue_change_pct) = {
            let parsed_from = NaiveDate::parse_from_str(&period_from, "%Y-%m-%d").ok();
            let parsed_to = NaiveDate::parse_from_str(&period_to, "%Y-%m-%d").ok();
            if let (Some(pf), Some(pt)) = (parsed_from, parsed_to) {
                let span_days = (pt - pf).num_days().max(0) + 1;
                let prev_from = (pf - Duration::days(span_days))
                    .format("%Y-%m-%d")
                    .to_string();
                let prev_to_excl = pf.format("%Y-%m-%d").to_string();
                let (prev_rev, prev_cnt): (i64, i64) = conn.query_row(
                    "SELECT CAST(COALESCE(SUM(grand_total - returned_amount), 0) AS INTEGER),
                            COUNT(*)
                     FROM sales
                     WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
                       AND created_at >= ?1 AND created_at < ?2",
                    params![prev_from, prev_to_excl],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let pct = if prev_rev > 0 {
                    Some((((revenue_total - prev_rev) as f64 / prev_rev as f64) * 1000.0).round() / 10.0)
                } else {
                    None
                };
                (prev_rev, prev_cnt, pct)
            } else {
                (0, 0, None)
            }
        };

        // Payment method breakdown for period (real net collected payments, subtracting cash change)
        let mut pm_stmt = conn.prepare(
            "SELECT sp.method,
                    CAST(COALESCE(SUM(sp.amount), 0) AS INTEGER) AS total_amt,
                    COUNT(DISTINCT sp.sale_id) AS tx_cnt
             FROM sales s
             JOIN sale_payments sp ON sp.sale_id = s.id
             WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND s.created_at >= ?1 AND s.created_at < ?2
             GROUP BY sp.method
             ORDER BY total_amt DESC",
        )?;
        let mut payment_breakdown = pm_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                let method: String = r.get(0)?;
                let raw_amt: i64 = r.get(1)?;
                let amount = if method == "CASH" {
                    (raw_amt - change_total).max(0)
                } else {
                    raw_amt
                };
                Ok(PaymentMethodSummary {
                    method,
                    amount,
                    count: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        payment_breakdown.sort_by_key(|a| std::cmp::Reverse(a.amount));

        // Cashier & mobile staff performance for period
        let mut cp_stmt = conn.prepare(
            "SELECT user_id,
                    user_name,
                    COUNT(*) AS tx_cnt,
                    CAST(COALESCE(SUM(grand_total - returned_amount), 0) AS INTEGER) AS rev
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2
             GROUP BY user_id, user_name
             ORDER BY rev DESC
             LIMIT 12",
        )?;
        let cashier_performance = cp_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                let tx_cnt: i64 = r.get(2)?;
                let rev: i64 = r.get(3)?;
                Ok(CashierPerformanceRow {
                    user_id: r.get(0)?,
                    user_name: r.get(1)?,
                    transactions: tx_cnt,
                    revenue: rev,
                    avg_basket: if tx_cnt > 0 { rev / tx_cnt } else { 0 },
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Hourly peak-sales distribution (timestamp hour from created_at YYYY-MM-DDTHH:MM:SS)
        let mut hr_stmt = conn.prepare(
            "SELECT CAST(substr(created_at, 12, 2) AS INTEGER) AS hr,
                    COUNT(*) AS tx_cnt,
                    CAST(COALESCE(SUM(grand_total - returned_amount), 0) AS INTEGER) AS rev
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2
               AND length(created_at) >= 13
             GROUP BY hr
             ORDER BY hr ASC",
        )?;
        let hourly_distribution = hr_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                Ok(HourlySalesPoint {
                    hour: r.get(0)?,
                    transactions: r.get(1)?,
                    revenue: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Recent held / parked orders (including carts sent from Mobile Staff phones)
        let mut ho_stmt = conn.prepare(
            "SELECT id, invoice_no, customer_name, user_name,
                    CAST(grand_total AS INTEGER), notes, created_at
             FROM sales
             WHERE status = 'HOLD'
             ORDER BY created_at DESC
             LIMIT 10",
        )?;
        let recent_held_orders = ho_stmt
            .query_map([], |r| {
                Ok(HeldOrderBrief {
                    id: r.get(0)?,
                    invoice_no: r.get(1)?,
                    customer_name: r.get(2)?,
                    user_name: r.get(3)?,
                    grand_total: r.get(4)?,
                    notes: r.get(5)?,
                    created_at: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(DashboardSummary {
            period_from,
            period_to,
            revenue_total,
            transactions_count,
            avg_basket,
            gross_profit,
            expenses_total,
            net_profit,
            active_products,
            low_stock_count,
            expiring_count,
            customer_debt_total,
            supplier_debt_total,
            held_orders_count,
            daily_series,
            top_products,
            slow_moving,
            low_stock_alerts,
            expiry_alerts,
            due_debts,
            prev_revenue_total,
            prev_transactions_count,
            revenue_change_pct,
            payment_breakdown,
            cashier_performance,
            hourly_distribution,
            recent_held_orders,
        })
    })
}

pub fn profit_loss_report(db: &Database, filter: &ReportFilter) -> AppResult<ProfitLossReport> {
    let (period_from, period_to) = resolve_date_range(filter);
    let period_to_excl = date_range_upper_exclusive(&period_to);
    db.with_conn(|conn| {
        let (
            gross_sales,
            item_discounts,
            cart_discounts,
            returns_total,
            tax_collected,
            hpp_total,
            transactions_count,
        ): (i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
            "SELECT
                COALESCE(SUM(subtotal), 0),
                COALESCE(SUM(item_discount_total), 0),
                COALESCE(SUM(cart_discount_amount + points_discount_amount), 0),
                COALESCE(SUM(returned_amount), 0),
                COALESCE(SUM(tax_amount), 0),
                COALESCE(SUM(hpp_total), 0),
                COUNT(*)
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2",
            params![period_from, period_to_excl],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )?;

        let returned_hpp: i64 = conn.query_row(
            "SELECT CAST(COALESCE(ROUND(SUM(sri.base_qty * sri.unit_cost_snapshot)), 0) AS INTEGER)
             FROM sale_return_items sri
             JOIN sale_returns sr ON sr.id = sri.return_id
             JOIN sales s ON s.id = sr.sale_id
             WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND sr.created_at >= ?1 AND sr.created_at < ?2",
            params![period_from, period_to_excl],
            |r| r.get(0),
        )?;

        let net_sales = (gross_sales - item_discounts - cart_discounts - returns_total).max(0);
        let effective_hpp = (hpp_total - returned_hpp).max(0);
        let gross_profit = net_sales - effective_hpp;

        let (other_income, operating_expenses): (i64, i64) = conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN entry_type = 'INCOME' THEN amount ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN entry_type = 'EXPENSE' THEN amount ELSE 0 END), 0)
             FROM cash_entries
             WHERE entry_date >= ?1 AND entry_date <= ?2",
            params![period_from, period_to],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let mut exp_stmt = conn.prepare(
            "SELECT category, SUM(amount) AS total
             FROM cash_entries
             WHERE entry_type = 'EXPENSE' AND entry_date >= ?1 AND entry_date <= ?2
             GROUP BY category ORDER BY total DESC",
        )?;
        let expense_breakdown = exp_stmt
            .query_map(params![period_from, period_to], |r| {
                Ok(CategoryAmountRow {
                    category: r.get(0)?,
                    amount: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let net_profit = gross_profit + other_income - operating_expenses;
        let gross_margin_percent = if net_sales > 0 {
            ((gross_profit as f64 / net_sales as f64) * 10000.0).round() / 100.0
        } else {
            0.0
        };
        let net_margin_percent = if net_sales > 0 {
            ((net_profit as f64 / net_sales as f64) * 10000.0).round() / 100.0
        } else {
            0.0
        };

        let mut ds_stmt = conn.prepare(
            "SELECT substr(created_at, 1, 10) AS d,
                    COALESCE(SUM(subtotal - item_discount_total - cart_discount_amount - points_discount_amount - returned_amount), 0) AS net_rev,
                    COALESCE(SUM(hpp_total), 0) AS hpp,
                    COUNT(*) AS cnt
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2
             GROUP BY d ORDER BY d ASC",
        )?;
        let daily_series = ds_stmt
            .query_map(params![period_from, period_to_excl], |r| {
                let rev: i64 = r.get(1)?;
                let hpp: i64 = r.get(2)?;
                Ok(DailyRevenuePoint {
                    date: r.get(0)?,
                    revenue: rev,
                    hpp,
                    gross_profit: rev - hpp,
                    transactions: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(ProfitLossReport {
            period_from,
            period_to,
            gross_sales,
            item_discounts,
            cart_discounts,
            returns_total,
            net_sales,
            tax_collected,
            hpp_total: effective_hpp,
            gross_profit,
            other_income,
            operating_expenses,
            expense_breakdown,
            net_profit,
            gross_margin_percent,
            net_margin_percent,
            transactions_count,
            daily_series,
        })
    })
}

pub fn sales_summary_report(db: &Database, filter: &ReportFilter) -> AppResult<SalesSummaryReport> {
    let (period_from, period_to) = resolve_date_range(filter);
    let period_to_excl = date_range_upper_exclusive(&period_to);
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT * FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND created_at >= ?1 AND created_at < ?2
             ORDER BY created_at DESC",
        )?;
        let items = stmt
            .query_map(params![period_from, period_to_excl], |row| {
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
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut gross_sales = 0i64;
        let mut discounts_total = 0i64;
        let mut tax_total = 0i64;
        let mut returns_total = 0i64;
        let mut hpp_total = 0i64;
        let mut change_total = 0i64;
        for s in &items {
            gross_sales += s.subtotal;
            discounts_total +=
                s.item_discount_total + s.cart_discount_amount + s.points_discount_amount;
            tax_total += s.tax_amount;
            returns_total += s.returned_amount;
            hpp_total += s.hpp_total;
            change_total += s.change_amount;
        }
        let returned_hpp: i64 = conn.query_row(
            "SELECT CAST(COALESCE(ROUND(SUM(sri.base_qty * sri.unit_cost_snapshot)), 0) AS INTEGER)
             FROM sale_return_items sri
             JOIN sale_returns sr ON sr.id = sri.return_id
             JOIN sales s ON s.id = sr.sale_id
             WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
               AND sr.created_at >= ?1 AND sr.created_at < ?2",
            params![period_from, period_to_excl],
            |r| r.get(0),
        )?;
        let effective_hpp = (hpp_total - returned_hpp).max(0);
        let net_sales = (gross_sales - discounts_total - returns_total).max(0);
        let gross_profit = net_sales - effective_hpp;

        let (raw_cash_total, transfer_total, qris_total, debt_total): (i64, i64, i64, i64) = conn
            .query_row(
            "SELECT
                    COALESCE(SUM(CASE WHEN sp.method = 'CASH' THEN sp.amount ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN sp.method = 'TRANSFER' THEN sp.amount ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN sp.method = 'QRIS' THEN sp.amount ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN sp.method = 'DEBT' THEN sp.amount ELSE 0 END), 0)
                 FROM sales s
                 JOIN sale_payments sp ON sp.sale_id = s.id
                 WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
                   AND s.created_at >= ?1 AND s.created_at < ?2",
            params![period_from, period_to_excl],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let cash_total = (raw_cash_total - change_total).max(0);

        Ok(SalesSummaryReport {
            period_from,
            period_to,
            transactions_count: items.len() as i64,
            gross_sales,
            discounts_total,
            tax_total,
            returns_total,
            net_sales,
            cash_total,
            transfer_total,
            qris_total,
            debt_total,
            gross_profit,
            items,
        })
    })
}

pub fn inventory_valuation_report(db: &Database) -> AppResult<InventoryValuationReport> {
    let slow_cutoff = (Local::now().date_naive() - Duration::days(30))
        .format("%Y-%m-%d")
        .to_string();
    db.with_conn(|conn| {
        let (total_sku, total_units, total_cost_value, total_sell_value, low_stock_count, out_of_stock_count): (
            i64,
            f64,
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN stock_qty > 0 THEN stock_qty ELSE 0 END), 0),
                CAST(COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ROUND(stock_qty * buy_price_avg) ELSE 0 END), 0) AS INTEGER),
                CAST(COALESCE(SUM(CASE WHEN stock_qty > 0 THEN ROUND(stock_qty * sell_price) ELSE 0 END), 0) AS INTEGER),
                COALESCE(SUM(CASE WHEN stock_qty <= min_stock THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN stock_qty <= 0 THEN 1 ELSE 0 END), 0)
             FROM products WHERE is_active = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )?;

        let mut sm_stmt = conn.prepare(
            "WITH recent_sold AS (
                SELECT DISTINCT si.product_id
                FROM sales s
                JOIN sale_items si ON si.sale_id = s.id
                WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN')
                  AND s.created_at >= ?1
             ),
             candidates AS (
                SELECT p.id, p.sku, p.name, p.base_unit, p.stock_qty,
                       CAST(ROUND(p.stock_qty * p.buy_price_avg) AS INTEGER) AS stock_val
                FROM products p
                WHERE p.is_active = 1 AND p.is_bundle = 0 AND p.stock_qty > 0
                  AND p.id NOT IN (SELECT product_id FROM recent_sold)
                ORDER BY stock_val DESC
                LIMIT 30
             )
             SELECT c.id, c.sku, c.name, c.base_unit, c.stock_qty, c.stock_val,
                    (SELECT MAX(s2.created_at)
                     FROM sale_items si2
                     JOIN sales s2 ON s2.id = si2.sale_id
                     WHERE si2.product_id = c.id
                       AND s2.status IN ('COMPLETED', 'PARTIAL_RETURN')) AS last_sold
             FROM candidates c
             ORDER BY c.stock_val DESC",
        )?;
        let slow_moving = sm_stmt
            .query_map(params![slow_cutoff], |r| {
                Ok(SlowMovingRow {
                    product_id: r.get(0)?,
                    product_sku: r.get(1)?,
                    product_name: r.get(2)?,
                    base_unit: r.get(3)?,
                    stock_qty: r.get(4)?,
                    stock_value: r.get(5)?,
                    last_sold_at: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(InventoryValuationReport {
            total_sku,
            total_units,
            total_cost_value,
            total_sell_value,
            potential_profit: total_sell_value - total_cost_value,
            low_stock_count,
            out_of_stock_count,
            slow_moving,
        })
    })
}

pub fn debt_summary_report(db: &Database) -> AppResult<DebtSummaryReport> {
    let today = today_ymd();
    db.with_conn(|conn| {
        let mut customer_rows = Vec::new();
        let mut customer_debt_total = 0i64;
        let mut overdue_receivables = 0i64;
        let mut tied_customer_debt: HashMap<String, i64> = HashMap::new();

        let mut c_stmt = conn.prepare(
            "SELECT COALESCE(customer_id, ''), customer_name, id, invoice_no, debt_amount, due_date
             FROM sales
             WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0
             ORDER BY (due_date IS NULL) ASC, due_date ASC",
        )?;
        for r in c_stmt.query_map([], |r| {
            let amt: i64 = r.get(4)?;
            let due: Option<String> = r.get(5)?;
            let overdue = due.as_deref().is_some_and(|d| d < today.as_str());
            Ok(DueDebtRow {
                party_type: "CUSTOMER".to_string(),
                party_id: r.get(0)?,
                party_name: r.get(1)?,
                doc_id: r.get(2)?,
                doc_no: r.get(3)?,
                debt_amount: amt,
                due_date: due,
                overdue,
            })
        })? {
            let row = r?;
            if !row.party_id.is_empty() {
                *tied_customer_debt.entry(row.party_id.clone()).or_insert(0) += row.debt_amount;
            }
            customer_debt_total += row.debt_amount;
            if row.overdue {
                overdue_receivables += row.debt_amount;
            }
            customer_rows.push(row);
        }

        // Rekonsiliasi saldo kasbon pelanggan yang belum terikat nota penjualan (mis. saldo awal / data contoh)
        let mut c_bal_stmt = conn.prepare(
            "SELECT id, name, total_debt
             FROM customers
             WHERE is_active = 1 AND total_debt > 0
             ORDER BY total_debt DESC, name ASC",
        )?;
        for r in c_bal_stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })? {
            let (cid, cname, total_debt) = r?;
            let tied = tied_customer_debt.get(&cid).copied().unwrap_or(0);
            let untied = total_debt - tied;
            if untied > 0 {
                customer_debt_total += untied;
                customer_rows.push(DueDebtRow {
                    party_type: "CUSTOMER".to_string(),
                    party_id: cid,
                    party_name: cname,
                    doc_id: String::new(),
                    doc_no: "Saldo Awal / Umum".to_string(),
                    debt_amount: untied,
                    due_date: None,
                    overdue: false,
                });
            }
        }

        let mut supplier_rows = Vec::new();
        let mut supplier_debt_total = 0i64;
        let mut overdue_payables = 0i64;
        let mut tied_supplier_debt: HashMap<String, i64> = HashMap::new();

        let mut s_stmt = conn.prepare(
            "SELECT COALESCE(supplier_id, ''), supplier_name, id, purchase_no, debt_amount, due_date
             FROM purchases
             WHERE status = 'RECEIVED' AND debt_amount > 0
             ORDER BY (due_date IS NULL) ASC, due_date ASC",
        )?;
        for r in s_stmt.query_map([], |r| {
            let amt: i64 = r.get(4)?;
            let due: Option<String> = r.get(5)?;
            let overdue = due.as_deref().is_some_and(|d| d < today.as_str());
            Ok(DueDebtRow {
                party_type: "SUPPLIER".to_string(),
                party_id: r.get(0)?,
                party_name: r.get(1)?,
                doc_id: r.get(2)?,
                doc_no: r.get(3)?,
                debt_amount: amt,
                due_date: due,
                overdue,
            })
        })? {
            let row = r?;
            if !row.party_id.is_empty() {
                *tied_supplier_debt.entry(row.party_id.clone()).or_insert(0) += row.debt_amount;
            }
            supplier_debt_total += row.debt_amount;
            if row.overdue {
                overdue_payables += row.debt_amount;
            }
            supplier_rows.push(row);
        }

        // Rekonsiliasi saldo utang suplier yang belum terikat dokumen pembelian (mis. saldo awal)
        let mut s_bal_stmt = conn.prepare(
            "SELECT id, name, total_debt
             FROM suppliers
             WHERE is_active = 1 AND total_debt > 0
             ORDER BY total_debt DESC, name ASC",
        )?;
        for r in s_bal_stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })? {
            let (sid, sname, total_debt) = r?;
            let tied = tied_supplier_debt.get(&sid).copied().unwrap_or(0);
            let untied = total_debt - tied;
            if untied > 0 {
                supplier_debt_total += untied;
                supplier_rows.push(DueDebtRow {
                    party_type: "SUPPLIER".to_string(),
                    party_id: sid,
                    party_name: sname,
                    doc_id: String::new(),
                    doc_no: "Saldo Awal / Umum".to_string(),
                    debt_amount: untied,
                    due_date: None,
                    overdue: false,
                });
            }
        }

        Ok(DebtSummaryReport {
            customer_debt_total,
            supplier_debt_total,
            overdue_receivables,
            overdue_payables,
            customer_rows,
            supplier_rows,
        })
    })
}

/// Menghasilkan rekomendasi restock / draft PO cerdas dari produk stok menipis (non-bundle),
/// dikelompokkan berdasarkan suplier pembelian terakhir (tanpa N+1 query).
pub fn reorder_suggestions(db: &Database) -> AppResult<Vec<SupplierReorderGroup>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "WITH low_prods AS (
                SELECT id, sku, name, base_unit, stock_qty, min_stock, buy_price_last, buy_price_avg
                FROM products INDEXED BY idx_products_low_stock_nonbundle
                WHERE is_active = 1 AND is_bundle = 0 AND stock_qty <= min_stock
             ),
             last_sup AS (
                SELECT pi.product_id,
                       pu.supplier_id,
                       COALESCE(s.name, pu.supplier_name) AS sup_name,
                       COALESCE(s.phone, '') AS sup_phone,
                       ROW_NUMBER() OVER (
                           PARTITION BY pi.product_id
                           ORDER BY pu.created_at DESC, pu.rowid DESC
                       ) AS rn
                FROM purchase_items pi
                JOIN low_prods lp ON lp.id = pi.product_id
                JOIN purchases pu ON pu.id = pi.purchase_id
                LEFT JOIN suppliers s ON s.id = pu.supplier_id
                WHERE pu.status = 'RECEIVED'
                  AND pu.supplier_id IS NOT NULL
             )
             SELECT lp.id, lp.sku, lp.name, lp.base_unit, lp.stock_qty, lp.min_stock,
                    lp.buy_price_last, lp.buy_price_avg,
                    ls.supplier_id, ls.sup_name, ls.sup_phone
             FROM low_prods lp
             LEFT JOIN last_sup ls ON ls.product_id = lp.id AND ls.rn = 1
             ORDER BY (lp.stock_qty - lp.min_stock) ASC, lp.name ASC",
        )?;

        struct ReorderRow {
            id: String,
            sku: String,
            name: String,
            base_unit: String,
            stock_qty: f64,
            min_stock: f64,
            buy_last: i64,
            buy_avg: i64,
            sup_id: Option<String>,
            sup_name: Option<String>,
            sup_phone: Option<String>,
        }

        let rows = stmt
            .query_map([], |r| {
                Ok(ReorderRow {
                    id: r.get(0)?,
                    sku: r.get(1)?,
                    name: r.get(2)?,
                    base_unit: r.get(3)?,
                    stock_qty: r.get(4)?,
                    min_stock: r.get(5)?,
                    buy_last: r.get(6)?,
                    buy_avg: r.get(7)?,
                    sup_id: r.get(8)?,
                    sup_name: r.get(9)?,
                    sup_phone: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut groups_map: BTreeMap<Option<String>, SupplierReorderGroup> = BTreeMap::new();

        for p in rows {
            let (sup_id, sup_name, sup_phone) = match p.sup_id {
                Some(sid) => (
                    Some(sid),
                    p.sup_name
                        .unwrap_or_else(|| "Tanpa Suplier / Belum Ada Riwayat PO".to_string()),
                    p.sup_phone.unwrap_or_default(),
                ),
                None => (
                    None,
                    "Tanpa Suplier / Belum Ada Riwayat PO".to_string(),
                    String::new(),
                ),
            };

            let suggested_qty = ((p.min_stock * 2.0) - p.stock_qty).ceil().max(1.0);
            let last_buy_price = if p.buy_last > 0 {
                p.buy_last
            } else {
                p.buy_avg
            };
            let estimated_cost = (suggested_qty * last_buy_price as f64).round() as i64;

            let entry = groups_map
                .entry(sup_id.clone())
                .or_insert_with(|| SupplierReorderGroup {
                    supplier_id: sup_id,
                    supplier_name: sup_name,
                    supplier_phone: sup_phone,
                    items: Vec::new(),
                    total_items: 0,
                    total_estimated_cost: 0,
                });
            entry.items.push(ReorderSuggestionItem {
                product_id: p.id,
                sku: p.sku,
                name: p.name,
                base_unit: p.base_unit,
                stock_qty: p.stock_qty,
                min_stock: p.min_stock,
                suggested_qty,
                last_buy_price,
                estimated_cost,
            });
            entry.total_items += 1;
            entry.total_estimated_cost += estimated_cost;
        }

        let mut groups: Vec<SupplierReorderGroup> = groups_map.into_values().collect();
        groups.sort_by(|a, b| {
            a.supplier_id
                .is_none()
                .cmp(&b.supplier_id.is_none())
                .then_with(|| b.total_estimated_cost.cmp(&a.total_estimated_cost))
        });

        Ok(groups)
    })
}

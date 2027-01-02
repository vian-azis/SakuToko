use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::json;

use crate::db::{
    new_id, next_doc_no, now_iso, record_stock_movement, round_qty, write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, BarcodeLookupResult, PagedResult, PriceTier, Product, ProductBundleItem,
    ProductDetail, ProductFilter, ProductUnit, UpsertBundleComponentInput, UpsertPriceTierInput,
    UpsertProductRequest, UpsertProductUnitInput,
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
        is_bundle: row.get::<_, i64>("is_bundle").unwrap_or(0) != 0,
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

pub fn load_bundle_items(conn: &Connection, product_id: &str) -> AppResult<Vec<ProductBundleItem>> {
    let mut stmt = conn.prepare(
        "SELECT pb.component_product_id, p.sku, p.name, p.base_unit, p.stock_qty, p.buy_price_avg, pb.qty
         FROM product_bundles pb
         JOIN products p ON p.id = pb.component_product_id
         WHERE pb.bundle_product_id = ?1
         ORDER BY p.name ASC",
    )?;
    let rows = stmt.query_map(params![product_id], |row| {
        Ok(ProductBundleItem {
            component_product_id: row.get(0)?,
            component_sku: row.get(1)?,
            component_name: row.get(2)?,
            component_base_unit: row.get(3)?,
            component_stock_qty: row.get(4)?,
            component_buy_price_avg: row.get(5)?,
            qty: row.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

const BATCH_CHUNK_SIZE: usize = 500;

fn placeholders(n: usize) -> String {
    let mut s = String::with_capacity(n * 2);
    for i in 0..n {
        if i > 0 {
            s.push(',');
        }
        s.push('?');
    }
    s
}

fn load_units_batch(
    conn: &Connection,
    product_ids: &[&str],
) -> AppResult<HashMap<String, Vec<ProductUnit>>> {
    let mut map: HashMap<String, Vec<ProductUnit>> = HashMap::new();
    if product_ids.is_empty() {
        return Ok(map);
    }
    for chunk in product_ids.chunks(BATCH_CHUNK_SIZE) {
        let sql = format!(
            "SELECT id, product_id, unit_name, conversion_factor, barcode, sell_price, is_default
             FROM product_units
             WHERE product_id IN ({})
             ORDER BY product_id ASC, conversion_factor ASC, unit_name ASC",
            placeholders(chunk.len())
        );
        let mut stmt = conn.prepare(&sql)?;
        let params_iter = rusqlite::params_from_iter(chunk.iter().copied());
        let rows = stmt.query_map(params_iter, |row| {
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
        for r in rows {
            let u = r?;
            map.entry(u.product_id.clone()).or_default().push(u);
        }
    }
    Ok(map)
}

fn load_tiers_batch(
    conn: &Connection,
    product_ids: &[&str],
) -> AppResult<HashMap<String, Vec<PriceTier>>> {
    let mut map: HashMap<String, Vec<PriceTier>> = HashMap::new();
    if product_ids.is_empty() {
        return Ok(map);
    }
    for chunk in product_ids.chunks(BATCH_CHUNK_SIZE) {
        let sql = format!(
            "SELECT id, product_id, unit_name, min_qty, price, label
             FROM price_tiers
             WHERE product_id IN ({})
             ORDER BY product_id ASC, min_qty ASC",
            placeholders(chunk.len())
        );
        let mut stmt = conn.prepare(&sql)?;
        let params_iter = rusqlite::params_from_iter(chunk.iter().copied());
        let rows = stmt.query_map(params_iter, |row| {
            Ok(PriceTier {
                id: row.get(0)?,
                product_id: row.get(1)?,
                unit_name: row.get(2)?,
                min_qty: row.get(3)?,
                price: row.get(4)?,
                label: row.get(5)?,
            })
        })?;
        for r in rows {
            let t = r?;
            map.entry(t.product_id.clone()).or_default().push(t);
        }
    }
    Ok(map)
}

fn load_bundle_items_batch(
    conn: &Connection,
    bundle_ids: &[&str],
) -> AppResult<HashMap<String, Vec<ProductBundleItem>>> {
    let mut map: HashMap<String, Vec<ProductBundleItem>> = HashMap::new();
    if bundle_ids.is_empty() {
        return Ok(map);
    }
    for chunk in bundle_ids.chunks(BATCH_CHUNK_SIZE) {
        let sql = format!(
            "SELECT pb.bundle_product_id, pb.component_product_id, p.sku, p.name, p.base_unit,
                    p.stock_qty, p.buy_price_avg, pb.qty
             FROM product_bundles pb
             JOIN products p ON p.id = pb.component_product_id
             WHERE pb.bundle_product_id IN ({})
             ORDER BY pb.bundle_product_id ASC, p.name ASC",
            placeholders(chunk.len())
        );
        let mut stmt = conn.prepare(&sql)?;
        let params_iter = rusqlite::params_from_iter(chunk.iter().copied());
        let rows = stmt.query_map(params_iter, |row| {
            Ok((
                row.get::<_, String>(0)?,
                ProductBundleItem {
                    component_product_id: row.get(1)?,
                    component_sku: row.get(2)?,
                    component_name: row.get(3)?,
                    component_base_unit: row.get(4)?,
                    component_stock_qty: row.get(5)?,
                    component_buy_price_avg: row.get(6)?,
                    qty: row.get(7)?,
                },
            ))
        })?;
        for r in rows {
            let (bid, item) = r?;
            map.entry(bid).or_default().push(item);
        }
    }
    Ok(map)
}

fn hydrate_product_details(
    conn: &Connection,
    products: Vec<Product>,
) -> AppResult<Vec<ProductDetail>> {
    if products.is_empty() {
        return Ok(Vec::new());
    }
    let all_ids: Vec<&str> = products.iter().map(|p| p.id.as_str()).collect();
    let bundle_ids: Vec<&str> = products
        .iter()
        .filter(|p| p.is_bundle)
        .map(|p| p.id.as_str())
        .collect();

    let mut units_map = load_units_batch(conn, &all_ids)?;
    let mut tiers_map = load_tiers_batch(conn, &all_ids)?;
    let mut bundles_map = load_bundle_items_batch(conn, &bundle_ids)?;

    let mut out = Vec::with_capacity(products.len());
    for p in products {
        let units = units_map.remove(&p.id).unwrap_or_default();
        let price_tiers = tiers_map.remove(&p.id).unwrap_or_default();
        let bundle_items = if p.is_bundle {
            bundles_map.remove(&p.id).unwrap_or_default()
        } else {
            Vec::new()
        };
        out.push(ProductDetail {
            product: p,
            units,
            price_tiers,
            bundle_items,
        });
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
    let bundle_items = if product.is_bundle {
        load_bundle_items(conn, &product.id)?
    } else {
        Vec::new()
    };
    Ok(ProductDetail {
        product,
        units,
        price_tiers,
        bundle_items,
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
        if cleaned.chars().any(char::is_alphanumeric) {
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

/// Jarak Damerau-Levenshtein (OSA) untuk mencocokkan salah ketik seperti "pupk" -> "pupuk" atau "minyk" -> "minyak".
fn damerau_levenshtein(a: &str, b: &str) -> usize {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let n = a_chars.len();
    let m = b_chars.len();
    if n == 0 {
        return m;
    }
    if m == 0 {
        return n;
    }
    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in dp.iter_mut().enumerate().take(n + 1) {
        row[0] = i;
    }
    for (j, cell) in dp[0].iter_mut().enumerate().take(m + 1) {
        *cell = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a_chars[i - 1] != b_chars[j - 1]);
            let mut val = (dp[i - 1][j] + 1)
                .min(dp[i][j - 1] + 1)
                .min(dp[i - 1][j - 1] + cost);
            if i > 1
                && j > 1
                && a_chars[i - 1] == b_chars[j - 2]
                && a_chars[i - 2] == b_chars[j - 1]
            {
                val = val.min(dp[i - 2][j - 2] + 1);
            }
            dp[i][j] = val;
        }
    }
    dp[n][m]
}

fn is_ordered_subsequence(needle: &str, haystack: &str) -> bool {
    let mut h_iter = haystack.chars();
    for c in needle.chars() {
        if !h_iter.any(|hc| hc == c) {
            return false;
        }
    }
    true
}

fn fuzzy_match_score(query: &str, name: &str, sku: &str) -> Option<usize> {
    let q_norm: Vec<String> = query
        .split_whitespace()
        .map(|t| {
            t.chars()
                .filter(|c| c.is_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .collect();
    if q_norm.is_empty() {
        return None;
    }

    let combined = format!("{name} {sku}");
    let target_tokens: Vec<String> = combined
        .split(|c: char| !c.is_alphanumeric())
        .map(|t| t.to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if target_tokens.is_empty() {
        return None;
    }

    let mut total_cost = 0usize;
    for qt in &q_norm {
        let qlen = qt.chars().count();
        let max_dist = if qlen <= 4 {
            1
        } else if qlen <= 7 {
            2
        } else {
            3
        };
        let mut best: Option<usize> = None;
        for tt in &target_tokens {
            let tlen = tt.chars().count();
            if tt == qt || tt.starts_with(qt.as_str()) {
                best = Some(0);
                break;
            }
            if tt.contains(qt.as_str()) {
                best = Some(best.map_or(1, |b| b.min(1)));
                continue;
            }
            if tlen.abs_diff(qlen) <= max_dist {
                let d = damerau_levenshtein(qt, tt);
                if d <= max_dist {
                    best = Some(best.map_or(d, |b| b.min(d)));
                }
            } else if qlen >= 4 && tlen <= qlen + 2 && is_ordered_subsequence(qt, tt) {
                best = Some(best.map_or(2, |b| b.min(2)));
            }
        }
        total_cost += best?;
    }
    Some(total_cost)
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
        let search_trimmed = filter
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(search) = search_trimmed {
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

        let count_from_sql = if join_fts {
            "FROM products_fts JOIN products p ON p.rowid = products_fts.rowid"
        } else {
            "FROM products p"
        };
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
            "name" | "name_asc" => "ORDER BY p.name ASC",
            "newest" | "created_desc" => "ORDER BY p.created_at DESC, p.id DESC",
            "oldest" | "created_asc" => "ORDER BY p.created_at ASC, p.id ASC",
            "stock_asc" => "ORDER BY p.stock_qty ASC, p.name ASC",
            "stock_desc" => "ORDER BY p.stock_qty DESC, p.name ASC",
            "price_asc" => "ORDER BY p.sell_price ASC, p.name ASC",
            "price_desc" => "ORDER BY p.sell_price DESC, p.name ASC",
            "updated_desc" => "ORDER BY p.updated_at DESC, p.id DESC",
            "expiry_asc" => {
                "ORDER BY (p.expired_date IS NULL OR p.expired_date = '') ASC, p.expired_date ASC"
            }
            _ if join_fts => "ORDER BY bm25(products_fts), p.created_at DESC, p.name ASC",
            _ => "ORDER BY p.created_at DESC, p.id DESC",
        };

        let count_sql = format!("SELECT COUNT(*) {count_from_sql} {where_sql}");
        let count_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();
        let total: i64 = conn.query_row(&count_sql, count_refs.as_slice(), |row| row.get(0))?;

        if total == 0 && join_fts {
            if let Some(search) = search_trimmed.filter(|s| s.chars().count() >= 3) {
                let mut f_clauses = Vec::new();
                let mut f_args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
                if !filter.include_inactive.unwrap_or(false) {
                    f_clauses.push("is_active = 1".to_string());
                }
                if let Some(cat_id) = filter.category_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    f_clauses.push("category_id = ?".to_string());
                    f_args.push(Box::new(cat_id.to_string()));
                }
                if filter.low_stock_only.unwrap_or(false) {
                    f_clauses.push("is_active = 1 AND stock_qty <= min_stock".to_string());
                }
                if let Some(days) = filter.expiring_within_days {
                    let cutoff = (chrono::Local::now() + chrono::Duration::days(days.max(0)))
                        .format("%Y-%m-%d")
                        .to_string();
                    f_clauses.push("is_active = 1 AND expired_date IS NOT NULL AND expired_date != '' AND expired_date <= ?".to_string());
                    f_args.push(Box::new(cutoff));
                }
                let f_where = if f_clauses.is_empty() {
                    String::new()
                } else {
                    format!("WHERE {}", f_clauses.join(" AND "))
                };
                let cand_sql = format!("SELECT id, name, sku FROM products {f_where} LIMIT 5000");
                let f_refs: Vec<&dyn rusqlite::ToSql> = f_args.iter().map(|b| b.as_ref()).collect();
                let mut cand_stmt = conn.prepare(&cand_sql)?;
                let mut matched: Vec<(usize, String, String)> = cand_stmt
                    .query_map(f_refs.as_slice(), |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                    })?
                    .filter_map(Result::ok)
                    .filter_map(|(id, name, sku)| {
                        fuzzy_match_score(search, &name, &sku).map(|score| (score, name, id))
                    })
                    .collect();

                if !matched.is_empty() {
                    matched.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
                    let fuzzy_total = matched.len() as i64;
                    let page_ids: Vec<String> = matched
                        .into_iter()
                        .skip(offset as usize)
                        .take(page_size as usize)
                        .map(|(_, _, id)| id)
                        .collect();

                    let items = if page_ids.is_empty() {
                        Vec::new()
                    } else {
                        let sql = format!(
                            "SELECT p.*, c.name AS category_name
                             FROM products p
                             LEFT JOIN categories c ON c.id = p.category_id
                             WHERE p.id IN ({})",
                            placeholders(page_ids.len())
                        );
                        let mut p_stmt = conn.prepare(&sql)?;
                        let p_rows = p_stmt.query_map(
                            rusqlite::params_from_iter(page_ids.iter().map(String::as_str)),
                            map_product,
                        )?;
                        let mut by_id: HashMap<String, Product> =
                            HashMap::with_capacity(page_ids.len());
                        for r in p_rows {
                            let p = r?;
                            by_id.insert(p.id.clone(), p);
                        }
                        let mut ordered_products = Vec::with_capacity(page_ids.len());
                        for id in &page_ids {
                            if let Some(p) = by_id.remove(id) {
                                ordered_products.push(p);
                            }
                        }
                        hydrate_product_details(conn, ordered_products)?
                    };

                    let mut res = PagedResult::new(items, fuzzy_total, page, page_size);
                    res.fuzzy_matched = true;
                    return Ok(res);
                }
            }
        }

        let data_sql = format!(
            "SELECT p.*, c.name AS category_name {from_sql} {where_sql} {order_sql} LIMIT ? OFFSET ?"
        );
        args.push(Box::new(page_size));
        args.push(Box::new(offset));
        let data_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|b| b.as_ref()).collect();

        let mut stmt = conn.prepare(&data_sql)?;
        let products = stmt
            .query_map(data_refs.as_slice(), map_product)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let items = hydrate_product_details(conn, products)?;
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
            "Barang dengan kode atau barcode \"{trimmed}\" tidak ditemukan."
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
            if !u.conversion_factor.is_finite() || u.conversion_factor <= 0.0 {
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
            if !t.min_qty.is_finite() || t.min_qty <= 0.0 {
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

fn save_bundle_items(
    conn: &Connection,
    product_id: &str,
    is_bundle: bool,
    bundle_items: Option<&[UpsertBundleComponentInput]>,
) -> AppResult<Option<i64>> {
    if !is_bundle {
        conn.execute(
            "DELETE FROM product_bundles WHERE bundle_product_id = ?1",
            params![product_id],
        )?;
        return Ok(None);
    }

    // Pastikan produk ini belum digunakan sebagai komponen dalam paket lain (no nested bundle).
    let used_in_other: i64 = conn.query_row(
        "SELECT COUNT(*) FROM product_bundles WHERE component_product_id = ?1",
        params![product_id],
        |r| r.get(0),
    )?;
    if used_in_other > 0 {
        return Err(AppError::Validation(
            "Produk ini sudah menjadi komponen paket lain sehingga tidak dapat dijadikan paket bersarang."
                .to_string(),
        ));
    }

    let Some(items) = bundle_items else {
        return Ok(None);
    };
    if items.is_empty() {
        return Err(AppError::Validation(
            "Produk paket/bundle harus memiliki minimal 1 komponen produk.".to_string(),
        ));
    }

    conn.execute(
        "DELETE FROM product_bundles WHERE bundle_product_id = ?1",
        params![product_id],
    )?;

    let mut seen = std::collections::HashSet::new();
    let mut total_hpp = 0.0f64;

    for comp in items {
        let cid = comp.component_product_id.trim();
        if cid.is_empty() {
            return Err(AppError::Validation(
                "ID komponen paket tidak boleh kosong.".to_string(),
            ));
        }
        if cid == product_id {
            return Err(AppError::Validation(
                "Produk paket tidak boleh berisi dirinya sendiri.".to_string(),
            ));
        }
        if !seen.insert(cid.to_string()) {
            return Err(AppError::Validation(
                "Komponen yang sama tercantum lebih dari sekali dalam paket.".to_string(),
            ));
        }
        if comp.qty <= 0.0 || !comp.qty.is_finite() {
            return Err(AppError::Validation(
                "Jumlah komponen paket harus lebih dari 0.".to_string(),
            ));
        }

        let found: Option<(String, i64, i64)> = conn
            .query_row(
                "SELECT name, is_bundle, buy_price_avg FROM products WHERE id = ?1",
                params![cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (comp_name, comp_is_bundle, comp_hpp) = found.ok_or_else(|| {
            AppError::NotFound("Komponen produk paket tidak ditemukan.".to_string())
        })?;
        if comp_is_bundle != 0 {
            return Err(AppError::Validation(format!(
                "Komponen \"{comp_name}\" adalah paket/bundle. Paket bersarang tidak diizinkan."
            )));
        }

        let qty_rounded = round_qty(comp.qty);
        total_hpp += qty_rounded * (comp_hpp as f64);
        conn.execute(
            "INSERT INTO product_bundles (bundle_product_id, component_product_id, qty)
             VALUES (?1, ?2, ?3)",
            params![product_id, cid, qty_rounded],
        )?;
    }

    Ok(Some(total_hpp.round() as i64))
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
    if req.buy_price_avg < 0
        || req.sell_price < 0
        || !req.min_stock.is_finite()
        || req.min_stock < 0.0
        || !req.stock_qty.is_finite()
    {
        return Err(AppError::Validation(
            "Harga beli, harga jual, stok, dan stok minimum harus berupa angka valid dan tidak boleh negatif."
                .to_string(),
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
        if req.is_bundle && req.bundle_items.as_deref().is_none_or(<[_]>::is_empty) {
            return Err(AppError::Validation(
                "Produk paket/bundle harus memiliki minimal 1 komponen produk.".to_string(),
            ));
        }

        let sku = match req.sku.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => s.to_string(),
            None => next_doc_no(tx, "PRD")?,
        };
        let initial_stock = if req.is_bundle {
            0.0
        } else {
            round_qty(req.stock_qty)
        };

        tx.execute(
            "INSERT INTO products (
                id, sku, barcode, name, category_id, base_unit,
                buy_price_avg, buy_price_last, sell_price, stock_qty, min_stock,
                rack_location, description, image_path, thumb_path, expired_date,
                is_bundle, is_active, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19)",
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
                i64::from(req.is_bundle),
                i64::from(req.is_active),
                now,
            ],
        )?;

        save_units_and_tiers(tx, &id, req.units.as_deref(), req.price_tiers.as_deref())?;
        if let Some(bundle_hpp) =
            save_bundle_items(tx, &id, req.is_bundle, req.bundle_items.as_deref())?
        {
            if req.buy_price_avg == 0 {
                tx.execute(
                    "UPDATE products SET buy_price_avg = ?1, buy_price_last = ?1 WHERE id = ?2",
                    params![bundle_hpp, id],
                )?;
            }
        }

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
            &format!("Tambah barang \"{name}\" (Kode: {sku})"),
            Some(&json!({ "sell_price": req.sell_price, "stock_qty": initial_stock, "is_bundle": req.is_bundle })),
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
    if req.buy_price_avg < 0
        || req.sell_price < 0
        || !req.min_stock.is_finite()
        || req.min_stock < 0.0
    {
        return Err(AppError::Validation(
            "Harga beli, harga jual, dan stok minimum harus berupa angka valid dan tidak boleh negatif."
                .to_string(),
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
                expired_date = ?14, is_bundle = ?15, is_active = ?16, updated_at = ?17
             WHERE id = ?18",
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
                i64::from(req.is_bundle),
                i64::from(req.is_active),
                now,
                id,
            ],
        )?;

        save_units_and_tiers(tx, id, req.units.as_deref(), req.price_tiers.as_deref())?;
        if let Some(bundle_hpp) =
            save_bundle_items(tx, id, req.is_bundle, req.bundle_items.as_deref())?
        {
            if req.buy_price_avg == 0 {
                tx.execute(
                    "UPDATE products SET buy_price_avg = ?1, buy_price_last = ?1 WHERE id = ?2",
                    params![bundle_hpp, id],
                )?;
            }
        } else if req.is_bundle && req.bundle_items.is_none() {
            let count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM product_bundles WHERE bundle_product_id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if count == 0 {
                return Err(AppError::Validation(
                    "Produk paket/bundle harus memiliki minimal 1 komponen produk.".to_string(),
                ));
            }
        }

        if existing.sell_price != req.sell_price || existing.buy_price_avg != req.buy_price_avg {
            write_audit(
                tx,
                actor,
                "PRICE_CHANGE",
                "product",
                Some(id),
                &format!(
                    "Ubah harga \"{name}\": jual {} → {}, modal {} → {}",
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
        let mut seq = count + 1;
        for _ in 0..1000 {
            let candidate = format!("{pfx}-{seq:05}");
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM products WHERE UPPER(sku) = UPPER(?1) LIMIT 1",
                    params![candidate],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Ok(candidate);
            }
            seq += 1;
        }
        Ok(format!("{pfx}-{:05}", seq))
    })
}

/// Menghasilkan barcode EAN-13 internal dengan prefix 899 (Indonesia) & check digit valid.
pub fn generate_ean13(db: &Database) -> AppResult<String> {
    db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM products", [], |r| r.get(0))?;
        for attempt in 0..64i64 {
            let rand_part: u32 = rand::random::<u32>() % 1000;
            let seq = (count + attempt) * 1000 + rand_part as i64 + 100_000_000;
            let body = format!("899{:09}", seq % 1_000_000_000);
            let check = ean13_check_digit(&body);
            let code = format!("{body}{check}");
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM products
                     WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '' AND barcode = ?1
                     UNION ALL
                     SELECT 1 FROM product_units
                     WHERE barcode IS NOT NULL AND barcode != '' AND barcode = ?1
                     LIMIT 1",
                    params![code],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Ok(code);
            }
        }
        let rand_part: u32 = rand::random::<u32>() % 1_000_000_000;
        let body = format!("899{rand_part:09}");
        let check = ean13_check_digit(&body);
        Ok(format!("{body}{check}"))
    })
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

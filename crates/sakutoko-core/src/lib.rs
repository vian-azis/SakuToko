pub mod auth;
pub mod backup;
pub mod db;
pub mod error;
pub mod excel;
pub mod inventory;
pub mod media;
pub mod models;
pub mod printer;
pub mod products;
pub mod reports;
pub mod sales;
pub mod store;

pub use db::{resolve_data_dir, Database, ResolvedDataDir};
pub use error::{AppError, AppResult, ErrorPayload};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::*;
    use rusqlite::params;

    fn setup_owner_db() -> (Database, AuthContext) {
        let db = Database::open_in_memory().expect("open in-memory db");
        let resp = auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "Toko Uji Mandiri".to_string(),
                tagline: "Lengkap & Murah".to_string(),
                address: "Jl. Mawar No. 1".to_string(),
                phone: "08123456789".to_string(),
                owner_name: "Pak Bos".to_string(),
                owner_username: "owner".to_string(),
                owner_password: "password123".to_string(),
                owner_pin: Some("123456".to_string()),
                seed_demo: false,
            },
        )
        .expect("onboarding");
        (db, resp.context)
    }

    #[test]
    fn test_migrations_and_wal_pragmas_file_db() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Database::open_at_dir(dir.path()).expect("open file db");
        assert_eq!(db.schema_version().expect("schema version"), 4);

        let (journal_mode, fk, temp_store): (String, i64, i64) = db
            .with_conn(|conn| {
                let jm: String = conn.query_row("PRAGMA journal_mode;", [], |r| r.get(0))?;
                let fk: i64 = conn.query_row("PRAGMA foreign_keys;", [], |r| r.get(0))?;
                let ts: i64 = conn.query_row("PRAGMA temp_store;", [], |r| r.get(0))?;
                Ok((jm, fk, ts))
            })
            .expect("pragmas");
        assert_eq!(journal_mode.to_lowercase(), "wal");
        assert_eq!(fk, 1);
        assert_eq!(temp_store, 2); // MEMORY

        // Ensure WAL persistence across reopen
        let status = auth::onboarding_status(&db).expect("status");
        assert!(!status.initialized);
        auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "Toko WAL".to_string(),
                tagline: String::new(),
                address: String::new(),
                phone: String::new(),
                owner_name: "Owner WAL".to_string(),
                owner_username: "ownerwal".to_string(),
                owner_password: "secretpassword".to_string(),
                owner_pin: Some("654321".to_string()),
                seed_demo: false,
            },
        )
        .expect("onboarding");
        drop(db);

        let reopened = Database::open_at_dir(dir.path()).expect("reopen file db");
        assert_eq!(reopened.integrity_check().expect("integrity"), "ok");
        assert!(
            auth::onboarding_status(&reopened)
                .expect("status")
                .initialized
        );
    }

    #[test]
    fn test_auth_pin_and_rbac() {
        let (db, owner) = setup_owner_db();

        // Duplicate onboarding rejected
        let dup = auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "X".to_string(),
                tagline: String::new(),
                address: String::new(),
                phone: String::new(),
                owner_name: "Y".to_string(),
                owner_username: "other".to_string(),
                owner_password: "password123".to_string(),
                owner_pin: None,
                seed_demo: false,
            },
        );
        assert!(dup.is_err());

        // Password & PIN login
        let login = auth::login_password(
            &db,
            &LoginPasswordRequest {
                username: "owner".to_string(),
                password: "password123".to_string(),
            },
        )
        .expect("password login");
        assert_eq!(login.user.role, UserRole::Owner);

        let bad_login = auth::login_password(
            &db,
            &LoginPasswordRequest {
                username: "owner".to_string(),
                password: "wrong".to_string(),
            },
        );
        assert!(bad_login.is_err());

        let pin_login = auth::login_pin(
            &db,
            &LoginPinRequest {
                pin: "123456".to_string(),
                username: None,
            },
        )
        .expect("pin login");
        assert_eq!(pin_login.user.username, "owner");

        // Create cashier & enforce RBAC
        let cashier = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "kasir1".to_string(),
                full_name: "Siti Kasir".to_string(),
                role: UserRole::Cashier,
                password: "kasirpassword".to_string(),
                pin: Some("1122".to_string()),
                phone: "08111111".to_string(),
            },
        )
        .expect("create cashier");
        let cashier_ctx = AuthContext {
            user_id: cashier.id.clone(),
            username: cashier.username.clone(),
            full_name: cashier.full_name.clone(),
            role: UserRole::Cashier,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        let forbidden = products::create_product(
            &db,
            &cashier_ctx,
            &UpsertProductRequest {
                sku: Some("TST-1".to_string()),
                barcode: None,
                name: "Forbidden Item".to_string(),
                category_id: None,
                base_unit: "Pcs".to_string(),
                buy_price_avg: 1000,
                buy_price_last: None,
                sell_price: 2000,
                stock_qty: 10.0,
                min_stock: 2.0,
                rack_location: String::new(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_active: true,
                units: None,
                is_bundle: false,
                price_tiers: None,
                bundle_items: None,
            },
        );
        assert!(matches!(forbidden, Err(AppError::Forbidden(_))));

        // Cashier PIN must NOT pass supervisor check
        assert!(auth::verify_supervisor_pin(&db, "1122").is_err());
        assert!(auth::verify_supervisor_pin(&db, "123456").is_ok());
    }

    #[test]
    fn test_immutable_triggers_on_audit_and_stock_movements() {
        let (db, owner) = setup_owner_db();
        let _p = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("IMM-1".to_string()),
                barcode: Some("8990000000011".to_string()),
                name: "Produk Ledger".to_string(),
                category_id: None,
                base_unit: "Kg".to_string(),
                buy_price_avg: 10000,
                buy_price_last: None,
                sell_price: 12000,
                stock_qty: 5.5,
                min_stock: 1.0,
                rack_location: "A1".to_string(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_active: true,
                units: None,
                is_bundle: false,
                price_tiers: None,
                bundle_items: None,
            },
        )
        .expect("create product");

        db.with_conn(|conn| {
            assert!(conn
                .execute("UPDATE audit_logs SET summary = 'tampered'", [])
                .is_err());
            assert!(conn.execute("DELETE FROM audit_logs", []).is_err());
            assert!(conn
                .execute("UPDATE stock_movements SET qty_delta = 999", [])
                .is_err());
            assert!(conn.execute("DELETE FROM stock_movements", []).is_err());
            Ok(())
        })
        .expect("trigger check");
    }

    #[test]
    fn test_multi_unit_wholesale_split_checkout_void_and_return() {
        let (db, owner) = setup_owner_db();
        let cat = store::create_category(
            &db,
            &owner,
            &UpsertCategoryRequest {
                name: "Sembako".to_string(),
                description: String::new(),
                sort_order: 1,
                is_active: true,
            },
        )
        .expect("cat");
        let cust = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("C-1".to_string()),
                name: "Warung Maju".to_string(),
                phone: "0812".to_string(),
                address: "Desa A".to_string(),
                notes: String::new(),
                credit_limit: 200_000,
                is_active: true,
            },
        )
        .expect("cust");

        let indomie = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("MIE-TEST".to_string()),
                barcode: Some("8998866200011".to_string()),
                name: "Indomie Goreng".to_string(),
                category_id: Some(cat.id.clone()),
                base_unit: "Bungkus".to_string(),
                buy_price_avg: 2500,
                buy_price_last: Some(2500),
                sell_price: 3500,
                stock_qty: 100.0,
                min_stock: 10.0,
                rack_location: "C1".to_string(),
                description: "Mi instan goreng".to_string(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_active: true,
                units: Some(vec![UpsertProductUnitInput {
                    unit_name: "Dus".to_string(),
                    conversion_factor: 40.0,
                    barcode: Some("8998866200012".to_string()),
                    sell_price: 120_000,
                    is_default: false,
                }]),
                is_bundle: false,
                price_tiers: Some(vec![UpsertPriceTierInput {
                    unit_name: None,
                    min_qty: 5.0,
                    price: 3200,
                    label: "Grosir 5+".to_string(),
                }]),
                bundle_items: None,
            },
        )
        .expect("create indomie");

        // FTS5 search & multi-unit barcode lookup
        let fts_res = products::list_products(
            &db,
            &ProductFilter {
                search: Some("indo".to_string()),
                ..Default::default()
            },
        )
        .expect("fts search");
        assert_eq!(fts_res.total, 1);

        let sku_fts = products::list_products(
            &db,
            &ProductFilter {
                search: Some("MIE-TEST".to_string()),
                ..Default::default()
            },
        )
        .expect("hyphenated sku fts");
        assert_eq!(sku_fts.total, 1);

        let unit_lookup = products::lookup_by_barcode(&db, "8998866200012").expect("unit barcode");
        assert_eq!(unit_lookup.matched_unit.unwrap().unit_name, "Dus");

        // Open shift
        let shift = sales::open_shift(
            &db,
            &owner,
            &OpenShiftRequest {
                opening_cash: 100_000,
                notes: "Shift pagi".to_string(),
            },
        )
        .expect("open shift");

        // Checkout: 1 Dus (40 bks @ 120.000) + 5 Bungkus (wholesale tier @ 3.200 = 16.000) = 136.000
        // Split payment: CASH 100.000 + DEBT 50.000 = 150.000 -> change 14.000, net cash 86.000, debt 50.000
        let sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![
                    CheckoutItemInput {
                        product_id: indomie.product.id.clone(),
                        unit_name: Some("Dus".to_string()),
                        qty: 1.0,
                        unit_price: None,
                        discount_amount: 0,
                        notes: String::new(),
                    },
                    CheckoutItemInput {
                        product_id: indomie.product.id.clone(),
                        unit_name: Some("Bungkus".to_string()),
                        qty: 5.0,
                        unit_price: None,
                        discount_amount: 0,
                        notes: String::new(),
                    },
                ],
                payments: vec![
                    CheckoutPaymentInput {
                        method: PaymentMethod::Cash,
                        amount: 100_000,
                        reference: String::new(),
                    },
                    CheckoutPaymentInput {
                        method: PaymentMethod::Debt,
                        amount: 50_000,
                        reference: String::new(),
                    },
                ],
                customer_id: Some(cust.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                due_date: Some("2027-01-10".to_string()),
                redeem_points: None,
                hold_sale_id: None,
                notes: String::new(),
            },
        )
        .expect("checkout");

        assert_eq!(sale.sale.grand_total, 136_000);
        assert_eq!(sale.sale.change_amount, 14_000);
        assert_eq!(sale.sale.debt_amount, 50_000);
        assert_eq!(sale.sale.hpp_total, 45 * 2500); // 112_500
        assert_eq!(sale.items[1].tier_applied.as_deref(), Some("Grosir 5+"));

        // Stock must be 100 - 40 - 5 = 55
        let after_p = products::get_product_detail(&db, &indomie.product.id).expect("detail");
        assert!((after_p.product.stock_qty - 55.0).abs() < 0.001);

        // Shift expected cash: opening 100.000 + net cash 86.000 = 186.000
        let active = sales::get_active_shift(&db, &owner.user_id)
            .expect("shift")
            .unwrap();
        assert_eq!(active.expected_cash, Some(186_000));

        // Credit limit exceeded check
        let too_much_debt = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: indomie.product.id.clone(),
                    unit_name: None,
                    qty: 50.0, // 50 * 3200 = 160.000 -> total debt 210.000 > limit 200.000
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Debt,
                    amount: 160_000,
                    reference: String::new(),
                }],
                customer_id: Some(cust.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                due_date: None,
                redeem_points: None,
                hold_sale_id: None,
                notes: String::new(),
            },
        );
        assert!(too_much_debt.is_err());

        // Return 2 Bungkus with wrong PIN -> fails
        let bad_ret = sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: sale.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: sale.items[1].id.clone(),
                    qty: 2.0,
                    restock: true,
                }],
                refund_method: "CASH".to_string(),
                reason: "Kemasan rusak".to_string(),
                supervisor_pin: "000000".to_string(),
            },
        );
        assert!(matches!(bad_ret, Err(AppError::Forbidden(_))));

        // Return 2 Bungkus with valid PIN -> restores 2 stock, status PARTIAL_RETURN
        let ret = sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: sale.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: sale.items[1].id.clone(),
                    qty: 2.0,
                    restock: true,
                }],
                refund_method: "CASH".to_string(),
                reason: "Salah varian".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("return");
        assert_eq!(ret.sale_return.total_refund, 6400);
        let p_ret = products::get_product_detail(&db, &indomie.product.id).expect("detail");
        assert!((p_ret.product.stock_qty - 57.0).abs() < 0.001);

        // Void rest of sale -> restores remaining 43 stock (40 + 3) = 100
        let voided = sales::void_sale(
            &db,
            &owner,
            &sale.sale.id,
            &VoidSaleRequest {
                reason: "Salah input pembeli".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("void");
        assert_eq!(voided.sale.status, "VOID");
        let p_void = products::get_product_detail(&db, &indomie.product.id).expect("detail");
        assert!((p_void.product.stock_qty - 100.0).abs() < 0.001);

        let closed = sales::close_shift(
            &db,
            &owner,
            &shift.id,
            &CloseShiftRequest {
                closing_cash: 93_600,
                notes: "Tutup".to_string(),
            },
        )
        .expect("close shift");
        assert_eq!(closed.expected_cash, Some(93_600)); // 100k - 6.4k return
        assert_eq!(closed.discrepancy, Some(0));
    }

    #[test]
    fn test_purchase_hpp_average_last_opname_and_debt_payment() {
        let (db, owner) = setup_owner_db();
        let sup = store::create_supplier(
            &db,
            &owner,
            &UpsertSupplierRequest {
                code: Some("S-1".to_string()),
                name: "Distributor Pangan".to_string(),
                contact_person: "Andi".to_string(),
                phone: "0819".to_string(),
                address: "Gudang".to_string(),
                notes: String::new(),
                is_active: true,
            },
        )
        .expect("supplier");

        let beras = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("BRS-X".to_string()),
                barcode: Some("8991111222233".to_string()),
                name: "Beras Pandan".to_string(),
                category_id: None,
                base_unit: "Kg".to_string(),
                buy_price_avg: 10_000,
                buy_price_last: Some(10_000),
                sell_price: 13_000,
                stock_qty: 10.0,
                min_stock: 5.0,
                rack_location: "A1".to_string(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_active: true,
                units: Some(vec![UpsertProductUnitInput {
                    unit_name: "Karung".to_string(),
                    conversion_factor: 10.0,
                    barcode: None,
                    sell_price: 125_000,
                    is_default: false,
                }]),
                is_bundle: false,
                price_tiers: None,
                bundle_items: None,
            },
        )
        .expect("beras");

        // Weighted Average: 10kg @ 10.000 + 1 Karung (10kg @ 120.000 -> 12.000/kg) = 20kg @ 11.000/kg
        let po = inventory::create_purchase(
            &db,
            &owner,
            &CreatePurchaseRequest {
                supplier_id: Some(sup.id.clone()),
                invoice_ref: "SJ-1".to_string(),
                hpp_method: Some(HppMethod::Average),
                payment_method: "DEBT".to_string(),
                discount_amount: 0,
                tax_amount: 0,
                paid_amount: Some(20_000),
                due_date: Some("2027-01-20".to_string()),
                notes: String::new(),
                items: vec![PurchaseItemInput {
                    product_id: beras.product.id.clone(),
                    unit_name: Some("Karung".to_string()),
                    qty: 1.0,
                    unit_cost: 120_000,
                    expired_date: None,
                }],
            },
        )
        .expect("po avg");
        assert_eq!(po.purchase.debt_amount, 100_000);
        let p1 = products::get_product_detail(&db, &beras.product.id).expect("p1");
        assert!((p1.product.stock_qty - 20.0).abs() < 0.001);
        assert_eq!(p1.product.buy_price_avg, 11_000);
        assert_eq!(p1.product.buy_price_last, 12_000);

        // Pay supplier debt
        let pay = inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "SUPPLIER".to_string(),
                party_id: sup.id.clone(),
                sale_id: None,
                purchase_id: Some(po.purchase.id.clone()),
                method: "TRANSFER".to_string(),
                amount: 40_000,
                notes: "Cicilan 1".to_string(),
            },
        )
        .expect("pay debt");
        assert_eq!(pay.balance_after, 60_000);

        // Opname adjusts 20kg -> 18.5kg
        let opn = inventory::create_opname(
            &db,
            &owner,
            &CreateOpnameRequest {
                title: "Opname Akhir Bulan".to_string(),
                notes: String::new(),
            },
        )
        .expect("opname");
        inventory::upsert_opname_count(
            &db,
            &owner,
            &opn.opname.id,
            &UpsertOpnameCountRequest {
                product_id: beras.product.id.clone(),
                counted_qty: 18.5,
                notes: "Susut timbang".to_string(),
            },
        )
        .expect("count");
        let fin = inventory::finalize_opname(&db, &owner, &opn.opname.id).expect("finalize");
        assert_eq!(fin.opname.status, "FINALIZED");
        assert!((fin.opname.total_diff_qty - (-1.5)).abs() < 0.001);
        let p2 = products::get_product_detail(&db, &beras.product.id).expect("p2");
        assert!((p2.product.stock_qty - 18.5).abs() < 0.001);
    }

    #[test]
    fn test_demo_seeder_reports_and_wifi_pairing() {
        let (db, owner) = setup_owner_db();
        let seeded = auth::seed_demo_data(&db, &owner).expect("seed demo");
        assert_eq!(seeded, 24);
        // Idempotent second run
        assert_eq!(auth::seed_demo_data(&db, &owner).expect("seed again"), 0);

        let dash = reports::dashboard_summary(&db, &ReportFilter::default()).expect("dashboard");
        assert_eq!(dash.active_products, 24);
        assert!(dash.revenue_total > 0);
        assert!(dash.low_stock_count > 0);
        assert!(!dash.daily_series.is_empty());

        let pl = reports::profit_loss_report(&db, &ReportFilter::default()).expect("pl");
        assert!(pl.net_sales > 0);
        assert!(pl.operating_expenses > 0);

        let inv = reports::inventory_valuation_report(&db).expect("inv val");
        assert!(inv.total_cost_value > 0);

        let debts = reports::debt_summary_report(&db).expect("debts");
        assert_eq!(debts.customer_debt_total, 450_000);
        assert_eq!(debts.supplier_debt_total, 700_000);

        // WiFi pairing single-use & revoke
        let exp_future = (chrono::Utc::now() + chrono::Duration::minutes(5))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();
        let perms = vec!["scanner_only".to_string(), "stock_view".to_string()];
        auth::create_pairing_code_record(
            &db,
            "hmac-code-1",
            UserRole::Cashier,
            &perms,
            &owner.user_id,
            &exp_future,
        )
        .expect("create code");
        let dev = auth::consume_pairing_code_and_register_device(
            &db,
            "hmac-code-1",
            "HP Redmi",
            "token-hash-abc",
            "192.168.1.25",
            "Mobile",
        )
        .expect("pair device");
        assert_eq!(dev.device_name, "HP Redmi");

        // Replay must fail
        assert!(auth::consume_pairing_code_and_register_device(
            &db,
            "hmac-code-1",
            "HP Replay",
            "token-hash-xyz",
            "192.168.1.26",
            "Mobile",
        )
        .is_err());

        assert!(
            auth::find_active_device_by_token_hash(&db, "token-hash-abc")
                .expect("find")
                .is_some()
        );
        assert_eq!(auth::increment_device_scan(&db, &dev.id).expect("scan"), 1);

        auth::revoke_paired_device(&db, &owner, &dev.id).expect("revoke");
        assert!(
            auth::find_active_device_by_token_hash(&db, "token-hash-abc")
                .expect("find revoked")
                .is_none()
        );
    }

    #[test]
    fn test_explain_query_plan_uses_fts_and_partial_indexes() {
        let (db, owner) = setup_owner_db();
        auth::seed_demo_data(&db, &owner).expect("seed");

        db.with_conn(|conn| {
            // Insert extra rows so SQLite query planner prefers indexes clearly
            for i in 0..100 {
                let id = format!("perf-{i}");
                let sku = format!("PRF-{i:04}");
                let bc = format!("899990000{i:04}");
                conn.execute(
                    "INSERT INTO products (id, sku, barcode, name, base_unit, buy_price_avg, buy_price_last, sell_price, stock_qty, min_stock, rack_location, description, is_active)
                     VALUES (?1, ?2, ?3, ?4, 'Pcs', 1000, 1000, 2000, 50, 5, 'Z9', 'produk uji performa', 1)",
                    params![id, sku, bc, format!("Barang Performa {i}")],
                )?;
            }
            conn.execute_batch("ANALYZE;")?;

            let plan = |sql: &str| -> String {
                let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).expect("prepare eqp");
                let rows: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(3))
                    .expect("map eqp")
                    .map(|r| r.unwrap_or_default())
                    .collect();
                rows.join(" | ")
            };

            let fts_plan = plan("SELECT p.id FROM products_fts JOIN products p ON p.rowid = products_fts.rowid WHERE products_fts MATCH '\"beras\"*'");
            assert!(
                fts_plan.contains("products_fts") && fts_plan.contains("VIRTUAL TABLE INDEX"),
                "Unexpected FTS plan: {fts_plan}"
            );

            let bc_plan = plan("SELECT id FROM products WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '' AND barcode = '8991001000011'");
            assert!(
                bc_plan.contains("idx_products_active_barcode"),
                "Unexpected barcode plan: {bc_plan}"
            );

            let low_plan = plan("SELECT id FROM products INDEXED BY idx_products_low_stock WHERE is_active = 1 AND stock_qty <= min_stock");
            assert!(
                low_plan.contains("idx_products_low_stock"),
                "Unexpected low-stock plan: {low_plan}"
            );

            let exp_plan = plan("SELECT id FROM products WHERE is_active = 1 AND expired_date IS NOT NULL AND expired_date != '' AND expired_date <= '2027-02-01'");
            assert!(
                exp_plan.contains("idx_products_expiry"),
                "Unexpected expiry plan: {exp_plan}"
            );

            let hold_plan = plan("SELECT id FROM sales WHERE status = 'HOLD' ORDER BY created_at DESC");
            assert!(
                hold_plan.contains("idx_sales_held"),
                "Unexpected hold plan: {hold_plan}"
            );

            let mov_plan = plan("SELECT id FROM stock_movements WHERE product_id = 'perf-1' ORDER BY created_at DESC");
            assert!(
                mov_plan.contains("idx_stock_movements_product_created"),
                "Unexpected stock movement plan: {mov_plan}"
            );

            Ok(())
        })
        .expect("eqp assertions");
    }

    #[test]
    fn test_bundle_checkout_void_return_and_nested_rejection() {
        let (db, owner) = setup_owner_db();

        let mk_item = |sku: &str, name: &str, hpp: i64, sell: i64, stock: f64| {
            products::create_product(
                &db,
                &owner,
                &UpsertProductRequest {
                    sku: Some(sku.to_string()),
                    barcode: None,
                    name: name.to_string(),
                    category_id: None,
                    base_unit: "Kg".to_string(),
                    buy_price_avg: hpp,
                    buy_price_last: Some(hpp),
                    sell_price: sell,
                    stock_qty: stock,
                    min_stock: 1.0,
                    rack_location: "A1".to_string(),
                    description: String::new(),
                    image_path: None,
                    thumb_path: None,
                    expired_date: None,
                    is_bundle: false,
                    is_active: true,
                    units: None,
                    price_tiers: None,
                    bundle_items: None,
                },
            )
            .expect("create component")
        };

        let beras = mk_item("BRS-C", "Beras Component", 12_000, 15_000, 20.0);
        let gula = mk_item("GUL-C", "Gula Component", 15_000, 18_000, 10.0);

        let paket = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("PKT-LEBARAN".to_string()),
                barcode: None,
                name: "Paket Sembako Hemat".to_string(),
                category_id: None,
                base_unit: "Paket".to_string(),
                buy_price_avg: 0, // auto-computed from components
                buy_price_last: None,
                sell_price: 85_000,
                stock_qty: 99.0, // ignored for bundles
                min_stock: 5.0,
                rack_location: "P1".to_string(),
                description: "2kg beras + 1kg gula".to_string(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_bundle: true,
                is_active: true,
                units: None,
                price_tiers: None,
                bundle_items: Some(vec![
                    UpsertBundleComponentInput {
                        component_product_id: beras.product.id.clone(),
                        qty: 2.0,
                    },
                    UpsertBundleComponentInput {
                        component_product_id: gula.product.id.clone(),
                        qty: 1.0,
                    },
                ]),
            },
        )
        .expect("create bundle");

        assert!(paket.product.is_bundle);
        assert_eq!(paket.product.stock_qty, 0.0);
        assert_eq!(paket.product.buy_price_avg, 2 * 12_000 + 15_000);
        assert_eq!(paket.bundle_items.len(), 2);

        // Reject nested bundle (paket inside another bundle)
        let nested = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("PKT-NEST".to_string()),
                barcode: None,
                name: "Paket Nested".to_string(),
                category_id: None,
                base_unit: "Paket".to_string(),
                buy_price_avg: 0,
                buy_price_last: None,
                sell_price: 100_000,
                stock_qty: 0.0,
                min_stock: 0.0,
                rack_location: String::new(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_bundle: true,
                is_active: true,
                units: None,
                price_tiers: None,
                bundle_items: Some(vec![UpsertBundleComponentInput {
                    component_product_id: paket.product.id.clone(),
                    qty: 1.0,
                }]),
            },
        );
        assert!(matches!(nested, Err(AppError::Validation(_))));

        // Checkout 2 Paket => deducts 4kg beras, 2kg gula; HPP = 2 * 39_000 = 78_000
        let sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: paket.product.id.clone(),
                    unit_name: None,
                    qty: 2.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 170_000,
                    reference: String::new(),
                }],
                customer_id: None,
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
            },
        )
        .expect("bundle checkout");
        assert_eq!(sale.sale.hpp_total, 78_000);
        assert!(
            (products::get_product_detail(&db, &beras.product.id)
                .unwrap()
                .product
                .stock_qty
                - 16.0)
                .abs()
                < 0.001
        );
        assert!(
            (products::get_product_detail(&db, &gula.product.id)
                .unwrap()
                .product
                .stock_qty
                - 8.0)
                .abs()
                < 0.001
        );

        // Ensure SALE_BUNDLE movement recorded
        let movs = inventory::list_stock_movements(
            &db,
            &StockMovementFilter {
                product_id: Some(beras.product.id.clone()),
                movement_type: Some("SALE_BUNDLE".to_string()),
                ..Default::default()
            },
        )
        .expect("bundle movement");
        assert_eq!(movs.total, 1);

        // Return 1 Paket with restock => beras 16 -> 18, gula 8 -> 9
        sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: sale.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: sale.items[0].id.clone(),
                    qty: 1.0,
                    restock: true,
                }],
                refund_method: "CASH".to_string(),
                reason: "Kelebihan beli".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("return bundle");
        assert!(
            (products::get_product_detail(&db, &beras.product.id)
                .unwrap()
                .product
                .stock_qty
                - 18.0)
                .abs()
                < 0.001
        );

        // Void remaining 1 Paket => beras 18 -> 20, gula 9 -> 10
        sales::void_sale(
            &db,
            &owner,
            &sale.sale.id,
            &VoidSaleRequest {
                reason: "Batal pesan".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("void bundle");
        assert!(
            (products::get_product_detail(&db, &beras.product.id)
                .unwrap()
                .product
                .stock_qty
                - 20.0)
                .abs()
                < 0.001
        );
        assert!(
            (products::get_product_detail(&db, &gula.product.id)
                .unwrap()
                .product
                .stock_qty
                - 10.0)
                .abs()
                < 0.001
        );
    }

    #[test]
    fn test_loyalty_earn_redeem_and_void_reversal() {
        let (db, owner) = setup_owner_db();
        store::update_loyalty_settings(
            &db,
            &owner,
            &LoyaltySettings {
                enabled: true,
                earn_per_rp: 10_000,
                point_value_rp: 500,
            },
        )
        .expect("set loyalty");

        let cust = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("MBR-1".to_string()),
                name: "Member Setia".to_string(),
                phone: "08123".to_string(),
                address: String::new(),
                notes: String::new(),
                credit_limit: 0,
                is_active: true,
            },
        )
        .expect("customer");

        let item = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("LOY-1".to_string()),
                barcode: None,
                name: "Minyak Kemasan 2L".to_string(),
                category_id: None,
                base_unit: "Pouch".to_string(),
                buy_price_avg: 30_000,
                buy_price_last: None,
                sell_price: 50_000,
                stock_qty: 20.0,
                min_stock: 2.0,
                rack_location: "B1".to_string(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_bundle: false,
                is_active: true,
                units: None,
                price_tiers: None,
                bundle_items: None,
            },
        )
        .expect("item");

        // Sale 1: Rp 50.000 => earns 5 points
        let s1 = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: item.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 50_000,
                    reference: String::new(),
                }],
                customer_id: Some(cust.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
            },
        )
        .expect("sale 1");
        assert_eq!(s1.sale.points_earned, 5);
        assert_eq!(store::get_customer(&db, &cust.id).unwrap().points, 5);

        // Sale 2: redeem 4 points (4 * 500 = Rp 2.000 discount) -> grand_total 48.000 -> earns 4 points -> final balance 5 - 4 + 4 = 5
        let s2 = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: item.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 48_000,
                    reference: String::new(),
                }],
                customer_id: Some(cust.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: Some(4),
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
            },
        )
        .expect("sale 2");
        assert_eq!(s2.sale.points_redeemed, 4);
        assert_eq!(s2.sale.points_discount_amount, 2_000);
        assert_eq!(s2.sale.grand_total, 48_000);
        assert_eq!(s2.sale.points_earned, 4);
        assert_eq!(store::get_customer(&db, &cust.id).unwrap().points, 5);

        // Void sale 2 => balance stays 5 (refund 4, clawback 4)
        sales::void_sale(
            &db,
            &owner,
            &s2.sale.id,
            &VoidSaleRequest {
                reason: "Salah input".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("void s2");
        assert_eq!(store::get_customer(&db, &cust.id).unwrap().points, 5);

        // Void sale 1 => balance returns to 0
        sales::void_sale(
            &db,
            &owner,
            &s1.sale.id,
            &VoidSaleRequest {
                reason: "Batal".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("void s1");
        assert_eq!(store::get_customer(&db, &cust.id).unwrap().points, 0);

        let txns = store::list_point_transactions(&db, &cust.id, 20).expect("point txns");
        assert_eq!(txns.len(), 5);
    }

    #[test]
    fn test_fuzzy_typo_search_fallback() {
        let (db, owner) = setup_owner_db();
        auth::seed_demo_data(&db, &owner).expect("seed");

        // Exact FTS5 search must have fuzzy_matched == false
        let exact = products::list_products(
            &db,
            &ProductFilter {
                search: Some("pupuk".to_string()),
                ..Default::default()
            },
        )
        .expect("exact search");
        assert!(exact.total >= 1);
        assert!(!exact.fuzzy_matched);

        // Typo "pupk" -> Pupuk
        let fuzzy1 = products::list_products(
            &db,
            &ProductFilter {
                search: Some("pupk".to_string()),
                ..Default::default()
            },
        )
        .expect("fuzzy pupk");
        assert!(fuzzy1.fuzzy_matched);
        assert!(fuzzy1
            .items
            .iter()
            .any(|p| p.product.name.contains("Pupuk")));

        // Typo "minyk" -> Minyak
        let fuzzy2 = products::list_products(
            &db,
            &ProductFilter {
                search: Some("minyk".to_string()),
                ..Default::default()
            },
        )
        .expect("fuzzy minyk");
        assert!(fuzzy2.fuzzy_matched);
        assert!(fuzzy2
            .items
            .iter()
            .any(|p| p.product.name.contains("Minyak")));
    }

    #[test]
    fn test_reorder_suggestions_and_db_diagnostics() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Database::open_at_dir(dir.path()).expect("open file db");
        let owner = auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "Toko Diag".to_string(),
                tagline: String::new(),
                address: String::new(),
                phone: String::new(),
                owner_name: "Bos".to_string(),
                owner_username: "bos".to_string(),
                owner_password: "password123".to_string(),
                owner_pin: Some("123456".to_string()),
                seed_demo: true,
            },
        )
        .expect("onboard")
        .context;

        let sup = store::create_supplier(
            &db,
            &owner,
            &UpsertSupplierRequest {
                code: Some("SUP-PREF".to_string()),
                name: "CV Utama".to_string(),
                contact_person: "Pak Ali".to_string(),
                phone: "081299990000".to_string(),
                address: String::new(),
                notes: String::new(),
                is_active: true,
            },
        )
        .expect("sup");

        // Record a purchase for one low-stock item (Telur) so it groups under CV Utama
        let telur = products::list_products(
            &db,
            &ProductFilter {
                search: Some("Telur".to_string()),
                ..Default::default()
            },
        )
        .expect("find telur")
        .items
        .into_iter()
        .next()
        .expect("telur exists");

        inventory::create_purchase(
            &db,
            &owner,
            &CreatePurchaseRequest {
                supplier_id: Some(sup.id.clone()),
                invoice_ref: "SJ-PO".to_string(),
                hpp_method: Some(HppMethod::Last),
                payment_method: "CASH".to_string(),
                discount_amount: 0,
                tax_amount: 0,
                paid_amount: None,
                due_date: None,
                notes: String::new(),
                items: vec![PurchaseItemInput {
                    product_id: telur.product.id.clone(),
                    unit_name: None,
                    qty: 1.0, // stays below min_stock (15.5 <= 20)
                    unit_cost: 26_000,
                    expired_date: None,
                }],
            },
        )
        .expect("po");

        let groups = reports::reorder_suggestions(&db).expect("reorder suggestions");
        assert!(!groups.is_empty());
        let cv_group = groups
            .iter()
            .find(|g| g.supplier_id.as_deref() == Some(sup.id.as_str()))
            .expect("CV Utama group");
        assert_eq!(cv_group.items[0].sku, "TLR-001");
        assert!((cv_group.items[0].suggested_qty - 25.0).abs() < 0.001); // ceil(20*2 - 15.5) = 25

        let diag = db::optimize_database(&db).expect("optimize db");
        assert_eq!(diag.integrity_status.to_lowercase(), "ok");
        assert_eq!(diag.schema_version, 4);
        assert_eq!(diag.journal_mode.to_lowercase(), "wal");
        assert!(diag.index_count >= 25);
        assert!(diag.size_after_bytes > 0);
        assert!(diag
            .table_counts
            .iter()
            .any(|t| t.table == "products" && t.rows == 24));
    }
}

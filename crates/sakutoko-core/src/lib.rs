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
        assert_eq!(
            db.schema_version().expect("schema version"),
            db::LATEST_SCHEMA_VERSION
        );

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
                        bank_account_id: None,
                    },
                    CheckoutPaymentInput {
                        method: PaymentMethod::Debt,
                        amount: 50_000,
                        reference: String::new(),
                        bank_account_id: None,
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
                supervisor_pin: None,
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
                    bank_account_id: None,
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
                supervisor_pin: None,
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
        assert!(
            dash.net_profit > 0,
            "Demo data must produce positive net_profit, got {}",
            dash.net_profit
        );

        let pl = reports::profit_loss_report(&db, &ReportFilter::default()).expect("pl");
        assert!(pl.net_sales > 0);
        assert!(pl.operating_expenses > 0);
        assert!(
            pl.net_profit > 0,
            "Demo P&L must produce positive net_profit, got {}",
            pl.net_profit
        );

        let today = db::today_ymd();
        let dash_today = reports::dashboard_summary(
            &db,
            &ReportFilter {
                date_from: Some(today.clone()),
                date_to: Some(today),
                ..Default::default()
            },
        )
        .expect("dashboard today");
        assert!(
            dash_today.net_profit > 0,
            "Demo data today must produce positive net_profit, got {}",
            dash_today.net_profit
        );

        let inv = reports::inventory_valuation_report(&db).expect("inv val");
        assert!(inv.total_cost_value > 0);

        let debts = reports::debt_summary_report(&db).expect("debts");
        assert_eq!(debts.customer_debt_total, 1_275_000);
        assert_eq!(debts.customer_debt_total, dash.customer_debt_total);
        assert_eq!(debts.supplier_debt_total, 700_000);
        assert_eq!(debts.supplier_debt_total, dash.supplier_debt_total);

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

            let hold_plan =
                plan("SELECT id FROM sales WHERE status = 'HOLD' ORDER BY created_at DESC");
            assert!(
                (hold_plan.contains("idx_sales_held")
                    || hold_plan.contains("idx_sales_status_created"))
                    && !hold_plan.contains("TEMP B-TREE"),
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
                    bank_account_id: None,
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
                supervisor_pin: None,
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
                    bank_account_id: None,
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
                supervisor_pin: None,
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
                    bank_account_id: None,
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
                supervisor_pin: None,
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
        assert_eq!(diag.schema_version, db::LATEST_SCHEMA_VERSION);
        assert_eq!(diag.journal_mode.to_lowercase(), "wal");
        assert!(diag.index_count >= 25);
        assert!(diag.size_after_bytes > 0);
        assert!(diag
            .table_counts
            .iter()
            .any(|t| t.table == "products" && t.rows == 24));
    }

    #[test]
    fn test_business_logic_edge_cases_and_integrity() {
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
        .expect("loyalty");

        let cust1 = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("EDGE-C1".to_string()),
                name: "Pelanggan Uji 1".to_string(),
                phone: "08111".to_string(),
                address: String::new(),
                notes: String::new(),
                credit_limit: 500_000,
                is_active: true,
            },
        )
        .expect("c1");
        let cust2 = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("EDGE-C2".to_string()),
                name: "Pelanggan Uji 2".to_string(),
                phone: "08222".to_string(),
                address: String::new(),
                notes: String::new(),
                credit_limit: 500_000,
                is_active: true,
            },
        )
        .expect("c2");

        let prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("EDGE-P1".to_string()),
                barcode: Some("8997777000011".to_string()),
                name: "Barang Uji Edge".to_string(),
                category_id: None,
                base_unit: "Pcs".to_string(),
                buy_price_avg: 6_000,
                buy_price_last: Some(6_000),
                sell_price: 10_000,
                stock_qty: 100.0,
                min_stock: 5.0,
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
        .expect("prod");

        let bundle = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("EDGE-BND".to_string()),
                barcode: None,
                name: "Paket Edge".to_string(),
                category_id: None,
                base_unit: "Paket".to_string(),
                buy_price_avg: 0,
                buy_price_last: None,
                sell_price: 19_000,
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
                    component_product_id: prod.product.id.clone(),
                    qty: 2.0,
                }]),
            },
        )
        .expect("bundle");

        // 1. Bundle cannot be directly purchased, manually adjusted, or opnamed
        assert!(inventory::adjust_stock(
            &db,
            &owner,
            &ManualStockAdjustRequest {
                product_id: bundle.product.id.clone(),
                qty_delta: 5.0,
                notes: "Tes".to_string(),
                unit_cost: None,
            }
        )
        .is_err());
        assert!(inventory::create_purchase(
            &db,
            &owner,
            &CreatePurchaseRequest {
                supplier_id: None,
                invoice_ref: String::new(),
                hpp_method: None,
                payment_method: "CASH".to_string(),
                discount_amount: 0,
                tax_amount: 0,
                paid_amount: None,
                due_date: None,
                notes: String::new(),
                items: vec![PurchaseItemInput {
                    product_id: bundle.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_cost: 12_000,
                    expired_date: None,
                }],
            }
        )
        .is_err());
        let opn = inventory::create_opname(
            &db,
            &owner,
            &CreateOpnameRequest {
                title: "Opname Edge".to_string(),
                notes: String::new(),
            },
        )
        .expect("opn");
        assert!(inventory::upsert_opname_count(
            &db,
            &owner,
            &opn.opname.id,
            &UpsertOpnameCountRequest {
                product_id: bundle.product.id.clone(),
                counted_qty: 1.0,
                notes: String::new(),
            }
        )
        .is_err());

        // 2. Non-cash / debt overpayment must be rejected
        let overpay_err = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 2.0, // 20_000
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Debt,
                    amount: 25_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(cust1.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        );
        assert!(matches!(overpay_err, Err(AppError::Validation(_))));

        // 3. Cash checkout with change (tendered 100k for 60k) -> dashboard payment_breakdown reports net 60k
        let cash_sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 6.0, // 60_000 -> earns 6 points
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 100_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(cust1.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("cash sale");
        assert_eq!(cash_sale.sale.change_amount, 40_000);
        assert_eq!(cash_sale.sale.paid_total, 60_000);

        let dash = reports::dashboard_summary(&db, &ReportFilter::default()).expect("dash");
        let cash_row = dash
            .payment_breakdown
            .iter()
            .find(|p| p.method == "CASH")
            .expect("cash breakdown");
        assert_eq!(cash_row.amount, 60_000);

        // 4. Duplicate sale_item_id over-return rejected & DEBT_REDUCE on non-debt sale rejected
        let dup_ret = sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: cash_sale.sale.id.clone(),
                items: vec![
                    SaleReturnItemInput {
                        sale_item_id: cash_sale.items[0].id.clone(),
                        qty: 4.0,
                        restock: true,
                    },
                    SaleReturnItemInput {
                        sale_item_id: cash_sale.items[0].id.clone(),
                        qty: 4.0,
                        restock: true,
                    },
                ],
                refund_method: "CASH".to_string(),
                reason: "Duplikat item".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        );
        assert!(matches!(dup_ret, Err(AppError::Validation(_))));

        let bad_debt_ret = sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: cash_sale.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: cash_sale.items[0].id.clone(),
                    qty: 1.0,
                    restock: true,
                }],
                refund_method: "DEBT_REDUCE".to_string(),
                reason: "Tidak ada kasbon".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        );
        assert!(matches!(bad_debt_ret, Err(AppError::Validation(_))));

        // 5. Loyalty over-redemption caps to useful points (doesn't burn excess points)
        // Customer has 6 points (= Rp 3.000). Buy 1 item @ 10.000 with Rp 9.000 cart discount -> Rp 1.000 left -> only 2 points needed!
        let pts_sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![],
                customer_id: Some(cust1.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 9_000.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: Some(6),
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("pts capped");
        assert_eq!(pts_sale.sale.points_redeemed, 2);
        assert_eq!(pts_sale.sale.points_discount_amount, 1_000);
        assert_eq!(pts_sale.sale.grand_total, 0);
        assert_eq!(store::get_customer(&db, &cust1.id).unwrap().points, 4);

        // 6. Debt payment ownership check & FIFO lump-sum allocation
        let d1 = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 3.0, // 30_000
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Debt,
                    amount: 30_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(cust1.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: Some("2027-01-05".to_string()),
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("d1");
        let d2 = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 5.0, // 50_000
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Debt,
                    amount: 50_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(cust1.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: Some("2027-01-10".to_string()),
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("d2");

        // Wrong customer for sale_id rejected
        assert!(inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "CUSTOMER".to_string(),
                party_id: cust2.id.clone(),
                sale_id: Some(d1.sale.id.clone()),
                purchase_id: None,
                method: "CASH".to_string(),
                amount: 10_000,
                notes: String::new(),
            }
        )
        .is_err());

        // Overpaying a single invoice rejected
        assert!(inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "CUSTOMER".to_string(),
                party_id: cust1.id.clone(),
                sale_id: Some(d1.sale.id.clone()),
                purchase_id: None,
                method: "CASH".to_string(),
                amount: 35_000,
                notes: String::new(),
            }
        )
        .is_err());

        // Lump-sum payment of 45_000 settles d1 (30_000 -> 0) and reduces d2 (50_000 -> 35_000)
        inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "CUSTOMER".to_string(),
                party_id: cust1.id.clone(),
                sale_id: None,
                purchase_id: None,
                method: "TRANSFER".to_string(),
                amount: 45_000,
                notes: "Bayar gabungan".to_string(),
            },
        )
        .expect("lump sum");
        assert_eq!(
            store::get_customer(&db, &cust1.id).unwrap().total_debt,
            35_000
        );
        assert_eq!(
            sales::get_sale_detail(&db, &d1.sale.id)
                .unwrap()
                .sale
                .debt_amount,
            0
        );
        assert_eq!(
            sales::get_sale_detail(&db, &d2.sale.id)
                .unwrap()
                .sale
                .debt_amount,
            35_000
        );

        // 7. Pairing code RFC3339 timezone/fractional-second expiry comparison
        let future_offset = (chrono::Utc::now() + chrono::Duration::minutes(5))
            .format("%Y-%m-%dT%H:%M:%S.500+00:00")
            .to_string();
        auth::create_pairing_code_record(
            &db,
            "hmac-tz-valid",
            UserRole::Cashier,
            &["mobile_pos".to_string()],
            &owner.user_id,
            &future_offset,
        )
        .expect("create tz pairing");
        let dev = auth::consume_pairing_code_and_register_device(
            &db,
            "hmac-tz-valid",
            "HP TZ",
            "tok-tz-1",
            "192.168.1.99",
            "Safari",
        )
        .expect("consume tz pairing");
        assert_eq!(dev.device_name, "HP TZ");

        let past_ts = (chrono::Utc::now() - chrono::Duration::seconds(10))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();
        auth::create_pairing_code_record(
            &db,
            "hmac-expired",
            UserRole::Cashier,
            &["mobile_pos".to_string()],
            &owner.user_id,
            &past_ts,
        )
        .expect("create expired");
        assert!(auth::consume_pairing_code_and_register_device(
            &db,
            "hmac-expired",
            "HP Exp",
            "tok-exp-1",
            "192.168.1.100",
            "Safari",
        )
        .is_err());

        // 8. Partial return followed by VOID must NOT subtract returned_hpp from other valid sales
        let to_void = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 5.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 50_000,
                    reference: String::new(),
                    bank_account_id: None,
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
                supervisor_pin: None,
            },
        )
        .expect("to_void");
        let pl_before =
            reports::profit_loss_report(&db, &ReportFilter::default()).expect("pl before");
        sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: to_void.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: to_void.items[0].id.clone(),
                    qty: 2.0,
                    restock: true,
                }],
                refund_method: "CASH".to_string(),
                reason: "Sebagian rusak".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("partial ret");
        sales::void_sale(
            &db,
            &owner,
            &to_void.sale.id,
            &VoidSaleRequest {
                reason: "Batal total".to_string(),
                supervisor_pin: "123456".to_string(),
            },
        )
        .expect("void after ret");
        let pl_after =
            reports::profit_loss_report(&db, &ReportFilter::default()).expect("pl after");
        // HPP of to_void was 5 * 6000 = 30_000; after voiding it completely, HPP must decrease by exactly 30_000 (not 30_000 + 12_000!)
        assert_eq!(pl_before.hpp_total - pl_after.hpp_total, 30_000);
    }

    #[test]
    fn test_scale_performance_and_explain_query_plans_2500_products_1200_sales() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::Instant;

        static TRACE_QUERY_COUNT: AtomicUsize = AtomicUsize::new(0);
        fn count_sql(_: &str) {
            TRACE_QUERY_COUNT.fetch_add(1, Ordering::Relaxed);
        }

        let (db, owner) = setup_owner_db();
        let now = db::now_iso();

        // Bulk-seed 10 categories, 5 suppliers, 50 customers, 2,500 products (+ units & tiers),
        // 1,200 completed sales (+ 3,600 sale_items + payments), 40 held sales, 100 purchases.
        db.with_tx(|tx| {
            let mut cat_ids = Vec::new();
            for c in 0..10 {
                let cid = format!("cat-{c:02}");
                tx.execute(
                    "INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 1, ?4, ?4)",
                    params![cid, format!("Kategori {c}"), c, now],
                )?;
                cat_ids.push(cid);
            }

            let mut sup_ids = Vec::new();
            for s in 0..5 {
                let sid = format!("sup-{s:02}");
                tx.execute(
                    "INSERT INTO suppliers (id, code, name, phone, is_active, created_at, updated_at)
                     VALUES (?1, ?2, ?3, '0812000', 1, ?4, ?4)",
                    params![sid, format!("SUP-{s:03}"), format!("Suplier Utama {s}"), now],
                )?;
                sup_ids.push(sid);
            }

            let mut cust_ids = Vec::new();
            for c in 0..50 {
                let cid = format!("cust-{c:03}");
                tx.execute(
                    "INSERT INTO customers (id, code, name, credit_limit, total_debt, is_active, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 5000000, 0, 1, ?4, ?4)",
                    params![cid, format!("PLG-{c:03}"), format!("Pelanggan {c}"), now],
                )?;
                cust_ids.push(cid);
            }

            for i in 0..2500 {
                let pid = format!("p-{i:05}");
                let sku = format!("SKU-{i:05}");
                let bc = format!("8991234{:06}", i);
                let cat = &cat_ids[i % cat_ids.len()];
                let stock = if i < 200 { 2.0 } else { 80.0 };
                let min_stock = 10.0;
                let created = format!("2026-12-{:02}T{:02}:{:02}:{:02}Z", (i % 28) + 1, (i % 24), (i % 60), (i % 60));
                tx.execute(
                    "INSERT INTO products (
                        id, sku, barcode, name, category_id, base_unit,
                        buy_price_avg, buy_price_last, sell_price, stock_qty, min_stock,
                        rack_location, description, is_bundle, is_active, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, 'Pcs', 8000, 8000, ?6, ?7, ?8, 'A1', 'Produk uji skala besar', 0, 1, ?9, ?9)",
                    params![
                        pid,
                        sku,
                        bc,
                        format!("Beras Sembako Produk {i}"),
                        cat,
                        10_000 + (i as i64 % 50) * 500,
                        stock,
                        min_stock,
                        created,
                    ],
                )?;
                if i % 3 == 0 {
                    tx.execute(
                        "INSERT INTO product_units (id, product_id, unit_name, conversion_factor, barcode, sell_price, is_default)
                         VALUES (?1, ?2, 'Dus', 12.0, ?3, 115000, 0)",
                        params![format!("u-{i:05}"), pid, format!("8999999{:06}", i)],
                    )?;
                }
                if i % 5 == 0 {
                    tx.execute(
                        "INSERT INTO price_tiers (id, product_id, unit_name, min_qty, price, label)
                         VALUES (?1, ?2, NULL, 10.0, 9500, 'Grosir')",
                        params![format!("t-{i:05}"), pid],
                    )?;
                }
            }

            // 100 purchases linking low-stock items to suppliers
            for p in 0..100 {
                let poid = format!("po-{p:04}");
                let sup = &sup_ids[p % sup_ids.len()];
                let created = format!("2026-12-{:02}T09:00:00Z", (p % 28) + 1);
                tx.execute(
                    "INSERT INTO purchases (
                        id, purchase_no, supplier_id, supplier_name, user_id, user_name,
                        status, hpp_method, payment_method, subtotal, grand_total, paid_amount, debt_amount, created_at
                    ) VALUES (?1, ?2, ?3, 'Suplier', ?4, ?5, 'RECEIVED', 'AVERAGE', 'CASH', 100000, 100000, 100000, 0, ?6)",
                    params![poid, format!("PO-PERF-{p:04}"), sup, owner.user_id, owner.full_name, created],
                )?;
                for j in 0..2 {
                    let prod_idx = (p * 2 + j) % 200;
                    tx.execute(
                        "INSERT INTO purchase_items (
                            id, purchase_id, product_id, product_name, unit_name, conversion_factor,
                            qty, base_qty, unit_cost, base_unit_cost, line_total
                        ) VALUES (?1, ?2, ?3, 'Item', 'Pcs', 1.0, 10.0, 10.0, 8000, 8000, 80000)",
                        params![format!("pi-{p:04}-{j}"), poid, format!("p-{prod_idx:05}")],
                    )?;
                }
            }

            // 1,200 completed sales with 3 items each
            for s in 0..1200 {
                let sid = format!("sale-{s:05}");
                let inv = format!("INV-PERF-{s:05}");
                let created = format!(
                    "2026-12-{:02}T{:02}:{:02}:00Z",
                    (s % 28) + 1,
                    8 + (s % 12),
                    s % 60
                );
                let cust = if s % 5 == 0 {
                    Some(cust_ids[s % cust_ids.len()].as_str())
                } else {
                    None
                };
                let debt = if cust.is_some() && s % 10 == 0 { 30_000 } else { 0 };
                let paid = 30_000 - debt;
                tx.execute(
                    "INSERT INTO sales (
                        id, invoice_no, user_id, user_name, customer_id, customer_name,
                        status, subtotal, grand_total, hpp_total, paid_total, debt_amount,
                        change_amount, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, 'Pelanggan', 'COMPLETED', 30000, 30000, 24000, ?6, ?7, 0, ?8, ?8)",
                    params![sid, inv, owner.user_id, owner.full_name, cust, paid, debt, created],
                )?;
                for j in 0..3 {
                    let pidx = (s * 3 + j) % 1000;
                    tx.execute(
                        "INSERT INTO sale_items (
                            id, sale_id, product_id, product_sku, product_name, unit_name,
                            conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                            discount_amount, line_total
                        ) VALUES (?1, ?2, ?3, ?4, ?5, 'Pcs', 1.0, 1.0, 1.0, 10000, 8000, 0, 10000)",
                        params![
                            format!("si-{s:05}-{j}"),
                            sid,
                            format!("p-{pidx:05}"),
                            format!("SKU-{pidx:05}"),
                            format!("Beras Sembako Produk {pidx}"),
                        ],
                    )?;
                }
                let method = if debt > 0 { "DEBT" } else if s % 2 == 0 { "CASH" } else { "QRIS" };
                tx.execute(
                    "INSERT INTO sale_payments (id, sale_id, method, amount, reference, created_at)
                     VALUES (?1, ?2, ?3, 30000, '', ?4)",
                    params![format!("sp-{s:05}"), sid, method, created],
                )?;
            }

            // 40 held sales with 3 items each
            for h in 0..40 {
                let hid = format!("hold-{h:04}");
                tx.execute(
                    "INSERT INTO sales (
                        id, invoice_no, user_id, user_name, customer_name, status,
                        subtotal, grand_total, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, 'Pelanggan Umum', 'HOLD', 30000, 30000, ?5, ?5)",
                    params![hid, format!("HOLD-PERF-{h:04}"), owner.user_id, owner.full_name, now],
                )?;
                for j in 0..3 {
                    let pidx = (h * 3 + j) % 500;
                    tx.execute(
                        "INSERT INTO sale_items (
                            id, sale_id, product_id, product_sku, product_name, unit_name,
                            conversion_factor, qty, base_qty, unit_price, unit_cost_snapshot,
                            discount_amount, line_total
                        ) VALUES (?1, ?2, ?3, ?4, ?5, 'Pcs', 1.0, 1.0, 1.0, 10000, 8000, 0, 10000)",
                        params![
                            format!("hsi-{h:04}-{j}"),
                            hid,
                            format!("p-{pidx:05}"),
                            format!("SKU-{pidx:05}"),
                            format!("Beras Sembako Produk {pidx}"),
                        ],
                    )?;
                }
            }

            // Seed stock movements, paired device & pairing code for EXPLAIN plans
            for m in 0..200 {
                tx.execute(
                    "INSERT INTO stock_movements (product_id, movement_type, qty_before, qty_delta, qty_after, unit_cost, created_at)
                     VALUES (?1, 'SALE', 80, -1, 79, 8000, ?2)",
                    params![format!("p-{:05}", m % 20), format!("2026-12-{:02}T10:00:00Z", (m % 28) + 1)],
                )?;
            }
            tx.execute(
                "INSERT INTO paired_devices (id, device_name, token_hash, role, permissions_json, approved)
                 VALUES ('dev-1', 'HP 1', 'hash-active-1', 'CASHIER', '[\"mobile_pos\"]', 1)",
                [],
            )?;
            tx.execute(
                "INSERT INTO pairing_codes (id, code_hmac, role, permissions_json, expires_at)
                 VALUES ('pc-1', 'hmac-active-1', 'CASHIER', '[\"mobile_pos\"]', '2099-01-01T00:00:00Z')",
                [],
            )?;

            tx.execute_batch("ANALYZE;")?;
            Ok(())
        })
        .expect("bulk seed");

        // 1. Verify EXPLAIN QUERY PLAN for every hot index (zero full scans / zero temp B-tree where indexed)
        db.with_conn(|conn| {
            let plan = |sql: &str| -> String {
                let mut stmt = conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                    .expect("prepare eqp");
                stmt.query_map([], |r| r.get::<_, String>(3))
                    .expect("map eqp")
                    .map(|r| r.unwrap_or_default())
                    .collect::<Vec<_>>()
                    .join(" | ")
            };

            let p_newest = plan(
                "SELECT p.*, c.name FROM products p LEFT JOIN categories c ON c.id = p.category_id
                 WHERE p.is_active = 1 ORDER BY p.created_at DESC, p.id DESC LIMIT 50",
            );
            assert!(
                p_newest.contains("idx_products_active_created") && !p_newest.contains("TEMP B-TREE"),
                "Unexpected newest products plan: {p_newest}"
            );

            let p_cat = plan(
                "SELECT p.*, c.name FROM products p LEFT JOIN categories c ON c.id = p.category_id
                 WHERE p.is_active = 1 AND p.category_id = 'cat-01' ORDER BY p.created_at DESC, p.id DESC LIMIT 50",
            );
            assert!(
                p_cat.contains("idx_products_category_active_created") && !p_cat.contains("TEMP B-TREE"),
                "Unexpected category products plan: {p_cat}"
            );

            let p_low = plan(
                "SELECT id FROM products INDEXED BY idx_products_low_stock_nonbundle
                 WHERE is_active = 1 AND is_bundle = 0 AND stock_qty <= min_stock",
            );
            assert!(
                p_low.contains("idx_products_low_stock_nonbundle"),
                "Unexpected low stock nonbundle plan: {p_low}"
            );

            let p_unit_bc = plan(
                "SELECT pu.product_id, pu.id FROM product_units pu
                 JOIN products p ON p.id = pu.product_id
                 WHERE p.is_active = 1 AND pu.barcode IS NOT NULL AND pu.barcode != '' AND pu.barcode = '8999999000003'",
            );
            assert!(
                p_unit_bc.contains("idx_product_units_barcode"),
                "Unexpected product_units barcode plan: {p_unit_bc}"
            );

            let p_sku_up = plan("SELECT id FROM products WHERE UPPER(sku) = UPPER('SKU-00010')");
            assert!(
                p_sku_up.contains("idx_products_sku_upper"),
                "Unexpected SKU upper plan: {p_sku_up}"
            );

            let s_range = plan(
                "SELECT COUNT(*) FROM sales
                 WHERE status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
                   AND created_at >= '2026-12-01' AND created_at < '2027-01-01'",
            );
            assert!(
                s_range.contains("idx_sales_status_created"),
                "Unexpected sales status+date range plan: {s_range}"
            );

            let s_debt = plan(
                "SELECT id, debt_amount FROM sales
                 WHERE customer_id = 'cust-000' AND status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0",
            );
            assert!(
                s_debt.contains("idx_sales_customer_debt"),
                "Unexpected sales customer debt plan: {s_debt}"
            );

            let sri_plan = plan("SELECT * FROM sale_return_items WHERE return_id = 'ret-1'");
            assert!(
                sri_plan.contains("idx_sale_return_items_return"),
                "Unexpected sale_return_items plan: {sri_plan}"
            );

            let sm_plan = plan(
                "SELECT id FROM stock_movements WHERE product_id = 'p-00001' ORDER BY created_at DESC, id DESC LIMIT 50",
            );
            assert!(
                sm_plan.contains("idx_stock_movements_product_created_id") && !sm_plan.contains("TEMP B-TREE"),
                "Unexpected stock_movements plan: {sm_plan}"
            );

            let dev_plan = plan(
                "SELECT * FROM paired_devices WHERE token_hash = 'hash-active-1' AND approved = 1 AND revoked_at IS NULL",
            );
            assert!(
                dev_plan.contains("idx_paired_devices_token_active") || dev_plan.contains("sqlite_autoindex_paired_devices"),
                "Unexpected paired_devices plan: {dev_plan}"
            );

            let pc_plan = plan(
                "SELECT id FROM pairing_codes WHERE code_hmac = 'hmac-active-1' AND used_at IS NULL",
            );
            assert!(
                pc_plan.contains("idx_pairing_codes_hmac_unused") || pc_plan.contains("sqlite_autoindex_pairing_codes"),
                "Unexpected pairing_codes plan: {pc_plan}"
            );

            let audit_plan = plan(
                "SELECT id FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 50",
            );
            assert!(
                audit_plan.contains("idx_audit_logs_created_id") && !audit_plan.contains("TEMP B-TREE"),
                "Unexpected audit_logs plan: {audit_plan}"
            );

            Ok(())
        })
        .expect("eqp assertions");

        // 2. Verify N+1 elimination via SQL statement trace counts!
        db.with_conn_mut(|conn| {
            conn.trace(Some(count_sql));
            Ok(())
        })
        .expect("install trace");

        // list_products(page_size=100) must execute O(1) queries (COUNT + page + batch units + batch tiers <= 5), NOT 301!
        TRACE_QUERY_COUNT.store(0, Ordering::Relaxed);
        let t0 = Instant::now();
        let prod_page = products::list_products(
            &db,
            &ProductFilter {
                page: Some(1),
                page_size: Some(100),
                ..Default::default()
            },
        )
        .expect("list 100 products");
        let list_ms = t0.elapsed().as_millis();
        let list_queries = TRACE_QUERY_COUNT.load(Ordering::Relaxed);
        assert_eq!(prod_page.total, 2500);
        assert_eq!(prod_page.items.len(), 100);
        assert!(
            prod_page.items.iter().any(|d| !d.units.is_empty()),
            "batched units should be hydrated"
        );
        assert!(
            prod_page.items.iter().any(|d| !d.price_tiers.is_empty()),
            "batched tiers should be hydrated"
        );
        assert!(
            list_queries <= 6,
            "list_products(100) regressed to N+1: executed {list_queries} SQL statements!"
        );
        assert!(list_ms < 500, "list_products(100) too slow: {list_ms}ms");

        // list_held_sales(40 held sales) must execute <= 3 SQL statements (sales + batch items + batch payments), NOT 121!
        TRACE_QUERY_COUNT.store(0, Ordering::Relaxed);
        let t1 = Instant::now();
        let held = sales::list_held_sales(&db).expect("list held");
        let held_ms = t1.elapsed().as_millis();
        let held_queries = TRACE_QUERY_COUNT.load(Ordering::Relaxed);
        assert_eq!(held.len(), 40);
        assert!(held.iter().all(|h| h.items.len() == 3));
        assert!(
            held_queries <= 3,
            "list_held_sales(40) regressed to N+1: executed {held_queries} SQL statements!"
        );
        assert!(held_ms < 300, "list_held_sales(40) too slow: {held_ms}ms");

        // reorder_suggestions(200 low-stock items) must execute 1 SQL statement, NOT 201!
        TRACE_QUERY_COUNT.store(0, Ordering::Relaxed);
        let t2 = Instant::now();
        let reorder = reports::reorder_suggestions(&db).expect("reorder");
        let reorder_ms = t2.elapsed().as_millis();
        let reorder_queries = TRACE_QUERY_COUNT.load(Ordering::Relaxed);
        let total_reorder_items: usize = reorder.iter().map(|g| g.total_items).sum();
        assert_eq!(total_reorder_items, 200);
        assert!(
            reorder_queries <= 2,
            "reorder_suggestions(200) regressed to N+1: executed {reorder_queries} SQL statements!"
        );
        assert!(
            reorder_ms < 400,
            "reorder_suggestions(200) too slow: {reorder_ms}ms"
        );

        // Remove trace hook before timing dashboard, FTS5 search, barcode lookup, P&L
        db.with_conn_mut(|conn| {
            conn.trace(None);
            Ok(())
        })
        .expect("clear trace");

        let t3 = Instant::now();
        let fts = products::list_products(
            &db,
            &ProductFilter {
                search: Some("Beras 123".to_string()),
                page_size: Some(50),
                ..Default::default()
            },
        )
        .expect("fts 2500");
        let fts_ms = t3.elapsed().as_millis();
        assert!(fts.total >= 1);
        assert!(fts_ms < 300, "FTS5 search too slow: {fts_ms}ms");

        let t4 = Instant::now();
        let bc = products::lookup_by_barcode(&db, "8999999000999").expect("unit bc 2500");
        let bc_ms = t4.elapsed().as_millis();
        assert_eq!(bc.product.product.sku, "SKU-00999");
        assert!(bc_ms < 100, "Unit barcode lookup too slow: {bc_ms}ms");

        let t5 = Instant::now();
        let dash = reports::dashboard_summary(
            &db,
            &ReportFilter {
                date_from: Some("2026-12-01".to_string()),
                date_to: Some("2026-12-31".to_string()),
                ..Default::default()
            },
        )
        .expect("dashboard 1200 sales");
        let dash_ms = t5.elapsed().as_millis();
        assert_eq!(dash.active_products, 2500);
        assert_eq!(dash.transactions_count, 1200);
        assert_eq!(dash.low_stock_count, 200);
        assert_eq!(dash.held_orders_count, 40);
        assert!(dash_ms < 800, "dashboard_summary too slow: {dash_ms}ms");

        let t6 = Instant::now();
        let pl = reports::profit_loss_report(
            &db,
            &ReportFilter {
                date_from: Some("2026-12-01".to_string()),
                date_to: Some("2026-12-31".to_string()),
                ..Default::default()
            },
        )
        .expect("pl 1200 sales");
        let pl_ms = t6.elapsed().as_millis();
        assert_eq!(pl.transactions_count, 1200);
        assert!(pl_ms < 500, "profit_loss_report too slow: {pl_ms}ms");
        eprintln!(
            "[scale-perf 2500p/1200s] list_products(100)={list_ms}ms ({list_queries} SQL), list_held(40)={held_ms}ms ({held_queries} SQL), reorder(200)={reorder_ms}ms ({reorder_queries} SQL), fts={fts_ms}ms, barcode={bc_ms}ms, dashboard={dash_ms}ms, pl={pl_ms}ms"
        );
    }

    #[test]
    fn migration_v6_bank_accounts_qris_and_checkout_separation() {
        // 1. Upgrade path test: build a v5 DB first, then run_migrations() to v6
        let v5_conn = rusqlite::Connection::open_in_memory().expect("open mem");
        db::apply_pragmas(&v5_conn, true).expect("pragmas");
        v5_conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                );",
            )
            .expect("schema_migrations");
        let v1_to_v5: &[(i64, &str, &str)] = &[
            (1, "001_init", include_str!("../migrations/001_init.sql")),
            (
                2,
                "002_fts_and_indexes",
                include_str!("../migrations/002_fts_and_indexes.sql"),
            ),
            (
                3,
                "003_wifi_and_extensions",
                include_str!("../migrations/003_wifi_and_extensions.sql"),
            ),
            (
                4,
                "004_rnd_phase2",
                include_str!("../migrations/004_rnd_phase2.sql"),
            ),
            (
                5,
                "005_performance_indexes",
                include_str!("../migrations/005_performance_indexes.sql"),
            ),
        ];
        for (ver, name, sql) in v1_to_v5 {
            v5_conn.execute_batch(sql).expect("apply v1..v5");
            v5_conn
                .execute(
                    "INSERT INTO schema_migrations (version, name) VALUES (?1, ?2)",
                    rusqlite::params![ver, name],
                )
                .expect("record v1..v5");
        }
        db::run_migrations(&v5_conn).expect("upgrade v5 -> latest");
        let upgraded_ver: i64 = v5_conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .expect("max ver");
        assert_eq!(upgraded_ver, db::LATEST_SCHEMA_VERSION);

        // 2. Fresh DB on TempDir for bank accounts, QRIS, checkout, and backup/restore
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open latest db");
        assert_eq!(db.schema_version().unwrap(), db::LATEST_SCHEMA_VERSION);

        let ob = auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "Toko Sumber Makmur".to_string(),
                tagline: "Lengkap & Murah".to_string(),
                address: "Jl. Raya No. 1".to_string(),
                phone: "08123456789".to_string(),
                owner_username: "owner".to_string(),
                owner_name: "Vian Azis".to_string(),
                owner_password: "Password123!".to_string(),
                owner_pin: Some("123456".to_string()),
                seed_demo: false,
            },
        )
        .expect("onboarding");
        let owner = ob.context;

        // Validation rejects empty required bank account fields
        assert!(store::create_bank_account(
            &db,
            &owner,
            &UpsertBankAccountRequest {
                bank_name: "  ".to_string(),
                account_number: "123".to_string(),
                account_holder: "Vian".to_string(),
                notes: String::new(),
                is_default: false,
                is_active: true,
                sort_order: 0,
            }
        )
        .is_err());

        // First active account auto-defaults to is_default = true
        let bca = store::create_bank_account(
            &db,
            &owner,
            &UpsertBankAccountRequest {
                bank_name: "BCA".to_string(),
                account_number: "1234567890".to_string(),
                account_holder: "Toko Sumber Makmur".to_string(),
                notes: "Rekening utama".to_string(),
                is_default: false,
                is_active: true,
                sort_order: 1,
            },
        )
        .expect("create bca");
        assert!(bca.is_default);

        // Second account with is_default = true clears previous default atomically
        let bri = store::create_bank_account(
            &db,
            &owner,
            &UpsertBankAccountRequest {
                bank_name: "BRI".to_string(),
                account_number: "9876543210".to_string(),
                account_holder: "Vian Azis".to_string(),
                notes: String::new(),
                is_default: true,
                is_active: true,
                sort_order: 2,
            },
        )
        .expect("create bri");
        assert!(bri.is_default);
        assert!(!store::get_bank_account(&db, &bca.id).unwrap().is_default);

        // Deactivating default promotes next active account (BCA)
        let bri_inactive = store::update_bank_account(
            &db,
            &owner,
            &bri.id,
            &UpsertBankAccountRequest {
                bank_name: "BRI".to_string(),
                account_number: "9876543210".to_string(),
                account_holder: "Vian Azis".to_string(),
                notes: String::new(),
                is_default: true,
                is_active: false,
                sort_order: 2,
            },
        )
        .expect("deactivate bri");
        assert!(!bri_inactive.is_active);
        assert!(!bri_inactive.is_default);
        assert!(store::get_bank_account(&db, &bca.id).unwrap().is_default);

        // Re-activate BRI and add Mandiri, then delete default BCA -> promotes BRI
        let bri_active = store::update_bank_account(
            &db,
            &owner,
            &bri.id,
            &UpsertBankAccountRequest {
                bank_name: "BRI".to_string(),
                account_number: "9876543210".to_string(),
                account_holder: "Vian Azis".to_string(),
                notes: String::new(),
                is_default: false,
                is_active: true,
                sort_order: 2,
            },
        )
        .expect("reactivate bri");
        assert!(bri_active.is_active);

        // Create product and checkout with Transfer referencing BCA + customer reference
        let prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("SKU-PAY-1".to_string()),
                barcode: None,
                name: "Beras Premium 10kg".to_string(),
                category_id: None,
                base_unit: "Sak".to_string(),
                buy_price_avg: 140_000,
                buy_price_last: Some(140_000),
                sell_price: 172_000,
                stock_qty: 10.0,
                min_stock: 1.0,
                rack_location: String::new(),
                description: String::new(),
                image_path: None,
                thumb_path: None,
                expired_date: None,
                is_active: true,
                is_bundle: false,
                units: None,
                price_tiers: None,
                bundle_items: None,
            },
        )
        .expect("create product");

        // Checkout rejects unknown bank_account_id
        assert!(sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Transfer,
                    amount: 172_000,
                    reference: "Ref-Invalid".to_string(),
                    bank_account_id: Some("missing-id".to_string()),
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
                supervisor_pin: None,
            },
        )
        .is_err());

        // Checkout persists bank_account_id + immutable bank_account_label separately from reference
        let sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Transfer,
                    amount: 172_000,
                    reference: "Budi-TF-9981".to_string(),
                    bank_account_id: Some(bca.id.clone()),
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
                supervisor_pin: None,
            },
        )
        .expect("checkout with bank account");
        assert_eq!(sale.payments.len(), 1);
        assert_eq!(
            sale.payments[0].bank_account_id.as_deref(),
            Some(bca.id.as_str())
        );
        assert_eq!(
            sale.payments[0].bank_account_label,
            "BCA - 1234567890 (a.n. Toko Sumber Makmur)"
        );
        assert_eq!(sale.payments[0].reference, "Budi-TF-9981");

        // Deleting default BCA promotes BRI AND leaves historical sale snapshot intact!
        store::delete_bank_account(&db, &owner, &bca.id).expect("delete bca");
        assert!(store::get_bank_account(&db, &bri.id).unwrap().is_default);
        let reloaded_sale = sales::get_sale_detail(&db, &sale.sale.id).expect("reload sale");
        assert_eq!(
            reloaded_sale.payments[0].bank_account_label,
            "BCA - 1234567890 (a.n. Toko Sumber Makmur)"
        );
        assert_eq!(reloaded_sale.payments[0].reference, "Budi-TF-9981");

        // QRIS image + backup & restore keeps media/qris/ and store_bank_accounts intact
        let img = image::DynamicImage::ImageRgba8(image::ImageBuffer::from_pixel(
            320,
            320,
            image::Rgba([20, 40, 80, 255]),
        ));
        let mut png_bytes = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, image::ImageFormat::Png)
            .expect("encode png");
        let saved_qris =
            media::save_qris_image(db.data_dir(), &png_bytes.into_inner()).expect("save qris");
        let prof =
            store::set_store_qris_image(&db, &owner, &saved_qris.relative_path).expect("set qris");
        assert_eq!(
            prof.qris_image_path.as_deref(),
            Some(saved_qris.relative_path.as_str())
        );

        let bkp = backup::create_backup(&db, None, "Test QRIS & Bank", false).expect("backup");
        let bkp_path = std::path::PathBuf::from(&bkp.file_path);
        let manifest = backup::verify_backup(&bkp_path).expect("verify backup");
        assert!(manifest
            .files
            .keys()
            .any(|k| k == &format!("media/{}", saved_qris.relative_path)));
        assert_eq!(manifest.row_counts.get("store_bank_accounts"), Some(&1));

        // Clear QRIS then restore backup -> QRIS image file & DB path restored!
        let cleared = store::clear_store_qris_image(&db, &owner).expect("clear qris");
        assert!(cleared.qris_image_path.is_none());
        let _ = media::delete_orphan_media(&db).expect("orphan cleanup after clear");
        assert!(media::read_media_bytes(db.data_dir(), &saved_qris.relative_path).is_err());

        backup::restore_backup(&db, &bkp_path).expect("restore backup");
        assert_eq!(
            store::get_store_profile(&db)
                .unwrap()
                .qris_image_path
                .as_deref(),
            Some(saved_qris.relative_path.as_str())
        );
        assert!(media::read_media_bytes(db.data_dir(), &saved_qris.relative_path).is_ok());

        // Display payment info returns non-sensitive public store + QRIS + active banks only
        let disp = store::get_display_payment_info(&db).expect("display payment info");
        assert_eq!(disp.store_name, "Toko Sumber Makmur");
        assert_eq!(
            disp.qris_image_path.as_deref(),
            Some(saved_qris.relative_path.as_str())
        );
        assert_eq!(disp.bank_accounts.len(), 1);
        assert_eq!(disp.bank_accounts[0].bank_name, "BRI");
    }

    #[test]
    fn test_kasbon_reconciliation_dashboard_and_debt_report() {
        let (db, owner) = setup_owner_db();

        // Seed opening balance customer (not tied to any sales row) + customer with tied sales debt
        let cust_open = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("KB-OPEN".to_string()),
                name: "RM Sederhana Opening".to_string(),
                phone: "08111".to_string(),
                address: String::new(),
                notes: String::new(),
                credit_limit: 2_000_000,
                is_active: true,
            },
        )
        .expect("cust open");
        let cust_mixed = store::create_customer(
            &db,
            &owner,
            &UpsertCustomerRequest {
                code: Some("KB-MIX".to_string()),
                name: "Warung Campuran".to_string(),
                phone: "08222".to_string(),
                address: String::new(),
                notes: String::new(),
                credit_limit: 2_000_000,
                is_active: true,
            },
        )
        .expect("cust mixed");

        // Set opening balances directly (simulating migrated / seeded opening balances)
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE customers SET total_debt = 825000 WHERE id = ?1",
                params![cust_open.id],
            )?;
            conn.execute(
                "UPDATE customers SET total_debt = 200000 WHERE id = ?1",
                params![cust_mixed.id],
            )?;
            Ok(())
        })
        .expect("set opening debts");

        let prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("KB-P1".to_string()),
                barcode: None,
                name: "Beras 5kg".to_string(),
                category_id: None,
                base_unit: "Zak".to_string(),
                buy_price_avg: 60_000,
                buy_price_last: Some(60_000),
                sell_price: 75_000,
                stock_qty: 20.0,
                min_stock: 2.0,
                rack_location: String::new(),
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
        .expect("prod");

        // Add tied sales kasbon of Rp 150.000 to cust_mixed (so cust_mixed total = 350.000)
        sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 2.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Debt,
                    amount: 150_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(cust_mixed.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: Some("2027-02-01".to_string()),
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("checkout kasbon");

        let dash = reports::dashboard_summary(&db, &ReportFilter::default()).expect("dash");
        let debt_rep = reports::debt_summary_report(&db).expect("debt report");
        assert_eq!(dash.customer_debt_total, 825_000 + 200_000 + 150_000);
        assert_eq!(dash.customer_debt_total, debt_rep.customer_debt_total);
        let row_sum: i64 = debt_rep.customer_rows.iter().map(|r| r.debt_amount).sum();
        assert_eq!(row_sum, debt_rep.customer_debt_total);
        assert!(debt_rep
            .customer_rows
            .iter()
            .any(|r| r.party_id == cust_open.id
                && r.debt_amount == 825_000
                && r.doc_id.is_empty()));

        // Partial lump-sum payment on opening balance reconciles both views
        inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "CUSTOMER".to_string(),
                party_id: cust_open.id.clone(),
                sale_id: None,
                purchase_id: None,
                method: "CASH".to_string(),
                amount: 325_000,
                notes: "Cicil saldo awal".to_string(),
            },
        )
        .expect("pay opening debt");

        let dash_after =
            reports::dashboard_summary(&db, &ReportFilter::default()).expect("dash after");
        let debt_after = reports::debt_summary_report(&db).expect("debt after");
        assert_eq!(dash_after.customer_debt_total, 500_000 + 350_000);
        assert_eq!(
            dash_after.customer_debt_total,
            debt_after.customer_debt_total
        );
    }

    #[test]
    fn test_cashier_discount_pin_rbac_and_owner_void_return_without_pin() {
        // Onboard Owner WITHOUT setting a PIN
        let db = Database::open_in_memory().expect("mem db");
        let owner = auth::complete_onboarding(
            &db,
            &OnboardingRequest {
                store_name: "Toko Tanpa PIN Awal".to_string(),
                tagline: String::new(),
                address: String::new(),
                phone: String::new(),
                owner_name: "Pak Owner".to_string(),
                owner_username: "owner".to_string(),
                owner_password: "password123".to_string(),
                owner_pin: None,
                seed_demo: false,
            },
        )
        .expect("onboard")
        .context;

        // PIN validation enforces 4-6 digits consistently
        let err_7 = auth::validate_pin("1234567").unwrap_err().to_string();
        assert!(
            err_7.contains("4 sampai 6 digit angka"),
            "unexpected: {err_7}"
        );

        let manager = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "mgr1".to_string(),
                full_name: "Bu Manajer".to_string(),
                role: UserRole::Manager,
                password: "password123".to_string(),
                pin: None,
                phone: String::new(),
            },
        )
        .expect("mgr");
        let mgr_ctx = AuthContext {
            user_id: manager.id.clone(),
            username: manager.username.clone(),
            full_name: manager.full_name.clone(),
            role: UserRole::Manager,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        let cashier = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "kasir1".to_string(),
                full_name: "Siti Kasir".to_string(),
                role: UserRole::Cashier,
                password: "password123".to_string(),
                pin: Some("1122".to_string()),
                phone: String::new(),
            },
        )
        .expect("cashier");
        let cashier_ctx = AuthContext {
            user_id: cashier.id.clone(),
            username: cashier.username.clone(),
            full_name: cashier.full_name.clone(),
            role: UserRole::Cashier,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        let prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("RBAC-1".to_string()),
                barcode: None,
                name: "Minyak 1L".to_string(),
                category_id: None,
                base_unit: "Botol".to_string(),
                buy_price_avg: 15_000,
                buy_price_last: Some(15_000),
                sell_price: 20_000,
                stock_qty: 50.0,
                min_stock: 5.0,
                rack_location: String::new(),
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
        .expect("prod");

        // Cashier WITHOUT discount succeeds without supervisor_pin
        let normal_sale = sales::checkout(
            &db,
            &cashier_ctx,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 2.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 40_000,
                    reference: String::new(),
                    bank_account_id: None,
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
                supervisor_pin: None,
            },
        )
        .expect("cashier normal sale");

        // Cashier WITH cart discount and NO supervisor PIN -> Forbidden
        let bad_cart_disc = sales::checkout(
            &db,
            &cashier_ctx,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 18_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: None,
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 2_000.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        );
        assert!(matches!(bad_cart_disc, Err(AppError::Forbidden(_))));

        // Cashier WITH line discount and Cashier's own PIN -> Forbidden
        let bad_line_disc = sales::checkout(
            &db,
            &cashier_ctx,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 1_000,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 19_000,
                    reference: String::new(),
                    bank_account_id: None,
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
                supervisor_pin: Some("1122".to_string()),
            },
        );
        assert!(matches!(bad_line_disc, Err(AppError::Forbidden(_))));

        // Owner WITHOUT PIN can discount freely AND return/void with empty supervisor_pin
        let owner_disc_sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 2.0,
                    unit_price: None,
                    discount_amount: 2_000,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 35_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: None,
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 3_000.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("owner discount free");
        assert_eq!(owner_disc_sale.sale.grand_total, 35_000);

        // Cashier trying to void/return with empty PIN -> Forbidden
        assert!(matches!(
            sales::void_sale(
                &db,
                &cashier_ctx,
                &normal_sale.sale.id,
                &VoidSaleRequest {
                    reason: "Salah".to_string(),
                    supervisor_pin: String::new(),
                },
            ),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            sales::create_sale_return(
                &db,
                &cashier_ctx,
                &CreateSaleReturnRequest {
                    sale_id: normal_sale.sale.id.clone(),
                    items: vec![SaleReturnItemInput {
                        sale_item_id: normal_sale.items[0].id.clone(),
                        qty: 1.0,
                        restock: true,
                    }],
                    refund_method: "CASH".to_string(),
                    reason: "Rusak".to_string(),
                    supervisor_pin: String::new(),
                },
            ),
            Err(AppError::Forbidden(_))
        ));

        // Owner & Manager (even with NO PIN configured!) can return & void with empty supervisor_pin
        let owner_ret = sales::create_sale_return(
            &db,
            &owner,
            &CreateSaleReturnRequest {
                sale_id: normal_sale.sale.id.clone(),
                items: vec![SaleReturnItemInput {
                    sale_item_id: normal_sale.items[0].id.clone(),
                    qty: 1.0,
                    restock: true,
                }],
                refund_method: "CASH".to_string(),
                reason: "Batal 1".to_string(),
                supervisor_pin: String::new(),
            },
        )
        .expect("owner return without pin");
        assert_eq!(owner_ret.sale_return.approved_by, "Pak Owner");

        let mgr_void = sales::void_sale(
            &db,
            &mgr_ctx,
            &owner_disc_sale.sale.id,
            &VoidSaleRequest {
                reason: "Batal oleh manajer".to_string(),
                supervisor_pin: String::new(),
            },
        )
        .expect("manager void without pin");
        assert_eq!(mgr_void.sale.status, "VOID");
        assert_eq!(mgr_void.sale.voided_by.as_deref(), Some("Bu Manajer"));

        // Once Owner sets a 6-digit PIN, Cashier discount/void WITH Owner PIN succeeds,
        // and Owner providing a WRONG non-empty PIN is still rejected!
        auth::update_user(
            &db,
            &owner,
            &owner.user_id,
            &UpdateUserRequest {
                full_name: None,
                role: None,
                phone: None,
                password: None,
                pin: Some("654321".to_string()),
                clear_pin: None,
                is_active: None,
            },
        )
        .expect("set owner pin");

        let ok_cashier_disc = sales::checkout(
            &db,
            &cashier_ctx,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: prod.product.id.clone(),
                    unit_name: None,
                    qty: 1.0,
                    unit_price: None,
                    discount_amount: 1_000,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 17_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: None,
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 2_000.0,
                apply_tax: Some(false),
                tax_percent: None,
                redeem_points: None,
                due_date: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: Some("654321".to_string()),
            },
        )
        .expect("cashier discount with valid supervisor pin");
        assert_eq!(ok_cashier_disc.sale.grand_total, 17_000);

        // Wrong non-empty PIN supplied even by Owner MUST still be rejected
        assert!(matches!(
            sales::void_sale(
                &db,
                &owner,
                &ok_cashier_disc.sale.id,
                &VoidSaleRequest {
                    reason: "Tes pin salah".to_string(),
                    supervisor_pin: "000000".to_string(),
                },
            ),
            Err(AppError::Forbidden(_))
        ));
    }

    #[test]
    fn test_migration_v7_qris_text_backfill_and_separation() {
        let build_v6_conn = |initial_receipt_qr: &str| -> rusqlite::Connection {
            let conn = rusqlite::Connection::open_in_memory().expect("open mem");
            db::apply_pragmas(&conn, true).expect("pragmas");
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                );",
            )
            .expect("schema_migrations");
            let v1_to_v6: &[(i64, &str, &str)] = &[
                (1, "001_init", include_str!("../migrations/001_init.sql")),
                (
                    2,
                    "002_fts_and_indexes",
                    include_str!("../migrations/002_fts_and_indexes.sql"),
                ),
                (
                    3,
                    "003_wifi_and_extensions",
                    include_str!("../migrations/003_wifi_and_extensions.sql"),
                ),
                (
                    4,
                    "004_rnd_phase2",
                    include_str!("../migrations/004_rnd_phase2.sql"),
                ),
                (
                    5,
                    "005_performance_indexes",
                    include_str!("../migrations/005_performance_indexes.sql"),
                ),
                (
                    6,
                    "006_payment_accounts_and_qris",
                    include_str!("../migrations/006_payment_accounts_and_qris.sql"),
                ),
            ];
            for (ver, name, sql) in v1_to_v6 {
                conn.execute_batch(sql).expect("apply v1..v6");
                conn.execute(
                    "INSERT INTO schema_migrations (version, name) VALUES (?1, ?2)",
                    params![ver, name],
                )
                .expect("record v1..v6");
            }
            conn.execute(
                "UPDATE store_profile SET receipt_qr_text = ?1 WHERE id = 1",
                params![initial_receipt_qr],
            )
            .expect("seed receipt_qr_text");
            conn
        };

        // 1. EMV QRIS string starting with 000201 is backfilled into qris_text
        let qris_payload = "00020101021126580011ID.CO.QRIS.WWW0215ID10200300400506304ABCD";
        let conn1 = build_v6_conn(qris_payload);
        db::run_migrations(&conn1).expect("upgrade v6 -> v7");
        let backfilled: String = conn1
            .query_row(
                "SELECT qris_text FROM store_profile WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .expect("read qris_text");
        assert_eq!(backfilled, qris_payload);

        // 2. Non-QRIS receipt footer text is NOT copied into qris_text
        let conn2 = build_v6_conn("https://wa.me/628123456789");
        db::run_migrations(&conn2).expect("upgrade v6 -> v7 non-qris");
        let untouched: String = conn2
            .query_row(
                "SELECT qris_text FROM store_profile WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .expect("read qris_text");
        assert_eq!(untouched, "");

        // 3. DisplayPaymentInfo uses qris_text (never receipt_qr_text footer)
        let (db, owner) = setup_owner_db();
        let updated = store::update_store_profile(
            &db,
            &owner,
            &UpdateStoreProfileRequest {
                qris_text: Some(qris_payload.to_string()),
                receipt_qr_text: Some("TOKO:FooterPromoWA".to_string()),
                ..Default::default()
            },
        )
        .expect("update store profile");
        assert_eq!(updated.qris_text, qris_payload);
        assert_eq!(updated.receipt_qr_text, "TOKO:FooterPromoWA");

        let disp = store::get_display_payment_info(&db).expect("display payment info");
        assert_eq!(disp.qris_text, qris_payload);
        assert_eq!(disp.receipt_qr_text, qris_payload);
        assert!(!disp.receipt_qr_text.contains("TOKO:"));
    }

    #[test]
    fn test_clear_demo_data_clears_transactional_and_catalog_preserves_config_and_audit() {
        let (db, owner) = setup_owner_db();

        // Buat Manajer, Kasir, Rekening Toko, Paired Device, dan pengaturan app_kv
        let manager = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "manajer_clr".to_string(),
                full_name: "Manajer Clear".to_string(),
                role: UserRole::Manager,
                password: "password123".to_string(),
                pin: Some("2222".to_string()),
                phone: "08120001".to_string(),
            },
        )
        .expect("create manager");
        let manager_ctx = AuthContext {
            user_id: manager.id.clone(),
            username: manager.username.clone(),
            full_name: manager.full_name.clone(),
            role: UserRole::Manager,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        let cashier = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "kasir_clr".to_string(),
                full_name: "Kasir Clear".to_string(),
                role: UserRole::Cashier,
                password: "password123".to_string(),
                pin: Some("3333".to_string()),
                phone: "08120002".to_string(),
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

        store::create_bank_account(
            &db,
            &owner,
            &UpsertBankAccountRequest {
                bank_name: "BCA".to_string(),
                account_number: "1234567890".to_string(),
                account_holder: "Pak Bos".to_string(),
                notes: String::new(),
                is_default: true,
                is_active: true,
                sort_order: 0,
            },
        )
        .expect("create bank account");

        let exp_future = (chrono::Utc::now() + chrono::Duration::minutes(5))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();
        auth::create_pairing_code_record(
            &db,
            "hmac-clear-demo-test",
            UserRole::Cashier,
            &["mobile_pos".to_string()],
            &owner.user_id,
            &exp_future,
        )
        .expect("create pairing code");
        auth::consume_pairing_code_and_register_device(
            &db,
            "hmac-clear-demo-test",
            "HP Kasir Uji",
            "token-hash-clear-demo",
            "192.168.1.50",
            "Mobile",
        )
        .expect("register device");
        db.set_kv("custom_keep_key", "stay_intact")
            .expect("set app_kv");

        // Isi data demo + shift + opname + produk paket + retur + pembayaran kasbon
        let seeded = auth::seed_demo_data(&db, &owner).expect("seed demo");
        assert_eq!(seeded, 24);

        let all_prods = products::list_products(&db, &ProductFilter::default()).expect("prods");
        let comp_id = all_prods.items[0].product.id.clone();
        let _bundle = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("BND-CLR".to_string()),
                barcode: None,
                name: "Paket Uji Bersih".to_string(),
                category_id: None,
                base_unit: "Paket".to_string(),
                buy_price_avg: 10_000,
                buy_price_last: None,
                sell_price: 15_000,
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
                    component_product_id: comp_id.clone(),
                    qty: 1.0,
                }]),
            },
        )
        .expect("bundle");

        let _shift = sales::open_shift(
            &db,
            &owner,
            &OpenShiftRequest {
                opening_cash: 100_000,
                notes: "Shift demo".to_string(),
            },
        )
        .expect("shift");

        let custs = store::list_customers(&db, None, false).expect("custs");
        let debt_cust = custs
            .iter()
            .find(|c| c.total_debt > 0)
            .expect("demo customer with debt");
        let sale = sales::checkout(
            &db,
            &owner,
            &CheckoutRequest {
                items: vec![CheckoutItemInput {
                    product_id: comp_id.clone(),
                    unit_name: None,
                    qty: 2.0,
                    unit_price: None,
                    discount_amount: 0,
                    notes: String::new(),
                }],
                payments: vec![CheckoutPaymentInput {
                    method: PaymentMethod::Cash,
                    amount: 50_000,
                    reference: String::new(),
                    bank_account_id: None,
                }],
                customer_id: Some(debt_cust.id.clone()),
                cart_discount_type: DiscountType::Amount,
                cart_discount_value: 0.0,
                apply_tax: Some(false),
                tax_percent: None,
                due_date: None,
                redeem_points: None,
                hold_sale_id: None,
                notes: String::new(),
                supervisor_pin: None,
            },
        )
        .expect("checkout");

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
                reason: "Uji retur".to_string(),
                supervisor_pin: String::new(),
            },
        )
        .expect("return");

        let opname = inventory::create_opname(
            &db,
            &owner,
            &CreateOpnameRequest {
                title: "Opname demo".to_string(),
                notes: String::new(),
            },
        )
        .expect("opname");
        inventory::upsert_opname_count(
            &db,
            &owner,
            &opname.opname.id,
            &UpsertOpnameCountRequest {
                product_id: comp_id,
                counted_qty: 10.0,
                notes: String::new(),
            },
        )
        .expect("opname count");

        inventory::create_debt_payment(
            &db,
            &owner,
            &CreateDebtPaymentRequest {
                party_type: "CUSTOMER".to_string(),
                party_id: debt_cust.id.clone(),
                sale_id: None,
                purchase_id: None,
                method: "CASH".to_string(),
                amount: 50_000,
                notes: "Cicil".to_string(),
            },
        )
        .expect("debt payment");

        // RBAC: Kasir & Manajer DITOLAK (403 Forbidden)
        assert!(matches!(
            auth::clear_demo_data(&db, &cashier_ctx),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            auth::clear_demo_data(&db, &manager_ctx),
            Err(AppError::Forbidden(_))
        ));

        // Pemilik berhasil membersihkan seluruh data contoh dalam satu transaksi
        auth::clear_demo_data(&db, &owner).expect("owner clears demo data");

        // Semua 22 tabel transaksional & katalog harus kosong
        const CLEARED_TABLES: &[&str] = &[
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
        db.with_conn(|conn| {
            for table in CLEARED_TABLES {
                let cnt: i64 =
                    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
                assert_eq!(
                    cnt, 0,
                    "Tabel {table} seharusnya kosong setelah clear_demo_data"
                );
            }
            let fts_cnt: i64 =
                conn.query_row("SELECT COUNT(*) FROM products_fts", [], |r| r.get(0))?;
            assert_eq!(fts_cnt, 0, "FTS index produk harus ikut bersih");
            Ok(())
        })
        .expect("verify cleared tables");

        // Profil toko, pengguna, rekening bank, perangkat HP, app_kv, dan audit_logs TETAP UTUH!
        let profile = store::get_store_profile(&db).expect("store profile intact");
        assert_eq!(profile.name, "Toko Uji Mandiri");
        assert!(profile.onboarding_completed);
        assert_eq!(auth::list_users(&db).expect("users").len(), 3);
        assert_eq!(
            store::list_bank_accounts(&db, true).expect("banks").len(),
            1
        );
        assert_eq!(auth::list_paired_devices(&db).expect("devices").len(), 1);
        assert_eq!(
            db.get_kv("custom_keep_key").expect("kv").as_deref(),
            Some("stay_intact")
        );

        let audits = auth::list_audit_logs(
            &db,
            &AuditFilter {
                action: Some("CLEAR_DEMO_DATA".to_string()),
                ..Default::default()
            },
        )
        .expect("audit logs");
        assert_eq!(audits.total, 1);

        // Trigger anti-hapus stock_movements HARUS tetap aktif setelah clear_demo_data!
        let reseeded = auth::seed_demo_data(&db, &owner).expect("can re-seed cleanly");
        assert_eq!(reseeded, 24);
        db.with_conn(|conn| {
            assert!(
                conn.execute("DELETE FROM stock_movements", []).is_err(),
                "Trigger trg_stock_movements_no_delete wajib aktif kembali pasca clear_demo_data"
            );
            Ok(())
        })
        .expect("verify trigger restored");
    }

    #[test]
    fn test_has_demo_data_lifecycle_and_safety_backup_on_clear() {
        // 1. Toko kosong baru -> has_demo_data == false
        let (db, owner) = setup_owner_db();
        let initial_profile = store::get_store_profile(&db).expect("initial profile");
        assert!(!initial_profile.has_demo_data);
        assert!(backup::list_backups(db.data_dir())
            .expect("backups")
            .is_empty());

        // 2. Setelah seed_demo_data -> has_demo_data == true
        let seeded = auth::seed_demo_data(&db, &owner).expect("seed demo");
        assert_eq!(seeded, 24);
        let seeded_profile = store::get_store_profile(&db).expect("seeded profile");
        assert!(seeded_profile.has_demo_data);

        // 3. Setelah clear_demo_data -> has_demo_data == false DAN backup pengaman tercipta valid!
        let safety_backup = auth::clear_demo_data(&db, &owner).expect("clear demo");
        let cleared_profile = store::get_store_profile(&db).expect("cleared profile");
        assert!(!cleared_profile.has_demo_data);

        let backups = backup::list_backups(db.data_dir()).expect("list backups");
        assert!(
            backups
                .iter()
                .any(|b| b.file_name == safety_backup.file_name),
            "Arsip backup pengaman sebelum clear_demo_data harus tersimpan di folder backups"
        );
        let manifest = backup::verify_backup(std::path::Path::new(&safety_backup.file_path))
            .expect("verify safety backup");
        assert_eq!(manifest.row_counts.get("products").copied(), Some(24));

        // 4. Produk buatan pemilik toko nyata (walau memakai SKU mirip) tetap has_demo_data == false
        let _real_prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("BRS-001".to_string()),
                barcode: None,
                name: "Beras Asli Toko Saya".to_string(),
                category_id: None,
                base_unit: "Kg".to_string(),
                buy_price_avg: 12_000,
                buy_price_last: None,
                sell_price: 14_000,
                stock_qty: 20.0,
                min_stock: 5.0,
                rack_location: "A1".to_string(),
                description: "Stok asli pemilik".to_string(),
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
        .expect("real product");
        let real_profile = store::get_store_profile(&db).expect("real profile");
        assert!(!real_profile.has_demo_data);
    }

    #[test]
    fn test_clear_store_logo_owner_only_and_deletes_file() {
        let (db, owner) = setup_owner_db();
        let manager = auth::create_user(
            &db,
            &owner,
            &CreateUserRequest {
                username: "mgr_logo".to_string(),
                full_name: "Manajer Logo".to_string(),
                role: UserRole::Manager,
                password: "password123".to_string(),
                pin: None,
                phone: String::new(),
            },
        )
        .expect("manager");
        let manager_ctx = AuthContext {
            user_id: manager.id,
            username: manager.username,
            full_name: manager.full_name,
            role: UserRole::Manager,
            device_id: None,
            permissions: vec!["*".to_string()],
        };

        // Simpan logo valid 8x8 PNG -> WebP
        let img = image::DynamicImage::ImageRgba8(image::ImageBuffer::from_pixel(
            8,
            8,
            image::Rgba([20, 120, 100, 255]),
        ));
        let mut png_buf = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png_buf, image::ImageFormat::Png)
            .expect("encode png");
        let saved =
            media::save_store_logo(db.data_dir(), &png_buf.into_inner()).expect("save logo");
        let updated = store::update_store_profile(
            &db,
            &owner,
            &UpdateStoreProfileRequest {
                logo_path: Some(saved.relative_path.clone()),
                ..Default::default()
            },
        )
        .expect("set logo");
        assert_eq!(
            updated.logo_path.as_deref(),
            Some(saved.relative_path.as_str())
        );
        assert!(media::read_media_bytes(db.data_dir(), &saved.relative_path).is_ok());

        // Manajer dilarang menghapus logo
        assert!(matches!(
            store::clear_store_logo(&db, &manager_ctx),
            Err(AppError::Forbidden(_))
        ));

        // Pemilik berhasil menghapus logo beserta berkasnya
        let cleared = store::clear_store_logo(&db, &owner).expect("owner clears logo");
        assert!(cleared.logo_path.is_none());
        assert!(media::read_media_bytes(db.data_dir(), &saved.relative_path).is_err());

        let audits = auth::list_audit_logs(
            &db,
            &AuditFilter {
                action: Some("STORE_LOGO_CLEAR".to_string()),
                ..Default::default()
            },
        )
        .expect("audit");
        assert_eq!(audits.total, 1);
    }

    #[test]
    fn test_cash_and_purchase_list_period_aggregates_span_all_pages() {
        let (db, owner) = setup_owner_db();
        let sup = store::create_supplier(
            &db,
            &owner,
            &UpsertSupplierRequest {
                code: Some("SUP-AGG".to_string()),
                name: "Supplier Uji Agregat".to_string(),
                contact_person: "Pak Agus".to_string(),
                phone: "0812345".to_string(),
                address: "Jl. Gudang".to_string(),
                notes: String::new(),
                is_active: true,
            },
        )
        .expect("supplier");
        let prod = products::create_product(
            &db,
            &owner,
            &UpsertProductRequest {
                sku: Some("AGG-001".to_string()),
                barcode: None,
                name: "Barang Uji Agregat".to_string(),
                category_id: None,
                base_unit: "Pcs".to_string(),
                buy_price_avg: 10_000,
                buy_price_last: None,
                sell_price: 15_000,
                stock_qty: 0.0,
                min_stock: 1.0,
                rack_location: String::new(),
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
        .expect("prod");

        // 3 transaksi kas pada periode yang sama
        for (etype, cat, amt, date) in [
            ("INCOME", "Modal Tambahan", 250_000, "2026-06-10"),
            ("EXPENSE", "Listrik", 60_000, "2026-06-11"),
            ("EXPENSE", "Plastik", 40_000, "2026-06-12"),
        ] {
            inventory::create_cash_entry(
                &db,
                &owner,
                &CreateCashEntryRequest {
                    entry_type: etype.to_string(),
                    category: cat.to_string(),
                    amount: amt,
                    payment_method: "CASH".to_string(),
                    description: cat.to_string(),
                    entry_date: Some(date.to_string()),
                },
            )
            .expect("cash entry");
        }

        let cash_p1 = inventory::list_cash_entries(
            &db,
            &CashEntryFilter {
                date_from: Some("2026-06-01".to_string()),
                date_to: Some("2026-06-30".to_string()),
                page: Some(1),
                page_size: Some(1),
                ..Default::default()
            },
        )
        .expect("cash page 1");
        assert_eq!(cash_p1.items.len(), 1);
        assert_eq!(cash_p1.total, 3);
        assert_eq!(cash_p1.total_in, 250_000);
        assert_eq!(cash_p1.total_out, 100_000);
        assert_eq!(cash_p1.net, 150_000);

        let cash_p2 = inventory::list_cash_entries(
            &db,
            &CashEntryFilter {
                date_from: Some("2026-06-01".to_string()),
                date_to: Some("2026-06-30".to_string()),
                page: Some(2),
                page_size: Some(1),
                ..Default::default()
            },
        )
        .expect("cash page 2");
        assert_eq!(cash_p2.items.len(), 1);
        assert_eq!(cash_p2.total_in, 250_000);
        assert_eq!(cash_p2.total_out, 100_000);
        assert_eq!(cash_p2.net, 150_000);

        // 3 transaksi pembelian/kulakan (bayar lunas, sebagian kasbon, penuh kasbon)
        for (qty, paid, method) in [
            (10.0, 100_000, "CASH"),
            (5.0, 20_000, "DEBT"),
            (4.0, 0, "DEBT"),
        ] {
            inventory::create_purchase(
                &db,
                &owner,
                &CreatePurchaseRequest {
                    supplier_id: Some(sup.id.clone()),
                    invoice_ref: String::new(),
                    hpp_method: None,
                    payment_method: method.to_string(),
                    discount_amount: 0,
                    tax_amount: 0,
                    paid_amount: Some(paid),
                    due_date: None,
                    notes: String::new(),
                    items: vec![PurchaseItemInput {
                        product_id: prod.product.id.clone(),
                        unit_name: None,
                        qty,
                        unit_cost: 10_000,
                        expired_date: None,
                    }],
                },
            )
            .expect("purchase");
        }

        let po_p1 = inventory::list_purchases(&db, None, None, Some(&sup.id), 1, 1).expect("po p1");
        assert_eq!(po_p1.items.len(), 1);
        assert_eq!(po_p1.total, 3);
        assert_eq!(po_p1.total_amount, 190_000);
        assert_eq!(po_p1.total_paid, 120_000);
        assert_eq!(po_p1.total_debt, 70_000);

        let po_p2 = inventory::list_purchases(&db, None, None, Some(&sup.id), 2, 1).expect("po p2");
        assert_eq!(po_p2.items.len(), 1);
        assert_eq!(po_p2.total_amount, 190_000);
        assert_eq!(po_p2.total_paid, 120_000);
        assert_eq!(po_p2.total_debt, 70_000);
    }
}

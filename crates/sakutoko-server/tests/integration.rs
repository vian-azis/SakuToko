use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{header, Client, StatusCode};
use sakutoko_core::db::Database;
use sakutoko_server::WifiServerManager;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message as WsMsg;

async fn spawn_test_server() -> (WifiServerManager, String, String, Client) {
    let dir = std::env::temp_dir().join(format!("sakutoko-srv-test-{}", uuid::Uuid::new_v4()));
    let db = Database::open_at_dir(&dir).expect("gagal buka DB test");
    let mgr = WifiServerManager::new(db, None, "127.0.0.1", 0).expect("gagal init manager");
    let status = mgr
        .start_with_host("127.0.0.1", 0)
        .await
        .expect("gagal start server ephemeral");
    let base = format!("http://127.0.0.1:{}", status.port);
    let ws_base = format!("ws://127.0.0.1:{}", status.port);
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .expect("client");
    (mgr, base, ws_base, client)
}

#[tokio::test]
async fn end_to_end_server_pairing_ws_revocation_pos_excel_backup() {
    let (mgr, base, ws_base, client) = spawn_test_server().await;

    // 1. Health & security headers
    let health_resp = client
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(health_resp.status(), StatusCode::OK);
    assert_eq!(
        health_resp
            .headers()
            .get("x-content-type-options")
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(
        health_resp
            .headers()
            .get("referrer-policy")
            .and_then(|v| v.to_str().ok()),
        Some("same-origin")
    );
    let health_json: Value = health_resp.json().await.unwrap();
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["initialized"], false);

    // Protected route rejects unauthenticated requests
    let unauth = client
        .get(format!("{base}/api/products"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Onboarding + Demo Seed
    let ob_resp = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Berkah Nusantara",
            "tagline": "Murah & Lengkap",
            "address": "Jl. Merdeka No. 12",
            "phone": "081234567890",
            "owner_name": "Budi Santoso",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "owner_pin": "123456",
            "seed_demo": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ob_resp.status(), StatusCode::OK);
    let ob_json: Value = ob_resp.json().await.unwrap();
    let owner_token = ob_json["token"].as_str().expect("owner token").to_string();

    // 3. Create Cashier user & verify RBAC blocks admin endpoints
    let cashier_resp = client
        .post(format!("{base}/api/users"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "username": "kasir1",
            "full_name": "Siti Kasir",
            "role": "CASHIER",
            "password": "KasirPassword1!",
            "pin": "654321",
            "phone": "081999888777"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(cashier_resp.status(), StatusCode::OK);

    let cashier_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir1", "password": "KasirPassword1!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier_login["token"].as_str().unwrap().to_string();
    assert_eq!(
        client
            .get(format!("{base}/api/users"))
            .bearer_auth(&cashier_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        client
            .get(format!("{base}/api/backups"))
            .bearer_auth(&cashier_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    // 4. WiFi Pairing code + QR SVG + Security (single-use & invalid rejection)
    let pair_code_resp: Value = client
        .post(format!("{base}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "role": "CASHIER",
            "permissions": ["scanner_only", "stock_view"],
            "ttl_secs": 300
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pairing_code = pair_code_resp["pairing_code"].as_str().unwrap().to_string();
    assert_eq!(pairing_code.len(), 6);
    assert!(pair_code_resp["qr_svg"].as_str().unwrap().contains("<svg"));

    // Reject wrong code
    let bad_pair = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": "000000", "device_name": "HP Asing" }))
        .send()
        .await
        .unwrap();
    if pairing_code != "000000" {
        assert_eq!(bad_pair.status(), StatusCode::UNAUTHORIZED);
    }

    // Valid pairing
    let paired_resp = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": pairing_code, "device_name": "HP Kasir Oppo" }))
        .send()
        .await
        .unwrap();
    assert_eq!(paired_resp.status(), StatusCode::OK);
    let paired_json: Value = paired_resp.json().await.unwrap();
    let device_token = paired_json["token"].as_str().unwrap().to_string();
    let device_id = paired_json["device"]["id"].as_str().unwrap().to_string();

    // Reuse MUST be rejected (single-use!)
    let reuse_resp = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": pairing_code, "device_name": "HP Duplikat" }))
        .send()
        .await
        .unwrap();
    assert_eq!(reuse_resp.status(), StatusCode::UNAUTHORIZED);

    // Paired phone cannot access admin endpoints
    assert_eq!(
        client
            .get(format!("{base}/api/backups"))
            .bearer_auth(&device_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        client
            .get(format!("{base}/api/users"))
            .bearer_auth(&device_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    // 5. Product CRUD
    let create_prod: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "TST-001",
            "barcode": "8991234567895",
            "name": "Minyak Goreng Tes 1L",
            "base_unit": "Botol",
            "buy_price_avg": 15000,
            "sell_price": 18500,
            "stock_qty": 20.0,
            "min_stock": 5.0,
            "rack_location": "A1"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let prod_id = create_prod["id"].as_str().expect("product id").to_string();

    // Phone lookup scrubs cost price (buy_price_avg == 0)
    let phone_lookup: Value = client
        .get(format!("{base}/api/products/barcode/8991234567895"))
        .bearer_auth(&device_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(phone_lookup["product"]["name"], "Minyak Goreng Tes 1L");
    assert_eq!(phone_lookup["product"]["buy_price_avg"], 0);

    // 6. Connect BOTH Desktop WS and Phone WS -> push scan -> verify instant delivery
    let (mut desktop_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={owner_token}"))
            .await
            .expect("desktop ws connect");
    let (mut phone_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={device_token}"))
            .await
            .expect("phone ws connect");

    // Read initial connected frames
    let _ = tokio::time::timeout(Duration::from_secs(3), desktop_ws.next()).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), phone_ws.next()).await;

    let scan_resp = client
        .post(format!("{base}/api/wifi/scan"))
        .bearer_auth(&device_token)
        .json(&json!({ "barcode": "8991234567895", "mode": "pos" }))
        .send()
        .await
        .unwrap();
    assert_eq!(scan_resp.status(), StatusCode::OK);
    let scan_json: Value = scan_resp.json().await.unwrap();
    assert_eq!(scan_json["scan_count"], 1);
    assert_eq!(scan_json["product"]["name"], "Minyak Goreng Tes 1L");

    let ws_frame = tokio::time::timeout(Duration::from_secs(3), desktop_ws.next())
        .await
        .expect("timeout menunggu event WS")
        .expect("stream berakhir")
        .expect("ws ok");
    let WsMsg::Text(txt) = ws_frame else {
        panic!("expected text frame, got {ws_frame:?}");
    };
    let ev: Value = serde_json::from_str(&txt).unwrap();
    assert_eq!(ev["event"], "barcode_scanned");
    assert_eq!(ev["barcode"], "8991234567895");
    assert_eq!(ev["device_name"], "HP Kasir Oppo");

    // 7. Revoke device -> WS immediately closes & REST returns 401
    let revoke_resp = client
        .delete(format!("{base}/api/wifi/devices/{device_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(revoke_resp.status(), StatusCode::OK);

    // Phone WS must receive Close frame 4001 quickly
    let mut saw_close = false;
    for _ in 0..5 {
        if let Ok(Some(Ok(msg))) =
            tokio::time::timeout(Duration::from_secs(2), phone_ws.next()).await
        {
            if let WsMsg::Close(Some(frame)) = msg {
                assert_eq!(u16::from(frame.code), 4001);
                saw_close = true;
                break;
            }
        } else {
            break;
        }
    }
    assert!(
        saw_close,
        "phone WebSocket harus langsung diputus dengan kode 4001 saat dicabut"
    );

    // Subsequent REST calls from revoked device MUST fail with 401
    let after_revoke = client
        .post(format!("{base}/api/wifi/scan"))
        .bearer_auth(&device_token)
        .json(&json!({ "barcode": "8991234567895" }))
        .send()
        .await
        .unwrap();
    assert_eq!(after_revoke.status(), StatusCode::UNAUTHORIZED);

    // 8. Checkout POS sale + receipt HTML + ESC/POS bytes
    let sale_resp = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 2.0 }],
            "payments": [{ "method": "CASH", "amount": 40000 }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(sale_resp.status(), StatusCode::OK);
    let sale_json: Value = sale_resp.json().await.unwrap();
    let sale_id = sale_json["sale"]["id"].as_str().unwrap().to_string();
    assert_eq!(sale_json["sale"]["grand_total"], 37000);
    assert_eq!(sale_json["sale"]["change_amount"], 3000);

    // Stock decremented 20 -> 18
    let prod_after: Value = client
        .get(format!("{base}/api/products/{prod_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!((prod_after["stock_qty"].as_f64().unwrap() - 18.0).abs() < 0.001);

    let receipt_html = client
        .get(format!(
            "{base}/api/printer/receipt-html/{sale_id}?width=58mm"
        ))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(receipt_html.contains("Toko Berkah Nusantara"));

    let escpos_bytes = client
        .get(format!("{base}/api/printer/escpos/{sale_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(escpos_bytes.starts_with(&[0x1B, 0x40])); // ESC @ init

    // 9. Excel template download (.xlsx ZIP magic bytes)
    let tpl_resp = client
        .get(format!("{base}/api/excel/template/products"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(tpl_resp.status(), StatusCode::OK);
    let tpl_bytes = tpl_resp.bytes().await.unwrap();
    assert!(tpl_bytes.starts_with(b"PK\x03\x04"));

    // 10. Backup create -> list -> verify -> download -> path traversal blocked
    let bak_create: Value = client
        .post(format!("{base}/api/backups"))
        .bearer_auth(&owner_token)
        .json(&json!({ "note": "Tes Integrasi" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bak_name = bak_create["file_name"].as_str().unwrap().to_string();

    let bak_verify: Value = client
        .post(format!("{base}/api/backups/verify"))
        .bearer_auth(&owner_token)
        .json(&json!({ "file_name": bak_name }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(bak_verify["schema_version"].as_i64().unwrap() >= 3);

    let bak_dl = client
        .get(format!("{base}/api/backups/download/{bak_name}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(bak_dl.status(), StatusCode::OK);
    let bak_bytes = bak_dl.bytes().await.unwrap();
    assert!(bak_bytes.starts_with(b"PK\x03\x04"));

    let traversal = client
        .get(format!("{base}/api/backups/download/..%2Fsakutoko.db"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(traversal.status(), StatusCode::BAD_REQUEST);

    // 11. Gzip response check when Accept-Encoding requested
    let gz_resp = client
        .get(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .header(header::ACCEPT_ENCODING, "gzip")
        .send()
        .await
        .unwrap();
    assert_eq!(gz_resp.status(), StatusCode::OK);

    // Clean shutdown
    let stopped = mgr.stop().await.expect("stop");
    assert!(!stopped.running);
}

#[tokio::test]
async fn phase2_rnd_endpoints_and_display_relay() {
    let (mgr, base, ws_base, client) = spawn_test_server().await;

    // 1. Onboarding + demo seed
    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko R&D Maju",
            "tagline": "Tes Fase 2",
            "address": "Jl. Riset No. 2",
            "phone": "081200001111",
            "owner_name": "Pemilik",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "owner_pin": "123456",
            "seed_demo": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    // Cashier account for RBAC & bundle component HPP scrub verification
    client
        .post(format!("{base}/api/users"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "username": "kasir_rnd",
            "full_name": "Kasir Uji",
            "role": "CASHIER",
            "password": "KasirPassword1!",
            "pin": "654321"
        }))
        .send()
        .await
        .unwrap();
    let cashier: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir_rnd", "password": "KasirPassword1!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier["token"].as_str().unwrap().to_string();

    // 2. Loyalty settings GET/PUT
    let ls: Value = client
        .put(format!("{base}/api/store/loyalty"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "enabled": true,
            "earn_per_rp": 10000,
            "point_value_rp": 100
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ls["enabled"], true);

    // 3. Fuzzy typo search ("pupk" -> Pupuk Urea)
    let fuzzy: Value = client
        .get(format!("{base}/api/products?search=pupk"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(fuzzy["fuzzy_matched"], true);
    assert!(!fuzzy["items"].as_array().unwrap().is_empty());

    // 4. Create component + bundle product -> verify cashier HPP scrub on bundle_items!
    let comp: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "CMP-01",
            "name": "Komponen Kopi Sachet",
            "base_unit": "Sachet",
            "buy_price_avg": 2000,
            "sell_price": 3000,
            "stock_qty": 10.0,
            "min_stock": 20.0
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let comp_id = comp["id"].as_str().unwrap().to_string();

    let bundle: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "BND-01",
            "name": "Paket Ngopi 3 Sachet",
            "base_unit": "Paket",
            "sell_price": 8500,
            "is_bundle": true,
            "bundle_items": [{ "component_product_id": comp_id, "qty": 3.0 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bundle_id = bundle["id"].as_str().unwrap().to_string();

    let cashier_bundle: Value = client
        .get(format!("{base}/api/products/{bundle_id}"))
        .bearer_auth(&cashier_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        cashier_bundle["bundle_items"][0]["component_buy_price_avg"],
        0
    );

    // 5. Checkout bundle with split CASH (earns 1 point) + DEBT (triggers kasbon WA reminder)
    let cust: Value = client
        .post(format!("{base}/api/customers"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "name": "Bu Rina",
            "phone": "081234567899",
            "credit_limit": 500000
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cust_id = cust["id"].as_str().unwrap().to_string();

    let sale: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "customer_id": cust_id,
            "items": [{ "product_id": bundle_id, "qty": 2.0 }],
            "payments": [
                { "method": "CASH", "amount": 10000 },
                { "method": "DEBT", "amount": 7000 }
            ]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sale_id = sale["sale"]["id"].as_str().unwrap().to_string();
    assert_eq!(sale["sale"]["points_earned"], 1);

    // Component stock deducted 10 -> 4 (2 bundles x 3)
    let comp_after: Value = client
        .get(format!("{base}/api/products/{comp_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!((comp_after["stock_qty"].as_f64().unwrap() - 4.0).abs() < 0.001);

    // Redeem 1 point on next sale (discount Rp 100) then void it to verify reversal
    let sale2: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "customer_id": cust_id,
            "items": [{ "product_id": comp_id, "qty": 1.0 }],
            "redeem_points": 1,
            "payments": [{ "method": "CASH", "amount": 2900 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sale2_id = sale2["sale"]["id"].as_str().unwrap().to_string();
    assert_eq!(sale2["sale"]["points_redeemed"], 1);
    assert_eq!(sale2["sale"]["points_discount_amount"], 100);

    let void_resp = client
        .post(format!("{base}/api/sales/{sale2_id}/void"))
        .bearer_auth(&owner_token)
        .json(&json!({ "reason": "Salah input uji", "supervisor_pin": "123456" }))
        .send()
        .await
        .unwrap();
    assert_eq!(void_resp.status(), StatusCode::OK);

    let pts: Value = client
        .get(format!("{base}/api/customers/{cust_id}/points?limit=10"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(pts.as_array().unwrap().len(), 3); // earn + redeem + void reversal

    let wa_receipt: Value = client
        .get(format!("{base}/api/printer/whatsapp-receipt/{sale_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(wa_receipt["phone"], "6281234567899");
    assert!(wa_receipt["wa_url"]
        .as_str()
        .unwrap()
        .starts_with("https://wa.me/6281234567899?text="));

    let wa_debt: Value = client
        .get(format!(
            "{base}/api/printer/whatsapp-debt-reminder/{cust_id}"
        ))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(wa_debt["text"].as_str().unwrap().contains("Bu Rina"));

    // 6. ESC/POS test page + drawer kick bytes
    let test_page = client
        .get(format!(
            "{base}/api/printer/escpos-test-page?paper_width_mm=58"
        ))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(test_page.starts_with(&[0x1B, 0x40]));

    let drawer = client
        .post(format!("{base}/api/printer/drawer-kick"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(drawer.ends_with(&[0x1B, 0x70, 0x00, 0x19, 0xFA]));

    // 7. Reorder suggestions + Draft PO Excel export
    let reorder: Value = client
        .get(format!("{base}/api/reports/reorder-suggestions"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!reorder.as_array().unwrap().is_empty());

    let po_xlsx = client
        .get(format!("{base}/api/excel/export-reorder-po"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(po_xlsx.starts_with(b"PK\x03\x04"));

    // 8. Optimize DB + Backup Health (RBAC: cashier rejected!)
    assert_eq!(
        client
            .post(format!("{base}/api/backups/optimize-db"))
            .bearer_auth(&cashier_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let diag: Value = client
        .post(format!("{base}/api/backups/optimize-db"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(diag["integrity_status"], "ok");

    let bh: Value = client
        .get(format!("{base}/api/backups/health"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bh["needs_backup"], true);

    // 9. Customer Display read-only token + WS relay (cannot call REST API!)
    let disp_info: Value = client
        .get(format!("{base}/api/wifi/display-info"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let display_token = disp_info["display_token"].as_str().unwrap().to_string();
    assert!(disp_info["qr_svg"].as_str().unwrap().contains("<svg"));
    assert_eq!(
        client
            .get(format!("{base}/api/products"))
            .bearer_auth(&display_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let (mut display_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={display_token}"))
            .await
            .expect("display ws connect");
    let connected_msg = tokio::time::timeout(Duration::from_secs(3), display_ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let WsMsg::Text(ct) = connected_msg else {
        panic!("expected connected frame");
    };
    assert_eq!(
        serde_json::from_str::<Value>(&ct).unwrap()["client_type"],
        "display"
    );

    // Internal barcode event must NOT leak to read-only display socket
    let _ = client
        .post(format!("{base}/api/wifi/scan"))
        .bearer_auth(&owner_token)
        .json(&json!({ "barcode": "8991234567895" }))
        .send()
        .await
        .unwrap();

    let disp_resp = client
        .post(format!("{base}/api/wifi/display"))
        .bearer_auth(&owner_token)
        .json(&json!({ "mode": "cart", "grand_total": 17000 }))
        .send()
        .await
        .unwrap();
    assert_eq!(disp_resp.status(), StatusCode::OK);

    let ws_ev = tokio::time::timeout(Duration::from_secs(3), display_ws.next())
        .await
        .expect("timeout display_cart_updated")
        .expect("stream")
        .expect("msg");
    let WsMsg::Text(txt) = ws_ev else {
        panic!("expected text frame");
    };
    let parsed: Value = serde_json::from_str(&txt).unwrap();
    assert_eq!(parsed["event"], "display_cart_updated");
    assert_eq!(parsed["snapshot"]["grand_total"], 17000);

    let _ = mgr.stop().await;
}

#[tokio::test]
async fn mobile_staff_pin_hold_broadcast_remote_print_and_analytics() {
    let (mgr, base, ws_base, client) = spawn_test_server().await;
    mgr.set_remote_print_hook(std::sync::Arc::new(|printer, doc, bytes| {
        Ok(json!({
            "sent": true,
            "printer_name": printer,
            "doc": doc,
            "bytes_written": bytes.len(),
            "message": "OK mock print",
        }))
    }));

    // 1. Onboard owner (PIN 112233) and create cashier (PIN 445566)
    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Mobile Pro",
            "owner_name": "Bu Sari",
            "owner_username": "owner",
            "owner_password": "password123",
            "owner_pin": "112233",
            "seed_demo": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    let _cashier = client
        .post(format!("{base}/api/users"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "username": "andi",
            "full_name": "Andi Staff",
            "role": "CASHIER",
            "password": "password123",
            "pin": "445566"
        }))
        .send()
        .await
        .unwrap();

    let prod: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "BRS-01",
            "name": "Beras 5kg",
            "base_unit": "Sak",
            "buy_price_avg": 60000,
            "sell_price": 75000,
            "stock_qty": 20.0,
            "min_stock": 5.0
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let prod_id = prod["id"].as_str().unwrap().to_string();

    // 2. Pair a mobile_pos phone
    let pair_code: Value = client
        .post(format!("{base}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "role": "CASHIER",
            "permissions": ["scanner_only", "stock_view", "mobile_pos"]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code = pair_code["pairing_code"].as_str().unwrap();

    let paired: Value = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": code, "device_name": "HP Keliling 1" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let device_token = paired["token"].as_str().unwrap().to_string();
    let device_id = paired["device"]["id"].as_str().unwrap().to_string();

    // 3. Staff Andi signs in with PIN on the paired phone
    let staff_login: Value = client
        .post(format!("{base}/api/wifi/staff-pin"))
        .bearer_auth(&device_token)
        .json(&json!({ "pin": "445566" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let staff_token = staff_login["token"].as_str().unwrap().to_string();
    assert_eq!(staff_login["user"]["full_name"], "Andi Staff");

    // Cashier on phone cannot access owner dashboard
    let dash_denied = client
        .get(format!("{base}/api/reports/dashboard"))
        .bearer_auth(&staff_token)
        .send()
        .await
        .unwrap();
    assert_eq!(dash_denied.status(), StatusCode::FORBIDDEN);

    // 4. Desktop WS listens for held_sales_updated when Andi parks a cart from phone
    let (mut desktop_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={owner_token}"))
            .await
            .unwrap();
    let _ = tokio::time::timeout(Duration::from_secs(2), desktop_ws.next()).await; // connected frame

    let hold_resp: Value = client
        .post(format!("{base}/api/sales/hold"))
        .bearer_auth(&staff_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 2.0 }],
            "notes": "Ibu Ani - Rak Beras"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hold_resp["sale"]["user_name"], "Andi Staff");
    assert_eq!(hold_resp["sale"]["hpp_total"], 0); // scrubbed for mobile device!

    let ws_frame = tokio::time::timeout(Duration::from_secs(3), desktop_ws.next())
        .await
        .expect("timeout held_sales_updated")
        .unwrap()
        .unwrap();
    let WsMsg::Text(ws_txt) = ws_frame else {
        panic!("expected text frame");
    };
    let ws_json: Value = serde_json::from_str(&ws_txt).unwrap();
    assert_eq!(ws_json["event"], "held_sales_updated");
    assert_eq!(ws_json["user_name"], "Andi Staff");

    // 5. Andi checks out directly from phone (QRIS), gets WA receipt & remote prints to laptop printer
    let mobile_sale: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&staff_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 1.0 }],
            "payments": [{ "method": "QRIS", "amount": 75000 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mobile_sale_id = mobile_sale["sale"]["id"].as_str().unwrap().to_string();
    assert_eq!(mobile_sale["sale"]["user_name"], "Andi Staff");
    assert_eq!(mobile_sale["sale"]["hpp_total"], 0);

    let rprint: Value = client
        .post(format!("{base}/api/printer/remote-print/{mobile_sale_id}"))
        .bearer_auth(&staff_token)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rprint["sent"], true);

    let wa_mobile: Value = client
        .get(format!(
            "{base}/api/printer/whatsapp-receipt/{mobile_sale_id}"
        ))
        .bearer_auth(&staff_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(wa_mobile["text"].as_str().unwrap().contains("Beras 5kg"));

    // 6. Owner checks analytics (payment breakdown, cashier performance, hourly distribution, held orders)
    let dash: Value = client
        .get(format!("{base}/api/reports/dashboard"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dash["payment_breakdown"][0]["method"], "QRIS");
    assert_eq!(dash["cashier_performance"][0]["user_name"], "Andi Staff");
    assert_eq!(dash["recent_held_orders"].as_array().unwrap().len(), 1);
    assert!(!dash["hourly_distribution"].as_array().unwrap().is_empty());

    // Owner PIN on phone can read scrubbed dashboard summary (gross_profit = 0 on device)
    let owner_mobile: Value = client
        .post(format!("{base}/api/wifi/staff-pin"))
        .bearer_auth(&device_token)
        .json(&json!({ "pin": "112233" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_mobile_tok = owner_mobile["token"].as_str().unwrap().to_string();
    let mobile_dash: Value = client
        .get(format!("{base}/api/reports/dashboard"))
        .bearer_auth(&owner_mobile_tok)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mobile_dash["revenue_total"], 75000);
    assert_eq!(mobile_dash["gross_profit"], 0); // HPP still scrubbed on phone!

    // 7. Diagnostics endpoint works
    let diag: Value = client
        .get(format!("{base}/api/wifi/diagnostics"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(diag["server_running"], true);
    assert_eq!(diag["remote_print_available"], true);

    // 8. Revoking device immediately invalidates active mobile staff PIN sessions too
    let rev = client
        .delete(format!("{base}/api/wifi/devices/{device_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(rev.status(), StatusCode::OK);

    let after_rev = client
        .get(format!("{base}/api/sales"))
        .bearer_auth(&staff_token)
        .send()
        .await
        .unwrap();
    assert_eq!(after_rev.status(), StatusCode::UNAUTHORIZED);

    let _ = mgr.stop().await;
}

#[tokio::test]
async fn mobile_pairing_session_restart_replay_checkout_and_revocation() {
    let dir = std::env::temp_dir().join(format!("sakutoko-restart-test-{}", uuid::Uuid::new_v4()));
    let db1 = Database::open_at_dir(&dir).expect("buka DB 1");
    let mgr1 = WifiServerManager::new(db1, None, "127.0.0.1", 0).expect("mgr 1");
    let st1 = mgr1.start_with_host("127.0.0.1", 0).await.expect("start 1");
    let base1 = format!("http://127.0.0.1:{}", st1.port);

    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .expect("client");

    // 1. Onboarding Owner + buat Manager & Cashier + Produk + Pelanggan + Opname DRAFT
    let ob: Value = client
        .post(format!("{base1}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Sesi Handal",
            "owner_name": "Pak Hendra",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "owner_pin": "112233",
            "seed_demo": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    assert_eq!(
        client
            .post(format!("{base1}/api/users"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "username": "manajer1",
                "full_name": "Rina Manajer",
                "role": "MANAGER",
                "password": "Password123!",
                "pin": "778899"
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    assert_eq!(
        client
            .post(format!("{base1}/api/users"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "username": "kasir1",
                "full_name": "Dedi Kasir",
                "role": "CASHIER",
                "password": "Password123!",
                "pin": "654321"
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    let manager_login: Value = client
        .post(format!("{base1}/api/auth/login"))
        .json(&json!({ "username": "manajer1", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let manager_token = manager_login["token"].as_str().unwrap().to_string();

    // Manager tidak boleh menerbitkan perangkat dengan role OWNER
    let mgr_escalate = client
        .post(format!("{base1}/api/wifi/pairing-code"))
        .bearer_auth(&manager_token)
        .json(&json!({
            "role": "OWNER",
            "permissions": ["mobile_pos"]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(mgr_escalate.status(), StatusCode::FORBIDDEN);

    let prod: Value = client
        .post(format!("{base1}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "MOB-001",
            "barcode": "8999000111222",
            "name": "Gula Pasir 1kg",
            "base_unit": "Kg",
            "buy_price_avg": 12000,
            "buy_price_last": 12500,
            "sell_price": 17500,
            "stock_qty": 30.0,
            "min_stock": 5.0
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let prod_id = prod["id"].as_str().unwrap().to_string();

    let opname: Value = client
        .post(format!("{base1}/api/opname"))
        .bearer_auth(&owner_token)
        .json(&json!({ "title": "Opname Harian" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let opname_id = opname["opname"]["id"].as_str().unwrap().to_string();

    // 2. Buat 2 kode pairing: satu langsung ditukar, satu lagi diuji lintas restart (verifikasi HMAC persisten!)
    let pair_code_resp: Value = client
        .post(format!("{base1}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "role": "CASHIER",
            "permissions": ["scanner_only", "stock_view", "stock_opname", "mobile_pos"],
            "ttl_secs": 300
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code1 = pair_code_resp["pairing_code"].as_str().unwrap().to_string();

    let pair_code_before_restart: Value = client
        .post(format!("{base1}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "role": "CASHIER",
            "permissions": ["scanner_only", "mobile_pos"],
            "ttl_secs": 300
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code_across_restart = pair_code_before_restart["pairing_code"]
        .as_str()
        .unwrap()
        .to_string();

    // 3. Exchange pairing + uji idempotent double-submit (iOS Safari reload) vs device berbeda (401)
    let safari_ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15";
    let pair_res = client
        .post(format!("{base1}/api/wifi/pair"))
        .header(header::USER_AGENT, safari_ua)
        .json(&json!({ "pairing_code": code1, "device_name": "iPhone Kasir" }))
        .send()
        .await
        .unwrap();
    assert_eq!(pair_res.status(), StatusCode::OK);
    let pair_json: Value = pair_res.json().await.unwrap();
    let device_token = pair_json["token"].as_str().unwrap().to_string();
    let device_id = pair_json["device"]["id"].as_str().unwrap().to_string();
    assert!(device_token.starts_with("tlk_"));
    assert_eq!(pair_json["store_name"], "Toko Sesi Handal");
    assert!(pair_json["server_time"].as_str().is_some());

    // Double-submit identik (same IP + UA + device_name dalam 15 detik) mengembalikan token yg sama
    let replay_res = client
        .post(format!("{base1}/api/wifi/pair"))
        .header(header::USER_AGENT, safari_ua)
        .json(&json!({ "pairing_code": code1, "device_name": "iPhone Kasir" }))
        .send()
        .await
        .unwrap();
    assert_eq!(replay_res.status(), StatusCode::OK);
    let replay_json: Value = replay_res.json().await.unwrap();
    assert_eq!(replay_json["token"].as_str().unwrap(), device_token);
    assert_eq!(replay_json["device"]["id"].as_str().unwrap(), device_id);
    assert_eq!(replay_json["replayed"], true);

    // Perangkat lain (User-Agent berbeda) tetap DITOLAK 401!
    let other_ua_reuse = client
        .post(format!("{base1}/api/wifi/pair"))
        .header(header::USER_AGENT, "OtherBrowser/1.0")
        .json(&json!({ "pairing_code": code1, "device_name": "iPhone Kasir" }))
        .send()
        .await
        .unwrap();
    assert_eq!(other_ua_reuse.status(), StatusCode::UNAUTHORIZED);

    // Pastikan tidak ada duplikasi baris perangkat di SQLite
    let dev_list: Value = client
        .get(format!("{base1}/api/wifi/devices"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dev_list.as_array().unwrap().len(), 1);

    // 4. Verifikasi SEMUA endpoint Mobile Companion berjalan mulus dengan RAW deviceToken (tanpa PIN!)
    let me_resp = client
        .get(format!("{base1}/api/wifi/me"))
        .bearer_auth(&device_token)
        .send()
        .await
        .unwrap();
    assert_eq!(me_resp.status(), StatusCode::OK);
    assert_eq!(
        me_resp
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let me_json: Value = me_resp.json().await.unwrap();
    assert_eq!(me_json["ok"], true);
    assert_eq!(me_json["device"]["id"], device_id);
    assert!(me_json["staff_user"].is_null());
    assert_eq!(me_json["store_name"], "Toko Sesi Handal");
    assert!(me_json["server_time"].as_str().is_some());

    // Desktop token tidak boleh dianggap sesi HP pada /api/wifi/me
    assert_eq!(
        client
            .get(format!("{base1}/api/wifi/me"))
            .bearer_auth(&owner_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    for ep in [
        "/api/store",
        "/api/store/loyalty",
        "/api/customers",
        "/api/products",
        &format!("/api/products/{prod_id}"),
        "/api/products/barcode/8999000111222",
        "/api/sales",
        "/api/sales/held",
        "/api/opname",
    ] {
        let r = client
            .get(format!("{base1}{ep}"))
            .bearer_auth(&device_token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            r.status(),
            StatusCode::OK,
            "endpoint {ep} gagal untuk raw mobile_pos deviceToken"
        );
    }

    // Produk harus menyembunyikan HPP untuk perangkat HP
    let mobile_prods: Value = client
        .get(format!("{base1}/api/products"))
        .bearer_auth(&device_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mobile_prods["items"][0]["buy_price_avg"], 0);
    assert_eq!(mobile_prods["items"][0]["buy_price_last"], 0);

    // Hold sale & Checkout langsung pakai RAW deviceToken (tanpa PIN staf, wajib bebas FK error!)
    let hold_raw = client
        .post(format!("{base1}/api/sales/hold"))
        .bearer_auth(&device_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 1.0 }],
            "notes": "Antrean rak 2"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(hold_raw.status(), StatusCode::OK);
    let hold_raw_json: Value = hold_raw.json().await.unwrap();
    let hold_id = hold_raw_json["sale"]["id"].as_str().unwrap().to_string();
    assert_eq!(hold_raw_json["sale"]["user_name"], "iPhone Kasir");
    assert_eq!(hold_raw_json["sale"]["hpp_total"], 0);
    assert_eq!(hold_raw_json["items"][0]["unit_cost_snapshot"], 0);

    assert_eq!(
        client
            .delete(format!("{base1}/api/sales/held/{hold_id}"))
            .bearer_auth(&device_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    let checkout_raw = client
        .post(format!("{base1}/api/sales/checkout"))
        .bearer_auth(&device_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 2.0 }],
            "payments": [{ "method": "CASH", "amount": 40000 }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(checkout_raw.status(), StatusCode::OK);
    let checkout_raw_json: Value = checkout_raw.json().await.unwrap();
    let raw_sale_id = checkout_raw_json["sale"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(checkout_raw_json["sale"]["user_name"], "iPhone Kasir");
    assert_eq!(checkout_raw_json["sale"]["grand_total"], 35000);
    assert_eq!(checkout_raw_json["sale"]["hpp_total"], 0);
    assert_eq!(checkout_raw_json["items"][0]["unit_cost_snapshot"], 0);

    // WA receipt, remote print, scan, opname count dengan raw deviceToken
    assert_eq!(
        client
            .get(format!(
                "{base1}/api/printer/whatsapp-receipt/{raw_sale_id}"
            ))
            .bearer_auth(&device_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .post(format!("{base1}/api/printer/remote-print/{raw_sale_id}"))
            .bearer_auth(&device_token)
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .post(format!("{base1}/api/wifi/scan"))
            .bearer_auth(&device_token)
            .json(&json!({ "barcode": "8999000111222", "mode": "pos" }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let opname_count: Value = client
        .post(format!("{base1}/api/opname/{opname_id}/count"))
        .bearer_auth(&device_token)
        .json(&json!({ "product_id": prod_id, "counted_qty": 27.0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    // HPP pada hasil opname wajib disembunyikan untuk perangkat HP!
    assert_eq!(opname_count["opname"]["total_diff_value"], 0);
    assert_eq!(opname_count["items"][0]["unit_cost"], 0);
    assert_eq!(opname_count["items"][0]["diff_value"], 0);

    // 5. Login PIN staf di HP -> /api/wifi/me mengembalikan staff_user
    let staff_pin: Value = client
        .post(format!("{base1}/api/wifi/staff-pin"))
        .bearer_auth(&device_token)
        .json(&json!({ "pin": "654321" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let staff_token = staff_pin["token"].as_str().unwrap().to_string();
    assert!(staff_token.starts_with("mbs_"));

    let me_staff: Value = client
        .get(format!("{base1}/api/wifi/me"))
        .bearer_auth(&staff_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me_staff["ok"], true);
    assert_eq!(me_staff["device"]["id"], device_id);
    assert_eq!(me_staff["staff_user"]["username"], "kasir1");
    assert!(me_staff["server_time"].as_str().is_some());

    // 6. SIMULASI RESTART SERVER: hentikan mgr1, buka ulang DB di mgr2 (semua sesi in-memory hilang)
    let _ = mgr1.stop().await;
    drop(mgr1);

    let db2 = Database::open_at_dir(&dir).expect("buka DB 2 setelah restart");
    let mgr2 = WifiServerManager::new(db2, None, "127.0.0.1", 0).expect("mgr 2");
    let st2 = mgr2.start_with_host("127.0.0.1", 0).await.expect("start 2");
    let base2 = format!("http://127.0.0.1:{}", st2.port);
    let ws_base2 = format!("ws://127.0.0.1:{}", st2.port);

    // Sesi staff PIN di memori (mbs_...) otomatis kedaluwarsa -> 401
    assert_eq!(
        client
            .get(format!("{base2}/api/wifi/me"))
            .bearer_auth(&staff_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    // Sementara deviceToken permanen di SQLite (tlk_...) TETAP VALID tanpa perlu scan ulang!
    let me_after_restart: Value = client
        .get(format!("{base2}/api/wifi/me"))
        .bearer_auth(&device_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me_after_restart["ok"], true);
    assert_eq!(me_after_restart["device"]["id"], device_id);
    assert!(me_after_restart["staff_user"].is_null());

    // Checkout langsung setelah restart juga tetap sukses
    assert_eq!(
        client
            .post(format!("{base2}/api/sales/checkout"))
            .bearer_auth(&device_token)
            .json(&json!({
                "items": [{ "product_id": prod_id, "qty": 1.0 }],
                "payments": [{ "method": "CASH", "amount": 17500 }]
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Kode pairing yang dibuat SEBELUM restart tetap bisa ditukar SETELAH restart (HMAC secret persisten di SQLite!)
    let pair_after_restart = client
        .post(format!("{base2}/api/wifi/pair"))
        .json(&json!({
            "pairing_code": code_across_restart,
            "device_name": "HP Cadangan"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(pair_after_restart.status(), StatusCode::OK);

    // 7. Login ulang Owner di mgr2, buka WS HP, lalu cabut akses perangkat -> WS close 4001 & semua REST 401
    let owner2: Value = client
        .post(format!("{base2}/api/auth/login"))
        .json(&json!({ "username": "owner", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token2 = owner2["token"].as_str().unwrap().to_string();

    let (mut phone_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base2}/ws?token={device_token}"))
            .await
            .expect("phone ws connect after restart");
    let _ = tokio::time::timeout(Duration::from_secs(2), phone_ws.next()).await; // connected frame

    assert_eq!(
        client
            .delete(format!("{base2}/api/wifi/devices/{device_id}"))
            .bearer_auth(&owner_token2)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    let mut got_4001 = false;
    for _ in 0..5 {
        if let Ok(Some(Ok(msg))) =
            tokio::time::timeout(Duration::from_secs(2), phone_ws.next()).await
        {
            if let WsMsg::Close(Some(frame)) = msg {
                assert_eq!(u16::from(frame.code), 4001);
                got_4001 = true;
                break;
            }
        } else {
            break;
        }
    }
    assert!(
        got_4001,
        "WS perangkat yang dicabut wajib ditutup dengan kode 4001"
    );

    for (method, ep) in [
        ("GET", "/api/wifi/me"),
        ("GET", "/api/products"),
        ("POST", "/api/wifi/staff-pin"),
    ] {
        let req = if method == "GET" {
            client
                .get(format!("{base2}{ep}"))
                .bearer_auth(&device_token)
        } else {
            client
                .post(format!("{base2}{ep}"))
                .bearer_auth(&device_token)
                .json(&json!({ "pin": "654321" }))
        };
        assert_eq!(req.send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    }

    let _ = mgr2.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn security_rbac_hpp_scrub_uploads_traversal_cors_and_deactivation() {
    let (mgr, base, ws_base, client) = spawn_test_server().await;

    // 1. Setup Owner, Cashier, Product, Sale, Opname
    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Keamanan",
            "owner_name": "Pemilik",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "owner_pin": "112233",
            "seed_demo": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    let cashier_user: Value = client
        .post(format!("{base}/api/users"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "username": "kasir_sec",
            "full_name": "Kasir Uji",
            "role": "CASHIER",
            "password": "Password123!",
            "pin": "556677"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_id = cashier_user["id"].as_str().unwrap().to_string();

    let cashier_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir_sec", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier_login["token"].as_str().unwrap().to_string();

    let prod: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "SEC-01",
            "barcode": "8991112223334",
            "name": "Kopi Bubuk 250g",
            "base_unit": "Bungkus",
            "buy_price_avg": 14000,
            "buy_price_last": 14500,
            "sell_price": 22000,
            "stock_qty": 20.0,
            "min_stock": 5.0
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let prod_id = prod["id"].as_str().unwrap().to_string();

    // Checkout 2 transaksi sebagai kasir (satu untuk return, satu untuk void)
    let sale1: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&cashier_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 2.0 }],
            "payments": [{ "method": "CASH", "amount": 50000 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sale1["sale"]["hpp_total"], 0);
    assert_eq!(sale1["items"][0]["unit_cost_snapshot"], 0);
    let sale1_id = sale1["sale"]["id"].as_str().unwrap().to_string();
    let sale1_item_id = sale1["items"][0]["id"].as_str().unwrap().to_string();

    let sale2: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&cashier_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 1.0 }],
            "payments": [{ "method": "CASH", "amount": 22000 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sale2_id = sale2["sale"]["id"].as_str().unwrap().to_string();

    // 2. Verifikasi HPP scrubbing untuk KASIR di return, void, stock-movements, opname, dashboard, sales-summary
    let ret: Value = client
        .post(format!("{base}/api/sales/returns"))
        .bearer_auth(&cashier_token)
        .json(&json!({
            "sale_id": sale1_id,
            "items": [{ "sale_item_id": sale1_item_id, "qty": 1.0, "restock": true }],
            "refund_method": "CASH",
            "reason": "Batal sebagian",
            "supervisor_pin": "112233"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ret["items"][0]["unit_cost_snapshot"], 0);

    let voided: Value = client
        .post(format!("{base}/api/sales/{sale2_id}/void"))
        .bearer_auth(&cashier_token)
        .json(&json!({ "reason": "Salah ketik", "supervisor_pin": "112233" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(voided["sale"]["hpp_total"], 0);
    assert_eq!(voided["items"][0]["unit_cost_snapshot"], 0);

    let mvs_cashier: Value = client
        .get(format!("{base}/api/stock-movements"))
        .bearer_auth(&cashier_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(mvs_cashier["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["unit_cost"] == 0));

    let mvs_owner: Value = client
        .get(format!("{base}/api/stock-movements"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(mvs_owner["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["unit_cost"].as_i64().unwrap_or(0) > 0));

    let opname: Value = client
        .post(format!("{base}/api/opname"))
        .bearer_auth(&owner_token)
        .json(&json!({ "title": "Opname Sec" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let opname_id = opname["opname"]["id"].as_str().unwrap().to_string();

    let op_cashier: Value = client
        .post(format!("{base}/api/opname/{opname_id}/count"))
        .bearer_auth(&cashier_token)
        .json(&json!({ "product_id": prod_id, "counted_qty": 15.0 }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(op_cashier["opname"]["total_diff_value"], 0);
    assert_eq!(op_cashier["items"][0]["unit_cost"], 0);
    assert_eq!(op_cashier["items"][0]["diff_value"], 0);

    let sales_sum_cashier: Value = client
        .get(format!("{base}/api/reports/sales-summary"))
        .bearer_auth(&cashier_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sales_sum_cashier["gross_profit"], 0);
    assert!(sales_sum_cashier["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["hpp_total"] == 0));

    let dash_cashier: Value = client
        .get(format!("{base}/api/reports/dashboard"))
        .bearer_auth(&cashier_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dash_cashier["gross_profit"], 0);
    assert_eq!(dash_cashier["net_profit"], 0);

    // 3. RBAC menolak Kasir dari endpoint admin
    for (method, ep) in [
        ("GET", "/api/users"),
        ("GET", "/api/audit"),
        ("GET", "/api/backups"),
        ("GET", "/api/reports/profit-loss"),
        ("GET", "/api/reports/inventory-valuation"),
        ("GET", "/api/wifi/devices"),
        ("PUT", "/api/store"),
        ("POST", "/api/products"),
    ] {
        let req = match method {
            "GET" => client
                .get(format!("{base}{ep}"))
                .bearer_auth(&cashier_token),
            "PUT" => client
                .put(format!("{base}{ep}"))
                .bearer_auth(&cashier_token)
                .json(&json!({ "name": "Hacked" })),
            _ => client
                .post(format!("{base}{ep}"))
                .bearer_auth(&cashier_token)
                .json(&json!({ "name": "X", "sell_price": 1000 })),
        };
        assert_eq!(
            req.send().await.unwrap().status(),
            StatusCode::FORBIDDEN,
            "Cashier seharusnya ditolak (403) pada {method} {ep}"
        );
    }

    // 4. Broadcast WS barcode_scanned oleh Owner wajib tetap men-scrub buy_price untuk penerima WS!
    let pair_scan: Value = client
        .post(format!("{base}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({ "role": "CASHIER", "permissions": ["scanner_only"] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let paired_scan: Value = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({
            "pairing_code": pair_scan["pairing_code"].as_str().unwrap(),
            "device_name": "HP Scanner Saja"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let scanner_token = paired_scan["token"].as_str().unwrap().to_string();

    let (mut scanner_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={scanner_token}"))
            .await
            .expect("scanner ws");
    let _ = tokio::time::timeout(Duration::from_secs(2), scanner_ws.next()).await; // connected

    // Event sale_created TIDAK BOLEH bocor ke perangkat scanner_only, sementara barcode_scanned boleh (tanpa HPP!)
    assert_eq!(
        client
            .post(format!("{base}/api/sales/checkout"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "items": [{ "product_id": prod_id, "qty": 1.0 }],
                "payments": [{ "method": "CASH", "amount": 22000 }]
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    assert_eq!(
        client
            .post(format!("{base}/api/wifi/scan"))
            .bearer_auth(&owner_token)
            .json(&json!({ "barcode": "8991112223334", "mode": "pos" }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    let first_ev = tokio::time::timeout(Duration::from_secs(3), scanner_ws.next())
        .await
        .expect("timeout menunggu barcode_scanned")
        .unwrap()
        .unwrap();
    let WsMsg::Text(ev_txt) = first_ev else {
        panic!("expected text ws frame");
    };
    let ev_json: Value = serde_json::from_str(&ev_txt).unwrap();
    assert_eq!(
        ev_json["event"], "barcode_scanned",
        "scanner_only tidak boleh menerima sale_created/stock_updated"
    );
    assert_eq!(ev_json["product"]["buy_price_avg"], 0);
    assert_eq!(ev_json["product"]["buy_price_last"], 0);

    // 5. Upload magic-byte validation (gambar palsu & EXE palsu pada Excel)
    let fake_img_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(b"<html><script>alert(1)</script></html>".to_vec())
            .file_name("fake.png"),
    );
    assert_eq!(
        client
            .post(format!("{base}/api/media/product"))
            .bearer_auth(&owner_token)
            .multipart(fake_img_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    let fake_excel_form = reqwest::multipart::Form::new()
        .text("kind", "products")
        .part(
            "file",
            reqwest::multipart::Part::bytes(b"MZ\x90\x00\x03\x00\x00\x00fake-exe".to_vec())
                .file_name("evil.xlsx"),
        );
    assert_eq!(
        client
            .post(format!("{base}/api/excel/preview"))
            .bearer_auth(&owner_token)
            .multipart(fake_excel_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // 6. Path traversal & external dest_dir / file_path backup ditolak
    assert_eq!(
        client
            .post(format!("{base}/api/backups"))
            .bearer_auth(&owner_token)
            .json(&json!({ "note": "x", "dest_dir": "C:\\Windows\\Temp" }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        client
            .post(format!("{base}/api/backups/verify"))
            .bearer_auth(&owner_token)
            .json(&json!({ "file_path": "..\\sakutoko.db" }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        client
            .get(format!("{base}/api/backups/download/not_a_zip.txt"))
            .bearer_auth(&owner_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // 7. CORS header hanya mengizinkan origin lokal/LAN asli (menolak domain palsu 10.evil.com)
    let cors_ok = client
        .get(format!("{base}/api/health"))
        .header(header::ORIGIN, "http://192.168.1.50:8787")
        .send()
        .await
        .unwrap();
    assert_eq!(
        cors_ok
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("http://192.168.1.50:8787")
    );

    let cors_spoof = client
        .get(format!("{base}/api/health"))
        .header(header::ORIGIN, "http://10.evil.com")
        .send()
        .await
        .unwrap();
    assert!(cors_spoof
        .headers()
        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        .is_none());

    // 8. Menonaktifkan akun Kasir langsung memutus sesi desktopnya
    assert_eq!(
        client
            .put(format!("{base}/api/users/{cashier_id}"))
            .bearer_auth(&owner_token)
            .json(&json!({ "is_active": false }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .get(format!("{base}/api/products"))
            .bearer_auth(&cashier_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let _ = mgr.stop().await;
}

#[tokio::test]
async fn store_bank_accounts_qris_upload_and_display_payment_info_e2e() {
    let (mgr, base, _ws_base, client) = spawn_test_server().await;

    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Integrasi",
            "tagline": "Lengkap & Murah",
            "address": "Jl. Merdeka No. 1",
            "phone": "08123456789",
            "owner_username": "owner_pay",
            "owner_name": "Pemilik Toko",
            "owner_password": "Password123!",
            "owner_pin": "123456",
            "seed_demo": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    // Create Manager & Cashier accounts for RBAC verification
    for (username, role) in [("manajer_pay", "MANAGER"), ("kasir_pay", "CASHIER")] {
        let resp = client
            .post(format!("{base}/api/users"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "username": username,
                "full_name": username,
                "role": role,
                "password": "Password123!"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    let mgr_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "manajer_pay", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let manager_token = mgr_login["token"].as_str().unwrap().to_string();

    let cashier_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir_pay", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier_login["token"].as_str().unwrap().to_string();

    // Pair a mobile_pos phone device
    let pair_code_resp: Value = client
        .post(format!("{base}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({ "role": "CASHIER", "permissions": ["mobile_pos"] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pair_code = pair_code_resp["pairing_code"].as_str().unwrap();
    let paired: Value = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": pair_code, "device_name": "HP Kasir Payment" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mobile_token = paired["token"].as_str().unwrap().to_string();

    // 1. Upload QRIS image (valid 1x1 RGBA PNG via multipart) as Manager -> allowed; Cashier & Mobile -> 403
    let png_bytes: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    for bad_tok in [&cashier_token, &mobile_token] {
        let form = reqwest::multipart::Form::new().part(
            "file",
            reqwest::multipart::Part::bytes(png_bytes.clone())
                .file_name("qris.png")
                .mime_str("image/png")
                .unwrap(),
        );
        let resp = client
            .post(format!("{base}/api/store/qris-image"))
            .bearer_auth(bad_tok)
            .multipart(form)
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    let form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(png_bytes.clone())
            .file_name("qris.png")
            .mime_str("image/png")
            .unwrap(),
    );
    let qris_http = client
        .post(format!("{base}/api/store/qris-image"))
        .bearer_auth(&manager_token)
        .multipart(form)
        .send()
        .await
        .unwrap();
    assert_eq!(qris_http.status(), StatusCode::OK);
    let qris_res: Value = qris_http.json().await.unwrap();
    let qris_rel = qris_res["relative_path"].as_str().unwrap().to_string();
    assert!(qris_rel.starts_with("qris/"));
    assert!(qris_rel.ends_with(".webp"));

    // Public media route serves QRIS image as image/webp
    let media_resp = client
        .get(format!("{base}/api/media/{qris_rel}"))
        .send()
        .await
        .unwrap();
    assert_eq!(media_resp.status(), StatusCode::OK);
    assert_eq!(
        media_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("image/webp")
    );

    // Orphan cleanup preserves active store QRIS image
    let cleanup_resp = client
        .post(format!("{base}/api/media/cleanup"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap();
    assert_eq!(cleanup_resp.status(), StatusCode::OK);
    assert_eq!(
        client
            .get(format!("{base}/api/media/{qris_rel}"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // 2. Bank Accounts CRUD + RBAC
    // Cashier & mobile_pos cannot create
    for bad_tok in [&cashier_token, &mobile_token] {
        assert_eq!(
            client
                .post(format!("{base}/api/bank-accounts"))
                .bearer_auth(bad_tok)
                .json(&json!({
                    "bank_name": "BCA",
                    "account_number": "111",
                    "account_holder": "Hack"
                }))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }

    // Owner creates BCA (auto-default) + Manager creates BRI + inactive Mandiri
    let bca: Value = client
        .post(format!("{base}/api/bank-accounts"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "bank_name": "BCA",
            "account_number": "1234567890",
            "account_holder": "Toko Integrasi",
            "notes": "Rekening utama"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bca_id = bca["id"].as_str().unwrap().to_string();
    assert_eq!(bca["is_default"], true);

    let bri: Value = client
        .post(format!("{base}/api/bank-accounts"))
        .bearer_auth(&manager_token)
        .json(&json!({
            "bank_name": "BRI",
            "account_number": "9876543210",
            "account_holder": "Vian Azis",
            "is_default": false,
            "is_active": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bri_id = bri["id"].as_str().unwrap().to_string();

    let inactive_resp = client
        .post(format!("{base}/api/bank-accounts"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "bank_name": "Mandiri",
            "account_number": "55556666",
            "account_holder": "Arsip",
            "is_active": false
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(inactive_resp.status(), StatusCode::OK);

    // Desktop with include_inactive=true sees 3 accounts; Mobile POS sees only 2 active accounts
    let all_banks: Vec<Value> = client
        .get(format!("{base}/api/bank-accounts?include_inactive=true"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(all_banks.len(), 3);

    let mobile_banks: Vec<Value> = client
        .get(format!("{base}/api/bank-accounts?include_inactive=true"))
        .bearer_auth(&mobile_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mobile_banks.len(), 2);
    assert_eq!(mobile_banks[0]["bank_name"], "BCA");

    // 3. Checkout from Mobile POS with bank_account_id + customer reference stored separately
    let prod_resp = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "PAY-001",
            "name": "Minyak Goreng 2L",
            "base_unit": "Botol",
            "buy_price_avg": 28000,
            "sell_price": 35000,
            "stock_qty": 20.0
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(prod_resp.status(), StatusCode::OK);
    let prod: Value = prod_resp.json().await.unwrap();
    let prod_id = prod["id"]
        .as_str()
        .or_else(|| prod["product"]["id"].as_str())
        .unwrap();

    let sale: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&mobile_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 2.0 }],
            "payments": [{
                "method": "TRANSFER",
                "amount": 70000,
                "bank_account_id": bri_id,
                "reference": "Budi-TF-9981"
            }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sale["payments"][0]["bank_account_id"], bri_id);
    assert_eq!(
        sale["payments"][0]["bank_account_label"],
        "BRI - 9876543210 (a.n. Vian Azis)"
    );
    assert_eq!(sale["payments"][0]["reference"], "Budi-TF-9981");

    // 4. Customer Display public payment-info endpoint
    // Unauthenticated rejected (401)
    assert_eq!(
        client
            .get(format!("{base}/api/display/payment-info"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    // Fetch display token and call with ?token=...
    let disp_meta: Value = client
        .get(format!("{base}/api/wifi/display-info"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let disp_token = disp_meta["display_token"].as_str().unwrap();

    let disp_pay: Value = client
        .get(format!(
            "{base}/api/display/payment-info?token={disp_token}"
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(disp_pay["store_name"], "Toko Integrasi");
    assert_eq!(disp_pay["qris_image_path"], qris_rel);
    assert_eq!(disp_pay["bank_accounts"].as_array().unwrap().len(), 2);
    assert!(disp_pay.get("hpp_method").is_none());

    // Also works with desktop bearer token
    assert_eq!(
        client
            .get(format!("{base}/api/display/payment-info"))
            .bearer_auth(&cashier_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // 5. Delete default bank account & clear QRIS image
    assert_eq!(
        client
            .delete(format!("{base}/api/bank-accounts/{bca_id}"))
            .bearer_auth(&manager_token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let after_del: Vec<Value> = client
        .get(format!("{base}/api/bank-accounts"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_del.len(), 1);
    assert_eq!(after_del[0]["bank_name"], "BRI");
    assert_eq!(after_del[0]["is_default"], true);

    let cleared_store: Value = client
        .delete(format!("{base}/api/store/qris-image"))
        .bearer_auth(&manager_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(cleared_store["qris_image_path"].is_null());

    let _ = mgr.stop().await;
}

#[tokio::test]
async fn wave1_upload_restore_printers_qris_rbac_and_kasbon_parity() {
    let (mgr, base, _ws_base, client) = spawn_test_server().await;
    mgr.set_list_printers_hook(std::sync::Arc::new(|| {
        vec!["EPSON TM-T82".to_string(), "POS-58 Thermal".to_string()]
    }));

    // 1. Onboard owner WITHOUT PIN + seed demo data
    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Wave Satu",
            "owner_name": "Bu Pemilik",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "seed_demo": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().unwrap().to_string();

    // 2. Kasbon reconciliation + positive demo net_profit
    let dash: Value = client
        .get(format!("{base}/api/reports/dashboard"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let debts: Value = client
        .get(format!("{base}/api/reports/debts"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dash["customer_debt_total"], 1_275_000);
    assert_eq!(debts["customer_debt_total"], dash["customer_debt_total"]);
    assert_eq!(debts["supplier_debt_total"], dash["supplier_debt_total"]);
    assert!(dash["net_profit"].as_i64().unwrap() > 0);

    // 3. GET /api/printer/list returns printers from hook
    let plist: Value = client
        .get(format!("{base}/api/printer/list"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(plist["printers"], json!(["EPSON TM-T82", "POS-58 Thermal"]));

    // 4. Separate qris_text vs receipt_qr_text + real SVG QR in receipt HTML
    let qris_val = "00020101021126580011ID.CO.QRIS.WWW0215ID10200300400506304ABCD";
    let upd_store: Value = client
        .put(format!("{base}/api/store"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "qris_text": qris_val,
            "receipt_qr_text": "https://wa.me/628123456789",
            "receipt_show_qr": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(upd_store["qris_text"], qris_val);
    assert_eq!(upd_store["receipt_qr_text"], "https://wa.me/628123456789");

    let disp_pay: Value = client
        .get(format!("{base}/api/display/payment-info"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(disp_pay["qris_text"], qris_val);
    assert_eq!(disp_pay["receipt_qr_text"], qris_val);

    // 5. Create cashier & verify discount RBAC + Owner void/return without PIN
    assert_eq!(
        client
            .post(format!("{base}/api/users"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "username": "kasir_w1",
                "full_name": "Kasir Wave 1",
                "role": "CASHIER",
                "password": "Password123!",
                "pin": "2233"
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let cashier_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir_w1", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier_login["token"].as_str().unwrap().to_string();

    let prod: Value = client
        .post(format!("{base}/api/products"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "sku": "W1-001",
            "name": "Gula 1kg Wave 1",
            "base_unit": "Kg",
            "buy_price_avg": 14000,
            "sell_price": 18000,
            "stock_qty": 20.0
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let prod_id = prod["id"].as_str().unwrap().to_string();

    // Cashier discount without supervisor_pin -> 403
    let cashier_disc_denied = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&cashier_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 1.0 }],
            "cart_discount_type": "AMOUNT",
            "cart_discount_value": 2000,
            "payments": [{ "method": "CASH", "amount": 16000 }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(cashier_disc_denied.status(), StatusCode::FORBIDDEN);

    // Owner checkout + HTML receipt has real <svg> QR + Owner void without PIN succeeds!
    let owner_sale: Value = client
        .post(format!("{base}/api/sales/checkout"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "items": [{ "product_id": prod_id, "qty": 1.0, "discount_amount": 1000 }],
            "payments": [{ "method": "CASH", "amount": 17000 }]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sale_id = owner_sale["sale"]["id"].as_str().unwrap().to_string();

    let receipt_html = client
        .get(format!(
            "{base}/api/printer/receipt-html/{sale_id}?width=58mm"
        ))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(receipt_html.contains(r#"class="qr-wrap""#));
    assert!(receipt_html.contains("<svg"));
    assert!(!receipt_html.contains("QR: TOKO:"));

    let void_no_pin = client
        .post(format!("{base}/api/sales/{sale_id}/void"))
        .bearer_auth(&owner_token)
        .json(&json!({ "reason": "Batal tanpa PIN oleh owner" }))
        .send()
        .await
        .unwrap();
    assert_eq!(void_no_pin.status(), StatusCode::OK);

    // 6. Backup create -> download -> mutate -> POST /api/backups/upload-restore
    let bak: Value = client
        .post(format!("{base}/api/backups"))
        .bearer_auth(&owner_token)
        .json(&json!({ "note": "Backup sebelum flashdisk restore" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bak_name = bak["file_name"].as_str().unwrap().to_string();
    let bak_bytes = client
        .get(format!("{base}/api/backups/download/{bak_name}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap()
        .to_vec();

    // Mutate product name after backup
    assert_eq!(
        client
            .put(format!("{base}/api/products/{prod_id}"))
            .bearer_auth(&owner_token)
            .json(&json!({
                "sku": "W1-001",
                "name": "NAMA DIUBAH SEMENTARA",
                "base_unit": "Kg",
                "buy_price_avg": 14000,
                "sell_price": 18000,
                "stock_qty": 20.0
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // Cashier forbidden from upload-restore (403)
    let bad_role_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(bak_bytes.clone()).file_name("flashdisk.zip"),
    );
    assert_eq!(
        client
            .post(format!("{base}/api/backups/upload-restore"))
            .bearer_auth(&cashier_token)
            .multipart(bad_role_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    // Non-zip magic rejected (400)
    let bad_magic_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(b"NOT_A_ZIP_ARCHIVE".to_vec()).file_name("fake.zip"),
    );
    assert_eq!(
        client
            .post(format!("{base}/api/backups/upload-restore"))
            .bearer_auth(&owner_token)
            .multipart(bad_magic_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // Valid zip upload-restore restores original product name!
    let good_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(bak_bytes).file_name("from_flashdisk.zip"),
    );
    let restore_resp = client
        .post(format!("{base}/api/backups/upload-restore"))
        .bearer_auth(&owner_token)
        .multipart(good_form)
        .send()
        .await
        .unwrap();
    assert_eq!(restore_resp.status(), StatusCode::OK);
    let manifest: Value = restore_resp.json().await.unwrap();
    assert_eq!(manifest["note"], "Backup sebelum flashdisk restore");

    let restored_prod: Value = client
        .get(format!("{base}/api/products/{prod_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restored_prod["name"], "Gula 1kg Wave 1");

    let _ = mgr.stop().await;
}

#[tokio::test]
async fn wave2_clear_demo_data_and_onboarding_restore_backup() {
    // 1. Server A (PC lama): onboarding + demo data + bank account + create backup .zip
    let (mgr_a, base_a, ws_base_a, client) = spawn_test_server().await;

    let ob_a: Value = client
        .post(format!("{base_a}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Lama Sejahtera",
            "tagline": "Sejak 2018",
            "address": "Jl. Pahlawan No. 99",
            "phone": "081299990000",
            "owner_name": "Pak Hendra",
            "owner_username": "hendra",
            "owner_password": "Password123!",
            "owner_pin": "123456",
            "seed_demo": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token_a = ob_a["token"].as_str().unwrap().to_string();

    // Tambah rekening toko & akun kasir/manajer untuk uji RBAC clear-demo
    assert_eq!(
        client
            .post(format!("{base_a}/api/bank-accounts"))
            .bearer_auth(&owner_token_a)
            .json(&json!({
                "bank_name": "BRI",
                "account_number": "0011223344",
                "account_holder": "Pak Hendra",
                "is_default": true,
                "is_active": true
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .post(format!("{base_a}/api/users"))
            .bearer_auth(&owner_token_a)
            .json(&json!({
                "username": "manajer_w2",
                "full_name": "Manajer Wave 2",
                "role": "MANAGER",
                "password": "Password123!",
                "pin": "222222"
            }))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let mgr_login: Value = client
        .post(format!("{base_a}/api/auth/login"))
        .json(&json!({ "username": "manajer_w2", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mgr_token_a = mgr_login["token"].as_str().unwrap().to_string();

    // Buat backup PC lama sebelum clear-demo
    let bak: Value = client
        .post(format!("{base_a}/api/backups"))
        .bearer_auth(&owner_token_a)
        .json(&json!({ "note": "Pindah ke PC Kasir Baru" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bak_name = bak["file_name"].as_str().unwrap().to_string();
    let bak_bytes = client
        .get(format!("{base_a}/api/backups/download/{bak_name}"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap()
        .to_vec();

    // 2. Uji POST /api/store/clear-demo: Manajer -> 403, Pemilik -> 200 + WS stock_updated
    assert_eq!(
        client
            .post(format!("{base_a}/api/store/clear-demo"))
            .bearer_auth(&mgr_token_a)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    let (mut ws_a, _) =
        tokio_tungstenite::connect_async(format!("{ws_base_a}/ws?token={owner_token_a}"))
            .await
            .expect("connect desktop ws");
    let _ = tokio::time::timeout(Duration::from_secs(3), ws_a.next()).await;

    let clear_resp = client
        .post(format!("{base_a}/api/store/clear-demo"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap();
    assert_eq!(clear_resp.status(), StatusCode::OK);
    let clear_json: Value = clear_resp.json().await.unwrap();
    assert_eq!(clear_json["ok"], true);

    // Pastikan event WS stock_updated (reason: clear_demo) terkirim
    let ws_frame = tokio::time::timeout(Duration::from_secs(3), ws_a.next())
        .await
        .expect("ws event timeout")
        .expect("ws stream")
        .expect("ws frame");
    let WsMsg::Text(txt) = ws_frame else {
        panic!("expected text frame");
    };
    let ev: Value = serde_json::from_str(&txt).unwrap();
    assert_eq!(ev["event"], "stock_updated");
    assert_eq!(ev["reason"], "clear_demo");

    // Produk/kategori/pelanggan/transaksi kosong, tapi profil toko, rekening, users, audit_logs tetap utuh!
    let prods_after: Value = client
        .get(format!("{base_a}/api/products"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(prods_after["total"], 0);

    let store_after: Value = client
        .get(format!("{base_a}/api/store"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(store_after["name"], "Toko Lama Sejahtera");

    let banks_after: Vec<Value> = client
        .get(format!("{base_a}/api/bank-accounts"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(banks_after.len(), 1);

    let audit_after: Value = client
        .get(format!("{base_a}/api/audit?action=CLEAR_DEMO_DATA"))
        .bearer_auth(&owner_token_a)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(audit_after["total"], 1);

    // Server A sudah onboarded -> POST /api/onboarding/restore-backup WAJIB ditolak 403 Forbidden!
    let blocked_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(bak_bytes.clone()).file_name("lama.zip"),
    );
    assert_eq!(
        client
            .post(format!("{base_a}/api/onboarding/restore-backup"))
            .multipart(blocked_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    let _ = mgr_a.stop().await;

    // 3. Server B (PC kasir baru, belum onboarding): pulihkan backup lewat POST /api/onboarding/restore-backup tanpa login!
    let (mgr_b, base_b, _ws_base_b, client_b) = spawn_test_server().await;

    let ob_status_b: Value = client_b
        .get(format!("{base_b}/api/onboarding/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ob_status_b["onboarding_completed"], false);

    // Non-ZIP magic ditolak 400 Bad Request
    let bad_zip_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(b"BUKAN_ZIP".to_vec()).file_name("rusak.zip"),
    );
    assert_eq!(
        client_b
            .post(format!("{base_b}/api/onboarding/restore-backup"))
            .multipart(bad_zip_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // Valid ZIP dari PC lama dipulihkan tanpa header Authorization
    let restore_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(bak_bytes.clone()).file_name("pc_lama.zip"),
    );
    let restore_resp = client_b
        .post(format!("{base_b}/api/onboarding/restore-backup"))
        .multipart(restore_form)
        .send()
        .await
        .unwrap();
    assert_eq!(restore_resp.status(), StatusCode::OK);
    let manifest_b: Value = restore_resp.json().await.unwrap();
    assert_eq!(manifest_b["note"], "Pindah ke PC Kasir Baru");

    // Status onboarding sekarang selesai, dan panggilan ulang ke /api/onboarding/restore-backup WAJIB 403!
    let ob_status_b_after: Value = client_b
        .get(format!("{base_b}/api/onboarding/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ob_status_b_after["onboarding_completed"], true);
    assert_eq!(ob_status_b_after["store_name"], "Toko Lama Sejahtera");

    let second_try_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(bak_bytes).file_name("pc_lama_lagi.zip"),
    );
    assert_eq!(
        client_b
            .post(format!("{base_b}/api/onboarding/restore-backup"))
            .multipart(second_try_form)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    // Pengguna dari PC lama bisa langsung login dan melihat seluruh 24 barang demo + rekening BRI
    let login_b: Value = client_b
        .post(format!("{base_b}/api/auth/login"))
        .json(&json!({ "username": "hendra", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let token_b = login_b["token"]
        .as_str()
        .expect("token restored")
        .to_string();

    let prods_b: Value = client_b
        .get(format!("{base_b}/api/products"))
        .bearer_auth(&token_b)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(prods_b["total"], 24);

    let _ = mgr_b.shutdown().await;
}

#[tokio::test]
async fn v111_wifi_loopback_cycle_display_replay_online_presence_and_logo_endpoints() {
    let dir = std::env::temp_dir().join(format!("sakutoko-v111-test-{}", uuid::Uuid::new_v4()));
    let db = Database::open_at_dir(&dir).expect("buka DB test v1.1.1");
    let mgr = WifiServerManager::new(db, None, "0.0.0.0", 0).expect("init manager");

    // 1. Start LAN listener pada 0.0.0.0:0
    let st_lan = mgr
        .start_with_host("0.0.0.0", 0)
        .await
        .expect("start LAN listener");
    assert!(st_lan.running);
    assert!(st_lan.lan_enabled);
    assert_eq!(st_lan.local_port, st_lan.port);
    let port = st_lan.port;
    let base = format!("http://127.0.0.1:{port}");
    let ws_base = format!("ws://127.0.0.1:{port}");
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .expect("client");

    // Version harus 1.1.1
    let health: Value = client
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], true);
    assert_eq!(health["version"], "1.1.1");

    // 2. Onboarding + cek has_demo_data
    let ob: Value = client
        .post(format!("{base}/api/onboarding/complete"))
        .json(&json!({
            "store_name": "Toko Uji v1.1.1",
            "tagline": "Cepat & Rapi",
            "address": "Jl. Mawar No. 1",
            "phone": "08123450000",
            "owner_name": "Pemilik Uji",
            "owner_username": "owner",
            "owner_password": "Password123!",
            "owner_pin": "123456",
            "seed_demo": true
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let owner_token = ob["token"].as_str().expect("owner token").to_string();

    let store_seeded: Value = client
        .get(format!("{base}/api/store"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(store_seeded["has_demo_data"], true);

    // Buat akun kasir untuk uji RBAC delete logo
    let _ = client
        .post(format!("{base}/api/users"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "username": "kasir_v111",
            "full_name": "Kasir Uji",
            "role": "CASHIER",
            "password": "Password123!",
            "pin": "654321",
            "phone": "08120000"
        }))
        .send()
        .await
        .unwrap();
    let cashier_login: Value = client
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "username": "kasir_v111", "password": "Password123!" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cashier_token = cashier_login["token"].as_str().unwrap().to_string();

    // 3. Unggah logo toko valid (1x1 PNG)
    let tiny_png: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    let logo_form = reqwest::multipart::Form::new().part(
        "file",
        reqwest::multipart::Part::bytes(tiny_png).file_name("logo.png"),
    );
    let logo_saved: Value = client
        .post(format!("{base}/api/store/logo"))
        .bearer_auth(&owner_token)
        .multipart(logo_form)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let logo_path = logo_saved["relative_path"].as_str().unwrap().to_string();
    assert!(logo_path.starts_with("store/"));

    // Endpoint publik /api/onboarding/status harus mengembalikan logo_path untuk LoginPage
    let ob_status_with_logo: Value = client
        .get(format!("{base}/api/onboarding/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        ob_status_with_logo["logo_path"].as_str(),
        Some(logo_path.as_str())
    );

    // 4. Pairing HP harus mengembalikan store_logo_path di /api/wifi/pair & /api/wifi/me
    let pair_code_resp: Value = client
        .post(format!("{base}/api/wifi/pairing-code"))
        .bearer_auth(&owner_token)
        .json(&json!({
            "role": "CASHIER",
            "permissions": ["mobile_pos"],
            "ttl_secs": 300
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pairing_code = pair_code_resp["pairing_code"].as_str().unwrap().to_string();

    let pair_resp: Value = client
        .post(format!("{base}/api/wifi/pair"))
        .json(&json!({ "pairing_code": pairing_code, "device_name": "HP Kasir 1" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let device_token = pair_resp["token"].as_str().unwrap().to_string();
    let device_id = pair_resp["device"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        pair_resp["store_logo_path"].as_str(),
        Some(logo_path.as_str())
    );

    let me_resp: Value = client
        .get(format!("{base}/api/wifi/me"))
        .bearer_auth(&device_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        me_resp["store_logo_path"].as_str(),
        Some(logo_path.as_str())
    );

    // 5. Status online perangkat nyata (offline sebelum WS, online saat WS tersambung)
    let devs_before: Value = client
        .get(format!("{base}/api/wifi/devices"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(devs_before[0]["id"], device_id);
    assert_eq!(devs_before[0]["online"], false);

    // Koneksi WS Desktop internal tidak boleh dihitung sebagai HP terhubung di connected_clients
    let (mut desktop_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={owner_token}"))
            .await
            .expect("connect desktop ws");
    let _ = tokio::time::timeout(Duration::from_secs(3), desktop_ws.next())
        .await
        .expect("desktop connected frame");
    let status_desktop_only: Value = client
        .get(format!("{base}/api/wifi/status"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status_desktop_only["connected_clients"], 0);

    let (mut phone_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={device_token}"))
            .await
            .expect("connect phone ws");
    let _ = tokio::time::timeout(Duration::from_secs(3), phone_ws.next())
        .await
        .expect("phone connected frame");

    let status_with_phone: Value = client
        .get(format!("{base}/api/wifi/status"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status_with_phone["connected_clients"], 1);

    let devs_online: Value = client
        .get(format!("{base}/api/wifi/devices"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(devs_online[0]["online"], true);
    assert!(mgr.list_devices().unwrap()[0].online);

    // 6. Display snapshot caching & replay saat tablet baru tersambung
    let disp_info: Value = client
        .get(format!("{base}/api/wifi/display-info"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let display_token = disp_info["display_token"].as_str().unwrap().to_string();

    let pub_resp = client
        .post(format!("{base}/api/wifi/display"))
        .bearer_auth(&owner_token)
        .json(&json!({ "mode": "cart", "grand_total": 42000 }))
        .send()
        .await
        .unwrap();
    assert_eq!(pub_resp.status(), StatusCode::OK);

    let (mut display_ws, _) =
        tokio_tungstenite::connect_async(format!("{ws_base}/ws?token={display_token}"))
            .await
            .expect("connect display ws after broadcast");
    let first_frame = tokio::time::timeout(Duration::from_secs(3), display_ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let WsMsg::Text(first_txt) = first_frame else {
        panic!("expected connected frame");
    };
    assert_eq!(
        serde_json::from_str::<Value>(&first_txt).unwrap()["event"],
        "connected"
    );

    let replay_frame = tokio::time::timeout(Duration::from_secs(3), display_ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let WsMsg::Text(replay_txt) = replay_frame else {
        panic!("expected replayed display_cart_updated frame");
    };
    let replay_json: Value = serde_json::from_str(&replay_txt).unwrap();
    assert_eq!(replay_json["event"], "display_cart_updated");
    assert_eq!(replay_json["snapshot"]["grand_total"], 42000);
    assert_eq!(replay_json["replayed"], true);

    // 7. Thermal receipt HTML harus menyematkan base64 data:image/webp;base64,...
    let sales_list: Value = client
        .get(format!("{base}/api/sales"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let first_sale_id = sales_list["items"][0]["id"].as_str().unwrap().to_string();
    let receipt_html = client
        .get(format!("{base}/api/printer/receipt-html/{first_sale_id}"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(receipt_html.contains("data:image/webp;base64,"));
    assert!(!receipt_html.contains("/api/media/"));

    // 8. Matikan WiFi (stop) -> beralih ke loopback-only 127.0.0.1:{port},
    //    putus klien WS remote, TETAP layani HTTP lokal Desktop!
    let st_stopped = mgr.stop().await.expect("stop wifi to loopback-only");
    assert!(!st_stopped.running);
    assert!(!st_stopped.lan_enabled);
    assert!(st_stopped.is_loopback_only);
    assert_eq!(st_stopped.host, "127.0.0.1");
    assert_eq!(st_stopped.bind_addr, format!("127.0.0.1:{port}"));
    assert_eq!(st_stopped.port, port);
    assert_eq!(st_stopped.local_port, port);
    assert_eq!(st_stopped.connected_clients, 0);
    assert!(!mgr.list_devices().unwrap()[0].online);

    // HTTP lokal Desktop (/api/health & /api/media/{logo}) tetap responsif 200 OK!
    let health_loopback = client
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(health_loopback.status(), StatusCode::OK);

    let media_loopback = client
        .get(format!("{base}/api/media/{logo_path}"))
        .send()
        .await
        .unwrap();
    assert_eq!(media_loopback.status(), StatusCode::OK);

    // 9. DELETE /api/store/logo (Kasir ditolak 403, Pemilik berhasil)
    let del_cashier = client
        .delete(format!("{base}/api/store/logo"))
        .bearer_auth(&cashier_token)
        .send()
        .await
        .unwrap();
    assert_eq!(del_cashier.status(), StatusCode::FORBIDDEN);

    let del_owner: Value = client
        .delete(format!("{base}/api/store/logo"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(del_owner["logo_path"].is_null());

    let ob_status_no_logo: Value = client
        .get(format!("{base}/api/onboarding/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(ob_status_no_logo["logo_path"].is_null());

    // 10. Nyalakan ulang WiFi (start) pada port yang SAMA -> nol bentrok AddrInUse!
    let st_restarted = mgr.start(port).await.expect("restart LAN on same port");
    assert!(st_restarted.running);
    assert!(st_restarted.lan_enabled);
    assert_eq!(st_restarted.port, port);
    assert_eq!(
        client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );

    // 11. Cek field agregat periode pada /api/cash-entries dan /api/purchases
    let cash_res: Value = client
        .get(format!("{base}/api/cash-entries?page=1&page_size=1"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cash_res["items"].as_array().unwrap().len(), 1);
    assert_eq!(cash_res["total"], 3);
    assert_eq!(cash_res["total_in"], 0);
    assert_eq!(cash_res["total_out"], 75000);
    assert_eq!(cash_res["net"], -75000);

    let po_res: Value = client
        .get(format!("{base}/api/purchases?page=1&page_size=1"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(po_res["total"], 1);
    assert_eq!(po_res["total_amount"], 1_200_000);
    assert_eq!(po_res["total_paid"], 500_000);
    assert_eq!(po_res["total_debt"], 700_000);

    // 12. Clear demo data -> has_demo_data jadi false & safety_backup dikembalikan
    let cleared_res: Value = client
        .post(format!("{base}/api/store/clear-demo"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cleared_res["ok"], true);
    assert!(cleared_res["safety_backup"]
        .as_str()
        .unwrap()
        .ends_with(".zip"));

    let store_after: Value = client
        .get(format!("{base}/api/store"))
        .bearer_auth(&owner_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(store_after["has_demo_data"], false);

    let _ = mgr.shutdown().await;
}

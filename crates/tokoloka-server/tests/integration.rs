use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{header, Client, StatusCode};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tokoloka_core::db::Database;
use tokoloka_server::WifiServerManager;

async fn spawn_test_server() -> (WifiServerManager, String, String, Client) {
    let dir = std::env::temp_dir().join(format!("tokoloka-srv-test-{}", uuid::Uuid::new_v4()));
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
        .get(format!("{base}/api/backups/download/..%2Ftokoloka.db"))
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

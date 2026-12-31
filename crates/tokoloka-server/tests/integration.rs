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

# Arsitektur Sistem TokoLoka

Dokumen ini menjelaskan rancangan teknis **TokoLoka** agar mudah dipelihara, diaudit keamanannya, dan dikembangkan di masa depan.

---

## 1. Gambaran Umum Workspace

TokoLoka memisahkan logika bisnis inti, server WiFi lokal, wrapper desktop Windows, dan antarmuka web secara tegas:

```text
TokoLoka/
├── Cargo.toml                     # Workspace Rust (default-members: core & server)
├── crates/
│   ├── tokoloka-core/             # Engine bisnis murni (bebas GUI / bebas WebKitGTK)
│   │   ├── migrations/            # 001_init.sql .. 004_rnd_phase2.sql (skema v4)
│   │   └── src/                   # db, auth, store, products, sales, inventory, reports,
│   │                              # excel, media, printer, backup, models, error
│   └── tokoloka-server/           # Server LAN Axum (REST /api/* + WebSocket /ws + static SPA)
├── src-tauri/                     # Wrapper tipis Tauri v2 Windows (.exe + NSIS + portable)
├── web/                           # React 19 + TypeScript + Vite + Tailwind CSS v4 (desktop & HP)
├── scripts/
│   └── legacy_jayamakmur_to_excel.py  # Konverter SQL MySQL JayaMakmur -> .xlsx
└── docs/                          # Dokumentasi pengguna, arsitektur, performa
```

### Mengapa `tokoloka-core` bebas dependensi GUI?
1. Semua uji unit, migrasi SQLite, perhitungan HPP, Excel, WebP, ESC/POS, dan backup dapat dijalankan cepat di Linux CI (`cargo test -p tokoloka-core`) tanpa perlu memasang `webkit2gtk`.
2. Desktop (Tauri) dan server LAN (Axum) memakai **satu sumber kebenaran** logika bisnis yang sama — mencegah perbedaan perilaku antara kasir PC dan kasir HP.

---

## 2. Diagram Arsitektur & Alur Data

```mermaid
flowchart LR
    subgraph Desktop["PC Kasir (Windows)"]
        UI_PC["React 19 WebView2<br/>(isTauri() = true)"]
        TAURI["src-tauri<br/>(IPC Commands & WinSpool)"]
        SRV["tokoloka-server<br/>(Axum HTTP + WS)"]
        CORE["tokoloka-core<br/>(Rust Engine)"]
        DB[("SQLite WAL + FTS5<br/>tokoloka.db")]
        MEDIA["media/products/*.webp<br/>(SHA-256 dedup)"]
        BAK["backups/*.zip<br/>(VACUUM INTO + SHA-256)"]
    end

    subgraph LAN["Jaringan WiFi Toko (Offline / Tanpa Internet)"]
        HP["Browser HP<br/>(MobileCompanionPage)"]
        PRN["Printer Thermal<br/>(58mm / 80mm ESC/POS)"]
        HID["Scanner USB/BT HID"]
    end

    HID --> UI_PC
    UI_PC -- "Tauri invoke" --> TAURI
    UI_PC -. "WS /ws event" .-> SRV
    TAURI --> CORE
    TAURI --> PRN
    TAURI --> SRV
    HP -- "REST /api/* + Bearer<br/>WebSocket /ws" --> SRV
    SRV --> CORE
    CORE --> DB
    CORE --> MEDIA
    CORE --> BAK
```

---

## 3. Dual-Transport Client (`web/src/lib/api.ts`)

Satu codebase React 19 melayani dua mode akses sekaligus:

| Lingkungan | Deteksi | Jalur Panggilan Data | Jalur Real-time |
| :--- | :--- | :--- | :--- |
| **Aplikasi Desktop `.exe`** | `isTauri() === true` | Tauri IPC `invoke()` langsung ke `tokoloka-core` | WebSocket lokal ke `tokoloka-server` saat server WiFi aktif |
| **Browser HP via WiFi / Dev Server** | `isTauri() === false` | REST JSON `/api/*` dengan `Authorization: Bearer <token>` | WebSocket `/ws` dengan auto-reconnect |

Server Axum juga melayani build statis `web/dist` (fallback SPA ke `index.html`) serta mengaktifkan kompresi **Gzip / Brotli** dan header cache *immutable* untuk `/assets/*`.

---

## 4. Strategi Lokasi Data (Mode Terpasang vs Portable)

Urutan penentuan direktori data oleh `tokoloka-core`:

1. **Override Environment (`TOKOLOKA_DATA_DIR`)** — digunakan untuk pengujian otomatis, Linux, dan mode server standalone (`--data-dir`).
2. **Mode Portable (`portable.flag`)** — jika terdapat file `portable.flag` tepat di sebelah executable (`tokoloka.exe`), seluruh data disimpan di `./data/` di folder yang sama. Cocok untuk flashdisk dan migrasi antar PC.
3. **Mode Standar Windows (`%APPDATA%\TokoLoka\`)** — aktif bila tidak ada `portable.flag`, menjaga data terpisah dari folder program sehingga update installer tidak menghapus database toko.

Struktur isi direktori data:
```text
<data_dir>/
├── tokoloka.db        # Database utama SQLite (mode WAL)
├── tokoloka.db-wal    # Write-Ahead Log
├── tokoloka.db-shm    # Shared-memory index WAL
├── media/
│   ├── logo.webp      # Logo toko terkompresi
│   └── products/      # <sha256>.webp & <sha256>_thumb.webp
└── backups/
    └── tokoloka_*.zip # Backup terverifikasi SHA-256
```

---

## 5. Model Keamanan & Privasi

### A. Autentikasi & Password / PIN
- Password pengguna dan PIN 6-digit supervisor/kasir di-hash dengan **Argon2id** menggunakan salt acak per pengguna.
- Tidak ada kredensial plaintext disimpan di SQLite, file konfigurasi, maupun hasil backup.
- Pada mode migrasi legacy (`scripts/legacy_jayamakmur_to_excel.py`), hash password lama (`$2y$...`) **tidak pernah** diekspor ke `.xlsx`.

### B. Kontrol Akses Berbasis Peran (RBAC)
| Peran | Hak Akses Utama |
| :--- | :--- |
| **OWNER** | Akses penuh: profil toko, pengguna & PIN, HPP/margin, laba rugi, audit log, backup/restore, cabut perangkat WiFi. |
| **MANAGER** | Manajemen produk, stok, pembelian, opname, retur/void (ber-PIN), laporan operasional (tanpa ubah Owner/restore penuh). |
| **CASHIER** | Transaksi POS, buka/tutup shift, tahan/panggil nota, cek produk & pelanggan. Kolom **HPP & margin disembunyikan**. |

### C. Keamanan Pairing WiFi Lokal & WebSocket
```mermaid
sequenceDiagram
    participant PC as Desktop POS (OWNER/MANAGER)
    participant SRV as tokoloka-server (Axum)
    participant DB as SQLite (paired_devices)
    participant HP as Browser HP

    PC->>SRV: Buat pairing code (izin: scanner_only / opname / dll)
    SRV-->>PC: Kode 6-digit HMAC (TTL 5 menit, sekali pakai) + QR SVG
    HP->>SRV: Buka /pair?code=XXXXXX & kirim nama perangkat
    SRV->>SRV: Verifikasi HMAC, cek TTL, cek belum dipakai
    SRV->>DB: Tandai kode terpakai + simpan SHA-256(token 256-bit)
    SRV-->>HP: Kembalikan bearer token acak 256-bit (sekali tampil)
    HP->>SRV: REST /api/* & WS /ws (Bearer token)
    SRV->>DB: Cek hash token, revoked_at IS NULL, dan izin endpoint
    PC->>SRV: Cabut Akses (Revoke device)
    SRV->>DB: Set revoked_at = NOW()
    SRV-->>HP: Putus WebSocket & tolak request berikutnya (401/403)
```

- Kode pairing ditandatangani HMAC, berumur pendek (5 menit), dan **hangus setelah 1× pakai**.
- Token perangkat HP berentropi 256-bit dan **hanya hash SHA-256**-nya yang disimpan di SQLite.
- Hak akses granular ditegakkan per endpoint: `scanner_only`, `stock_view`, `stock_opname`, `mobile_pos`.
- Header keamanan HTTP dasar dipasang (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, pembatasan CORS LAN/same-origin).

### D. Integritas Keuangan & Audit Log
- `stock_movements` bersifat **append-only** (buku besar mutasi stok mencatat `qty_before`, `qty_delta`, `qty_after`).
- `sale_items` menyimpan `unit_cost_snapshot` (HPP saat transaksi terjadi) sehingga perubahan harga beli di masa depan tidak merusak laporan Laba Rugi historis.
- `audit_logs` merekam aksi sensitif: void, retur, penyesuaian stok, perubahan harga, diskon besar, login, backup, dan restore.
- Setiap backup `.zip` memuat `manifest.json` berisi checksum SHA-256 semua berkas; proses restore selalu memverifikasi checksum + `PRAGMA integrity_check` serta membuat snapshot `before_restore_*.zip` lebih dulu.

---

## 6. Submodul I/O Native (`tokoloka-core`)

- **`excel.rs`** — `rust_xlsxwriter` untuk template & export bergaya (frozen pane, format `#,##0`, rumus `SUM`) + `calamine` untuk preview/import `.xlsx/.xls/.ods` serta fallback `.csv`.
- **`media.rs`** — Validasi *magic bytes* (JPEG/PNG/WebP/GIF/BMP, batas 10 MB), resize 600×600 & 240×240, encode WebP, penyimpanan *content-addressed* berbasis SHA-256.
- **`printer.rs`** — Generator byte mentah ESC/POS (58mm 32 kolom / 80mm 48 kolom, potong parsial, tendang laci kasir, halaman tes thermal), HTML cetak thermal/A4 (*terbilang* Rupiah), format teks WhatsApp (`format_whatsapp_receipt`, `format_whatsapp_debt_reminder`), payload QR `TOKO|INV|TGL|TOT`, dan grid label barcode SVG (EAN-13 / Code128).
- **`backup.rs`** — Live snapshot `VACUUM INTO` tanpa memblokir transaksi aktif, indikator `backup_health` (peringatan jika > 24 jam), rotasi harian 14 arsip, verifikasi SHA-256 & `integrity_check`.

---

## 7. Fitur Lanjutan Fase 2 (`004_rnd_phase2.sql`, Skema v4)

- **Layar Pembeli (*Customer Display*) Terisolasi:**
  - Same-PC: `BroadcastChannel('tokoloka-display')` + `localStorage` snapshot (nol login, nol latency jaringan).
  - Tablet/HP WiFi: endpoint `GET /api/wifi/display-info` menerbitkan `display_token` tersimpan di `app_kv` (`wifi_display_token`, diverifikasi SHA-256 konstan-waktu). Koneksi `/ws?token=<display_token>` berstatus `client_type: "display"` (*read-only* — **hanya** menerima event `display_cart_updated` dan mendapat `401` di semua endpoint `/api/*`).
- **Produk Paket / Bundle (BOM Sederhana):** `product_bundles` memetakan komponen non-bundle; melarang *self-reference* & *nested bundle*. Saat checkout, HPP paket di-snapshot dari jumlah `buy_price_avg * qty` komponen dan stok komponen dipotong atomik (`SALE_BUNDLE`), lalu dikembalikan saat `void_sale` / retur (`restock=true`). `bundle_items[*].component_buy_price_avg` ikut disaring menjadi `0` untuk peran `CASHIER` & HP pairing.
- **Poin Member (Loyalty):** `customers.points` + buku besar `point_transactions` + pengaturan `loyalty_enabled`, `loyalty_earn_per_rp`, `loyalty_point_value_rp`. Penukaran poin mengurangi dasar pajak sebelum checkout dan dibalik tepat saat `void_sale`.
- **Pencarian Tahan Salah Ketik (*Fuzzy Fallback*):** Bila FTS5 mengembalikan `0` baris untuk kueri ≥ 3 karakter, `products::list_products` menjalankan scoring Damerau-Levenshtein (OSA) + subsequence terbatas (`LIMIT 5000`) dan menandai `PagedResult.fuzzy_matched = true`.
- **Saran Restock PO & Optimizer Database:** `reports::reorder_suggestions` memakai `INDEXED BY idx_products_low_stock` untuk mengelompokkan barang menipis per suplier terakhir (termasuk ekspor `draft_po_tokoloka.xlsx`); `db::optimize_database` menjalankan `PRAGMA optimize`, `ANALYZE`, `wal_checkpoint(TRUNCATE)`, `VACUUM`, dan `integrity_check`.

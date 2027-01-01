# Indexing & Performa SQLite SakuToko

Dokumen ini mencatat konfigurasi PRAGMA SQLite, strategi indexing (FTS5, *composite index*, dan *partial index*), serta hasil nyata `EXPLAIN QUERY PLAN`, benchmark **25.000 SKU**, dan pengukuran kompresi HTTP pada server WiFi lokal.

> **Status Pengukuran:** Diverifikasi langsung menggunakan `sqlite3` (3.45.1) pada salinan database hasil migrasi & seed demo `sakutoko-server` yang diperbesar menjadi **25.000 produk**, **20.011 penjualan**, dan **60.236 mutasi stok** (ukuran DB: **31,58 MB**). Seluruh 10 query utama berjalan **< 0,20 ms median** tanpa *full table scan* yang tidak diinginkan.

---

## 1. Konfigurasi PRAGMA SQLite

Nilai diverifikasi aktif pada koneksi database `sakutoko.db`:

| PRAGMA | Nilai | Fungsi |
| :--- | :--- | :--- |
| `journal_mode` | `wal` | Pembacaan & penulisan berjalan paralel; tahan mati lampu mendadak. |
| `synchronous` | `1` (`NORMAL`) | Cepat & aman dari korupsi dalam mode WAL. |
| `foreign_keys` | `1` (`ON`) | Menjaga integritas relasi (produk, kategori, item transaksi, ledger stok). |
| `busy_timeout` | `5000` | Menunggu hingga 5 detik bila desktop & server WiFi menulis bersamaan. |
| `cache_size` | `-16000` (~16 MB) | Cache halaman hemat memori untuk PC kasir RAM 4 GB. |
| `temp_store` | `2` (`MEMORY`) | Pengurutan & agregasi sementara langsung di RAM. |
| `mmap_size` | `67108864` (64 MB) | Memory-mapped I/O untuk pembacaan katalog berkecepatan tinggi. |

---

## 2. Strategi Index (`migrations/002_fts_and_indexes.sql`)

- **FTS5 Eksternal (`products_fts`)**: Mengindeks `name`, `sku`, `barcode`, `rack_location`, dan `description` dengan tokenizer `unicode61 remove_diacritics 2`, disinkronkan otomatis lewat trigger `AFTER INSERT / UPDATE / DELETE`.
- **Composite Indexes**: Mempercepat filter + pengurutan tanggal/nama tanpa scan luas (`idx_sales_created_status`, `idx_sales_customer_created`, `idx_stock_movements_product_created`, `idx_products_category_active`, `idx_audit_logs_created_action`, dsb.).
- **Partial Indexes** (ukuran kecil & selektivitas tinggi):
  - `idx_products_active_barcode` (`UNIQUE` pada barcode produk aktif non-kosong)
  - `idx_product_units_barcode` (`UNIQUE` pada barcode multi-satuan non-kosong)
  - `idx_products_low_stock` (`WHERE is_active = 1 AND stock_qty <= min_stock`)
  - `idx_products_expiry` (`WHERE is_active = 1 AND expired_date IS NOT NULL AND expired_date != ''`)
  - `idx_sales_pending_debt` (`WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0`)
  - `idx_sales_held` (`WHERE status = 'HOLD'`)
  - `idx_purchases_pending_debt`, `idx_shifts_open`, `idx_customers_debt`, `idx_suppliers_debt`, `idx_paired_devices_active`

> **Catatan Penting Partial Index Barcode:** Predikat query **harus** menyertakan `AND barcode IS NOT NULL AND barcode != ''` (sudah diterapkan di `products.rs::lookup_by_barcode`). Saat diuji tanpa predikat tersebut, SQLite gagal membuktikan parameter `?` memenuhi kondisi partial index sehingga jatuh ke `SCAN products` (**3,763 ms**). Dengan predikat penuh, query langsung memakai `idx_products_active_barcode` (**0,010 ms** — **~376× lebih cepat**).

---

## 3. Hasil `EXPLAIN QUERY PLAN` & Benchmark 25.000 SKU

Data uji (hasil `ANALYZE` aktif):
- **Produk:** `25.000` baris (termasuk 24 demo + 212 hasil migrasi nyata `jayw9489_db_jayamakmur.sql` + sintetis ritel Indonesia)
- **Penjualan (`sales`):** `20.011` baris
- **Kartu Stok (`stock_movements`):** `60.236` baris
- **Waktu muat massal:** `2,03 dtk` (25.000 produk beserta sync trigger FTS5) + `1,51 dtk` (20k sales + 60k stock movements)
- **Pengukuran:** 5 iterasi pemanasan + 100 iterasi eksekusi per query (median & p95 dalam milidetik)

| Query | Baris | Median | p95 | Rencana Eksekusi (`EXPLAIN QUERY PLAN`) |
| :--- | ---: | ---: | ---: | :--- |
| Lookup barcode aktif (`products.rs`) | 1 | **0,010 ms** | 0,068 ms | `SEARCH products USING INDEX idx_products_active_barcode (barcode=?)` |
| Kartu stok 1 produk (dari 60.236 baris) | 3 | **0,014 ms** | 0,016 ms | `SEARCH stock_movements USING INDEX idx_stock_movements_product_created (product_id=?)` |
| Peringatan kedaluwarsa (`<= 30 hari`) | 12 | **0,028 ms** | 0,036 ms | `SEARCH products USING INDEX idx_products_expiry (expired_date>? AND expired_date<?)` |
| Piutang pelanggan belum lunas | 50 | **0,087 ms** | 0,130 ms | `SCAN sales USING INDEX idx_sales_pending_debt` |
| Daftar nota ditahan (`HOLD`) | 50 | **0,089 ms** | 0,129 ms | `SCAN sales USING INDEX idx_sales_held` |
| FTS5 SKU bertanda hubung (`"TLK-12345"*`) | 1 | **0,091 ms** | 0,190 ms | `SCAN f VIRTUAL TABLE INDEX 0:M5` → `SEARCH p USING INTEGER PRIMARY KEY (rowid=?)` |
| Penjualan selesai bulan berjalan | 50 | **0,094 ms** | 0,142 ms | `SEARCH sales USING INDEX idx_sales_created_status (created_at>?)` |
| Daftar produk aktif per kategori (urut nama) | 50 | **0,103 ms** | 0,148 ms | `SEARCH products USING INDEX idx_products_category_active (category_id=? AND is_active=?)` |
| Peringatan stok menipis (`INDEXED BY`) | 12 | **0,153 ms** | 0,260 ms | `SCAN products USING INDEX idx_products_low_stock` + `USE TEMP B-TREE FOR ORDER BY` |
| FTS5 prefix nama (`"beras"*`) | 30 | **0,199 ms** | 0,481 ms | `SCAN f VIRTUAL TABLE INDEX 0:M5` → `SEARCH p USING INTEGER PRIMARY KEY (rowid=?)` |

### Ringkasan Temuan
- **0 full table scan** pada seluruh 10 query operasional inti.
- `SCAN ... USING INDEX idx_sales_held`, `idx_sales_pending_debt`, dan `idx_products_low_stock` adalah pemindaian **partial index mungil** (hanya menyentuh baris yang cocok: ~50–750 baris dari 20.000–25.000), bukan tabel utama.
- Pencarian `stock_movements` pada 60 ribu baris hanya **14 mikrodetik** berkat index komposit `(product_id, created_at DESC)`.

---

## 4. Kompresi Respons HTTP & Caching Aset (`sakutoko-server`)

Diukur langsung melalui `sakutoko-server --web-dist web/dist`:

| Pengujian | Ukuran Mentah | Ukuran Terkompresi | Hemat | Header Cache |
| :--- | ---: | ---: | ---: | :--- |
| `GET /assets/PosPage-C-MnZylH.js` (`Accept-Encoding: gzip`) | 68.396 B | **17.588 B** | **74,3%** | `public, max-age=31536000, immutable` |
| `GET /assets/PosPage-C-MnZylH.js` (`Accept-Encoding: br`) | 68.396 B | **18.328 B** | **73,2%** | `public, max-age=31536000, immutable` |
| `GET /pair?code=123456` (SPA fallback) | — | — | — | `no-cache` |

Total ukuran build produksi `web/dist`: **1,7 MB** (dibagi per halaman *lazy-loaded* sehingga halaman awal POS & HP Companion tetap sangat cepat di WiFi toko).

---

## 5. Verifikasi Keamanan & Migrasi Data Nyata

Pengujian end-to-end terhadap binary standalone `sakutoko-server`:

- Header keamanan aktif pada `/api/health`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
- Pairing WiFi 6-digit sekali pakai: kode salah → `401`, kode benar → `200`, pemakaian ulang kode → `401`, HP mengakses `/api/backups` → `403`, setelah `Revoke` → REST `401` dan handshake WebSocket `/ws` ditolak `401 Unauthorized` (sementara Owner → `101 Switching Protocols`).
- Uji roundtrip migrasi `scripts/legacy_jayamakmur_to_excel.py` dari dump SQL asli `jayw9489_db_jayamakmur.sql` ke `sakutoko-server`:
  - `products`: **212/212 valid, 0 error**, commit sukses **212 masuk & 7 kategori dibuat otomatis**.
  - `categories_suppliers`: **9/9 valid, 0 error**.
  - `customers`: **7/7 valid, 0 error**.
  - Zero password hash (`$2y$...`) diekspor.
- Backup `.zip` + verifikasi SHA-256 (`POST /api/backups/verify`): `200 OK`.

---

## 6. Verifikasi `EXPLAIN QUERY PLAN` Fitur Fase 2 (Skema v4)

Seluruh query baru Fase 2 (`004_rnd_phase2.sql`) diverifikasi menggunakan index tanpa *full table scan*:

| Query Fase 2 | Rencana Eksekusi (`EXPLAIN QUERY PLAN`) |
| :--- | :--- |
| `reorder_suggestions` (barang menipis non-paket) | `SCAN products USING INDEX idx_products_low_stock` + `USE TEMP B-TREE FOR ORDER BY` |
| `reorder_suggestions` (suplier pembelian terakhir) | `SEARCH pi USING INDEX idx_purchase_items_product (product_id=?)` → `SEARCH pu USING PK (id=?)` → `SEARCH s USING PK (id=?) LEFT-JOIN` |
| `product_bundles` (muat komponen paket) | `SEARCH pb USING PK (bundle_product_id=?)` → `SEARCH p USING PK (id=?)` |
| `product_bundles` (validasi anti *nested bundle*) | `SEARCH product_bundles USING COVERING INDEX idx_product_bundles_component (component_product_id=?)` |
| `point_transactions` (riwayat poin pelanggan) | `SEARCH point_transactions USING INDEX idx_point_transactions_customer (customer_id=?)` |

*(Catatan: `reorder_suggestions` memfilter `pu.status = 'RECEIVED' AND pu.supplier_id IS NOT NULL` pada lookup suplier terakhir; keduanya tetap memakai PK lookup dari hasil `idx_purchase_items_product`.)*

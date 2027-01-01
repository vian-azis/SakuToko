# SakuToko — Handoff & Langkah Lanjutan

Dokumen ini untuk developer/model AI berikutnya yang melanjutkan pengembangan SakuToko.
Baca juga: [ARSITEKTUR.md](ARSITEKTUR.md), [INDEXING_DAN_PERFORMA.md](INDEXING_DAN_PERFORMA.md), [PANDUAN_PENGGUNA.md](PANDUAN_PENGGUNA.md).

## 1. Ringkasan Arsitektur

| Bagian | Lokasi | Keterangan |
|---|---|---|
| Core (logika bisnis + SQLite) | `crates/sakutoko-core` | rusqlite (bundled), migrasi `001`–`004` (schema v4), modul: auth, store, products, sales, inventory, reports, excel, media, printer, backup |
| Server LAN (WiFi companion) | `crates/sakutoko-server` | Axum REST + `/ws`, pairing QR / kode 6 digit (HMAC), bisa jalan standalone: `--host --port --data-dir --web-dist` |
| Desktop app | `src-tauri` | Tauri v2, ±95 command, NSIS installer + Portable, `printer_win.rs` (RAW print Windows). **Punya `[workspace]` sendiri**, tidak ikut root workspace (VM Linux tidak punya webkit2gtk) |
| Frontend | `web/` | React 19 + Vite + Tailwind v4 + TanStack Query + Zustand. Satu codebase untuk desktop (Tauri invoke), HP (REST via WiFi), dan Customer Display (`/display`) |
| CI | `.github/workflows/ci.yml`, `release-windows.yml` | CI: fmt, clippy, test, web build. Release: build `.exe` + Portable `.zip` + `SHA256SUMS.txt` di runner Windows |
| Migrasi data lama | `scripts/legacy_jayamakmur_to_excel.py` | Dump SQL JayaMakmur → Excel template import (212/212 produk valid) |

## 2. Perintah Verifikasi (wajib hijau sebelum push)

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
pnpm --dir web install && pnpm --dir web exec tsc --noEmit && pnpm --dir web build
# Smoke test server lokal (tanpa Tauri):
cargo run -p sakutoko-server -- --host 127.0.0.1 --port 8787 --data-dir /tmp/tk --web-dist ./web/dist
```

Build `.exe` hanya di Windows: `gh workflow run release-windows.yml --ref main` lalu unduh artifact `SakuToko-Windows-x64`.

## 3. Yang Sudah Selesai

**v1.0**
- POS: keranjang, scan barcode, diskon, multi pembayaran, kembalian, hold/resume, void/retur, shift kasir, kasbon (piutang).
- Produk, kategori, supplier, satuan, FTS5 search, gambar produk terkompresi (WebP).
- Stok: stok masuk/keluar/opname, kartu stok (stock movements), stok minimum.
- Excel: import produk/stok (validasi baris + preview), export laporan & master data.
- Laporan: penjualan, laba kotor, produk terlaris, stok menipis, kas shift.
- Printer thermal 58/80mm (ESC/POS RAW di Windows + fallback HTML print).
- Backup/restore otomatis & manual, mode Portable.
- WiFi Mobile Companion: HP scan QR → pairing → katalog/cek stok/scan kamera/kasir dari HP.
- Role OWNER/ADMIN/CASHIER; HPP disembunyikan untuk kasir & device HP.

**Phase 2 (R&D)**
- Customer Display `/display` (BroadcastChannel + `display_token` read-only via WS).
- Produk bundle/paket (BOM sederhana, movement `SALE_BUNDLE`, void/retur mengembalikan stok komponen).
- Poin loyalitas (earn, redeem, reversal saat void).
- Fuzzy search tahan typo (Damerau-Levenshtein, flag `fuzzy_matched`).
- Saran reorder + Draft PO `.xlsx` + share WhatsApp.
- Struk & pengingat kasbon via WhatsApp (`wa.me`).
- ESC/POS test page + kick cash drawer.
- Indikator kesehatan backup, DB optimizer (VACUUM/ANALYZE/integrity_check).
- Verifikasi terakhir: fmt 0 diff, clippy 0 warning, test core 28/28 + server 2/2 (+ printer 4/4), tsc/build bersih, EXPLAIN QUERY PLAN tanpa full scan tak disengaja, benchmark 25k SKU < 0,2 ms/query.

## 4. TODO / Roadmap (urut prioritas)

### P0 — sebelum rilis publik
1. **Uji `.exe` di Windows asli**: install NSIS, SmartScreen, WebView2 bootstrapper (Win10 lama), mode Portable (data di folder app), printer thermal USB nyata, cash drawer, firewall prompt saat WiFi server aktif.
2. **Cek ulang 401 saat first-run boot**: gating sudah ada di `web/src/App.tsx` (`canFetchProtected`, clear stale token). Pastikan tidak ada komponen lain (mis. `AppShell`, hook WS) yang memanggil `/api/auth/me`, `/api/shifts/active`, `/api/store`, `/api/wifi/status` sebelum login. Verifikasi di console browser dengan DB kosong.
3. **Tag rilis `v1.0.0`** + GitHub Release berisi Setup `.exe`, Portable `.zip`, `SHA256SUMS.txt`, changelog.

### P1
4. **Code signing** gratis untuk OSS via SignPath Foundation (kurangi peringatan SmartScreen).
5. **Auto-update** (Tauri updater plugin + signature key, endpoint GitHub Releases) — opsional/opt-in karena app offline.
6. **Kamera HP di LAN butuh HTTPS**: `getUserMedia` diblokir di HTTP non-localhost. Opsi: sertifikat self-signed lokal + instruksi trust, atau fallback input barcode manual / scanner Bluetooth (sudah bisa sebagai keyboard).
7. **Promo/aturan diskon** (beli X gratis Y, happy hour, grosir bertingkat) dan **laporan pajak (PPN)**.
8. **Batch & kedaluwarsa (FEFO)** untuk toko obat/sembako.

### P2
9. **Sinkronisasi multi-PC di LAN** (satu PC master SQLite, PC lain sebagai client lewat sakutoko-server; hindari multi-writer SQLite lewat network share).
10. **PWA offline cache** untuk companion HP.
11. **Test otomatis**: unit test frontend (Vitest) + e2e Playwright memakai `sakutoko-server` standalone.
12. **i18n** (ID default, EN).

## 5. Risiko & Catatan Penting
- `src-tauri` **tidak bisa dikompilasi di VM Linux** ini → setiap perubahan command Tauri harus dicek lewat CI Windows.
- Pin `zip = "=2.2.3"` wajib (kompatibilitas calamine 0.26). Jangan di-upgrade sembarangan.
- Query uang di laporan wajib `CAST(... AS INTEGER)` (uang disimpan sebagai integer rupiah).
- Query stok menipis memakai `INDEXED BY idx_products_low_stock` — kalau index diganti, update query.
- Migrasi baru: tambah file `005_*.sql`, jangan ubah migrasi lama (DB user sudah ter-migrasi).
- Jangan menyalin secret dari repo lama JayaMakmur (SMTP password, Midtrans key) ke repo ini.
- Token display bersifat read-only; HPP selalu di-scrub untuk CASHIER & device — pertahankan di endpoint baru.

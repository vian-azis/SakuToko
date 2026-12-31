# TokoLoka POS 🏪

**Aplikasi Kasir & Manajemen Toko Desktop Super Ringan untuk UMKM Indonesia.**
Dibangun dengan **Tauri v2 + Rust + SQLite (WAL & FTS5) + React 19** — berjalan **100% offline**, tanpa biaya langganan, tanpa perlu install XAMPP/MySQL, dan cukup **~25–45 MB RAM** saat beroperasi.

> TokoLoka berevolusi dari proyek kasir web *JayaMakmur* menjadi aplikasi desktop modern yang siap langsung dipakai pemilik toko sembako, pertanian, bangunan, ATK, kelontong, apotek kecil, maupun grosir eceran.

---

## ✨ Fitur Unggulan

- **⚡ Super Ringan & 100% Offline** — Database SQLite tertanam langsung dengan mode WAL & index FTS5. Cepat bahkan di laptop kasir RAM 4 GB dan aman saat mati lampu.
- **🛒 Kasir POS Cepat (Keyboard + Touchscreen)** — Pencarian instan (termasuk **pencarian tahan salah ketik / fuzzy fallback**), keranjang multi-satuan (Pcs / Lusin / Dus / Kg / Liter), **produk paket/bundle (BOM sederhana)** dengan potong stok komponen otomatis, **harga grosir bertingkat**, **poin member (loyalty)**, diskon item & nota, pajak, tahan/parkir nota (`F4` / `F6`), split payment (Tunai + Transfer + QRIS + Kasbon), retur & void ber-PIN Supervisor.
- **📺 Layar Pembeli (Customer Display)** — Tampilkan keranjang, total besar, dan ucapan terima kasih/kembalian secara langsung di **monitor kedua** (`BroadcastChannel`) maupun **tablet/HP via WiFi lokal** dengan token *read-only*!
- **📱 HP Jadi Scanner Barcode Nirkabel (WiFi Lokal)** — Pindai QR Code dari komputer kasir untuk menyambungkan HP lewat WiFi toko *tanpa internet & tanpa install aplikasi*. Mendukung 4 izin: **Scanner Kasir**, **Cek Stok**, **Stock Opname**, dan **Kasir Mini**.
- **📊 Import & Export Excel + Saran Restock PO Otomatis** — Unduh template `.xlsx` siap pakai (berwarna + lembar Panduan), unggah `.xlsx/.xls/.csv`, cek preview & validasi error baris per baris. Dapatkan **Saran Restock PO otomatis** per suplier lengkap dengan ekspor **Draft PO `.xlsx`**!
- **💬 Kirim Struk & Tagih Kasbon via WhatsApp** — Format teks struk belanja dan pengingat kasbon ramah Indonesia siap dikirim sekali klik melalui `wa.me/62...`.
- **🖼️ Foto Produk Otomatis Hemat Ruang (WebP)** — Gambar JPEG/PNG/BMP hingga 10 MB otomatis diperkecil (600×600 & thumbnail 240×240) dan dikompresi ke WebP dengan deduplikasi SHA-256.
- **🧾 Printer Thermal & Faktur Grosir** — Dukungan HTML Print & perintah mentah **ESC/POS** untuk printer 58mm/80mm (termasuk **halaman tes thermal**, **pulsa buka laci kasir**, dan QR payload struk `TOKO|INV|TGL|TOT`), faktur A4 bertanda tangan dengan *terbilang* Rupiah, serta cetak stiker **label barcode** (EAN-13 / Code128 SVG).
- **💰 Stok, Pembelian, Kasbon & Laba Rugi Nyata** — Metode HPP rata-rata bergerak (*Average*) atau harga terakhir (*Last*), kartu stok (*ledger*) yang tidak bisa dihapus diam-diam, Stock Opname, kasbon pelanggan dengan batas kredit, hutang suplier, buku kas operasional, shift kasir + selisih kas, dan laporan Laba Rugi bersih.
- **🔒 Aman & Siap Audit** — Login password & PIN kasir di-hash dengan **Argon2id**, kontrol akses peran (**OWNER / MANAGER / CASHIER**), pairing WiFi 6-digit sekali pakai (HMAC, kedaluwarsa 5 menit, token acak 256-bit di-hash SHA-256), serta `audit_logs` permanen.
- **💾 Backup Health, Optimasi Database & Restore Satu Klik** — Indikator kesehatan backup 24 jam, **Diagnostik & Optimalkan Database** (`PRAGMA optimize`, `ANALYZE`, `wal_checkpoint(TRUNCATE)`, `VACUUM`, `integrity_check`), dan backup panas `.zip` ber-checksum SHA-256 lengkap dengan *safety snapshot* sebelum restore.

---

## ⚖️ Perbandingan Ringan: TokoLoka vs Aplikasi Berbasis Electron

| Aspek | TokoLoka (Tauri v2 + Rust) | Aplikasi POS Electron Umumnya |
| :--- | :--- | :--- |
| **Ukuran Installer** | **~6,2 MB** (NSIS) / **~5,6 MB** (Portable ZIP)* | ~100–250 MB |
| **Pemakaian RAM (Idle/Kasir)** | ~30–60 MB | ~250–600 MB |
| **Engine Antarmuka** | WebView2 bawaan Windows | Chromium terbundel ulang |
| **Database** | SQLite WAL + FTS5 tertanam | Sering butuh MySQL/XAMPP atau SQLite + Node |
| **Waktu Buka Aplikasi** | < 1 detik | 3–8 detik |
| **Kebutuhan PC Kasir** | Lancar di Windows 10/11 RAM 4 GB | Disarankan RAM 8 GB+ |
| **Mode Portable Flashdisk** | Ya (`portable.flag`) | Jarang / ukuran besar |

*(\*Diukur langsung dari build GitHub Actions Windows x64 v1.0: `TokoLoka_Setup_x64.exe` = 6.447.605 B / 6,15 MB dan `TokoLoka_Portable_x64.zip` = 5.829.336 B / 5,56 MB.)*

---

## 📥 Panduan Instalasi (Windows 10/11 64-bit)

### Opsi A — Installer Standar (Rekomendasi untuk PC Kasir Tetap)
1. Unduh **`TokoLoka_Setup_x64.exe`** dan **`SHA256SUMS.txt`** dari halaman [GitHub Releases](../../releases).
2. *(Opsional namun disarankan)* Verifikasi keaslian file lewat PowerShell:
   ```powershell
   Get-FileHash .\TokoLoka_Setup_x64.exe -Algorithm SHA256
   ```
   Pastikan hash yang muncul sama dengan isi `SHA256SUMS.txt`.
3. Jalankan `TokoLoka_Setup_x64.exe` dan ikuti petunjuk instalasi.
4. Data otomatis disimpan aman di `%APPDATA%\TokoLoka\`.

### ⚠️ Jika Muncul Peringatan Windows SmartScreen
Karena rilis komunitas TokoLoka belum membeli sertifikat tanda tangan digital komersial (EV Code Signing), Windows dapat menampilkan layar biru **"Windows protected your PC"**:
1. Pastikan file diunduh dari halaman GitHub Releases resmi dan cocok dengan `SHA256SUMS.txt`.
2. Klik tulisan **"More info"** (*Informasi selengkapnya*).
3. Klik tombol **"Run anyway"** (*Tetap jalankan*).

### Opsi B — Mode Portable / Flashdisk (Tanpa Instalasi)
1. Unduh **`TokoLoka_Portable_x64.zip`**.
2. Ekstrak seluruh isinya ke satu folder, misalnya `D:\TokoLoka` (di flashdisk) atau `C:\TokoLoka`.
3. Pastikan file kosong **`portable.flag`** dan folder **`web-dist/`** tetap berada satu folder bersama `tokoloka.exe` (`web-dist/` dipakai server WiFi lokal untuk HP Companion).
4. Klik dua kali `tokoloka.exe`.
   - Seluruh database SQLite, foto WebP, dan backup otomatis disimpan di `./data/` di sebelah `tokoloka.exe`.
   - Untuk pindah komputer, cukup tutup TokoLoka lalu salin seluruh foldernya!
   - **Penting:** selalu tutup aplikasi sebelum mencabut flashdisk agar tidak ada transaksi tertunda di file WAL.

---

## 📊 Panduan Cepat Import Excel & Migrasi Data JayaMakmur

### Import Template Excel Baru
1. Buka menu **Import/Export Excel** → tab **Import Excel**.
2. Unduh salah satu template: *Master Produk & Stok Awal*, *Kategori & Suplier*, *Pelanggan*, atau *Stock Opname*.
3. Isi data pada sheet pertama (jangan mengubah baris judul kolom).
4. Seret file `.xlsx` / `.xls` / `.csv` ke kotak unggah.
5. Periksa tabel **Preview & Validasi** (error ditampilkan jelas lengkap dengan nomor baris).
6. Pilih strategi duplikat (*Lewati* atau *Update*) lalu klik **Proses Import**.

### Migrasi dari Database SQL Lama (JayaMakmur)
Tersedia skrip Python tanpa ketergantungan eksternal untuk mengekstrak data aktif (produk, kategori, suplier, pelanggan — **tanpa** mengekspor hash password lama) ke file `.xlsx`:
```bash
python3 scripts/legacy_jayamakmur_to_excel.py \
  --sql path/ke/jayw9489_db_jayamakmur.sql \
  --out migrasi_jayamakmur_tokoloka.xlsx
```
Gunakan `--dry-run` untuk melihat ringkasan jumlah baris terlebih dahulu.

---

## 📱 Panduan Scan QR WiFi HP (Scanner Nirkabel)

1. Pastikan PC kasir dan HP terhubung ke **jaringan WiFi yang sama** (tidak perlu kuota internet).
2. Di TokoLoka desktop, buka menu **WiFi & HP**, lalu klik **Aktifkan Server**.
   - Jika Windows Firewall meminta izin akses jaringan, centang **Private networks** lalu klik **Allow access**.
3. Klik **Tambah Perangkat / Buat QR Pairing**, pilih hak akses HP (*Hanya Scanner Kasir*, *Cek Stok*, *Stock Opname*, atau *Kasir Mobile Penuh*).
4. Pindai **QR Code** memakai kamera HP atau buka alamat URL yang tertera di browser HP (kode berlaku 5 menit & hanya 1 kali pakai).
5. Saat HP memindai barcode, produk otomatis masuk ke keranjang **Kasir POS** desktop secara real-time!
6. Jika HP hilang/karyawan berhenti, klik **Cabut Akses (Revoke)** di menu **WiFi & HP** — sesi & koneksi WebSocket langsung diputus.

> **Catatan Kamera HP di HTTP Lokal:** Browser modern (Chrome/Safari) membatasi live kamera (`getUserMedia`) pada alamat `http://192.168.x.x`. TokoLoka Companion menyediakan mode **foto barcode** bawaan kamera HP & input manual sebagai cadangan mulus tanpa perlu konfigurasi rumit.

---

## 💾 Panduan Backup & Restore

- **Backup Otomatis:** TokoLoka membuat backup harian `.zip` secara otomatis di folder `data/backups/` (menyimpan 14 arsip terbaru).
- **Backup Manual:** Buka **Pengaturan → Backup & Restore → Backup Sekarang**, lalu simpan salinannya ke flashdisk atau Google Drive pribadi.
- **Verifikasi & Restore Aman:** Klik **Verifikasi Integritas** untuk memastikan seluruh checksum SHA-256 & SQLite `PRAGMA integrity_check` lolos. Saat melakukan **Restore**, TokoLoka otomatis membuat *safety snapshot* (`before_restore_*.zip`) terlebih dahulu agar Anda selalu bisa kembali.

---

## 🛠️ Panduan Build dari Kode Sumber (Developer)

### Prasyarat
- Rust stabil (`rustup`) — untuk `tokoloka-core` & `tokoloka-server`
- Node.js 22 & `pnpm` — untuk antarmuka `web/`
- Untuk desktop `.exe` (Windows / cross-build Linux dengan `libwebkit2gtk-4.1-dev`): Tauri CLI v2 (`cargo install tauri-cli --version "^2"`)

### Menjalankan di Linux / Mode Server Standalone (Tanpa WebKitGTK)
```bash
# Test & lint backend Rust
cargo fmt --all -- --check
cargo clippy -p tokoloka-core -p tokoloka-server --all-targets -- -D warnings
cargo test -p tokoloka-core -p tokoloka-server

# Build frontend React + Vite + Tailwind v4
pnpm --dir web install
pnpm --dir web exec tsc --noEmit
pnpm --dir web build

# Jalankan server lokal (REST + WebSocket + SPA)
cargo run -p tokoloka-server -- \
  --host 127.0.0.1 --port 8787 \
  --data-dir ./tmp-data \
  --web-dist ./web/dist
```
Lalu buka `http://127.0.0.1:8787` di browser.

### Build Installer Windows (Tauri v2)
```powershell
pnpm --dir web install
Push-Location src-tauri
cargo tauri build --target x86_64-pc-windows-msvc --bundles nsis
Pop-Location
```
Workflow otomatis GitHub Actions tersedia di `.github/workflows/ci.yml` dan `.github/workflows/release-windows.yml` (berjalan otomatis saat push tag `v*`).

---

## 📚 Dokumentasi Lanjutan

- [Panduan Pengguna Non-Teknis](docs/PANDUAN_PENGGUNA.md) — langkah demi langkah untuk pemilik toko & kasir.
- [Arsitektur & Keamanan](docs/ARSITEKTUR.md) — diagram sistem, dual-transport Tauri/HTTP+WS, model keamanan & RBAC.
- [Indexing & Performa SQLite](docs/INDEXING_DAN_PERFORMA.md) — PRAGMA WAL, FTS5, composite/partial index, serta hasil nyata `EXPLAIN QUERY PLAN` & benchmark 25.000 SKU.
- [Handoff & Roadmap](docs/HANDOFF_NEXT_STEPS.md) — status terkini, perintah verifikasi, TODO prioritas & risiko untuk kontributor berikutnya.

---

## 🗺️ Roadmap

- [x] Core Rust + SQLite WAL/FTS5 + migrasi otomatis
- [x] Kasir POS multi-satuan, grosir bertingkat, hold/void/retur, split payment
- [x] Import/Export Excel `.xlsx` dengan preview & validasi
- [x] Kompresi foto otomatis WebP + deduplikasi SHA-256
- [x] Printer ESC/POS 58mm/80mm, faktur A4, label barcode SVG
- [x] Companion WiFi lokal (QR pairing + WebSocket real-time)
- [x] Mode Portable Flashdisk & backup `.zip` ber-checksum SHA-256
- [x] Mode tampilan pelanggan (*Customer Display* layar kedua & tablet WiFi *read-only*)
- [x] Paket/Bundle produk (BOM sederhana), Poin Member (loyalty), & pencarian tahan typo (*fuzzy fallback*)
- [x] Saran Restock PO otomatis (+ ekspor Draft PO `.xlsx`), struk & tagih kasbon WhatsApp, tes thermal/laci kasir, serta indikator kesehatan backup & optimasi DB
- [ ] Sinkronisasi multi-cabang opsional (LAN / cloud terenkripsi E2EE)
- [ ] Penandatanganan kode Windows resmi (SignPath / sertifikat EV)
- [ ] Integrasi timbangan digital RS-232/USB serial untuk toko curah

---

## 📄 Lisensi

Proyek ini dirilis dengan lisensi **MIT** — lihat file [LICENSE](LICENSE).

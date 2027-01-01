# SakuToko

Aplikasi kasir (POS) dan manajemen toko desktop super ringan untuk toko retail dan UMKM Indonesia. Dibangun dengan Tauri v2, Rust, SQLite (WAL & FTS5), dan React 19. Berjalan offline tanpa biaya langganan, tanpa install XAMPP/MySQL, dan hemat memori saat beroperasi.

Website resmi & halaman unduhan: [https://vian-azis.github.io/sakutoko-web/](https://vian-azis.github.io/sakutoko-web/)

## Fitur Utama

- **Ringan dan Offline**: Database SQLite tertanam langsung dengan mode WAL dan index FTS5. Cepat di laptop kasir RAM 4 GB dan dilengkapi auto-recovery jika terjadi mati lampu.
- **Kasir POS Cepat (Keyboard + Layar Sentuh)**: Pencarian instan (termasuk tahan salah ketik), multi-satuan (Pcs, Lusin, Dus, Kg, Liter), produk paket/bundle, harga grosir bertingkat, poin member, diskon item dan nota, tahan nota (`F4` / `F6`), pembayaran campuran (Tunai, Transfer, QRIS, Kasbon), serta retur dan void ber-PIN Supervisor.
- **Kasir HP lewat WiFi Lokal**: Pindai QR Code dari komputer kasir untuk menyambungkan HP lewat WiFi toko tanpa internet dan tanpa install aplikasi tambahan. Petugas bisa login dengan PIN masing-masing, bantu pilihkan barang sambil keliling toko, kirim keranjang langsung ke komputer kasir, atau selesaikan pembayaran tunai/QRIS dan cetak struk langsung ke printer meja kasir.
- **Layar Pembeli (Customer Display)**: Tampilkan keranjang, total belanja, dan kembalian secara langsung di monitor kedua atau tablet lewat WiFi lokal.
- **Dashboard & Laporan Usaha**: Grafik omzet, laba kotor dan bersih, produk terlaris, arus kas operasional, kasbon pelanggan, hutang suplier, rekap shift kasir, dan saran restock PO per suplier.
- **Import & Export Excel**: Template `.xlsx` siap pakai dengan preview dan validasi per baris untuk Produk, Kategori & Suplier, Pelanggan, dan Stock Opname.
- **5 Tema Warna Lembut (Terang & Gelap)**: Sage (default terang), Dusty Rose, Ocean Slate, Warm Clay, dan Soft Plum dengan kontras tinggi yang nyaman dilihat seharian.
- **Printer Thermal & WhatsApp**: Cetak langsung ESC/POS 58mm/80mm, buka laci kasir, faktur grosir A4, label barcode, serta kirim struk dan pengingat kasbon lewat WhatsApp.
- **Backup & Restore Aman**: Backup otomatis harian `.zip` ber-checksum SHA-256, verifikasi integritas, dan snapshot pengaman otomatis sebelum restore.

## Panduan Instalasi (Windows 10/11 64-bit)

### Opsi A: Installer Standar (Rekomendasi untuk PC Kasir Tetap)
1. Unduh **`SakuToko_Setup_x64.exe`** dan **`SHA256SUMS.txt`** dari halaman [GitHub Releases](../../releases) atau situs resmi SakuToko.
2. Verifikasi keaslian file lewat PowerShell (opsional):
   ```powershell
   Get-FileHash .\SakuToko_Setup_x64.exe -Algorithm SHA256
   ```
   Pastikan hash yang muncul sama dengan isi `SHA256SUMS.txt`.
3. Jalankan `SakuToko_Setup_x64.exe` dan ikuti petunjuk instalasi.
4. Data otomatis disimpan di `%APPDATA%\SakuToko\`. (Jika sebelumnya memakai TokoLoka, folder data lama otomatis dipindahkan saat pertama kali dibuka.)

### Jika Muncul Peringatan Windows SmartScreen
Karena rilis komunitas SakuToko belum memakai sertifikat tanda tangan digital komersial (EV Code Signing), Windows dapat menampilkan layar **"Windows protected your PC"**:
1. Pastikan file diunduh dari sumber resmi dan hash cocok dengan `SHA256SUMS.txt`.
2. Klik **"More info"** (*Informasi selengkapnya*).
3. Klik **"Run anyway"** (*Tetap jalankan*).

### Opsi B: Mode Portable / Flashdisk (Tanpa Instalasi)
1. Unduh **`SakuToko_Portable_x64.zip`**.
2. Ekstrak seluruh isinya ke satu folder, misalnya `D:\SakuToko` (di flashdisk) atau `C:\SakuToko`.
3. Pastikan file kosong **`portable.flag`** dan folder **`web-dist/`** tetap berada satu folder bersama `sakutoko.exe`.
4. Klik dua kali `sakutoko.exe`. Seluruh database, foto produk, dan backup otomatis tersimpan di `./data/` di sebelah aplikasi.

## Panduan Build dari Kode Sumber (Developer)

### Prasyarat
- Rust stabil (`rustup`) untuk `sakutoko-core` dan `sakutoko-server`
- Node.js 22 & `pnpm` untuk antarmuka `web/`
- Tauri CLI v2 (`cargo install tauri-cli --version "^2"`) untuk build installer `.exe`

### Verifikasi & Menjalankan Mode Server Lokal
```bash
cargo fmt --all -- --check
cargo clippy -p sakutoko-core -p sakutoko-server --all-targets -- -D warnings
cargo test -p sakutoko-core -p sakutoko-server

pnpm --dir web install
pnpm --dir web exec tsc --noEmit
pnpm --dir web build

cargo run -p sakutoko-server -- \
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

## Dokumentasi Lanjutan

- [Panduan Pengguna Non-Teknis](docs/PANDUAN_PENGGUNA.md)
- [Arsitektur & Keamanan](docs/ARSITEKTUR.md)
- [Indexing & Performa SQLite](docs/INDEXING_DAN_PERFORMA.md)

## Lisensi

Proyek ini dirilis dengan lisensi **MIT**. Lihat file [LICENSE](LICENSE).

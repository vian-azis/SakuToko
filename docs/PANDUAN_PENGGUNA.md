# Panduan Pengguna SakuToko (Untuk Pemilik Toko & Kasir)

Selamat datang di **SakuToko**! Panduan ini ditulis dengan bahasa sehari-hari agar mudah diikuti meskipun baru pertama kali memakai aplikasi kasir komputer.

---

## 1. Pertama Kali Membuka SakuToko (Selesai dalam 1 Menit)

Saat SakuToko dibuka pertama kali, Anda akan dipandu **3 langkah singkat**:
1. **Profil Toko:** Isi nama toko, alamat, nomor HP/WhatsApp, dan logo (boleh dilewati dulu).
2. **Akun Pemilik & PIN:** Buat username, password utama, serta **PIN 6 angka** untuk menyetujui tindakan sensitif (seperti retur, void nota, dan buka kunci cepat).
3. **Mulai Cepat:**
   - **Mulai Kosong** jika ingin mengisi barang satu per satu.
   - **Import dari Excel** jika sudah punya daftar barang.
   - **Muat Data Contoh Demo** untuk langsung mencoba transaksi menggunakan contoh barang toko sembako/pertanian.

---

## 2. Membuka & Menutup Shift Kasir

### Buka Shift (Pagi / Awal Jaga)
- Masuk ke menu **Kasir POS**.
- Jika shift belum dibuka, isi **Modal Awal Laci** (uang kembalian di laci, misalnya `Rp200.000`).
- Klik **Buka Shift**.

### Tutup Shift (Sore / Ganti Kasir)
- Klik indikator **Shift Aktif** di bagian atas atau tombol **Tutup Shift**.
- Hitung uang tunai fisik di laci lalu masukkan angkanya.
- SakuToko otomatis menghitung **Kas Seharusnya** dan **Selisih Kas** (lebih `+` atau kurang `-`).
- Simpan dan cetak laporan tutup shift (Z-Report) jika diperlukan.

---

## 3. Cara Transaksi di Kasir POS

### Memasukkan Barang ke Keranjang
Pilih cara yang paling nyaman:
- **Klik gambar/kartu produk** di layar kiri (nyaman untuk layar sentuh).
- **Ketik nama/SKU/barcode** lalu tekan `Enter` (tekan `F2` kapan saja untuk fokus ke kotak cari).
- **Tembak scanner USB/Bluetooth** — tidak perlu klik kotak cari terlebih dahulu, barang langsung masuk!
- **Scan dari HP lewat WiFi** — lihat Bagian 6 di bawah.

### Mengubah Jumlah, Satuan & Harga Grosir
- Klik tombol `+` / `-` atau ketik langsung angkanya (mendukung desimal seperti `0.5` Kg).
- Jika barang memiliki multi-satuan (misalnya *Pcs*, *Lusin*, *Dus*), pilih lewat menu satuan di baris keranjang.
- Jika jumlah memenuhi syarat grosir, **badge Harga Grosir** muncul otomatis dan harga langsung menyesuaikan.

### Pembayaran (`F8`)
- **Tunai:** Tekan tombol cepat (*Uang Pas*, *10rb*, *20rb*, *50rb*, *100rb*) atau ketik nominal uang pelanggan — kembalian tampil besar dan jelas.
- **Transfer / QRIS Toko:** Pilih metode lalu catat nomor referensi bila perlu.
- **Kasbon (Piutang):** Pilih nama pelanggan. SakuToko memberi peringatan bila total melewati batas limit kasbon.
- **Split Payment (Bayar Campuran):** Contoh — total `Rp150.000`, dibayar Tunai `Rp100.000` + QRIS `Rp50.000`.

### Tombol Pintas Keyboard Kasir
| Tombol | Fungsi |
| :--- | :--- |
| `F1` | Lihat daftar pintasan keyboard |
| `F2` | Fokus ke kotak pencarian produk |
| `F4` | Tahan / parkir nota sementara (jika pembeli masih ambil barang) |
| `F6` | Panggil kembali nota yang ditahan |
| `F8` | Buka jendela Pembayaran |
| `F9` | Cetak ulang struk transaksi terakhir |
| `Esc` | Tutup popup / dialog |

### Retur & Void (Membatalkan Nota)
- Buka **Riwayat Transaksi Hari Ini** di halaman Kasir POS.
- Pilih transaksi → klik **Retur** atau **Void**.
- Demi keamanan, masukkan **PIN Owner / Supervisor**. Stok akan kembali otomatis dan tercatat di Audit Log.

---

## 4. Mengelola Produk, Harga, Barcode & Foto

1. Buka menu **Produk** → klik **+ Tambah Produk**.
2. Isi **Nama**, **Kategori**, **Satuan Dasar**, **Harga Beli (HPP)**, **Harga Jual**, dan **Stok Awal**. Margin keuntungan `%` langsung dihitung otomatis.
3. Klik tombol **Generate** bila produk belum punya SKU atau Barcode.
4. Unggah foto produk (otomatis diperkecil ke format WebP agar hemat ruang dan cepat dibuka).
5. *(Opsional)* Tambahkan:
   - **Multi-Satuan:** misalnya `1 Dus = 24 Pcs` lengkap dengan barcode dus tersendiri.
   - **Harga Grosir Bertingkat:** misalnya beli ≥ `10` harga turun otomatis.
6. **Cetak Label Barcode:** Centang satu atau banyak produk → klik **Cetak Label Barcode** → pilih jumlah stiker lalu cetak ke kertas stiker/A4.

---

## 5. Pembelian (Restock), Stock Opname & Kasbon

- **Restock / Pembelian:** Buka **Stok & Pembelian → Pembelian**. Pilih suplier, masukkan barang dan harga beli baru, pilih metode HPP (**Rata-rata** atau **Terakhir**), serta status **Tunai** atau **Hutang** beserta jatuh temponya.
- **Kartu Stok:** Lihat riwayat keluar-masuk tiap barang (`Stok Sebelum → Perubahan → Stok Sesudah`). Tidak ada perubahan stok yang tersembunyi.
- **Stock Opname:** Mulai sesi opname, masukkan hasil hitung fisik (bisa juga discan cepat dari HP!), periksa selisih jumlah & Rupiah, lalu klik **Finalisasi** untuk menyesuaikan stok.
- **Bayar Kasbon / Hutang Suplier:** Buka menu **Kategori & Relasi**, pilih tab **Pelanggan & Kasbon** atau **Suplier**, lalu klik **Bayar Cicilan / Lunasi**.
- **Buku Kas Operasional:** Catat pengeluaran harian (listrik, plastik, gaji, sewa) di tab **Buku Kas** agar laporan **Laba Rugi Bersih** benar-benar akurat.

---

## 6. Menggunakan HP sebagai Scanner Barcode WiFi (Tanpa Internet)

1. Hubungkan komputer kasir dan HP ke **WiFi yang sama**.
2. Di komputer, buka menu **WiFi & HP** → klik **Aktifkan Server**.
3. Klik **Buat QR Pairing**, lalu pilih mode yang diizinkan (misalnya **Hanya Scanner Kasir** atau **Stock Opname**).
4. Arahkan kamera HP ke QR Code di layar komputer (kode hanya berlaku **5 menit**).
5. HP langsung berubah menjadi alat bantu toko! Setiap barcode yang discan otomatis dikirim ke kasir komputer disertai bunyi *beep*.
6. Setelah selesai atau jika HP hilang, klik **Cabut Akses** pada daftar perangkat terhubung.

---

## 7. Import & Export Excel

1. Buka menu **Import/Export Excel**.
2. Untuk memasukkan banyak barang sekaligus:
   - Unduh template **Master Produk**.
   - Isi di Excel / LibreOffice / Google Sheets, simpan sebagai `.xlsx` atau `.csv`.
   - Unggah kembali ke SakuToko.
   - SakuToko akan memeriksa setiap baris dan menampilkan kesalahan secara jelas (contoh: *"Baris 14: Harga jual tidak boleh negatif"*).
   - Perbaiki bila ada error, lalu klik **Simpan / Import**.
3. Untuk laporan bulanan atau arsip akuntan, buka tab **Export Excel**, pilih rentang tanggal, lalu klik tombol unduh.

---

## 8. Pengaturan Printer & Struk

Buka **Pengaturan → Struk & Printer**:
- Ubah nama toko, pesan kaki struk (mis. *"Barang yang sudah dibeli tidak dapat ditukar"*), dan persentase pajak.
- Pilih ukuran kertas **58mm** atau **80mm** dan lihat pratinjau struk secara langsung.
- Gunakan mode **Browser Print** untuk hampir semua printer Windows, atau **Raw ESC/POS** untuk pencetakan thermal cepat & pembuka laci kasir.

---

## 9. Backup Rutin (Wajib agar Data Toko Selalu Aman!)

Kebiasaan terbaik pemilik toko:
- SakuToko otomatis mencadangkan data setiap hari di folder `backups/` (menyimpan 14 hari terakhir).
- **Seminggu sekali**, buka **Pengaturan → Backup & Restore → Backup Sekarang**, lalu salin file `.zip`-nya ke **flashdisk cadangan** atau penyimpanan awan.
- Saat harus memulihkan data lama, gunakan tombol **Restore Aman** — SakuToko otomatis memverifikasi keutuhan file dan menyimpan cadangan kondisi saat ini terlebih dahulu.

---

## 10. Fitur Tambahan untuk Toko Modern

### Produk Paket / Bundle (Hampers / Paket Tani / Paket Sembako)
- Di **Produk → + Tambah Produk**, aktifkan **Paket / Bundle**, lalu pilih barang penyusun beserta jumlahnya di bagian **Komponen Paket**.
- Setiap paket terjual, stok masing-masing komponen terpotong otomatis (dan kembali bila nota di-*void* atau diretur).

### Poin Member (Loyalty)
- Aktifkan di **Pengaturan → Profil Toko → Program Poin Member** (atur nominal belanja per 1 poin dan nilai tukar Rp per poin).
- Pilih pelanggan saat **Bayar (`F8`)** di Kasir POS untuk mengumpulkan atau menukar poin menjadi potongan langsung. Riwayat poin bisa dilihat di **Kategori & Relasi → Pelanggan & Kasbon**.

### Layar Pembeli (Customer Display)
- Klik tombol **Layar Pembeli** di bilah atas untuk membuka layar khusus pembeli di monitor kedua, atau buka **WiFi & HP → Layar Pembeli di Tablet / HP** dan pindai QR Code-nya. Mode ini bersifat *read-only* (aman dilihat pembeli).

### Kirim Struk & Pengingat Kasbon via WhatsApp
- Setelah checkout selesai, klik **Kirim WhatsApp** pada pratinjau struk untuk mengirim nota rapi langsung ke HP pelanggan.
- Di **Kategori & Relasi → Pelanggan & Kasbon**, klik **Tagih Kasbon via WA** untuk mengirim pengingat ramah berisi daftar nota belum lunas & totalnya.

### Saran Restock PO Otomatis
- Di **Stok & Pembelian → Pembelian**, buka kartu **Saran Restock Otomatis (PO)**. SakuToko mengelompokkan barang stok menipis per suplier lengkap dengan tombol **Muat ke Form Pembelian** dan **Export Draft PO (.xlsx)**.

### Kesehatan Backup & Optimasi Database
- Di **Pengaturan → Backup & Restore**, indikator **Kesehatan Backup** memperingatkan bila sudah > 24 jam belum backup.
- Klik **Optimalkan Database** setiap beberapa bulan untuk merapikan ukuran file SQLite dan memastikan integritas database tetap prima.

---

## 11. Tanya Jawab Singkat (FAQ)

- **Apakah butuh internet?** Tidak. Semua fitur kasir, laporan, Excel, printer, dan bahkan scanner HP via WiFi bekerja 100% tanpa internet.
- **Bagaimana kalau listrik tiba-tiba padam?** Database SQLite SakuToko memakai mode WAL sehingga transaksi yang sudah selesai tetap aman.
- **Kenapa kasir tidak bisa melihat harga beli (HPP)?** Demi kerahasiaan keuntungan toko, hanya akun **OWNER** dan **MANAGER** yang dapat melihat HPP & laporan laba rugi.
- **Lupa PIN / Password Kasir?** Minta akun **OWNER** meresetnya di **Pengaturan → Pengguna & Hak Akses**.
- **Muncul "Windows protected your PC" saat instal?** Klik **More info → Run anyway** (lihat panduan di `README.md`).

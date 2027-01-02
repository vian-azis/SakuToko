use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Cursor;

use calamine::{open_workbook_auto_from_rs, Data, Reader};
use chrono::NaiveDate;
use rusqlite::{params, OptionalExtension};
use rust_xlsxwriter::{Color, Format, FormatAlign, FormatBorder, Formula, Workbook, Worksheet};
use serde_json::{json, Value};

use crate::db::{
    date_range_upper_exclusive, new_id, next_doc_no, now_iso, record_stock_movement, round_qty,
    today_ymd, write_audit, Database,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    AuthContext, DuplicateStrategy, ExportKind, ImportCommitRequest, ImportCommitResult,
    ImportKind, ImportPreview, ImportPreviewRow, ImportRowError, ReportFilter, StoreProfile,
    SupplierReorderGroup, TemplateKind,
};

const MAX_IMPORT_BYTES: usize = 25 * 1024 * 1024;
const HEADER_BG_HEX: u32 = 0x0F766E;
const SUBHEADER_BG_HEX: u32 = 0x115E59;
const TOTAL_BG_HEX: u32 = 0xCCFBF1;
const SECTION_BG_HEX: u32 = 0xF0FDFA;
const ZEBRA_BG_HEX: u32 = 0xF8FAFC;
const BORDER_HEX: u32 = 0xCBD5E1;

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

struct ExcelStyles {
    header: Format,
    subheader: Format,
    title: Format,
    subtitle: Format,
    text: Format,
    text_alt: Format,
    text_center: Format,
    text_wrap: Format,
    money: Format,
    money_alt: Format,
    qty: Format,
    qty_alt: Format,
    percent: Format,
    total_label: Format,
    total_money: Format,
    total_qty: Format,
    section_label: Format,
    section_money: Format,
    guide_heading: Format,
    guide_text: Format,
}

impl ExcelStyles {
    fn new() -> Self {
        let header = Format::new()
            .set_bold()
            .set_font_color(Color::White)
            .set_background_color(Color::RGB(HEADER_BG_HEX))
            .set_align(FormatAlign::Center)
            .set_align(FormatAlign::VerticalCenter)
            .set_text_wrap()
            .set_border(FormatBorder::Thin)
            .set_border_color(Color::RGB(SUBHEADER_BG_HEX));

        let subheader = Format::new()
            .set_bold()
            .set_font_color(Color::White)
            .set_background_color(Color::RGB(SUBHEADER_BG_HEX))
            .set_align(FormatAlign::Left)
            .set_align(FormatAlign::VerticalCenter);

        let title = Format::new()
            .set_bold()
            .set_font_size(14)
            .set_font_color(Color::RGB(HEADER_BG_HEX));

        let subtitle = Format::new()
            .set_italic()
            .set_font_size(10)
            .set_font_color(Color::RGB(0x475569));

        let text = Format::new()
            .set_border(FormatBorder::Thin)
            .set_border_color(Color::RGB(BORDER_HEX))
            .set_align(FormatAlign::VerticalCenter);

        let text_alt = text.clone().set_background_color(Color::RGB(ZEBRA_BG_HEX));

        let text_center = text.clone().set_align(FormatAlign::Center);

        let text_wrap = text.clone().set_text_wrap();

        let money = text.clone().set_num_format("#,##0");
        let money_alt = text_alt.clone().set_num_format("#,##0");

        let qty = text.clone().set_num_format("#,##0.##");
        let qty_alt = text_alt.clone().set_num_format("#,##0.##");

        let percent = text.clone().set_num_format("0.0\"%\"");

        let total_label = Format::new()
            .set_bold()
            .set_background_color(Color::RGB(TOTAL_BG_HEX))
            .set_font_color(Color::RGB(0x134E4A))
            .set_border_top(FormatBorder::Medium)
            .set_border_bottom(FormatBorder::Double)
            .set_border_color(Color::RGB(HEADER_BG_HEX))
            .set_align(FormatAlign::Right)
            .set_align(FormatAlign::VerticalCenter);

        let total_money = total_label.clone().set_num_format("#,##0");
        let total_qty = total_label.clone().set_num_format("#,##0.##");

        let section_label = Format::new()
            .set_bold()
            .set_background_color(Color::RGB(SECTION_BG_HEX))
            .set_font_color(Color::RGB(0x134E4A))
            .set_border(FormatBorder::Thin)
            .set_border_color(Color::RGB(BORDER_BG_SAFE));

        let section_money = section_label
            .clone()
            .set_num_format("#,##0")
            .set_align(FormatAlign::Right);

        let guide_heading = Format::new()
            .set_bold()
            .set_font_size(12)
            .set_font_color(Color::RGB(HEADER_BG_HEX));

        let guide_text = Format::new().set_text_wrap().set_align(FormatAlign::Top);

        Self {
            header,
            subheader,
            title,
            subtitle,
            text,
            text_alt,
            text_center,
            text_wrap,
            money,
            money_alt,
            qty,
            qty_alt,
            percent,
            total_label,
            total_money,
            total_qty,
            section_label,
            section_money,
            guide_heading,
            guide_text,
        }
    }
}

const BORDER_BG_SAFE: u32 = BORDER_HEX;

fn map_xlsx_err(e: rust_xlsxwriter::XlsxError) -> AppError {
    AppError::Internal(format!("Gagal membuat berkas Excel: {e}"))
}

/// Menetralisir potensi CSV/Excel Formula Injection (CWE-1236) pada teks dari input pengguna.
/// String yang diawali `=`, `+`, `-`, `@`, `\t`, atau `\r` diberi awalan tanda petik tunggal `'`.
pub fn sanitize_spreadsheet_cell(raw: &str) -> Cow<'_, str> {
    if raw.is_empty() || raw == "-" {
        return Cow::Borrowed(raw);
    }
    let trimmed = raw.trim_start_matches(' ');
    if trimmed.is_empty() {
        return Cow::Borrowed(raw);
    }
    let first = trimmed.as_bytes()[0];
    if matches!(first, b'=' | b'+' | b'-' | b'@' | b'\t' | b'\r') {
        Cow::Owned(format!("'{raw}"))
    } else {
        Cow::Borrowed(raw)
    }
}

fn write_safe_str(
    ws: &mut Worksheet,
    row: u32,
    col: u16,
    raw: &str,
    fmt: &Format,
) -> AppResult<()> {
    let safe = sanitize_spreadsheet_cell(raw);
    ws.write_string_with_format(row, col, safe.as_ref(), fmt)
        .map_err(map_xlsx_err)?;
    Ok(())
}

fn col_letter(col: u16) -> String {
    let mut n = col as u32 + 1;
    let mut out = Vec::new();
    while n > 0 {
        let rem = ((n - 1) % 26) as u8;
        out.push((b'A' + rem) as char);
        n = (n - 1) / 26;
    }
    out.into_iter().rev().collect()
}

fn apply_header_row(
    ws: &mut Worksheet,
    headers: &[(&str, f64)],
    styles: &ExcelStyles,
) -> AppResult<()> {
    ws.set_row_height(0, 28).map_err(map_xlsx_err)?;
    for (idx, (label, width)) in headers.iter().enumerate() {
        let col = idx as u16;
        ws.write_string_with_format(0, col, *label, &styles.header)
            .map_err(map_xlsx_err)?;
        ws.set_column_width(col, *width).map_err(map_xlsx_err)?;
    }
    ws.set_freeze_panes(1, 0).map_err(map_xlsx_err)?;
    Ok(())
}

fn write_guide_sheet(
    wb: &mut Workbook,
    styles: &ExcelStyles,
    title: &str,
    rows: &[(&str, &str, &str)],
    notes: &[&str],
) -> AppResult<()> {
    let ws = wb.add_worksheet();
    ws.set_name("Panduan").map_err(map_xlsx_err)?;
    ws.set_column_width(0, 26.0).map_err(map_xlsx_err)?;
    ws.set_column_width(1, 14.0).map_err(map_xlsx_err)?;
    ws.set_column_width(2, 62.0).map_err(map_xlsx_err)?;

    ws.write_string_with_format(0, 0, title, &styles.guide_heading)
        .map_err(map_xlsx_err)?;
    ws.write_string_with_format(
        1,
        0,
        "Petunjuk pengisian template Excel SakuToko. Tanda (*) berarti kolom wajib diisi.",
        &styles.subtitle,
    )
    .map_err(map_xlsx_err)?;

    ws.set_row_height(3, 24).map_err(map_xlsx_err)?;
    for (c, h) in ["Nama Kolom", "Status", "Penjelasan & Format"]
        .iter()
        .enumerate()
    {
        ws.write_string_with_format(3, c as u16, *h, &styles.header)
            .map_err(map_xlsx_err)?;
    }

    let mut r = 4u32;
    for (col_name, status, desc) in rows {
        ws.write_string_with_format(r, 0, *col_name, &styles.text)
            .map_err(map_xlsx_err)?;
        ws.write_string_with_format(r, 1, *status, &styles.text_center)
            .map_err(map_xlsx_err)?;
        ws.write_string_with_format(r, 2, *desc, &styles.text_wrap)
            .map_err(map_xlsx_err)?;
        r += 1;
    }

    r += 1;
    ws.write_string_with_format(r, 0, "Catatan Penting:", &styles.guide_heading)
        .map_err(map_xlsx_err)?;
    r += 1;
    for note in notes {
        ws.write_string_with_format(r, 0, *note, &styles.guide_text)
            .map_err(map_xlsx_err)?;
        ws.merge_range(r, 0, r, 2, note, &styles.guide_text)
            .map_err(map_xlsx_err)?;
        r += 1;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 1. Template Generator
// ---------------------------------------------------------------------------

pub fn generate_template(kind: TemplateKind) -> AppResult<Vec<u8>> {
    let mut wb = Workbook::new();
    let styles = ExcelStyles::new();

    match kind {
        TemplateKind::Products => {
            let ws = wb.add_worksheet();
            ws.set_name("Barang").map_err(map_xlsx_err)?;
            let headers = [
                ("Kode Barang", 16.0),
                ("Barcode", 18.0),
                ("Nama Barang *", 32.0),
                ("Kategori", 20.0),
                ("Satuan *", 12.0),
                ("Harga Modal", 18.0),
                ("Harga Jual *", 18.0),
                ("Stok", 14.0),
                ("Stok Minimum", 14.0),
                ("Lokasi Rak", 14.0),
                ("Kedaluwarsa (YYYY-MM-DD)", 24.0),
                ("Keterangan", 28.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            #[allow(clippy::type_complexity)]
            let examples: [(
                &str,
                &str,
                &str,
                &str,
                &str,
                i64,
                i64,
                f64,
                f64,
                &str,
                &str,
                &str,
            ); 3] = [
                (
                    "SMB-001",
                    "8992761001014",
                    "Beras Ramos Setra 5 Kg",
                    "Sembako",
                    "Zak",
                    68000,
                    75000,
                    25.0,
                    5.0,
                    "A-01",
                    "",
                    "Beras pulen premium",
                ),
                (
                    "SMB-002",
                    "8992761002028",
                    "Minyak Goreng Bimoli 2L",
                    "Sembako",
                    "Pouch",
                    32500,
                    36000,
                    40.0,
                    10.0,
                    "A-02",
                    "2027-06-30",
                    "Kemasan refill 2 liter",
                ),
                (
                    "SMB-003",
                    "8992761003032",
                    "Gula Pasir Gulaku 1 Kg",
                    "Sembako",
                    "Kg",
                    15500,
                    18000,
                    30.5,
                    8.0,
                    "A-03",
                    "2027-12-31",
                    "Mendukung stok desimal",
                ),
            ];

            for (i, ex) in examples.iter().enumerate() {
                let r = (i + 1) as u32;
                let tf = if i % 2 == 1 {
                    &styles.text_alt
                } else {
                    &styles.text
                };
                let mf = if i % 2 == 1 {
                    &styles.money_alt
                } else {
                    &styles.money
                };
                let qf = if i % 2 == 1 {
                    &styles.qty_alt
                } else {
                    &styles.qty
                };
                ws.write_string_with_format(r, 0, ex.0, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 1, ex.1, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 2, ex.2, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 3, ex.3, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 4, ex.4, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 5, ex.5 as f64, mf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 6, ex.6 as f64, mf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 7, ex.7, qf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 8, ex.8, qf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 9, ex.9, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 10, ex.10, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 11, ex.11, tf)
                    .map_err(map_xlsx_err)?;
            }

            write_guide_sheet(
                &mut wb,
                &styles,
                "Panduan Import Daftar Barang & Stok Awal",
                &[
                    ("Kode Barang", "Opsional", "Kode unik barang (mis. SMB-001). Jika kosong, sistem membuat otomatis."),
                    ("Barcode", "Opsional", "EAN-13 atau kode batang kemasan. Jangan pakai tanda kutip atau spasi."),
                    ("Nama Barang *", "Wajib", "Nama lengkap barang yang muncul di kasir dan struk."),
                    ("Kategori", "Opsional", "Contoh: Sembako, Minuman, Pupuk. Kategori baru dapat dibuat otomatis."),
                    ("Satuan *", "Wajib", "Satuan dasar stok: Pcs, Kg, Liter, Zak, Dus, Botol, Pouch."),
                    ("Harga Modal", "Opsional", "Angka Rupiah bulat tanpa 'Rp' (mis. 68000). Default 0 jika kosong."),
                    ("Harga Jual *", "Wajib", "Angka Rupiah bulat tanpa 'Rp' (mis. 75000). Tidak boleh negatif."),
                    ("Stok", "Opsional", "Stok awal barang; mendukung desimal (mis. 12.5 untuk Kg/Liter). Tidak boleh negatif."),
                    ("Stok Minimum", "Opsional", "Batas peringatan stok menipis di beranda."),
                    ("Lokasi Rak", "Opsional", "Contoh: A-01, Etalase Depan, Gudang 2."),
                    ("Kedaluwarsa", "Opsional", "Format YYYY-MM-DD (contoh: 2027-06-30). Kosongkan jika tidak ada."),
                    ("Keterangan", "Opsional", "Catatan tambahan barang."),
                ],
                &[
                    "• Hapus atau ganti 3 baris contoh di sheet 'Barang' sebelum mengunggah data asli toko Anda.",
                    "• Simpan berkas dalam format .xlsx, .xls, .ods, atau .csv (UTF-8).",
                    "• Stok awal hanya dicatat sebagai saldo pembuka untuk barang baru.",
                    "• Pada mode 'Perbarui', harga & info barang diperbarui tanpa menimpa stok berjalan agar transaksi kasir tetap aman.",
                ],
            )?;
        }
        TemplateKind::CategoriesSuppliers => {
            let ws_cat = wb.add_worksheet();
            ws_cat.set_name("Kategori").map_err(map_xlsx_err)?;
            let cat_headers = [
                ("Nama Kategori *", 26.0),
                ("Deskripsi", 38.0),
                ("Urutan", 12.0),
            ];
            apply_header_row(ws_cat, &cat_headers, &styles)?;
            let cat_examples = [
                ("Sembako", "Beras, minyak, gula, tepung, mie instan", 1),
                ("Minuman", "Air mineral, teh, kopi, susu kemasan", 2),
                (
                    "Kebutuhan Rumah",
                    "Sabun, deterjen, tisu, pembersih lantai",
                    3,
                ),
            ];
            for (i, ex) in cat_examples.iter().enumerate() {
                let r = (i + 1) as u32;
                let tf = if i % 2 == 1 {
                    &styles.text_alt
                } else {
                    &styles.text
                };
                let qf = if i % 2 == 1 {
                    &styles.qty_alt
                } else {
                    &styles.qty
                };
                ws_cat
                    .write_string_with_format(r, 0, ex.0, tf)
                    .map_err(map_xlsx_err)?;
                ws_cat
                    .write_string_with_format(r, 1, ex.1, tf)
                    .map_err(map_xlsx_err)?;
                ws_cat
                    .write_number_with_format(r, 2, ex.2 as f64, qf)
                    .map_err(map_xlsx_err)?;
            }

            let ws_sup = wb.add_worksheet();
            ws_sup.set_name("Suplier").map_err(map_xlsx_err)?;
            let sup_headers = [
                ("Kode", 14.0),
                ("Nama Suplier *", 30.0),
                ("Nama Kontak", 22.0),
                ("Telepon", 18.0),
                ("Alamat", 36.0),
                ("Catatan", 28.0),
            ];
            apply_header_row(ws_sup, &sup_headers, &styles)?;
            let sup_examples = [
                (
                    "SUP-001",
                    "CV Sumber Pangan Jaya",
                    "Bpk. Hendra",
                    "081234567890",
                    "Jl. Raya Pasar Induk No. 12",
                    "Tempo 14 hari",
                ),
                (
                    "SUP-002",
                    "PT Distribusi Nusantara",
                    "Ibu Ratna",
                    "085611223344",
                    "Jl. Industri Barat Kav. 8",
                    "Pengiriman Selasa & Jumat",
                ),
                (
                    "SUP-003",
                    "UD Berkah Makmur",
                    "Bpk. Agus",
                    "082199887766",
                    "Jl. Ahmad Yani No. 45",
                    "Minimal order 5 karton",
                ),
            ];
            for (i, ex) in sup_examples.iter().enumerate() {
                let r = (i + 1) as u32;
                let tf = if i % 2 == 1 {
                    &styles.text_alt
                } else {
                    &styles.text
                };
                ws_sup
                    .write_string_with_format(r, 0, ex.0, tf)
                    .map_err(map_xlsx_err)?;
                ws_sup
                    .write_string_with_format(r, 1, ex.1, tf)
                    .map_err(map_xlsx_err)?;
                ws_sup
                    .write_string_with_format(r, 2, ex.2, tf)
                    .map_err(map_xlsx_err)?;
                ws_sup
                    .write_string_with_format(r, 3, ex.3, tf)
                    .map_err(map_xlsx_err)?;
                ws_sup
                    .write_string_with_format(r, 4, ex.4, tf)
                    .map_err(map_xlsx_err)?;
                ws_sup
                    .write_string_with_format(r, 5, ex.5, tf)
                    .map_err(map_xlsx_err)?;
            }

            write_guide_sheet(
                &mut wb,
                &styles,
                "Panduan Import Kategori & Suplier",
                &[
                    ("Sheet 'Kategori'", "Info", "Berisi daftar kategori produk. Kolom wajib: Nama Kategori *."),
                    ("Sheet 'Suplier'", "Info", "Berisi daftar pemasok barang. Kolom wajib: Nama Suplier *."),
                    ("Kode Suplier", "Opsional", "Jika kosong, sistem membuat kode otomatis SUP-xxxx."),
                    ("Urutan Kategori", "Opsional", "Angka urutan tampil kategori di layar kasir (0, 1, 2...)."),
                ],
                &[
                    "• Anda dapat mengisi salah satu sheet saja (Kategori saja atau Suplier saja) maupun keduanya sekaligus.",
                    "• Nama kategori yang sama (tidak membedakan huruf besar/kecil) akan terdeteksi sebagai duplikat.",
                ],
            )?;
        }
        TemplateKind::Customers => {
            let ws = wb.add_worksheet();
            ws.set_name("Pelanggan").map_err(map_xlsx_err)?;
            let headers = [
                ("Kode", 14.0),
                ("Nama Pelanggan *", 30.0),
                ("Telepon", 18.0),
                ("Alamat", 36.0),
                ("Limit Kasbon", 18.0),
                ("Catatan", 28.0),
            ];
            apply_header_row(ws, &headers, &styles)?;
            let examples = [
                (
                    "PLG-001",
                    "Warung Bu Siti",
                    "081355667788",
                    "RT 03 RW 02 Desa Sukamaju",
                    2000000,
                    "Langganan grosir mingguan",
                ),
                (
                    "PLG-002",
                    "Toko Barokah",
                    "085744332211",
                    "Jl. Kenanga No. 17",
                    5000000,
                    "Jatuh tempo 30 hari",
                ),
                (
                    "PLG-003",
                    "Bpk. Wahyu",
                    "087812340000",
                    "Perumahan Asri Blok B4",
                    500000,
                    "Member tetap",
                ),
            ];
            for (i, ex) in examples.iter().enumerate() {
                let r = (i + 1) as u32;
                let tf = if i % 2 == 1 {
                    &styles.text_alt
                } else {
                    &styles.text
                };
                let mf = if i % 2 == 1 {
                    &styles.money_alt
                } else {
                    &styles.money
                };
                ws.write_string_with_format(r, 0, ex.0, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 1, ex.1, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 2, ex.2, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 3, ex.3, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 4, ex.4 as f64, mf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 5, ex.5, tf)
                    .map_err(map_xlsx_err)?;
            }

            write_guide_sheet(
                &mut wb,
                &styles,
                "Panduan Import Data Pelanggan",
                &[
                    ("Kode", "Opsional", "Kode unik pelanggan (mis. PLG-001). Kosongkan agar dibuat otomatis."),
                    ("Nama Pelanggan *", "Wajib", "Nama lengkap pelanggan, warung, atau toko."),
                    ("Telepon", "Opsional", "Nomor telepon/WhatsApp untuk penagihan atau struk."),
                    ("Alamat", "Opsional", "Alamat pengiriman atau domisili."),
                    ("Limit Kasbon", "Opsional", "Batas maksimal hutang (Rupiah bulat, 0 = tanpa batas/tunai saja)."),
                    ("Catatan", "Opsional", "Catatan tambahan."),
                ],
                &[
                    "• Saldo hutang awal tidak diubah lewat import pelanggan demi menjaga akurasi buku besar piutang.",
                    "• Jika Kode sudah terdaftar di database, Anda dapat memilih mode Lewati atau Update saat commit.",
                ],
            )?;
        }
        TemplateKind::StockOpname => {
            let ws = wb.add_worksheet();
            ws.set_name("Cek Stok Fisik").map_err(map_xlsx_err)?;
            let headers = [
                ("Kode Barang / Barcode *", 24.0),
                ("Nama Barang (Referensi)", 32.0),
                ("Stok Sistem (Referensi)", 20.0),
                ("Stok Fisik *", 16.0),
                ("Catatan", 30.0),
            ];
            apply_header_row(ws, &headers, &styles)?;
            let examples = [
                (
                    "SMB-001",
                    "Beras Ramos Setra 5 Kg",
                    25.0,
                    24.0,
                    "1 zak rusak di gudang",
                ),
                (
                    "8992761002028",
                    "Minyak Goreng Bimoli 2L",
                    40.0,
                    40.0,
                    "Cocok",
                ),
                (
                    "SMB-003",
                    "Gula Pasir Gulaku 1 Kg",
                    30.5,
                    31.0,
                    "Selisih +0.5 Kg",
                ),
            ];
            for (i, ex) in examples.iter().enumerate() {
                let r = (i + 1) as u32;
                let tf = if i % 2 == 1 {
                    &styles.text_alt
                } else {
                    &styles.text
                };
                let qf = if i % 2 == 1 {
                    &styles.qty_alt
                } else {
                    &styles.qty
                };
                ws.write_string_with_format(r, 0, ex.0, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 1, ex.1, tf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 2, ex.2, qf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 3, ex.3, qf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(r, 4, ex.4, tf)
                    .map_err(map_xlsx_err)?;
            }

            write_guide_sheet(
                &mut wb,
                &styles,
                "Panduan Import Cek Stok Fisik",
                &[
                    ("Kode Barang / Barcode *", "Wajib", "Isi dengan Kode Barang atau Barcode yang sudah terdaftar di SakuToko."),
                    ("Nama Barang (Referensi)", "Opsional", "Hanya sebagai bantuan baca; sistem mencocokkan lewat Kode Barang / Barcode."),
                    ("Stok Sistem (Referensi)", "Opsional", "Sistem otomatis membaca stok aktual saat pratinjau & simpan."),
                    ("Stok Fisik *", "Wajib", "Jumlah fisik hasil hitung ulang (mendukung desimal, minimal 0)."),
                    ("Catatan", "Opsional", "Alasan selisih, mis. barang rusak, kedaluwarsa, atau salah hitung."),
                ],
                &[
                    "• Saat disimpan, SakuToko membuat sesi Cek Stok Fisik selesai dan mencatat seluruh selisih ke Kartu Stok.",
                    "• Pastikan semua kasir selesai memproses transaksi sebelum menjalankan cek stok fisik massal.",
                ],
            )?;
        }
    }

    wb.save_to_buffer().map_err(map_xlsx_err)
}

// ---------------------------------------------------------------------------
// 2. Parsing helpers for Import Preview
// ---------------------------------------------------------------------------

type SheetRows = (String, Vec<Vec<String>>);

fn data_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Float(f) => {
            if (f.fract()).abs() < 1e-9 && f.abs() < 1e15 {
                format!("{:.0}", f)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        Data::DateTime(dt) => {
            let serial = dt.as_f64();
            if serial.is_finite() && (1.0..2_958_466.0).contains(&serial) {
                let days = serial.floor() as i64;
                if let Some(epoch) = NaiveDate::from_ymd_opt(1899, 12, 30) {
                    if let Some(date) = epoch.checked_add_signed(chrono::Duration::days(days)) {
                        return date.format("%Y-%m-%d").to_string();
                    }
                }
            }
            dt.to_string()
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => {
            let trimmed = s.trim();
            if trimmed.len() >= 10 && NaiveDate::parse_from_str(&trimmed[..10], "%Y-%m-%d").is_ok()
            {
                trimmed[..10].to_string()
            } else {
                trimmed.to_string()
            }
        }
        Data::Error(_) => String::new(),
    }
}

fn read_sheets_from_bytes(bytes: &[u8]) -> AppResult<Vec<SheetRows>> {
    if bytes.is_empty() {
        return Err(AppError::Validation("Berkas import kosong.".to_string()));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(AppError::Validation(
            "Ukuran berkas import melebihi batas maksimal 25 MB.".to_string(),
        ));
    }

    if let Ok(mut workbook) = open_workbook_auto_from_rs(Cursor::new(bytes)) {
        let names = workbook.sheet_names().to_vec();
        let mut sheets = Vec::new();
        for name in names {
            if let Ok(range) = workbook.worksheet_range(&name) {
                let rows: Vec<Vec<String>> = range
                    .rows()
                    .map(|row| row.iter().map(data_to_string).collect())
                    .collect();
                sheets.push((name, rows));
            }
        }
        if !sheets.is_empty() {
            return Ok(sheets);
        }
    }

    // Fallback ke CSV (deteksi pemisah `;` atau `,`, buang UTF-8 BOM)
    let text = std::str::from_utf8(bytes).map_err(|_| {
        AppError::Validation(
            "Format berkas tidak dikenali. Gunakan berkas Excel (.xlsx, .xls, .ods) atau CSV UTF-8."
                .to_string(),
        )
    })?;
    let clean = text.strip_prefix('\u{feff}').unwrap_or(text);
    let first_line = clean.lines().next().unwrap_or("");
    let delimiter = if first_line.matches(';').count() > first_line.matches(',').count() {
        b';'
    } else if first_line.matches('\t').count() > first_line.matches(',').count() {
        b'\t'
    } else {
        b','
    };

    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(delimiter)
        .flexible(true)
        .from_reader(clean.as_bytes());

    let mut rows = Vec::new();
    for result in rdr.records() {
        let rec =
            result.map_err(|e| AppError::Validation(format!("Gagal membaca baris CSV: {e}")))?;
        rows.push(rec.iter().map(|s| s.trim().to_string()).collect());
    }
    if rows.is_empty() {
        return Err(AppError::Validation(
            "Berkas CSV tidak berisi data.".to_string(),
        ));
    }
    Ok(vec![("CSV".to_string(), rows)])
}

fn norm_header(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .replace('*', "")
        .replace(['(', ')', '/', '-', '_'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn build_header_map(headers: &[String]) -> HashMap<String, usize> {
    let mut map = HashMap::new();
    for (idx, h) in headers.iter().enumerate() {
        let key = norm_header(h);
        if !key.is_empty() {
            map.entry(key).or_insert(idx);
        }
    }
    map
}

fn get_cell<'a>(row: &'a [String], hmap: &HashMap<String, usize>, aliases: &[&str]) -> &'a str {
    for alias in aliases {
        if let Some(&idx) = hmap.get(&norm_header(alias)) {
            if let Some(val) = row.get(idx) {
                return val.trim();
            }
        }
    }
    ""
}

fn parse_rupiah_i64(raw: &str) -> Result<i64, String> {
    let cleaned = raw
        .trim()
        .replace("Rp", "")
        .replace("rp", "")
        .replace(' ', "");
    if cleaned.is_empty() {
        return Ok(0);
    }
    // Tangani angka Indonesia seperti "15.000" atau "15.000,00" maupun "15000.0"
    let normalized = if cleaned.contains(',') && cleaned.contains('.') {
        // Jika koma muncul setelah titik -> format ID "15.000,50"
        if cleaned.rfind(',') > cleaned.rfind('.') {
            cleaned.replace('.', "").replace(',', ".")
        } else {
            cleaned.replace(',', "")
        }
    } else if cleaned.contains(',') {
        // "15,000" (ribuan EN) vs "15,5" (desimal ID)
        let parts: Vec<&str> = cleaned.split(',').collect();
        if parts.len() == 2
            && parts[1].len() == 3
            && parts[0].chars().all(|c| c.is_ascii_digit() || c == '-')
        {
            cleaned.replace(',', "")
        } else {
            cleaned.replace(',', ".")
        }
    } else if cleaned.matches('.').count() > 1 {
        cleaned.replace('.', "")
    } else {
        // Satu titik: "15.000" -> ribuan, sedangkan "15000.0" -> float
        let parts: Vec<&str> = cleaned.split('.').collect();
        if parts.len() == 2 && parts[1].len() == 3 && parts[0].len() <= 3 {
            cleaned.replace('.', "")
        } else {
            cleaned
        }
    };

    let val: f64 = normalized
        .parse()
        .map_err(|_| format!("Nilai angka '{raw}' tidak valid."))?;
    if !val.is_finite() {
        return Err(format!("Nilai angka '{raw}' tidak valid."));
    }
    Ok(val.round() as i64)
}

fn parse_qty_f64(raw: &str) -> Result<f64, String> {
    let cleaned = raw.trim().replace(' ', "");
    if cleaned.is_empty() {
        return Ok(0.0);
    }
    let normalized = if cleaned.contains(',') && cleaned.contains('.') {
        if cleaned.rfind(',') > cleaned.rfind('.') {
            cleaned.replace('.', "").replace(',', ".")
        } else {
            cleaned.replace(',', "")
        }
    } else if cleaned.contains(',') {
        cleaned.replace(',', ".")
    } else {
        cleaned
    };

    let val: f64 = normalized
        .parse()
        .map_err(|_| format!("Jumlah '{raw}' bukan angka yang valid."))?;
    if !val.is_finite() {
        return Err(format!("Jumlah '{raw}' tidak valid."));
    }
    Ok(round_qty(val))
}

fn is_blank_row(row: &[String]) -> bool {
    row.iter().all(|c| c.trim().is_empty())
}

fn validate_ymd(raw: &str) -> Result<Option<String>, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Ok(None);
    }
    let candidate = if t.len() >= 10 { &t[..10] } else { t };
    if NaiveDate::parse_from_str(candidate, "%Y-%m-%d").is_ok() {
        Ok(Some(candidate.to_string()))
    } else if let Ok(d) = NaiveDate::parse_from_str(t, "%d/%m/%Y") {
        Ok(Some(d.format("%Y-%m-%d").to_string()))
    } else if let Ok(d) = NaiveDate::parse_from_str(t, "%d-%m-%Y") {
        Ok(Some(d.format("%Y-%m-%d").to_string()))
    } else {
        Err(format!(
            "Format tanggal '{t}' tidak valid. Gunakan YYYY-MM-DD (mis. 2027-06-30)."
        ))
    }
}

// ---------------------------------------------------------------------------
// 3. Preview Import
// ---------------------------------------------------------------------------

pub fn preview_import(db: &Database, kind: ImportKind, bytes: &[u8]) -> AppResult<ImportPreview> {
    let sheets = read_sheets_from_bytes(bytes)?;
    let mut rows_out = Vec::new();
    let mut errors_out = Vec::new();
    let mut warnings = Vec::new();
    let mut missing_cats = BTreeSet::new();

    match kind {
        ImportKind::Products => {
            let (_name, sheet_rows) = pick_data_sheet(
                &sheets,
                &[
                    "barang",
                    "daftar barang",
                    "katalog",
                    "produk",
                    "product",
                    "master produk",
                ],
            );
            if sheet_rows.len() < 2 {
                return Err(AppError::Validation(
                    "Sheet barang tidak memiliki baris data di bawah baris judul.".to_string(),
                ));
            }
            let hmap = build_header_map(&sheet_rows[0]);
            if !has_any_header(
                &hmap,
                &["nama barang", "nama produk", "nama", "name", "product name"],
            ) {
                return Err(AppError::Validation(
                    "Kolom wajib 'Nama Barang' tidak ditemukan pada baris judul. Gunakan template resmi SakuToko."
                        .to_string(),
                ));
            }

            let (existing_skus, existing_barcodes, existing_cats) = db.with_conn(|conn| {
                let skus = load_string_set(conn, "SELECT UPPER(sku) FROM products")?;
                let bcs = load_string_set(
                    conn,
                    "SELECT barcode FROM products WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != ''",
                )?;
                let cats = load_string_set(conn, "SELECT LOWER(name) FROM categories")?;
                Ok((skus, bcs, cats))
            })?;

            let mut seen_skus = HashSet::new();
            let mut seen_bcs = HashSet::new();

            for (i, row) in sheet_rows.iter().enumerate().skip(1) {
                if is_blank_row(row) {
                    continue;
                }
                let excel_row = i + 1;
                let mut row_errs = Vec::new();
                let mut is_dup = false;

                let sku = get_cell(
                    row,
                    &hmap,
                    &[
                        "kode barang",
                        "sku",
                        "kode sku",
                        "kode produk",
                        "kode",
                        "product code",
                    ],
                )
                .to_string();
                let barcode =
                    get_cell(row, &hmap, &["barcode", "kode batang", "ean", "ean13"]).to_string();
                let name = get_cell(
                    row,
                    &hmap,
                    &["nama barang", "nama produk", "nama", "name", "product name"],
                )
                .to_string();
                let category =
                    get_cell(row, &hmap, &["kategori", "kategori barang", "category"]).to_string();
                let base_unit_raw =
                    get_cell(row, &hmap, &["satuan", "satuan dasar", "unit", "base unit"]);
                let base_unit = if base_unit_raw.is_empty() {
                    "Pcs".to_string()
                } else {
                    base_unit_raw.to_string()
                };
                let buy_raw = get_cell(
                    row,
                    &hmap,
                    &[
                        "harga modal",
                        "harga beli hpp",
                        "harga beli",
                        "hpp rata rata",
                        "hpp",
                        "buy price avg",
                        "buy price",
                        "buy price last",
                        "modal",
                        "cost",
                        "cost price",
                    ],
                );
                let sell_raw =
                    get_cell(row, &hmap, &["harga jual", "sell price", "harga", "price"]);
                let stock_raw = get_cell(
                    row,
                    &hmap,
                    &["stok", "stok awal", "stock", "stock qty", "qty", "jumlah"],
                );
                let min_raw = get_cell(row, &hmap, &["stok minimum", "stok min", "min stock"]);
                let rack = get_cell(row, &hmap, &["lokasi rak", "rak", "rack", "rack location"])
                    .to_string();
                let exp_raw = get_cell(
                    row,
                    &hmap,
                    &[
                        "kedaluwarsa yyyy mm dd",
                        "kedaluwarsa",
                        "kadaluarsa",
                        "expired",
                        "expired date",
                        "exp",
                    ],
                );
                let desc = get_cell(
                    row,
                    &hmap,
                    &["keterangan", "deskripsi", "catatan", "description"],
                )
                .to_string();

                if name.is_empty() {
                    push_err(
                        &mut row_errs,
                        &mut errors_out,
                        excel_row,
                        "Nama Barang",
                        "Nama barang wajib diisi.",
                    );
                }

                let buy_price = match parse_rupiah_i64(buy_raw) {
                    Ok(v) if v < 0 => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Harga Modal",
                            "Harga modal tidak boleh negatif.",
                        );
                        0
                    }
                    Ok(v) => v,
                    Err(msg) => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Harga Modal",
                            &msg,
                        );
                        0
                    }
                };

                let sell_price = if sell_raw.is_empty() {
                    push_err(
                        &mut row_errs,
                        &mut errors_out,
                        excel_row,
                        "Harga Jual",
                        "Harga jual wajib diisi.",
                    );
                    0
                } else {
                    match parse_rupiah_i64(sell_raw) {
                        Ok(v) if v < 0 => {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Harga Jual",
                                "Harga jual tidak boleh negatif.",
                            );
                            0
                        }
                        Ok(v) => v,
                        Err(msg) => {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Harga Jual",
                                &msg,
                            );
                            0
                        }
                    }
                };

                let stock_qty = match parse_qty_f64(stock_raw) {
                    Ok(v) if v < 0.0 => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Stok Awal",
                            "Stok awal tidak boleh negatif.",
                        );
                        0.0
                    }
                    Ok(v) => v,
                    Err(msg) => {
                        push_err(&mut row_errs, &mut errors_out, excel_row, "Stok Awal", &msg);
                        0.0
                    }
                };

                let min_stock = match parse_qty_f64(min_raw) {
                    Ok(v) if v < 0.0 => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Stok Minimum",
                            "Stok minimum tidak boleh negatif.",
                        );
                        0.0
                    }
                    Ok(v) => v,
                    Err(msg) => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Stok Minimum",
                            &msg,
                        );
                        0.0
                    }
                };

                let expired_date = match validate_ymd(exp_raw) {
                    Ok(v) => v,
                    Err(msg) => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Kedaluwarsa",
                            &msg,
                        );
                        None
                    }
                };

                if !sku.is_empty() {
                    let up = sku.to_uppercase();
                    if !seen_skus.insert(up.clone()) {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Kode Barang",
                            &format!("Kode barang '{sku}' duplikat di dalam berkas import."),
                        );
                    } else if existing_skus.contains(&up) {
                        is_dup = true;
                    }
                }

                if !barcode.is_empty() {
                    if !seen_bcs.insert(barcode.clone()) {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Barcode",
                            &format!("Barcode '{barcode}' duplikat di dalam berkas import."),
                        );
                    } else if existing_barcodes.contains(&barcode) {
                        is_dup = true;
                    }
                }

                if !category.is_empty() && !existing_cats.contains(&category.to_lowercase()) {
                    missing_cats.insert(category.clone());
                }

                let is_valid = row_errs.is_empty();
                rows_out.push(ImportPreviewRow {
                    row: excel_row,
                    data: json!({
                        "row": excel_row,
                        "sku": sku,
                        "barcode": barcode,
                        "name": name,
                        "category": category,
                        "base_unit": base_unit,
                        "buy_price_avg": buy_price,
                        "sell_price": sell_price,
                        "stock_qty": stock_qty,
                        "min_stock": min_stock,
                        "rack_location": rack,
                        "expired_date": expired_date,
                        "description": desc,
                    }),
                    is_valid,
                    is_duplicate: is_dup,
                    errors: row_errs,
                });
            }

            if !missing_cats.is_empty() {
                warnings.push(format!(
                    "Ditemukan {} kategori baru yang belum ada di database. Centang opsi 'Buat kategori baru otomatis' saat menyimpan.",
                    missing_cats.len()
                ));
            }
        }
        ImportKind::CategoriesSuppliers => {
            let (existing_cats, existing_sup_codes) = db.with_conn(|conn| {
                let cats = load_string_set(conn, "SELECT LOWER(name) FROM categories")?;
                let codes = load_string_set(conn, "SELECT UPPER(code) FROM suppliers")?;
                Ok((cats, codes))
            })?;

            let mut seen_cats = HashSet::new();
            let mut seen_sup_codes = HashSet::new();
            let mut matched_any_sheet = false;

            for (sheet_name, sheet_rows) in &sheets {
                let lower_name = sheet_name.to_lowercase();
                if lower_name.contains("panduan") || sheet_rows.len() < 2 {
                    continue;
                }
                let hmap = build_header_map(&sheet_rows[0]);
                let is_cat_sheet = lower_name.contains("kategori")
                    || lower_name.contains("category")
                    || has_any_header(&hmap, &["nama kategori", "category name"]);
                let is_sup_sheet = lower_name.contains("suplier")
                    || lower_name.contains("supplier")
                    || has_any_header(&hmap, &["nama suplier", "nama supplier", "supplier name"]);

                if is_cat_sheet && !is_sup_sheet {
                    matched_any_sheet = true;
                    for (i, row) in sheet_rows.iter().enumerate().skip(1) {
                        if is_blank_row(row) {
                            continue;
                        }
                        let excel_row = i + 1;
                        let mut row_errs = Vec::new();
                        let mut is_dup = false;

                        let name =
                            get_cell(row, &hmap, &["nama kategori", "nama", "name"]).to_string();
                        let desc =
                            get_cell(row, &hmap, &["deskripsi", "keterangan", "description"])
                                .to_string();
                        let sort_raw = get_cell(row, &hmap, &["urutan", "sort", "sort order"]);
                        let sort_order = match parse_rupiah_i64(sort_raw) {
                            Ok(v) => v,
                            Err(msg) => {
                                push_err(&mut row_errs, &mut errors_out, excel_row, "Urutan", &msg);
                                0
                            }
                        };

                        if name.is_empty() {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Nama Kategori",
                                "Nama kategori wajib diisi.",
                            );
                        } else {
                            let lc = name.to_lowercase();
                            if !seen_cats.insert(lc.clone()) {
                                push_err(
                                    &mut row_errs,
                                    &mut errors_out,
                                    excel_row,
                                    "Nama Kategori",
                                    &format!("Kategori '{name}' duplikat di dalam berkas."),
                                );
                            } else if existing_cats.contains(&lc) {
                                is_dup = true;
                            }
                        }

                        rows_out.push(ImportPreviewRow {
                            row: excel_row,
                            data: json!({
                                "row": excel_row,
                                "entity": "category",
                                "name": name,
                                "description": desc,
                                "sort_order": sort_order,
                            }),
                            is_valid: row_errs.is_empty(),
                            is_duplicate: is_dup,
                            errors: row_errs,
                        });
                    }
                } else if is_sup_sheet {
                    matched_any_sheet = true;
                    for (i, row) in sheet_rows.iter().enumerate().skip(1) {
                        if is_blank_row(row) {
                            continue;
                        }
                        let excel_row = i + 1;
                        let mut row_errs = Vec::new();
                        let mut is_dup = false;

                        let code =
                            get_cell(row, &hmap, &["kode", "kode suplier", "code"]).to_string();
                        let name = get_cell(
                            row,
                            &hmap,
                            &["nama suplier", "nama supplier", "nama", "name"],
                        )
                        .to_string();
                        let contact = get_cell(
                            row,
                            &hmap,
                            &["nama kontak", "kontak", "pic", "contact person"],
                        )
                        .to_string();
                        let phone =
                            get_cell(row, &hmap, &["telepon", "hp", "telp", "whatsapp", "phone"])
                                .to_string();
                        let address = get_cell(row, &hmap, &["alamat", "address"]).to_string();
                        let notes =
                            get_cell(row, &hmap, &["catatan", "keterangan", "notes"]).to_string();

                        if name.is_empty() {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Nama Suplier",
                                "Nama suplier wajib diisi.",
                            );
                        }
                        if !code.is_empty() {
                            let up = code.to_uppercase();
                            if !seen_sup_codes.insert(up.clone()) {
                                push_err(
                                    &mut row_errs,
                                    &mut errors_out,
                                    excel_row,
                                    "Kode",
                                    &format!("Kode suplier '{code}' duplikat di dalam berkas."),
                                );
                            } else if existing_sup_codes.contains(&up) {
                                is_dup = true;
                            }
                        }

                        rows_out.push(ImportPreviewRow {
                            row: excel_row,
                            data: json!({
                                "row": excel_row,
                                "entity": "supplier",
                                "code": code,
                                "name": name,
                                "contact_person": contact,
                                "phone": phone,
                                "address": address,
                                "notes": notes,
                            }),
                            is_valid: row_errs.is_empty(),
                            is_duplicate: is_dup,
                            errors: row_errs,
                        });
                    }
                }
            }

            if !matched_any_sheet {
                return Err(AppError::Validation(
                    "Tidak ditemukan sheet 'Kategori' atau 'Suplier' yang valid. Gunakan template resmi SakuToko."
                        .to_string(),
                ));
            }
        }
        ImportKind::Customers => {
            let (_name, sheet_rows) = pick_data_sheet(&sheets, &["pelanggan", "customer"]);
            if sheet_rows.len() < 2 {
                return Err(AppError::Validation(
                    "Sheet pelanggan tidak memiliki baris data di bawah baris judul.".to_string(),
                ));
            }
            let hmap = build_header_map(&sheet_rows[0]);
            if !has_any_header(&hmap, &["nama pelanggan", "nama", "name"]) {
                return Err(AppError::Validation(
                    "Kolom wajib 'Nama Pelanggan' tidak ditemukan pada baris judul.".to_string(),
                ));
            }

            let existing_codes =
                db.with_conn(|conn| load_string_set(conn, "SELECT UPPER(code) FROM customers"))?;
            let mut seen_codes = HashSet::new();

            for (i, row) in sheet_rows.iter().enumerate().skip(1) {
                if is_blank_row(row) {
                    continue;
                }
                let excel_row = i + 1;
                let mut row_errs = Vec::new();
                let mut is_dup = false;

                let code = get_cell(row, &hmap, &["kode", "kode pelanggan", "code"]).to_string();
                let name = get_cell(row, &hmap, &["nama pelanggan", "nama", "name"]).to_string();
                let phone = get_cell(row, &hmap, &["telepon", "hp", "telp", "whatsapp", "phone"])
                    .to_string();
                let address = get_cell(row, &hmap, &["alamat", "address"]).to_string();
                let limit_raw = get_cell(
                    row,
                    &hmap,
                    &["limit kasbon", "batas kasbon", "credit limit", "limit"],
                );
                let notes = get_cell(row, &hmap, &["catatan", "keterangan", "notes"]).to_string();

                if name.is_empty() {
                    push_err(
                        &mut row_errs,
                        &mut errors_out,
                        excel_row,
                        "Nama Pelanggan",
                        "Nama pelanggan wajib diisi.",
                    );
                }
                let credit_limit = match parse_rupiah_i64(limit_raw) {
                    Ok(v) if v < 0 => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Limit Kasbon",
                            "Limit kasbon tidak boleh negatif.",
                        );
                        0
                    }
                    Ok(v) => v,
                    Err(msg) => {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Limit Kasbon",
                            &msg,
                        );
                        0
                    }
                };
                if !code.is_empty() {
                    let up = code.to_uppercase();
                    if !seen_codes.insert(up.clone()) {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "Kode",
                            &format!("Kode pelanggan '{code}' duplikat di dalam berkas."),
                        );
                    } else if existing_codes.contains(&up) {
                        is_dup = true;
                    }
                }

                rows_out.push(ImportPreviewRow {
                    row: excel_row,
                    data: json!({
                        "row": excel_row,
                        "code": code,
                        "name": name,
                        "phone": phone,
                        "address": address,
                        "credit_limit": credit_limit,
                        "notes": notes,
                    }),
                    is_valid: row_errs.is_empty(),
                    is_duplicate: is_dup,
                    errors: row_errs,
                });
            }
        }
        ImportKind::StockOpname => {
            let (_name, sheet_rows) = pick_data_sheet(
                &sheets,
                &["cek stok fisik", "cek stok", "opname", "stock", "stok"],
            );
            if sheet_rows.len() < 2 {
                return Err(AppError::Validation(
                    "Sheet cek stok fisik tidak memiliki baris data di bawah baris judul."
                        .to_string(),
                ));
            }
            let hmap = build_header_map(&sheet_rows[0]);
            if !has_any_header(
                &hmap,
                &[
                    "kode barang barcode",
                    "kode barcode",
                    "sku barcode",
                    "kode barang",
                    "kode produk",
                    "sku",
                    "barcode",
                    "kode",
                ],
            ) {
                return Err(AppError::Validation(
                    "Kolom wajib 'Kode Barang / Barcode' tidak ditemukan pada baris judul."
                        .to_string(),
                ));
            }

            // Batch-load active products in 1 query (eliminates per-row DB lock & N+1 queries)
            struct OpnameProdRef {
                id: String,
                sku: String,
                name: String,
                stock_qty: f64,
                is_bundle: bool,
            }
            let (by_sku_upper, by_barcode) = db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT id, sku, barcode, name, stock_qty, is_bundle
                     FROM products WHERE is_active = 1",
                )?;
                let mut sku_map: HashMap<String, usize> = HashMap::new();
                let mut bc_map: HashMap<String, usize> = HashMap::new();
                let mut all: Vec<OpnameProdRef> = Vec::new();
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, f64>(4)?,
                        r.get::<_, i64>(5)? != 0,
                    ))
                })?;
                for row in rows {
                    let (id, sku, bc, name, stock_qty, is_bundle) = row?;
                    let idx = all.len();
                    sku_map.insert(sku.to_uppercase(), idx);
                    if let Some(b) = bc.filter(|s| !s.is_empty()) {
                        bc_map.insert(b, idx);
                    }
                    all.push(OpnameProdRef {
                        id,
                        sku,
                        name,
                        stock_qty,
                        is_bundle,
                    });
                }
                Ok(((sku_map, all), bc_map))
            })?;
            let (sku_map, all_prods) = by_sku_upper;

            let mut seen_product_ids = HashSet::new();

            for (i, row) in sheet_rows.iter().enumerate().skip(1) {
                if is_blank_row(row) {
                    continue;
                }
                let excel_row = i + 1;
                let mut row_errs = Vec::new();

                let key = get_cell(
                    row,
                    &hmap,
                    &[
                        "kode barang barcode",
                        "kode barcode",
                        "sku barcode",
                        "kode barang",
                        "kode produk",
                        "sku",
                        "barcode",
                        "kode",
                    ],
                )
                .to_string();
                let counted_raw = get_cell(
                    row,
                    &hmap,
                    &[
                        "stok fisik",
                        "fisik",
                        "counted qty",
                        "qty fisik",
                        "jml fisik",
                        "hasil hitung",
                    ],
                );
                let notes = get_cell(row, &hmap, &["catatan", "keterangan", "notes"]).to_string();

                let mut matched: Option<(String, String, String, f64)> = None;
                if key.is_empty() {
                    push_err(
                        &mut row_errs,
                        &mut errors_out,
                        excel_row,
                        "SKU / Barcode",
                        "SKU atau Barcode wajib diisi.",
                    );
                } else {
                    let found_idx = sku_map
                        .get(&key.to_uppercase())
                        .or_else(|| by_barcode.get(&key))
                        .copied();
                    if let Some(pidx) = found_idx {
                        let pref = &all_prods[pidx];
                        if pref.is_bundle {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "SKU / Barcode",
                                &format!(
                                    "Produk paket '{key}' tidak memiliki stok fisik sendiri. Lakukan opname pada komponennya."
                                ),
                            );
                        } else if !seen_product_ids.insert(pref.id.clone()) {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "SKU / Barcode",
                                &format!(
                                    "Produk '{key}' muncul lebih dari satu kali dalam berkas opname."
                                ),
                            );
                        } else {
                            matched = Some((
                                pref.id.clone(),
                                pref.sku.clone(),
                                pref.name.clone(),
                                pref.stock_qty,
                            ));
                        }
                    } else {
                        push_err(
                            &mut row_errs,
                            &mut errors_out,
                            excel_row,
                            "SKU / Barcode",
                            &format!(
                                "Produk dengan SKU/Barcode '{key}' tidak ditemukan di database."
                            ),
                        );
                    }
                }

                let counted_qty = if counted_raw.is_empty() {
                    push_err(
                        &mut row_errs,
                        &mut errors_out,
                        excel_row,
                        "Stok Fisik",
                        "Stok fisik wajib diisi.",
                    );
                    0.0
                } else {
                    match parse_qty_f64(counted_raw) {
                        Ok(v) if v < 0.0 => {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Stok Fisik",
                                "Stok fisik tidak boleh negatif.",
                            );
                            0.0
                        }
                        Ok(v) => v,
                        Err(msg) => {
                            push_err(
                                &mut row_errs,
                                &mut errors_out,
                                excel_row,
                                "Stok Fisik",
                                &msg,
                            );
                            0.0
                        }
                    }
                };

                let (pid, sku, name, sys_qty) = matched.unwrap_or_default();
                let diff_qty = round_qty(counted_qty - sys_qty);

                rows_out.push(ImportPreviewRow {
                    row: excel_row,
                    data: json!({
                        "row": excel_row,
                        "product_id": pid,
                        "key": key,
                        "sku": sku,
                        "name": name,
                        "system_qty": sys_qty,
                        "counted_qty": counted_qty,
                        "diff_qty": diff_qty,
                        "notes": notes,
                    }),
                    is_valid: row_errs.is_empty(),
                    is_duplicate: false,
                    errors: row_errs,
                });
            }
        }
    }

    let total_rows = rows_out.len();
    let error_rows = rows_out.iter().filter(|r| !r.is_valid).count();
    let valid_rows = total_rows - error_rows;
    let duplicate_rows = rows_out.iter().filter(|r| r.is_duplicate).count();

    if duplicate_rows > 0 {
        warnings.push(format!(
            "Terdeteksi {duplicate_rows} baris yang sudah ada di database. Anda dapat memilih Lewati atau Update sebelum menyimpan."
        ));
    }

    Ok(ImportPreview {
        kind,
        total_rows,
        valid_rows,
        error_rows,
        duplicate_rows,
        missing_categories: missing_cats.into_iter().collect(),
        errors: errors_out,
        rows: rows_out,
        warnings,
    })
}

fn pick_data_sheet<'a>(
    sheets: &'a [SheetRows],
    preferred_keywords: &[&str],
) -> (&'a str, &'a [Vec<String>]) {
    for (name, rows) in sheets {
        let lower = name.to_lowercase();
        if lower.contains("panduan") {
            continue;
        }
        if preferred_keywords.iter().any(|k| lower.contains(k)) && !rows.is_empty() {
            return (name.as_str(), rows.as_slice());
        }
    }
    for (name, rows) in sheets {
        if !name.to_lowercase().contains("panduan") && !rows.is_empty() {
            return (name.as_str(), rows.as_slice());
        }
    }
    sheets
        .first()
        .map(|(n, r)| (n.as_str(), r.as_slice()))
        .unwrap_or(("", &[]))
}

fn has_any_header(hmap: &HashMap<String, usize>, aliases: &[&str]) -> bool {
    aliases.iter().any(|a| hmap.contains_key(&norm_header(a)))
}

fn push_err(
    row_errs: &mut Vec<String>,
    all_errs: &mut Vec<ImportRowError>,
    row: usize,
    column: &str,
    message: &str,
) {
    row_errs.push(format!("{column}: {message}"));
    all_errs.push(ImportRowError {
        row,
        column: column.to_string(),
        message: message.to_string(),
    });
}

fn load_string_set(conn: &rusqlite::Connection, sql: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare(sql)?;
    let iter = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut set = HashSet::new();
    for item in iter {
        set.insert(item?);
    }
    Ok(set)
}

// ---------------------------------------------------------------------------
// 4. Commit Import (single SQLite transaction)
// ---------------------------------------------------------------------------

fn val_str<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
}

fn val_i64(v: &Value, key: &str) -> i64 {
    match v.get(key) {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => parse_rupiah_i64(s).unwrap_or(0),
        _ => 0,
    }
}

fn val_f64(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => parse_qty_f64(s).unwrap_or(0.0),
        _ => 0.0,
    }
}

fn val_opt_str(v: &Value, key: &str) -> Option<String> {
    let s = val_str(v, key);
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

pub fn commit_import(
    db: &Database,
    actor: &AuthContext,
    req: ImportCommitRequest,
) -> AppResult<ImportCommitResult> {
    if actor.user_id != "system"
        && matches!(
            req.kind,
            ImportKind::Products | ImportKind::CategoriesSuppliers | ImportKind::StockOpname
        )
        && !actor.role.can_manage_catalog()
    {
        return Err(AppError::Forbidden(
            "Hanya Pemilik atau Manajer yang dapat melakukan import katalog dan stock opname."
                .to_string(),
        ));
    }

    if req.rows.is_empty() {
        return Err(AppError::Validation(
            "Tidak ada baris data yang dipilih untuk di-import.".to_string(),
        ));
    }

    db.with_tx(|tx| {
        let mut inserted = 0usize;
        let mut updated = 0usize;
        let mut skipped = 0usize;
        let mut failed = 0usize;
        let mut categories_created = 0usize;
        let mut errors = Vec::new();
        let now = now_iso();
        let note_text = req
            .note
            .clone()
            .unwrap_or_else(|| "Import data Excel SakuToko".to_string());

        match req.kind {
            ImportKind::Products => {
                let ref_no = next_doc_no(tx, "IMP")?;
                let mut cat_cache: HashMap<String, String> = HashMap::new();
                {
                    let mut stmt = tx.prepare("SELECT id, name FROM categories")?;
                    let iter = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
                    for row in iter {
                        let (id, name) = row?;
                        cat_cache.insert(name.to_lowercase(), id);
                    }
                }

                for (idx, row) in req.rows.iter().enumerate() {
                    let row_no = row.get("row").and_then(Value::as_u64).map(|u| u as usize).unwrap_or(idx + 2);
                    let name = val_str(row, "name");
                    if name.is_empty() {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Nama Produk".to_string(),
                            message: "Nama produk kosong.".to_string(),
                        });
                        continue;
                    }
                    let sell_price = val_i64(row, "sell_price");
                    let buy_price = val_i64(row, "buy_price_avg");
                    let stock_qty = round_qty(val_f64(row, "stock_qty"));
                    let min_stock = round_qty(val_f64(row, "min_stock"));
                    if sell_price < 0 || buy_price < 0 || stock_qty < 0.0 || min_stock < 0.0 {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Harga/Stok".to_string(),
                            message: "Harga atau stok tidak boleh bernilai negatif.".to_string(),
                        });
                        continue;
                    }

                    let sku_in = val_str(row, "sku");
                    let barcode_in = val_opt_str(row, "barcode");
                    let base_unit = {
                        let u = val_str(row, "base_unit");
                        if u.is_empty() { "Pcs" } else { u }
                    };
                    let rack = val_str(row, "rack_location");
                    let desc = val_str(row, "description");
                    let expired_date = val_opt_str(row, "expired_date");
                    let cat_name = val_str(row, "category");

                    let category_id: Option<String> = if cat_name.is_empty() {
                        None
                    } else if let Some(cid) = cat_cache.get(&cat_name.to_lowercase()) {
                        Some(cid.clone())
                    } else if req.auto_create_categories {
                        let cid = new_id();
                        tx.execute(
                            "INSERT INTO categories (id, name, description, sort_order, is_active, created_at, updated_at)
                             VALUES (?1, ?2, '', 0, 1, ?3, ?3)",
                            params![cid, cat_name, now],
                        )?;
                        cat_cache.insert(cat_name.to_lowercase(), cid.clone());
                        categories_created += 1;
                        Some(cid)
                    } else {
                        None
                    };

                    // Cari produk existing lewat SKU atau barcode aktif
                    let existing_id: Option<String> = if !sku_in.is_empty() {
                        tx.query_row(
                            "SELECT id FROM products WHERE UPPER(sku) = UPPER(?1) LIMIT 1",
                            params![sku_in],
                            |r| r.get(0),
                        )
                        .optional()?
                    } else {
                        None
                    }
                    .or_else(|| {
                        if let Some(ref bc) = barcode_in {
                            tx.query_row(
                                "SELECT id FROM products
                                 WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '' AND barcode = ?1
                                 LIMIT 1",
                                params![bc],
                                |r| r.get(0),
                            )
                            .optional()
                            .ok()
                            .flatten()
                        } else {
                            None
                        }
                    });

                    if let Some(pid) = existing_id {
                        match req.duplicate_strategy {
                            DuplicateStrategy::Skip => {
                                skipped += 1;
                            }
                            DuplicateStrategy::Update => {
                                // Pastikan barcode tidak bentrok dengan produk lain
                                let safe_bc: Option<String> = if let Some(ref bc) = barcode_in {
                                    let taken: Option<String> = tx
                                        .query_row(
                                            "SELECT id FROM products
                                             WHERE is_active = 1 AND barcode IS NOT NULL AND barcode != '' AND barcode = ?1 AND id != ?2
                                             LIMIT 1",
                                            params![bc, pid],
                                            |r| r.get(0),
                                        )
                                        .optional()?;
                                    if taken.is_some() { None } else { Some(bc.clone()) }
                                } else {
                                    None
                                };
                                tx.execute(
                                    "UPDATE products SET
                                        name = ?1,
                                        category_id = COALESCE(?2, category_id),
                                        base_unit = ?3,
                                        buy_price_avg = CASE WHEN ?4 > 0 THEN ?4 ELSE buy_price_avg END,
                                        buy_price_last = CASE WHEN ?4 > 0 THEN ?4 ELSE buy_price_last END,
                                        sell_price = ?5,
                                        min_stock = ?6,
                                        rack_location = CASE WHEN ?7 != '' THEN ?7 ELSE rack_location END,
                                        description = CASE WHEN ?8 != '' THEN ?8 ELSE description END,
                                        expired_date = COALESCE(?9, expired_date),
                                        barcode = COALESCE(?10, barcode),
                                        is_active = 1,
                                        updated_at = ?11
                                     WHERE id = ?12",
                                    params![
                                        name, category_id, base_unit, buy_price, sell_price,
                                        min_stock, rack, desc, expired_date, safe_bc, now, pid
                                    ],
                                )?;
                                updated += 1;
                            }
                        }
                    } else {
                        let pid = new_id();
                        let sku = if sku_in.is_empty() {
                            next_doc_no(tx, "PRD")?
                        } else {
                            sku_in.to_string()
                        };
                        tx.execute(
                            "INSERT INTO products (
                                id, sku, barcode, name, category_id, base_unit,
                                buy_price_avg, buy_price_last, sell_price, stock_qty,
                                min_stock, rack_location, description, expired_date,
                                is_active, created_at, updated_at
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?14, ?14)",
                            params![
                                pid, sku, barcode_in, name, category_id, base_unit,
                                buy_price, sell_price, stock_qty, min_stock, rack, desc,
                                expired_date, now
                            ],
                        )?;
                        if stock_qty > 0.0 {
                            record_stock_movement(
                                tx,
                                &pid,
                                "OPENING",
                                0.0,
                                stock_qty,
                                stock_qty,
                                buy_price,
                                Some("IMPORT"),
                                None,
                                Some(&ref_no),
                                &format!("Stok awal import Excel ({name})"),
                                actor,
                            )?;
                        }
                        inserted += 1;
                    }
                }
            }
            ImportKind::CategoriesSuppliers => {
                for (idx, row) in req.rows.iter().enumerate() {
                    let row_no = row.get("row").and_then(Value::as_u64).map(|u| u as usize).unwrap_or(idx + 2);
                    let entity = val_str(row, "entity");
                    let name = val_str(row, "name");
                    if name.is_empty() {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Nama".to_string(),
                            message: "Nama wajib diisi.".to_string(),
                        });
                        continue;
                    }

                    if entity.eq_ignore_ascii_case("supplier") {
                        let code_in = val_str(row, "code");
                        let contact = val_str(row, "contact_person");
                        let phone = val_str(row, "phone");
                        let address = val_str(row, "address");
                        let notes = val_str(row, "notes");

                        let existing: Option<String> = if !code_in.is_empty() {
                            tx.query_row(
                                "SELECT id FROM suppliers WHERE UPPER(code) = UPPER(?1) LIMIT 1",
                                params![code_in],
                                |r| r.get(0),
                            )
                            .optional()?
                        } else {
                            tx.query_row(
                                "SELECT id FROM suppliers WHERE LOWER(name) = LOWER(?1) LIMIT 1",
                                params![name],
                                |r| r.get(0),
                            )
                            .optional()?
                        };

                        if let Some(sid) = existing {
                            match req.duplicate_strategy {
                                DuplicateStrategy::Skip => skipped += 1,
                                DuplicateStrategy::Update => {
                                    tx.execute(
                                        "UPDATE suppliers SET name = ?1, contact_person = ?2, phone = ?3, address = ?4, notes = ?5, is_active = 1, updated_at = ?6 WHERE id = ?7",
                                        params![name, contact, phone, address, notes, now, sid],
                                    )?;
                                    updated += 1;
                                }
                            }
                        } else {
                            let sid = new_id();
                            let code = if code_in.is_empty() {
                                next_doc_no(tx, "SUP")?
                            } else {
                                code_in.to_string()
                            };
                            tx.execute(
                                "INSERT INTO suppliers (id, code, name, contact_person, phone, address, notes, total_debt, is_active, created_at, updated_at)
                                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 1, ?8, ?8)",
                                params![sid, code, name, contact, phone, address, notes, now],
                            )?;
                            inserted += 1;
                        }
                    } else {
                        let desc = val_str(row, "description");
                        let sort_order = val_i64(row, "sort_order");
                        let existing: Option<String> = tx
                            .query_row(
                                "SELECT id FROM categories WHERE LOWER(name) = LOWER(?1) LIMIT 1",
                                params![name],
                                |r| r.get(0),
                            )
                            .optional()?;
                        if let Some(cid) = existing {
                            match req.duplicate_strategy {
                                DuplicateStrategy::Skip => skipped += 1,
                                DuplicateStrategy::Update => {
                                    tx.execute(
                                        "UPDATE categories SET description = ?1, sort_order = ?2, is_active = 1, updated_at = ?3 WHERE id = ?4",
                                        params![desc, sort_order, now, cid],
                                    )?;
                                    updated += 1;
                                }
                            }
                        } else {
                            let cid = new_id();
                            tx.execute(
                                "INSERT INTO categories (id, name, description, sort_order, is_active, created_at, updated_at)
                                 VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)",
                                params![cid, name, desc, sort_order, now],
                            )?;
                            categories_created += 1;
                            inserted += 1;
                        }
                    }
                }
            }
            ImportKind::Customers => {
                for (idx, row) in req.rows.iter().enumerate() {
                    let row_no = row.get("row").and_then(Value::as_u64).map(|u| u as usize).unwrap_or(idx + 2);
                    let name = val_str(row, "name");
                    if name.is_empty() {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Nama Pelanggan".to_string(),
                            message: "Nama pelanggan kosong.".to_string(),
                        });
                        continue;
                    }
                    let code_in = val_str(row, "code");
                    let phone = val_str(row, "phone");
                    let address = val_str(row, "address");
                    let notes = val_str(row, "notes");
                    let credit_limit = val_i64(row, "credit_limit");
                    if credit_limit < 0 {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Limit Kasbon".to_string(),
                            message: "Limit kasbon tidak boleh negatif.".to_string(),
                        });
                        continue;
                    }

                    let existing: Option<String> = if !code_in.is_empty() {
                        tx.query_row(
                            "SELECT id FROM customers WHERE UPPER(code) = UPPER(?1) LIMIT 1",
                            params![code_in],
                            |r| r.get(0),
                        )
                        .optional()?
                    } else {
                        tx.query_row(
                            "SELECT id FROM customers WHERE LOWER(name) = LOWER(?1) AND phone = ?2 LIMIT 1",
                            params![name, phone],
                            |r| r.get(0),
                        )
                        .optional()?
                    };

                    if let Some(cid) = existing {
                        match req.duplicate_strategy {
                            DuplicateStrategy::Skip => skipped += 1,
                            DuplicateStrategy::Update => {
                                tx.execute(
                                    "UPDATE customers SET name = ?1, phone = ?2, address = ?3, credit_limit = ?4, notes = ?5, is_active = 1, updated_at = ?6 WHERE id = ?7",
                                    params![name, phone, address, credit_limit, notes, now, cid],
                                )?;
                                updated += 1;
                            }
                        }
                    } else {
                        let cid = new_id();
                        let code = if code_in.is_empty() {
                            next_doc_no(tx, "PLG")?
                        } else {
                            code_in.to_string()
                        };
                        tx.execute(
                            "INSERT INTO customers (id, code, name, phone, address, notes, credit_limit, total_debt, points, is_active, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, 1, ?8, ?8)",
                            params![cid, code, name, phone, address, notes, credit_limit, now],
                        )?;
                        inserted += 1;
                    }
                }
            }
            ImportKind::StockOpname => {
                let opname_id = new_id();
                let opname_no = next_doc_no(tx, "OPN")?;
                let title = req
                    .note
                    .clone()
                    .unwrap_or_else(|| format!("Stock Opname Import Excel ({})", today_ymd()));

                tx.execute(
                    "INSERT INTO stock_opnames (
                        id, opname_no, status, title, notes, user_id, user_name,
                        finalized_by, total_items, total_diff_qty, total_diff_value,
                        created_at, finalized_at
                    ) VALUES (?1, ?2, 'FINALIZED', ?3, ?4, ?5, ?6, ?6, 0, 0, 0, ?7, ?7)",
                    params![
                        opname_id,
                        opname_no,
                        title,
                        "Hasil import berkas Excel Stock Opname",
                        actor.user_id,
                        actor.full_name,
                        now
                    ],
                )?;

                let mut total_items = 0i64;
                let mut total_diff_qty = 0.0f64;
                let mut total_diff_val = 0i64;

                for (idx, row) in req.rows.iter().enumerate() {
                    let row_no = row.get("row").and_then(Value::as_u64).map(|u| u as usize).unwrap_or(idx + 2);
                    let pid_hint = val_str(row, "product_id");
                    let key_hint = val_str(row, "key");
                    let sku_hint = val_str(row, "sku");
                    let counted_qty = round_qty(val_f64(row, "counted_qty"));
                    let notes = val_str(row, "notes");

                    if counted_qty < 0.0 {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "Stok Fisik".to_string(),
                            message: "Stok fisik tidak boleh negatif.".to_string(),
                        });
                        continue;
                    }

                    let lookup = if !pid_hint.is_empty() {
                        tx.query_row(
                            "SELECT id, sku, name, base_unit, stock_qty, buy_price_avg, is_bundle FROM products WHERE id = ?1 LIMIT 1",
                            params![pid_hint],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, f64>(4)?, r.get::<_, i64>(5)?, r.get::<_, i64>(6)?)),
                        )
                        .optional()?
                    } else {
                        let search_key = if !key_hint.is_empty() { key_hint } else { sku_hint };
                        tx.query_row(
                            "SELECT id, sku, name, base_unit, stock_qty, buy_price_avg, is_bundle FROM products
                             WHERE is_active = 1 AND (UPPER(sku) = UPPER(?1) OR (barcode IS NOT NULL AND barcode != '' AND barcode = ?1))
                             LIMIT 1",
                            params![search_key],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, f64>(4)?, r.get::<_, i64>(5)?, r.get::<_, i64>(6)?)),
                        )
                        .optional()?
                    };

                    let Some((pid, sku, pname, base_unit, sys_qty, unit_cost, is_bundle)) = lookup else {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "SKU / Barcode".to_string(),
                            message: "Produk tidak ditemukan di database.".to_string(),
                        });
                        continue;
                    };
                    if is_bundle != 0 {
                        failed += 1;
                        errors.push(ImportRowError {
                            row: row_no,
                            column: "SKU / Barcode".to_string(),
                            message: format!("Produk paket '{pname}' tidak dapat diopname langsung."),
                        });
                        continue;
                    }

                    let diff_qty = round_qty(counted_qty - sys_qty);
                    let diff_val = (diff_qty * unit_cost as f64).round() as i64;
                    let item_id = new_id();

                    tx.execute(
                        "INSERT INTO stock_opname_items (
                            id, opname_id, product_id, product_sku, product_name, base_unit,
                            system_qty, counted_qty, diff_qty, unit_cost, diff_value,
                            notes, updated_at, updated_by
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                        ON CONFLICT(opname_id, product_id) DO UPDATE SET
                            counted_qty = excluded.counted_qty,
                            diff_qty = excluded.diff_qty,
                            diff_value = excluded.diff_value,
                            notes = excluded.notes,
                            updated_at = excluded.updated_at,
                            updated_by = excluded.updated_by",
                        params![
                            item_id, opname_id, pid, sku, pname, base_unit,
                            sys_qty, counted_qty, diff_qty, unit_cost, diff_val,
                            notes, now, actor.full_name
                        ],
                    )?;

                    if diff_qty.abs() > 1e-9 {
                        tx.execute(
                            "UPDATE products SET stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
                            params![counted_qty, now, pid],
                        )?;
                        record_stock_movement(
                            tx,
                            &pid,
                            "OPNAME",
                            sys_qty,
                            diff_qty,
                            counted_qty,
                            unit_cost,
                            Some("OPNAME"),
                            Some(&opname_id),
                            Some(&opname_no),
                            if notes.is_empty() { "Penyesuaian import Stock Opname" } else { notes },
                            actor,
                        )?;
                        updated += 1;
                    } else {
                        skipped += 1;
                    }

                    total_items += 1;
                    total_diff_qty = round_qty(total_diff_qty + diff_qty);
                    total_diff_val += diff_val;
                }

                tx.execute(
                    "UPDATE stock_opnames SET total_items = ?1, total_diff_qty = ?2, total_diff_value = ?3 WHERE id = ?4",
                    params![total_items, total_diff_qty, total_diff_val, opname_id],
                )?;
                inserted = total_items as usize;
            }
        }

        let summary = format!(
            "Import Excel ({:?}): {} ditambahkan, {} diperbarui, {} dilewati, {} gagal.",
            req.kind, inserted, updated, skipped, failed
        );
        write_audit(
            tx,
            actor,
            "EXCEL_IMPORT",
            "excel",
            None,
            &summary,
            Some(&json!({
                "kind": req.kind,
                "inserted": inserted,
                "updated": updated,
                "skipped": skipped,
                "failed": failed,
                "categories_created": categories_created,
                "note": note_text,
            })),
        )?;

        Ok(ImportCommitResult {
            inserted,
            updated,
            skipped,
            failed,
            categories_created,
            errors,
        })
    })
}

// ---------------------------------------------------------------------------
// 5. Styled Excel Exports with Rupiah Format & Formula SUM Totals
// ---------------------------------------------------------------------------

fn date_range(filter: &ReportFilter) -> (String, String) {
    let from = filter
        .date_from
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "1970-01-01".to_string());
    let to = filter
        .date_to
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(today_ymd);
    (from, to)
}

fn write_sum_row(
    ws: &mut Worksheet,
    styles: &ExcelStyles,
    row: u32,
    label_col_end: u16,
    money_cols: &[u16],
    qty_cols: &[u16],
    total_cols: u16,
) -> AppResult<()> {
    if row <= 1 {
        return Ok(());
    }
    ws.set_row_height(row, 24).map_err(map_xlsx_err)?;
    for c in 0..total_cols {
        if c == label_col_end {
            ws.write_string_with_format(row, c, "TOTAL", &styles.total_label)
                .map_err(map_xlsx_err)?;
        } else if money_cols.contains(&c) {
            let letter = col_letter(c);
            let formula = format!("=SUM({letter}2:{letter}{row})");
            ws.write_formula_with_format(row, c, Formula::new(formula), &styles.total_money)
                .map_err(map_xlsx_err)?;
        } else if qty_cols.contains(&c) {
            let letter = col_letter(c);
            let formula = format!("=SUM({letter}2:{letter}{row})");
            ws.write_formula_with_format(row, c, Formula::new(formula), &styles.total_qty)
                .map_err(map_xlsx_err)?;
        } else {
            ws.write_string_with_format(row, c, "", &styles.total_label)
                .map_err(map_xlsx_err)?;
        }
    }
    Ok(())
}

pub fn export_excel(db: &Database, kind: ExportKind, filter: &ReportFilter) -> AppResult<Vec<u8>> {
    let mut wb = Workbook::new();
    let styles = ExcelStyles::new();
    let (from_ymd, to_ymd) = date_range(filter);
    let from_iso = from_ymd.clone();
    let to_iso_excl = date_range_upper_exclusive(&to_ymd);

    match kind {
        ExportKind::Products => {
            let ws = wb.add_worksheet();
            ws.set_name("Daftar Barang").map_err(map_xlsx_err)?;
            let headers = [
                ("Kode Barang", 16.0),
                ("Barcode", 18.0),
                ("Nama Barang", 32.0),
                ("Kategori", 20.0),
                ("Satuan", 10.0),
                ("Harga Modal", 16.0),
                ("Harga Beli Terakhir", 18.0),
                ("Harga Jual", 16.0),
                ("Stok", 12.0),
                ("Stok Minimum", 14.0),
                ("Nilai Stok (Modal)", 18.0),
                ("Lokasi Rak", 14.0),
                ("Kedaluwarsa", 14.0),
                ("Status", 12.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT p.sku, COALESCE(p.barcode, ''), p.name, COALESCE(c.name, '-'),
                            p.base_unit, p.buy_price_avg, p.buy_price_last, p.sell_price,
                            p.stock_qty, p.min_stock, p.rack_location, COALESCE(p.expired_date, ''),
                            p.is_active
                     FROM products p
                     LEFT JOIN categories c ON c.id = p.category_id
                     ORDER BY p.is_active DESC, p.name ASC",
                )?;
                let iter = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, f64>(8)?,
                        r.get::<_, f64>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, i64>(12)?,
                    ))
                })?;

                for item in iter {
                    let (
                        sku,
                        bc,
                        name,
                        cat,
                        unit,
                        hpp_avg,
                        hpp_last,
                        sell,
                        stock,
                        min_s,
                        rack,
                        exp,
                        active,
                    ) = item?;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    let qf = if alt { &styles.qty_alt } else { &styles.qty };
                    let stock_val = (stock * hpp_avg as f64).round() as i64;

                    write_safe_str(ws, row, 0, &sku, tf)?;
                    write_safe_str(ws, row, 1, &bc, tf)?;
                    write_safe_str(ws, row, 2, &name, tf)?;
                    write_safe_str(ws, row, 3, &cat, tf)?;
                    write_safe_str(ws, row, 4, &unit, tf)?;
                    ws.write_number_with_format(row, 5, hpp_avg as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 6, hpp_last as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, sell as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, stock, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 9, min_s, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 10, stock_val as f64, mf)
                        .map_err(map_xlsx_err)?;
                    write_safe_str(ws, row, 11, &rack, tf)?;
                    write_safe_str(ws, row, 12, &exp, tf)?;
                    ws.write_string_with_format(
                        row,
                        13,
                        if active == 1 { "Aktif" } else { "Nonaktif" },
                        tf,
                    )
                    .map_err(map_xlsx_err)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws, &styles, row, 7, &[10], &[8], 14)?;
        }
        ExportKind::SalesSummary => {
            let ws = wb.add_worksheet();
            ws.set_name("Ringkasan Penjualan").map_err(map_xlsx_err)?;
            let headers = [
                ("No. Nota", 20.0),
                ("Tanggal", 20.0),
                ("Kasir", 18.0),
                ("Pelanggan", 22.0),
                ("Status", 16.0),
                ("Subtotal", 16.0),
                ("Diskon Barang", 14.0),
                ("Diskon Nota", 14.0),
                ("Pajak", 14.0),
                ("Total", 16.0),
                ("Harga Modal", 16.0),
                ("Laba Kotor", 16.0),
                ("Dibayar", 16.0),
                ("Kasbon", 16.0),
                ("Retur", 14.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT invoice_no, created_at, user_name, customer_name, status,
                            subtotal, item_discount_total, cart_discount_amount + points_discount_amount,
                            tax_amount, grand_total, hpp_total, paid_total, debt_amount, returned_amount
                     FROM sales
                     WHERE created_at >= ?1 AND created_at < ?2 AND status != 'HOLD'
                     ORDER BY created_at DESC",
                )?;
                let iter = stmt.query_map(params![from_iso, to_iso_excl], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, i64>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, i64>(13)?,
                    ))
                })?;

                for item in iter {
                    let (
                        inv,
                        dt,
                        cashier,
                        cust,
                        status,
                        sub,
                        idisc,
                        cdisc,
                        tax,
                        grand,
                        hpp,
                        paid,
                        debt,
                        ret,
                    ) = item?;
                    let gross = if status == "VOID" {
                        0
                    } else {
                        grand - tax - ret - hpp
                    };
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    write_safe_str(ws, row, 0, &inv, tf)?;
                    write_safe_str(ws, row, 1, &dt, tf)?;
                    write_safe_str(ws, row, 2, &cashier, tf)?;
                    write_safe_str(ws, row, 3, &cust, tf)?;
                    write_safe_str(ws, row, 4, &status, tf)?;
                    ws.write_number_with_format(row, 5, sub as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 6, idisc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, cdisc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, tax as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 9, grand as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 10, hpp as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 11, gross as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 12, paid as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 13, debt as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 14, ret as f64, mf)
                        .map_err(map_xlsx_err)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(
                ws,
                &styles,
                row,
                4,
                &[5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
                &[],
                15,
            )?;
        }
        ExportKind::SalesDetail => {
            let ws = wb.add_worksheet();
            ws.set_name("Detail Penjualan").map_err(map_xlsx_err)?;
            let headers = [
                ("No. Nota", 20.0),
                ("Tanggal", 20.0),
                ("Pelanggan", 22.0),
                ("Kode Barang", 16.0),
                ("Nama Barang", 30.0),
                ("Satuan", 10.0),
                ("Jml", 10.0),
                ("Harga Satuan", 16.0),
                ("Diskon", 14.0),
                ("Total Baris", 16.0),
                ("Modal Satuan", 14.0),
                ("Total Modal", 16.0),
                ("Laba Kotor", 16.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT s.invoice_no, s.created_at, s.customer_name, si.product_sku,
                            si.product_name, si.unit_name, si.qty, si.unit_price,
                            si.discount_amount, si.line_total, si.unit_cost_snapshot, si.base_qty
                     FROM sales s
                     INNER JOIN sale_items si ON si.sale_id = s.id
                     WHERE s.created_at >= ?1 AND s.created_at < ?2 AND s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
                     ORDER BY s.created_at DESC, si.product_name ASC",
                )?;
                let iter = stmt.query_map(params![from_iso, to_iso_excl], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, f64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, f64>(11)?,
                    ))
                })?;

                for item in iter {
                    let (inv, dt, cust, sku, pname, unit, qty, price, disc, total, hpp_unit, base_qty) = item?;
                    let hpp_total = (base_qty * hpp_unit as f64).round() as i64;
                    let gross = total - hpp_total;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt { &styles.money_alt } else { &styles.money };
                    let qf = if alt { &styles.qty_alt } else { &styles.qty };
                    write_safe_str(ws, row, 0, &inv, tf)?;
                    write_safe_str(ws, row, 1, &dt, tf)?;
                    write_safe_str(ws, row, 2, &cust, tf)?;
                    write_safe_str(ws, row, 3, &sku, tf)?;
                    write_safe_str(ws, row, 4, &pname, tf)?;
                    write_safe_str(ws, row, 5, &unit, tf)?;
                    ws.write_number_with_format(row, 6, qty, qf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, price as f64, mf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, disc as f64, mf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 9, total as f64, mf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 10, hpp_unit as f64, mf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 11, hpp_total as f64, mf).map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 12, gross as f64, mf).map_err(map_xlsx_err)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws, &styles, row, 5, &[8, 9, 11, 12], &[6], 13)?;
        }
        ExportKind::Purchases => {
            let ws = wb.add_worksheet();
            ws.set_name("Pembelian").map_err(map_xlsx_err)?;
            let headers = [
                ("No. Pembelian", 20.0),
                ("Tanggal", 20.0),
                ("Suplier", 24.0),
                ("No. Referensi", 18.0),
                ("Metode HPP", 12.0),
                ("Pembayaran", 14.0),
                ("Subtotal", 16.0),
                ("Diskon", 14.0),
                ("Pajak", 14.0),
                ("Total", 16.0),
                ("Dibayar", 16.0),
                ("Hutang", 16.0),
                ("Jatuh Tempo", 14.0),
                ("Status", 12.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT purchase_no, created_at, supplier_name, invoice_ref, hpp_method,
                            payment_method, subtotal, discount_amount, tax_amount, grand_total,
                            paid_amount, debt_amount, COALESCE(due_date, ''), status
                     FROM purchases
                     WHERE created_at >= ?1 AND created_at < ?2
                     ORDER BY created_at DESC",
                )?;
                let iter = stmt.query_map(params![from_iso, to_iso_excl], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, i64>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                    ))
                })?;

                for item in iter {
                    let (
                        pno,
                        dt,
                        sup,
                        iref,
                        hpp_m,
                        pm,
                        sub,
                        disc,
                        tax,
                        grand,
                        paid,
                        debt,
                        due,
                        status,
                    ) = item?;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    write_safe_str(ws, row, 0, &pno, tf)?;
                    write_safe_str(ws, row, 1, &dt, tf)?;
                    write_safe_str(ws, row, 2, &sup, tf)?;
                    write_safe_str(ws, row, 3, &iref, tf)?;
                    write_safe_str(ws, row, 4, &hpp_m, tf)?;
                    write_safe_str(ws, row, 5, &pm, tf)?;
                    ws.write_number_with_format(row, 6, sub as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, disc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, tax as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 9, grand as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 10, paid as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 11, debt as f64, mf)
                        .map_err(map_xlsx_err)?;
                    write_safe_str(ws, row, 12, &due, tf)?;
                    write_safe_str(ws, row, 13, &status, tf)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws, &styles, row, 5, &[6, 7, 8, 9, 10, 11], &[], 14)?;
        }
        ExportKind::StockLedger => {
            let ws = wb.add_worksheet();
            ws.set_name("Kartu Stok").map_err(map_xlsx_err)?;
            let headers = [
                ("Waktu", 20.0),
                ("Kode Barang", 16.0),
                ("Nama Barang", 30.0),
                ("Satuan", 10.0),
                ("Jenis Mutasi", 16.0),
                ("Stok Sebelum", 13.0),
                ("Perubahan", 13.0),
                ("Stok Sesudah", 13.0),
                ("Harga Modal", 14.0),
                ("No. Referensi", 20.0),
                ("Catatan", 30.0),
                ("Petugas", 18.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT m.created_at, p.sku, p.name, p.base_unit, m.movement_type,
                            m.qty_before, m.qty_delta, m.qty_after, m.unit_cost,
                            COALESCE(m.reference_no, ''), m.notes, m.user_name
                     FROM stock_movements m
                     INNER JOIN products p ON p.id = m.product_id
                     WHERE m.created_at >= ?1 AND m.created_at < ?2
                     ORDER BY m.created_at DESC, m.id DESC",
                )?;
                let iter = stmt.query_map(params![from_iso, to_iso_excl], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, f64>(5)?,
                        r.get::<_, f64>(6)?,
                        r.get::<_, f64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                    ))
                })?;

                for item in iter {
                    let (dt, sku, pname, unit, mtype, qb, qd, qa, cost, rno, notes, uname) = item?;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    let qf = if alt { &styles.qty_alt } else { &styles.qty };
                    write_safe_str(ws, row, 0, &dt, tf)?;
                    write_safe_str(ws, row, 1, &sku, tf)?;
                    write_safe_str(ws, row, 2, &pname, tf)?;
                    write_safe_str(ws, row, 3, &unit, tf)?;
                    write_safe_str(ws, row, 4, &mtype, tf)?;
                    ws.write_number_with_format(row, 5, qb, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 6, qd, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, qa, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, cost as f64, mf)
                        .map_err(map_xlsx_err)?;
                    write_safe_str(ws, row, 9, &rno, tf)?;
                    write_safe_str(ws, row, 10, &notes, tf)?;
                    write_safe_str(ws, row, 11, &uname, tf)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws, &styles, row, 5, &[], &[6], 12)?;
        }
        ExportKind::Debts => {
            let today = today_ymd();
            let ws_rec = wb.add_worksheet();
            ws_rec.set_name("Kasbon Pelanggan").map_err(map_xlsx_err)?;
            let headers_rec = [
                ("Pelanggan", 26.0),
                ("No. Nota", 20.0),
                ("Tanggal", 20.0),
                ("Jatuh Tempo", 14.0),
                ("Total Nota", 16.0),
                ("Sisa Kasbon", 16.0),
                ("Status", 20.0),
            ];
            apply_header_row(ws_rec, &headers_rec, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT customer_name, invoice_no, created_at, COALESCE(due_date, ''),
                            grand_total, debt_amount
                     FROM sales
                     WHERE status IN ('COMPLETED', 'PARTIAL_RETURN') AND debt_amount > 0
                     ORDER BY COALESCE(due_date, '9999-12-31') ASC",
                )?;
                let iter = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                })?;
                for item in iter {
                    let (cust, inv, dt, due, grand, debt) = item?;
                    let overdue = !due.is_empty() && due < today;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    write_safe_str(ws_rec, row, 0, &cust, tf)?;
                    write_safe_str(ws_rec, row, 1, &inv, tf)?;
                    write_safe_str(ws_rec, row, 2, &dt, tf)?;
                    write_safe_str(ws_rec, row, 3, &due, tf)?;
                    ws_rec
                        .write_number_with_format(row, 4, grand as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws_rec
                        .write_number_with_format(row, 5, debt as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws_rec
                        .write_string_with_format(
                            row,
                            6,
                            if overdue {
                                "LEWAT JATUH TEMPO"
                            } else {
                                "BELUM JATUH TEMPO"
                            },
                            tf,
                        )
                        .map_err(map_xlsx_err)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws_rec, &styles, row, 3, &[4, 5], &[], 7)?;

            let ws_pay = wb.add_worksheet();
            ws_pay.set_name("Utang Suplier").map_err(map_xlsx_err)?;
            let headers_pay = [
                ("Suplier", 26.0),
                ("No. Pembelian", 20.0),
                ("Tanggal", 20.0),
                ("Jatuh Tempo", 14.0),
                ("Total Pembelian", 16.0),
                ("Sisa Utang", 16.0),
                ("Status", 20.0),
            ];
            apply_header_row(ws_pay, &headers_pay, &styles)?;

            let mut prow = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT supplier_name, purchase_no, created_at, COALESCE(due_date, ''),
                            grand_total, debt_amount
                     FROM purchases
                     WHERE status = 'RECEIVED' AND debt_amount > 0
                     ORDER BY COALESCE(due_date, '9999-12-31') ASC",
                )?;
                let iter = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                })?;
                for item in iter {
                    let (sup, pno, dt, due, grand, debt) = item?;
                    let overdue = !due.is_empty() && due < today;
                    let alt = (prow - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    write_safe_str(ws_pay, prow, 0, &sup, tf)?;
                    write_safe_str(ws_pay, prow, 1, &pno, tf)?;
                    write_safe_str(ws_pay, prow, 2, &dt, tf)?;
                    write_safe_str(ws_pay, prow, 3, &due, tf)?;
                    ws_pay
                        .write_number_with_format(prow, 4, grand as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws_pay
                        .write_number_with_format(prow, 5, debt as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws_pay
                        .write_string_with_format(
                            prow,
                            6,
                            if overdue {
                                "LEWAT JATUH TEMPO"
                            } else {
                                "BELUM JATUH TEMPO"
                            },
                            tf,
                        )
                        .map_err(map_xlsx_err)?;
                    prow += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws_pay, &styles, prow, 3, &[4, 5], &[], 7)?;
        }
        ExportKind::ProfitLoss => {
            let ws = wb.add_worksheet();
            ws.set_name("Laba Rugi").map_err(map_xlsx_err)?;
            ws.set_column_width(0, 38.0).map_err(map_xlsx_err)?;
            ws.set_column_width(1, 22.0).map_err(map_xlsx_err)?;
            ws.set_column_width(2, 16.0).map_err(map_xlsx_err)?;

            let (
                store_name,
                gross_sales,
                item_disc,
                cart_disc,
                returns,
                tax,
                hpp,
                tx_count,
                other_inc,
                op_exp,
                exp_cats,
            ) = db.with_conn(|conn| {
                let sname: String = conn
                    .query_row("SELECT name FROM store_profile WHERE id = 1", [], |r| {
                        r.get(0)
                    })
                    .unwrap_or_else(|_| "SakuToko".to_string());
                let (gs, id, cd, ret, tx, h, cnt): (i64, i64, i64, i64, i64, i64, i64) = conn
                    .query_row(
                        "SELECT COALESCE(SUM(subtotal),0),
                                COALESCE(SUM(item_discount_total),0),
                                COALESCE(SUM(cart_discount_amount + points_discount_amount),0),
                                COALESCE(SUM(returned_amount),0),
                                COALESCE(SUM(tax_amount),0),
                                COALESCE(SUM(hpp_total),0),
                                COUNT(*)
                         FROM sales
                         WHERE created_at >= ?1 AND created_at < ?2
                           AND status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')",
                        params![from_iso, to_iso_excl],
                        |r| {
                            Ok((
                                r.get(0)?,
                                r.get(1)?,
                                r.get(2)?,
                                r.get(3)?,
                                r.get(4)?,
                                r.get(5)?,
                                r.get(6)?,
                            ))
                        },
                    )?;
                let ret_hpp: i64 = conn.query_row(
                    "SELECT CAST(COALESCE(ROUND(SUM(sri.base_qty * sri.unit_cost_snapshot)), 0) AS INTEGER)
                     FROM sale_return_items sri
                     JOIN sale_returns sr ON sr.id = sri.return_id
                     JOIN sales s ON s.id = sr.sale_id
                     WHERE s.status IN ('COMPLETED', 'PARTIAL_RETURN', 'RETURNED')
                       AND sr.created_at >= ?1 AND sr.created_at < ?2",
                    params![from_iso, to_iso_excl],
                    |r| r.get(0),
                )?;
                let effective_hpp = (h - ret_hpp).max(0);
                let (inc, exp): (i64, i64) = conn.query_row(
                    "SELECT
                        COALESCE(SUM(CASE WHEN entry_type = 'INCOME' THEN amount ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN entry_type = 'EXPENSE' THEN amount ELSE 0 END), 0)
                     FROM cash_entries
                     WHERE entry_date >= ?1 AND entry_date <= ?2",
                    params![from_ymd, to_ymd],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let mut stmt = conn.prepare(
                    "SELECT category, SUM(amount) FROM cash_entries
                         WHERE entry_type = 'EXPENSE' AND entry_date >= ?1 AND entry_date <= ?2
                         GROUP BY category ORDER BY SUM(amount) DESC",
                )?;
                let mut cats = Vec::new();
                let iter = stmt.query_map(params![from_ymd, to_ymd], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })?;
                for c in iter {
                    cats.push(c?);
                }
                Ok((sname, gs, id, cd, ret, tx, effective_hpp, cnt, inc, exp, cats))
            })?;

            let net_sales = (gross_sales - item_disc - cart_disc - returns).max(0);
            let gross_profit = net_sales - hpp;
            let net_profit = gross_profit + other_inc - op_exp;
            let gross_margin = if net_sales > 0 {
                (gross_profit as f64 / net_sales as f64) * 100.0
            } else {
                0.0
            };
            let net_margin = if net_sales > 0 {
                (net_profit as f64 / net_sales as f64) * 100.0
            } else {
                0.0
            };

            write_safe_str(
                ws,
                0,
                0,
                &format!("Laporan Laba Rugi - {store_name}"),
                &styles.title,
            )?;
            ws.write_string_with_format(
                1,
                0,
                format!("Periode: {from_ymd} s.d. {to_ymd}"),
                &styles.subtitle,
            )
            .map_err(map_xlsx_err)?;

            ws.set_row_height(3, 24).map_err(map_xlsx_err)?;
            ws.write_string_with_format(3, 0, "Komponen", &styles.header)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(3, 1, "Jumlah (Rp)", &styles.header)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(3, 2, "Catatan / %", &styles.header)
                .map_err(map_xlsx_err)?;
            ws.set_freeze_panes(4, 0).map_err(map_xlsx_err)?;

            let mut r = 4u32;
            let write_line = |ws: &mut Worksheet,
                              row: u32,
                              label: &str,
                              amount: i64,
                              note: &str,
                              highlight: bool|
             -> AppResult<()> {
                let lf = if highlight {
                    &styles.section_label
                } else {
                    &styles.text
                };
                let mf = if highlight {
                    &styles.section_money
                } else {
                    &styles.money
                };
                let nf = if highlight {
                    &styles.section_label
                } else {
                    &styles.text_center
                };
                ws.write_string_with_format(row, 0, label, lf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(row, 1, amount as f64, mf)
                    .map_err(map_xlsx_err)?;
                ws.write_string_with_format(row, 2, note, nf)
                    .map_err(map_xlsx_err)?;
                Ok(())
            };

            write_line(
                ws,
                r,
                "Penjualan Kotor",
                gross_sales,
                &format!("{tx_count} transaksi"),
                false,
            )?;
            r += 1;
            write_line(ws, r, "(-) Diskon Item", -item_disc, "", false)?;
            r += 1;
            write_line(ws, r, "(-) Diskon Nota", -cart_disc, "", false)?;
            r += 1;
            write_line(ws, r, "(-) Retur Penjualan", -returns, "", false)?;
            r += 1;
            write_line(ws, r, "Penjualan Bersih", net_sales, "100.0%", true)?;
            r += 1;
            write_line(ws, r, "(-) Harga Modal Terjual", -hpp, "", false)?;
            r += 1;
            write_line(
                ws,
                r,
                "Laba Kotor",
                gross_profit,
                &format!("{gross_margin:.1}%"),
                true,
            )?;
            r += 1;
            write_line(ws, r, "(+) Pendapatan Lain-lain", other_inc, "", false)?;
            r += 1;

            ws.write_string_with_format(r, 0, "Rincian Biaya Operasional", &styles.subheader)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(r, 1, "", &styles.subheader)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(r, 2, "", &styles.subheader)
                .map_err(map_xlsx_err)?;
            r += 1;
            let exp_start = r;
            if exp_cats.is_empty() {
                write_line(
                    ws,
                    r,
                    "  Tidak ada pengeluaran pada periode ini",
                    0,
                    "",
                    false,
                )?;
                r += 1;
            } else {
                for (cat, amt) in exp_cats {
                    let safe_cat = sanitize_spreadsheet_cell(&cat);
                    write_line(ws, r, &format!("  {safe_cat}"), -amt, "", false)?;
                    r += 1;
                }
            }
            let exp_end = r;
            ws.write_string_with_format(r, 0, "Total Biaya Operasional", &styles.section_label)
                .map_err(map_xlsx_err)?;
            ws.write_formula_with_format(
                r,
                1,
                Formula::new(format!("=SUM(B{}:B{})", exp_start + 1, exp_end)),
                &styles.section_money,
            )
            .map_err(map_xlsx_err)?;
            ws.write_string_with_format(r, 2, "", &styles.section_label)
                .map_err(map_xlsx_err)?;
            r += 1;

            ws.set_row_height(r, 26).map_err(map_xlsx_err)?;
            ws.write_string_with_format(r, 0, "LABA BERSIH", &styles.total_label)
                .map_err(map_xlsx_err)?;
            ws.write_number_with_format(r, 1, net_profit as f64, &styles.total_money)
                .map_err(map_xlsx_err)?;
            ws.write_number_with_format(r, 2, net_margin, &styles.percent)
                .map_err(map_xlsx_err)?;
            r += 2;
            write_line(
                ws,
                r,
                "Info: Pajak (PPN) Dipungut",
                tax,
                "Bukan pendapatan",
                false,
            )?;
        }
        ExportKind::Shifts => {
            let ws = wb.add_worksheet();
            ws.set_name("Shift Kasir").map_err(map_xlsx_err)?;
            let headers = [
                ("Waktu Buka", 20.0),
                ("Waktu Tutup", 20.0),
                ("Kasir", 18.0),
                ("Status", 10.0),
                ("Modal Awal", 15.0),
                ("Kas Seharusnya", 15.0),
                ("Kas Aktual", 15.0),
                ("Selisih", 14.0),
                ("Jml Transaksi", 13.0),
                ("Tunai", 15.0),
                ("Non-Tunai", 15.0),
                ("Kasbon", 14.0),
                ("Retur", 14.0),
                ("Kas Masuk", 14.0),
                ("Kas Keluar", 14.0),
                ("Catatan", 24.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT opened_at, COALESCE(closed_at, '-'), user_name, status,
                            opening_cash, COALESCE(expected_cash, 0), COALESCE(closing_cash, 0),
                            COALESCE(discrepancy, 0), total_sales_count, total_cash_sales,
                            total_non_cash_sales, total_debt_sales, total_returns_amount,
                            total_cash_in, total_cash_out, notes
                     FROM cashier_shifts
                     WHERE opened_at >= ?1 AND opened_at < ?2
                     ORDER BY opened_at DESC",
                )?;
                let iter = stmt.query_map(params![from_iso, to_iso_excl], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, i64>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, i64>(14)?,
                        r.get::<_, String>(15)?,
                    ))
                })?;

                for item in iter {
                    let (oa, ca, un, st, oc, ec, cc, disc, cnt, cs, ncs, ds, ret, ci, co, notes) =
                        item?;
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    let qf = if alt { &styles.qty_alt } else { &styles.qty };
                    write_safe_str(ws, row, 0, &oa, tf)?;
                    write_safe_str(ws, row, 1, &ca, tf)?;
                    write_safe_str(ws, row, 2, &un, tf)?;
                    write_safe_str(ws, row, 3, &st, tf)?;
                    ws.write_number_with_format(row, 4, oc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 5, ec as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 6, cc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 7, disc as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 8, cnt as f64, qf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 9, cs as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 10, ncs as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 11, ds as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 12, ret as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 13, ci as f64, mf)
                        .map_err(map_xlsx_err)?;
                    ws.write_number_with_format(row, 14, co as f64, mf)
                        .map_err(map_xlsx_err)?;
                    write_safe_str(ws, row, 15, &notes, tf)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(
                ws,
                &styles,
                row,
                3,
                &[4, 5, 6, 7, 9, 10, 11, 12, 13, 14],
                &[8],
                16,
            )?;
        }
        ExportKind::Expenses => {
            let ws = wb.add_worksheet();
            ws.set_name("Kas & Pengeluaran").map_err(map_xlsx_err)?;
            let headers = [
                ("Tanggal", 14.0),
                ("Jenis", 14.0),
                ("Kategori", 22.0),
                ("Metode", 14.0),
                ("Jumlah (Rp)", 18.0),
                ("Keterangan", 36.0),
                ("Petugas", 18.0),
            ];
            apply_header_row(ws, &headers, &styles)?;

            let mut row = 1u32;
            db.with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT entry_date, entry_type, category, payment_method, amount, description, user_name
                     FROM cash_entries
                     WHERE entry_date >= ?1 AND entry_date <= ?2
                     ORDER BY entry_date DESC, created_at DESC",
                )?;
                let iter = stmt.query_map(params![from_ymd, to_ymd], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })?;

                for item in iter {
                    let (dt, et, cat, pm, amt, desc, un) = item?;
                    let label = if et == "INCOME" { "Pemasukan" } else { "Pengeluaran" };
                    let alt = (row - 1) % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt { &styles.money_alt } else { &styles.money };
                    write_safe_str(ws, row, 0, &dt, tf)?;
                    write_safe_str(ws, row, 1, label, tf)?;
                    write_safe_str(ws, row, 2, &cat, tf)?;
                    write_safe_str(ws, row, 3, &pm, tf)?;
                    ws.write_number_with_format(row, 4, amt as f64, mf).map_err(map_xlsx_err)?;
                    write_safe_str(ws, row, 5, &desc, tf)?;
                    write_safe_str(ws, row, 6, &un, tf)?;
                    row += 1;
                }
                Ok(())
            })?;
            write_sum_row(ws, &styles, row, 3, &[4], &[], 7)?;
        }
    }

    wb.save_to_buffer().map_err(map_xlsx_err)
}

// ---------------------------------------------------------------------------
// 6. Smart Reorder Draft PO Export (supplier-grouped)
// ---------------------------------------------------------------------------

fn sanitize_sheet_name(raw: &str, used: &mut HashSet<String>) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '\\' | '/' | '?' | '*' | '[' | ']' | ':' => ' ',
            c if c.is_control() => ' ',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let base = if cleaned.is_empty() {
        "Suplier".to_string()
    } else {
        cleaned
    };

    let trunc = |s: &str, max_chars: usize| -> String { s.chars().take(max_chars).collect() };
    let mut candidate = trunc(&base, 31);
    let mut n = 2usize;
    while !used.insert(candidate.to_lowercase()) {
        let suffix = format!(" ({n})");
        let keep = 31usize.saturating_sub(suffix.chars().count());
        candidate = format!("{}{suffix}", trunc(&base, keep));
        n += 1;
    }
    candidate
}

/// Menghasilkan berkas `.xlsx` Draft Purchase Order per suplier untuk langsung dikirim lewat WhatsApp/email.
pub fn export_reorder_po_excel(
    store: &StoreProfile,
    groups: &[SupplierReorderGroup],
) -> AppResult<Vec<u8>> {
    let mut wb = Workbook::new();
    let styles = ExcelStyles::new();
    let today = today_ymd();
    let mut used_names = HashSet::new();
    used_names.insert("ringkasan po".to_string());

    // Sheet 1: Ringkasan PO
    {
        let ws = wb.add_worksheet();
        ws.set_name("Ringkasan PO").map_err(map_xlsx_err)?;
        write_safe_str(
            ws,
            0,
            0,
            &format!(
                "Draft Purchase Order (Saran Restock) - {}",
                store.name.trim()
            ),
            &styles.title,
        )?;
        ws.write_string_with_format(
            1,
            0,
            format!("Tanggal Dibuat: {today} • Total Suplier: {}", groups.len()),
            &styles.subtitle,
        )
        .map_err(map_xlsx_err)?;

        let headers = [
            ("No", 6.0),
            ("Suplier", 30.0),
            ("Telepon / WA", 18.0),
            ("Jumlah Barang", 14.0),
            ("Estimasi Total (Rp)", 20.0),
            ("Sheet Detail", 24.0),
        ];
        ws.set_row_height(3, 26).map_err(map_xlsx_err)?;
        for (idx, (label, width)) in headers.iter().enumerate() {
            ws.write_string_with_format(3, idx as u16, *label, &styles.header)
                .map_err(map_xlsx_err)?;
            ws.set_column_width(idx as u16, *width)
                .map_err(map_xlsx_err)?;
        }
        ws.set_freeze_panes(4, 0).map_err(map_xlsx_err)?;

        if groups.is_empty() {
            ws.write_string_with_format(
                4,
                0,
                "Tidak ada barang di bawah stok minimum saat ini.",
                &styles.subtitle,
            )
            .map_err(map_xlsx_err)?;
            ws.merge_range(
                4,
                0,
                4,
                5,
                "Tidak ada barang di bawah stok minimum saat ini.",
                &styles.subtitle,
            )
            .map_err(map_xlsx_err)?;
        } else {
            let mut sheet_names = Vec::with_capacity(groups.len());
            for g in groups {
                sheet_names.push(sanitize_sheet_name(&g.supplier_name, &mut used_names));
            }
            for (i, (g, sname)) in groups.iter().zip(sheet_names.iter()).enumerate() {
                let r = (4 + i) as u32;
                let alt = i % 2 == 1;
                let tf = if alt { &styles.text_alt } else { &styles.text };
                let mf = if alt {
                    &styles.money_alt
                } else {
                    &styles.money
                };
                let qf = if alt { &styles.qty_alt } else { &styles.qty };
                ws.write_number_with_format(r, 0, (i + 1) as f64, &styles.text_center)
                    .map_err(map_xlsx_err)?;
                write_safe_str(ws, r, 1, &g.supplier_name, tf)?;
                write_safe_str(ws, r, 2, &g.supplier_phone, tf)?;
                ws.write_number_with_format(r, 3, g.total_items as f64, qf)
                    .map_err(map_xlsx_err)?;
                ws.write_number_with_format(r, 4, g.total_estimated_cost as f64, mf)
                    .map_err(map_xlsx_err)?;
                write_safe_str(ws, r, 5, sname, tf)?;
            }
            let total_row = (4 + groups.len()) as u32;
            ws.set_row_height(total_row, 24).map_err(map_xlsx_err)?;
            ws.write_string_with_format(total_row, 0, "", &styles.total_label)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(total_row, 1, "GRAND TOTAL", &styles.total_label)
                .map_err(map_xlsx_err)?;
            ws.write_string_with_format(total_row, 2, "", &styles.total_label)
                .map_err(map_xlsx_err)?;
            ws.write_formula_with_format(
                total_row,
                3,
                Formula::new(format!("=SUM(D5:D{total_row})")),
                &styles.total_qty,
            )
            .map_err(map_xlsx_err)?;
            ws.write_formula_with_format(
                total_row,
                4,
                Formula::new(format!("=SUM(E5:E{total_row})")),
                &styles.total_money,
            )
            .map_err(map_xlsx_err)?;
            ws.write_string_with_format(total_row, 5, "", &styles.total_label)
                .map_err(map_xlsx_err)?;

            // Buat 1 sheet Draft PO per suplier
            for (g, sname) in groups.iter().zip(sheet_names.iter()) {
                let sws = wb.add_worksheet();
                sws.set_name(sname).map_err(map_xlsx_err)?;
                write_safe_str(
                    sws,
                    0,
                    0,
                    &format!("DRAFT PURCHASE ORDER - {}", g.supplier_name),
                    &styles.title,
                )?;
                sws.write_string_with_format(
                    1,
                    0,
                    format!(
                        "Dari: {} • Telp: {} • Kepada: {} ({}) • Tanggal: {today}",
                        store.name.trim(),
                        if store.phone.trim().is_empty() {
                            "-"
                        } else {
                            store.phone.trim()
                        },
                        g.supplier_name,
                        if g.supplier_phone.trim().is_empty() {
                            "-"
                        } else {
                            g.supplier_phone.trim()
                        }
                    ),
                    &styles.subtitle,
                )
                .map_err(map_xlsx_err)?;

                let cols = [
                    ("No", 6.0),
                    ("Kode Barang", 16.0),
                    ("Nama Barang", 32.0),
                    ("Satuan", 10.0),
                    ("Stok Saat Ini", 13.0),
                    ("Stok Minimum", 13.0),
                    ("Jml Pesan", 12.0),
                    ("Est. Harga Modal", 16.0),
                    ("Est. Subtotal", 18.0),
                    ("Catatan", 22.0),
                ];
                sws.set_row_height(3, 26).map_err(map_xlsx_err)?;
                for (idx, (label, width)) in cols.iter().enumerate() {
                    sws.write_string_with_format(3, idx as u16, *label, &styles.header)
                        .map_err(map_xlsx_err)?;
                    sws.set_column_width(idx as u16, *width)
                        .map_err(map_xlsx_err)?;
                }
                sws.set_freeze_panes(4, 0).map_err(map_xlsx_err)?;

                for (idx, item) in g.items.iter().enumerate() {
                    let r = (4 + idx) as u32;
                    let excel_r = r + 1;
                    let alt = idx % 2 == 1;
                    let tf = if alt { &styles.text_alt } else { &styles.text };
                    let mf = if alt {
                        &styles.money_alt
                    } else {
                        &styles.money
                    };
                    let qf = if alt { &styles.qty_alt } else { &styles.qty };
                    sws.write_number_with_format(r, 0, (idx + 1) as f64, &styles.text_center)
                        .map_err(map_xlsx_err)?;
                    write_safe_str(sws, r, 1, &item.sku, tf)?;
                    write_safe_str(sws, r, 2, &item.name, tf)?;
                    write_safe_str(sws, r, 3, &item.base_unit, tf)?;
                    sws.write_number_with_format(r, 4, item.stock_qty, qf)
                        .map_err(map_xlsx_err)?;
                    sws.write_number_with_format(r, 5, item.min_stock, qf)
                        .map_err(map_xlsx_err)?;
                    sws.write_number_with_format(r, 6, item.suggested_qty, qf)
                        .map_err(map_xlsx_err)?;
                    sws.write_number_with_format(r, 7, item.last_buy_price as f64, mf)
                        .map_err(map_xlsx_err)?;
                    sws.write_formula_with_format(
                        r,
                        8,
                        Formula::new(format!("=G{excel_r}*H{excel_r}")),
                        mf,
                    )
                    .map_err(map_xlsx_err)?;
                    sws.write_string_with_format(r, 9, "", tf)
                        .map_err(map_xlsx_err)?;
                }

                let trow = (4 + g.items.len()) as u32;
                sws.set_row_height(trow, 24).map_err(map_xlsx_err)?;
                for c in 0..10u16 {
                    if c == 5 {
                        sws.write_string_with_format(trow, c, "TOTAL", &styles.total_label)
                            .map_err(map_xlsx_err)?;
                    } else if c == 6 && !g.items.is_empty() {
                        sws.write_formula_with_format(
                            trow,
                            c,
                            Formula::new(format!("=SUM(G5:G{trow})")),
                            &styles.total_qty,
                        )
                        .map_err(map_xlsx_err)?;
                    } else if c == 8 && !g.items.is_empty() {
                        sws.write_formula_with_format(
                            trow,
                            c,
                            Formula::new(format!("=SUM(I5:I{trow})")),
                            &styles.total_money,
                        )
                        .map_err(map_xlsx_err)?;
                    } else {
                        sws.write_string_with_format(trow, c, "", &styles.total_label)
                            .map_err(map_xlsx_err)?;
                    }
                }

                sws.write_string_with_format(
                    trow + 2,
                    0,
                    format!(
                        "Mohon konfirmasi ketersediaan stok & harga terbaru. Hormat kami, {}.",
                        store.name.trim()
                    ),
                    &styles.subtitle,
                )
                .map_err(map_xlsx_err)?;
            }
        }
    }

    wb.save_to_buffer().map_err(map_xlsx_err)
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthContext, UserRole};

    fn owner_actor() -> AuthContext {
        AuthContext {
            user_id: "usr-owner".to_string(),
            username: "pemilik".to_string(),
            full_name: "Budi Pemilik".to_string(),
            role: UserRole::Owner,
            device_id: None,
            permissions: vec!["*".to_string()],
        }
    }

    fn setup_db() -> Database {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO users (id, username, full_name, role, password_hash, is_active)
                 VALUES ('usr-owner', 'pemilik', 'Budi Pemilik', 'OWNER', 'hash', 1)",
                [],
            )?;
            Ok(())
        })
        .expect("seed user");
        db
    }

    #[test]
    fn templates_generate_and_contain_panduan() {
        for kind in [
            TemplateKind::Products,
            TemplateKind::CategoriesSuppliers,
            TemplateKind::Customers,
            TemplateKind::StockOpname,
        ] {
            let bytes = generate_template(kind).expect("template bytes");
            assert!(!bytes.is_empty());
            let wb = open_workbook_auto_from_rs(Cursor::new(&bytes)).expect("parse xlsx");
            assert!(wb.sheet_names().iter().any(|s| s == "Panduan"));
        }
    }

    #[test]
    fn csv_preview_and_commit_products_with_opening_stock_and_skip_update() {
        let db = setup_db();
        let actor = owner_actor();
        let csv = "\u{feff}SKU;Barcode;Nama Produk *;Kategori;Satuan *;Harga Beli (HPP);Harga Jual *;Stok Awal;Stok Minimum;Lokasi Rak;Kedaluwarsa;Keterangan\n\
BRS-1;8990000000017;Beras Pandan 5kg;Sembako;Zak;65000;72000;10,5;3;A-1;2027-10-01;Pulen\n\
;8990000000024;Produk Tanpa Nama;Sembako;Pcs;1000;2000;5;1;;;;\n\
NEG-1;;Harga Negatif;Minuman;Pcs;-500;2000;2;1;;;;\n\
BRS-1;;Duplikat Dalam File;Sembako;Zak;60000;70000;2;1;;;;\n";

        let preview = preview_import(&db, ImportKind::Products, csv.as_bytes()).expect("preview");
        assert_eq!(preview.total_rows, 4);
        assert_eq!(preview.valid_rows, 2); // row 2 and row 3 (name is filled)
        assert_eq!(preview.error_rows, 2); // neg price + duplicate sku in file
        assert!(preview.missing_categories.contains(&"Sembako".to_string()));

        let valid_rows: Vec<Value> = preview
            .rows
            .iter()
            .filter(|r| r.is_valid)
            .map(|r| r.data.clone())
            .collect();
        let commit = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::Products,
                rows: valid_rows,
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: true,
                note: Some("Import awal".to_string()),
            },
        )
        .expect("commit");
        assert_eq!(commit.inserted, 2);
        assert_eq!(commit.categories_created, 1);

        // Pastikan opening stock tercatat di stock_movements
        let mov_count: i64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'OPENING'",
                    [],
                    |r| r.get(0),
                )
                .map_err(Into::into)
            })
            .expect("mov count");
        assert_eq!(mov_count, 2);

        // Preview ulang -> BRS-1 terdeteksi duplicate DB
        let csv2 = "SKU,Barcode,Nama Produk,Kategori,Satuan,Harga Beli,Harga Jual,Stok Awal\nBRS-1,8990000000017,Beras Pandan Super 5kg,Sembako,Zak,66000,75000,99\n";
        let preview2 =
            preview_import(&db, ImportKind::Products, csv2.as_bytes()).expect("preview2");
        assert_eq!(preview2.duplicate_rows, 1);

        let rows2: Vec<Value> = preview2.rows.into_iter().map(|r| r.data).collect();
        let upd = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::Products,
                rows: rows2,
                duplicate_strategy: DuplicateStrategy::Update,
                auto_create_categories: false,
                note: None,
            },
        )
        .expect("update commit");
        assert_eq!(upd.updated, 1);

        // Pastikan harga terupdate tapi stok berjalan (10.5) tidak tertimpa 99
        let (name, sell, stock): (String, i64, f64) = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT name, sell_price, stock_qty FROM products WHERE sku = 'BRS-1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(Into::into)
            })
            .expect("query product");
        assert_eq!(name, "Beras Pandan Super 5kg");
        assert_eq!(sell, 75000);
        assert!((stock - 10.5).abs() < 1e-6);
    }

    #[test]
    fn stock_opname_import_and_all_exports_work() {
        let db = setup_db();
        let actor = owner_actor();
        let tpl = generate_template(TemplateKind::Products).expect("tpl");
        let p = preview_import(&db, ImportKind::Products, &tpl).expect("preview tpl");
        assert_eq!(p.valid_rows, 3);
        let rows: Vec<Value> = p
            .rows
            .into_iter()
            .filter(|r| r.is_valid)
            .map(|r| r.data)
            .collect();
        commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::Products,
                rows,
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: true,
                note: None,
            },
        )
        .expect("commit products");

        // Import opname from template
        let op_tpl = generate_template(TemplateKind::StockOpname).expect("op tpl");
        let op_prev = preview_import(&db, ImportKind::StockOpname, &op_tpl).expect("op preview");
        assert_eq!(op_prev.valid_rows, 3);
        let op_rows: Vec<Value> = op_prev.rows.into_iter().map(|r| r.data).collect();
        let op_res = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::StockOpname,
                rows: op_rows,
                duplicate_strategy: DuplicateStrategy::Update,
                auto_create_categories: false,
                note: Some("Opname akhir tahun".to_string()),
            },
        )
        .expect("op commit");
        assert_eq!(op_res.inserted, 3);
        assert_eq!(op_res.updated, 2); // SMB-001 (25->24) & SMB-003 (30.5->31)

        // All 9 exports succeed and produce readable XLSX
        let filter = ReportFilter::default();
        for kind in [
            ExportKind::Products,
            ExportKind::SalesSummary,
            ExportKind::SalesDetail,
            ExportKind::Purchases,
            ExportKind::StockLedger,
            ExportKind::Debts,
            ExportKind::ProfitLoss,
            ExportKind::Shifts,
            ExportKind::Expenses,
        ] {
            let bytes = export_excel(&db, kind, &filter).expect("export xlsx");
            let wb = open_workbook_auto_from_rs(Cursor::new(&bytes)).expect("re-open export");
            assert!(!wb.sheet_names().is_empty());
        }
    }

    #[test]
    fn categories_suppliers_and_customers_template_roundtrip() {
        let db = setup_db();
        let actor = owner_actor();

        let cs_bytes = generate_template(TemplateKind::CategoriesSuppliers).expect("cs tpl");
        let cs_prev =
            preview_import(&db, ImportKind::CategoriesSuppliers, &cs_bytes).expect("cs prev");
        assert_eq!(cs_prev.valid_rows, 6);
        let cs_res = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::CategoriesSuppliers,
                rows: cs_prev.rows.into_iter().map(|r| r.data).collect(),
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: true,
                note: None,
            },
        )
        .expect("cs commit");
        assert_eq!(cs_res.inserted, 6);

        let cu_bytes = generate_template(TemplateKind::Customers).expect("cu tpl");
        let cu_prev = preview_import(&db, ImportKind::Customers, &cu_bytes).expect("cu prev");
        assert_eq!(cu_prev.valid_rows, 3);
        let cu_res = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::Customers,
                rows: cu_prev.rows.into_iter().map(|r| r.data).collect(),
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: false,
                note: None,
            },
        )
        .expect("cu commit");
        assert_eq!(cu_res.inserted, 3);
    }

    #[test]
    fn cashier_cannot_commit_product_import() {
        let db = setup_db();
        let cashier = AuthContext {
            user_id: "usr-kasir".to_string(),
            username: "kasir".to_string(),
            full_name: "Ani Kasir".to_string(),
            role: UserRole::Cashier,
            device_id: None,
            permissions: vec![],
        };
        let err = commit_import(
            &db,
            &cashier,
            ImportCommitRequest {
                kind: ImportKind::Products,
                rows: vec![json!({"name": "Item", "sell_price": 5000})],
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: false,
                note: None,
            },
        )
        .expect_err("cashier should be forbidden");
        assert_eq!(err.status_code(), 403);
    }

    #[test]
    fn reorder_po_excel_groups_and_sanitizes_sheet_names() {
        use crate::models::{HppMethod, ReorderSuggestionItem};

        let store = StoreProfile {
            id: 1,
            name: "Toko Tani Makmur".to_string(),
            tagline: String::new(),
            address: "Jl. Raya Desa No. 5".to_string(),
            phone: "081234567890".to_string(),
            npwp: String::new(),
            logo_path: None,
            qris_image_path: None,
            qris_text: String::new(),
            currency: "IDR".to_string(),
            tax_enabled: false,
            tax_percent: 0.0,
            receipt_header: String::new(),
            receipt_footer: String::new(),
            receipt_paper_width: "58mm".to_string(),
            receipt_show_logo: false,
            receipt_show_cashier: true,
            receipt_show_barcode: false,
            receipt_show_qr: true,
            receipt_qr_text: String::new(),
            printer_mode: "browser".to_string(),
            printer_name: String::new(),
            open_cash_drawer: false,
            auto_backup_enabled: true,
            auto_backup_keep: 14,
            last_auto_backup_at: None,
            hpp_method: HppMethod::Average,
            onboarding_completed: true,
            invoice_prefix: "INV".to_string(),
            purchase_prefix: "PO".to_string(),
            return_prefix: "RET".to_string(),
            opname_prefix: "OPN".to_string(),
            updated_at: "2026-12-31T10:00:00Z".to_string(),
            has_demo_data: false,
        };

        // Empty list produces valid workbook with Ringkasan PO sheet
        let empty_bytes = export_reorder_po_excel(&store, &[]).expect("empty reorder po");
        let empty_wb = open_workbook_auto_from_rs(Cursor::new(&empty_bytes)).expect("open empty");
        assert_eq!(empty_wb.sheet_names(), vec!["Ringkasan PO"]);

        let long_name = "CV Sumber Pangan Nusantara/Barat: Cabang Utama Sekali";
        let groups = vec![
            SupplierReorderGroup {
                supplier_id: Some("sup-1".to_string()),
                supplier_name: long_name.to_string(),
                supplier_phone: "081111222333".to_string(),
                items: vec![ReorderSuggestionItem {
                    product_id: "p1".to_string(),
                    sku: "PPK-001".to_string(),
                    name: "Pupuk Urea 50kg".to_string(),
                    base_unit: "Zak".to_string(),
                    stock_qty: 2.0,
                    min_stock: 5.0,
                    suggested_qty: 8.0,
                    last_buy_price: 120_000,
                    estimated_cost: 960_000,
                }],
                total_items: 1,
                total_estimated_cost: 960_000,
            },
            SupplierReorderGroup {
                supplier_id: Some("sup-2".to_string()),
                supplier_name: long_name.to_string(),
                supplier_phone: "085555666777".to_string(),
                items: vec![],
                total_items: 0,
                total_estimated_cost: 0,
            },
        ];

        let bytes = export_reorder_po_excel(&store, &groups).expect("reorder po xlsx");
        let wb = open_workbook_auto_from_rs(Cursor::new(&bytes)).expect("open reorder po");
        let names = wb.sheet_names();
        assert_eq!(names.len(), 3);
        assert_eq!(names[0], "Ringkasan PO");
        assert!(names[1].chars().count() <= 31);
        assert!(names[2].chars().count() <= 31);
        assert_ne!(names[1], names[2]);
        assert!(names[2].ends_with("(2)"));
    }

    #[test]
    fn export_neutralizes_csv_excel_formula_injection() {
        assert_eq!(
            sanitize_spreadsheet_cell("=CMD|' /C calc'!A0"),
            "'=CMD|' /C calc'!A0"
        );
        assert_eq!(sanitize_spreadsheet_cell("+1+1"), "'+1+1");
        assert_eq!(sanitize_spreadsheet_cell("-2+3"), "'-2+3");
        assert_eq!(sanitize_spreadsheet_cell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
        assert_eq!(sanitize_spreadsheet_cell("\t=1+1"), "'\t=1+1");
        assert_eq!(
            sanitize_spreadsheet_cell(" =HYPERLINK(\"x\")"),
            "' =HYPERLINK(\"x\")"
        );
        assert_eq!(sanitize_spreadsheet_cell("-"), "-");
        assert_eq!(sanitize_spreadsheet_cell("Beras Pandan"), "Beras Pandan");

        let db = setup_db();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO products (id, sku, name, base_unit, sell_price, stock_qty, rack_location)
                 VALUES ('p-inj', '=SKU1', '=HYPERLINK(\"http://evil\",\"Klik\")', 'Pcs', 5000, 1, '+A1')",
                [],
            )?;
            Ok(())
        })
        .expect("insert evil product");

        let bytes =
            export_excel(&db, ExportKind::Products, &ReportFilter::default()).expect("export");
        let mut wb = open_workbook_auto_from_rs(Cursor::new(&bytes)).expect("open xlsx");
        let range = wb.worksheet_range("Daftar Barang").expect("range");
        let row1 = range.rows().nth(1).expect("row 1");
        assert_eq!(data_to_string(&row1[0]), "'=SKU1");
        assert_eq!(
            data_to_string(&row1[2]),
            "'=HYPERLINK(\"http://evil\",\"Klik\")"
        );
        assert_eq!(data_to_string(&row1[11]), "'+A1");
    }

    #[test]
    fn import_accepts_canonical_and_legacy_column_aliases() {
        let db = setup_db();
        let actor = owner_actor();

        // 1. Template resmi baru memakai header Kamus Istilah Kanonik
        let tpl = generate_template(TemplateKind::Products).expect("tpl");
        let mut tpl_wb = open_workbook_auto_from_rs(Cursor::new(&tpl)).expect("open tpl");
        let tpl_range = tpl_wb.worksheet_range("Barang").expect("sheet Barang");
        let tpl_headers: Vec<String> = tpl_range
            .rows()
            .next()
            .expect("header row")
            .iter()
            .map(data_to_string)
            .collect();
        assert_eq!(tpl_headers[0], "Kode Barang");
        assert_eq!(tpl_headers[2], "Nama Barang *");
        assert_eq!(tpl_headers[4], "Satuan *");
        assert_eq!(tpl_headers[5], "Harga Modal");
        assert_eq!(tpl_headers[6], "Harga Jual *");
        assert_eq!(tpl_headers[7], "Stok");

        // 2. Import dengan header lama Inggris/teknis (SKU, BASE UNIT, BUY PRICE AVG, SELL PRICE, STOCK QTY)
        let legacy_en_csv = "SKU,Barcode,NAME,CATEGORY,BASE UNIT,BUY PRICE AVG,SELL PRICE,STOCK QTY,MIN STOCK,RACK LOCATION,EXPIRED DATE,DESCRIPTION\n\
LEG-EN-1,8991234000011,Gula Aren Lama,Sembako,Kg,18000,22000,12.5,3,B-01,2028-01-15,Dari template lama\n";
        let prev_en = preview_import(&db, ImportKind::Products, legacy_en_csv.as_bytes())
            .expect("preview legacy EN");
        assert_eq!(prev_en.valid_rows, 1);
        assert_eq!(prev_en.error_rows, 0);
        let row_en = &prev_en.rows[0].data;
        assert_eq!(row_en["sku"], "LEG-EN-1");
        assert_eq!(row_en["name"], "Gula Aren Lama");
        assert_eq!(row_en["base_unit"], "Kg");
        assert_eq!(row_en["buy_price_avg"], 18000);
        assert_eq!(row_en["sell_price"], 22000);
        assert_eq!(row_en["stock_qty"], 12.5);

        // 3. Import dengan header lama Indonesia (SKU, Nama Produk *, Harga Beli (HPP), Stok Awal)
        let legacy_id_csv =
            "SKU;Barcode;Nama Produk *;Kategori;Satuan *;HPP;Harga Jual *;Stok Awal;Stok Min\n\
LEG-ID-1;8991234000028;Minyak Lama 1L;Sembako;Botol;14000;16500;20;5\n";
        let prev_id = preview_import(&db, ImportKind::Products, legacy_id_csv.as_bytes())
            .expect("preview legacy ID");
        assert_eq!(prev_id.valid_rows, 1);
        assert_eq!(prev_id.rows[0].data["buy_price_avg"], 14000);
        assert_eq!(prev_id.rows[0].data["stock_qty"], 20.0);

        // 4. Import dengan header Kamus Istilah baru (Kode Barang, Nama Barang, Harga Modal, Harga Jual, Satuan, Stok)
        let canonical_csv =
            "Kode Barang,Barcode,Nama Barang,Kategori,Satuan,Harga Modal,Harga Jual,Stok\n\
KAN-01,8991234000035,Kopi Bubuk Baru,Minuman,Bungkus,9500,12000,30\n";
        let prev_kan = preview_import(&db, ImportKind::Products, canonical_csv.as_bytes())
            .expect("preview canonical");
        assert_eq!(prev_kan.valid_rows, 1);
        assert_eq!(prev_kan.rows[0].data["sku"], "KAN-01");
        assert_eq!(prev_kan.rows[0].data["buy_price_avg"], 9500);
        assert_eq!(prev_kan.rows[0].data["sell_price"], 12000);

        // Commit ketiganya lalu uji opname import dengan alias header lama & baru
        let all_rows: Vec<Value> = prev_en
            .rows
            .into_iter()
            .chain(prev_id.rows)
            .chain(prev_kan.rows)
            .map(|r| r.data)
            .collect();
        let res = commit_import(
            &db,
            &actor,
            ImportCommitRequest {
                kind: ImportKind::Products,
                rows: all_rows,
                duplicate_strategy: DuplicateStrategy::Skip,
                auto_create_categories: true,
                note: None,
            },
        )
        .expect("commit mixed");
        assert_eq!(res.inserted, 3);

        // Export produk baru harus bisa langsung dibaca ulang oleh preview_import!
        let exported =
            export_excel(&db, ExportKind::Products, &ReportFilter::default()).expect("export");
        let reimport = preview_import(&db, ImportKind::Products, &exported).expect("reimport");
        assert_eq!(reimport.valid_rows, 3);
        assert_eq!(reimport.duplicate_rows, 3);

        // Opname alias lama ("SKU / Barcode *") dan baru ("Kode Barang / Barcode *")
        let op_legacy = "SKU / Barcode *,Stok Fisik *\nLEG-EN-1,11\n";
        let op_prev_legacy =
            preview_import(&db, ImportKind::StockOpname, op_legacy.as_bytes()).expect("op legacy");
        assert_eq!(op_prev_legacy.valid_rows, 1);
        assert_eq!(op_prev_legacy.rows[0].data["sku"], "LEG-EN-1");

        let op_new = "Kode Barang / Barcode *,Stok Fisik *\nKAN-01,28\n";
        let op_prev_new =
            preview_import(&db, ImportKind::StockOpname, op_new.as_bytes()).expect("op new");
        assert_eq!(op_prev_new.valid_rows, 1);
        assert_eq!(op_prev_new.rows[0].data["sku"], "KAN-01");
    }
}

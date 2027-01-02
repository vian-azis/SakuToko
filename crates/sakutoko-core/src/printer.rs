use std::fmt::Write as _;
use std::path::Path;

use base64::Engine as _;
use qrcode::render::svg;
use qrcode::QrCode;

use crate::models::{
    BarcodeLabelConfig, BarcodeLabelItem, Customer, ReceiptConfig, Sale, SaleItem, SalePayment,
    StoreProfile,
};

// ---------------------------------------------------------------------------
// Rupiah, Quantity & Terbilang helpers
// ---------------------------------------------------------------------------

pub fn format_rupiah(amount: i64) -> String {
    let neg = amount < 0;
    let abs = amount.unsigned_abs().to_string();
    let mut grouped = String::with_capacity(abs.len() + abs.len() / 3);
    for (i, ch) in abs.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    let formatted: String = grouped.chars().rev().collect();
    if neg {
        format!("-Rp {formatted}")
    } else {
        format!("Rp {formatted}")
    }
}

fn format_qty_id(qty: f64) -> String {
    let rounded = (qty * 10_000.0).round() / 10_000.0;
    if rounded.fract().abs() < 1e-6 {
        format!("{:.0}", rounded)
    } else {
        let s = format!("{rounded:.4}");
        let trimmed = s.trim_end_matches('0').trim_end_matches('.');
        trimmed.replace('.', ",")
    }
}

fn terbilang_u64(n: u64) -> String {
    const SATUAN: [&str; 12] = [
        "", "Satu", "Dua", "Tiga", "Empat", "Lima", "Enam", "Tujuh", "Delapan", "Sembilan",
        "Sepuluh", "Sebelas",
    ];
    match n {
        0 => String::new(),
        1..=11 => SATUAN[n as usize].to_string(),
        12..=19 => format!("{} Belas", terbilang_u64(n - 10)),
        20..=99 => {
            let tens = format!("{} Puluh", terbilang_u64(n / 10));
            let rem = n % 10;
            if rem == 0 {
                tens
            } else {
                format!("{tens} {}", terbilang_u64(rem))
            }
        }
        100..=199 => {
            let rem = n - 100;
            if rem == 0 {
                "Seratus".to_string()
            } else {
                format!("Seratus {}", terbilang_u64(rem))
            }
        }
        200..=999 => {
            let h = format!("{} Ratus", terbilang_u64(n / 100));
            let rem = n % 100;
            if rem == 0 {
                h
            } else {
                format!("{h} {}", terbilang_u64(rem))
            }
        }
        1_000..=1_999 => {
            let rem = n - 1_000;
            if rem == 0 {
                "Seribu".to_string()
            } else {
                format!("Seribu {}", terbilang_u64(rem))
            }
        }
        2_000..=999_999 => {
            let th = format!("{} Ribu", terbilang_u64(n / 1_000));
            let rem = n % 1_000;
            if rem == 0 {
                th
            } else {
                format!("{th} {}", terbilang_u64(rem))
            }
        }
        1_000_000..=999_999_999 => {
            let m = format!("{} Juta", terbilang_u64(n / 1_000_000));
            let rem = n % 1_000_000;
            if rem == 0 {
                m
            } else {
                format!("{m} {}", terbilang_u64(rem))
            }
        }
        1_000_000_000..=999_999_999_999 => {
            let b = format!("{} Miliar", terbilang_u64(n / 1_000_000_000));
            let rem = n % 1_000_000_000;
            if rem == 0 {
                b
            } else {
                format!("{b} {}", terbilang_u64(rem))
            }
        }
        _ => {
            let t = format!("{} Triliun", terbilang_u64(n / 1_000_000_000_000));
            let rem = n % 1_000_000_000_000;
            if rem == 0 {
                t
            } else {
                format!("{t} {}", terbilang_u64(rem))
            }
        }
    }
}

/// Mengubah nominal Rupiah menjadi kalimat Bahasa Indonesia (mis. "Lima Belas Ribu Rupiah").
pub fn terbilang_rupiah(amount: i64) -> String {
    if amount == 0 {
        return "Nol Rupiah".to_string();
    }
    let words = terbilang_u64(amount.unsigned_abs());
    if amount < 0 {
        format!("Minus {words} Rupiah")
    } else {
        format!("{words} Rupiah")
    }
}

fn payment_method_label(method: &str) -> &'static str {
    match method.to_ascii_uppercase().as_str() {
        "CASH" => "Tunai",
        "TRANSFER" => "Transfer",
        "QRIS" => "QRIS",
        "DEBT" => "Kasbon",
        _ => "Lainnya",
    }
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn to_printer_ascii(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\n' | '\r' | ' '..='~' => out.push(ch),
            '\u{2013}' | '\u{2014}' => out.push('-'),
            '‘' | '’' => out.push('\''),
            '“' | '”' => out.push('"'),
            '×' => out.push('x'),
            '•' => out.push('*'),
            _ => out.push(' '),
        }
    }
    out
}

fn wrap_text(text: &str, width: usize) -> Vec<String> {
    let safe_w = width.max(8);
    let clean = to_printer_ascii(text);
    let mut lines = Vec::new();
    for raw_line in clean.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            lines.push(String::new());
            continue;
        }
        let mut current = String::new();
        for word in trimmed.split_whitespace() {
            if current.is_empty() {
                if word.len() > safe_w {
                    let mut start = 0;
                    while start < word.len() {
                        let end = (start + safe_w).min(word.len());
                        lines.push(word[start..end].to_string());
                        start = end;
                    }
                } else {
                    current.push_str(word);
                }
            } else if current.len() + 1 + word.len() <= safe_w {
                current.push(' ');
                current.push_str(word);
            } else {
                lines.push(std::mem::take(&mut current));
                if word.len() > safe_w {
                    let mut start = 0;
                    while start < word.len() {
                        let end = (start + safe_w).min(word.len());
                        lines.push(word[start..end].to_string());
                        start = end;
                    }
                } else {
                    current.push_str(word);
                }
            }
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

fn format_lr(left: &str, right: &str, width: usize) -> String {
    let l = to_printer_ascii(left);
    let r = to_printer_ascii(right);
    if l.len() + r.len() < width {
        let gap = width - l.len() - r.len();
        format!("{l}{}{r}", " ".repeat(gap))
    } else if r.len() >= width {
        format!("{l}\n{r}")
    } else {
        let max_l = width.saturating_sub(r.len() + 1);
        let trunc_l = if l.len() > max_l { &l[..max_l] } else { &l };
        let gap = width.saturating_sub(trunc_l.len() + r.len());
        format!("{trunc_l}{}{r}", " ".repeat(gap))
    }
}

fn format_display_date(iso: &str) -> String {
    if iso.len() >= 16 {
        let date = &iso[..10];
        let time = &iso[11..16];
        format!("{date} {time}")
    } else {
        iso.to_string()
    }
}

// ---------------------------------------------------------------------------
// 1. Raw ESC/POS Thermal Receipt Generator (58mm = 32 chars, 80mm = 48 chars)
// ---------------------------------------------------------------------------

pub fn build_escpos_receipt(
    store: &StoreProfile,
    sale: &Sale,
    items: &[SaleItem],
    payments: &[SalePayment],
    config: &ReceiptConfig,
) -> Vec<u8> {
    let width: usize = if config.paper_width == "80mm" { 48 } else { 32 };
    let divider = "-".repeat(width);
    let eq_divider = "=".repeat(width);
    let mut buf: Vec<u8> = Vec::with_capacity(1024);

    let push_line = |b: &mut Vec<u8>, s: &str| {
        b.extend_from_slice(to_printer_ascii(s).as_bytes());
        b.push(b'\n');
    };

    // Init printer: ESC @
    buf.extend_from_slice(&[0x1B, 0x40]);

    // Center align: ESC a 1
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]);
    // Bold on + double height (GS ! 0x01 for 58mm, double width+height 0x11 for 80mm)
    buf.extend_from_slice(&[0x1B, 0x45, 0x01]);
    let name_size = if width >= 48 { 0x11 } else { 0x01 };
    buf.extend_from_slice(&[0x1D, 0x21, name_size]);
    for line in wrap_text(
        &store.name,
        if name_size == 0x11 { width / 2 } else { width },
    ) {
        push_line(&mut buf, &line);
    }
    // Reset size & bold
    buf.extend_from_slice(&[0x1D, 0x21, 0x00]);
    buf.extend_from_slice(&[0x1B, 0x45, 0x00]);

    if !store.tagline.trim().is_empty() {
        for line in wrap_text(&store.tagline, width) {
            push_line(&mut buf, &line);
        }
    }
    if !store.address.trim().is_empty() {
        for line in wrap_text(&store.address, width) {
            push_line(&mut buf, &line);
        }
    }
    if !store.phone.trim().is_empty() {
        push_line(&mut buf, &format!("Telp: {}", store.phone.trim()));
    }
    if !store.receipt_header.trim().is_empty() {
        for line in wrap_text(&store.receipt_header, width) {
            push_line(&mut buf, &line);
        }
    }

    push_line(&mut buf, &eq_divider);

    // Left align: ESC a 0
    buf.extend_from_slice(&[0x1B, 0x61, 0x00]);
    push_line(&mut buf, &format_lr("No.", &sale.invoice_no, width));
    push_line(
        &mut buf,
        &format_lr("Tgl", &format_display_date(&sale.created_at), width),
    );
    if config.show_cashier {
        push_line(&mut buf, &format_lr("Kasir", &sale.user_name, width));
    }
    if !sale.customer_name.trim().is_empty() && sale.customer_name != "Pelanggan Umum" {
        push_line(&mut buf, &format_lr("Plg", &sale.customer_name, width));
    }
    if sale.status == "VOID" {
        buf.extend_from_slice(&[0x1B, 0x45, 0x01]);
        push_line(&mut buf, "*** TRANSAKSI DIBATALKAN ***");
        buf.extend_from_slice(&[0x1B, 0x45, 0x00]);
    }

    push_line(&mut buf, &divider);

    for item in items {
        for line in wrap_text(&item.product_name, width) {
            push_line(&mut buf, &line);
        }
        let qty_price = format!(
            "{} {} x {}",
            format_qty_id(item.qty),
            item.unit_name,
            format_rupiah(item.unit_price)
        );
        push_line(
            &mut buf,
            &format_lr(&qty_price, &format_rupiah(item.line_total), width),
        );
        if item.discount_amount > 0 {
            push_line(
                &mut buf,
                &format_lr(
                    "  Diskon item",
                    &format!("-{}", format_rupiah(item.discount_amount)),
                    width,
                ),
            );
        }
    }

    push_line(&mut buf, &divider);

    push_line(
        &mut buf,
        &format_lr("Subtotal", &format_rupiah(sale.subtotal), width),
    );
    let total_disc = sale.item_discount_total + sale.cart_discount_amount;
    if total_disc > 0 {
        push_line(
            &mut buf,
            &format_lr(
                "Total Diskon",
                &format!("-{}", format_rupiah(total_disc)),
                width,
            ),
        );
    }
    if sale.points_discount_amount > 0 {
        push_line(
            &mut buf,
            &format_lr(
                &format!("Tukar Poin ({})", sale.points_redeemed),
                &format!("-{}", format_rupiah(sale.points_discount_amount)),
                width,
            ),
        );
    }
    if sale.tax_amount > 0 {
        push_line(
            &mut buf,
            &format_lr(
                &format!("PPN ({:.1}%)", sale.tax_percent),
                &format_rupiah(sale.tax_amount),
                width,
            ),
        );
    }

    // Bold + double-height TOTAL
    buf.extend_from_slice(&[0x1B, 0x45, 0x01]);
    buf.extend_from_slice(&[0x1D, 0x21, 0x01]);
    push_line(
        &mut buf,
        &format_lr("TOTAL", &format_rupiah(sale.grand_total), width),
    );
    buf.extend_from_slice(&[0x1D, 0x21, 0x00]);
    buf.extend_from_slice(&[0x1B, 0x45, 0x00]);

    push_line(&mut buf, &divider);

    for pay in payments {
        push_line(
            &mut buf,
            &format_lr(
                payment_method_label(&pay.method),
                &format_rupiah(pay.amount),
                width,
            ),
        );
        let bank_lbl = pay.bank_account_label.trim();
        if !bank_lbl.is_empty() {
            for line in wrap_text(&format!("  Rekening Toko: {bank_lbl}"), width) {
                push_line(&mut buf, &line);
            }
        }
        let ref_txt = pay.reference.trim();
        if !ref_txt.is_empty() {
            for line in wrap_text(&format!("  Ref Pelanggan: {ref_txt}"), width) {
                push_line(&mut buf, &line);
            }
        }
    }
    if sale.change_amount > 0 {
        push_line(
            &mut buf,
            &format_lr("Kembalian", &format_rupiah(sale.change_amount), width),
        );
    }
    if sale.debt_amount > 0 {
        push_line(
            &mut buf,
            &format_lr("Sisa Kasbon", &format_rupiah(sale.debt_amount), width),
        );
        if let Some(ref due) = sale.due_date {
            if !due.trim().is_empty() {
                push_line(&mut buf, &format_lr("Jatuh Tempo", due, width));
            }
        }
    }

    push_line(&mut buf, &divider);

    // Center align footer + optional barcode + QR
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]);

    if config.show_barcode && !sale.invoice_no.is_empty() {
        let code_data = to_printer_ascii(&sale.invoice_no);
        // Set barcode height GS h 50, width GS w 2, HRI below GS H 2
        buf.extend_from_slice(&[0x1D, 0x68, 50]);
        buf.extend_from_slice(&[0x1D, 0x77, 2]);
        buf.extend_from_slice(&[0x1D, 0x48, 2]);
        // Code128B prefix "{B"
        let payload_len = code_data.len() + 2;
        if payload_len <= 255 {
            buf.extend_from_slice(&[0x1D, 0x6B, 73, payload_len as u8, b'{', b'B']);
            buf.extend_from_slice(code_data.as_bytes());
            buf.push(b'\n');
        }
    }

    if config.show_qr {
        let qr_content = receipt_qr_payload(store, sale, config);
        append_escpos_qr(&mut buf, &to_printer_ascii(&qr_content));
        buf.push(b'\n');
    }

    if !store.receipt_footer.trim().is_empty() {
        for line in wrap_text(&store.receipt_footer, width) {
            push_line(&mut buf, &line);
        }
    }
    push_line(&mut buf, "Didukung oleh SakuToko");

    // Feed 4 lines: ESC d 4
    buf.extend_from_slice(&[0x1B, 0x64, 0x04]);

    // Partial cut: GS V 66 0
    buf.extend_from_slice(&[0x1D, 0x56, 0x42, 0x00]);

    // Optional cash drawer kick pulse
    if config.open_cash_drawer {
        buf.extend_from_slice(&[0x1B, 0x70, 0x00, 0x19, 0xFA]);
    }

    buf
}

/// Menghasilkan payload QR struk terstruktur (`TOKO:<nama>|INV:<no>|TGL:<tgl>|TOT:<total>`),
/// atau memakai teks QR kustom dari pengaturan toko bila diisi.
pub fn receipt_qr_payload(store: &StoreProfile, sale: &Sale, config: &ReceiptConfig) -> String {
    if !config.qr_text.trim().is_empty() {
        return config.qr_text.trim().to_string();
    }
    let date_part = if sale.created_at.len() >= 10 {
        &sale.created_at[..10]
    } else {
        sale.created_at.as_str()
    };
    format!(
        "TOKO:{}|INV:{}|TGL:{}|TOT:{}",
        store.name.trim(),
        sale.invoice_no.trim(),
        date_part,
        sale.grand_total
    )
}

/// Perintah cetak langsung untuk membuka laci kasir (pulse pin 2).
pub fn build_escpos_drawer_kick() -> Vec<u8> {
    vec![0x1B, 0x40, 0x1B, 0x70, 0x00, 0x19, 0xFA]
}

/// Menghasilkan halaman uji diagnostik ESC/POS (alignment, bold, Code128, QR, dan partial cut).
pub fn build_escpos_test_page(store: &StoreProfile, paper_width_mm: u32) -> Vec<u8> {
    let is_80 = paper_width_mm >= 80;
    let width: usize = if is_80 { 48 } else { 32 };
    let paper_label = if is_80 { "80mm" } else { "58mm" };
    let divider = "-".repeat(width);
    let eq_divider = "=".repeat(width);
    let mut buf: Vec<u8> = Vec::with_capacity(512);

    let push_line = |b: &mut Vec<u8>, s: &str| {
        b.extend_from_slice(to_printer_ascii(s).as_bytes());
        b.push(b'\n');
    };

    // Init printer
    buf.extend_from_slice(&[0x1B, 0x40]);

    // Header center + bold + double height
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]);
    buf.extend_from_slice(&[0x1B, 0x45, 0x01]);
    buf.extend_from_slice(&[0x1D, 0x21, 0x01]);
    push_line(&mut buf, "UJI PRINTER SAKUTOKO");
    buf.extend_from_slice(&[0x1D, 0x21, 0x00]);
    buf.extend_from_slice(&[0x1B, 0x45, 0x00]);
    for line in wrap_text(&store.name, width) {
        push_line(&mut buf, &line);
    }
    push_line(&mut buf, &eq_divider);

    // Alignment test
    buf.extend_from_slice(&[0x1B, 0x61, 0x00]);
    push_line(&mut buf, "Rata Kiri  : OK");
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]);
    push_line(&mut buf, "Rata Tengah: OK");
    buf.extend_from_slice(&[0x1B, 0x61, 0x02]);
    push_line(&mut buf, "Rata Kanan : OK");
    buf.extend_from_slice(&[0x1B, 0x61, 0x00]);
    push_line(&mut buf, &divider);

    // Style & column width test
    buf.extend_from_slice(&[0x1B, 0x45, 0x01]);
    push_line(
        &mut buf,
        &format_lr("Teks Tebal", &format!("{paper_label} ({width} kol)"), width),
    );
    buf.extend_from_slice(&[0x1B, 0x45, 0x00]);
    push_line(
        &mut buf,
        &format_lr("Format Rupiah", &format_rupiah(125_000), width),
    );
    push_line(&mut buf, &format_lr("Status Koneksi", "TERHUBUNG", width));
    push_line(&mut buf, &divider);

    // Sample Code128B barcode + QR test
    buf.extend_from_slice(&[0x1B, 0x61, 0x01]);
    let test_code = "SAKUTOKO-TEST";
    buf.extend_from_slice(&[0x1D, 0x68, 45]);
    buf.extend_from_slice(&[0x1D, 0x77, 2]);
    buf.extend_from_slice(&[0x1D, 0x48, 2]);
    buf.extend_from_slice(&[0x1D, 0x6B, 73, (test_code.len() + 2) as u8, b'{', b'B']);
    buf.extend_from_slice(test_code.as_bytes());
    buf.push(b'\n');

    let qr = format!("TOKO:{}|TEST:OK|W:{}", store.name.trim(), paper_label);
    append_escpos_qr(&mut buf, &to_printer_ascii(&qr));
    buf.push(b'\n');

    push_line(&mut buf, "Printer siap digunakan!");
    buf.extend_from_slice(&[0x1B, 0x64, 0x04]);
    buf.extend_from_slice(&[0x1D, 0x56, 0x42, 0x00]);
    buf
}

fn append_escpos_qr(buf: &mut Vec<u8>, data: &str) {
    let bytes = data.as_bytes();
    if bytes.is_empty() || bytes.len() > 700 {
        return;
    }
    // Model 2
    buf.extend_from_slice(&[0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]);
    // Module size 5
    buf.extend_from_slice(&[0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05]);
    // Error correction level M (49)
    buf.extend_from_slice(&[0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31]);
    // Store data
    let store_len = bytes.len() + 3;
    let p_l = (store_len & 0xFF) as u8;
    let p_h = ((store_len >> 8) & 0xFF) as u8;
    buf.extend_from_slice(&[0x1D, 0x28, 0x6B, p_l, p_h, 0x31, 0x50, 0x30]);
    buf.extend_from_slice(bytes);
    // Print QR
    buf.extend_from_slice(&[0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30]);
}

// ---------------------------------------------------------------------------
// 2. Thermal Receipt HTML Preview (58mm / 80mm)
// ---------------------------------------------------------------------------

fn format_rupiah_html(amount: i64) -> String {
    let raw = format_rupiah(amount).replace("Rp ", "Rp&nbsp;");
    format!(r#"<span class="money">{raw}</span>"#)
}

fn render_qr_svg_inline(content: &str) -> Option<String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return None;
    }
    let code = QrCode::new(trimmed.as_bytes()).ok()?;
    let xml = code
        .render::<svg::Color<'_>>()
        .min_dimensions(112, 112)
        .quiet_zone(true)
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .build();
    // Strip XML prolog so the <svg> embeds cleanly inside HTML5 documents.
    let svg_only = xml
        .find("<svg")
        .map(|idx| xml[idx..].to_string())
        .unwrap_or(xml);
    Some(svg_only)
}

fn build_inline_logo_data_uri(data_dir: &Path, logo_path: &str) -> Option<String> {
    let trimmed = logo_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = crate::media::read_media_bytes(data_dir, trimmed).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let mime = if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        "image/png"
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        "image/jpeg"
    } else {
        let lower = trimmed.to_ascii_lowercase();
        if lower.ends_with(".webp") {
            "image/webp"
        } else if lower.ends_with(".png") {
            "image/png"
        } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            "image/jpeg"
        } else {
            return None;
        }
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

pub fn render_receipt_html(
    store: &StoreProfile,
    sale: &Sale,
    items: &[SaleItem],
    payments: &[SalePayment],
    config: &ReceiptConfig,
    data_dir: Option<&Path>,
) -> String {
    let is_80 = config.paper_width == "80mm";
    let mm = if is_80 { "80mm" } else { "58mm" };
    let font_px = if is_80 { "12px" } else { "10px" };

    let mut rows = String::new();
    for item in items {
        let _ = write!(
            rows,
            r#"<div class="item"><div class="item-name">{}</div><div class="row"><span class="item-qty">{} {} &times; {}</span><span class="line-total">{}</span></div>"#,
            escape_html(&item.product_name),
            format_qty_id(item.qty),
            escape_html(&item.unit_name),
            format_rupiah_html(item.unit_price),
            format_rupiah_html(item.line_total),
        );
        if item.discount_amount > 0 {
            let _ = write!(
                rows,
                r#"<div class="row muted"><span>Diskon item</span><span>-{}</span></div>"#,
                format_rupiah_html(item.discount_amount)
            );
        }
        rows.push_str("</div>");
    }

    let mut pay_rows = String::new();
    for p in payments {
        let _ = write!(
            pay_rows,
            r#"<div class="row"><span>{}</span><span>{}</span></div>"#,
            payment_method_label(&p.method),
            format_rupiah_html(p.amount)
        );
        let bank_lbl = p.bank_account_label.trim();
        if !bank_lbl.is_empty() {
            let _ = write!(
                pay_rows,
                r#"<div class="muted" style="padding-left:6px;margin-bottom:2px">Rekening Toko: {}</div>"#,
                escape_html(bank_lbl)
            );
        }
        let ref_txt = p.reference.trim();
        if !ref_txt.is_empty() {
            let _ = write!(
                pay_rows,
                r#"<div class="muted" style="padding-left:6px;margin-bottom:2px">Ref Pelanggan: {}</div>"#,
                escape_html(ref_txt)
            );
        }
    }

    let total_disc = sale.item_discount_total + sale.cart_discount_amount;
    let disc_html = if total_disc > 0 {
        format!(
            r#"<div class="row"><span>Total Diskon</span><span>-{}</span></div>"#,
            format_rupiah_html(total_disc)
        )
    } else {
        String::new()
    };
    let points_disc_html = if sale.points_discount_amount > 0 {
        format!(
            r#"<div class="row"><span>Tukar Poin ({})</span><span>-{}</span></div>"#,
            sale.points_redeemed,
            format_rupiah_html(sale.points_discount_amount)
        )
    } else {
        String::new()
    };
    let tax_html = if sale.tax_amount > 0 {
        format!(
            r#"<div class="row"><span>PPN ({:.1}%)</span><span>{}</span></div>"#,
            sale.tax_percent,
            format_rupiah_html(sale.tax_amount)
        )
    } else {
        String::new()
    };
    let change_html = if sale.change_amount > 0 {
        format!(
            r#"<div class="row"><span>Kembalian</span><span>{}</span></div>"#,
            format_rupiah_html(sale.change_amount)
        )
    } else {
        String::new()
    };
    let debt_html = if sale.debt_amount > 0 {
        let due_str = sale
            .due_date
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|d| {
                format!(
                    r#"<div class="row muted"><span>Jatuh Tempo</span><span>{}</span></div>"#,
                    escape_html(d)
                )
            })
            .unwrap_or_default();
        format!(
            r#"<div class="row bold"><span>Sisa Kasbon</span><span>{}</span></div>{due_str}"#,
            format_rupiah_html(sale.debt_amount)
        )
    } else {
        String::new()
    };
    let cashier_html = if config.show_cashier {
        format!(
            r#"<div class="row"><span>Kasir</span><span>{}</span></div>"#,
            escape_html(&sale.user_name)
        )
    } else {
        String::new()
    };
    let customer_html =
        if !sale.customer_name.trim().is_empty() && sale.customer_name != "Pelanggan Umum" {
            format!(
                r#"<div class="row"><span>Pelanggan</span><span>{}</span></div>"#,
                escape_html(&sale.customer_name)
            )
        } else {
            String::new()
        };
    let void_banner = if sale.status == "VOID" {
        r#"<div class="void">*** TRANSAKSI DIBATALKAN ***</div>"#
    } else {
        ""
    };
    let barcode_html = if config.show_barcode {
        format!(
            r#"<div class="barcode-wrap">{}</div>"#,
            render_barcode_svg(&sale.invoice_no)
        )
    } else {
        String::new()
    };
    let qr_html = if config.show_qr && !config.qr_text.trim().is_empty() {
        let txt = config.qr_text.trim();
        let raw_esc = escape_html(txt);
        if let Some(svg_markup) = render_qr_svg_inline(txt) {
            format!(r#"<div class="qr-wrap" data-qr="{raw_esc}">{svg_markup}</div>"#)
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    let logo_html = if config.show_logo {
        match (data_dir, store.logo_path.as_deref()) {
            (Some(dir), Some(lp)) => build_inline_logo_data_uri(dir, lp)
                .map(|uri| format!(r#"<img class="logo" src="{uri}" alt="Logo" />"#))
                .unwrap_or_default(),
            _ => String::new(),
        }
    } else {
        String::new()
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>Struk {inv}</title>
<style>
  @page {{ size: {mm} auto; margin: 0; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; padding: 8px; background: #f1f5f9; font-family: 'Courier New', Consolas, monospace; color: #111827; font-size: {font_px}; line-height: 1.35; }}
  .receipt {{ width: {mm}; max-width: 100%; margin: 0 auto; background: #fff; padding: 10px 6px; border: 1px dashed #cbd5e1; }}
  .center {{ text-align: center; }}
  .logo {{ max-height: 44px; max-width: 120px; object-fit: contain; margin: 0 auto 4px; display: block; }}
  .store-name {{ font-size: 1.25em; font-weight: 700; margin: 0; }}
  .muted {{ color: #475569; font-size: 0.92em; }}
  .hr {{ border-top: 1px dashed #64748b; margin: 6px 0; }}
  .hr-eq {{ border-top: 2px solid #111827; margin: 6px 0; }}
  .row {{ display: flex; justify-content: space-between; align-items: baseline; gap: 4px; }}
  .row > span:last-child, .line-total {{ text-align: right; white-space: nowrap; flex-shrink: 0; }}
  .item-qty {{ min-width: 0; }}
  .money {{ white-space: nowrap; }}
  .item {{ margin-bottom: 4px; }}
  .item-name {{ font-weight: 600; word-break: break-word; }}
  .bold {{ font-weight: 700; }}
  .grand {{ font-size: 1.2em; font-weight: 700; padding: 2px 0; }}
  .void {{ text-align: center; font-weight: 700; border: 1px solid #b91c1c; color: #b91c1c; padding: 2px; margin: 4px 0; }}
  .barcode-wrap {{ margin: 6px auto 2px; text-align: center; }}
  .barcode-wrap svg {{ max-width: 100%; height: 42px; }}
  .qr-wrap {{ margin: 6px auto 4px; text-align: center; }}
  .qr-wrap svg {{ width: 104px; height: 104px; max-width: 100%; display: block; margin: 0 auto; shape-rendering: crispEdges; }}
  @media print {{
    body {{ background: #fff; padding: 0; }}
    .receipt {{ border: none; width: {mm}; margin: 0; padding: 2mm 3mm; }}
  }}
</style>
</head>
<body>
  <div class="receipt">
    <div class="center">
      {logo_html}
      <p class="store-name">{store_name}</p>
      {tagline}
      {address}
      {phone}
      {header}
    </div>
    <div class="hr-eq"></div>
    <div class="row"><span>No. Nota</span><span>{inv}</span></div>
    <div class="row"><span>Tanggal</span><span>{date}</span></div>
    {cashier_html}
    {customer_html}
    {void_banner}
    <div class="hr"></div>
    {rows}
    <div class="hr"></div>
    <div class="row"><span>Subtotal</span><span>{subtotal}</span></div>
    {disc_html}
    {points_disc_html}
    {tax_html}
    <div class="row grand"><span>TOTAL</span><span>{grand_total}</span></div>
    <div class="hr"></div>
    {pay_rows}
    {change_html}
    {debt_html}
    <div class="hr"></div>
    {barcode_html}
    {qr_html}
    <div class="center" style="margin-top:6px;">{footer}</div>
    <div class="center muted" style="margin-top:4px;">Didukung oleh SakuToko</div>
  </div>
</body>
</html>"#,
        mm = mm,
        font_px = font_px,
        inv = escape_html(&sale.invoice_no),
        logo_html = logo_html,
        store_name = escape_html(&store.name),
        tagline = if store.tagline.trim().is_empty() {
            String::new()
        } else {
            format!(
                r#"<div class="muted">{}</div>"#,
                escape_html(&store.tagline)
            )
        },
        address = if store.address.trim().is_empty() {
            String::new()
        } else {
            format!(
                r#"<div class="muted">{}</div>"#,
                escape_html(&store.address)
            )
        },
        phone = if store.phone.trim().is_empty() {
            String::new()
        } else {
            format!(
                r#"<div class="muted">Telp: {}</div>"#,
                escape_html(&store.phone)
            )
        },
        header = if store.receipt_header.trim().is_empty() {
            String::new()
        } else {
            format!(
                r#"<div style="margin-top:2px;">{}</div>"#,
                escape_html(&store.receipt_header)
            )
        },
        date = escape_html(&format_display_date(&sale.created_at)),
        cashier_html = cashier_html,
        customer_html = customer_html,
        void_banner = void_banner,
        rows = rows,
        subtotal = format_rupiah_html(sale.subtotal),
        disc_html = disc_html,
        points_disc_html = points_disc_html,
        tax_html = tax_html,
        grand_total = format_rupiah_html(sale.grand_total),
        pay_rows = pay_rows,
        change_html = change_html,
        debt_html = debt_html,
        barcode_html = barcode_html,
        qr_html = qr_html,
        footer = escape_html(&store.receipt_footer),
    )
}

// ---------------------------------------------------------------------------
// 3. Wholesale A4 Invoice HTML (with Terbilang Rupiah & Signature Boxes)
// ---------------------------------------------------------------------------

pub fn render_invoice_a4_html(
    store: &StoreProfile,
    sale: &Sale,
    items: &[SaleItem],
    payments: &[SalePayment],
) -> String {
    let mut item_rows = String::new();
    for (idx, item) in items.iter().enumerate() {
        let _ = write!(
            item_rows,
            r#"<tr>
              <td class="c">{}</td>
              <td>{}</td>
              <td><strong>{}</strong></td>
              <td class="r">{}</td>
              <td class="c">{}</td>
              <td class="r">{}</td>
              <td class="r">{}</td>
              <td class="r"><strong>{}</strong></td>
            </tr>"#,
            idx + 1,
            escape_html(&item.product_sku),
            escape_html(&item.product_name),
            format_qty_id(item.qty),
            escape_html(&item.unit_name),
            format_rupiah(item.unit_price),
            if item.discount_amount > 0 {
                format_rupiah(item.discount_amount)
            } else {
                "-".to_string()
            },
            format_rupiah(item.line_total),
        );
    }

    let mut pay_rows = String::new();
    for p in payments {
        let mut meta = String::new();
        let bank_lbl = p.bank_account_label.trim();
        if !bank_lbl.is_empty() {
            let _ = write!(
                meta,
                r#"<div style="font-size:11px;color:#475569;margin-top:2px">Rekening Toko: {}</div>"#,
                escape_html(bank_lbl)
            );
        }
        let ref_txt = p.reference.trim();
        if !ref_txt.is_empty() {
            let _ = write!(
                meta,
                r#"<div style="font-size:11px;color:#475569;margin-top:2px">Ref Pelanggan: {}</div>"#,
                escape_html(ref_txt)
            );
        }
        let _ = write!(
            pay_rows,
            r#"<tr><td><div>{}</div>{}</td><td class="r">{}</td></tr>"#,
            payment_method_label(&p.method),
            meta,
            format_rupiah(p.amount)
        );
    }

    let terbilang = terbilang_rupiah(sale.grand_total);
    let total_disc = sale.item_discount_total + sale.cart_discount_amount;
    let status_label = match sale.status.as_str() {
        "COMPLETED" => {
            if sale.debt_amount > 0 {
                "BELUM LUNAS"
            } else {
                "LUNAS"
            }
        }
        "VOID" => "DIBATALKAN",
        "PARTIAL_RETURN" => "RETUR SEBAGIAN",
        "RETURNED" => "RETUR PENUH",
        other => other,
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>Faktur {inv}</title>
<style>
  @page {{ size: A4; margin: 14mm; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; color: #0f172a; margin: 0; padding: 18px; background: #f8fafc; font-size: 13px; }}
  .sheet {{ max-width: 210mm; min-height: 270mm; margin: 0 auto; background: #fff; padding: 24px 28px; box-shadow: 0 2px 12px rgba(15,23,42,.08); display: flex; flex-direction: column; }}
  .top {{ display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0f766e; padding-bottom: 14px; margin-bottom: 18px; }}
  .brand h1 {{ margin: 0; font-size: 22px; color: #0f766e; }}
  .brand p {{ margin: 2px 0; color: #475569; font-size: 12px; }}
  .doc-meta {{ text-align: right; }}
  .doc-meta h2 {{ margin: 0 0 6px; font-size: 18px; letter-spacing: 0.08em; color: #0f172a; }}
  .badge {{ display: inline-block; padding: 3px 10px; border-radius: 4px; font-size: 11px; font-weight: 700; background: #ccfbf1; color: #115e59; }}
  .info-grid {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 18px; }}
  .box {{ border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }}
  .box-title {{ font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #64748b; margin-bottom: 4px; font-weight: 700; }}
  table {{ width: 100%; border-collapse: collapse; margin-bottom: 14px; }}
  th {{ background: #0f766e; color: #fff; padding: 8px 6px; font-size: 12px; text-align: left; border: 1px solid #0f766e; }}
  td {{ padding: 7px 6px; border: 1px solid #cbd5e1; font-size: 12px; }}
  tbody tr:nth-child(even) {{ background: #f8fafc; }}
  .c {{ text-align: center; }}
  .r {{ text-align: right; white-space: nowrap; }}
  .bottom-grid {{ display: grid; grid-template-columns: 1.3fr 1fr; gap: 18px; margin-top: 8px; }}
  .terbilang {{ background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 6px; padding: 10px 12px; font-style: italic; color: #134e4a; margin-bottom: 10px; }}
  .totals td {{ border: none; border-bottom: 1px solid #e2e8f0; padding: 5px 4px; }}
  .totals .grand td {{ font-size: 15px; font-weight: 700; color: #0f766e; border-top: 2px solid #0f766e; border-bottom: 2px solid #0f766e; padding: 8px 4px; }}
  .sigs {{ display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: auto; padding-top: 38px; text-align: center; }}
  .sig-line {{ border-top: 1px solid #334155; margin-top: 64px; padding-top: 6px; font-weight: 600; }}
  .note {{ font-size: 11px; color: #64748b; margin-top: 14px; border-top: 1px dashed #cbd5e1; padding-top: 8px; }}
  @media print {{
    body {{ background: #fff; padding: 0; }}
    .sheet {{ box-shadow: none; padding: 0; min-height: auto; }}
  }}
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="brand">
        <h1>{store_name}</h1>
        {tagline}
        <p>{address}</p>
        <p>{phone}{npwp}</p>
      </div>
      <div class="doc-meta">
        <h2>FAKTUR PENJUALAN</h2>
        <div class="badge">{status_label}</div>
        <p style="margin:6px 0 0;font-size:12px;">No: <strong>{inv}</strong></p>
        <p style="margin:2px 0 0;font-size:12px;">Tanggal: {date}</p>
      </div>
    </div>

    <div class="info-grid">
      <div class="box">
        <div class="box-title">Kepada Yth.</div>
        <div style="font-size:14px;font-weight:700;">{customer}</div>
        {due_line}
      </div>
      <div class="box">
        <div class="box-title">Informasi Kasir &amp; Catatan</div>
        <div>Kasir: <strong>{cashier}</strong></div>
        <div style="color:#475569;margin-top:2px;">{notes}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width:36px;">No</th>
          <th style="width:92px;">Kode</th>
          <th>Nama Barang</th>
          <th class="r" style="width:60px;">Jml</th>
          <th class="c" style="width:64px;">Satuan</th>
          <th class="r" style="width:105px;">Harga Satuan</th>
          <th class="r" style="width:88px;">Diskon</th>
          <th class="r" style="width:112px;">Subtotal</th>
        </tr>
      </thead>
      <tbody>{item_rows}</tbody>
    </table>

    <div class="bottom-grid">
      <div>
        <div class="terbilang">
          <div style="font-style:normal;font-size:10px;font-weight:700;text-transform:uppercase;color:#0f766e;margin-bottom:2px;">Terbilang:</div>
          # {terbilang} #
        </div>
        <div class="box">
          <div class="box-title">Rincian Pembayaran</div>
          <table class="totals" style="margin:0;">{pay_rows}</table>
        </div>
      </div>
      <div>
        <table class="totals">
          <tr><td>Subtotal</td><td class="r">{subtotal}</td></tr>
          <tr><td>Total Diskon</td><td class="r">-{total_disc}</td></tr>
          {points_disc_row}
          {tax_row}
          <tr class="grand"><td>TOTAL</td><td class="r">{grand_total}</td></tr>
          <tr><td>Dibayar</td><td class="r">{paid}</td></tr>
          <tr><td>Kembalian</td><td class="r">{change}</td></tr>
          {debt_row}
        </table>
      </div>
    </div>

    <div class="sigs">
      <div>
        <div>Penerima / Pembeli,</div>
        <div class="sig-line">{customer}</div>
      </div>
      <div>
        <div>Hormat Kami / Penjual,</div>
        <div class="sig-line">{store_name}</div>
      </div>
    </div>

    <div class="note">
      {footer} - Faktur ini dicetak otomatis oleh SakuToko.
    </div>
  </div>
</body>
</html>"#,
        inv = escape_html(&sale.invoice_no),
        store_name = escape_html(&store.name),
        tagline = if store.tagline.trim().is_empty() {
            String::new()
        } else {
            format!("<p>{}</p>", escape_html(&store.tagline))
        },
        address = escape_html(&store.address),
        phone = if store.phone.trim().is_empty() {
            String::new()
        } else {
            format!("Telp: {}", escape_html(&store.phone))
        },
        npwp = if store.npwp.trim().is_empty() {
            String::new()
        } else {
            format!(" • NPWP: {}", escape_html(&store.npwp))
        },
        status_label = status_label,
        date = escape_html(&format_display_date(&sale.created_at)),
        customer = escape_html(&sale.customer_name),
        due_line = sale
            .due_date
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|d| format!(r#"<div style="margin-top:4px;color:#b45309;font-weight:600;">Jatuh Tempo: {}</div>"#, escape_html(d)))
            .unwrap_or_default(),
        cashier = escape_html(&sale.user_name),
        notes = if sale.notes.trim().is_empty() {
            "-".to_string()
        } else {
            escape_html(&sale.notes)
        },
        item_rows = item_rows,
        terbilang = escape_html(&terbilang),
        pay_rows = pay_rows,
        subtotal = format_rupiah(sale.subtotal),
        total_disc = format_rupiah(total_disc),
        points_disc_row = if sale.points_discount_amount > 0 {
            format!(
                r#"<tr><td>Tukar Poin ({})</td><td class="r">-{}</td></tr>"#,
                sale.points_redeemed,
                format_rupiah(sale.points_discount_amount)
            )
        } else {
            String::new()
        },
        tax_row = if sale.tax_amount > 0 {
            format!(
                r#"<tr><td>PPN ({:.1}%)</td><td class="r">{}</td></tr>"#,
                sale.tax_percent,
                format_rupiah(sale.tax_amount)
            )
        } else {
            String::new()
        },
        grand_total = format_rupiah(sale.grand_total),
        paid = format_rupiah(sale.paid_total),
        change = format_rupiah(sale.change_amount),
        debt_row = if sale.debt_amount > 0 {
            format!(
                r#"<tr><td><strong>Sisa Kasbon</strong></td><td class="r"><strong>{}</strong></td></tr>"#,
                format_rupiah(sale.debt_amount)
            )
        } else {
            String::new()
        },
        footer = escape_html(&store.receipt_footer),
    )
}

// ---------------------------------------------------------------------------
// 4. Inline SVG Barcode Generator (EAN-13 & Code128B)
// ---------------------------------------------------------------------------

const EAN_L: [&str; 10] = [
    "0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011",
    "0110111", "0001011",
];
const EAN_G: [&str; 10] = [
    "0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001",
    "0001001", "0010111",
];
const EAN_R: [&str; 10] = [
    "1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100",
    "1001000", "1110100",
];
const EAN_PARITY: [&str; 10] = [
    "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL",
    "LGGLGL",
];

fn ean13_check_digit(d12: &str) -> u8 {
    let sum: u32 = d12
        .bytes()
        .enumerate()
        .map(|(i, b)| {
            let v = (b - b'0') as u32;
            if i % 2 == 0 {
                v
            } else {
                v * 3
            }
        })
        .sum();
    ((10 - (sum % 10)) % 10) as u8
}

fn try_render_ean13_svg(raw: &str) -> Option<String> {
    let digits = raw.trim();
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let full = if digits.len() == 12 {
        format!("{digits}{}", ean13_check_digit(digits))
    } else if digits.len() == 13
        && ean13_check_digit(&digits[..12]) == (digits.as_bytes()[12] - b'0')
    {
        digits.to_string()
    } else {
        return None;
    };

    let bytes = full.as_bytes();
    let first = (bytes[0] - b'0') as usize;
    let parity = EAN_PARITY[first].as_bytes();

    // 95 modules + 11 left quiet zone + 7 right quiet zone = 113 modules
    let mut bars = String::new();
    let mut x = 11u32;

    let append_bits = |out: &mut String, x_pos: &mut u32, bits: &str, h: u32| {
        let mut run_start: Option<u32> = None;
        let mut run_len = 0u32;
        for ch in bits.bytes() {
            if ch == b'1' {
                if run_start.is_none() {
                    run_start = Some(*x_pos);
                }
                run_len += 1;
            } else if let Some(s) = run_start.take() {
                let _ = write!(
                    out,
                    r##"<rect x="{s}" y="4" width="{run_len}" height="{h}" fill="#000"/>"##
                );
                run_len = 0;
            }
            *x_pos += 1;
        }
        if let Some(s) = run_start.take() {
            let _ = write!(
                out,
                r##"<rect x="{s}" y="4" width="{run_len}" height="{h}" fill="#000"/>"##
            );
        }
    };

    append_bits(&mut bars, &mut x, "101", 50);
    for i in 0..6 {
        let d = (bytes[i + 1] - b'0') as usize;
        let bits = if parity[i] == b'L' {
            EAN_L[d]
        } else {
            EAN_G[d]
        };
        append_bits(&mut bars, &mut x, bits, 44);
    }
    append_bits(&mut bars, &mut x, "01010", 50);
    for i in 0..6 {
        let d = (bytes[i + 7] - b'0') as usize;
        append_bits(&mut bars, &mut x, EAN_R[d], 44);
    }
    append_bits(&mut bars, &mut x, "101", 50);

    Some(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 113 66" width="170" height="66" role="img" aria-label="EAN-13 {full}"><rect width="113" height="66" fill="#fff"/>{bars}<text x="5" y="61" font-family="monospace" font-size="9" fill="#000">{d0}</text><text x="35" y="61" font-family="monospace" font-size="9" text-anchor="middle" fill="#000">{left}</text><text x="82" y="61" font-family="monospace" font-size="9" text-anchor="middle" fill="#000">{right}</text></svg>"##,
        full = full,
        bars = bars,
        d0 = &full[0..1],
        left = &full[1..7],
        right = &full[7..13],
    ))
}

// Code128 patterns (bar/space alternating widths for values 0..=106)
const CODE128_PATTERNS: [&str; 107] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212",
    "221213", "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221",
    "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221",
    "312212", "322112", "322211", "212123", "212321", "232121", "111323", "131123", "131321",
    "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131",
    "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131",
    "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111",
    "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
    "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111", "111242",
    "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311",
    "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

fn render_code128b_svg(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| if (' '..='~').contains(&c) { c } else { '-' })
        .collect();
    let payload = if clean.is_empty() {
        "0000"
    } else {
        clean.as_str()
    };

    let mut symbols: Vec<usize> = Vec::with_capacity(payload.len() + 3);
    symbols.push(104); // Start B
    let mut checksum: u32 = 104;
    for (idx, b) in payload.bytes().enumerate() {
        let val = (b - 32) as usize;
        symbols.push(val);
        checksum += (val as u32) * ((idx + 1) as u32);
    }
    symbols.push((checksum % 103) as usize);
    symbols.push(106); // Stop

    let quiet = 10u32;
    let mut x = quiet;
    let mut bars = String::new();
    for sym in symbols {
        let pat = CODE128_PATTERNS[sym];
        for (i, ch) in pat.bytes().enumerate() {
            let w = (ch - b'0') as u32;
            if i % 2 == 0 {
                let _ = write!(
                    bars,
                    r##"<rect x="{x}" y="4" width="{w}" height="42" fill="#000"/>"##
                );
            }
            x += w;
        }
    }
    let total_w = x + quiet;

    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total_w} 62" width="180" height="58" role="img" aria-label="Barcode {esc}"><rect width="{total_w}" height="62" fill="#fff"/>{bars}<text x="{mid}" y="58" font-family="monospace" font-size="9" text-anchor="middle" fill="#000">{esc}</text></svg>"##,
        total_w = total_w,
        bars = bars,
        mid = total_w / 2,
        esc = escape_html(payload),
    )
}

/// Menghasilkan SVG barcode tajam & siap pindai (EAN-13 untuk 12/13 digit valid, Code128B selainnya).
pub fn render_barcode_svg(code: &str) -> String {
    if let Some(svg) = try_render_ean13_svg(code) {
        svg
    } else {
        render_code128b_svg(code)
    }
}

// ---------------------------------------------------------------------------
// 5. Printable Barcode Sticker Labels HTML
// ---------------------------------------------------------------------------

pub fn render_barcode_labels_html(
    items: &[BarcodeLabelItem],
    config: &BarcodeLabelConfig,
) -> String {
    let cols = config.columns.clamp(1, 5);
    let mut cards = String::new();

    for item in items {
        let qty = item.quantity.clamp(1, 500);
        let code = if !item.barcode.trim().is_empty() {
            item.barcode.trim()
        } else {
            item.sku.trim()
        };
        let svg = render_barcode_svg(code);
        let store_html = if config.show_store_name && !config.store_name.trim().is_empty() {
            format!(
                r#"<div class="store">{}</div>"#,
                escape_html(&config.store_name)
            )
        } else {
            String::new()
        };
        let price_html = if config.show_price {
            format!(
                r#"<div class="price">{} <span class="unit">/ {}</span></div>"#,
                format_rupiah(item.sell_price),
                escape_html(&item.base_unit)
            )
        } else {
            String::new()
        };
        let rack_html = if config.show_rack && !item.rack_location.trim().is_empty() {
            format!(
                r#"<div class="rack">Rak: {}</div>"#,
                escape_html(&item.rack_location)
            )
        } else {
            String::new()
        };

        for _ in 0..qty {
            let _ = write!(
                cards,
                r#"<div class="label">{store_html}<div class="name">{name}</div><div class="bc">{svg}</div>{price_html}{rack_html}</div>"#,
                store_html = store_html,
                name = escape_html(&item.name),
                svg = svg,
                price_html = price_html,
                rack_html = rack_html,
            );
        }
    }

    format!(
        r#"<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>Cetak Label Barcode - SakuToko</title>
<style>
  @page {{ size: A4; margin: 8mm; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: 'Segoe UI', system-ui, sans-serif; margin: 0; padding: 12px; background: #f1f5f9; color: #0f172a; }}
  .grid {{ display: grid; grid-template-columns: repeat({cols}, 1fr); gap: 8px; max-width: 210mm; margin: 0 auto; }}
  .label {{ background: #fff; border: 1px dashed #94a3b8; border-radius: 4px; padding: 8px 6px; text-align: center; page-break-inside: avoid; break-inside: avoid; }}
  .store {{ font-size: 9px; text-transform: uppercase; letter-spacing: .06em; color: #0f766e; font-weight: 700; margin-bottom: 2px; }}
  .name {{ font-size: 11px; font-weight: 700; line-height: 1.25; max-height: 2.5em; overflow: hidden; margin-bottom: 4px; }}
  .bc svg {{ width: 100%; height: auto; max-height: 52px; display: block; margin: 0 auto; }}
  .price {{ font-size: 13px; font-weight: 800; margin-top: 3px; color: #0f172a; }}
  .unit {{ font-size: 10px; font-weight: 500; color: #475569; }}
  .rack {{ font-size: 9px; color: #64748b; margin-top: 1px; }}
  @media print {{
    body {{ background: #fff; padding: 0; }}
    .label {{ border-color: #cbd5e1; }}
  }}
</style>
</head>
<body>
  <div class="grid">{cards}</div>
</body>
</html>"#,
        cols = cols,
        cards = cards,
    )
}

// ---------------------------------------------------------------------------
// 6. WhatsApp Plain-Text Formatters (Struk & Pengingat Kasbon)
// ---------------------------------------------------------------------------

/// Memformat struk belanja ringkas & sopan dalam Bahasa Indonesia untuk dikirim via WhatsApp.
pub fn format_whatsapp_receipt(
    store: &StoreProfile,
    sale: &Sale,
    items: &[SaleItem],
    payments: &[SalePayment],
) -> String {
    let mut out = String::with_capacity(512);
    let _ = writeln!(out, "*{}*", store.name.trim());
    if !store.address.trim().is_empty() {
        let _ = writeln!(out, "{}", store.address.trim());
    }
    if !store.phone.trim().is_empty() {
        let _ = writeln!(out, "Telp/WA: {}", store.phone.trim());
    }
    let _ = writeln!(out, "------------------------");
    let _ = writeln!(out, "No. Nota   : {}", sale.invoice_no);
    let _ = writeln!(
        out,
        "Tanggal    : {}",
        format_display_date(&sale.created_at)
    );
    let _ = writeln!(out, "Kasir      : {}", sale.user_name);
    if !sale.customer_name.trim().is_empty() && sale.customer_name != "Pelanggan Umum" {
        let _ = writeln!(out, "Pelanggan  : {}", sale.customer_name);
    }
    if sale.status == "VOID" {
        let _ = writeln!(out, "*STATUS: TRANSAKSI DIBATALKAN*");
    }
    let _ = writeln!(out, "------------------------");
    for item in items {
        let _ = writeln!(out, "• {}", item.product_name);
        let _ = writeln!(
            out,
            "  {} {} x {} = {}",
            format_qty_id(item.qty),
            item.unit_name,
            format_rupiah(item.unit_price),
            format_rupiah(item.line_total)
        );
        if item.discount_amount > 0 {
            let _ = writeln!(out, "  (Diskon: -{})", format_rupiah(item.discount_amount));
        }
    }
    let _ = writeln!(out, "------------------------");
    let _ = writeln!(out, "Subtotal   : {}", format_rupiah(sale.subtotal));
    let total_disc = sale.item_discount_total + sale.cart_discount_amount;
    if total_disc > 0 {
        let _ = writeln!(out, "Diskon     : -{}", format_rupiah(total_disc));
    }
    if sale.points_discount_amount > 0 {
        let _ = writeln!(
            out,
            "Tukar Poin : -{} ({} poin)",
            format_rupiah(sale.points_discount_amount),
            sale.points_redeemed
        );
    }
    if sale.tax_amount > 0 {
        let _ = writeln!(
            out,
            "PPN ({:.1}%): {}",
            sale.tax_percent,
            format_rupiah(sale.tax_amount)
        );
    }
    let _ = writeln!(out, "*TOTAL      : {}*", format_rupiah(sale.grand_total));
    if !payments.is_empty() {
        let _ = writeln!(out, "------------------------");
        for p in payments {
            let _ = writeln!(
                out,
                "{:<11}: {}",
                payment_method_label(&p.method),
                format_rupiah(p.amount)
            );
            let bank_lbl = p.bank_account_label.trim();
            if !bank_lbl.is_empty() {
                let _ = writeln!(out, "  Rekening Toko: {bank_lbl}");
            }
            let ref_txt = p.reference.trim();
            if !ref_txt.is_empty() {
                let _ = writeln!(out, "  Ref Pelanggan: {ref_txt}");
            }
        }
    }
    if sale.change_amount > 0 {
        let _ = writeln!(out, "Kembalian  : {}", format_rupiah(sale.change_amount));
    }
    if sale.debt_amount > 0 {
        let _ = writeln!(out, "*Sisa Kasbon: {}*", format_rupiah(sale.debt_amount));
        if let Some(ref due) = sale.due_date {
            if !due.trim().is_empty() {
                let _ = writeln!(out, "Jatuh Tempo: {due}");
            }
        }
    }
    let _ = writeln!(out, "------------------------");
    if !store.receipt_footer.trim().is_empty() {
        let _ = writeln!(out, "{}", store.receipt_footer.trim());
    }
    let _ = write!(
        out,
        "Terima kasih telah berbelanja di *{}*!",
        store.name.trim()
    );
    out
}

/// Memformat pengingat kasbon yang hangat & sehari-hari dalam Bahasa Indonesia untuk WhatsApp.
pub fn format_whatsapp_debt_reminder(
    store: &StoreProfile,
    customer: &Customer,
    unpaid_sales: &[Sale],
) -> String {
    let mut out = String::with_capacity(512);
    let _ = writeln!(out, "Halo Bapak/Ibu *{}*,", customer.name.trim());
    let _ = writeln!(
        out,
        "Kami dari *{}* mau menginformasikan catatan kasbon yang belum lunas:",
        store.name.trim()
    );
    let _ = writeln!(out);

    let total_from_sales: i64 = unpaid_sales
        .iter()
        .filter(|s| s.debt_amount > 0)
        .map(|s| s.debt_amount)
        .sum();
    let display_total = customer.total_debt.max(total_from_sales).max(0);

    let mut count = 0usize;
    for sale in unpaid_sales {
        if sale.debt_amount <= 0 {
            continue;
        }
        count += 1;
        let date_str = if sale.created_at.len() >= 10 {
            &sale.created_at[..10]
        } else {
            sale.created_at.as_str()
        };
        let _ = write!(
            out,
            "{count}. *{}* ({date_str}): {}",
            sale.invoice_no,
            format_rupiah(sale.debt_amount)
        );
        if let Some(ref due) = sale.due_date {
            if !due.trim().is_empty() {
                let _ = write!(out, " (jatuh tempo {due})");
            }
        }
        out.push('\n');
    }

    if count == 0 {
        let _ = writeln!(
            out,
            "- Total catatan kasbon: *{}*",
            format_rupiah(display_total)
        );
    } else {
        let opening_extra = (customer.total_debt - total_from_sales).max(0);
        if opening_extra > 0 {
            count += 1;
            let _ = writeln!(
                out,
                "{count}. Saldo kasbon sebelumnya: {}",
                format_rupiah(opening_extra)
            );
        }
        let _ = writeln!(out);
        let _ = writeln!(out, "*Total Kasbon: {}*", format_rupiah(display_total));
    }

    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "Jika sudah sempat, pembayaran bisa dilakukan di toko atau lewat transfer. Kalau sudah dibayar, mohon abaikan pesan ini atau kirim buktinya ya."
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "Terima kasih banyak.");
    let _ = write!(out, "*{}*", store.name.trim());
    if !store.phone.trim().is_empty() {
        let _ = write!(out, "\nWA/Telp: {}", store.phone.trim());
    }
    out
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::HppMethod;

    fn sample_store() -> StoreProfile {
        StoreProfile {
            id: 1,
            name: "Toko Sembako Makmur".to_string(),
            tagline: "Lengkap & Murah".to_string(),
            address: "Jl. Merdeka No. 10, Bandung".to_string(),
            phone: "08123456789".to_string(),
            npwp: "01.234.567.8-901.000".to_string(),
            logo_path: None,
            qris_image_path: None,
            qris_text: String::new(),
            currency: "IDR".to_string(),
            tax_enabled: false,
            tax_percent: 0.0,
            receipt_header: "Selamat Datang".to_string(),
            receipt_footer: "Terima kasih atas kunjungan Anda!".to_string(),
            receipt_paper_width: "58mm".to_string(),
            receipt_show_logo: true,
            receipt_show_cashier: true,
            receipt_show_barcode: true,
            receipt_show_qr: true,
            receipt_qr_text: "https://sakutoko.id".to_string(),
            printer_mode: "escpos".to_string(),
            printer_name: "".to_string(),
            open_cash_drawer: true,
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
        }
    }

    fn sample_sale() -> (Sale, Vec<SaleItem>, Vec<SalePayment>) {
        let sale = Sale {
            id: "s1".to_string(),
            invoice_no: "INV-20261231-0001".to_string(),
            shift_id: None,
            user_id: "u1".to_string(),
            user_name: "Siti".to_string(),
            customer_id: Some("c1".to_string()),
            customer_name: "Warung Barokah".to_string(),
            status: "COMPLETED".to_string(),
            subtotal: 165000,
            item_discount_total: 5000,
            cart_discount_type: "AMOUNT".to_string(),
            cart_discount_value: 0.0,
            cart_discount_amount: 0,
            tax_percent: 0.0,
            tax_amount: 0,
            grand_total: 160000,
            hpp_total: 135000,
            paid_total: 200000,
            debt_amount: 0,
            change_amount: 40000,
            returned_amount: 0,
            points_earned: 0,
            points_redeemed: 0,
            points_discount_amount: 0,
            due_date: None,
            hold_label: None,
            notes: "Antar sore".to_string(),
            void_reason: None,
            voided_by: None,
            voided_at: None,
            created_at: "2026-12-31T10:15:00Z".to_string(),
            updated_at: "2026-12-31T10:15:00Z".to_string(),
        };
        let items = vec![
            SaleItem {
                id: "i1".to_string(),
                sale_id: "s1".to_string(),
                product_id: "p1".to_string(),
                product_sku: "SMB-001".to_string(),
                product_name: "Beras Ramos Setra 5 Kg".to_string(),
                unit_name: "Zak".to_string(),
                conversion_factor: 1.0,
                qty: 2.0,
                base_qty: 2.0,
                unit_price: 75000,
                unit_cost_snapshot: 65000,
                tier_applied: None,
                discount_amount: 5000,
                line_total: 145000,
                returned_qty: 0.0,
                notes: String::new(),
            },
            SaleItem {
                id: "i2".to_string(),
                sale_id: "s1".to_string(),
                product_id: "p2".to_string(),
                product_sku: "SMB-002".to_string(),
                product_name: "Gula Pasir".to_string(),
                unit_name: "Kg".to_string(),
                conversion_factor: 1.0,
                qty: 1.25,
                base_qty: 1.25,
                unit_price: 16000,
                unit_cost_snapshot: 14000,
                tier_applied: None,
                discount_amount: 0,
                line_total: 20000,
                returned_qty: 0.0,
                notes: String::new(),
            },
        ];
        let payments = vec![SalePayment {
            id: "pay1".to_string(),
            sale_id: "s1".to_string(),
            method: "CASH".to_string(),
            amount: 200000,
            reference: String::new(),
            bank_account_id: None,
            bank_account_label: String::new(),
            created_at: "2026-12-31T10:15:00Z".to_string(),
        }];
        (sale, items, payments)
    }

    #[test]
    fn terbilang_rupiah_accuracy() {
        assert_eq!(terbilang_rupiah(0), "Nol Rupiah");
        assert_eq!(terbilang_rupiah(11), "Sebelas Rupiah");
        assert_eq!(terbilang_rupiah(100), "Seratus Rupiah");
        assert_eq!(terbilang_rupiah(1000), "Seribu Rupiah");
        assert_eq!(terbilang_rupiah(1500), "Seribu Lima Ratus Rupiah");
        assert_eq!(terbilang_rupiah(15000), "Lima Belas Ribu Rupiah");
        assert_eq!(
            terbilang_rupiah(1_250_000),
            "Satu Juta Dua Ratus Lima Puluh Ribu Rupiah"
        );
        assert_eq!(terbilang_rupiah(-5000), "Minus Lima Ribu Rupiah");
        assert_eq!(terbilang_rupiah(2_000_000_000), "Dua Miliar Rupiah");
    }

    #[test]
    fn escpos_contains_init_cut_drawer_and_qr_commands() {
        let store = sample_store();
        let (sale, items, payments) = sample_sale();
        let cfg = ReceiptConfig::from(&store);
        let bytes = build_escpos_receipt(&store, &sale, &items, &payments, &cfg);

        // Starts with ESC @
        assert_eq!(&bytes[..2], &[0x1B, 0x40]);
        // Contains partial cut GS V 66 0
        assert!(bytes.windows(4).any(|w| w == [0x1D, 0x56, 0x42, 0x00]));
        // Contains cash drawer kick ESC p 0 25 250
        assert!(bytes.ends_with(&[0x1B, 0x70, 0x00, 0x19, 0xFA]));
        // Contains QR Model 2 command
        assert!(bytes
            .windows(5)
            .any(|w| w == [0x1D, 0x28, 0x6B, 0x04, 0x00]));

        // 80mm mode works cleanly too
        let mut cfg80 = cfg;
        cfg80.paper_width = "80mm".to_string();
        cfg80.open_cash_drawer = false;
        let bytes80 = build_escpos_receipt(&store, &sale, &items, &payments, &cfg80);
        assert!(bytes80.ends_with(&[0x1D, 0x56, 0x42, 0x00]));
    }

    #[test]
    fn html_receipt_invoice_and_barcode_labels_render() {
        let store = sample_store();
        let (sale, items, payments) = sample_sale();
        let cfg = ReceiptConfig::from(&store);

        let r_html = render_receipt_html(&store, &sale, &items, &payments, &cfg, None);
        assert!(r_html.contains("58mm"));
        assert!(r_html.contains("INV-20261231-0001"));
        assert!(r_html.contains("Rp&nbsp;160.000"));
        assert!(r_html.contains(r#"class="money""#));
        assert!(r_html.contains("<svg"));

        let inv_html = render_invoice_a4_html(&store, &sale, &items, &payments);
        assert!(inv_html.contains("Seratus Enam Puluh Ribu Rupiah"));
        assert!(inv_html.contains("Penerima / Pembeli"));
        assert!(inv_html.contains("Hormat Kami / Penjual"));
        assert!(inv_html.contains(">Kode<"));
        assert!(inv_html.contains(">Jml<"));
        assert!(!inv_html.contains(">SKU<"));
        assert!(!inv_html.contains(">Qty<"));

        let labels = render_barcode_labels_html(
            &[BarcodeLabelItem {
                product_id: "p1".to_string(),
                name: "Beras 5kg".to_string(),
                sku: "SMB-001".to_string(),
                barcode: "8992761001014".to_string(), // valid EAN-13? check digit auto fallback ok
                sell_price: 75000,
                base_unit: "Zak".to_string(),
                rack_location: "A-01".to_string(),
                quantity: 3,
            }],
            &BarcodeLabelConfig {
                store_name: store.name.clone(),
                show_store_name: true,
                show_price: true,
                show_rack: true,
                columns: 3,
            },
        );
        assert_eq!(labels.matches(r#"class="label""#).count(), 3);
        assert!(labels.contains("Rp 75.000"));

        let ean_svg = render_barcode_svg("8992761134013"); // 13 digits valid/checked
        assert!(ean_svg.contains("<svg"));
        let c128_svg = render_barcode_svg("SMB-001");
        assert!(c128_svg.contains("Barcode SMB-001"));
    }

    #[test]
    fn phase2_whatsapp_and_escpos_diagnostics() {
        let store = sample_store();
        let (mut sale, items, payments) = sample_sale();
        let mut cfg = ReceiptConfig::from(&store);
        cfg.qr_text = String::new();

        // Enriched default QR payload format for hardware ESC/POS
        let qr = receipt_qr_payload(&store, &sale, &cfg);
        assert_eq!(
            qr,
            "TOKO:Toko Sembako Makmur|INV:INV-20261231-0001|TGL:2026-12-31|TOT:160000"
        );
        // When receipt_qr_text is empty, HTML receipt MUST NOT print raw "QR: TOKO:..." text
        let html_empty_qr = render_receipt_html(&store, &sale, &items, &payments, &cfg, None);
        assert!(!html_empty_qr.contains("QR: TOKO:"));
        assert!(!html_empty_qr.contains(r#"class="qr-wrap""#));
        assert!(html_empty_qr.contains("white-space: nowrap; flex-shrink: 0;"));
        assert!(html_empty_qr.contains("No. Nota"));

        // When show_qr && !qr_text.is_empty(), HTML receipt renders a REAL inline <svg> QR code!
        let mut cfg_qr = cfg.clone();
        cfg_qr.show_barcode = false;
        cfg_qr.qr_text = "https://wa.me/628123456789".to_string();
        let html_with_qr = render_receipt_html(&store, &sale, &items, &payments, &cfg_qr, None);
        assert!(html_with_qr.contains(r#"class="qr-wrap" data-qr="https://wa.me/628123456789""#));
        assert!(html_with_qr.contains("<svg"));
        assert!(!html_with_qr.contains("QR: https://wa.me/"));

        let esc = build_escpos_receipt(&store, &sale, &items, &payments, &cfg);
        assert!(esc.windows(qr.len()).any(|w| w == qr.as_bytes()));

        // Drawer kick command
        let kick = build_escpos_drawer_kick();
        assert_eq!(kick, vec![0x1B, 0x40, 0x1B, 0x70, 0x00, 0x19, 0xFA]);

        // Diagnostic test page (58mm & 80mm)
        let test58 = build_escpos_test_page(&store, 58);
        assert_eq!(&test58[..2], &[0x1B, 0x40]);
        assert!(test58.windows(13).any(|w| w == b"SAKUTOKO-TEST"));
        assert!(test58.ends_with(&[0x1D, 0x56, 0x42, 0x00]));
        let test80 = build_escpos_test_page(&store, 80);
        assert!(test80.windows(12).any(|w| w == b"80mm (48 kol"));

        // WhatsApp receipt
        let wa_receipt = format_whatsapp_receipt(&store, &sale, &items, &payments);
        assert!(wa_receipt.contains("*Toko Sembako Makmur*"));
        assert!(wa_receipt.contains("No. Nota   : INV-20261231-0001"));
        assert!(!wa_receipt.contains("No. Faktur"));
        assert!(wa_receipt.contains("Rp 160.000"));
        assert!(wa_receipt.contains("Beras Ramos Setra 5 Kg"));
        assert!(wa_receipt.contains("Kembalian"));

        // WhatsApp debt reminder (warm everyday Indonesian, no stiff official phrasing, zero em/en dashes)
        let customer = Customer {
            id: "c1".to_string(),
            code: "PLG-001".to_string(),
            name: "Warung Bu Siti".to_string(),
            phone: "081234567890".to_string(),
            address: "Jl. Mawar".to_string(),
            notes: String::new(),
            credit_limit: 1_000_000,
            total_debt: 250_000,
            points: 0,
            is_active: true,
            created_at: "2026-12-01T00:00:00Z".to_string(),
            updated_at: "2026-12-01T00:00:00Z".to_string(),
        };
        sale.debt_amount = 125_000;
        sale.due_date = Some("2027-01-15".to_string());
        let reminder = format_whatsapp_debt_reminder(&store, &customer, &[sale]);
        assert!(reminder.contains("*Warung Bu Siti*"));
        assert!(reminder.contains("INV-20261231-0001"));
        assert!(reminder.contains("Rp 125.000"));
        assert!(reminder.contains("2027-01-15"));
        assert!(!reminder.contains("Dengan hormat"));
        assert!(!reminder.contains("Assalamu'alaikum"));
        assert!(!reminder.contains('\u{2014}') && !reminder.contains('\u{2013}'));
    }

    #[test]
    fn receipts_render_bank_account_and_customer_reference_separately() {
        let store = sample_store();
        let (sale, items, _) = sample_sale();
        let payments = vec![SalePayment {
            id: "pay-tf".to_string(),
            sale_id: sale.id.clone(),
            method: "TRANSFER".to_string(),
            amount: 160_000,
            reference: "Budi-TF-9981".to_string(),
            bank_account_id: Some("bank-bri".to_string()),
            bank_account_label: "BRI - 9876543210 (a.n. Vian Azis)".to_string(),
            created_at: "2026-12-31T10:15:00Z".to_string(),
        }];
        let cfg = ReceiptConfig::from(&store);

        let html = render_receipt_html(&store, &sale, &items, &payments, &cfg, None);
        assert!(html.contains("Rekening Toko: BRI - 9876543210 (a.n. Vian Azis)"));
        assert!(html.contains("Ref Pelanggan: Budi-TF-9981"));

        let inv = render_invoice_a4_html(&store, &sale, &items, &payments);
        assert!(inv.contains("Rekening Toko: BRI - 9876543210 (a.n. Vian Azis)"));
        assert!(inv.contains("Ref Pelanggan: Budi-TF-9981"));

        let esc = build_escpos_receipt(&store, &sale, &items, &payments, &cfg);
        let esc_str = String::from_utf8_lossy(&esc);
        assert!(esc_str.contains("Rekening Toko:"));
        assert!(esc_str.contains("9876543210"));
        assert!(esc_str.contains("Ref Pelanggan: Budi-TF-9981"));

        let wa = format_whatsapp_receipt(&store, &sale, &items, &payments);
        assert!(wa.contains("Rekening Toko: BRI - 9876543210 (a.n. Vian Azis)"));
        assert!(wa.contains("Ref Pelanggan: Budi-TF-9981"));
    }

    #[test]
    fn receipt_html_embeds_inline_base64_logo_data_uri() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let (sale, items, payments) = sample_sale();

        // Buat PNG 8x8 valid dan simpan sebagai logo WebP lewat crate::media::save_store_logo
        let img = image::DynamicImage::ImageRgba8(image::ImageBuffer::from_pixel(
            8,
            8,
            image::Rgba([15, 118, 110, 255]),
        ));
        let mut png_bytes = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, image::ImageFormat::Png)
            .expect("encode png");
        let png_raw = png_bytes.into_inner();

        let saved = crate::media::save_store_logo(tmp.path(), &png_raw).expect("save logo");
        let mut store = sample_store();
        store.logo_path = Some(saved.relative_path.clone());
        let cfg = ReceiptConfig::from(&store);

        let html_webp =
            render_receipt_html(&store, &sale, &items, &payments, &cfg, Some(tmp.path()));
        assert!(html_webp.contains(r#"<img class="logo" src="data:image/webp;base64,"#));
        assert!(!html_webp.contains("/api/media/"));

        // Pastikan PNG dan JPEG langsung juga didukung
        let store_dir = tmp.path().join("media").join("store");
        std::fs::write(store_dir.join("custom.png"), &png_raw).expect("write png");
        store.logo_path = Some("store/custom.png".to_string());
        let html_png =
            render_receipt_html(&store, &sale, &items, &payments, &cfg, Some(tmp.path()));
        assert!(html_png.contains(r#"<img class="logo" src="data:image/png;base64,"#));

        let mut jpg_bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(img.to_rgb8())
            .write_to(&mut jpg_bytes, image::ImageFormat::Jpeg)
            .expect("encode jpg");
        std::fs::write(store_dir.join("custom.jpg"), jpg_bytes.into_inner()).expect("write jpg");
        store.logo_path = Some("store/custom.jpg".to_string());
        let html_jpg =
            render_receipt_html(&store, &sale, &items, &payments, &cfg, Some(tmp.path()));
        assert!(html_jpg.contains(r#"<img class="logo" src="data:image/jpeg;base64,"#));

        // Jika file logo hilang di disk, jangan tampilkan tag <img> rusak
        store.logo_path = Some("store/tidak_ada.webp".to_string());
        let html_missing =
            render_receipt_html(&store, &sale, &items, &payments, &cfg, Some(tmp.path()));
        assert!(!html_missing.contains(r#"class="logo""#));
    }
}

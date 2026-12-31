#!/usr/bin/env python3
"""Ekstrak data aktif dari dump SQL MySQL/MariaDB JayaMakmur legacy ke file .xlsx TokoLoka.

Menggunakan library standar Python saja (tanpa perlu pip install openpyxl),
sehingga dapat langsung dijalankan di Windows, macOS, maupun Linux.

Contoh penggunaan:
    python3 scripts/legacy_jayamakmur_to_excel.py \
        --sql /home/antigravity/vian-azis/JayaMakmur/sql/jayw9489_db_jayamakmur.sql \
        --out migrasi_jayamakmur_tokoloka.xlsx
"""

from __future__ import annotations

import argparse
import html
import io
import re
import sys
import zipfile
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple
from xml.sax.saxutils import escape as xml_escape


TARGET_TABLES = {
    "tb_kategori_produk",
    "tb_distributor",
    "tb_customer",
    "tb_produk",
}

INSERT_HEADER_RE = re.compile(
    r"INSERT\s+INTO\s+`?([a-zA-Z0-9_]+)`?\s*\(([^)]+)\)\s*VALUES\s*",
    re.IGNORECASE,
)

ESCAPE_MAP = {
    "n": "\n",
    "r": "\r",
    "t": "\t",
    "0": "\0",
    "b": "\b",
    "Z": "\x1a",
    "'": "'",
    '"': '"',
    "\\": "\\",
}


def parse_insert_statements(sql_text: str, target_tables: set[str]) -> Dict[str, List[Dict[str, Optional[str]]]]:
    """Parse MySQL/MariaDB INSERT INTO ... VALUES (...), (...); secara akurat."""
    result: Dict[str, List[Dict[str, Optional[str]]]] = {t: [] for t in target_tables}
    pos = 0
    length = len(sql_text)

    while pos < length:
        match = INSERT_HEADER_RE.search(sql_text, pos)
        if not match:
            break

        table = match.group(1).lower()
        cols_raw = match.group(2)
        cursor = match.end()

        if table not in target_tables:
            pos = cursor
            continue

        columns = [c.strip().strip("`").strip('"') for c in cols_raw.split(",")]
        rows, cursor = _parse_values_list(sql_text, cursor)
        for row_vals in rows:
            if len(row_vals) != len(columns):
                continue
            result[table].append(dict(zip(columns, row_vals)))

        pos = cursor

    return result


def _parse_values_list(text: str, start: int) -> Tuple[List[List[Optional[str]]], int]:
    rows: List[List[Optional[str]]] = []
    i = start
    n = len(text)

    while i < n:
        while i < n and text[i] in " \t\r\n":
            i += 1
        if i >= n or text[i] == ";":
            return rows, i + 1
        if text[i] == ",":
            i += 1
            continue
        if text[i] != "(":
            # Lompat sampai akhir statement jika format tak terduga.
            semi = text.find(";", i)
            return rows, (semi + 1 if semi != -1 else n)

        i += 1  # lewati '('
        row: List[Optional[str]] = []
        while i < n:
            while i < n and text[i] in " \t\r\n":
                i += 1
            if i >= n:
                break
            ch = text[i]
            if ch == "'":
                val, i = _parse_sql_string(text, i)
                row.append(val)
            else:
                token_start = i
                while i < n and text[i] not in ",)":
                    i += 1
                token = text[token_start:i].strip()
                if token.upper() == "NULL":
                    row.append(None)
                else:
                    row.append(token)

            while i < n and text[i] in " \t\r\n":
                i += 1
            if i < n and text[i] == ",":
                i += 1
                continue
            if i < n and text[i] == ")":
                i += 1
                rows.append(row)
                break
        # lanjut ke ',' atau ';'

    return rows, i


def _parse_sql_string(text: str, start: int) -> Tuple[str, int]:
    assert text[start] == "'"
    i = start + 1
    n = len(text)
    out: List[str] = []

    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 1
            if i < n:
                nxt = text[i]
                out.append(ESCAPE_MAP.get(nxt, nxt))
                i += 1
        elif ch == "'":
            if i + 1 < n and text[i + 1] == "'":
                out.append("'")
                i += 2
            else:
                return "".join(out), i + 1
        else:
            out.append(ch)
            i += 1

    return "".join(out), i


HTML_TAG_RE = re.compile(r"<[^>]+>")


def clean_text(value: Optional[str]) -> str:
    if value is None:
        return ""
    s = HTML_TAG_RE.sub(" ", value)
    s = html.unescape(s)
    # Normalisasi spasi & baris baru agar rapi di Excel
    s = s.replace("\r\n", " ").replace("\r", " ").replace("\n", " ")
    # Buang karakter kontrol XML ilegal (kecuali tab/newline)
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def to_number(value: Optional[str], default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except ValueError:
        return default


def infer_unit(product_name: str, category_name: str) -> str:
    name_l = product_name.lower()
    cat_l = category_name.lower()
    if "perlengkapan" in cat_l or "mesin" in cat_l:
        return "Unit" if any(k in name_l for k in ("sprayer", "mesin", "pompa")) else "Pcs"
    if re.search(r"\b\d+(?:[.,]\d+)?\s*(?:ml|cc|l|lt|liter)\b", name_l):
        return "Botol"
    if re.search(r"\b\d+(?:[.,]\d+)?\s*(?:kg|gr|gram|g)\b", name_l):
        return "Bungkus"
    if "benih" in cat_l or "bibit" in cat_l:
        return "Bungkus"
    if "pupuk" in cat_l:
        return "Sak" if "kg" in name_l and re.search(r"\b(10|20|25|50)\s*kg\b", name_l) else "Bungkus"
    if "pestisida" in cat_l or "obat" in cat_l:
        return "Botol"
    return "Pcs"


@dataclass
class SheetData:
    name: str
    headers: List[str]
    rows: List[List[object]]
    col_widths: List[float]
    numeric_cols: set[int]


def _excel_col_letter(col_idx_1based: int) -> str:
    letters = []
    n = col_idx_1based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters.append(chr(65 + rem))
    return "".join(reversed(letters))


def _sanitize_sheet_name(name: str) -> str:
    cleaned = re.sub(r"[\[\]:*?/\\]", " ", name).strip()
    return cleaned[:31] or "Sheet"


def _build_sheet_xml(sheet: SheetData) -> str:
    lines: List[str] = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        "  <sheetViews>",
        '    <sheetView workbookViewId="0">',
        '      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
        "    </sheetView>",
        "  </sheetViews>",
        "  <sheetFormatPr defaultRowHeight=\"18\"/>",
        "  <cols>",
    ]
    for idx, width in enumerate(sheet.col_widths, start=1):
        lines.append(f'    <col min="{idx}" max="{idx}" width="{width:.1f}" customWidth="1"/>')
    lines.append("  </cols>")
    lines.append("  <sheetData>")

    # Baris header (style 1 = teal bold white text)
    lines.append('    <row r="1" ht="24" customHeight="1">')
    for c_idx, header in enumerate(sheet.headers, start=1):
        ref = f"{_excel_col_letter(c_idx)}1"
        safe = xml_escape(str(header))
        lines.append(f'      <c r="{ref}" t="inlineStr" s="1"><is><t>{safe}</t></is></c>')
    lines.append("    </row>")

    # Baris data
    for r_idx, row in enumerate(sheet.rows, start=2):
        lines.append(f'    <row r="{r_idx}">')
        for c_idx, val in enumerate(row, start=1):
            ref = f"{_excel_col_letter(c_idx)}{r_idx}"
            if val is None or val == "":
                continue
            col_zero = c_idx - 1
            if col_zero in sheet.numeric_cols and isinstance(val, (int, float)):
                style = "2" if isinstance(val, int) or float(val).is_integer() else "3"
                num_str = str(int(val)) if isinstance(val, int) or float(val).is_integer() else f"{val:.2f}"
                lines.append(f'      <c r="{ref}" s="{style}"><v>{num_str}</v></c>')
            else:
                text = xml_escape(str(val))
                preserve = ' xml:space="preserve"' if str(val) != str(val).strip() else ""
                lines.append(f'      <c r="{ref}" t="inlineStr" s="0"><is><t{preserve}>{text}</t></is></c>')
        lines.append("    </row>")

    lines.append("  </sheetData>")
    if sheet.headers:
        last_col = _excel_col_letter(len(sheet.headers))
        last_row = max(1, len(sheet.rows) + 1)
        lines.append(f'  <autoFilter ref="A1:{last_col}{last_row}"/>')
    lines.append("</worksheet>")
    return "\n".join(lines)


def write_xlsx(sheets: Sequence[SheetData], out_path: Path) -> None:
    """Tulis file .xlsx standar OOXML tanpa ketergantungan eksternal."""
    out_path.parent.mkdir(parents=True, exist_ok=True)

    content_types_overrides = [
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ]
    workbook_sheets = []
    workbook_rels = [
        '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    ]

    for idx, sheet in enumerate(sheets, start=1):
        safe_name = xml_escape(_sanitize_sheet_name(sheet.name))
        rid = f"rId{idx}"
        content_types_overrides.append(
            f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        workbook_sheets.append(f'    <sheet name="{safe_name}" sheetId="{idx}" r:id="{rid}"/>')
        workbook_rels.append(
            f'<Relationship Id="{rid}" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            f'Target="worksheets/sheet{idx}.xml"/>'
        )

    content_types_xml = "\n".join(
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
            '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
            '  <Default Extension="xml" ContentType="application/xml"/>',
            *[f"  {o}" for o in content_types_overrides],
            "</Types>",
        ]
    )

    root_rels_xml = "\n".join(
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
            "</Relationships>",
        ]
    )

    workbook_xml = "\n".join(
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
            "  <sheets>",
            *workbook_sheets,
            "  </sheets>",
            "</workbook>",
        ]
    )

    wb_rels_xml = "\n".join(
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            *[f"  {r}" for r in workbook_rels],
            "</Relationships>",
        ]
    )

    # Styles: 0=default, 1=teal header bold white, 2=integer #,##0, 3=decimal #,##0.00
    styles_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>
"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml.encode("utf-8"))
        zf.writestr("_rels/.rels", root_rels_xml.encode("utf-8"))
        zf.writestr("xl/workbook.xml", workbook_xml.encode("utf-8"))
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels_xml.encode("utf-8"))
        zf.writestr("xl/styles.xml", styles_xml.encode("utf-8"))
        for idx, sheet in enumerate(sheets, start=1):
            zf.writestr(f"xl/worksheets/sheet{idx}.xml", _build_sheet_xml(sheet).encode("utf-8"))

    out_path.write_bytes(buf.getvalue())


def build_sheets(
    parsed: Dict[str, List[Dict[str, Optional[str]]]],
    *,
    include_deleted: bool = False,
    include_email: bool = False,
    source_name: str = "",
) -> Tuple[List[SheetData], Dict[str, int]]:
    # 1. Kategori
    cat_by_id: Dict[str, str] = {}
    cat_rows: List[List[object]] = []
    seen_cat_names: set[str] = set()
    skipped_cats = 0
    for row in parsed["tb_kategori_produk"]:
        is_del = str(row.get("is_deleted") or "0").strip() == "1"
        name = clean_text(row.get("product_type_name"))
        cid = str(row.get("product_type_id") or "").strip()
        if cid and name:
            cat_by_id[cid] = name
        if is_del and not include_deleted:
            skipped_cats += 1
            continue
        if not name or name.lower() in seen_cat_names:
            continue
        seen_cat_names.add(name.lower())
        cat_rows.append([name, clean_text(row.get("product_type_description")), len(cat_rows) + 1])

    # 2. Suplier / Distributor
    sup_rows: List[List[object]] = []
    skipped_sups = 0
    for row in parsed["tb_distributor"]:
        is_del = str(row.get("is_deleted") or "0").strip() == "1"
        if is_del and not include_deleted:
            skipped_sups += 1
            continue
        name = clean_text(row.get("dist_name"))
        if not name:
            continue
        did = str(row.get("dist_id") or "").strip()
        sup_code = f"SUP-{int(did):03d}" if did.isdigit() else f"SUP-{len(sup_rows) + 1:03d}"
        sup_rows.append([sup_code, name, "", "", "", clean_text(row.get("dist_desc"))])

    # 3. Pelanggan (JANGAN sertakan login_password!)
    cust_rows: List[List[object]] = []
    skipped_custs = 0
    for row in parsed["tb_customer"]:
        is_del = str(row.get("is_deleted") or "0").strip() == "1"
        if is_del and not include_deleted:
            skipped_custs += 1
            continue
        name = clean_text(row.get("customer_name"))
        if not name:
            continue
        cid_raw = str(row.get("customer_id") or "").strip()
        cust_code = f"PLG-{int(cid_raw):03d}" if cid_raw.isdigit() else f"PLG-{len(cust_rows) + 1:03d}"
        phone = clean_text(row.get("phone_number"))
        address = clean_text(row.get("address"))
        notes_parts = []
        if include_email:
            email = clean_text(row.get("email"))
            if email:
                notes_parts.append(f"Email: {email}")
        notes_parts.append(f"Migrasi ID lama #{cid_raw}")
        cust_rows.append([cust_code, name, phone, address, 0, "; ".join(notes_parts)])

    # 4. Produk (urutkan berdasarkan ID lama agar rapi & konsisten)
    prod_rows: List[List[object]] = []
    skipped_prods = 0
    zero_buy_price = 0
    name_counter: Counter[str] = Counter()

    raw_products = sorted(
        parsed["tb_produk"],
        key=lambda r: int(r["product_id"]) if str(r.get("product_id") or "").isdigit() else 0,
    )
    for row in raw_products:
        is_del = str(row.get("is_deleted") or "0").strip() == "1"
        if is_del and not include_deleted:
            skipped_prods += 1
            continue
        name = clean_text(row.get("product_name"))
        if not name:
            skipped_prods += 1
            continue

        pid_raw = str(row.get("product_id") or "0").strip()
        pid_num = int(pid_raw) if pid_raw.isdigit() else 0
        sku = f"JM-{pid_num:04d}" if pid_num > 0 else f"JM-{len(prod_rows) + 1:04d}"
        cat_name = cat_by_id.get(str(row.get("product_type_id") or "").strip(), "Umum")
        stock = max(0, int(round(to_number(row.get("product_stock"), 0))))
        min_stock = max(0, int(round(to_number(row.get("product_min_stock"), 5))))
        buy_price = max(0, int(round(to_number(row.get("product_buy_price"), 0))))
        sell_price = max(0, int(round(to_number(row.get("product_price"), 0))))
        if buy_price == 0:
            zero_buy_price += 1
        unit = infer_unit(name, cat_name)
        desc = clean_text(row.get("product_short_description"))
        # Catatan: di dump legacy JayaMakmur, `product_discount` sering lebih besar dari `product_price`
        # (harga coret/MSRP, bukan potongan diskon), jadi TIDAK dikurangkan otomatis ke harga jual.
        note_parts = []
        if desc:
            note_parts.append(desc[:140])
        msrp = int(round(to_number(row.get("product_discount"), 0)))
        if msrp > sell_price > 0:
            note_parts.append(f"Harga coret lama: Rp{msrp:,}".replace(",", "."))
        name_counter[name.lower()] += 1

        prod_rows.append(
            [
                sku,
                "",  # Barcode kosong karena skema legacy belum menyimpan EAN-13
                name,
                cat_name,
                unit,
                buy_price,
                sell_price,
                stock,
                min_stock,
                "",  # Lokasi rak
                "",  # Kedaluwarsa (YYYY-MM-DD)
                " | ".join(note_parts),
            ]
        )

    dup_names = sum(1 for c in name_counter.values() if c > 1)
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    sheets = [
        SheetData(
            name="Produk",
            headers=[
                "SKU",
                "Barcode",
                "Nama Produk *",
                "Kategori",
                "Satuan *",
                "Harga Beli (HPP)",
                "Harga Jual *",
                "Stok Awal",
                "Stok Minimum",
                "Lokasi Rak",
                "Kedaluwarsa (YYYY-MM-DD)",
                "Keterangan",
            ],
            rows=prod_rows,
            col_widths=[14, 18, 36, 18, 12, 18, 18, 12, 14, 14, 24, 42],
            numeric_cols={5, 6, 7, 8},
        ),
        SheetData(
            name="Kategori",
            headers=["Nama Kategori *", "Deskripsi", "Urutan"],
            rows=cat_rows,
            col_widths=[26, 60, 12],
            numeric_cols={2},
        ),
        SheetData(
            name="Suplier",
            headers=["Kode", "Nama Suplier *", "Nama Kontak", "Telepon", "Alamat", "Catatan"],
            rows=sup_rows,
            col_widths=[14, 26, 20, 18, 34, 36],
            numeric_cols=set(),
        ),
        SheetData(
            name="Pelanggan",
            headers=["Kode", "Nama Pelanggan *", "Telepon", "Alamat", "Limit Kasbon", "Catatan"],
            rows=cust_rows,
            col_widths=[14, 28, 18, 46, 18, 34],
            numeric_cols={4},
        ),
        SheetData(
            name="Panduan",
            headers=["Informasi", "Nilai / Keterangan"],
            rows=[
                ["Sumber SQL", source_name or "-"],
                ["Waktu Konversi", generated_at],
                ["Produk Aktif", len(prod_rows)],
                ["Produk Dihapus (dilewati)", skipped_prods],
                ["Produk HPP = 0 (perlu cek)", zero_buy_price],
                ["Nama Produk Duplikat (perlu cek)", dup_names],
                ["Kategori Aktif", len(cat_rows)],
                ["Kategori Dihapus (dilewati)", skipped_cats],
                ["Suplier Aktif", len(sup_rows)],
                ["Suplier Dihapus (dilewati)", skipped_sups],
                ["Pelanggan Aktif", len(cust_rows)],
                ["Pelanggan Dihapus (dilewati)", skipped_custs],
                [
                    "Keamanan Data",
                    "Kolom login_password / hash bcrypt dari database lama SENGAJA tidak diekspor.",
                ],
                [
                    "Catatan Harga Diskon",
                    "Kolom product_discount di SQL lama berisi harga coret (lebih tinggi dari product_price), sehingga Harga Jual diambil dari product_price.",
                ],
                [
                    "Barcode & SKU",
                    "SQL lama tidak memiliki kolom barcode. SKU otomatis memakai format JM-XXXX dan barcode dikosongkan agar bisa diisi/digenerate di TokoLoka.",
                ],
                [
                    "Cara Import ke TokoLoka",
                    "Buka menu Import / Export Excel di TokoLoka -> unggah file ini untuk jenis import Produk, Kategori & Suplier, atau Pelanggan (nama sheet & header sudah sesuai 100% dengan template resmi).",
                ],
            ],
            col_widths=[34, 82],
            numeric_cols=set(),
        ),
    ]

    stats = {
        "products_active": len(prod_rows),
        "products_skipped": skipped_prods,
        "products_zero_hpp": zero_buy_price,
        "products_duplicate_names": dup_names,
        "categories_active": len(cat_rows),
        "categories_skipped": skipped_cats,
        "suppliers_active": len(sup_rows),
        "suppliers_skipped": skipped_sups,
        "customers_active": len(cust_rows),
        "customers_skipped": skipped_custs,
    }
    return sheets, stats


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Konversi dump SQL JayaMakmur legacy ke file Excel (.xlsx) siap import untuk TokoLoka."
    )
    parser.add_argument(
        "--sql",
        type=Path,
        default=Path("/home/antigravity/vian-azis/JayaMakmur/sql/jayw9489_db_jayamakmur.sql"),
        help="Path file dump SQL MySQL/MariaDB legacy.",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("migrasi_jayamakmur_tokoloka.xlsx"),
        help="Path output file .xlsx.",
    )
    parser.add_argument(
        "--include-deleted",
        action="store_true",
        help="Ikutkan baris dengan is_deleted='1'.",
    )
    parser.add_argument(
        "--include-email",
        action="store_true",
        help="Cantumkan email pelanggan di kolom Catatan.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Hanya tampilkan statistik hasil parsing tanpa menulis file.",
    )
    args = parser.parse_args(argv)

    if not args.sql.exists():
        print(f"ERROR: File SQL tidak ditemukan: {args.sql}", file=sys.stderr)
        return 1

    sql_text = args.sql.read_text(encoding="utf-8", errors="replace")
    parsed = parse_insert_statements(sql_text, TARGET_TABLES)
    sheets, stats = build_sheets(
        parsed,
        include_deleted=args.include_deleted,
        include_email=args.include_email,
        source_name=args.sql.name,
    )

    print(f"Sumber: {args.sql}")
    for key, value in stats.items():
        print(f"  - {key}: {value}")

    if args.dry_run:
        print("Mode dry-run: tidak ada file ditulis.")
        return 0

    write_xlsx(sheets, args.out)
    size_kb = args.out.stat().st_size / 1024
    print(f"Berhasil menulis: {args.out} ({size_kb:.1f} KB, {len(sheets)} sheet)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

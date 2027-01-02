use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct RawPrintResult {
    pub sent: bool,
    pub bytes_written: usize,
    pub printer_name: String,
    pub message: String,
}

#[cfg(target_os = "windows")]
mod win {
    use super::RawPrintResult;
    use std::ffi::c_void;
    use std::ptr;

    const PRINTER_ENUM_LOCAL: u32 = 0x0000_0002;
    const PRINTER_ENUM_CONNECTIONS: u32 = 0x0000_0004;

    #[repr(C)]
    struct DocInfo1W {
        p_doc_name: *const u16,
        p_output_file: *const u16,
        p_datatype: *const u16,
    }

    #[repr(C)]
    struct PrinterInfo4W {
        p_printer_name: *const u16,
        p_server_name: *const u16,
        attributes: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLastError() -> u32;
    }

    #[link(name = "winspool")]
    extern "system" {
        fn EnumPrintersW(
            flags: u32,
            name: *const u16,
            level: u32,
            p_printer_enum: *mut u8,
            cb_buf: u32,
            pcb_needed: *mut u32,
            pc_returned: *mut u32,
        ) -> i32;
        fn OpenPrinterW(
            p_printer_name: *const u16,
            ph_printer: *mut *mut c_void,
            p_default: *const c_void,
        ) -> i32;
        fn StartDocPrinterW(
            h_printer: *mut c_void,
            level: u32,
            p_doc_info: *const DocInfo1W,
        ) -> u32;
        fn StartPagePrinter(h_printer: *mut c_void) -> i32;
        fn WritePrinter(
            h_printer: *mut c_void,
            p_buf: *const c_void,
            cb_buf: u32,
            pc_written: *mut u32,
        ) -> i32;
        fn EndPagePrinter(h_printer: *mut c_void) -> i32;
        fn EndDocPrinter(h_printer: *mut c_void) -> i32;
        fn ClosePrinter(h_printer: *mut c_void) -> i32;
    }

    struct PrinterGuard {
        handle: *mut c_void,
        doc_started: bool,
        page_started: bool,
    }

    impl Drop for PrinterGuard {
        fn drop(&mut self) {
            unsafe {
                if self.page_started {
                    let _ = EndPagePrinter(self.handle);
                }
                if self.doc_started {
                    let _ = EndDocPrinter(self.handle);
                }
                if !self.handle.is_null() {
                    let _ = ClosePrinter(self.handle);
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn wide_ptr_to_string(ptr_w: *const u16) -> Option<String> {
        if ptr_w.is_null() {
            return None;
        }
        let mut len = 0usize;
        const MAX_CHARS: usize = 1024;
        while len < MAX_CHARS && *ptr_w.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr_w, len);
        let decoded = String::from_utf16_lossy(slice).trim().to_string();
        if decoded.is_empty() {
            None
        } else {
            Some(decoded)
        }
    }

    pub fn list_windows_printers() -> Vec<String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;

        unsafe {
            let _ = EnumPrintersW(
                flags,
                ptr::null(),
                4,
                ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            );
            if needed == 0 || needed > 16 * 1024 * 1024 {
                return Vec::new();
            }

            // Allocate 8-byte aligned buffer so PrinterInfo4W pointers are properly aligned on x64.
            let words = (needed as usize).div_ceil(8);
            let mut buf = vec![0u64; words];
            let buf_bytes = (buf.len() * 8) as u32;
            returned = 0;
            let ok = EnumPrintersW(
                flags,
                ptr::null(),
                4,
                buf.as_mut_ptr() as *mut u8,
                buf_bytes,
                &mut needed,
                &mut returned,
            );
            if ok == 0 || returned == 0 {
                return Vec::new();
            }

            let count = returned as usize;
            let req_bytes = count.saturating_mul(std::mem::size_of::<PrinterInfo4W>());
            if req_bytes > buf.len() * 8 {
                return Vec::new();
            }

            let infos = buf.as_ptr() as *const PrinterInfo4W;
            let mut names = Vec::with_capacity(count);
            for i in 0..count {
                let info = &*infos.add(i);
                if let Some(name) = wide_ptr_to_string(info.p_printer_name) {
                    if !names
                        .iter()
                        .any(|existing: &String| existing.eq_ignore_ascii_case(&name))
                    {
                        names.push(name);
                    }
                }
            }
            names.sort_by_key(|a| a.to_ascii_lowercase());
            names
        }
    }

    pub fn send_raw_escpos(
        printer_name: &str,
        doc_name: &str,
        data: &[u8],
    ) -> Result<RawPrintResult, String> {
        let trimmed_name = printer_name.trim();
        if trimmed_name.is_empty() {
            return Err("Nama printer belum diatur di Pengaturan > Struk & Printer.".to_string());
        }
        if data.is_empty() {
            return Err("Data struk yang akan dicetak kosong.".to_string());
        }

        let wide_printer = to_wide(trimmed_name);
        let wide_doc = to_wide(doc_name);
        let wide_raw = to_wide("RAW");

        unsafe {
            let mut handle: *mut c_void = ptr::null_mut();
            if OpenPrinterW(wide_printer.as_ptr(), &mut handle, ptr::null()) == 0
                || handle.is_null()
            {
                let err_code = GetLastError();
                tracing::error!(
                    printer = trimmed_name,
                    win32_error = err_code,
                    "OpenPrinterW gagal"
                );
                return Err(format!(
                    "Printer \"{trimmed_name}\" tidak dapat dihubungi. Pastikan printer menyala, kabel terpasang, dan nama printer sudah sesuai."
                ));
            }

            let mut guard = PrinterGuard {
                handle,
                doc_started: false,
                page_started: false,
            };

            let doc_info = DocInfo1W {
                p_doc_name: wide_doc.as_ptr(),
                p_output_file: ptr::null(),
                p_datatype: wide_raw.as_ptr(),
            };

            let job_id = StartDocPrinterW(guard.handle, 1, &doc_info);
            if job_id == 0 {
                let err_code = GetLastError();
                tracing::error!(
                    printer = trimmed_name,
                    win32_error = err_code,
                    "StartDocPrinterW gagal"
                );
                return Err(format!(
                    "Gagal memulai cetak pada printer \"{trimmed_name}\". Periksa status kertas dan sambungan printer."
                ));
            }
            guard.doc_started = true;

            if StartPagePrinter(guard.handle) == 0 {
                let err_code = GetLastError();
                tracing::error!(
                    printer = trimmed_name,
                    win32_error = err_code,
                    "StartPagePrinter gagal"
                );
                return Err(format!(
                    "Gagal menyiapkan halaman cetak pada printer \"{trimmed_name}\"."
                ));
            }
            guard.page_started = true;

            let mut total_written: usize = 0;
            while total_written < data.len() {
                let remaining = &data[total_written..];
                let chunk_len = remaining.len().min(64 * 1024) as u32;
                let mut written: u32 = 0;
                let ok = WritePrinter(
                    guard.handle,
                    remaining.as_ptr() as *const c_void,
                    chunk_len,
                    &mut written,
                );
                if ok == 0 || written == 0 {
                    let err_code = GetLastError();
                    tracing::error!(
                        printer = trimmed_name,
                        win32_error = err_code,
                        "WritePrinter gagal"
                    );
                    return Err(format!(
                        "Gagal mengirim struk ke printer \"{trimmed_name}\". Pastikan printer siap digunakan."
                    ));
                }
                total_written += written as usize;
            }

            Ok(RawPrintResult {
                sent: true,
                bytes_written: total_written,
                printer_name: trimmed_name.to_string(),
                message: format!("Struk berhasil dikirim ke printer \"{trimmed_name}\"."),
            })
        }
    }
}

#[cfg(target_os = "windows")]
pub fn list_windows_printers() -> Vec<String> {
    win::list_windows_printers()
}

#[cfg(not(target_os = "windows"))]
pub fn list_windows_printers() -> Vec<String> {
    Vec::new()
}

#[cfg(target_os = "windows")]
pub fn send_raw_escpos(
    printer_name: &str,
    doc_name: &str,
    data: &[u8],
) -> Result<RawPrintResult, String> {
    win::send_raw_escpos(printer_name, doc_name, data)
}

#[cfg(not(target_os = "windows"))]
pub fn send_raw_escpos(
    printer_name: &str,
    _doc_name: &str,
    data: &[u8],
) -> Result<RawPrintResult, String> {
    Ok(RawPrintResult {
        sent: false,
        bytes_written: data.len(),
        printer_name: printer_name.to_string(),
        message: "Cetak langsung ke printer struk hanya tersedia di Windows. Gunakan cetak lewat browser untuk sementara.".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_windows_printers_runs_safely() {
        let printers = list_windows_printers();
        for name in &printers {
            assert!(!name.trim().is_empty());
        }
    }
}

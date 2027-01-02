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

    #[repr(C)]
    struct DocInfo1W {
        p_doc_name: *const u16,
        p_output_file: *const u16,
        p_datatype: *const u16,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLastError() -> u32;
    }

    #[link(name = "winspool")]
    extern "system" {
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
            return Err("Data cetak ESC/POS kosong.".to_string());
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
                return Err(format!(
                    "Tidak dapat membuka printer \"{trimmed_name}\" (kode Windows {err_code}). Periksa nama dan status printer di Windows."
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
                return Err(format!(
                    "Gagal memulai dokumen cetak pada \"{trimmed_name}\" (kode Windows {err_code})."
                ));
            }
            guard.doc_started = true;

            if StartPagePrinter(guard.handle) == 0 {
                let err_code = GetLastError();
                return Err(format!(
                    "Gagal memulai halaman cetak pada \"{trimmed_name}\" (kode Windows {err_code})."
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
                    return Err(format!(
                        "Gagal mengirim data ESC/POS ke \"{trimmed_name}\" (kode Windows {err_code})."
                    ));
                }
                total_written += written as usize;
            }

            Ok(RawPrintResult {
                sent: true,
                bytes_written: total_written,
                printer_name: trimmed_name.to_string(),
                message: format!(
                    "Berhasil mengirim {total_written} byte ke printer \"{trimmed_name}\"."
                ),
            })
        }
    }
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
        message: "Cetak raw ESC/POS langsung hanya tersedia di Windows (winspool.drv). Gunakan pratinjau cetak browser atau unduh data ESC/POS.".to_string(),
    })
}

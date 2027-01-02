use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, Local, Utc};
use rusqlite::{backup::Backup, params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::db::{now_iso, run_migrations, today_ymd, Database, LATEST_SCHEMA_VERSION};
use crate::error::{AppError, AppResult};
use crate::models::{BackupInfo, BackupManifest};

const MAX_ZIP_ENTRIES: usize = 50_000;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_BACKUP_DB_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_MEDIA_ENTRY_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_UPLOAD_BACKUP_BYTES: usize = 100 * 1024 * 1024;

const CORE_TABLES: &[&str] = &[
    "store_profile",
    "store_bank_accounts",
    "users",
    "categories",
    "suppliers",
    "customers",
    "products",
    "product_units",
    "price_tiers",
    "product_bundles",
    "cashier_shifts",
    "sales",
    "sale_items",
    "sale_payments",
    "sale_returns",
    "sale_return_items",
    "purchases",
    "purchase_items",
    "stock_movements",
    "stock_opnames",
    "stock_opname_items",
    "point_transactions",
    "debt_payments",
    "cash_entries",
    "audit_logs",
    "paired_devices",
];

fn sha256_file(path: &Path) -> AppResult<String> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn sha256_reader(mut reader: impl Read) -> AppResult<String> {
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn sanitize_zip_entry_path(raw: &str) -> AppResult<PathBuf> {
    if raw.contains('\0') {
        return Err(AppError::Validation(
            "Arsip backup mengandung nama berkas tidak valid.".to_string(),
        ));
    }
    let normalized = raw.replace('\\', "/");
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(p) => out.push(p),
            _ => {
                return Err(AppError::Validation(
                    "Arsip backup mengandung struktur folder yang tidak aman.".to_string(),
                ));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err(AppError::Validation(
            "Isi arsip backup tidak valid.".to_string(),
        ));
    }
    Ok(out)
}

fn make_temp_file_path(prefix: &str, ext: &str) -> PathBuf {
    std::env::temp_dir().join(format!("{prefix}_{}.{ext}", Uuid::new_v4()))
}

fn unique_backup_path(dir: &Path, prefix: &str) -> PathBuf {
    let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
    let candidate = dir.join(format!("{prefix}_{stamp}.zip"));
    if !candidate.exists() {
        return candidate;
    }
    let short = Uuid::new_v4().to_string();
    dir.join(format!("{prefix}_{stamp}_{}.zip", &short[..6]))
}

fn write_backup_with_prefix(
    db: &Database,
    dest_dir: &Path,
    prefix: &str,
    note: &str,
    is_auto: bool,
) -> AppResult<BackupInfo> {
    fs::create_dir_all(dest_dir)?;
    let tmp_db = make_temp_file_path("sakutoko_vac", "db");
    let zip_path = unique_backup_path(dest_dir, prefix);
    let tmp_zip = zip_path.with_extension("zip.tmp");

    // 1. Snapshot live database dengan VACUUM INTO + kumpulkan jumlah baris
    let (schema_version, row_counts) = db.with_conn(|conn| {
        let tmp_db_str = tmp_db.to_string_lossy().to_string();
        conn.execute("VACUUM INTO ?1", params![tmp_db_str])
            .map_err(|_| {
                AppError::Database("Gagal menyiapkan salinan data untuk backup.".to_string())
            })?;

        let ver: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let mut counts = BTreeMap::new();
        for table in CORE_TABLES {
            let sql = format!("SELECT COUNT(*) FROM {table}");
            let cnt: i64 = conn.query_row(&sql, [], |r| r.get(0)).unwrap_or(0);
            counts.insert((*table).to_string(), cnt);
        }
        Ok((ver, counts))
    })?;

    // 2. Tulis arsip .zip berisi data toko, folder media, dan ringkasan isi backup
    let write_res = (|| -> AppResult<()> {
        let zip_file = File::create(&tmp_zip)?;
        let mut zip = ZipWriter::new(zip_file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let mut files_manifest = BTreeMap::new();

        // Tambahkan data toko
        let db_hash = sha256_file(&tmp_db)?;
        zip.start_file("database.db", opts).map_err(|_| {
            AppError::Io("Gagal menyimpan data toko ke dalam berkas backup.".to_string())
        })?;
        let mut fdb = File::open(&tmp_db)?;
        std::io::copy(&mut fdb, &mut zip)?;
        files_manifest.insert("database.db".to_string(), db_hash);

        // Tambahkan seluruh berkas di folder media/
        let media_dir = db.media_dir();
        if media_dir.exists() {
            for entry in WalkDir::new(&media_dir).sort_by_file_name() {
                let entry = entry.map_err(|e| AppError::Io(e.to_string()))?;
                if !entry.file_type().is_file() {
                    continue;
                }
                let path = entry.path();
                let Ok(rel) = path.strip_prefix(&media_dir) else {
                    continue;
                };
                let rel_slash = rel.to_string_lossy().replace('\\', "/");
                if rel_slash.ends_with(".tmp") {
                    continue;
                }
                let zip_name = format!("media/{rel_slash}");
                let hash = sha256_file(path)?;
                zip.start_file(&zip_name, opts).map_err(|_| {
                    AppError::Io("Gagal menyimpan lampiran gambar ke berkas backup.".to_string())
                })?;
                let mut fm = File::open(path)?;
                std::io::copy(&mut fm, &mut zip)?;
                files_manifest.insert(zip_name, hash);
            }
        }

        let created_at = now_iso();
        let manifest = BackupManifest {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            created_at,
            note: note.to_string(),
            schema_version,
            row_counts,
            files: files_manifest,
        };
        let manifest_json = serde_json::to_vec_pretty(&manifest)?;
        zip.start_file("manifest.json", opts)
            .map_err(|_| AppError::Io("Gagal menyimpan ringkasan isi backup.".to_string()))?;
        zip.write_all(&manifest_json)?;

        zip.finish().map_err(|_| {
            AppError::Io("Gagal menyelesaikan pembuatan berkas backup.".to_string())
        })?;
        Ok(())
    })();

    let _ = fs::remove_file(&tmp_db);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_zip);
        return Err(err);
    }

    fs::rename(&tmp_zip, &zip_path)?;
    let size_bytes = fs::metadata(&zip_path)?.len();
    let zip_sha = sha256_file(&zip_path)?;
    let file_name = zip_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(BackupInfo {
        file_name,
        file_path: zip_path.to_string_lossy().to_string(),
        size_bytes,
        created_at: now_iso(),
        note: note.to_string(),
        is_auto,
        sha256: Some(zip_sha),
    })
}

/// Membuat backup penuh (.zip) aman saat aplikasi berjalan menggunakan SQLite `VACUUM INTO`.
pub fn create_backup(
    db: &Database,
    dest_dir: Option<&Path>,
    note: &str,
    is_auto: bool,
) -> AppResult<BackupInfo> {
    let target_dir = dest_dir
        .map(Path::to_path_buf)
        .unwrap_or_else(|| db.backups_dir());
    let prefix = if is_auto {
        "sakutoko_auto"
    } else {
        "sakutoko_backup"
    };
    write_backup_with_prefix(db, &target_dir, prefix, note, is_auto)
}

/// Menjalankan backup otomatis harian dan menghapus backup otomatis lama (menyimpan `keep_count` terbaru).
pub fn auto_backup_rotate(db: &Database, keep_count: usize) -> AppResult<Option<BackupInfo>> {
    let keep = keep_count.max(1);
    let today = today_ymd();
    let backups_dir = db.backups_dir();

    let last_date = db.get_kv("last_auto_backup_date")?.unwrap_or_default();
    let has_any_auto = list_backups(db.data_dir())?.iter().any(|b| b.is_auto);

    if last_date == today && has_any_auto {
        return Ok(None);
    }

    let info = create_backup(db, Some(&backups_dir), "Backup otomatis harian", true)?;
    let now = now_iso();
    db.set_kv("last_auto_backup_date", &today)?;
    let _ = db.with_conn(|conn| {
        conn.execute(
            "UPDATE store_profile SET last_auto_backup_at = ?1 WHERE id = 1",
            params![now],
        )?;
        Ok(())
    });

    // Rotasi: hanya hapus berkas auto backup melebihi keep_count
    let mut autos: Vec<BackupInfo> = list_backups(db.data_dir())?
        .into_iter()
        .filter(|b| b.is_auto)
        .collect();
    autos.sort_by(|a, b| b.file_name.cmp(&a.file_name));

    for old in autos.into_iter().skip(keep) {
        let _ = fs::remove_file(old.file_path);
    }

    Ok(Some(info))
}

fn copy_bounded(
    mut reader: impl Read,
    mut writer: impl Write,
    max_bytes: u64,
    label: &str,
) -> AppResult<u64> {
    let mut limited = reader.by_ref().take(max_bytes.saturating_add(1));
    let written = std::io::copy(&mut limited, &mut writer)?;
    if written > max_bytes {
        return Err(AppError::Validation(format!(
            "Ukuran '{label}' di dalam arsip backup melebihi batas aman."
        )));
    }
    Ok(written)
}

/// Memverifikasi struktur arsip backup, SHA-256 setiap berkas, dan `PRAGMA integrity_check` SQLite.
pub fn verify_backup(zip_path: &Path) -> AppResult<BackupManifest> {
    if !zip_path.exists() {
        return Err(AppError::NotFound(
            "Berkas backup tidak ditemukan.".to_string(),
        ));
    }

    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(|_| {
        AppError::Validation(
            "Berkas yang dipilih bukan arsip backup (.zip) yang valid.".to_string(),
        )
    })?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(AppError::Validation(
            "Arsip backup mengandung terlalu banyak berkas.".to_string(),
        ));
    }

    // Validasi keamanan seluruh nama entry di dalam zip (anti Zip-Slip)
    for idx in 0..archive.len() {
        let entry = archive.by_index(idx).map_err(|_| {
            AppError::Validation("Arsip backup rusak atau tidak dapat dibaca.".to_string())
        })?;
        let _ = sanitize_zip_entry_path(entry.name())?;
    }

    // Baca ringkasan isi backup dengan batas ukuran aman
    let manifest: BackupManifest = {
        let mf = archive.by_name("manifest.json").map_err(|_| {
            AppError::Validation(
                "Berkas ini bukan arsip backup resmi SakuToko (ringkasan isi backup tidak ditemukan)."
                    .to_string(),
            )
        })?;
        let mut buf = Vec::new();
        mf.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(AppError::Validation(
                "Ringkasan isi backup terlalu besar atau rusak.".to_string(),
            ));
        }
        serde_json::from_slice(&buf).map_err(|_| {
            AppError::Validation("Ringkasan isi backup rusak atau tidak dapat dibaca.".to_string())
        })?
    };

    if manifest.schema_version > LATEST_SCHEMA_VERSION {
        return Err(AppError::Validation(
            "Arsip backup ini dibuat oleh versi SakuToko yang lebih baru. Perbarui aplikasi terlebih dahulu sebelum memulihkan."
                .to_string(),
        ));
    }

    if !manifest.files.contains_key("database.db") {
        return Err(AppError::Validation(
            "Arsip backup tidak lengkap karena data utama toko tidak tercantum.".to_string(),
        ));
    }

    // Verifikasi keutuhan seluruh berkas terdaftar
    for (rel_path, expected_hash) in &manifest.files {
        let _ = sanitize_zip_entry_path(rel_path)?;
        let mut entry = archive.by_name(rel_path).map_err(|_| {
            AppError::Validation("Sebagian isi arsip backup hilang atau tidak lengkap.".to_string())
        })?;
        let max_len = if rel_path == "database.db" {
            MAX_BACKUP_DB_BYTES
        } else {
            MAX_MEDIA_ENTRY_BYTES
        };
        if entry.size() > max_len {
            return Err(AppError::Validation(
                "Ukuran salah satu berkas di dalam arsip backup melebihi batas aman.".to_string(),
            ));
        }
        let actual_hash = sha256_reader(&mut entry)?;
        if !actual_hash.eq_ignore_ascii_case(expected_hash) {
            return Err(AppError::Validation(
                "Isi arsip backup tidak utuh. Berkas mungkin rusak saat disalin atau sudah diubah."
                    .to_string(),
            ));
        }
    }

    // Ekstrak data utama sementara dan jalankan pemeriksaan keutuhan data
    let tmp_db = make_temp_file_path("sakutoko_verify", "db");
    let check_res = (|| -> AppResult<()> {
        let mut entry = archive.by_name("database.db").map_err(|_| {
            AppError::Validation(
                "Data utama toko tidak ditemukan di dalam arsip backup.".to_string(),
            )
        })?;
        let mut out = File::create(&tmp_db)?;
        copy_bounded(&mut entry, &mut out, MAX_BACKUP_DB_BYTES, "data toko")?;
        drop(out);

        let conn = Connection::open_with_flags(&tmp_db, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(
            |_| {
                AppError::Validation(
                    "Data toko di dalam backup rusak atau tidak dapat dibuka.".to_string(),
                )
            },
        )?;
        let result: String = conn
            .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
            .map_err(|_| {
                AppError::Validation("Pemeriksaan keutuhan data backup gagal.".to_string())
            })?;
        if !result.eq_ignore_ascii_case("ok") {
            return Err(AppError::Validation(
                "Data di dalam arsip backup rusak dan tidak dapat dipulihkan.".to_string(),
            ));
        }
        let has_migrations: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if has_migrations == 0 {
            return Err(AppError::Validation(
                "Arsip ini bukan backup data SakuToko yang valid.".to_string(),
            ));
        }
        let db_schema_ver: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if db_schema_ver > LATEST_SCHEMA_VERSION {
            return Err(AppError::Validation(
                "Arsip backup ini dibuat oleh versi SakuToko yang lebih baru. Perbarui aplikasi terlebih dahulu sebelum memulihkan."
                    .to_string(),
            ));
        }
        Ok(())
    })();

    let _ = fs::remove_file(&tmp_db);
    check_res?;
    Ok(manifest)
}

/// Memulihkan database dan folder media dari backup .zip secara aman:
/// 1. Verifikasi integritas penuh (SHA-256 + SQLite integrity_check)
/// 2. Buat snapshot pengaman `before_restore_*.zip`
/// 3. Restore atomic lewat SQLite Online Backup API & sync media
pub fn restore_backup(db: &Database, zip_path: &Path) -> AppResult<BackupManifest> {
    // 1. Verifikasi dulu sebelum menyentuh data aktif
    let manifest = verify_backup(zip_path)?;

    // 2. Snapshot pengaman sebelum restore
    let backups_dir = db.backups_dir();
    write_backup_with_prefix(
        db,
        &backups_dir,
        "before_restore",
        "Snapshot otomatis sebelum restore",
        false,
    )?;

    // 3. Ekstrak database.db & media/ ke staging sementara
    let tmp_db = make_temp_file_path("sakutoko_restore", "db");
    let stage_media = std::env::temp_dir().join(format!("sakutoko_media_stage_{}", Uuid::new_v4()));
    let extract_res = (|| -> AppResult<()> {
        let file = File::open(zip_path)?;
        let mut archive = ZipArchive::new(file)
            .map_err(|_| AppError::Validation("Gagal membuka arsip backup.".to_string()))?;

        let mut db_entry = archive.by_name("database.db").map_err(|_| {
            AppError::Validation(
                "Data utama toko tidak ditemukan di dalam arsip backup.".to_string(),
            )
        })?;
        let mut out = File::create(&tmp_db)?;
        copy_bounded(&mut db_entry, &mut out, MAX_BACKUP_DB_BYTES, "data toko")?;
        drop(out);
        drop(db_entry);

        // Hanya ekstrak berkas media yang tercantum & terverifikasi SHA-256 di manifest.files
        fs::create_dir_all(&stage_media)?;
        for rel_key in manifest.files.keys() {
            let norm = rel_key.replace('\\', "/");
            if let Some(rel_str) = norm.strip_prefix("media/") {
                let rel_clean = sanitize_zip_entry_path(rel_str)?;
                let mut entry = archive
                    .by_name(rel_key)
                    .map_err(|e| AppError::Io(e.to_string()))?;
                if entry.is_dir() {
                    continue;
                }
                let target = stage_media.join(rel_clean);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut f = File::create(&target)?;
                copy_bounded(&mut entry, &mut f, MAX_MEDIA_ENTRY_BYTES, rel_key)?;
            }
        }
        Ok(())
    })();

    if let Err(err) = extract_res {
        let _ = fs::remove_file(&tmp_db);
        let _ = fs::remove_dir_all(&stage_media);
        return Err(err);
    }

    // 4. Restore ke koneksi aktif memakai Online Backup API (aman untuk WAL & Windows lock)
    let restore_db_res = db.with_conn_mut(|dst_conn| {
        let src_conn = Connection::open_with_flags(&tmp_db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        {
            let backup = Backup::new(&src_conn, dst_conn).map_err(|_| {
                AppError::Database("Gagal memulai pemulihan data toko.".to_string())
            })?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|_| {
                    AppError::Database(
                        "Pemulihan data toko gagal. Data sebelumnya tetap aman.".to_string(),
                    )
                })?;
        }
        run_migrations(dst_conn)?;
        let _ = dst_conn.execute_batch(
            "PRAGMA foreign_keys = ON; ANALYZE; PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);",
        );
        Ok(())
    });

    let _ = fs::remove_file(&tmp_db);
    if let Err(err) = restore_db_res {
        let _ = fs::remove_dir_all(&stage_media);
        return Err(err);
    }

    // 5. Ganti folder media secara aman
    let media_dir = db.media_dir();
    fs::create_dir_all(&media_dir)?;
    for sub in ["products", "store", "qris"] {
        let target_sub = media_dir.join(sub);
        if target_sub.exists() {
            let _ = fs::remove_dir_all(&target_sub);
        }
        fs::create_dir_all(&target_sub)?;
    }
    for entry in WalkDir::new(&stage_media) {
        let entry = entry.map_err(|e| AppError::Io(e.to_string()))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(&stage_media) else {
            continue;
        };
        let dst = media_dir.join(rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(entry.path(), &dst)?;
    }
    let _ = fs::remove_dir_all(&stage_media);

    Ok(manifest)
}

/// Menyimpan berkas backup `.zip` unggahan (mis. dari flashdisk) ke folder `backups/` secara aman,
/// memverifikasi magic bytes ZIP & integritas arsip, lalu memulihkan database dan media.
pub fn save_and_restore_uploaded_backup(db: &Database, bytes: &[u8]) -> AppResult<BackupManifest> {
    if bytes.is_empty() {
        return Err(AppError::Validation(
            "Berkas backup yang diunggah kosong.".to_string(),
        ));
    }
    if bytes.len() > MAX_UPLOAD_BACKUP_BYTES {
        return Err(AppError::Validation(
            "Ukuran berkas backup melebihi batas maksimal 100 MB.".to_string(),
        ));
    }
    if bytes.len() < 4 || &bytes[0..4] != b"PK\x03\x04" {
        return Err(AppError::Validation(
            "Format berkas tidak valid. Unggah arsip backup SakuToko berekstensi .zip.".to_string(),
        ));
    }

    let backups_dir = db.backups_dir();
    fs::create_dir_all(&backups_dir)?;
    let dest_path = unique_backup_path(&backups_dir, "sakutoko_upload");
    let tmp_path = dest_path.with_extension("zip.tmp");

    let write_res = (|| -> AppResult<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = verify_backup(&tmp_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    fs::rename(&tmp_path, &dest_path)?;

    match restore_backup(db, &dest_path) {
        Ok(manifest) => Ok(manifest),
        Err(err) => {
            let _ = fs::remove_file(&dest_path);
            Err(err)
        }
    }
}

/// Menampilkan daftar arsip backup `.zip` di folder `<data_dir>/backups/` (terbaru di atas).
pub fn list_backups(data_dir: &Path) -> AppResult<Vec<BackupInfo>> {
    let dir = data_dir.join("backups");
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !file_name.to_lowercase().ends_with(".zip") {
            continue;
        }
        let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let (created_at, note) =
            read_manifest_meta(&path).unwrap_or_else(|| (String::new(), String::new()));
        let sha256 = sha256_file(&path).ok();
        let is_auto =
            file_name.starts_with("sakutoko_auto_") || file_name.starts_with("tokoloka_auto_");

        items.push(BackupInfo {
            file_name,
            file_path: path.to_string_lossy().to_string(),
            size_bytes,
            created_at,
            note,
            is_auto,
            sha256,
        });
    }

    items.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    Ok(items)
}

fn read_manifest_meta(zip_path: &Path) -> Option<(String, String)> {
    let file = File::open(zip_path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;
    let mut mf = archive.by_name("manifest.json").ok()?;
    let mut buf = Vec::new();
    mf.read_to_end(&mut buf).ok()?;
    let parsed: BackupManifest = serde_json::from_slice(&buf).ok()?;
    Some((parsed.created_at, parsed.note))
}

/// Ringkasan kesehatan jadwal backup lokal.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupHealth {
    pub latest_file_name: Option<String>,
    pub latest_created_at: Option<String>,
    pub age_hours: Option<f64>,
    pub total_backups: usize,
    pub total_bytes: u64,
    pub needs_backup: bool,
}

/// Memeriksa status kesehatan backup di `<data_dir>/backups/` (butuh backup bila kosong atau > 24 jam).
pub fn backup_health(data_dir: &Path) -> AppResult<BackupHealth> {
    let backups = list_backups(data_dir)?;
    let total_backups = backups.len();
    let total_bytes: u64 = backups.iter().map(|b| b.size_bytes).sum();

    let Some(latest) = backups.first() else {
        return Ok(BackupHealth {
            latest_file_name: None,
            latest_created_at: None,
            age_hours: None,
            total_backups: 0,
            total_bytes: 0,
            needs_backup: true,
        });
    };

    let parsed_dt: Option<DateTime<Utc>> = DateTime::parse_from_rfc3339(&latest.created_at)
        .ok()
        .map(|d| d.with_timezone(&Utc))
        .or_else(|| {
            fs::metadata(&latest.file_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(DateTime::<Utc>::from)
        });

    let age_hours = parsed_dt.map(|dt| {
        let secs = (Utc::now() - dt).num_seconds().max(0);
        ((secs as f64 / 3600.0) * 100.0).round() / 100.0
    });
    let latest_created_at = if !latest.created_at.is_empty() {
        Some(latest.created_at.clone())
    } else {
        parsed_dt.map(|d| d.format("%Y-%m-%dT%H:%M:%SZ").to_string())
    };
    let needs_backup = age_hours.map(|h| h >= 24.0).unwrap_or(true);

    Ok(BackupHealth {
        latest_file_name: Some(latest.file_name.clone()),
        latest_created_at,
        age_hours,
        total_backups,
        total_bytes,
        needs_backup,
    })
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn backup_verify_and_restore_roundtrip() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        // Seed data & sample media
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO categories (id, name) VALUES ('c1', 'Sembako')",
                [],
            )?;
            conn.execute(
                "INSERT INTO products (id, sku, name, category_id, base_unit, sell_price, stock_qty)
                 VALUES ('p1', 'SKU-1', 'Beras Awal', 'c1', 'Zak', 70000, 10)",
                [],
            )?;
            Ok(())
        })
        .expect("seed");
        let sample_media = db.media_dir().join("products").join("abc.webp");
        fs::create_dir_all(sample_media.parent().unwrap()).expect("mkdir");
        fs::write(&sample_media, b"fake-webp-bytes").expect("write media");

        // Create backup
        let info = create_backup(&db, None, "Backup sebelum perubahan", false).expect("backup");
        assert!(info.size_bytes > 0);
        assert!(info.sha256.is_some());
        let zip_path = PathBuf::from(&info.file_path);

        // Verify backup
        let manifest = verify_backup(&zip_path).expect("verify");
        assert_eq!(manifest.row_counts.get("products"), Some(&1));
        assert!(manifest.files.contains_key("database.db"));
        assert!(manifest.files.contains_key("media/products/abc.webp"));

        // Mutate live DB & delete media
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE products SET name = 'Beras Diubah', stock_qty = 0 WHERE id = 'p1'",
                [],
            )?;
            Ok(())
        })
        .expect("mutate");
        fs::remove_file(&sample_media).expect("rm media");

        // Restore backup
        let restored = restore_backup(&db, &zip_path).expect("restore");
        assert_eq!(restored.note, "Backup sebelum perubahan");

        let (name, qty): (String, f64) = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT name, stock_qty FROM products WHERE id = 'p1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(Into::into)
            })
            .expect("query restored");
        assert_eq!(name, "Beras Awal");
        assert!((qty - 10.0).abs() < 1e-6);
        assert!(sample_media.exists());

        // Safety snapshot before_restore_*.zip created
        let listed = list_backups(tmp.path()).expect("list");
        assert!(listed
            .iter()
            .any(|b| b.file_name.starts_with("before_restore_")));
    }

    #[test]
    fn verify_rejects_tampered_backup() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");
        let info = create_backup(&db, None, "Test", false).expect("backup");
        let bad_zip = tmp.path().join("bad.zip");
        fs::write(&bad_zip, b"corrupted zip bytes").expect("write bad");
        assert!(verify_backup(&bad_zip).is_err());

        // Valid zip exists in list
        let list = list_backups(tmp.path()).expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].file_name, info.file_name);
    }

    #[test]
    fn auto_backup_runs_once_per_day_and_rotates() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        // Seed 3 fake old auto backups
        for i in 1..=3 {
            let p = db
                .backups_dir()
                .join(format!("sakutoko_auto_2025010{i}_000000.zip"));
            fs::write(&p, b"old").expect("seed old");
        }

        let created = auto_backup_rotate(&db, 2).expect("auto 1");
        assert!(created.is_some());

        // Running again on same day returns None
        let skipped = auto_backup_rotate(&db, 2).expect("auto 2");
        assert!(skipped.is_none());

        let autos: Vec<_> = list_backups(tmp.path())
            .expect("list")
            .into_iter()
            .filter(|b| b.is_auto)
            .collect();
        assert_eq!(autos.len(), 2);
    }

    #[test]
    fn backup_health_reports_empty_fresh_and_stale() {
        let tmp = TempDir::new().expect("tempdir");
        let empty = backup_health(tmp.path()).expect("empty health");
        assert!(empty.needs_backup);
        assert_eq!(empty.total_backups, 0);
        assert!(empty.latest_file_name.is_none());

        let db = Database::open_at_dir(tmp.path()).expect("open db");
        let created = create_backup(&db, None, "Snapshot baru", false).expect("backup");
        let fresh = backup_health(tmp.path()).expect("fresh health");
        assert!(!fresh.needs_backup);
        assert_eq!(fresh.total_backups, 1);
        assert_eq!(fresh.total_bytes, created.size_bytes);
        assert_eq!(
            fresh.latest_file_name.as_deref(),
            Some(created.file_name.as_str())
        );
        assert!(fresh.age_hours.unwrap_or(99.0) < 1.0);

        // Stale zip (>24h ago in manifest.json)
        let stale_dir = TempDir::new().expect("stale dir");
        fs::create_dir_all(stale_dir.path().join("backups")).expect("mkdir");
        let stale_zip = stale_dir
            .path()
            .join("backups")
            .join("sakutoko_backup_old.zip");
        let f = File::create(&stale_zip).expect("create stale");
        let mut zw = ZipWriter::new(f);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("manifest.json", opts)
            .expect("start manifest");
        let old_manifest = BackupManifest {
            app_version: "0.1.0".to_string(),
            created_at: "2025-01-01T00:00:00Z".to_string(),
            note: "Lama".to_string(),
            schema_version: 3,
            row_counts: BTreeMap::new(),
            files: BTreeMap::new(),
        };
        zw.write_all(&serde_json::to_vec(&old_manifest).expect("json"))
            .expect("write");
        zw.finish().expect("finish");

        let stale = backup_health(stale_dir.path()).expect("stale health");
        assert!(stale.needs_backup);
        assert!(stale.age_hours.unwrap_or(0.0) > 24.0);
    }

    #[test]
    fn verify_rejects_future_schema_and_restore_ignores_unlisted_media() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        // 1. Future schema_version in manifest is rejected
        let future_zip = tmp.path().join("future_schema.zip");
        {
            let f = File::create(&future_zip).expect("create");
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zw.start_file("manifest.json", opts).expect("mf");
            let mut files = BTreeMap::new();
            files.insert("database.db".to_string(), "deadbeef".to_string());
            let mf = BackupManifest {
                app_version: "9.9.9".to_string(),
                created_at: now_iso(),
                note: "Future".to_string(),
                schema_version: LATEST_SCHEMA_VERSION + 5,
                row_counts: BTreeMap::new(),
                files,
            };
            zw.write_all(&serde_json::to_vec(&mf).expect("json"))
                .expect("write");
            zw.finish().expect("finish");
        }
        assert!(verify_backup(&future_zip).is_err());

        // 2. Unlisted media file appended to a valid backup zip is NOT restored
        let info = create_backup(&db, None, "Clean", false).expect("backup");
        let orig_zip = PathBuf::from(&info.file_path);
        let tampered_zip = tmp.path().join("with_unlisted_media.zip");
        {
            let src_f = File::open(&orig_zip).expect("open orig");
            let mut src = ZipArchive::new(src_f).expect("read orig");
            let dst_f = File::create(&tampered_zip).expect("create dst");
            let mut dst = ZipWriter::new(dst_f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for i in 0..src.len() {
                let mut entry = src.by_index(i).expect("entry");
                let name = entry.name().to_string();
                let mut buf = Vec::new();
                entry.read_to_end(&mut buf).expect("read");
                dst.start_file(name, opts).expect("start");
                dst.write_all(&buf).expect("write");
            }
            dst.start_file("media/products/sneaky_unverified.webp", opts)
                .expect("sneaky");
            dst.write_all(b"unverified-payload").expect("write sneaky");
            dst.finish().expect("finish");
        }

        restore_backup(&db, &tampered_zip).expect("restore succeeds");
        assert!(!db
            .media_dir()
            .join("products")
            .join("sneaky_unverified.webp")
            .exists());
    }

    #[test]
    fn save_and_restore_uploaded_backup_validates_and_restores() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO categories (id, name) VALUES ('c-up', 'UploadCat')",
                [],
            )?;
            Ok(())
        })
        .expect("seed");

        let info = create_backup(&db, None, "Snapshot USB", false).expect("backup");
        let zip_bytes = fs::read(&info.file_path).expect("read zip");

        // Reject empty and non-ZIP payloads without leaving files behind
        assert!(save_and_restore_uploaded_backup(&db, b"").is_err());
        assert!(save_and_restore_uploaded_backup(&db, b"not-a-zip").is_err());

        // Delete category then restore from uploaded bytes
        db.with_conn(|conn| {
            conn.execute("DELETE FROM categories WHERE id = 'c-up'", [])?;
            Ok(())
        })
        .expect("delete");

        let manifest = save_and_restore_uploaded_backup(&db, &zip_bytes).expect("upload restore");
        assert_eq!(manifest.note, "Snapshot USB");
        let restored_name: String = db
            .with_conn(|conn| {
                conn.query_row("SELECT name FROM categories WHERE id = 'c-up'", [], |r| {
                    r.get(0)
                })
                .map_err(Into::into)
            })
            .expect("restored row");
        assert_eq!(restored_name, "UploadCat");
        assert!(list_backups(tmp.path())
            .expect("list")
            .iter()
            .any(|b| b.file_name.starts_with("sakutoko_upload_")));
    }
}

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{Duration, Local, NaiveDate, Utc};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::Value;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{AuthContext, DbDiagnostics, DbTableCount, StorageStats};

pub const LATEST_SCHEMA_VERSION: i64 = 7;

const MIGRATIONS: &[(i64, &str, &str)] = &[
    (1, "001_init", include_str!("../migrations/001_init.sql")),
    (
        2,
        "002_fts_and_indexes",
        include_str!("../migrations/002_fts_and_indexes.sql"),
    ),
    (
        3,
        "003_wifi_and_extensions",
        include_str!("../migrations/003_wifi_and_extensions.sql"),
    ),
    (
        4,
        "004_rnd_phase2",
        include_str!("../migrations/004_rnd_phase2.sql"),
    ),
    (
        5,
        "005_performance_indexes",
        include_str!("../migrations/005_performance_indexes.sql"),
    ),
    (
        6,
        "006_payment_accounts_and_qris",
        include_str!("../migrations/006_payment_accounts_and_qris.sql"),
    ),
    (
        7,
        "007_qris_text_and_fixes",
        include_str!("../migrations/007_qris_text_and_fixes.sql"),
    ),
];

/// Lokasi direktori data SakuToko beserta status mode portabel.
#[derive(Debug, Clone)]
pub struct ResolvedDataDir {
    pub path: PathBuf,
    pub portable_mode: bool,
}

/// Hasil pembukaan database secara tangguh (auto-fallback & auto-recovery).
#[derive(Clone)]
pub struct DatabaseOpenOutcome {
    pub db: Database,
    pub notice: Option<String>,
    pub recovered_from_backup: bool,
    pub fallback_dir_used: bool,
}

/// Menentukan folder data secara otomatis:
/// 1. Override env `SAKUTOKO_DATA_DIR` (atau legacy `TOKOLOKA_DATA_DIR` untuk kompatibilitas).
/// 2. Mode Portable jika terdapat berkas `portable.flag` di samping binary `.exe`.
/// 3. Windows default: `%APPDATA%\SakuToko\` (auto-migrasi dari `%APPDATA%\TokoLoka\` bila ada).
/// 4. Linux/macOS default: `$XDG_DATA_HOME/sakutoko` atau `$HOME/.local/share/sakutoko`.
pub fn resolve_data_dir() -> AppResult<ResolvedDataDir> {
    if let Some(env_dir) =
        std::env::var_os("SAKUTOKO_DATA_DIR").or_else(|| std::env::var_os("TOKOLOKA_DATA_DIR"))
    {
        let p = PathBuf::from(env_dir);
        if !p.as_os_str().is_empty() {
            return Ok(ResolvedDataDir {
                path: p,
                portable_mode: false,
            });
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let flag = exe_dir.join("portable.flag");
            if flag.exists() {
                return Ok(ResolvedDataDir {
                    path: exe_dir.join("data"),
                    portable_mode: true,
                });
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let base = PathBuf::from(appdata);
            let target = base.join("SakuToko");
            let legacy = base.join("TokoLoka");
            if !target.exists() && legacy.exists() {
                let _ = fs::rename(&legacy, &target);
            }
            return Ok(ResolvedDataDir {
                path: if target.exists() || !legacy.exists() {
                    target
                } else {
                    legacy
                },
                portable_mode: false,
            });
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            let p = PathBuf::from(xdg);
            if !p.as_os_str().is_empty() {
                let target = p.join("sakutoko");
                let legacy = p.join("tokoloka");
                if !target.exists() && legacy.exists() {
                    let _ = fs::rename(&legacy, &target);
                }
                return Ok(ResolvedDataDir {
                    path: if target.exists() || !legacy.exists() {
                        target
                    } else {
                        legacy
                    },
                    portable_mode: false,
                });
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let share = PathBuf::from(home).join(".local").join("share");
            let target = share.join("sakutoko");
            let legacy = share.join("tokoloka");
            if !target.exists() && legacy.exists() {
                let _ = fs::rename(&legacy, &target);
            }
            return Ok(ResolvedDataDir {
                path: if target.exists() || !legacy.exists() {
                    target
                } else {
                    legacy
                },
                portable_mode: false,
            });
        }
    }

    Ok(ResolvedDataDir {
        path: PathBuf::from("data"),
        portable_mode: true,
    })
}

/// Wrapper thread-safe SQLite database dengan WAL, auto-migrations, dan helper transaksi.
#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
    data_dir: PathBuf,
    db_path: PathBuf,
    portable_mode: bool,
}

impl Database {
    pub fn open_default() -> AppResult<Self> {
        let resolved = resolve_data_dir()?;
        Self::open_internal(&resolved.path, resolved.portable_mode)
    }

    /// Membuka database secara tangguh agar aplikasi desktop selalu dapat dibuka:
    /// 1. Jika folder target read-only / tidak dapat ditulis (mis. flashdisk terkunci / Program Files),
    ///    otomatis fallback ke folder lokal pengguna (%LOCALAPPDATA%\SakuToko-Recovery atau temp).
    /// 2. Jika berkas SQLite korup akibat mati lampu, karantina berkas lama (.corrupt.<ts>),
    ///    coba pulihkan otomatis dari backup terverifikasi terbaru, atau buat DB baru yang bersih.
    pub fn open_resilient() -> AppResult<DatabaseOpenOutcome> {
        let resolved = resolve_data_dir()?;
        Self::open_resilient_at(&resolved.path, resolved.portable_mode)
    }

    pub fn open_resilient_at(
        preferred_dir: &Path,
        preferred_portable: bool,
    ) -> AppResult<DatabaseOpenOutcome> {
        let mut dir = preferred_dir.to_path_buf();
        let mut portable_mode = preferred_portable;
        let mut fallback_dir_used = false;
        let mut notices: Vec<String> = Vec::new();

        if probe_writable_dir(&dir).is_err() {
            let fallback = resolve_fallback_data_dir();
            if probe_writable_dir(&fallback).is_ok() {
                notices.push(
                    "Folder penyimpanan utama belum bisa ditulis saat ini. Data toko dialihkan sementara ke folder cadangan agar aplikasi tetap bisa dipakai."
                        .to_string(),
                );
                dir = fallback;
                portable_mode = false;
                fallback_dir_used = true;
            }
        }

        match Self::open_internal(&dir, portable_mode) {
            Ok(db) => {
                // Verifikasi cepat struktur dasar bila berkas sudah ada
                if let Err(err) = db.quick_check() {
                    if is_sqlite_corruption_error(&err) {
                        drop(db);
                        return Self::recover_corrupt_db(
                            &dir,
                            portable_mode,
                            fallback_dir_used,
                            notices,
                        );
                    }
                }
                Ok(DatabaseOpenOutcome {
                    db,
                    notice: if notices.is_empty() {
                        None
                    } else {
                        Some(notices.join(" "))
                    },
                    recovered_from_backup: false,
                    fallback_dir_used,
                })
            }
            Err(err) if is_sqlite_corruption_error(&err) => {
                Self::recover_corrupt_db(&dir, portable_mode, fallback_dir_used, notices)
            }
            Err(err) => {
                // Upaya terakhir jika folder awal bermasalah saat membuka penyimpanan (mis. file lock/izin)
                if !fallback_dir_used {
                    let fallback = resolve_fallback_data_dir();
                    if probe_writable_dir(&fallback).is_ok() {
                        if let Ok(db) = Self::open_internal(&fallback, false) {
                            notices.push(
                                "Folder penyimpanan sebelumnya sedang tidak bisa diakses. Aplikasi tetap dibuka menggunakan folder cadangan agar toko tetap berjalan."
                                    .to_string(),
                            );
                            return Ok(DatabaseOpenOutcome {
                                db,
                                notice: Some(notices.join(" ")),
                                recovered_from_backup: false,
                                fallback_dir_used: true,
                            });
                        }
                    }
                }
                Err(err)
            }
        }
    }

    fn recover_corrupt_db(
        dir: &Path,
        portable_mode: bool,
        fallback_dir_used: bool,
        mut notices: Vec<String>,
    ) -> AppResult<DatabaseOpenOutcome> {
        let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
        let db_path = dir.join("sakutoko.db");
        let quarantine_name = format!("sakutoko.db.corrupt.{stamp}");
        if db_path.exists() {
            let _ = fs::rename(&db_path, dir.join(&quarantine_name));
        }
        for suffix in ["-wal", "-shm"] {
            let side = dir.join(format!("sakutoko.db{suffix}"));
            if side.exists() {
                let _ = fs::rename(
                    &side,
                    dir.join(format!("sakutoko.db{suffix}.corrupt.{stamp}")),
                );
            }
        }

        // Coba pulihkan otomatis dari backup terverifikasi terbaru di folder backups/
        let mut restored_name: Option<String> = None;
        if let Ok(backups) = crate::backup::list_backups(dir) {
            for info in backups {
                let zip_path = PathBuf::from(&info.file_path);
                if crate::backup::verify_backup(&zip_path).is_ok()
                    && extract_db_from_backup_zip(&zip_path, &db_path).is_ok()
                {
                    restored_name = Some(info.file_name);
                    break;
                }
            }
        }

        let db = Self::open_internal(dir, portable_mode)?;
        if let Some(backup_file) = restored_name {
            notices.push(format!(
                "Data toko sebelumnya sempat mengalami gangguan, sudah diamankan otomatis, dan dipulihkan dari backup terbaru ({backup_file})."
            ));
            Ok(DatabaseOpenOutcome {
                db,
                notice: Some(notices.join(" ")),
                recovered_from_backup: true,
                fallback_dir_used,
            })
        } else {
            notices.push(
                "Data toko sebelumnya sempat mengalami gangguan dan sudah diamankan otomatis. Data baru yang bersih telah disiapkan; Anda dapat memulihkan arsip backup dari menu Pengaturan."
                    .to_string(),
            );
            Ok(DatabaseOpenOutcome {
                db,
                notice: Some(notices.join(" ")),
                recovered_from_backup: false,
                fallback_dir_used,
            })
        }
    }

    pub fn quick_check(&self) -> AppResult<String> {
        self.with_conn(|conn| {
            let result: String = conn.query_row("PRAGMA quick_check(1);", [], |row| row.get(0))?;
            if result.eq_ignore_ascii_case("ok") {
                Ok(result)
            } else {
                Err(AppError::Database(format!(
                    "database disk image is malformed: {result}"
                )))
            }
        })
    }

    pub fn open_at_dir(data_dir: impl AsRef<Path>) -> AppResult<Self> {
        let dir = data_dir.as_ref();
        let portable_flag = dir
            .parent()
            .map(|p| p.join("portable.flag").exists())
            .unwrap_or(false)
            || dir.join("portable.flag").exists();
        Self::open_internal(dir, portable_flag)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        apply_pragmas(&conn, true)?;
        run_migrations(&conn)?;
        let temp_dir = std::env::temp_dir().join(format!("sakutoko-mem-{}", Uuid::new_v4()));
        fs::create_dir_all(temp_dir.join("media").join("products"))?;
        fs::create_dir_all(temp_dir.join("media").join("store"))?;
        fs::create_dir_all(temp_dir.join("media").join("qris"))?;
        fs::create_dir_all(temp_dir.join("backups"))?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: temp_dir.clone(),
            db_path: temp_dir.join(":memory:"),
            portable_mode: false,
        })
    }

    fn open_internal(data_dir: &Path, portable_mode: bool) -> AppResult<Self> {
        fs::create_dir_all(data_dir)?;
        fs::create_dir_all(data_dir.join("media").join("products"))?;
        fs::create_dir_all(data_dir.join("media").join("store"))?;
        fs::create_dir_all(data_dir.join("media").join("qris"))?;
        fs::create_dir_all(data_dir.join("backups"))?;

        let db_path = data_dir.join("sakutoko.db");
        let legacy_db = data_dir.join("tokoloka.db");
        if !db_path.exists() && legacy_db.exists() && fs::rename(&legacy_db, &db_path).is_ok() {
            for suffix in ["-wal", "-shm"] {
                let old_side = data_dir.join(format!("tokoloka.db{suffix}"));
                let new_side = data_dir.join(format!("sakutoko.db{suffix}"));
                if old_side.exists() && !new_side.exists() {
                    let _ = fs::rename(&old_side, &new_side);
                }
            }
        }
        let active_db_path = if db_path.exists() || !legacy_db.exists() {
            db_path
        } else {
            legacy_db
        };
        let conn = Connection::open(&active_db_path)?;
        apply_pragmas(&conn, false)?;
        run_migrations(&conn)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: data_dir.to_path_buf(),
            db_path: active_db_path,
            portable_mode,
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn media_dir(&self) -> PathBuf {
        self.data_dir.join("media")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }

    pub fn is_portable(&self) -> bool {
        self.portable_mode
    }

    pub fn with_conn<F, R>(&self, f: F) -> AppResult<R>
    where
        F: FnOnce(&Connection) -> AppResult<R>,
    {
        let guard = self.conn.lock();
        f(&guard)
    }

    pub fn with_conn_mut<F, R>(&self, f: F) -> AppResult<R>
    where
        F: FnOnce(&mut Connection) -> AppResult<R>,
    {
        let mut guard = self.conn.lock();
        f(&mut guard)
    }

    pub fn with_tx<F, R>(&self, f: F) -> AppResult<R>
    where
        F: FnOnce(&Transaction<'_>) -> AppResult<R>,
    {
        let mut guard = self.conn.lock();
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    pub fn schema_version(&self) -> AppResult<i64> {
        self.with_conn(|conn| {
            let v: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            Ok(v)
        })
    }

    pub fn wal_checkpoint(&self) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
            Ok(())
        })
    }

    pub fn integrity_check(&self) -> AppResult<String> {
        self.with_conn(|conn| {
            let result: String = conn.query_row("PRAGMA integrity_check;", [], |row| row.get(0))?;
            if result.eq_ignore_ascii_case("ok") {
                Ok(result)
            } else {
                Err(AppError::Database(
                    "Pemeriksaan keutuhan data toko menemukan masalah.".to_string(),
                ))
            }
        })
    }

    pub fn storage_stats(&self) -> AppResult<StorageStats> {
        let db_bytes = file_len_or_zero(&self.db_path);
        let wal_path = PathBuf::from(format!("{}-wal", self.db_path.display()));
        let wal_bytes = file_len_or_zero(&wal_path);
        let (media_files, media_bytes) = dir_stats(&self.media_dir());
        let (backup_files, backup_bytes) = dir_stats(&self.backups_dir());

        Ok(StorageStats {
            db_bytes,
            wal_bytes,
            media_files,
            media_bytes,
            backup_files,
            backup_bytes,
            data_dir: self.data_dir.to_string_lossy().to_string(),
            portable_mode: self.portable_mode,
        })
    }

    /// Membaca nilai kv dari tabel `app_kv`.
    pub fn get_kv(&self, key: &str) -> AppResult<Option<String>> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT value FROM app_kv WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(Into::into)
        })
    }

    /// Menyimpan nilai kv ke tabel `app_kv`.
    pub fn set_kv(&self, key: &str, value: &str) -> AppResult<()> {
        let now = now_iso();
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO app_kv (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, value, now],
            )?;
            Ok(())
        })
    }
}

pub fn apply_pragmas(conn: &Connection, in_memory: bool) -> AppResult<()> {
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    if in_memory {
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -32000;",
        )?;
    } else {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA cache_size = -32000;
             PRAGMA temp_store = MEMORY;
             PRAGMA wal_autocheckpoint = 1000;
             PRAGMA mmap_size = 67108864;",
        )?;
    }
    Ok(())
}

pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );",
    )?;

    let mut ran_any = false;
    for (version, name, sql) in MIGRATIONS {
        let applied: Option<i64> = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = ?1",
                params![version],
                |row| row.get(0),
            )
            .optional()?;
        if applied.is_some() {
            continue;
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql).map_err(|e| {
            AppError::Database(format!("Gagal menjalankan migrasi {version} ({name}): {e}"))
        })?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
            params![version, name, now_iso()],
        )?;
        tx.commit()?;
        ran_any = true;
    }

    if ran_any {
        let _ = conn.execute_batch("PRAGMA optimize;");
    }

    Ok(())
}

pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}

pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn today_ymd() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn today_compact() -> String {
    Local::now().format("%Y%m%d").to_string()
}

/// Menghasilkan batas atas eksklusif untuk filter rentang tanggal berbasis timestamp ISO-8601
/// agar SQLite dapat memanfaatkan index range scan (`col >= ?1 AND col < ?2`) tanpa `substr()`.
pub fn date_range_upper_exclusive(ymd: &str) -> String {
    let trimmed = ymd.trim();
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(next) = date.checked_add_signed(Duration::days(1)) {
            return next.format("%Y-%m-%d").to_string();
        }
    }
    format!("{trimmed}~")
}

/// Menghasilkan nomor dokumen berurutan atomik harian, mis. `INV-20261231-0001`.
pub fn next_doc_no(conn: &Connection, prefix: &str) -> AppResult<String> {
    let clean_prefix = prefix.trim().trim_end_matches('-');
    let safe_prefix = if clean_prefix.is_empty() {
        "DOC"
    } else {
        clean_prefix
    };
    let date_part = today_compact();
    let seq_key = format!("{safe_prefix}-{date_part}");

    conn.execute(
        "INSERT INTO doc_sequences (seq_key, last_val) VALUES (?1, 1)
         ON CONFLICT(seq_key) DO UPDATE SET last_val = last_val + 1",
        params![seq_key],
    )?;

    let val: i64 = conn.query_row(
        "SELECT last_val FROM doc_sequences WHERE seq_key = ?1",
        params![seq_key],
        |row| row.get(0),
    )?;

    Ok(format!("{safe_prefix}-{date_part}-{val:04}"))
}

/// Menulis entri audit log yang bersifat permanen (append-only).
pub fn write_audit(
    conn: &Connection,
    actor: &AuthContext,
    action: &str,
    entity_type: &str,
    entity_id: Option<&str>,
    summary: &str,
    details: Option<&Value>,
) -> AppResult<()> {
    let details_json = details.map(serde_json::to_string).transpose()?;
    conn.execute(
        "INSERT INTO audit_logs (user_id, username, user_role, action, entity_type, entity_id, summary, details_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            actor.user_id,
            actor.username,
            actor.role.as_str(),
            action,
            entity_type,
            entity_id,
            summary,
            details_json,
            now_iso()
        ],
    )?;
    Ok(())
}

/// Mencatat perubahan stok ke tabel `stock_movements` (immutable ledger).
#[allow(clippy::too_many_arguments)]
pub fn record_stock_movement(
    conn: &Connection,
    product_id: &str,
    movement_type: &str,
    qty_before: f64,
    qty_delta: f64,
    qty_after: f64,
    unit_cost: i64,
    reference_type: Option<&str>,
    reference_id: Option<&str>,
    reference_no: Option<&str>,
    notes: &str,
    actor: &AuthContext,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO stock_movements (
            product_id, movement_type, qty_before, qty_delta, qty_after,
            unit_cost, reference_type, reference_id, reference_no, notes,
            user_id, user_name, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            product_id,
            movement_type,
            round_qty(qty_before),
            round_qty(qty_delta),
            round_qty(qty_after),
            unit_cost.max(0),
            reference_type,
            reference_id,
            reference_no,
            notes,
            actor.user_id,
            actor.full_name,
            now_iso(),
        ],
    )?;
    Ok(())
}

/// Membulatkan kuantitas ke 4 angka desimal untuk mencegah derau floating-point (0.30000000004).
pub fn round_qty(q: f64) -> f64 {
    (q * 10_000.0).round() / 10_000.0
}

/// Menjalankan optimasi database lengkap (`PRAGMA optimize`, `ANALYZE`,
/// `wal_checkpoint(TRUNCATE)`, `VACUUM`, `integrity_check`) serta diagnostik kesehatan.
pub fn optimize_database(db: &Database) -> AppResult<DbDiagnostics> {
    let wal_path = PathBuf::from(format!("{}-wal", db.db_path().display()));
    let is_file_db = db.db_path().file_name().is_some_and(|n| n != ":memory:");
    let size_before_bytes = if is_file_db {
        file_len_or_zero(db.db_path()) + file_len_or_zero(&wal_path)
    } else {
        0
    };

    let (
        journal_mode,
        schema_version,
        integrity_status,
        freelist_before,
        freelist_after,
        page_size,
        page_count,
        index_count,
        table_counts,
    ) = db.with_conn(|conn| {
        let freelist_before: i64 = conn.query_row("PRAGMA freelist_count;", [], |r| r.get(0))?;
        let journal_mode: String = conn.query_row("PRAGMA journal_mode;", [], |r| r.get(0))?;
        let schema_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        // Merge FTS5 segments before compacting database pages
        let _ = conn.execute(
            "INSERT INTO products_fts(products_fts) VALUES('optimize')",
            [],
        );
        conn.execute_batch("PRAGMA optimize; ANALYZE;")?;
        if is_file_db {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
        }
        conn.execute_batch("VACUUM;")?;
        conn.execute_batch("ANALYZE; PRAGMA optimize;")?;
        if is_file_db {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
        }

        let integrity_status: String =
            conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
        let freelist_after: i64 = conn.query_row("PRAGMA freelist_count;", [], |r| r.get(0))?;
        let page_size: i64 = conn.query_row("PRAGMA page_size;", [], |r| r.get(0))?;
        let page_count: i64 = conn.query_row("PRAGMA page_count;", [], |r| r.get(0))?;
        let index_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'",
            [],
            |r| r.get(0),
        )?;

        const KEY_TABLES: &[&str] = &[
            "store_profile",
            "store_bank_accounts",
            "users",
            "categories",
            "suppliers",
            "customers",
            "products",
            "product_bundles",
            "sales",
            "sale_items",
            "purchases",
            "stock_movements",
            "stock_opnames",
            "point_transactions",
            "cash_entries",
            "debt_payments",
            "audit_logs",
            "paired_devices",
        ];
        let mut counts = Vec::with_capacity(KEY_TABLES.len());
        for table in KEY_TABLES {
            let rows: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap_or(0);
            counts.push(DbTableCount {
                table: (*table).to_string(),
                rows,
            });
        }

        Ok((
            journal_mode,
            schema_version,
            integrity_status,
            freelist_before,
            freelist_after,
            page_size,
            page_count,
            index_count,
            counts,
        ))
    })?;

    let size_after_bytes = if is_file_db {
        file_len_or_zero(db.db_path()) + file_len_or_zero(&wal_path)
    } else {
        (page_size.max(0) as u64) * (page_count.max(0) as u64)
    };

    Ok(DbDiagnostics {
        db_path: db.db_path().to_string_lossy().to_string(),
        journal_mode,
        schema_version,
        integrity_status,
        size_before_bytes,
        size_after_bytes,
        freelist_before,
        freelist_after,
        page_size,
        page_count,
        index_count,
        table_counts,
        optimized_at: now_iso(),
    })
}

fn file_len_or_zero(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn dir_stats(root: &Path) -> (usize, u64) {
    if !root.exists() {
        return (0, 0);
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    for entry in walkdir::WalkDir::new(root)
        .into_iter()
        .filter_map(Result::ok)
    {
        if entry.file_type().is_file() {
            files += 1;
            if let Ok(meta) = entry.metadata() {
                bytes += meta.len();
            }
        }
    }
    (files, bytes)
}

fn probe_writable_dir(dir: &Path) -> AppResult<()> {
    fs::create_dir_all(dir)?;
    let probe = dir.join(format!(".sakutoko_write_probe_{}", Uuid::new_v4()));
    fs::write(&probe, b"ok")?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

fn resolve_fallback_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(local_app).join("SakuToko-Recovery");
        }
    }
    std::env::temp_dir().join("SakuToko-Recovery")
}

fn is_sqlite_corruption_error(err: &AppError) -> bool {
    let msg = err.to_string().to_ascii_lowercase();
    msg.contains("malformed")
        || msg.contains("not a database")
        || msg.contains("corrupt")
        || msg.contains("sqlite_notadb")
        || msg.contains("sqlite_corrupt")
}

fn extract_db_from_backup_zip(zip_path: &Path, target_db: &Path) -> AppResult<()> {
    let file = fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| AppError::Io("Gagal membaca arsip backup.".to_string()))?;
    let entry_name = ["database.db", "sakutoko.db", "tokoloka.db"]
        .into_iter()
        .find(|name| archive.by_name(name).is_ok())
        .ok_or_else(|| {
            AppError::Io("Data utama toko tidak ditemukan di dalam arsip backup.".to_string())
        })?;
    let mut entry = archive
        .by_name(entry_name)
        .map_err(|_| AppError::Io("Gagal membaca data toko dari arsip backup.".to_string()))?;
    let mut out = fs::File::create(target_db)?;
    std::io::copy(&mut entry, &mut out)?;
    Ok(())
}

#[cfg(test)]
mod resilience_tests {
    use super::*;

    #[test]
    fn open_resilient_quarantines_corrupt_db_and_recovers() {
        let dir = std::env::temp_dir().join(format!("sakutoko-corrupt-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db_file = dir.join("sakutoko.db");
        fs::write(&db_file, b"NOT_A_VALID_SQLITE_FILE_CORRUPTED_BYTES").unwrap();

        let outcome = Database::open_resilient_at(&dir, false).expect("harus tetap terbuka");
        assert!(outcome.notice.is_some());
        assert_eq!(outcome.db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);

        let has_quarantine = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().contains("corrupt"));
        assert!(has_quarantine);

        let _ = fs::remove_dir_all(&dir);
    }
}

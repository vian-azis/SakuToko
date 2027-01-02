use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};

use image::imageops::FilterType;
use image::{ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::MediaSaveResult;

const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
const PRODUCT_MAIN_MAX: u32 = 600;
const PRODUCT_THUMB_MAX: u32 = 240;
const LOGO_MAX: u32 = 400;
const QRIS_MAX: u32 = 1200;
const MAX_IMAGE_DIM: u32 = 8192;
const MAX_DECODE_BYTES: u64 = 128 * 1024 * 1024;

fn detect_image_format(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(ImageFormat::Jpeg);
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(ImageFormat::Png);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(ImageFormat::WebP);
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(ImageFormat::Gif);
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some(ImageFormat::Bmp);
    }
    None
}

fn decode_validated_image(bytes: &[u8]) -> AppResult<image::DynamicImage> {
    if bytes.is_empty() {
        return Err(AppError::Validation("Berkas gambar kosong.".to_string()));
    }
    if bytes.len() > MAX_UPLOAD_BYTES {
        return Err(AppError::Validation(
            "Ukuran gambar melebihi batas maksimal 10 MB.".to_string(),
        ));
    }
    let format = detect_image_format(bytes).ok_or_else(|| {
        AppError::Validation(
            "Format gambar tidak didukung. Gunakan JPEG, PNG, WebP, GIF, atau BMP yang valid."
                .to_string(),
        )
    })?;

    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIM);
    limits.max_image_height = Some(MAX_IMAGE_DIM);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);

    reader
        .decode()
        .map_err(|e| AppError::Validation(format!("Gambar rusak atau tidak dapat diproses: {e}")))
}

fn resize_down(img: &image::DynamicImage, max_dim: u32) -> image::DynamicImage {
    if img.width() <= max_dim && img.height() <= max_dim {
        img.clone()
    } else {
        img.resize(max_dim, max_dim, FilterType::Lanczos3)
    }
}

fn encode_webp(img: &image::DynamicImage) -> AppResult<Vec<u8>> {
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::WebP)
        .map_err(|e| AppError::Internal(format!("Gagal mengonversi gambar ke WebP: {e}")))?;
    Ok(buf.into_inner())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn atomic_write(target: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = target.with_extension(format!("webp.{}.tmp", Uuid::new_v4()));
    if let Err(err) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    if let Err(err) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

/// Menyimpan foto produk: validasi magic byte (<=10MB), auto-resize max 600x600 & thumb 240x240,
/// encode ke WebP, deduplikasi content-addressed via SHA-256.
pub fn save_product_image(data_dir: &Path, bytes: &[u8]) -> AppResult<MediaSaveResult> {
    let original_bytes = bytes.len();
    let decoded = decode_validated_image(bytes)?;
    let main_img = resize_down(&decoded, PRODUCT_MAIN_MAX);
    let thumb_img = resize_down(&decoded, PRODUCT_THUMB_MAX);

    let width = main_img.width();
    let height = main_img.height();

    let main_webp = encode_webp(&main_img)?;
    let thumb_webp = encode_webp(&thumb_img)?;
    let hash = sha256_hex(&main_webp);

    let products_dir = data_dir.join("media").join("products");
    fs::create_dir_all(&products_dir)?;

    let main_file = products_dir.join(format!("{hash}.webp"));
    let thumb_file = products_dir.join(format!("{hash}_thumb.webp"));

    let deduplicated = main_file.exists();
    if !deduplicated {
        atomic_write(&main_file, &main_webp)?;
    }
    if !thumb_file.exists() {
        atomic_write(&thumb_file, &thumb_webp)?;
    }

    let compressed_bytes = main_webp.len();
    let thumb_bytes = thumb_webp.len();
    let saved_percent = if original_bytes > 0 {
        let pct = (1.0 - (compressed_bytes as f64 / original_bytes as f64)) * 100.0;
        (pct * 100.0).round() / 100.0
    } else {
        0.0
    };

    Ok(MediaSaveResult {
        relative_path: format!("products/{hash}.webp"),
        thumb_path: Some(format!("products/{hash}_thumb.webp")),
        sha256: hash,
        original_bytes,
        compressed_bytes,
        thumb_bytes,
        saved_percent,
        width,
        height,
        deduplicated,
    })
}

/// Menyimpan logo toko: validasi magic byte (<=10MB), auto-resize max 400x400, encode WebP.
pub fn save_store_logo(data_dir: &Path, bytes: &[u8]) -> AppResult<MediaSaveResult> {
    let original_bytes = bytes.len();
    let decoded = decode_validated_image(bytes)?;
    let logo_img = resize_down(&decoded, LOGO_MAX);
    let width = logo_img.width();
    let height = logo_img.height();

    let webp = encode_webp(&logo_img)?;
    let hash = sha256_hex(&webp);

    let store_dir = data_dir.join("media").join("store");
    fs::create_dir_all(&store_dir)?;

    let target = store_dir.join(format!("{hash}.webp"));
    let deduplicated = target.exists();
    if !deduplicated {
        atomic_write(&target, &webp)?;
    }

    let compressed_bytes = webp.len();
    let saved_percent = if original_bytes > 0 {
        let pct = (1.0 - (compressed_bytes as f64 / original_bytes as f64)) * 100.0;
        (pct * 100.0).round() / 100.0
    } else {
        0.0
    };

    Ok(MediaSaveResult {
        relative_path: format!("store/{hash}.webp"),
        thumb_path: None,
        sha256: hash,
        original_bytes,
        compressed_bytes,
        thumb_bytes: 0,
        saved_percent,
        width,
        height,
        deduplicated,
    })
}

/// Menyimpan gambar QRIS toko: validasi magic byte (<=10MB), auto-resize max 1200x1200
/// agar QRIS tetap tajam dan mudah dipindai, encode WebP, deduplikasi SHA-256.
pub fn save_qris_image(data_dir: &Path, bytes: &[u8]) -> AppResult<MediaSaveResult> {
    let original_bytes = bytes.len();
    let decoded = decode_validated_image(bytes)?;
    let qris_img = resize_down(&decoded, QRIS_MAX);
    let width = qris_img.width();
    let height = qris_img.height();

    let webp = encode_webp(&qris_img)?;
    let hash = sha256_hex(&webp);

    let qris_dir = data_dir.join("media").join("qris");
    fs::create_dir_all(&qris_dir)?;

    let target = qris_dir.join(format!("{hash}.webp"));
    let deduplicated = target.exists();
    if !deduplicated {
        atomic_write(&target, &webp)?;
    }

    let compressed_bytes = webp.len();
    let saved_percent = if original_bytes > 0 {
        let pct = (1.0 - (compressed_bytes as f64 / original_bytes as f64)) * 100.0;
        (pct * 100.0).round() / 100.0
    } else {
        0.0
    };

    Ok(MediaSaveResult {
        relative_path: format!("qris/{hash}.webp"),
        thumb_path: None,
        sha256: hash,
        original_bytes,
        compressed_bytes,
        thumb_bytes: 0,
        saved_percent,
        width,
        height,
        deduplicated,
    })
}

fn normalize_rel_media_path(raw: &str) -> AppResult<PathBuf> {
    if raw.contains('\0') {
        return Err(AppError::BadRequest(
            "Lokasi berkas gambar tidak valid.".to_string(),
        ));
    }
    let slash_norm = raw.trim().replace('\\', "/");
    let stripped = slash_norm
        .strip_prefix("media/")
        .unwrap_or(&slash_norm)
        .trim_start_matches('/');
    if stripped.is_empty() {
        return Err(AppError::BadRequest(
            "Lokasi berkas gambar kosong.".to_string(),
        ));
    }

    let mut clean = PathBuf::new();
    for comp in Path::new(stripped).components() {
        match comp {
            Component::Normal(part) => clean.push(part),
            _ => {
                return Err(AppError::BadRequest(
                    "Lokasi berkas gambar tidak valid.".to_string(),
                ));
            }
        }
    }
    Ok(clean)
}

/// Membaca bytes gambar dari `data_dir/media/<relative_path>` dengan perlindungan path traversal.
pub fn read_media_bytes(data_dir: &Path, relative_path: &str) -> AppResult<Vec<u8>> {
    let media_root = data_dir.join("media");
    let rel = normalize_rel_media_path(relative_path)?;
    let candidate = media_root.join(&rel);

    if !candidate.exists() {
        return Err(AppError::NotFound(
            "Berkas media tidak ditemukan.".to_string(),
        ));
    }

    let canon_root = fs::canonicalize(&media_root)
        .map_err(|_| AppError::NotFound("Folder media tidak ditemukan.".to_string()))?;
    let canon_target = fs::canonicalize(&candidate)
        .map_err(|_| AppError::NotFound("Berkas media tidak ditemukan.".to_string()))?;

    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return Err(AppError::Forbidden(
            "Akses berkas media ditolak.".to_string(),
        ));
    }

    fs::read(&canon_target).map_err(Into::into)
}

/// Menghapus satu berkas media di dalam `data_dir/media/<relative_path>` secara aman
/// (terlindungi dari path traversal). Mengembalikan `true` jika berkas berhasil dihapus.
pub fn delete_media_file_if_safe(data_dir: &Path, relative_path: &str) -> bool {
    let media_root = data_dir.join("media");
    let Ok(rel) = normalize_rel_media_path(relative_path) else {
        return false;
    };
    let candidate = media_root.join(&rel);
    if !candidate.exists() {
        return false;
    }
    let Ok(canon_root) = fs::canonicalize(&media_root) else {
        return false;
    };
    let Ok(canon_target) = fs::canonicalize(&candidate) else {
        return false;
    };
    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return false;
    }
    fs::remove_file(&canon_target).is_ok()
}

/// Menghapus berkas gambar di `media/products`, `media/store`, dan `media/qris` yang sudah tidak direferensikan DB.
pub fn delete_orphan_media(db: &Database) -> AppResult<usize> {
    let referenced: HashSet<String> = db.with_conn(|conn| {
        let mut set = HashSet::new();
        let mut stmt = conn.prepare(
            "SELECT image_path, thumb_path FROM products
             WHERE image_path IS NOT NULL OR thumb_path IS NOT NULL",
        )?;
        let iter = stmt.query_map([], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
            ))
        })?;
        for row in iter {
            let (img, thumb) = row?;
            if let Some(p) = img {
                set.insert(canonical_key(&p));
            }
            if let Some(p) = thumb {
                set.insert(canonical_key(&p));
            }
        }
        let store_media: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT logo_path, qris_image_path FROM store_profile WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((None, None));
        if let Some(l) = store_media.0 {
            set.insert(canonical_key(&l));
        }
        if let Some(q) = store_media.1 {
            set.insert(canonical_key(&q));
        }
        Ok(set)
    })?;

    let media_dir = db.media_dir();
    let mut removed = 0usize;

    for sub in ["products", "store", "qris"] {
        let dir = media_dir.join(sub);
        if !dir.exists() {
            continue;
        }
        let entries = fs::read_dir(&dir)?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let rel_key = format!("{sub}/{file_name}");
            if !referenced.contains(&rel_key) && fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }

    Ok(removed)
}

fn canonical_key(raw: &str) -> String {
    let s = raw.trim().replace('\\', "/");
    s.strip_prefix("media/")
        .unwrap_or(&s)
        .trim_start_matches('/')
        .to_string()
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};
    use tempfile::TempDir;

    fn make_synthetic_png(width: u32, height: u32, seed: u8) -> Vec<u8> {
        let img = ImageBuffer::from_fn(width, height, |x, y| {
            Rgba([
                ((x * 3 + seed as u32) % 256) as u8,
                ((y * 5 + seed as u32) % 256) as u8,
                (((x + y) * 2) % 256) as u8,
                255,
            ])
        });
        let dyn_img = image::DynamicImage::ImageRgba8(img);
        let mut buf = Cursor::new(Vec::new());
        dyn_img
            .write_to(&mut buf, ImageFormat::Png)
            .expect("write png");
        buf.into_inner()
    }

    #[test]
    fn product_image_resizes_deduplicates_and_reads() {
        let tmp = TempDir::new().expect("tempdir");
        let png = make_synthetic_png(1200, 900, 10);

        let res1 = save_product_image(tmp.path(), &png).expect("save first");
        assert_eq!(res1.width, 600);
        assert_eq!(res1.height, 450);
        assert!(!res1.deduplicated);
        assert!(res1.relative_path.starts_with("products/"));
        assert!(res1.relative_path.ends_with(".webp"));
        assert!(res1.thumb_path.is_some());

        let main_bytes = read_media_bytes(tmp.path(), &res1.relative_path).expect("read main");
        assert_eq!(detect_image_format(&main_bytes), Some(ImageFormat::WebP));

        let thumb_bytes =
            read_media_bytes(tmp.path(), res1.thumb_path.as_deref().unwrap()).expect("read thumb");
        let thumb_dec = image::load_from_memory(&thumb_bytes).expect("decode thumb");
        assert_eq!(thumb_dec.width(), 240);
        assert_eq!(thumb_dec.height(), 180);

        // Upload ulang -> deduplicated
        let res2 = save_product_image(tmp.path(), &png).expect("save second");
        assert!(res2.deduplicated);
        assert_eq!(res1.sha256, res2.sha256);
    }

    #[test]
    fn rejects_invalid_magic_bytes_oversize_and_traversal() {
        let tmp = TempDir::new().expect("tempdir");
        let fake = b"not actually an image file";
        assert!(save_product_image(tmp.path(), fake).is_err());

        let huge = vec![0xFFu8; MAX_UPLOAD_BYTES + 1];
        assert!(save_product_image(tmp.path(), &huge).is_err());

        assert!(read_media_bytes(tmp.path(), "../../etc/passwd").is_err());
        assert!(read_media_bytes(tmp.path(), "/etc/passwd").is_err());
    }

    #[test]
    fn orphan_cleanup_preserves_referenced_and_removes_unused() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        let img_keep =
            save_product_image(tmp.path(), &make_synthetic_png(300, 300, 1)).expect("keep");
        let img_drop =
            save_product_image(tmp.path(), &make_synthetic_png(300, 300, 99)).expect("drop");
        let logo = save_store_logo(tmp.path(), &make_synthetic_png(500, 500, 42)).expect("logo");

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO products (id, sku, name, base_unit, sell_price, image_path, thumb_path)
                 VALUES ('p1', 'SKU1', 'Produk A', 'Pcs', 5000, ?1, ?2)",
                rusqlite::params![img_keep.relative_path, img_keep.thumb_path],
            )?;
            conn.execute(
                "UPDATE store_profile SET logo_path = ?1 WHERE id = 1",
                rusqlite::params![logo.relative_path],
            )?;
            Ok(())
        })
        .expect("seed db");

        let deleted = delete_orphan_media(&db).expect("delete orphans");
        assert_eq!(deleted, 2); // img_drop main + thumb
        assert!(read_media_bytes(tmp.path(), &img_keep.relative_path).is_ok());
        assert!(read_media_bytes(tmp.path(), &logo.relative_path).is_ok());
        assert!(read_media_bytes(tmp.path(), &img_drop.relative_path).is_err());
    }

    #[test]
    fn qris_image_resizes_to_1200_deduplicates_and_survives_orphan_cleanup() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open_at_dir(tmp.path()).expect("open db");

        let large_png = make_synthetic_png(2000, 1600, 7);
        let qris_active = save_qris_image(tmp.path(), &large_png).expect("save active qris");
        assert_eq!(qris_active.width, 1200);
        assert_eq!(qris_active.height, 960);
        assert!(!qris_active.deduplicated);
        assert!(qris_active.relative_path.starts_with("qris/"));
        assert!(qris_active.relative_path.ends_with(".webp"));
        assert!(qris_active.thumb_path.is_none());

        let qris_dup = save_qris_image(tmp.path(), &large_png).expect("save duplicate qris");
        assert!(qris_dup.deduplicated);
        assert_eq!(qris_active.sha256, qris_dup.sha256);

        let qris_unused =
            save_qris_image(tmp.path(), &make_synthetic_png(800, 800, 88)).expect("save unused");

        db.with_conn(|conn| {
            conn.execute(
                "UPDATE store_profile SET qris_image_path = ?1 WHERE id = 1",
                rusqlite::params![qris_active.relative_path],
            )?;
            Ok(())
        })
        .expect("set qris_image_path");

        let deleted = delete_orphan_media(&db).expect("delete orphans");
        assert_eq!(deleted, 1); // only qris_unused removed
        assert!(read_media_bytes(tmp.path(), &qris_active.relative_path).is_ok());
        assert!(read_media_bytes(tmp.path(), &qris_unused.relative_path).is_err());
    }
}

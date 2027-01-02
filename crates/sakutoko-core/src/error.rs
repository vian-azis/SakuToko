use serde::Serialize;
use thiserror::Error;

pub type AppResult<T> = Result<T, AppError>;

/// Error terstruktur aplikasi dengan pesan ramah Bahasa Indonesia.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    Validation(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("{0}")]
    Unauthorized(String),

    #[error("{0}")]
    Forbidden(String),

    #[error("{0}")]
    BadRequest(String),

    #[error("Kesalahan database: {0}")]
    Database(String),

    #[error("Kesalahan berkas/IO: {0}")]
    Io(String),

    #[error("Kesalahan format data: {0}")]
    Serialization(String),

    #[error("Kesalahan internal: {0}")]
    Internal(String),
}

impl AppError {
    /// Kode status HTTP yang sesuai untuk layer REST API.
    pub fn status_code(&self) -> u16 {
        match self {
            AppError::Validation(_) | AppError::BadRequest(_) => 400,
            AppError::Unauthorized(_) => 401,
            AppError::Forbidden(_) => 403,
            AppError::NotFound(_) => 404,
            AppError::Conflict(_) => 409,
            AppError::Database(_)
            | AppError::Io(_)
            | AppError::Serialization(_)
            | AppError::Internal(_) => 500,
        }
    }

    /// Kode error mesin singkat untuk frontend / logging.
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Validation(_) => "VALIDATION_ERROR",
            AppError::NotFound(_) => "NOT_FOUND",
            AppError::Conflict(_) => "CONFLICT",
            AppError::Unauthorized(_) => "UNAUTHORIZED",
            AppError::Forbidden(_) => "FORBIDDEN",
            AppError::BadRequest(_) => "BAD_REQUEST",
            AppError::Database(_) => "DATABASE_ERROR",
            AppError::Io(_) => "IO_ERROR",
            AppError::Serialization(_) => "SERIALIZATION_ERROR",
            AppError::Internal(_) => "INTERNAL_ERROR",
        }
    }

    pub fn to_payload(&self) -> ErrorPayload {
        ErrorPayload {
            code: self.code().to_string(),
            message: self.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorPayload {
    pub code: String,
    pub message: String,
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        match &err {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("Data yang diminta tidak ditemukan.".to_string())
            }
            rusqlite::Error::SqliteFailure(sqlite_err, msg_opt) => {
                let detail = msg_opt.as_deref().unwrap_or("");
                match sqlite_err.code {
                    rusqlite::ErrorCode::ConstraintViolation => {
                        if detail.contains("UNIQUE") || detail.contains("unique") {
                            AppError::Conflict(
                                "Data sudah terdaftar. Pastikan kode barang, barcode, atau nama belum digunakan."
                                    .to_string(),
                            )
                        } else if detail.contains("FOREIGN KEY") {
                            AppError::Validation(
                                "Data tidak dapat diproses karena masih terkait dengan data lain."
                                    .to_string(),
                            )
                        } else {
                            AppError::Validation(
                                "Data tidak memenuhi aturan yang berlaku. Periksa kembali isian Anda."
                                    .to_string(),
                            )
                        }
                    }
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                        AppError::Conflict(
                            "Penyimpanan data sedang sibuk. Silakan coba beberapa saat lagi."
                                .to_string(),
                        )
                    }
                    _ => AppError::Database(err.to_string()),
                }
            }
            _ => AppError::Database(err.to_string()),
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::Serialization(err.to_string())
    }
}

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use sakutoko_core::error::AppError;
use serde::Serialize;

#[derive(Debug)]
pub enum ApiError {
    Core(AppError),
    TooManyRequests(String),
}

#[derive(Debug, Serialize)]
pub struct ApiErrorBody {
    pub code: String,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self::Core(AppError::BadRequest(msg.into()))
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self::Core(AppError::Unauthorized(msg.into()))
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self::Core(AppError::Forbidden(msg.into()))
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self::Core(AppError::NotFound(msg.into()))
    }

    pub fn too_many_requests(msg: impl Into<String>) -> Self {
        Self::TooManyRequests(msg.into())
    }
}

impl From<AppError> for ApiError {
    fn from(value: AppError) -> Self {
        Self::Core(value)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            ApiError::Core(err) => {
                let status = StatusCode::from_u16(err.status_code())
                    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                let payload = err.to_payload();
                (
                    status,
                    Json(ApiErrorBody {
                        code: payload.code,
                        message: payload.message,
                    }),
                )
                    .into_response()
            }
            ApiError::TooManyRequests(message) => (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ApiErrorBody {
                    code: "TOO_MANY_REQUESTS".to_string(),
                    message,
                }),
            )
                .into_response(),
        }
    }
}

/// Respons khusus HTTP 429 untuk proteksi brute-force kode pairing.
pub struct TooManyRequests(pub String);

impl IntoResponse for TooManyRequests {
    fn into_response(self) -> Response {
        ApiError::TooManyRequests(self.0).into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

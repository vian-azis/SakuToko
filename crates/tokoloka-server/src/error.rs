use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use tokoloka_core::error::AppError;

#[derive(Debug)]
pub struct ApiError(pub AppError);

#[derive(Debug, Serialize)]
pub struct ApiErrorBody {
    pub code: String,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self(AppError::BadRequest(msg.into()))
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self(AppError::Unauthorized(msg.into()))
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self(AppError::Forbidden(msg.into()))
    }

    pub fn too_many_requests(msg: impl Into<String>) -> Self {
        Self(AppError::Conflict(msg.into()))
    }
}

impl From<AppError> for ApiError {
    fn from(value: AppError) -> Self {
        Self(value)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status =
            StatusCode::from_u16(self.0.status_code()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let payload = self.0.to_payload();
        (
            status,
            Json(ApiErrorBody {
                code: payload.code,
                message: payload.message,
            }),
        )
            .into_response()
    }
}

/// Respons khusus HTTP 429 untuk proteksi brute-force kode pairing.
pub struct TooManyRequests(pub String);

impl IntoResponse for TooManyRequests {
    fn into_response(self) -> Response {
        (
            StatusCode::TOO_MANY_REQUESTS,
            Json(ApiErrorBody {
                code: "TOO_MANY_REQUESTS".to_string(),
                message: self.0,
            }),
        )
            .into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

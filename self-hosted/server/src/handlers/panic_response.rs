use axum::{Json, http::StatusCode, response::IntoResponse};
use serde_json::json;

/// Turn a caught panic into a 500 the caller can branch on, and a log
/// line whoever runs this can find.
#[allow(clippy::needless_pass_by_value)] // the layer's callback signature
pub(super) fn panic_as_500(
    err: Box<dyn std::any::Any + Send + 'static>,
) -> axum::response::Response {
    let detail = err
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| err.downcast_ref::<&str>().copied())
        .unwrap_or("panic");
    tracing::error!(panic = detail, "handler panicked — returning 500");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "internal" })),
    )
        .into_response()
}

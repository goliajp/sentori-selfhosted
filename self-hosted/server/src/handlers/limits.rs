//! Request-rate middlewares for the auth and ingest surfaces.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::middleware as axum_middleware;
use axum::response::IntoResponse;
use serde_json::json;

use crate::state::AppState;

pub async fn auth_rate_limit_mw(
    State(state): State<Arc<AppState>>,
    req: axum::extract::Request,
    next: axum_middleware::Next,
) -> axum::response::Response {
    let admitted = crate::client_ip::client_ip(req.headers()).is_none_or(|ip| {
        state
            .auth_rate_limit
            .admit(crate::rate_limit::ip_to_key(&ip))
    });

    if admitted {
        return next.run(req).await;
    }
    if matches!(req.uri().path(), "/auth/login" | "/auth/login/mfa") {
        crate::audit::auth_attempt(&state.pool, None, "auth.login_failed", "", "rate_limited")
            .await;
    }
    (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({
            "error": "rate_limited",
            "hint": "too many attempts from this address; wait and try again",
        })),
    )
        .into_response()
}

/// Refuse a token that is flooding the ingest surface.
///
/// A public token is compiled into the customer's app, so the rate a
/// single credential can drive is not bounded by anything the customer
/// controls. Without this, someone holding a copy of the app can spend
/// that workspace's monthly quota in minutes and leave the customer's
/// monitoring blind — the outage they bought Sentori to see.
///
/// 429 with `retryAfterMs`, which is what the SDKs already back off
/// on. Deliberately not 402: that means the month's quota is spent and
/// the SDKs drop the batch, which is the wrong answer for a burst that
/// will be fine a second from now.
pub async fn rate_limit_mw(
    State(state): State<Arc<AppState>>,
    req: axum::extract::Request,
    next: axum_middleware::Next,
) -> axum::response::Response {
    let admitted = req
        .extensions()
        .get::<sentori_ingest_token::IngestContext>()
        .is_none_or(|ctx| state.rate_limit.admit(ctx.token_id));

    if admitted {
        return next.run(req).await;
    }
    state.ingest_counters.rate_limited();
    (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({
            "error": "rate_limited",
            "retryAfterMs": 1000,
        })),
    )
        .into_response()
}

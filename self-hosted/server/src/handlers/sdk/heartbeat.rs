//! POST `/v1/heartbeat/{monitorId}`: a service or scheduled job reports that it
//! is alive. The monitor must be a live heartbeat monitor of the token's project.
use std::sync::Arc;

use axum::{
    Extension, Json,
    extract::{Path, State},
    http::StatusCode,
};
use sentori_ingest_token::IngestContext;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::state::AppState;

pub async fn handle(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    Path(monitor): Path<Uuid>,
) -> (StatusCode, Json<Value>) {
    match crate::monitors::checkin(&state.pool, ctx.project_id, monitor).await {
        Ok(true) => (StatusCode::ACCEPTED, Json(json!({ "accepted": true }))),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "unknown_monitor" })),
        ),
        Err(error) => {
            tracing::warn!(%error, %monitor, "heartbeat check-in failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "internal" })),
            )
        }
    }
}

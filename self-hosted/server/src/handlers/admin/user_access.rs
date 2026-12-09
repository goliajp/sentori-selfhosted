//! Owner-only account controls: disable / enable, password links and
//! removing a second factor whose device was lost.
//! Targets are admins and the support account; the owner row is never a
//! target, so neither endpoint can lock the owner out.

use std::sync::Arc;

use axum::{
    Extension, Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use tracing::warn;
use uuid::Uuid;

use crate::password_links::{self, Purpose};
use crate::session_mw::SessionContext;
use crate::state::AppState;

type Reply = (StatusCode, Json<Value>);

fn fail(status: StatusCode, error: &str) -> Reply {
    (status, Json(json!({ "error": error })))
}

fn internal(error: &sqlx::Error) -> Reply {
    warn!(%error, "user access update failed");
    fail(StatusCode::INTERNAL_SERVER_ERROR, "internal")
}

fn owner_only(ctx: &SessionContext) -> Result<(), Reply> {
    if ctx.role.is_owner() {
        Ok(())
    } else {
        Err(fail(StatusCode::FORBIDDEN, "superadmin_only"))
    }
}

#[derive(Deserialize)]
pub struct DisabledBody {
    pub disabled: bool,
}

/// PUT /admin/api/users/{user_id}/disabled
pub async fn set_disabled(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Path(user_id): Path<Uuid>,
    Json(body): Json<DisabledBody>,
) -> Reply {
    match set_disabled_inner(&state, &ctx, user_id, body.disabled).await {
        Ok(reply) | Err(reply) => reply,
    }
}

async fn set_disabled_inner(
    state: &AppState,
    ctx: &SessionContext,
    user_id: Uuid,
    disabled: bool,
) -> Result<Reply, Reply> {
    owner_only(ctx)?;
    let mut tx = state.pool.begin().await.map_err(|e| internal(&e))?;
    let current: Option<Option<OffsetDateTime>> = sqlx::query_scalar(
        "SELECT disabled_at FROM users WHERE id = $1 AND role IN ('admin', 'support') FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| internal(&e))?;
    let Some(current) = current else {
        return Err(fail(StatusCode::NOT_FOUND, "admin_not_found"));
    };
    if current.is_some() == disabled {
        return Ok((
            StatusCode::OK,
            Json(json!({ "ok": true, "changed": false })),
        ));
    }
    if disabled {
        sqlx::query("UPDATE users SET disabled_at = now() WHERE id = $1")
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal(&e))?;
        sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1")
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal(&e))?;
    } else {
        sqlx::query("UPDATE users SET disabled_at = NULL WHERE id = $1")
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal(&e))?;
    }
    crate::audit::record_in_transaction(
        &mut tx,
        None,
        ctx.user_id,
        if disabled {
            "user.disabled"
        } else {
            "user.enabled"
        },
        "user",
        &user_id.to_string(),
        json!({}),
    )
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::OK, Json(json!({ "ok": true, "changed": true }))))
}

/// POST /admin/api/users/{user_id}/password-link
///
/// Voids the user's pending links and issues a new one: setup while the
/// account has no password, reset otherwise. With SMTP the link is mailed;
/// without it the link is returned once in this response for the owner to
/// hand over.
pub async fn issue_password_link(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Path(user_id): Path<Uuid>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let reply = match issue_inner(&state, &ctx, user_id).await {
        Ok(reply) | Err(reply) => reply,
    };
    ([(axum::http::header::CACHE_CONTROL, "no-store")], reply).into_response()
}

async fn issue_inner(
    state: &AppState,
    ctx: &SessionContext,
    user_id: Uuid,
) -> Result<Reply, Reply> {
    owner_only(ctx)?;
    let mut tx = state.pool.begin().await.map_err(|e| internal(&e))?;
    let row: Option<(String, String, Option<OffsetDateTime>)> = sqlx::query_as(
        "SELECT email, password_hash, disabled_at FROM users \
         WHERE id = $1 AND role IN ('admin', 'support') FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| internal(&e))?;
    let Some((email, phc, disabled_at)) = row else {
        return Err(fail(StatusCode::NOT_FOUND, "admin_not_found"));
    };
    if disabled_at.is_some() {
        return Err(fail(StatusCode::CONFLICT, "user_disabled"));
    }
    let purpose = Purpose::for_hash(&phc);
    let mail_ready = state.mailer.transport().is_some();
    let token = password_links::issue(&mut tx, user_id, purpose)
        .await
        .map_err(|e| internal(&e))?;
    crate::audit::record_in_transaction(
        &mut tx,
        None,
        ctx.user_id,
        "user.password_link_issued",
        "user",
        &user_id.to_string(),
        json!({ "purpose": purpose.as_db_str(), "emailed": mail_ready }),
    )
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    let url = password_links::url(state.mailer.base_url(), &token, purpose);
    let expires_at = crate::wire_time::rfc3339(OffsetDateTime::now_utc() + purpose.ttl());
    if state.mailer.send_password_link(&email, &url, purpose) {
        return Ok((
            StatusCode::OK,
            Json(
                json!({ "emailed": true, "purpose": purpose.as_db_str(), "expiresAt": expires_at }),
            ),
        ));
    }
    Ok((
        StatusCode::OK,
        Json(json!({
            "emailed": false,
            "purpose": purpose.as_db_str(),
            "expiresAt": expires_at,
            "url": url,
        })),
    ))
}

/// DELETE /admin/api/users/{user_id}/mfa — removes the second factor and
/// recovery codes of an admin or the support account and ends its
/// sessions, for a member who lost the device.
pub async fn reset_mfa(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Path(user_id): Path<Uuid>,
) -> Reply {
    match reset_mfa_inner(&state, &ctx, user_id).await {
        Ok(reply) | Err(reply) => reply,
    }
}

async fn reset_mfa_inner(
    state: &AppState,
    ctx: &SessionContext,
    user_id: Uuid,
) -> Result<Reply, Reply> {
    owner_only(ctx)?;
    let mut tx = state.pool.begin().await.map_err(|e| internal(&e))?;
    let exists: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE id = $1 AND role IN ('admin', 'support') FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| internal(&e))?;
    if exists.is_none() {
        return Err(fail(StatusCode::NOT_FOUND, "admin_not_found"));
    }
    if !crate::mfa::clear(&mut tx, user_id)
        .await
        .map_err(|e| internal(&e))?
    {
        return Ok((
            StatusCode::OK,
            Json(json!({ "ok": true, "changed": false })),
        ));
    }
    sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| internal(&e))?;
    crate::audit::record_in_transaction(
        &mut tx,
        None,
        ctx.user_id,
        "user.mfa_reset",
        "user",
        &user_id.to_string(),
        json!({ "via": "console" }),
    )
    .await
    .map_err(|e| internal(&e))?;
    tx.commit().await.map_err(|e| internal(&e))?;
    Ok((StatusCode::OK, Json(json!({ "ok": true, "changed": true }))))
}

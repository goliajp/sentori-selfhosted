//! Public forgot-password / reset-password pair. The reset endpoint also
//! consumes setup links, which carry the same kind of token.

use std::sync::Arc;

use axum::{Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::auth::{AuthReply, auth_failure, password_rule};
use crate::password_links::{self, Purpose};
use crate::session_mw::hash_token;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct ForgotBody {
    pub email: String,
}

/// Always 200 — whether the email exists is not disclosed. The token goes
/// out by email only; returning it here would hand account takeover to
/// anyone who can POST. Without SMTP no token is created: the owner issues
/// a link from the user list instead.
pub async fn forgot_password(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ForgotBody>,
) -> (StatusCode, Json<serde_json::Value>) {
    let row: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id, password_hash FROM users WHERE LOWER(email) = LOWER($1) AND disabled_at IS NULL",
    )
    .bind(&body.email)
    .fetch_optional(&state.pool)
    .await
    .unwrap_or(None);
    let mail_ready = state.mailer.transport().is_some();
    crate::audit::auth_attempt(
        &state.pool,
        row.as_ref().map(|r| r.0),
        "auth.reset_requested",
        &body.email,
        if mail_ready { "ok" } else { "smtp_unavailable" },
    )
    .await;
    if let (Some((user_id, phc)), true) = (row, mail_ready) {
        let purpose = Purpose::for_hash(&phc);
        let issued = async {
            let mut tx = state.pool.begin().await?;
            let token = password_links::issue(&mut tx, user_id, purpose).await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(token)
        }
        .await;
        match issued {
            Ok(token) => {
                let url = password_links::url(state.mailer.base_url(), &token, purpose);
                state.mailer.send_password_link(&body.email, &url, purpose);
            }
            Err(error) => tracing::warn!(%error, "password link insert failed"),
        }
    }
    (StatusCode::OK, Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetBody {
    pub token: String,
    pub new_password: String,
}

pub async fn reset_password(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ResetBody>,
) -> Result<AuthReply, AuthReply> {
    let result = reset_password_inner(&state, body).await;
    if let Err((status, _)) = &result {
        crate::audit::auth_attempt(
            &state.pool,
            None,
            "auth.password_reset_failed",
            "",
            status.as_str(),
        )
        .await;
    }
    result
}

async fn reset_password_inner(state: &AppState, body: ResetBody) -> Result<AuthReply, AuthReply> {
    password_rule(&body.new_password)?;
    let hash = hash_token(&body.token);
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|error| auth_failure(&error))?;
    // Lock users first everywhere. Different links for the same account
    // must serialize too, as must a concurrent login, password change or
    // disable.
    let user: Option<Uuid> = sqlx::query_scalar(
        "SELECT u.id FROM users u WHERE u.disabled_at IS NULL AND EXISTS(SELECT 1 FROM password_resets r \
         WHERE r.user_id = u.id AND r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now()) FOR UPDATE",
    ).bind(hash.as_slice()).fetch_optional(&mut *tx).await.map_err(|error| auth_failure(&error))?;
    let Some(user_id) = user else {
        return Err(invalid_reset());
    };
    // Recheck after obtaining the lock: another request may have consumed it
    // while this transaction waited for the user row.
    let purpose: Option<String> = sqlx::query_scalar("UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now() RETURNING purpose")
        .bind(hash.as_slice()).bind(user_id).fetch_optional(&mut *tx).await.map_err(|error| auth_failure(&error))?;
    let Some(purpose) = purpose else {
        return Err(invalid_reset());
    };
    let new_phc =
        sentori_argon2_password::PasswordHash::hash(&body.new_password).map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "hash_failed"})),
            )
        })?;
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(new_phc)
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    sqlx::query(
        "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await
    .map_err(|error| auth_failure(&error))?;
    sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    crate::audit::record_in_transaction(
        &mut tx,
        None,
        user_id,
        "auth.password_reset",
        "user",
        &user_id.to_string(),
        json!({ "purpose": purpose }),
    )
    .await
    .map_err(|error| auth_failure(&error))?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok((StatusCode::OK, Json(json!({"ok": true}))))
}

fn invalid_reset() -> AuthReply {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error": "invalid_or_expired_token"})),
    )
}

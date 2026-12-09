//! Dashboard auth: login / logout / me / change-password. The
//! forgot / reset pair is in `auth_reset`.
//!
//! No register, no verify, no OAuth: accounts are
//! created by the owner (or the env bootstrap), so the only public
//! entrances are login and the password-reset pair. Sessions are
//! opaque random tokens; the DB stores SHA-256 (see session_mw).
//!
//! Login answers with the same 401 for "no such user" and "wrong
//! password" — enumeration through error text is not on the menu.
//! The per-IP limiter on the bruteforce route group bounds the
//! guessing rate.

use std::sync::Arc;

use axum::{Extension, Json, extract::State, http::StatusCode, response::IntoResponse};
use serde::Deserialize;
use serde_json::json;
use time::{Duration, OffsetDateTime};
use tracing::{info, warn};
use uuid::Uuid;

use crate::session_mw::{SessionContext, hash_token};
use crate::state::AppState;

const SESSION_TTL_DAYS: i64 = 30;

#[derive(Deserialize)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
}

pub async fn login(
    State(state): State<Arc<AppState>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<LoginBody>,
) -> axum::response::Response {
    let mut tx = match state.pool.begin().await {
        Ok(tx) => tx,
        Err(error) => {
            warn!(%error, "login transaction failed");
            return internal();
        }
    };
    let row: Option<(Uuid, String, String, bool)> = match sqlx::query_as(
        "SELECT id, password_hash, role, mfa_enabled_at IS NOT NULL FROM users \
         WHERE LOWER(email) = LOWER($1) AND disabled_at IS NULL FOR UPDATE",
    )
    .bind(&body.email)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(r) => r,
        Err(e) => {
            warn!(error = %e, "login lookup failed");
            return internal();
        }
    };

    let ok = row.as_ref().is_some_and(|(_, phc, _, _)| {
        sentori_argon2_password::PasswordHash::verify(&body.password, phc).unwrap_or(false)
    });
    let Some((user_id, _, role, mfa)) = row else {
        // Burn comparable time so a timing probe cannot separate
        // unknown-email from wrong-password.
        let _ = sentori_argon2_password::PasswordHash::hash("timing-equalizer");
        drop(tx);
        return login_failed(&state.pool, None, &body.email).await;
    };
    if !ok {
        drop(tx);
        return login_failed(&state.pool, Some(user_id), &body.email).await;
    }

    if mfa {
        let challenge = match crate::mfa::issue_challenge(&mut tx, user_id).await {
            Ok(challenge) => challenge,
            Err(error) => {
                warn!(%error, "login challenge failed");
                return internal();
            }
        };
        if let Err(error) = tx.commit().await {
            warn!(%error, "login challenge commit failed");
            return internal();
        }
        return (
            StatusCode::OK,
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(json!({ "mfaRequired": true, "challenge": challenge })),
        )
            .into_response();
    }
    start_session(
        tx,
        &headers,
        user_id,
        &role,
        json!({"account": body.email, "result": "ok"}),
    )
    .await
}

/// Issues the session cookie for an account that passed every factor and
/// commits the transaction holding the account row.
pub(super) async fn start_session(
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    headers: &axum::http::HeaderMap,
    user_id: Uuid,
    role: &str,
    audit: serde_json::Value,
) -> axum::response::Response {
    let token = crate::session_mw::mint_token();
    let hash = hash_token(&token);
    let expires = OffsetDateTime::now_utc() + Duration::days(SESSION_TTL_DAYS);
    let ip = crate::client_ip::client_ip(headers);
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(std::borrow::ToOwned::to_owned);
    if let Err(e) = sqlx::query(
        "INSERT INTO auth_sessions (id_hash, user_id, expires_at, ip, user_agent) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(hash.as_slice())
    .bind(user_id)
    .bind(expires)
    .bind(ip.as_deref())
    .bind(ua.as_deref())
    .execute(&mut *tx)
    .await
    {
        warn!(error = %e, "session insert failed");
        return internal();
    }
    if let Err(error) = sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await
    {
        warn!(%error, "login timestamp failed");
        return internal();
    }
    if let Err(error) = crate::audit::record_in_transaction(
        &mut tx,
        None,
        user_id,
        "auth.login",
        "user",
        &user_id.to_string(),
        audit,
    )
    .await
    {
        warn!(%error, "login audit failed");
        return internal();
    }
    if let Err(error) = tx.commit().await {
        warn!(%error, "login commit failed");
        return internal();
    }

    info!(%user_id, "auth.login");
    let cookie = format!(
        "sentori_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}",
        SESSION_TTL_DAYS * 86_400
    );
    (
        StatusCode::OK,
        [(axum::http::header::SET_COOKIE, cookie)],
        Json(json!({ "userId": user_id, "role": role, "sessionToken": token })),
    )
        .into_response()
}

async fn login_failed(
    pool: &sqlx::PgPool,
    actor: Option<Uuid>,
    account: &str,
) -> axum::response::Response {
    crate::audit::auth_attempt(
        pool,
        actor,
        "auth.login_failed",
        account,
        "invalid_credentials",
    )
    .await;
    unauthorized()
}

pub async fn logout(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
) -> axum::response::Response {
    if let Err(error) = sqlx::query("DELETE FROM auth_sessions WHERE id_hash = $1")
        .bind(ctx.session_id_hash.as_slice())
        .execute(&state.pool)
        .await
    {
        warn!(%error, "logout revocation failed");
        return internal();
    }
    let clear = state.cloud.as_ref().map_or_else(
        || "sentori_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0".to_owned(),
        |cloud| cloud.session_cookie("", 0),
    );
    (
        StatusCode::OK,
        [(axum::http::header::SET_COOKIE, clear)],
        Json(json!({ "ok": true })),
    )
        .into_response()
}

pub async fn me(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
) -> (StatusCode, Json<serde_json::Value>) {
    let row: Option<(String, Option<String>, bool)> = sqlx::query_as(
        "SELECT email, display_name, mfa_enabled_at IS NOT NULL FROM users WHERE id = $1",
    )
    .bind(ctx.user_id)
    .fetch_optional(&state.pool)
    .await
    .unwrap_or(None);
    match row {
        Some((email, display_name, mfa_enabled)) => (
            StatusCode::OK,
            Json(json!({
                "userId": ctx.user_id,
                "email": email,
                "displayName": display_name,
                "role": ctx.role.as_db_str(),
                "mfaEnabled": mfa_enabled,
            })),
        ),
        None => (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "user_not_found" })),
        ),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePasswordBody {
    pub current_password: String,
    pub new_password: String,
}

pub(super) type AuthReply = (StatusCode, Json<serde_json::Value>);

pub(super) fn auth_failure(error: &sqlx::Error) -> AuthReply {
    warn!(%error, "password transaction failed");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"error": "internal"})),
    )
}

pub(super) fn password_rule(password: &str) -> Result<(), AuthReply> {
    if password.chars().count() < 12 {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "password_too_short", "min": 12})),
        ));
    }
    Ok(())
}

pub async fn change_password(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<ChangePasswordBody>,
) -> Result<AuthReply, AuthReply> {
    let actor = Some(ctx.user_id);
    let result = change_password_inner(State(state.clone()), Extension(ctx), Json(body)).await;
    if let Err((status, _)) = &result {
        crate::audit::auth_attempt(
            &state.pool,
            actor,
            "auth.password_change_failed",
            "",
            status.as_str(),
        )
        .await;
    }
    result
}

async fn change_password_inner(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<ChangePasswordBody>,
) -> Result<AuthReply, AuthReply> {
    password_rule(&body.new_password)?;
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|error| auth_failure(&error))?;
    let row: Option<(String,)> =
        sqlx::query_as("SELECT password_hash FROM users WHERE id = $1 FOR UPDATE")
            .bind(ctx.user_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| auth_failure(&error))?;
    let Some((phc,)) = row else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "user_not_found"})),
        ));
    };
    let live: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM auth_sessions WHERE id_hash = $1 AND user_id = $2 AND expires_at > now())")
        .bind(ctx.session_id_hash.as_slice()).bind(ctx.user_id).fetch_one(&mut *tx).await.map_err(|error| auth_failure(&error))?;
    if !live
        || !sentori_argon2_password::PasswordHash::verify(&body.current_password, &phc)
            .unwrap_or(false)
    {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "wrong_password"})),
        ));
    }
    let new_phc =
        sentori_argon2_password::PasswordHash::hash(&body.new_password).map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "hash_failed"})),
            )
        })?;
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(new_phc)
        .bind(ctx.user_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    sqlx::query(
        "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(ctx.user_id)
    .execute(&mut *tx)
    .await
    .map_err(|error| auth_failure(&error))?;
    sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1 AND id_hash <> $2")
        .bind(ctx.user_id)
        .bind(ctx.session_id_hash.as_slice())
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    crate::audit::record_in_transaction(
        &mut tx,
        None,
        ctx.user_id,
        "auth.password_changed",
        "user",
        &ctx.user_id.to_string(),
        json!({}),
    )
    .await
    .map_err(|error| auth_failure(&error))?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok((StatusCode::OK, Json(json!({"ok": true}))))
}

fn unauthorized() -> axum::response::Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "invalid_credentials" })),
    )
        .into_response()
}

fn internal() -> axum::response::Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "internal" })),
    )
        .into_response()
}

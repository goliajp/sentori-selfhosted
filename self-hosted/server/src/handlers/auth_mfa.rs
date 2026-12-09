//! Optional second factor: self-service enrolment and removal, recovery
//! codes, and the second login step that follows a correct password.
//!
//! Every self-service change re-checks the password; removing the factor
//! or replacing recovery codes also needs a current code or a recovery
//! code, so a stolen session alone cannot weaken the account.

use std::sync::Arc;

use axum::{
    Extension, Json,
    extract::State,
    http::{HeaderMap, StatusCode, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use tracing::warn;
use uuid::Uuid;

use super::auth::{AuthReply, auth_failure, start_session};
use crate::mfa::{self, MfaError};
use crate::session_mw::{SessionContext, hash_token};
use crate::state::AppState;

type Tx<'a> = sqlx::Transaction<'a, sqlx::Postgres>;

fn fail(status: StatusCode, error: &str) -> AuthReply {
    (status, Json(json!({ "error": error })))
}

fn secret_reply(body: Value) -> Response {
    (StatusCode::OK, [(CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

#[derive(sqlx::FromRow)]
struct Account {
    email: String,
    role: String,
    password_hash: String,
    secret: Option<Vec<u8>>,
    sealed: bool,
    enabled: bool,
    last_step: Option<i64>,
}

async fn account(tx: &mut Tx<'_>, user_id: Uuid) -> Result<Account, AuthReply> {
    sqlx::query_as::<_, Account>(
        "SELECT email, role, password_hash, mfa_secret AS secret, mfa_secret_sealed AS sealed, \
         mfa_enabled_at IS NOT NULL AS enabled, mfa_last_step AS last_step \
         FROM users WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|error| auth_failure(&error))?
    .ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "user_not_found"))
}

fn check_password(account: &Account, password: &str) -> Result<(), AuthReply> {
    if sentori_argon2_password::PasswordHash::verify(password, &account.password_hash)
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(fail(StatusCode::UNAUTHORIZED, "wrong_password"))
    }
}

fn readable_secret(state: &AppState, account: &Account) -> Result<Vec<u8>, AuthReply> {
    let stored = account
        .secret
        .as_deref()
        .ok_or_else(|| fail(StatusCode::CONFLICT, "mfa_not_enabled"))?;
    mfa::open(state.vault.as_deref(), stored, account.sealed).map_err(|error| {
        warn!(%error, "second-factor secret unavailable");
        match error {
            MfaError::KeyUnavailable | MfaError::Unreadable | MfaError::Seal => {
                fail(StatusCode::SERVICE_UNAVAILABLE, "mfa_key_unavailable")
            }
        }
    })
}

/// A TOTP code or an unused recovery code.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Factor {
    pub code: Option<String>,
    pub recovery_code: Option<String>,
}

/// Accepts the factor and records its use. Returns `"totp"` or `"recovery"`.
async fn consume_factor(
    tx: &mut Tx<'_>,
    state: &AppState,
    user_id: Uuid,
    account: &Account,
    factor: &Factor,
) -> Result<&'static str, AuthReply> {
    let invalid = || fail(StatusCode::UNAUTHORIZED, "invalid_mfa_code");
    if let Some(code) = factor.code.as_deref() {
        let secret = readable_secret(state, account)?;
        let now = OffsetDateTime::now_utc().unix_timestamp();
        let step = mfa::verify(&secret, code, now, account.last_step).ok_or_else(invalid)?;
        sqlx::query("UPDATE users SET mfa_last_step = $1 WHERE id = $2")
            .bind(step)
            .bind(user_id)
            .execute(&mut **tx)
            .await
            .map_err(|error| auth_failure(&error))?;
        return Ok("totp");
    }
    let code = factor.recovery_code.as_deref().ok_or_else(invalid)?;
    let used = sqlx::query(
        "UPDATE user_recovery_codes SET used_at = now() \
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL",
    )
    .bind(user_id)
    .bind(mfa::recovery_hash(code).as_slice())
    .execute(&mut **tx)
    .await
    .map_err(|error| auth_failure(&error))?;
    if used.rows_affected() == 1 {
        Ok("recovery")
    } else {
        Err(invalid())
    }
}

async fn audit(
    tx: &mut Tx<'_>,
    user_id: Uuid,
    action: &str,
    payload: Value,
) -> Result<(), AuthReply> {
    crate::audit::record_in_transaction(
        tx,
        None,
        user_id,
        action,
        "user",
        &user_id.to_string(),
        payload,
    )
    .await
    .map_err(|error| auth_failure(&error))
}

#[derive(Deserialize)]
pub struct PasswordBody {
    pub password: String,
}

/// POST /auth/mfa/setup — a new secret awaiting confirmation.
pub async fn setup(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<PasswordBody>,
) -> Result<Response, AuthReply> {
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|error| auth_failure(&error))?;
    let account = account(&mut tx, ctx.user_id).await?;
    check_password(&account, &body.password)?;
    if account.enabled {
        return Err(fail(StatusCode::CONFLICT, "mfa_already_enabled"));
    }
    let secret = mfa::new_secret();
    let (stored, sealed) = mfa::seal(state.vault.as_deref(), &secret).map_err(|error| {
        warn!(%error, "second-factor secret could not be sealed");
        fail(StatusCode::INTERNAL_SERVER_ERROR, "internal")
    })?;
    sqlx::query(
        "UPDATE users SET mfa_secret = $1, mfa_secret_sealed = $2, mfa_last_step = NULL WHERE id = $3",
    )
    .bind(stored)
    .bind(sealed)
    .bind(ctx.user_id)
    .execute(&mut *tx)
    .await
    .map_err(|error| auth_failure(&error))?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok(secret_reply(json!({
        "secret": mfa::encode_secret(&secret),
        "otpauthUri": mfa::otpauth_uri(&secret, &account.email),
    })))
}

#[derive(Deserialize)]
pub struct CodeBody {
    pub code: String,
}

/// POST /auth/mfa/enable — confirms the pending secret with a code, returns
/// recovery codes once and ends the account's other sessions.
pub async fn enable(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<CodeBody>,
) -> Result<Response, AuthReply> {
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|error| auth_failure(&error))?;
    let account = account(&mut tx, ctx.user_id).await?;
    if account.enabled {
        return Err(fail(StatusCode::CONFLICT, "mfa_already_enabled"));
    }
    if account.secret.is_none() {
        return Err(fail(StatusCode::CONFLICT, "mfa_setup_required"));
    }
    let factor = Factor {
        code: Some(body.code),
        recovery_code: None,
    };
    consume_factor(&mut tx, &state, ctx.user_id, &account, &factor).await?;
    sqlx::query("UPDATE users SET mfa_enabled_at = now() WHERE id = $1")
        .bind(ctx.user_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    let codes = mfa::replace_recovery_codes(&mut tx, ctx.user_id)
        .await
        .map_err(|error| auth_failure(&error))?;
    sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1 AND id_hash <> $2")
        .bind(ctx.user_id)
        .bind(ctx.session_id_hash.as_slice())
        .execute(&mut *tx)
        .await
        .map_err(|error| auth_failure(&error))?;
    audit(&mut tx, ctx.user_id, "user.mfa_enabled", json!({})).await?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok(secret_reply(json!({ "recoveryCodes": codes })))
}

#[derive(Deserialize)]
pub struct ConfirmBody {
    pub password: String,
    #[serde(flatten)]
    pub factor: Factor,
}

async fn confirmed(
    state: &AppState,
    user_id: Uuid,
    body: &ConfirmBody,
) -> Result<Tx<'static>, AuthReply> {
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|error| auth_failure(&error))?;
    let account = account(&mut tx, user_id).await?;
    check_password(&account, &body.password)?;
    if !account.enabled {
        return Err(fail(StatusCode::CONFLICT, "mfa_not_enabled"));
    }
    consume_factor(&mut tx, state, user_id, &account, &body.factor).await?;
    Ok(tx)
}

/// POST /auth/mfa/disable
pub async fn disable(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<ConfirmBody>,
) -> Result<AuthReply, AuthReply> {
    let mut tx = confirmed(&state, ctx.user_id, &body).await?;
    mfa::clear(&mut tx, ctx.user_id)
        .await
        .map_err(|error| auth_failure(&error))?;
    audit(&mut tx, ctx.user_id, "user.mfa_disabled", json!({})).await?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok((StatusCode::OK, Json(json!({ "ok": true }))))
}

/// POST /auth/mfa/recovery-codes — replaces every recovery code.
pub async fn regenerate_recovery_codes(
    State(state): State<Arc<AppState>>,
    Extension(ctx): Extension<SessionContext>,
    Json(body): Json<ConfirmBody>,
) -> Result<Response, AuthReply> {
    let mut tx = confirmed(&state, ctx.user_id, &body).await?;
    let codes = mfa::replace_recovery_codes(&mut tx, ctx.user_id)
        .await
        .map_err(|error| auth_failure(&error))?;
    audit(
        &mut tx,
        ctx.user_id,
        "user.mfa_recovery_codes_replaced",
        json!({}),
    )
    .await?;
    tx.commit().await.map_err(|error| auth_failure(&error))?;
    Ok(secret_reply(json!({ "recoveryCodes": codes })))
}

#[derive(Deserialize)]
pub struct ChallengeBody {
    pub challenge: String,
    #[serde(flatten)]
    pub factor: Factor,
}

/// POST /auth/login/mfa — the second login step.
pub async fn login_mfa(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ChallengeBody>,
) -> Response {
    match login_mfa_inner(&state, &headers, &body).await {
        Ok(response) => response,
        Err((reply, actor, account)) => {
            if reply.0 == StatusCode::UNAUTHORIZED {
                let reason = reply.1["error"].as_str().unwrap_or("invalid");
                crate::audit::auth_attempt(
                    &state.pool,
                    actor,
                    "auth.login_failed",
                    &account,
                    reason,
                )
                .await;
            }
            reply.into_response()
        }
    }
}

type LoginFailure = (AuthReply, Option<Uuid>, String);

async fn login_mfa_inner(
    state: &AppState,
    headers: &HeaderMap,
    body: &ChallengeBody,
) -> Result<Response, LoginFailure> {
    let unknown = |reply| (reply, None, String::new());
    let hash = hash_token(&body.challenge);
    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|e| unknown(auth_failure(&e)))?;
    let challenge: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM login_challenges \
         WHERE id_hash = $1 AND expires_at > now() AND attempts < $2 FOR UPDATE",
    )
    .bind(hash.as_slice())
    .bind(mfa::CHALLENGE_ATTEMPTS)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| unknown(auth_failure(&e)))?;
    let invalid_challenge = || fail(StatusCode::UNAUTHORIZED, "invalid_challenge");
    let Some(user_id) = challenge else {
        return Err(unknown(invalid_challenge()));
    };
    let account = match account(&mut tx, user_id).await {
        Ok(account) if account.enabled => account,
        Ok(_) | Err(_) => {
            drop(tx);
            return Err(unknown(invalid_challenge()));
        }
    };
    let method = match consume_factor(&mut tx, state, user_id, &account, &body.factor).await {
        Ok(method) => method,
        Err(reply) => {
            drop(tx);
            if reply.0 == StatusCode::UNAUTHORIZED {
                count_failed_attempt(state, &hash).await;
            }
            return Err((reply, Some(user_id), account.email));
        }
    };
    sqlx::query("DELETE FROM login_challenges WHERE id_hash = $1")
        .bind(hash.as_slice())
        .execute(&mut *tx)
        .await
        .map_err(|e| unknown(auth_failure(&e)))?;
    Ok(start_session(
        tx,
        headers,
        user_id,
        &account.role,
        json!({"account": account.email, "result": "ok", "mfa": method}),
    )
    .await)
}

/// A challenge allows a fixed number of wrong codes, then it is void and
/// the password has to be entered again.
async fn count_failed_attempt(state: &AppState, hash: &[u8; 32]) {
    let counted: Result<Option<i32>, sqlx::Error> = sqlx::query_scalar(
        "UPDATE login_challenges SET attempts = attempts + 1 WHERE id_hash = $1 RETURNING attempts",
    )
    .bind(hash.as_slice())
    .fetch_optional(&state.pool)
    .await;
    let result = match counted {
        Ok(Some(attempts)) if attempts >= mfa::CHALLENGE_ATTEMPTS => {
            sqlx::query("DELETE FROM login_challenges WHERE id_hash = $1")
                .bind(hash.as_slice())
                .execute(&state.pool)
                .await
                .map(drop)
        }
        Ok(_) => Ok(()),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        warn!(%error, "login challenge attempt was not counted");
    }
}

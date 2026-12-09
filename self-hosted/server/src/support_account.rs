//! Configured support account (`SENTORI_SUPPORT_EMAIL`).
//!
//! The deployment names only an address. The account starts without a
//! password and its holder chooses one through a 24-hour setup link.
//! Reconciliation on every boot:
//! - not configured → nothing changes, an existing account stays as is
//! - no support account → create it and mail a setup link
//! - same address → nothing changes, including the owner's disable switch
//! - new address → move the account to it, clear the password and
//!   sessions, and mail a setup link to the new address unless the
//!   account is disabled
//!
//! Without SMTP no link is created at boot; the owner issues one from the
//! user list. Links are never logged.

use anyhow::Context;
use serde_json::json;
use time::OffsetDateTime;
use tracing::info;
use uuid::Uuid;

use crate::password_links::{self, Purpose, UNSET_PASSWORD};
use crate::state::AppState;

pub async fn ensure(state: &AppState) -> anyhow::Result<()> {
    if state.cloud.is_some() {
        return Ok(());
    }
    let Some(wanted) = crate::env_config::env_or_file("SENTORI_SUPPORT_EMAIL")
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
    else {
        return Ok(());
    };
    anyhow::ensure!(
        valid_email(&wanted),
        "SENTORI_SUPPORT_EMAIL must be an email address"
    );
    let mail_ready = state.mailer.transport().is_some();
    let mut tx = state.pool.begin().await?;
    let existing: Option<(Uuid, String, Option<OffsetDateTime>)> = sqlx::query_as(
        "SELECT id, email, disabled_at FROM users WHERE role = 'support' FOR UPDATE",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(email) = LOWER($1) AND role <> 'support')",
    )
    .bind(&wanted)
    .fetch_one(&mut *tx)
    .await?;
    anyhow::ensure!(
        !taken,
        "SENTORI_SUPPORT_EMAIL is already used by another account; choose a separate address"
    );
    let (user_id, send) = match existing {
        Some((_, current, _)) if current.eq_ignore_ascii_case(&wanted) => return Ok(()),
        Some((id, current, disabled_at)) => {
            sqlx::query("UPDATE users SET email = $1, password_hash = $2 WHERE id = $3")
                .bind(&wanted)
                .bind(UNSET_PASSWORD)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            // the new holder enrols a factor of their own
            crate::mfa::clear(&mut tx, id).await?;
            audit(
                &mut tx,
                id,
                "support.email_changed",
                json!({ "from": current, "to": wanted }),
            )
            .await?;
            (id, disabled_at.is_none())
        }
        None => {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO users (id, email, password_hash, role, display_name) \
                 VALUES ($1, $2, $3, 'support', 'Support')",
            )
            .bind(id)
            .bind(&wanted)
            .bind(UNSET_PASSWORD)
            .execute(&mut *tx)
            .await?;
            audit(&mut tx, id, "support.created", json!({ "email": wanted })).await?;
            (id, true)
        }
    };
    let setup_token = if send && mail_ready {
        Some(password_links::issue(&mut tx, user_id, Purpose::Setup).await?)
    } else {
        None
    };
    tx.commit().await.context("commit support account")?;
    match setup_token {
        Some(setup_token) => {
            let url = password_links::url(state.mailer.base_url(), &setup_token, Purpose::Setup);
            state
                .mailer
                .send_password_link(&wanted, &url, Purpose::Setup);
            info!(email = %wanted, "support account ready; setup link mailed");
        }
        None if send => {
            info!(email = %wanted, "support account ready; the owner must issue its setup link from the user list");
        }
        None => {
            info!(email = %wanted, "support account moved to a new address and remains disabled");
        }
    }
    Ok(())
}

fn valid_email(value: &str) -> bool {
    value.split_once('@').is_some_and(|(local, domain)| {
        !local.is_empty() && !domain.is_empty() && !domain.contains('@')
    })
}

/// Configuration has no acting user; the target is the support account.
async fn audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    action: &str,
    payload: serde_json::Value,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, payload) \
         VALUES ($1, NULL, $2, 'user', $3, $4)",
    )
    .bind(Uuid::now_v7())
    .bind(action)
    .bind(user_id.to_string())
    .bind(payload)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn email_shape() {
        assert!(super::valid_email("support@example.com"));
        assert!(!super::valid_email("support"));
        assert!(!super::valid_email("@example.com"));
        assert!(!super::valid_email("a@b@c"));
    }
}

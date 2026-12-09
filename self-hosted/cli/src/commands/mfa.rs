//! `sentori-cli mfa reset` — removes an account's second factor when the
//! owner has lost both the device and the recovery codes. It needs direct
//! database access, which is the trust boundary for this last resort.

use anyhow::{Context, bail};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

pub async fn reset(pool: &PgPool, email: &str, quiet: bool) -> anyhow::Result<()> {
    let mut tx = pool.begin().await.context("begin")?;
    let row: Option<(Uuid, bool)> = sqlx::query_as(
        "SELECT id, mfa_enabled_at IS NOT NULL FROM users WHERE LOWER(email) = LOWER($1) FOR UPDATE",
    )
    .bind(email)
    .fetch_optional(&mut *tx)
    .await
    .context("look up account")?;
    let Some((user_id, enabled)) = row else {
        bail!("no account with email {email}");
    };
    if !enabled {
        if !quiet {
            println!("{email} has no second factor; nothing changed");
        }
        return Ok(());
    }
    sqlx::query(
        "UPDATE users SET mfa_secret = NULL, mfa_secret_sealed = false, mfa_enabled_at = NULL, \
         mfa_last_step = NULL WHERE id = $1",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await
    .context("clear second factor")?;
    for statement in [
        "DELETE FROM user_recovery_codes WHERE user_id = $1",
        "DELETE FROM login_challenges WHERE user_id = $1",
        "DELETE FROM auth_sessions WHERE user_id = $1",
    ] {
        sqlx::query(statement)
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .context("clear second-factor state")?;
    }
    sqlx::query(
        "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, payload) \
         VALUES ($1, NULL, 'user.mfa_reset', 'user', $2, $3)",
    )
    .bind(Uuid::now_v7())
    .bind(user_id.to_string())
    .bind(json!({ "via": "cli" }))
    .execute(&mut *tx)
    .await
    .context("record audit entry")?;
    tx.commit().await.context("commit")?;
    if !quiet {
        println!("removed the second factor of {email} and ended its sessions");
    }
    Ok(())
}

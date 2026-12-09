//! One-time password links: `reset` for an account that already has a
//! password, `setup` for an account created without one.
//!
//! Only the SHA-256 of a token is stored. The plaintext leaves this module
//! once, to the mailer or, when SMTP is unavailable, in the owner's HTTP
//! response. It is never logged.

use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::session_mw::{hash_token, mint_token};

/// Password hash of an account that has never set a password. Argon2
/// verification rejects it, and so does every earlier server version.
pub const UNSET_PASSWORD: &str = "!unset";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Reset,
    Setup,
}

impl Purpose {
    #[must_use]
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Reset => "reset",
            Self::Setup => "setup",
        }
    }

    #[must_use]
    pub fn ttl(self) -> Duration {
        match self {
            Self::Reset => Duration::minutes(30),
            Self::Setup => Duration::hours(24),
        }
    }

    /// Setup while the account has never had a password.
    #[must_use]
    pub fn for_hash(password_hash: &str) -> Self {
        if password_hash == UNSET_PASSWORD {
            Self::Setup
        } else {
            Self::Reset
        }
    }
}

/// Voids the user's pending links and stores a new one. Returns the
/// plaintext token.
pub async fn issue(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    purpose: Purpose,
) -> Result<String, sqlx::Error> {
    sqlx::query(
        "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    let token = mint_token();
    sqlx::query(
        "INSERT INTO password_resets (id, user_id, token_hash, expires_at, purpose) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(hash_token(&token).as_slice())
    .bind(OffsetDateTime::now_utc() + purpose.ttl())
    .bind(purpose.as_db_str())
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

/// Dashboard URL that consumes the token.
#[must_use]
pub fn url(base_url: &str, token: &str, purpose: Purpose) -> String {
    let base = base_url.trim_end_matches('/');
    match purpose {
        Purpose::Reset => format!("{base}/reset-password?token={token}"),
        Purpose::Setup => format!("{base}/reset-password?token={token}&setup=1"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unset_accounts_get_the_long_setup_link() {
        assert_eq!(Purpose::for_hash(UNSET_PASSWORD), Purpose::Setup);
        assert_eq!(
            Purpose::for_hash("$argon2id$v=19$m=19456,t=2,p=1$x$y"),
            Purpose::Reset
        );
        assert_eq!(Purpose::Setup.ttl(), Duration::hours(24));
        assert_eq!(Purpose::Reset.ttl(), Duration::minutes(30));
    }

    #[test]
    fn urls_mark_setup_links() {
        assert_eq!(
            url("https://x.test/crash/", "t", Purpose::Reset),
            "https://x.test/crash/reset-password?token=t"
        );
        assert_eq!(
            url("https://x.test", "t", Purpose::Setup),
            "https://x.test/reset-password?token=t&setup=1"
        );
    }

    #[test]
    fn the_sentinel_never_verifies() {
        assert!(
            !sentori_argon2_password::PasswordHash::verify("!unset", UNSET_PASSWORD)
                .unwrap_or(false)
        );
    }
}

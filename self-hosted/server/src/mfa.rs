//! Optional TOTP second factor: RFC 6238 with SHA-1, six digits and
//! 30-second steps, the parameters every common authenticator app accepts.
//!
//! The shared secret must be readable to verify a code, so it cannot be
//! hashed. It is sealed with the instance master key when one is
//! configured and stored as-is otherwise. Recovery codes and login
//! challenges are random and stored only as SHA-256.

use hmac::{Hmac, KeyInit, Mac};
use rand::Rng;
use sentori_secrets_vault::Vault;
use sha2::{Digest, Sha256};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::session_mw::{hash_token, mint_token};

const STEP_SECONDS: i64 = 30;
const DIGITS: u32 = 6;
/// Steps accepted either side of the current one, for clock drift.
const WINDOW: i64 = 1;
const SECRET_LEN: usize = 20;
const RECOVERY_CODES: usize = 10;
pub const CHALLENGE_TTL: Duration = Duration::minutes(5);
pub const CHALLENGE_ATTEMPTS: i32 = 5;

#[derive(Debug, thiserror::Error)]
pub enum MfaError {
    #[error("the second-factor secret is sealed and SENTORI_MASTER_KEY is not available")]
    KeyUnavailable,
    #[error("the instance master key cannot open the second-factor secret")]
    Unreadable,
    #[error("the second-factor secret could not be sealed")]
    Seal,
}

fn hotp(secret: &[u8], counter: u64) -> u32 {
    #[allow(clippy::expect_used, reason = "HMAC accepts keys of any length")]
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(secret).expect("hmac key");
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = usize::from(digest[digest.len() - 1] & 0x0f);
    let binary = u32::from_be_bytes([
        digest[offset] & 0x7f,
        digest[offset + 1],
        digest[offset + 2],
        digest[offset + 3],
    ]);
    binary % 10u32.pow(DIGITS)
}

fn parse_code(code: &str) -> Option<u32> {
    let digits: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if digits.len() != DIGITS as usize || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// The step a code matches within the drift window, if it is newer than
/// the last accepted step. Returning the step lets the caller record it so
/// the same code cannot be replayed.
#[must_use]
pub fn verify(secret: &[u8], code: &str, unix_now: i64, last_step: Option<i64>) -> Option<i64> {
    let code = parse_code(code)?;
    let now = unix_now.div_euclid(STEP_SECONDS);
    (now - WINDOW..=now + WINDOW)
        .filter(|step| last_step.is_none_or(|last| *step > last))
        .find(|step| u64::try_from(*step).is_ok_and(|c| hotp(secret, c) == code))
}

#[must_use]
pub fn new_secret() -> Vec<u8> {
    let mut secret = vec![0u8; SECRET_LEN];
    rand::rng().fill_bytes(&mut secret);
    secret
}

#[must_use]
pub fn encode_secret(secret: &[u8]) -> String {
    data_encoding::BASE32_NOPAD.encode(secret)
}

/// `otpauth://` URI for authenticator apps; the label is the account email.
#[must_use]
pub fn otpauth_uri(secret: &[u8], email: &str) -> String {
    let label: String = url::form_urlencoded::byte_serialize(format!("Sentori:{email}").as_bytes())
        .collect::<String>()
        .replace('+', "%20");
    format!(
        "otpauth://totp/{label}?secret={}&issuer=Sentori&algorithm=SHA1&digits={DIGITS}&period={STEP_SECONDS}",
        encode_secret(secret)
    )
}

/// Returns the stored bytes and whether they are sealed.
///
/// # Errors
/// Fails only when sealing with a configured key fails.
pub fn seal(vault: Option<&Vault>, secret: &[u8]) -> Result<(Vec<u8>, bool), MfaError> {
    match vault {
        Some(vault) => vault
            .seal(secret)
            .map(|sealed| (sealed, true))
            .map_err(|_| MfaError::Seal),
        None => Ok((secret.to_vec(), false)),
    }
}

/// # Errors
/// A sealed secret needs the key that sealed it.
pub fn open(vault: Option<&Vault>, stored: &[u8], sealed: bool) -> Result<Vec<u8>, MfaError> {
    if !sealed {
        return Ok(stored.to_vec());
    }
    vault
        .ok_or(MfaError::KeyUnavailable)?
        .open(stored)
        .map_err(|_| MfaError::Unreadable)
}

/// Recovery codes are case-insensitive and may be typed with or without
/// the separator.
#[must_use]
pub fn recovery_hash(code: &str) -> [u8; 32] {
    let normalized: String = code
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    Sha256::digest(normalized.as_bytes()).into()
}

fn new_recovery_code() -> String {
    let mut bytes = [0u8; 7];
    rand::rng().fill_bytes(&mut bytes);
    let encoded = data_encoding::BASE32_NOPAD
        .encode(&bytes)
        .to_ascii_lowercase();
    format!("{}-{}", &encoded[..5], &encoded[5..10])
}

/// Replaces every recovery code of the user and returns the new plaintext
/// codes, which are shown once.
pub async fn replace_recovery_codes(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query("DELETE FROM user_recovery_codes WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let codes: Vec<String> = (0..RECOVERY_CODES).map(|_| new_recovery_code()).collect();
    for code in &codes {
        sqlx::query("INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES ($1, $2, $3)")
            .bind(Uuid::now_v7())
            .bind(user_id)
            .bind(recovery_hash(code).as_slice())
            .execute(&mut **tx)
            .await?;
    }
    Ok(codes)
}

/// Removes the factor, its recovery codes and any pending login challenge.
pub async fn clear(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<bool, sqlx::Error> {
    let had: bool =
        sqlx::query_scalar("SELECT mfa_enabled_at IS NOT NULL FROM users WHERE id = $1 FOR UPDATE")
            .bind(user_id)
            .fetch_optional(&mut **tx)
            .await?
            .unwrap_or(false);
    sqlx::query(
        "UPDATE users SET mfa_secret = NULL, mfa_secret_sealed = false, mfa_enabled_at = NULL, \
         mfa_last_step = NULL WHERE id = $1",
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query("DELETE FROM user_recovery_codes WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM login_challenges WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    Ok(had)
}

/// Starts the second login step after a correct password. Returns the
/// plaintext challenge token.
pub async fn issue_challenge(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<String, sqlx::Error> {
    sqlx::query("DELETE FROM login_challenges WHERE user_id = $1 OR expires_at < now()")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    let token = mint_token();
    sqlx::query("INSERT INTO login_challenges (id_hash, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(hash_token(&token).as_slice())
        .bind(user_id)
        .bind(OffsetDateTime::now_utc() + CHALLENGE_TTL)
        .execute(&mut **tx)
        .await?;
    Ok(token)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const RFC_SECRET: &[u8] = b"12345678901234567890";

    #[test]
    fn matches_the_rfc_6238_sha1_vectors() {
        // RFC 6238 appendix B, truncated from eight digits to six
        for (time, code) in [
            (59, "287082"),
            (1_111_111_109, "081804"),
            (1_111_111_111, "050471"),
            (1_234_567_890, "005924"),
            (2_000_000_000, "279037"),
            (20_000_000_000, "353130"),
        ] {
            let step = time / STEP_SECONDS;
            assert_eq!(verify(RFC_SECRET, code, time, None), Some(step), "{time}");
        }
    }

    #[test]
    fn accepts_one_step_of_drift_and_no_more() {
        let t = 1_111_111_109;
        assert!(verify(RFC_SECRET, "081804", t + 30, None).is_some());
        assert!(verify(RFC_SECRET, "081804", t - 30, None).is_some());
        assert!(verify(RFC_SECRET, "081804", t + 60, None).is_none());
        assert!(verify(RFC_SECRET, "081804", t - 60, None).is_none());
    }

    #[test]
    fn a_code_is_accepted_once() {
        let t = 1_111_111_109;
        let step = verify(RFC_SECRET, "081804", t, None).unwrap();
        assert!(verify(RFC_SECRET, "081804", t, Some(step)).is_none());
        assert!(verify(RFC_SECRET, "081804", t, Some(step - 1)).is_some());
    }

    #[test]
    fn rejects_malformed_codes() {
        let t = 1_111_111_109;
        for bad in ["", "81804", "0818040", "08180a", "-81804"] {
            assert!(verify(RFC_SECRET, bad, t, None).is_none(), "{bad}");
        }
        assert!(verify(RFC_SECRET, "081 804", t, None).is_some());
    }

    #[test]
    fn recovery_codes_ignore_case_and_separators() {
        let code = new_recovery_code();
        assert_eq!(code.len(), 11);
        assert_eq!(
            recovery_hash(&code),
            recovery_hash(&code.replace('-', "").to_ascii_uppercase())
        );
        assert_ne!(recovery_hash(&code), recovery_hash(&new_recovery_code()));
    }

    #[test]
    fn uri_carries_the_secret_and_parameters() {
        let uri = otpauth_uri(RFC_SECRET, "a b@example.com");
        assert!(uri.starts_with("otpauth://totp/Sentori%3Aa%20b%40example.com?secret="));
        assert!(uri.contains(&encode_secret(RFC_SECRET)));
        assert!(uri.contains("&digits=6&period=30"));
    }

    #[test]
    fn plaintext_storage_round_trips_without_a_key() {
        let (stored, sealed) = seal(None, RFC_SECRET).unwrap();
        assert!(!sealed);
        assert_eq!(open(None, &stored, sealed).unwrap(), RFC_SECRET);
        assert!(matches!(
            open(None, &stored, true),
            Err(MfaError::KeyUnavailable)
        ));
    }
}

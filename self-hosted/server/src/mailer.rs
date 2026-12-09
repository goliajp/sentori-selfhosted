//! Transactional auth email sender (password reset and setup links).
//!
//! Wraps the K11 notifier [`EmailTransport`] behind env config:
//!
//! - `SENTORI_SMTP_HOST` — unset ⇒ mailer disabled. Password links are
//!   then never created by the public forgot-password endpoint; the
//!   owner issues them from the user list and hands them over. Links
//!   and tokens are never logged.
//! - `SENTORI_SMTP_PORT` (587) / `SENTORI_SMTP_USER` /
//!   `SENTORI_SMTP_PASS` / `SENTORI_SMTP_FROM`
//!   (sentori@golia.jp) / `SENTORI_SMTP_TLS` (starttls|plain)
//! - `SENTORI_BASE_URL` — public dashboard origin used in the
//!   links (default `http://localhost:8080`).
//!
//! Sends are spawned fire-and-forget: SMTP latency/failure must
//! not block or fail the auth endpoint; failures are logged.

use sentori_notifier::{Channel, Notification};
use sentori_notifier::{EmailConfig, EmailTransport, SmtpTls};
use std::sync::Arc;

use crate::password_links::Purpose;
use tracing::{error, info, warn};

#[derive(Clone)]
pub struct Mailer {
    transport: Option<Arc<EmailTransport>>,
    base_url: String,
    /// (host, from) when configured — surfaced on the admin SMTP
    /// status endpoint so the operator can see what the server
    /// actually loaded.
    smtp_info: Option<(String, String)>,
}

impl Mailer {
    /// Build from `SENTORI_SMTP_*` env. Never fails — a bad or
    /// missing SMTP config degrades to log-only mode.
    #[must_use]
    pub fn from_env() -> Self {
        // compose passes unset variables through as empty strings
        let base_url = std::env::var("SENTORI_MAIL_BASE_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| std::env::var("SENTORI_BASE_URL").ok())
            .unwrap_or_else(|| "http://localhost:8080".to_string());
        let Ok(host) = std::env::var("SENTORI_SMTP_HOST") else {
            warn!("SENTORI_SMTP_HOST unset — auth emails disabled");
            return Self {
                transport: None,
                base_url,
                smtp_info: None,
            };
        };
        if host.is_empty() {
            warn!("SENTORI_SMTP_HOST empty — auth emails disabled");
            return Self {
                transport: None,
                base_url,
                smtp_info: None,
            };
        }
        let cfg = EmailConfig {
            smtp_host: host,
            smtp_port: std::env::var("SENTORI_SMTP_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(587),
            smtp_user: std::env::var("SENTORI_SMTP_USER")
                .ok()
                .filter(|s| !s.is_empty()),
            smtp_pass: crate::env_config::env_or_file("SENTORI_SMTP_PASS"),
            from: std::env::var("SENTORI_SMTP_FROM")
                .unwrap_or_else(|_| "sentori@golia.jp".to_string()),
            tls: SmtpTls::from_env_str(
                &std::env::var("SENTORI_SMTP_TLS").unwrap_or_else(|_| "starttls".to_string()),
            ),
        };
        let info = (cfg.smtp_host.clone(), cfg.from.clone());
        match EmailTransport::new(cfg) {
            Ok(t) => Self {
                transport: Some(Arc::new(t)),
                base_url,
                smtp_info: Some(info),
            },
            Err(e) => {
                error!(%e, "SMTP transport init failed — auth emails disabled");
                Self {
                    transport: None,
                    base_url,
                    smtp_info: None,
                }
            }
        }
    }

    /// (host, from) when configured.
    #[must_use]
    pub fn smtp_info(&self) -> Option<(&str, &str)> {
        self.smtp_info
            .as_ref()
            .map(|(h, f)| (h.as_str(), f.as_str()))
    }

    /// Public dashboard origin for links in email bodies.
    #[must_use]
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// Borrow the shared transport (issue notifications reuse the
    /// same SMTP connection config as auth mail).
    #[must_use]
    pub fn transport(&self) -> Option<Arc<EmailTransport>> {
        self.transport.clone()
    }

    /// Sends a reset or setup link. Returns false without SMTP; the caller
    /// decides whether the link may be shown to the owner instead.
    pub fn send_password_link(&self, email: &str, url: &str, purpose: Purpose) -> bool {
        let Some(transport) = self.transport.clone() else {
            return false;
        };
        let (subject, body, kind) = match purpose {
            Purpose::Reset => (
                "Reset your Sentori password",
                format!(
                    "A password reset was requested for this address.\n\nSet a new password here:\n\n{url}\n\nThe link expires in 30 minutes. If you didn't request this, ignore this email — your password is unchanged."
                ),
                "password_reset",
            ),
            Purpose::Setup => (
                "Set your Sentori password",
                format!(
                    "An account was created for this address.\n\nChoose a password here:\n\n{url}\n\nThe link expires in 24 hours. After that, ask the instance owner to send a new one."
                ),
                "password_setup",
            ),
        };
        let n = Notification {
            project_id: None,
            channel: Channel::Email,
            recipient: email.to_string(),
            subject: subject.to_string(),
            body,
            metadata: serde_json::Value::Null,
            dedup_key: None,
        };
        let email_owned = email.to_string();
        tokio::spawn(async move {
            use sentori_notifier::Notifier;
            match transport.send(&n).await {
                Ok(()) => info!(email = email_owned, kind, "auth email sent"),
                Err(e) => error!(email = email_owned, kind, %e, "auth email send failed"),
            }
        });
        true
    }
}

impl std::fmt::Debug for Mailer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Mailer")
            .field("enabled", &self.transport.is_some())
            .field("base_url", &self.base_url)
            .field("smtp_info", &self.smtp_info)
            .finish()
    }
}

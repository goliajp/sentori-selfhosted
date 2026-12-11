//! Optional reporting of this server's own errors, panics and request
//! summaries to a Sentori project, through the Rust SDK.
//!
//! Off unless `SENTORI_SELF_REPORT_URL` and `SENTORI_SELF_REPORT_TOKEN` are
//! set. The target may be this same instance: requests carrying the report
//! token are suppressed, so failing to store a report never produces another.

use std::sync::OnceLock;

use axum::extract::Request;
use axum::middleware::Next;
use axum::response::Response;

static OWN_TOKEN: OnceLock<String> = OnceLock::new();

/// Start the client; a disabled one when not configured.
pub fn init() -> sentori::Client {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
    let token = var("SENTORI_SELF_REPORT_TOKEN");
    if let Some(t) = &token {
        let _ = OWN_TOKEN.set(t.clone());
    }
    let mut opts = sentori::Options::default();
    opts.ingest_url = var("SENTORI_SELF_REPORT_URL");
    opts.token = token;
    opts.service = "sentori-server".into();
    opts.release = env!("CARGO_PKG_VERSION").into();
    opts.environment =
        var("SENTORI_SELF_REPORT_ENVIRONMENT").unwrap_or_else(|| "production".into());
    // a server reporting on itself keeps less in memory than a service would
    opts.queue_capacity = 200;
    // ingest logs a warning per rejected event; only errors are worth a report
    opts.min_level = sentori::Level::Error;
    opts.in_app_prefixes = vec!["sentori_".into()];
    sentori::init(opts)
}

/// Suppress reporting for requests that carry the report token.
pub async fn quiet_own_reports(req: Request, next: Next) -> Response {
    if let Some(own) = OWN_TOKEN.get()
        && let Some(sent) = req
            .headers()
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
        && same(sent.as_bytes(), own.as_bytes())
    {
        sentori::tower::suppress();
    }
    next.run(req).await
}

// constant time, so response timing says nothing about the report token
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::same;

    #[test]
    fn tokens_compare_whole() {
        assert!(same(b"st_abc", b"st_abc"));
        assert!(!same(b"st_abc", b"st_abd"));
        assert!(!same(b"st_ab", b"st_abc"));
        assert!(!same(b"", b"st_abc"));
    }
}

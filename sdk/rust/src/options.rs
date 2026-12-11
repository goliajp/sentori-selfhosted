use std::time::Duration;

/// Lowest severity the tracing layer turns into an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    /// `ERROR` only.
    Error,
    /// `WARN` and `ERROR`.
    Warn,
}

/// Client configuration.
///
/// With no `ingest_url` or no `token` the client is disabled: every call is a
/// no-op and no thread is started.
#[derive(Clone, Debug)]
pub struct Options {
    /// Base URL of the Sentori server, e.g. `https://sentori.example.com`.
    pub ingest_url: Option<String>,
    /// Ingest token of the project.
    pub token: Option<String>,
    /// Service name; each service is one app of the project.
    pub service: String,
    /// Host, pod or container the process runs in.
    pub instance: Option<String>,
    /// Release the events belong to.
    pub release: String,
    /// Deployment environment, e.g. `production`.
    pub environment: String,
    /// Events held in memory before the oldest are dropped.
    pub queue_capacity: usize,
    /// Events per request; the server accepts at most 200.
    pub batch_size: usize,
    /// Longest time an event waits before its batch is sent.
    pub batch_interval: Duration,
    /// Timeout of one delivery request.
    pub request_timeout: Duration,
    /// Requests slower than this are also sent one by one, at most 10 a minute.
    pub slow_request_ms: Option<u64>,
    /// Lowest tracing level that becomes an event.
    pub min_level: Level,
    /// Function-name prefixes of the service's own code, marked `inApp` in stacks.
    pub in_app_prefixes: Vec<String>,
    /// Field names (case-insensitive substrings) never sent.
    pub redact_fields: Vec<String>,
    /// Install the panic hook in [`init`](crate::init).
    pub panic_hook: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            ingest_url: None,
            token: None,
            service: String::new(),
            instance: hostname(),
            release: String::new(),
            environment: "production".into(),
            queue_capacity: 1000,
            batch_size: 200,
            batch_interval: Duration::from_secs(5),
            request_timeout: Duration::from_secs(10),
            slow_request_ms: None,
            min_level: Level::Warn,
            in_app_prefixes: Vec::new(),
            redact_fields: [
                "password",
                "token",
                "authorization",
                "cookie",
                "secret",
                "api_key",
            ]
            .map(String::from)
            .to_vec(),
            panic_hook: true,
        }
    }
}

impl Options {
    /// Options for `service` at `release`, overridden by the `SENTORI_*`
    /// environment variables. [`options!`](crate::options) fills both from the
    /// calling crate's package name and version.
    #[must_use]
    pub fn from_env(service: &str, release: &str) -> Self {
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        // the crate's own code is in-app even when the service is renamed
        let in_app = format!("{}::", service.replace('-', "_"));
        let service = var("SENTORI_SERVICE").unwrap_or_else(|| service.to_owned());
        let defaults = Self::default();
        Self {
            ingest_url: var("SENTORI_INGEST_URL"),
            token: var("SENTORI_TOKEN"),
            in_app_prefixes: vec![in_app],
            service,
            instance: var("SENTORI_INSTANCE").or(defaults.instance.clone()),
            release: var("SENTORI_RELEASE").unwrap_or_else(|| release.to_owned()),
            environment: var("SENTORI_ENVIRONMENT").unwrap_or(defaults.environment.clone()),
            ..defaults
        }
    }
}

/// [`Options::from_env`] with the calling crate's package name and version.
#[macro_export]
macro_rules! options {
    () => {
        $crate::Options::from_env(env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION"))
    };
}

fn hostname() -> Option<String> {
    std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|h| h.trim().to_owned())
        .filter(|h| !h.is_empty())
}

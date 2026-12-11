//! Report errors, panics and per-route request summaries from a Rust service
//! to a Sentori server.
//!
//! ```no_run
//! let sentori = sentori::init(sentori::options!());
//! // ... run the service ...
//! sentori.flush(std::time::Duration::from_secs(5));
//! ```
//!
//! Configuration comes from [`Options`]; [`options!`] fills the service name
//! and release from the calling crate and reads `SENTORI_INGEST_URL`,
//! `SENTORI_TOKEN`, `SENTORI_ENVIRONMENT`, `SENTORI_RELEASE`,
//! `SENTORI_SERVICE` and `SENTORI_INSTANCE`. Without an ingest URL and a
//! token every call is a no-op.
//!
//! Reporting never blocks the caller on the network, never panics and never
//! returns an error: events go onto a bounded in-memory queue that one
//! background thread sends in gzip-compressed batches. When the queue is full
//! the oldest events are dropped and the count is sent with the next batch.

mod client;
mod event;
mod options;
#[cfg(feature = "panic")]
mod panic;
#[cfg(feature = "tower")]
mod summary;
mod transport;

#[cfg(feature = "tower")]
pub mod tower;
#[cfg(feature = "tracing")]
pub mod tracing;

use std::sync::OnceLock;

pub use client::Client;
pub use options::{Heartbeat, Level, Options};

static GLOBAL: OnceLock<Client> = OnceLock::new();

/// Start a client and make it the one the tracing layer, the tower layer and
/// the panic hook report to. The first call wins; later calls return a
/// working client that is not installed globally.
#[must_use = "call flush on the returned client before the process exits"]
pub fn init(opts: Options) -> Client {
    #[cfg(feature = "panic")]
    let hook = opts.panic_hook;
    let client = Client::new(opts);
    if client.is_enabled() && GLOBAL.set(client.clone()).is_ok() {
        #[cfg(feature = "panic")]
        if hook {
            panic::install();
        }
    }
    client
}

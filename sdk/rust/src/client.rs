use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::event::{self, Kind};
use crate::options::{Level, Options};

/// Handle to one Sentori client. Cheap to clone; a disabled client ignores
/// every call.
#[derive(Clone, Default)]
pub struct Client(pub(crate) Option<Arc<Shared>>);

pub(crate) struct Shared {
    pub(crate) opts: Options,
    pub(crate) endpoint: String,
    /// `{ingest_url}/v1/heartbeat/`, followed by a monitor id
    pub(crate) heartbeat_endpoint: String,
    state: Mutex<State>,
    /// wakes the sender thread
    pub(crate) wake: Condvar,
    /// wakes callers waiting in `flush`
    idle: Condvar,
    pub(crate) dropped: AtomicU32,
    pub(crate) sender: OnceLock<ThreadId>,
    #[cfg(feature = "tower")]
    pub(crate) routes: crate::summary::Table,
}

#[derive(Default)]
pub(crate) struct State {
    pub(crate) queue: VecDeque<Value>,
    /// when the oldest queued event arrived
    pub(crate) oldest: Option<Instant>,
    pub(crate) flush_requested: u64,
    pub(crate) flushed: u64,
    pub(crate) flushed_ok: bool,
    /// one-shot check-ins waiting for the delivery thread
    pub(crate) beats: VecDeque<String>,
}

/// Pending one-shot check-ins kept at most; older ones are dropped.
const MAX_BEATS: usize = 32;

impl Shared {
    // a panic while the lock was held must not silence the client for good
    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn push(&self, ev: Value) {
        #[cfg(feature = "tower")]
        if crate::tower::suppressed() {
            return;
        }
        let mut st = self.lock();
        if st.queue.len() >= self.opts.queue_capacity {
            st.queue.pop_front();
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
        if st.queue.is_empty() {
            st.oldest = Some(Instant::now());
        }
        st.queue.push_back(ev);
        let full = st.queue.len() >= self.opts.batch_size;
        drop(st);
        if full {
            self.wake.notify_one();
        }
    }

    pub(crate) fn finish_flush(&self, target: u64, ok: bool) {
        let mut st = self.lock();
        st.flushed = target;
        st.flushed_ok = ok;
        drop(st);
        self.idle.notify_all();
    }
}

impl Client {
    pub(crate) fn new(opts: Options) -> Self {
        let (Some(url), Some(_)) = (opts.ingest_url.as_deref(), opts.token.as_deref()) else {
            return Self(None);
        };
        let url = url.trim_end_matches('/');
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            eprintln!("sentori: ingest URL {url:?} is not an http(s) URL; reporting is off");
            return Self(None);
        }
        let shared = Arc::new(Shared {
            endpoint: format!("{url}/v1/events:batch"),
            heartbeat_endpoint: format!("{url}/v1/heartbeat/"),
            opts,
            state: Mutex::new(State::default()),
            wake: Condvar::new(),
            idle: Condvar::new(),
            dropped: AtomicU32::new(0),
            sender: OnceLock::new(),
            #[cfg(feature = "tower")]
            routes: crate::summary::Table::default(),
        });
        if crate::transport::spawn(&shared).is_err() {
            eprintln!("sentori: could not start the delivery thread; reporting is off");
            return Self(None);
        }
        Self(Some(shared))
    }

    /// Queue one check-in to the heartbeat monitor `monitor_id`, for example
    /// when a scheduled job finishes. Never blocks; [`flush`](Self::flush)
    /// waits until it is sent.
    pub fn heartbeat(&self, monitor_id: &str) {
        let Some(shared) = &self.0 else { return };
        let mut st = shared.lock();
        if st.beats.len() >= MAX_BEATS {
            st.beats.pop_front();
        }
        st.beats.push_back(monitor_id.to_owned());
        drop(st);
        shared.wake.notify_one();
    }

    /// Whether events are sent anywhere.
    #[must_use]
    pub fn is_enabled(&self) -> bool {
        self.0.is_some()
    }

    /// Report an error and its `source()` chain.
    pub fn capture_error(&self, err: &(dyn std::error::Error + 'static)) {
        if let Some(s) = &self.0 {
            let error = event::error_value(err, None);
            s.push(event::build(s, Kind::Error, None, error, None));
        }
    }

    /// Report a message: `Level::Error` becomes an error, `Level::Warn` a warning
    /// named by the message.
    pub fn capture_message(&self, level: Level, message: &str) {
        if let Some(s) = &self.0 {
            let ev = match level {
                Level::Error => {
                    let error =
                        serde_json::json!({ "type": "Error", "message": event::clip(message) });
                    event::build(s, Kind::Error, None, error, None)
                }
                Level::Warn => event::build(s, Kind::Warn, Some(message), Value::Null, None),
            };
            s.push(ev);
        }
    }

    /// Send everything queued so far and wait up to `timeout`. Returns `true`
    /// when all of it reached the server.
    #[allow(clippy::must_use_candidate)] // shutdown paths often ignore the answer
    pub fn flush(&self, timeout: Duration) -> bool {
        let Some(s) = &self.0 else { return true };
        // the sender cannot wait for itself
        if s.sender.get() == Some(&std::thread::current().id()) {
            return false;
        }
        let deadline = Instant::now() + timeout;
        let mut st = s.lock();
        st.flush_requested += 1;
        let ticket = st.flush_requested;
        s.wake.notify_one();
        while st.flushed < ticket {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            st = s
                .idle
                .wait_timeout(st, left)
                .map_or_else(|e| e.into_inner().0, |r| r.0);
        }
        st.flushed_ok
    }

    /// The client installed by [`init`](crate::init), or a disabled one.
    #[must_use]
    pub fn global() -> &'static Client {
        static DISABLED: Client = Client(None);
        crate::GLOBAL.get().unwrap_or(&DISABLED)
    }
}

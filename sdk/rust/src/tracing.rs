//! `tracing` layer: `ERROR` events become errors and `WARN` events warnings.
//!
//! ```no_run
//! use tracing_subscriber::prelude::*;
//! tracing_subscriber::registry().with(sentori::tracing::layer()).init();
//! ```
//!
//! The message and fields go into `payload.data`, the names of the enclosing
//! spans into `payload.data.spans`. A field named `error` recorded as an error
//! (`error = &e as &dyn std::error::Error`) becomes `payload.error`. Fields
//! whose names contain one of [`Options::redact_fields`](crate::Options) are
//! never sent.

use std::fmt::Write as _;

use serde_json::{Map, Value, json};
use tracing_core::field::{Field, Visit};
use tracing_core::{Event, Level, Subscriber};
use tracing_subscriber::layer::Context;
use tracing_subscriber::registry::LookupSpan;

use crate::Client;
use crate::client::Shared;
use crate::event::{self, Kind};
use crate::options::Level as MinLevel;

// the delivery path's own logging must never come back as events
const OWN_TARGETS: [&str; 4] = ["sentori", "ureq", "rustls", "flate2"];

/// The layer, reporting to the client installed by [`init`](crate::init).
#[must_use]
pub fn layer() -> SentoriLayer {
    SentoriLayer { _priv: () }
}

/// See [`layer`].
#[derive(Clone, Copy, Debug)]
pub struct SentoriLayer {
    _priv: (),
}

struct Fields<'a> {
    shared: &'a Shared,
    message: Option<String>,
    error: Option<Value>,
    data: Map<String, Value>,
}

impl Fields<'_> {
    fn put(&mut self, field: &Field, value: Value) {
        if field.name() == "message" {
            if let Value::String(s) = value {
                self.message = Some(s);
            }
        } else if event::allowed_field(self.shared, field.name()) {
            self.data.insert(field.name().to_owned(), value);
        }
    }
}

impl Visit for Fields<'_> {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        let mut s = String::new();
        let _ = write!(s, "{value:?}");
        self.put(field, Value::String(event::clip(&s)));
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        self.put(field, Value::String(event::clip(value)));
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.put(field, json!(value));
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.put(field, json!(value));
    }
    fn record_f64(&mut self, field: &Field, value: f64) {
        self.put(field, json!(value));
    }
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.put(field, json!(value));
    }
    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        if field.name() == "error" && self.error.is_none() {
            self.error = Some(event::error_value(value, None));
        } else {
            self.record_debug(field, &format_args!("{value}"));
        }
    }
}

fn is_own(target: &str) -> bool {
    OWN_TARGETS.iter().any(|own| {
        target == *own
            || target
                .strip_prefix(own)
                .is_some_and(|rest| rest.starts_with("::"))
    })
}

impl<S> tracing_subscriber::Layer<S> for SentoriLayer
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_event(&self, ev: &Event<'_>, ctx: Context<'_, S>) {
        let meta = ev.metadata();
        let kind = match *meta.level() {
            Level::ERROR => Kind::Error,
            Level::WARN => Kind::Warn,
            _ => return,
        };
        let Some(s) = &Client::global().0 else { return };
        if matches!(kind, Kind::Warn) && s.opts.min_level == MinLevel::Error
            || is_own(meta.target())
        {
            return;
        }
        let mut f = Fields {
            shared: s,
            message: None,
            error: None,
            data: Map::new(),
        };
        ev.record(&mut f);
        let message = f.message.unwrap_or_else(|| meta.name().to_owned());
        f.data.insert("target".into(), json!(meta.target()));
        if let (Some(file), Some(line)) = (meta.file(), meta.line()) {
            f.data
                .insert("location".into(), json!(format!("{file}:{line}")));
        }
        if let Some(scope) = ctx.event_scope(ev) {
            let spans: Vec<Value> = scope.from_root().map(|span| json!(span.name())).collect();
            f.data.insert("spans".into(), Value::Array(spans));
        }
        let built = if matches!(kind, Kind::Error) {
            {
                let error = match f.error {
                    // the log message says what failed; the error says why
                    Some(mut e) => {
                        e["message"] = json!(event::clip(&format!(
                            "{message}: {}",
                            e["message"].as_str().unwrap_or_default()
                        )));
                        e
                    }
                    None => json!({ "type": meta.target(), "message": event::clip(&message) }),
                };
                event::build(s, kind, None, error, Some(f.data))
            }
        } else {
            f.data
                .insert("message".into(), json!(event::clip(&message)));
            event::build(s, kind, Some(&message), Value::Null, Some(f.data))
        };
        s.push(built);
    }
}

#[cfg(test)]
mod tests {
    use super::is_own;

    #[test]
    fn own_targets_match_whole_path_segments() {
        assert!(is_own("ureq"));
        assert!(is_own("ureq::pool"));
        assert!(is_own("sentori::transport"));
        assert!(!is_own("sentori_app::orders"));
        assert!(!is_own("ureqx"));
    }
}

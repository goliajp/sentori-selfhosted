use serde_json::{Map, Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::client::Shared;

const MAX_TEXT: usize = 8 * 1024;

#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Error,
    Warn,
    #[cfg(feature = "tower")]
    Trace,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Error => "error",
            Kind::Warn => "warn",
            #[cfg(feature = "tower")]
            Kind::Trace => "trace",
        }
    }
}

/// Cut text to the server-friendly size on a char boundary.
pub(crate) fn clip(s: &str) -> String {
    if s.len() <= MAX_TEXT {
        return s.to_owned();
    }
    let mut end = MAX_TEXT;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

pub(crate) fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| String::from("1970-01-01T00:00:00Z"))
}

/// `payload.error` for an error and its source chain.
pub(crate) fn error_value(err: &(dyn std::error::Error + 'static), etype: Option<&str>) -> Value {
    let mut message = err.to_string();
    let mut source = err.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    json!({
        "type": etype.map_or_else(|| type_name_of(err), str::to_owned),
        "message": clip(&message),
    })
}

// `dyn Error` has no runtime type name; the Debug output of most error types
// starts with it (`Kind(...)`, `Error { .. }`), which is what users recognize.
fn type_name_of(err: &dyn std::error::Error) -> String {
    let debug = format!("{err:?}");
    let name: String = debug
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == ':')
        .collect();
    if name.is_empty() {
        "Error".into()
    } else {
        name
    }
}

/// One wire event. `error` is `payload.error` (or null), `data` is
/// `payload.data` (or null).
pub(crate) fn build(
    s: &Shared,
    kind: Kind,
    name: Option<&str>,
    error: Value,
    data: Option<Map<String, Value>>,
) -> Value {
    let mut payload = Map::new();
    let mut service = Map::new();
    service.insert("name".into(), Value::String(s.opts.service.clone()));
    if let Some(i) = &s.opts.instance {
        service.insert("instance".into(), Value::String(i.clone()));
    }
    payload.insert("service".into(), Value::Object(service));
    payload.insert("runtime".into(), json!({ "name": "rust" }));
    if !error.is_null() {
        payload.insert("error".into(), error);
    }
    if let Some(d) = data {
        payload.insert("data".into(), Value::Object(d));
    }
    #[cfg(feature = "tower")]
    if !matches!(kind, Kind::Trace)
        && let Some(request) = crate::tower::current_request()
    {
        payload.insert("request".into(), request);
    }
    let mut ev = json!({
        "id": uuid::Uuid::now_v7().to_string(),
        "kind": kind.as_str(),
        "occurredAt": now_rfc3339(),
        "platform": "server",
        "release": s.opts.release,
        "environment": s.opts.environment,
        "payload": payload,
    });
    if let Some(n) = name {
        ev["name"] = Value::String(clip(n));
    }
    ev
}

/// Whether a field may be sent.
#[cfg(feature = "tracing")]
pub(crate) fn allowed_field(s: &Shared, field: &str) -> bool {
    let lower = field.to_ascii_lowercase();
    !s.opts
        .redact_fields
        .iter()
        .any(|r| lower.contains(r.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct Outer(std::io::Error);
    impl std::fmt::Display for Outer {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("could not load config")
        }
    }
    impl std::error::Error for Outer {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    #[test]
    fn the_source_chain_reaches_the_message() {
        let err = Outer(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "no such file",
        ));
        let v = error_value(&err, None);
        assert_eq!(v["type"], "Outer");
        assert_eq!(v["message"], "could not load config: no such file");
    }

    #[test]
    fn clipping_keeps_a_char_boundary() {
        let long = "é".repeat(MAX_TEXT);
        let clipped = clip(&long);
        assert!(clipped.len() <= MAX_TEXT + '…'.len_utf8());
        assert!(clipped.ends_with('…'));
    }
}

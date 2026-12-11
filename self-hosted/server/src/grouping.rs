//! Which issue an event belongs to: the group title, the fingerprint input
//! per kind, and the fingerprint itself. Shared by ingest and the
//! backfill-split tool so both derive the exact same key.

use serde_json::Value;

use crate::pipeline::{IncomingEvent, IngestError, Kind};

fn error_identity(ev: &IncomingEvent) -> (String, String, String) {
    let err = ev.payload.get("error");
    let etype = err
        .and_then(|e| e.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("Error");
    let message = err
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if etype == "Http5xx"
        && ev.platform == "server"
        && let Some(route) = failing_route(&ev.payload)
    {
        return (
            route.clone(),
            message.to_string(),
            format!("error\x1fHttp5xx\x1f{route}"),
        );
    }
    // In-app frames of the (already symbolicated) stack.
    let frames = err.and_then(|e| e.get("stack")).and_then(Value::as_array);
    if etype == "NativeCrash"
        && ev.platform == "android"
        && let Some(signal) = ev
            .payload
            .pointer("/exitInfo/signal/name")
            .and_then(Value::as_str)
        && let Some(stack) = frames
        && let Some(frame) = stack
            .iter()
            .find(|f| f.get("inApp") == Some(&Value::Bool(true)))
            .or(stack.first())
        && let Some(function) = frame.get("function").and_then(Value::as_str)
    {
        let title = format!("{signal} in {function}");
        return (
            title.clone(),
            message.to_string(),
            format!("native-crash\x1f{title}"),
        );
    }
    let mut sig = String::new();
    if let Some(frames) = frames {
        for f in frames {
            if f.get("inApp").and_then(Value::as_bool) == Some(true) {
                let file = f.get("file").and_then(Value::as_str).unwrap_or("?");
                let func = f.get("function").and_then(Value::as_str).unwrap_or("?");
                sig.push_str(file);
                sig.push(':');
                sig.push_str(func);
                sig.push('\n');
            }
        }
    }
    // No in-app frames (dev-client bundles mark everything
    // out-of-app): function names survive bundle line drift
    // where file URLs and line numbers don't.
    if sig.is_empty()
        && let Some(frames) = frames
    {
        for f in frames {
            if let Some(func) = f.get("function").and_then(Value::as_str) {
                sig.push_str(func);
                sig.push('\n');
            }
        }
    }
    // Last resort: type + message — with volatile fragments
    // (timestamps, ids, counts) collapsed, or a message that
    // embeds a timestamp opens a fresh issue per occurrence.
    let fp_input = if sig.is_empty() {
        format!("error\x1f{etype}\x1f{}", collapse_numbers(message))
    } else {
        format!("error\x1f{etype}\x1f{sig}")
    };
    (etype.to_string(), message.to_string(), fp_input)
}

/// A 5xx answer without an underlying error groups per route, not per
/// message: `method route status` from `payload.request`.
fn failing_route(payload: &Value) -> Option<String> {
    let request = payload.get("request")?;
    let method = request.get("method")?.as_str()?;
    let route = request.get("route")?.as_str()?;
    let status = request.get("status")?.as_u64()?;
    Some(format!("{method} {route} {status}"))
}

/// Group title + fingerprint input, derived per kind. Two services never
/// share an issue: a server event's input starts with its service name,
/// which ingest has already required.
pub fn group_identity(ev: &IncomingEvent) -> Result<(String, String, String), IngestError> {
    let (title, message, fp_input) = kind_identity(ev)?;
    let service = (ev.platform == "server")
        .then(|| ev.payload.pointer("/service/name").and_then(Value::as_str))
        .flatten();
    Ok(match service {
        Some(name) => (title, message, format!("service\x1f{name}\x1f{fp_input}")),
        None => (title, message, fp_input),
    })
}

fn kind_identity(ev: &IncomingEvent) -> Result<(String, String, String), IngestError> {
    match ev.kind {
        Kind::Error => Ok(error_identity(ev)),
        Kind::Warn => {
            let name = ev
                .name
                .as_deref()
                .ok_or(IngestError::Invalid("warn requires name"))?;
            let screen = ev
                .surface
                .get("screen")
                .and_then(Value::as_str)
                .unwrap_or("");
            let element = ev
                .surface
                .get("element")
                .and_then(Value::as_str)
                .unwrap_or("");
            Ok((
                name.to_string(),
                String::new(),
                format!("warn\x1f{name}\x1f{screen}\x1f{element}"),
            ))
        }
        Kind::Trace | Kind::Assert => {
            let name = ev
                .name
                .as_deref()
                .ok_or(IngestError::Invalid("trace/assert requires name"))?;
            Ok((
                name.to_string(),
                String::new(),
                format!("{}\x1f{name}", ev.kind.as_db_str()),
            ))
        }
        Kind::Probe => {
            let r = ev
                .name
                .as_deref()
                .ok_or(IngestError::Invalid("probe requires ref"))?;
            Ok((r.to_string(), String::new(), format!("probe\x1f{r}")))
        }
    }
}

/// The grouping key. Environment and platform split the
/// aggregation: a staging occurrence is not the production case,
/// and an iOS error is not the Android one. Release deliberately
/// does NOT — the resolve/regression narrative is cross-release.
/// Shared by ingest and the backfill-split tool so both derive the
/// exact same key.
pub fn compute_fingerprint(environment: &str, platform: &str, fp_input: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(environment.as_bytes());
    h.update(b"\x1f");
    h.update(platform.as_bytes());
    h.update(b"\x1f");
    h.update(fp_input.as_bytes());
    // 16 bytes / 32 hex chars — grouping key, not a secret.
    hex::encode(&h.finalize()[..16])
}

/// Replace every digit run with `#` so messages that differ only in
/// volatile fragments (timestamps, ids, counts) group together.
fn collapse_numbers(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut in_digits = false;
    for c in msg.chars() {
        if c.is_ascii_digit() {
            if !in_digits {
                out.push('#');
                in_digits = true;
            }
        } else {
            in_digits = false;
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn error_event(message: &str, in_app: bool) -> IncomingEvent {
        IncomingEvent {
            id: uuid::Uuid::now_v7(),
            project_id: uuid::Uuid::now_v7(),
            kind: Kind::Error,
            occurred_at: time::OffsetDateTime::now_utc(),
            platform: "ios".into(),
            release: "t@1".into(),
            environment: "test".into(),
            name: None,
            surface: json!({}),
            user_key: None,
            payload: json!({
                "error": {
                    "type": "Error",
                    "message": message,
                    "stack": [
                        { "file": "http://192.168.0.2:8081/bundle", "function": "boom", "line": 721_422, "inApp": in_app },
                        { "file": "http://192.168.0.2:8081/bundle", "function": "press", "line": 721_001, "inApp": in_app }
                    ]
                }
            }),
        }
    }

    #[test]
    fn dev_bundle_stacks_group_despite_timestamped_messages() -> Result<(), IngestError> {
        let a = group_identity(&error_event("smoke @ 2026-07-31T16:24:08.939Z", false))?;
        let b = group_identity(&error_event("smoke @ 2026-07-31T16:25:47.573Z", false))?;
        assert_eq!(a.2, b.2, "same stack shape must share a fingerprint");
        Ok(())
    }

    #[test]
    fn android_native_groups_by_signal_and_crashing_function() -> Result<(), IngestError> {
        let make = |signal: &str, function: &str| IncomingEvent {
            platform: "android".into(),
            payload: json!({
                "exitInfo": {"signal": {"name": signal}},
                "error": {"type": "NativeCrash", "stack": [
                    {"function": "libc.so!abort"},
                    {"function": function, "inApp": true}
                ]}
            }),
            ..error_event("crash", false)
        };
        let group = group_identity(&make("SIGABRT", "libapp.so!render"))?;
        assert_eq!(group.0, "SIGABRT in libapp.so!render");
        assert_ne!(
            group.2,
            group_identity(&make("SIGSEGV", "libapp.so!render"))?.2
        );
        assert_ne!(
            group.2,
            group_identity(&make("SIGABRT", "libapp.so!load"))?.2
        );
        Ok(())
    }

    #[test]
    fn stackless_messages_collapse_volatile_numbers() -> Result<(), IngestError> {
        let mk = |msg: &str| IncomingEvent {
            payload: json!({ "error": { "type": "Error", "message": msg } }),
            ..error_event(msg, false)
        };
        let a = group_identity(&mk("timeout after 1500ms"))?;
        let b = group_identity(&mk("timeout after 3200ms"))?;
        assert_eq!(a.2, b.2);
        Ok(())
    }

    fn server_event(service: &str, payload: serde_json::Value) -> IncomingEvent {
        let mut payload = payload;
        payload["service"] = json!({ "name": service });
        IncomingEvent {
            platform: "server".into(),
            payload,
            ..error_event("m", true)
        }
    }

    #[test]
    fn services_never_share_an_issue() -> Result<(), IngestError> {
        let stack = json!({ "error": { "type": "Error", "message": "m", "stack": [
            { "file": "src/db.rs", "function": "query", "inApp": true }
        ] } });
        let a = group_identity(&server_event("madpush", stack.clone()))?;
        let b = group_identity(&server_event("insight-push", stack.clone()))?;
        assert_ne!(a.2, b.2);
        assert_eq!(a.2, group_identity(&server_event("madpush", stack))?.2);
        Ok(())
    }

    #[test]
    fn http_5xx_groups_per_failing_route() -> Result<(), IngestError> {
        let failure = |message: &str, route: &str, status: u64| {
            server_event(
                "madpush",
                json!({
                    "error": { "type": "Http5xx", "message": message },
                    "request": { "method": "POST", "route": route, "status": status, "durationMs": 12 }
                }),
            )
        };
        let a = group_identity(&failure("upstream reset 1", "/v1/push/{id}", 502))?;
        assert_eq!(a.0, "POST /v1/push/{id} 502");
        assert_eq!(
            a.2,
            group_identity(&failure("timeout 9", "/v1/push/{id}", 502))?.2
        );
        assert_ne!(a.2, group_identity(&failure("x", "/v1/push/{id}", 503))?.2);
        assert_ne!(a.2, group_identity(&failure("x", "/v1/devices", 502))?.2);
        Ok(())
    }

    #[test]
    fn client_platforms_keep_their_fingerprint_input() -> Result<(), IngestError> {
        let mut ev = error_event("m", true);
        ev.payload["service"] = json!({ "name": "ignored" });
        let (_, _, fp_input) = group_identity(&ev)?;
        assert!(fp_input.starts_with("error\x1f"));
        Ok(())
    }

    #[test]
    fn in_app_frames_still_take_priority() -> Result<(), IngestError> {
        let a = group_identity(&error_event("m1", true))?;
        let b = group_identity(&error_event("m2", true))?;
        assert_eq!(a.2, b.2);
        Ok(())
    }
}

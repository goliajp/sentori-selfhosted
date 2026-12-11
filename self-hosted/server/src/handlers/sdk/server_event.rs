//! Events from server-side services (`platform: "server"`).
//!
//! A service names itself in `payload.service.name`. That name is the
//! service's identity: it becomes the app identifier, so each service is
//! one app of the project, and it is part of the grouping key.

use serde_json::{Value, json};

const MAX_NAME: usize = 200;

/// Require the service name and make it the app identifier.
pub fn adopt(payload: &mut Value) -> Result<(), &'static str> {
    let name = payload
        .pointer("/service/name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|n| !n.is_empty() && n.chars().count() <= MAX_NAME && !n.chars().any(char::is_control))
        .ok_or("server events require payload.service.name: 1 to 200 characters, no control characters")?
        .to_owned();
    let Some(object) = payload.as_object_mut() else {
        return Err("payload must be an object");
    };
    let app = object.entry("app").or_insert_with(|| json!({}));
    if !app.is_object() {
        *app = json!({});
    }
    app["identifier"] = Value::String(name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::adopt;
    use serde_json::json;

    #[test]
    fn the_service_name_becomes_the_app_identifier() {
        let mut payload = json!({ "service": { "name": " madpush ", "instance": "push-7f9c" } });
        assert_eq!(adopt(&mut payload), Ok(()));
        assert_eq!(payload["app"]["identifier"], "madpush");
        assert_eq!(payload["service"]["instance"], "push-7f9c");
    }

    #[test]
    fn a_service_name_overrides_a_claimed_app_identifier() {
        let mut payload = json!({ "service": { "name": "madpush" }, "app": { "identifier": "other", "version": "1" } });
        assert_eq!(adopt(&mut payload), Ok(()));
        assert_eq!(
            payload["app"],
            json!({ "identifier": "madpush", "version": "1" })
        );
    }

    #[test]
    fn a_missing_or_unusable_name_is_refused() {
        for payload in [
            json!({}),
            json!({ "service": {} }),
            json!({ "service": { "name": 7 } }),
            json!({ "service": { "name": "  " } }),
            json!({ "service": { "name": "a\nb" } }),
            json!({ "service": { "name": "x".repeat(201) } }),
        ] {
            let mut payload = payload;
            assert!(adopt(&mut payload).is_err(), "{payload}");
        }
    }
}

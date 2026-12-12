//! Attribute lookups and the resource attributes every translated event carries.

use opentelemetry_proto::tonic::common::v1::{AnyValue, KeyValue, any_value::Value as Any};
use opentelemetry_proto::tonic::resource::v1::Resource;
use serde_json::{Map, Value, json};

const MAX_SERVICE_NAME: usize = 200;

pub fn get<'a>(attrs: &'a [KeyValue], key: &str) -> Option<&'a Any> {
    attrs
        .iter()
        .find(|kv| kv.key == key)
        .and_then(|kv| kv.value.as_ref())
        .and_then(|v| v.value.as_ref())
}

/// A scalar attribute as text; arrays, maps and bytes are not names.
pub fn text(attrs: &[KeyValue], key: &str) -> Option<String> {
    match get(attrs, key)? {
        Any::StringValue(s) => Some(s.clone()),
        Any::IntValue(i) => Some(i.to_string()),
        Any::DoubleValue(d) => Some(d.to_string()),
        Any::BoolValue(b) => Some(b.to_string()),
        _ => None,
    }
}

pub fn int(attrs: &[KeyValue], key: &str) -> Option<i64> {
    match get(attrs, key)? {
        Any::IntValue(i) => Some(*i),
        Any::StringValue(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// The first of several attribute names that is present: semantic
/// conventions renamed some keys, and exporters in the field send either.
pub fn first_text(attrs: &[KeyValue], keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| text(attrs, key))
}

pub fn first_int(attrs: &[KeyValue], keys: &[&str]) -> Option<i64> {
    keys.iter().find_map(|key| int(attrs, key))
}

pub fn to_json(value: &AnyValue) -> Value {
    match value.value.as_ref() {
        None | Some(Any::StringValueStrindex(_)) => Value::Null,
        Some(Any::StringValue(s)) => Value::String(s.clone()),
        Some(Any::BoolValue(b)) => Value::Bool(*b),
        Some(Any::IntValue(i)) => json!(i),
        Some(Any::DoubleValue(d)) => json!(d),
        Some(Any::ArrayValue(a)) => Value::Array(a.values.iter().map(to_json).collect()),
        Some(Any::KvlistValue(list)) => Value::Object(
            list.values
                .iter()
                .map(|kv| {
                    (
                        kv.key.clone(),
                        kv.value.as_ref().map_or(Value::Null, to_json),
                    )
                })
                .collect(),
        ),
        Some(Any::BytesValue(b)) => json!(format!("<{} bytes>", b.len())),
    }
}

/// Who sent a group of records, from the resource attributes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Origin {
    pub service: String,
    pub instance: Option<String>,
    pub environment: String,
    pub release: String,
    pub runtime: Option<String>,
}

impl Origin {
    /// `None` when `service.name` is missing or unusable: a server event
    /// cannot be stored without a service.
    pub fn of(resource: Option<&Resource>) -> Option<Self> {
        let attrs = resource.map_or(&[][..], |r| r.attributes.as_slice());
        let service = text(attrs, "service.name")?.trim().to_owned();
        if service.is_empty()
            || service.chars().count() > MAX_SERVICE_NAME
            || service.chars().any(char::is_control)
        {
            return None;
        }
        Some(Self {
            service,
            instance: text(attrs, "service.instance.id"),
            environment: first_text(
                attrs,
                &["deployment.environment.name", "deployment.environment"],
            )
            .unwrap_or_default(),
            release: text(attrs, "service.version").unwrap_or_default(),
            runtime: text(attrs, "telemetry.sdk.language"),
        })
    }

    /// The payload fields every event from this origin starts with.
    pub fn payload(&self) -> Map<String, Value> {
        let mut service = json!({ "name": self.service });
        if let Some(instance) = &self.instance {
            service["instance"] = json!(instance);
        }
        let mut payload = Map::new();
        payload.insert("service".into(), service);
        if let Some(runtime) = &self.runtime {
            payload.insert("runtime".into(), json!({ "name": runtime }));
        }
        payload
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry_proto::tonic::common::v1::AnyValue;

    fn kv(key: &str, value: Any) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: Some(AnyValue { value: Some(value) }),
            ..Default::default()
        }
    }

    #[test]
    fn origin_reads_both_environment_names_and_requires_a_service() -> Result<(), &'static str> {
        let resource = |attrs: Vec<KeyValue>| Resource {
            attributes: attrs,
            ..Default::default()
        };
        let old = resource(vec![
            kv("service.name", Any::StringValue(" checkout ".into())),
            kv("deployment.environment", Any::StringValue("staging".into())),
            kv("service.version", Any::StringValue("2.1.0".into())),
        ]);
        let origin = Origin::of(Some(&old)).ok_or("no origin")?;
        assert_eq!(
            (
                origin.service.as_str(),
                origin.environment.as_str(),
                origin.release.as_str()
            ),
            ("checkout", "staging", "2.1.0")
        );
        let new = resource(vec![
            kv("service.name", Any::StringValue("checkout".into())),
            kv(
                "deployment.environment.name",
                Any::StringValue("production".into()),
            ),
            kv("deployment.environment", Any::StringValue("staging".into())),
        ]);
        assert_eq!(
            Origin::of(Some(&new)).ok_or("no origin")?.environment,
            "production"
        );
        assert_eq!(Origin::of(None), None);
        assert_eq!(
            Origin::of(Some(&resource(vec![kv(
                "service.name",
                Any::StringValue("a\nb".into())
            )]))),
            None
        );
        Ok(())
    }

    #[test]
    fn status_codes_sent_as_strings_still_read_as_numbers() {
        let attrs = vec![kv("http.status_code", Any::StringValue("503".into()))];
        assert_eq!(
            first_int(&attrs, &["http.response.status_code", "http.status_code"]),
            Some(503)
        );
    }
}

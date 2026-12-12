//! OTLP log records: ERROR and above become `error` events, WARN becomes
//! `warn`. Lower severities are accepted and not stored; log storage is a
//! later stage.

use opentelemetry_proto::tonic::collector::logs::v1::ExportLogsServiceRequest;
use opentelemetry_proto::tonic::logs::v1::LogRecord;
use prost::Message;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::Translated;
use super::attrs::{self, Origin};
use super::stacktrace;
use super::wire::{self, Draft};

const ERROR: i32 = 17;
const WARN: i32 = 13;

#[derive(Debug, PartialEq, Eq)]
enum Level {
    Error,
    Warn,
}

fn level(record: &LogRecord) -> Option<Level> {
    if record.severity_number >= ERROR {
        return Some(Level::Error);
    }
    if record.severity_number >= WARN {
        return Some(Level::Warn);
    }
    if record.severity_number > 0 {
        return None;
    }
    // severity_number unset: fall back to the text the logger printed
    match record.severity_text.trim().to_ascii_uppercase().as_str() {
        "ERROR" | "FATAL" | "CRITICAL" | "SEVERE" | "PANIC" => Some(Level::Error),
        "WARN" | "WARNING" => Some(Level::Warn),
        _ => None,
    }
}

pub fn translate(request: &ExportLogsServiceRequest, project: Uuid) -> Translated {
    let mut out = Translated::default();
    for resource in &request.resource_logs {
        let records = resource
            .scope_logs
            .iter()
            .map(|s| s.log_records.len())
            .sum::<usize>();
        out.records += records;
        let Some(origin) = Origin::of(resource.resource.as_ref()) else {
            out.reject(records, "resource without a usable service.name");
            continue;
        };
        for record in resource.scope_logs.iter().flat_map(|s| &s.log_records) {
            if let Some(event) = event(&origin, project, record) {
                out.events.push(event);
            }
        }
    }
    out
}

fn event(origin: &Origin, project: Uuid, record: &LogRecord) -> Option<Value> {
    let level = level(record)?;
    let a = &record.attributes;
    let body = match record.body.as_ref().map(attrs::to_json) {
        Some(Value::String(s)) => s,
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    };
    let exception_message = attrs::text(a, "exception.message");
    let message = wire::message(if body.is_empty() {
        exception_message.as_deref().unwrap_or_default()
    } else {
        &body
    });
    let occurred_at = wire::time(if record.time_unix_nano > 0 {
        record.time_unix_nano
    } else {
        record.observed_time_unix_nano
    });
    let id = wire::id(
        project,
        &[origin.service.as_bytes(), &record.encode_to_vec()].concat(),
    );
    let mut payload = Map::new();
    if !record.trace_id.is_empty() {
        payload.insert("traceId".into(), json!(hex(&record.trace_id)));
    }
    let (kind, name) = match level {
        Level::Error => {
            let mut error = json!({
                "type": attrs::text(a, "exception.type").unwrap_or_else(|| "Error".into()),
                "message": exception_message.map_or_else(|| message.clone(), |m| wire::message(&m)),
            });
            if let Some(text) = attrs::text(a, "exception.stacktrace") {
                let frames = stacktrace::frames(&text);
                if !frames.is_empty() {
                    error["stack"] = Value::Array(frames);
                }
            }
            payload.insert("error".into(), error);
            ("error", None)
        }
        Level::Warn => {
            let name = if record.event_name.is_empty() {
                wire::name_of(&message)
            } else {
                wire::clip(&record.event_name, 200)
            };
            (
                "warn",
                Some(if name.is_empty() {
                    "warning".into()
                } else {
                    name
                }),
            )
        }
    };
    payload.insert("message".into(), json!(message));
    Some(
        Draft {
            origin,
            id,
            kind,
            occurred_at,
            name,
            payload,
        }
        .into_json(),
    )
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry_proto::tonic::common::v1::{AnyValue, KeyValue, any_value::Value as Any};
    use opentelemetry_proto::tonic::logs::v1::{ResourceLogs, ScopeLogs};
    use opentelemetry_proto::tonic::resource::v1::Resource;

    fn kv(key: &str, value: &str) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: Some(AnyValue {
                value: Some(Any::StringValue(value.into())),
            }),
            ..Default::default()
        }
    }

    fn request(service: Option<&str>, records: Vec<LogRecord>) -> ExportLogsServiceRequest {
        let attributes = service
            .map(|s| vec![kv("service.name", s)])
            .unwrap_or_default();
        ExportLogsServiceRequest {
            resource_logs: vec![ResourceLogs {
                resource: Some(Resource {
                    attributes,
                    ..Default::default()
                }),
                scope_logs: vec![ScopeLogs {
                    log_records: records,
                    ..Default::default()
                }],
                ..Default::default()
            }],
        }
    }

    fn record(severity: i32, body: &str, attributes: Vec<KeyValue>) -> LogRecord {
        LogRecord {
            time_unix_nano: 1_700_000_000_000_000_000,
            severity_number: severity,
            body: Some(AnyValue {
                value: Some(Any::StringValue(body.into())),
            }),
            attributes,
            ..Default::default()
        }
    }

    #[test]
    fn severity_decides_the_kind_and_info_is_not_stored() {
        let out = translate(
            &request(
                Some("checkout"),
                vec![
                    record(9, "started", vec![]),
                    record(13, "retry 3 of 5", vec![]),
                    record(
                        17,
                        "payment failed",
                        vec![
                            kv("exception.type", "java.lang.IllegalStateException"),
                            kv(
                                "exception.stacktrace",
                                "x\n\tat com.shop.Pay.run(Pay.java:9)",
                            ),
                        ],
                    ),
                ],
            ),
            Uuid::nil(),
        );
        assert_eq!((out.records, out.rejected, out.events.len()), (3, 0, 2));
        assert_eq!(out.events[0]["kind"], "warn");
        assert_eq!(out.events[0]["name"], "retry # of #");
        let error = &out.events[1];
        assert_eq!(error["kind"], "error");
        assert_eq!(error["platform"], "server");
        assert_eq!(error["payload"]["service"]["name"], "checkout");
        assert_eq!(
            error["payload"]["error"]["type"],
            "java.lang.IllegalStateException"
        );
        assert_eq!(error["payload"]["error"]["message"], "payment failed");
        assert_eq!(error["payload"]["error"]["stack"][0]["line"], 9);
    }

    #[test]
    fn severity_text_is_read_when_the_number_is_unset() {
        let mut r = record(0, "boom", vec![]);
        r.severity_text = "error".into();
        assert_eq!(level(&r), Some(Level::Error));
        r.severity_text = "info".into();
        assert_eq!(level(&r), None);
    }

    #[test]
    fn a_resource_without_a_service_is_rejected_whole() {
        let out = translate(
            &request(None, vec![record(17, "a", vec![]), record(9, "b", vec![])]),
            Uuid::nil(),
        );
        assert_eq!((out.records, out.rejected, out.events.len()), (2, 2, 0));
        assert!(out.reason.is_some());
    }

    #[test]
    fn the_same_record_maps_to_the_same_id() {
        let a = translate(
            &request(Some("s"), vec![record(17, "boom", vec![])]),
            Uuid::nil(),
        );
        let b = translate(
            &request(Some("s"), vec![record(17, "boom", vec![])]),
            Uuid::nil(),
        );
        assert_eq!(a.events[0]["id"], b.events[0]["id"]);
    }
}

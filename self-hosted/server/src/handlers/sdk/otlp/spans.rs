//! OTLP spans: `exception` span events become `error` events; SERVER spans
//! become samples for the per-minute `http.server` summaries. Spans are not
//! stored.

use opentelemetry_proto::tonic::collector::trace::v1::ExportTraceServiceRequest;
use opentelemetry_proto::tonic::trace::v1::{Span, span::Event, span::SpanKind};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::Translated;
use super::attrs::{self, Origin};
use super::logs::hex;
use super::stacktrace;
use super::summaries::Sample;
use super::wire::{self, Draft};

const METHOD: [&str; 2] = ["http.request.method", "http.method"];
const STATUS: [&str; 2] = ["http.response.status_code", "http.status_code"];

pub fn translate(request: &ExportTraceServiceRequest, project: Uuid) -> Translated {
    let mut out = Translated::default();
    for resource in &request.resource_spans {
        let spans: Vec<&Span> = resource.scope_spans.iter().flat_map(|s| &s.spans).collect();
        let records = spans.iter().map(|s| 1 + s.events.len()).sum::<usize>();
        out.records += records;
        let Some(origin) = Origin::of(resource.resource.as_ref()) else {
            out.reject(records, "resource without a usable service.name");
            continue;
        };
        for span in spans {
            let request = Request::of(span);
            if span.kind == SpanKind::Server as i32
                && let Some(sample) = request.sample(&origin, span)
            {
                out.samples.push(sample);
            }
            for (index, event) in span.events.iter().enumerate() {
                if event.name == "exception" {
                    out.events
                        .push(error(&origin, project, span, &request, index, event));
                }
            }
        }
    }
    out
}

struct Request {
    method: Option<String>,
    route: Option<String>,
    status: Option<i64>,
    duration_ms: f64,
}

impl Request {
    fn of(span: &Span) -> Self {
        let a = &span.attributes;
        let nanos = span
            .end_time_unix_nano
            .saturating_sub(span.start_time_unix_nano);
        #[allow(
            clippy::cast_precision_loss,
            reason = "a span is far shorter than 2^52 ns"
        )]
        let duration_ms = nanos as f64 / 1e6;
        Self {
            method: attrs::first_text(a, &METHOD).map(|m| m.to_ascii_uppercase()),
            route: attrs::text(a, "http.route"),
            status: attrs::first_int(a, &STATUS),
            duration_ms,
        }
    }

    /// A server span without a route template is left out: its name is
    /// often the raw path, and one summary per path would grow without bound.
    fn sample(&self, origin: &Origin, span: &Span) -> Option<Sample> {
        Some(Sample {
            origin: origin.clone(),
            method: self.method.clone()?,
            route: self.route.clone()?,
            minute: wire::time(span.start_time_unix_nano)
                .unix_timestamp()
                .div_euclid(60),
            duration_ms: self.duration_ms,
            server_error: self.status.is_some_and(|s| (500..600).contains(&s)),
        })
    }

    fn payload(&self, trace_id: &[u8]) -> Value {
        let mut request = Map::new();
        if let Some(method) = &self.method {
            request.insert("method".into(), json!(method));
        }
        if let Some(route) = &self.route {
            request.insert("route".into(), json!(route));
        }
        if let Some(status) = self.status {
            request.insert("status".into(), json!(status));
        }
        request.insert("durationMs".into(), json!(self.duration_ms.round()));
        if !trace_id.is_empty() {
            request.insert("requestId".into(), json!(hex(trace_id)));
        }
        Value::Object(request)
    }
}

fn error(
    origin: &Origin,
    project: Uuid,
    span: &Span,
    request: &Request,
    index: usize,
    event: &Event,
) -> Value {
    let a = &event.attributes;
    let message = wire::message(&attrs::text(a, "exception.message").unwrap_or_default());
    let mut error = json!({
        "type": attrs::text(a, "exception.type").unwrap_or_else(|| "Error".into()),
        "message": message,
    });
    if let Some(text) = attrs::text(a, "exception.stacktrace") {
        let frames = stacktrace::frames(&text);
        if !frames.is_empty() {
            error["stack"] = Value::Array(frames);
        }
    }
    let key = [
        origin.service.as_bytes(),
        &span.trace_id,
        &span.span_id,
        &event.time_unix_nano.to_be_bytes(),
        &index.to_be_bytes(),
    ]
    .concat();
    let mut payload = Map::new();
    payload.insert("error".into(), error);
    payload.insert("request".into(), request.payload(&span.trace_id));
    payload.insert("message".into(), json!(message));
    Draft {
        origin,
        id: wire::id(project, &key),
        kind: "error",
        occurred_at: wire::time(event.time_unix_nano),
        name: None,
        payload,
    }
    .into_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry_proto::tonic::common::v1::{AnyValue, KeyValue, any_value::Value as Any};
    use opentelemetry_proto::tonic::resource::v1::Resource;
    use opentelemetry_proto::tonic::trace::v1::{ResourceSpans, ScopeSpans};

    fn kv(key: &str, value: Any) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: Some(AnyValue { value: Some(value) }),
            ..Default::default()
        }
    }

    fn server_span(status: i64, events: Vec<Event>) -> Span {
        Span {
            trace_id: vec![0xab; 16],
            span_id: vec![1; 8],
            kind: SpanKind::Server as i32,
            start_time_unix_nano: 1_700_000_000_000_000_000,
            end_time_unix_nano: 1_700_000_000_250_000_000,
            attributes: vec![
                kv("http.request.method", Any::StringValue("post".into())),
                kv("http.route", Any::StringValue("/orders/{id}".into())),
                kv("http.response.status_code", Any::IntValue(status)),
            ],
            events,
            ..Default::default()
        }
    }

    fn request(spans: Vec<Span>) -> ExportTraceServiceRequest {
        ExportTraceServiceRequest {
            resource_spans: vec![ResourceSpans {
                resource: Some(Resource {
                    attributes: vec![kv("service.name", Any::StringValue("api".into()))],
                    ..Default::default()
                }),
                scope_spans: vec![ScopeSpans {
                    spans,
                    ..Default::default()
                }],
                ..Default::default()
            }],
        }
    }

    #[test]
    fn server_spans_become_samples_and_exceptions_become_errors() {
        let exception = Event {
            time_unix_nano: 1_700_000_000_100_000_000,
            name: "exception".into(),
            attributes: vec![
                kv("exception.type", Any::StringValue("ValueError".into())),
                kv("exception.message", Any::StringValue("bad sku".into())),
            ],
            ..Default::default()
        };
        let out = translate(
            &request(vec![
                server_span(500, vec![exception]),
                server_span(200, vec![]),
            ]),
            Uuid::nil(),
        );
        assert_eq!(
            (out.records, out.events.len(), out.samples.len()),
            (3, 1, 2)
        );
        assert!(out.samples[0].server_error && !out.samples[1].server_error);
        assert_eq!(
            (
                out.samples[0].method.as_str(),
                out.samples[0].route.as_str()
            ),
            ("POST", "/orders/{id}")
        );
        assert!((out.samples[0].duration_ms - 250.0).abs() < 1e-9);
        let error = &out.events[0];
        assert_eq!(error["payload"]["error"]["type"], "ValueError");
        assert_eq!(error["payload"]["request"]["route"], "/orders/{id}");
        assert_eq!(error["payload"]["request"]["status"], 500);
        assert_eq!(error["payload"]["request"]["requestId"], "ab".repeat(16));
    }

    #[test]
    fn spans_without_a_route_or_of_other_kinds_are_not_sampled() {
        let mut no_route = server_span(200, vec![]);
        no_route.attributes.retain(|kv| kv.key != "http.route");
        let mut client = server_span(200, vec![]);
        client.kind = SpanKind::Client as i32;
        assert!(
            translate(&request(vec![no_route, client]), Uuid::nil())
                .samples
                .is_empty()
        );
    }
}

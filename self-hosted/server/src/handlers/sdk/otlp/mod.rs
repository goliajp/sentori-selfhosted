//! OTLP/HTTP intake: `POST /v1/otlp/v1/logs` and `POST /v1/otlp/v1/traces`.
//!
//! The Sentori wire format stays as it is. Logs and traces from an
//! OpenTelemetry SDK or Collector are translated here into `server` events
//! and stored through the same step as `/v1/events:batch`. Protobuf and JSON
//! bodies are accepted (gzip is inflated by the ingest router), and the
//! answer uses the request's encoding.

pub mod attrs;
mod logs;
mod spans;
mod stacktrace;
pub mod summaries;
mod wire;

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use opentelemetry_proto::tonic::collector::logs::v1::{
    ExportLogsPartialSuccess, ExportLogsServiceRequest, ExportLogsServiceResponse,
};
use opentelemetry_proto::tonic::collector::trace::v1::{
    ExportTracePartialSuccess, ExportTraceServiceRequest, ExportTraceServiceResponse,
};
use prost::Message;
use sentori_ingest_token::IngestContext;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::events_batch::{Outcome, ingest_one};
use crate::state::AppState;

/// Records in one request: log records, span events and server spans.
const MAX_RECORDS: usize = 1_000;
pub const MAX_BODY: usize = 4 * 1024 * 1024;

/// What a request translated into.
#[derive(Default)]
pub struct Translated {
    pub events: Vec<Value>,
    pub samples: Vec<summaries::Sample>,
    pub records: usize,
    pub rejected: usize,
    pub reason: Option<String>,
}

impl Translated {
    fn reject(&mut self, records: usize, reason: &str) {
        self.rejected += records;
        self.reason.get_or_insert_with(|| reason.to_owned());
    }
}

#[derive(Clone, Copy)]
enum Encoding {
    Protobuf,
    Json,
}

fn encoding(headers: &HeaderMap) -> Option<Encoding> {
    let value = headers.get(header::CONTENT_TYPE)?.to_str().ok()?;
    match value
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "application/x-protobuf" | "application/protobuf" => Some(Encoding::Protobuf),
        "application/json" => Some(Encoding::Json),
        _ => None,
    }
}

fn decode<T: Message + Default + DeserializeOwned>(encoding: Encoding, body: &Bytes) -> Option<T> {
    match encoding {
        Encoding::Protobuf => T::decode(body.as_ref()).ok(),
        Encoding::Json => serde_json::from_slice(body).ok(),
    }
}

fn encode<T: Message + Serialize>(encoding: Encoding, message: &T) -> Response {
    let (content_type, body) = match encoding {
        Encoding::Protobuf => ("application/x-protobuf", message.encode_to_vec()),
        Encoding::Json => (
            "application/json",
            serde_json::to_vec(message).unwrap_or_default(),
        ),
    };
    (
        [(header::CONTENT_TYPE, HeaderValue::from_static(content_type))],
        body,
    )
        .into_response()
}

fn reject(status: StatusCode, error: &str) -> Response {
    let mut response = (status, Json(json!({ "error": error }))).into_response();
    if status == StatusCode::SERVICE_UNAVAILABLE || status == StatusCode::TOO_MANY_REQUESTS {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("30"));
    }
    response
}

pub async fn logs(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(encoding) = encoding(&headers) else {
        return reject(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");
    };
    let Some(request) = decode::<ExportLogsServiceRequest>(encoding, &body) else {
        return reject(StatusCode::BAD_REQUEST, "invalid_otlp");
    };
    if let Err(error) = crate::cloud_quota::payload(&state, &request).await {
        return error.reply().into_response();
    }
    match store(&state, ctx, logs::translate(&request, ctx.project_id)).await {
        Ok((rejected, error_message)) => {
            let partial_success = (rejected > 0).then_some(ExportLogsPartialSuccess {
                rejected_log_records: rejected,
                error_message,
            });
            encode(encoding, &ExportLogsServiceResponse { partial_success })
        }
        Err(response) => response,
    }
}

pub async fn traces(
    Extension(ctx): Extension<IngestContext>,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(encoding) = encoding(&headers) else {
        return reject(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");
    };
    let Some(request) = decode::<ExportTraceServiceRequest>(encoding, &body) else {
        return reject(StatusCode::BAD_REQUEST, "invalid_otlp");
    };
    if let Err(error) = crate::cloud_quota::payload(&state, &request).await {
        return error.reply().into_response();
    }
    match store(&state, ctx, spans::translate(&request, ctx.project_id)).await {
        Ok((rejected, error_message)) => {
            let partial_success = (rejected > 0).then_some(ExportTracePartialSuccess {
                rejected_spans: rejected,
                error_message,
            });
            encode(encoding, &ExportTraceServiceResponse { partial_success })
        }
        Err(response) => response,
    }
}

/// Stores the translated events; the count of rejected records and why.
/// A storage failure answers 503 so the exporter retries; the retry maps to
/// the same event ids, so what was stored the first time is not doubled.
async fn store(
    state: &Arc<AppState>,
    ctx: IngestContext,
    translated: Translated,
) -> Result<(i64, String), Response> {
    if translated.records > MAX_RECORDS {
        state.ingest_counters.rejected();
        return Err(reject(StatusCode::PAYLOAD_TOO_LARGE, "too_many_records"));
    }
    let Translated {
        events,
        samples,
        mut rejected,
        mut reason,
        ..
    } = translated;
    state.server_summaries.record(ctx, samples);
    for event in events {
        let Ok(wire) = serde_json::from_value(event) else {
            rejected += 1;
            continue;
        };
        match ingest_one(state, &ctx, wire).await {
            Outcome::Accepted(_) | Outcome::Filtered(_) => {}
            Outcome::Refused(body) => {
                rejected += 1;
                if reason.is_none() {
                    reason = body["detail"].as_str().map(str::to_owned);
                }
            }
            Outcome::Throttled(_) => {
                return Err(reject(StatusCode::TOO_MANY_REQUESTS, "quota_exhausted"));
            }
            Outcome::Failed(_) => {
                return Err(reject(StatusCode::SERVICE_UNAVAILABLE, "ingest_failed"));
            }
        }
    }
    Ok((
        i64::try_from(rejected).unwrap_or(i64::MAX),
        reason.unwrap_or_default(),
    ))
}

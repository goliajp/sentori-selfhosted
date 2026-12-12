//! Per-minute `http.server` summaries from OTLP server spans.
//!
//! Exporters send a minute's spans over many requests, so the minute is
//! collected in memory and stored as one `trace` event 30 s after it closes,
//! the same shape the Rust SDK sends. A restart loses the open minutes (up to
//! 90 s); several replicas each store their own summary for a minute, as
//! several SDK instances do.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sentori_ingest_token::IngestContext;
use serde_json::{Map, json};
use time::OffsetDateTime;

use super::attrs::Origin;
use super::wire::{self, Draft};
use crate::state::AppState;

const MAX_KEYS: usize = 10_000;
const MAX_SAMPLES: usize = 2_000;
const GRACE_SECONDS: i64 = 30;
const TICK: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct Sample {
    pub origin: Origin,
    pub method: String,
    pub route: String,
    /// Minutes since the epoch.
    pub minute: i64,
    pub duration_ms: f64,
    pub server_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    token: uuid::Uuid,
    origin: Origin,
    method: String,
    route: String,
    minute: i64,
}

struct Bucket {
    ctx: IngestContext,
    count: u64,
    errors: u64,
    max: f64,
    durations: Vec<f64>,
}

impl Bucket {
    /// Keeps a bounded sample of durations for the percentiles (reservoir
    /// sampling with a hash in place of a random source).
    fn add(&mut self, sample: &Sample) {
        self.count += 1;
        self.errors += u64::from(sample.server_error);
        self.max = self.max.max(sample.duration_ms);
        if self.durations.len() < MAX_SAMPLES {
            self.durations.push(sample.duration_ms);
            return;
        }
        let slot = self.count.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 11;
        if let Ok(slot) = usize::try_from(slot % self.count)
            && slot < MAX_SAMPLES
        {
            self.durations[slot] = sample.duration_ms;
        }
    }
}

#[derive(Default)]
pub struct Summaries {
    open: Mutex<HashMap<Key, Bucket>>,
    dropped: AtomicU64,
}

impl Summaries {
    pub fn record(&self, ctx: IngestContext, samples: Vec<Sample>) {
        let Ok(mut open) = self.open.lock() else {
            return;
        };
        for sample in samples {
            let key = Key {
                token: ctx.token_id,
                origin: sample.origin.clone(),
                method: sample.method.clone(),
                route: sample.route.clone(),
                minute: sample.minute,
            };
            if !open.contains_key(&key) && open.len() >= MAX_KEYS {
                self.dropped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            open.entry(key)
                .or_insert_with(|| Bucket {
                    ctx,
                    count: 0,
                    errors: 0,
                    max: 0.0,
                    durations: Vec::new(),
                })
                .add(&sample);
        }
    }

    /// Samples left out because too many routes were open at once.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    /// Removes the minutes that closed at least the grace period before `now`.
    fn take_closed(&self, now: OffsetDateTime) -> Vec<(Key, Bucket)> {
        let cutoff = (now.unix_timestamp() - GRACE_SECONDS).div_euclid(60);
        let Ok(mut open) = self.open.lock() else {
            return Vec::new();
        };
        let closed: Vec<Key> = open.keys().filter(|k| k.minute < cutoff).cloned().collect();
        closed
            .into_iter()
            .filter_map(|k| open.remove(&k).map(|b| (k, b)))
            .collect()
    }
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "an index below MAX_SAMPLES"
    )]
    let rank = ((p * sorted.len() as f64).ceil() as usize).clamp(1, sorted.len());
    sorted[rank - 1]
}

fn event(key: &Key, mut bucket: Bucket) -> serde_json::Value {
    let project = bucket.ctx.project_id;
    bucket.durations.sort_by(f64::total_cmp);
    let mut payload = Map::new();
    payload.insert(
        "data".into(),
        json!({
            "method": key.method,
            "route": key.route,
            "count": bucket.count,
            "errors5xx": bucket.errors,
            "p50Ms": percentile(&bucket.durations, 0.5).round(),
            "p95Ms": percentile(&bucket.durations, 0.95).round(),
            "maxMs": bucket.max.round(),
        }),
    );
    let id_key = format!(
        "{}\u{1f}{:?}\u{1f}{}\u{1f}{}\u{1f}{}",
        key.token, key.origin, key.method, key.route, key.minute
    );
    Draft {
        origin: &key.origin,
        id: wire::id(project, id_key.as_bytes()),
        kind: "trace",
        occurred_at: OffsetDateTime::from_unix_timestamp(key.minute * 60)
            .unwrap_or_else(|_| OffsetDateTime::now_utc()),
        name: Some("http.server".into()),
        payload,
    }
    .into_json()
}

/// Stores closed minutes until the process stops.
pub fn spawn(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(TICK);
        loop {
            tick.tick().await;
            for (key, bucket) in state
                .server_summaries
                .take_closed(OffsetDateTime::now_utc())
            {
                let ctx = bucket.ctx;
                let Ok(wire) = serde_json::from_value(event(&key, bucket)) else {
                    tracing::warn!("an http.server summary did not form an event");
                    continue;
                };
                let _ = crate::handlers::sdk::events_batch::ingest_one(&state, &ctx, wire).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Origin {
        Origin {
            service: "api".into(),
            instance: None,
            environment: "production".into(),
            release: "1.0".into(),
            runtime: None,
        }
    }

    fn ctx() -> IngestContext {
        IngestContext {
            token_id: uuid::Uuid::nil(),
            project_id: uuid::Uuid::nil(),
            scope: sentori_ingest_token::Scope::Ingest,
        }
    }

    fn sample(minute: i64, ms: f64, server_error: bool) -> Sample {
        Sample {
            origin: origin(),
            method: "GET".into(),
            route: "/orders".into(),
            minute,
            duration_ms: ms,
            server_error,
        }
    }

    #[test]
    fn a_minute_is_summarized_once_it_closed_and_the_grace_passed() -> Result<(), &'static str> {
        let summaries = Summaries::default();
        let minute = 28_333_333;
        summaries.record(
            ctx(),
            (1..=100)
                .map(|i| sample(minute, f64::from(i), i > 98))
                .collect(),
        );
        let end = OffsetDateTime::from_unix_timestamp((minute + 1) * 60).map_err(|_| "time")?;
        assert!(
            summaries
                .take_closed(end + time::Duration::seconds(29))
                .is_empty()
        );
        let mut closed = summaries.take_closed(end + time::Duration::seconds(31));
        assert_eq!(closed.len(), 1);
        let (key, bucket) = closed.pop().ok_or("nothing closed")?;
        let event = event(&key, bucket);
        assert_eq!(event["name"], "http.server");
        assert_eq!(event["kind"], "trace");
        assert_eq!(
            event["payload"]["data"],
            json!({"method": "GET", "route": "/orders", "count": 100, "errors5xx": 2, "p50Ms": 50.0, "p95Ms": 95.0, "maxMs": 100.0})
        );
        assert!(
            summaries
                .take_closed(end + time::Duration::seconds(90))
                .is_empty()
        );
        Ok(())
    }

    #[test]
    fn new_routes_past_the_limit_are_counted_as_dropped() {
        let summaries = Summaries::default();
        let many = (0..=MAX_KEYS).map(|i| Sample {
            route: format!("/r{i}"),
            ..sample(1, 1.0, false)
        });
        summaries.record(ctx(), many.collect());
        assert_eq!(summaries.dropped(), 1);
    }

    #[test]
    fn durations_beyond_the_sample_cap_still_count() -> Result<(), &'static str> {
        let summaries = Summaries::default();
        summaries.record(ctx(), (0..5_000).map(|_| sample(1, 3.0, false)).collect());
        let (_, bucket) = summaries
            .take_closed(OffsetDateTime::now_utc())
            .pop()
            .ok_or("nothing closed")?;
        assert_eq!((bucket.count, bucket.durations.len()), (5_000, MAX_SAMPLES));
        Ok(())
    }
}

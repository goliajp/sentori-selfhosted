//! Per-route, per-minute request summaries.
//!
//! Durations go into a fixed log-scale histogram (8 buckets per power of two,
//! so a reported percentile is within about 6% of the true value). Recording
//! takes one uncontended lock and allocates only the first time a route and
//! method are seen.

// durations in µs stay far below 2^52, where u64 -> f64 starts losing digits
#![allow(clippy::cast_precision_loss)]

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use serde_json::{Value, json};

use crate::client::Shared;
use crate::event::{self, Kind};

const LINEAR: usize = 16;
const PER_OCTAVE: usize = 8;
// up to 2^36 µs (19 hours); anything longer lands in the last bucket
const BUCKETS: usize = LINEAR + 33 * PER_OCTAVE;
const MAX_ROUTES: usize = 500;
const OVERFLOW_ROUTE: &str = "<other>";
const SLOW_PER_MINUTE: u32 = 10;

pub(crate) const METHODS: [&str; 8] = [
    "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "OTHER",
];

struct Stats {
    count: u32,
    errors: u32,
    max_us: u64,
    hist: [u32; BUCKETS],
}

#[derive(Default)]
struct Route {
    methods: [Option<Box<Stats>>; METHODS.len()],
}

#[derive(Default)]
pub(crate) struct Table {
    routes: Mutex<HashMap<Box<str>, Route>>,
    slow_this_minute: AtomicU32,
}

fn bucket(us: u64) -> usize {
    if us < LINEAR as u64 {
        return usize::try_from(us).unwrap_or(0);
    }
    let e = 63 - us.leading_zeros() as usize; // >= 4
    let sub = usize::try_from((us >> (e - 3)) & 7).unwrap_or(0);
    (LINEAR + (e - 4) * PER_OCTAVE + sub).min(BUCKETS - 1)
}

fn bucket_mid_us(idx: usize) -> f64 {
    if idx < LINEAR {
        return idx as f64;
    }
    let e = (idx - LINEAR) / PER_OCTAVE + 4;
    let sub = (idx - LINEAR) % PER_OCTAVE;
    let width = 1u64 << (e - 3);
    ((8 + sub as u64) * width) as f64 + width as f64 / 2.0
}

fn ms(us: f64) -> f64 {
    (us / 100.0).round() / 10.0
}

impl Stats {
    fn percentile_us(&self, q: f64) -> f64 {
        let rank = (q * f64::from(self.count)).ceil().max(1.0);
        let mut seen = 0f64;
        for (i, n) in self.hist.iter().enumerate() {
            seen += f64::from(*n);
            if seen >= rank {
                // never report a percentile above the observed maximum
                return bucket_mid_us(i).min(self.max_us as f64);
            }
        }
        self.max_us as f64
    }
}

impl Table {
    pub(crate) fn record(&self, method: usize, path: &str, status: u16, took: Duration) {
        let us = u64::try_from(took.as_micros()).unwrap_or(u64::MAX);
        let mut routes = self
            .routes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let key = if routes.contains_key(path) || routes.len() < MAX_ROUTES {
            path
        } else {
            OVERFLOW_ROUTE
        };
        if !routes.contains_key(key) {
            routes.insert(key.into(), Route::default());
        }
        let Some(entry) = routes.get_mut(key) else {
            return;
        };
        let slot = entry.methods[method].get_or_insert_with(|| {
            Box::new(Stats {
                count: 0,
                errors: 0,
                max_us: 0,
                hist: [0; BUCKETS],
            })
        });
        slot.count = slot.count.saturating_add(1);
        if status >= 500 {
            slot.errors = slot.errors.saturating_add(1);
        }
        slot.max_us = slot.max_us.max(us);
        slot.hist[bucket(us)] += 1;
    }

    /// Whether one more slow request may be reported this minute.
    pub(crate) fn take_slow_slot(&self) -> bool {
        self.slow_this_minute.fetch_add(1, Ordering::Relaxed) < SLOW_PER_MINUTE
    }
}

/// The minute's summaries as `http.server` traces; the table starts over.
pub(crate) fn drain(s: &Shared) -> Vec<Value> {
    s.routes.slow_this_minute.store(0, Ordering::Relaxed);
    let mut rows = Vec::new();
    {
        let mut routes = s
            .routes
            .routes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (route, entry) in routes.iter_mut() {
            for (m, slot) in entry.methods.iter_mut().enumerate() {
                let Some(st) = slot.as_mut().filter(|st| st.count > 0) else {
                    continue;
                };
                rows.push(json!({
                    "method": METHODS[m],
                    "route": &**route,
                    "count": st.count,
                    "errors5xx": st.errors,
                    "p50Ms": ms(st.percentile_us(0.5)),
                    "p95Ms": ms(st.percentile_us(0.95)),
                    "maxMs": ms(st.max_us as f64),
                }));
                st.count = 0;
                st.errors = 0;
                st.max_us = 0;
                st.hist.fill(0);
            }
        }
    }
    rows.into_iter()
        .filter_map(|row| match row {
            Value::Object(data) => Some(event::build(
                s,
                Kind::Trace,
                Some("http.server"),
                Value::Null,
                Some(data),
            )),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_are_ordered_and_within_six_percent() {
        let mut last = 0;
        for us in [
            1u64, 15, 16, 17, 100, 999, 1_000, 25_000, 1_000_000, 60_000_000,
        ] {
            let b = bucket(us);
            assert!(b >= last, "bucket of {us} went backwards");
            last = b;
            let mid = bucket_mid_us(b);
            assert!(
                (mid - us as f64).abs() <= us as f64 * 0.0625 + 0.5,
                "{us} -> {mid}"
            );
        }
        assert_eq!(bucket(u64::MAX), BUCKETS - 1);
    }

    #[test]
    fn percentiles_come_from_the_histogram() {
        let t = Table::default();
        for ms_ in 1..=100u64 {
            t.record(
                0,
                "/v1/items/{id}",
                if ms_ > 98 { 503 } else { 200 },
                Duration::from_millis(ms_),
            );
        }
        let routes = t
            .routes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let st = routes["/v1/items/{id}"].methods[0].as_deref();
        let Some(st) = st else {
            unreachable!("GET slot was recorded")
        };
        assert_eq!((st.count, st.errors, st.max_us), (100, 2, 100_000));
        let p50 = st.percentile_us(0.5) / 1000.0;
        let p95 = st.percentile_us(0.95) / 1000.0;
        assert!((p50 - 50.0).abs() <= 50.0 * 0.0625, "p50 {p50}");
        assert!((p95 - 95.0).abs() <= 95.0 * 0.0625, "p95 {p95}");
    }

    #[test]
    fn routes_beyond_the_cap_share_one_row() {
        let t = Table::default();
        for i in 0..MAX_ROUTES + 10 {
            t.record(0, &format!("/r{i}"), 200, Duration::from_millis(1));
        }
        let routes = t
            .routes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        assert_eq!(routes.len(), MAX_ROUTES + 1);
        let other = routes[OVERFLOW_ROUTE].methods[0]
            .as_ref()
            .map_or(0, |s| s.count);
        assert_eq!(other, 10);
    }
}

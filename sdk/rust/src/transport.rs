//! The delivery thread: batches the queue, gzips each batch and posts it to
//! `/v1/events:batch`, retrying transient failures with stable event ids.

use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use flate2::Compression;
use flate2::write::GzEncoder;
use serde_json::{Value, json};

use crate::client::Shared;

const MINUTE: Duration = Duration::from_secs(60);
const GIVE_UP_AFTER: Duration = Duration::from_secs(60);

pub(crate) fn spawn(shared: &Arc<Shared>) -> std::io::Result<()> {
    let s = Arc::clone(shared);
    std::thread::Builder::new()
        .name("sentori-delivery".into())
        .spawn(move || {
            let _ = s.sender.set(std::thread::current().id());
            run(&s);
        })
        .map(drop)
}

enum Due {
    Batch,
    Flush(u64),
    Minute,
}

fn run(s: &Shared) {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(s.opts.request_timeout))
        .http_status_as_error(false)
        .build()
        .into();
    let mut next_minute = Instant::now() + MINUTE;
    loop {
        let due = wait(s, next_minute);
        let mut ok = true;
        match due {
            Due::Minute => {
                next_minute += MINUTE;
                drain_routes(s);
            }
            Due::Flush(_) => drain_routes(s),
            Due::Batch => {}
        }
        loop {
            let batch = take(s);
            if batch.is_empty() && !matches!(due, Due::Flush(_)) {
                break;
            }
            ok &= deliver(s, &agent, &batch);
            if s.lock().queue.is_empty() {
                break;
            }
        }
        if let Due::Flush(target) = due {
            s.finish_flush(target, ok);
        }
    }
}

fn wait(s: &Shared, next_minute: Instant) -> Due {
    let mut st = s.lock();
    loop {
        if st.flush_requested > st.flushed {
            return Due::Flush(st.flush_requested);
        }
        let now = Instant::now();
        if now >= next_minute {
            return Due::Minute;
        }
        let batch_due = st.oldest.map(|t| t + s.opts.batch_interval);
        if st.queue.len() >= s.opts.batch_size || batch_due.is_some_and(|t| now >= t) {
            return Due::Batch;
        }
        let until = batch_due.map_or(next_minute, |t| t.min(next_minute));
        st = s
            .wake
            .wait_timeout(st, until - now)
            .map_or_else(|e| e.into_inner().0, |r| r.0);
    }
}

fn take(s: &Shared) -> Vec<Value> {
    let mut st = s.lock();
    let n = st.queue.len().min(s.opts.batch_size);
    let batch: Vec<Value> = st.queue.drain(..n).collect();
    st.oldest = if st.queue.is_empty() {
        None
    } else {
        Some(Instant::now())
    };
    batch
}

#[cfg(feature = "tower")]
fn drain_routes(s: &Shared) {
    for ev in crate::summary::drain(s) {
        s.push(ev);
    }
}

#[cfg(not(feature = "tower"))]
fn drain_routes(_: &Shared) {}

/// Send one batch; `true` when the server took it. An empty batch still
/// carries the dropped-event count when there is one.
fn deliver(s: &Shared, agent: &ureq::Agent, events: &[Value]) -> bool {
    let dropped = s.dropped.swap(0, Ordering::Relaxed);
    if events.is_empty() && dropped == 0 {
        return true;
    }
    let count = u32::try_from(events.len()).unwrap_or(u32::MAX);
    let mut body = json!({ "events": events });
    if dropped > 0 {
        body["droppedEvents"] = json!(dropped);
    }
    let Some(gz) = gzip(&body) else {
        s.dropped
            .fetch_add(dropped.saturating_add(count), Ordering::Relaxed);
        return false;
    };
    let token = s.opts.token.as_deref().unwrap_or_default();
    let started = Instant::now();
    let mut backoff = Duration::from_secs(1);
    loop {
        let sent = agent
            .post(&s.endpoint)
            .header("content-type", "application/json")
            .header("content-encoding", "gzip")
            .header("authorization", &format!("Bearer {token}"))
            .send(&gz[..]);
        let retry = match sent {
            Ok(r) if r.status().is_success() => return true,
            Ok(r) => r.status() == 429 || r.status().is_server_error(),
            Err(_) => true,
        };
        if !retry || started.elapsed() + backoff > GIVE_UP_AFTER {
            s.dropped
                .fetch_add(dropped.saturating_add(count), Ordering::Relaxed);
            return false;
        }
        std::thread::sleep(backoff);
        backoff = (backoff * 2).min(Duration::from_secs(16));
    }
}

fn gzip(body: &Value) -> Option<Vec<u8>> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
    serde_json::to_writer(&mut enc, body).ok()?;
    enc.flush().ok()?;
    enc.finish().ok()
}

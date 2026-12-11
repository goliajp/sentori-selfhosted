//! axum / tower middleware: feeds the per-route summaries, reports 5xx
//! responses and attaches the request to errors captured while it is handled.
//!
//! ```no_run
//! # use axum::{Router, routing::get};
//! let app: Router = Router::new()
//!     .route("/v1/items/{id}", get(|| async { "ok" }))
//!     .layer(sentori::tower::RequestLayer::new());
//! ```
//!
//! Add it with `Router::layer` so the route template (`MatchedPath`) is known.
//! It never changes the request or the response.

use std::cell::Cell;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Instant;

use axum::extract::MatchedPath;
use http::{HeaderValue, Method, Request, Response, StatusCode};
use pin_project_lite::pin_project;
use serde_json::{Map, Value, json};
use tower_layer::Layer;
use tower_service::Service;

use crate::Client;
use crate::event::{self, Kind};
use crate::summary::METHODS;

const UNMATCHED: &str = "<unmatched>";

/// Layer that wraps a router or service in [`RequestService`].
#[derive(Clone, Copy, Debug, Default)]
pub struct RequestLayer {
    _priv: (),
}

impl RequestLayer {
    /// The layer, reporting to the client installed by [`init`](crate::init).
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
}

impl<S> Layer<S> for RequestLayer {
    type Service = RequestService<S>;

    fn layer(&self, inner: S) -> Self::Service {
        RequestService { inner }
    }
}

/// Service produced by [`RequestLayer`].
#[derive(Clone, Debug)]
pub struct RequestService<S> {
    inner: S,
}

struct Ctx {
    method: Method,
    route: Option<MatchedPath>,
    request_id: Option<HeaderValue>,
    generated_id: Option<String>,
    start: Instant,
    captured: bool,
    suppressed: bool,
}

thread_local! {
    // the request whose future is being polled on this thread
    static CURRENT: Cell<Option<Ctx>> = const { Cell::new(None) };
}

impl Ctx {
    fn route(&self) -> &str {
        self.route.as_ref().map_or(UNMATCHED, MatchedPath::as_str)
    }

    fn json(&mut self, status: Option<StatusCode>) -> Value {
        let id = match self.request_id.as_ref().and_then(|v| v.to_str().ok()) {
            Some(id) => id.to_owned(),
            None => self
                .generated_id
                .get_or_insert_with(|| uuid::Uuid::now_v7().to_string())
                .clone(),
        };
        let mut r = json!({
            "method": self.method.as_str(),
            "route": self.route(),
            "durationMs": u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX),
            "requestId": event::clip(&id),
        });
        if let Some(s) = status {
            r["status"] = json!(s.as_u16());
        }
        r
    }
}

/// Report nothing more for the request being handled: no captured errors, no
/// 5xx and no slow-request event. Its summary still counts it. A server that
/// receives its own reports calls this for them, so a failure to ingest a
/// report does not produce another report.
pub fn suppress() {
    CURRENT.with(|c| {
        if let Some(mut ctx) = c.take() {
            ctx.suppressed = true;
            c.set(Some(ctx));
        }
    });
}

/// Whether the request being handled was suppressed.
pub(crate) fn suppressed() -> bool {
    CURRENT.with(|c| {
        let ctx = c.take();
        let quiet = ctx.as_ref().is_some_and(|ctx| ctx.suppressed);
        c.set(ctx);
        quiet
    })
}

/// `payload.request` for an event captured while a request is handled.
pub(crate) fn current_request() -> Option<Value> {
    CURRENT.with(|c| {
        let mut ctx = c.take()?;
        ctx.captured = true;
        let v = ctx.json(None);
        c.set(Some(ctx));
        Some(v)
    })
}

fn method_index(m: &Method) -> usize {
    METHODS
        .iter()
        .position(|n| *n == m.as_str())
        .unwrap_or(METHODS.len() - 1)
}

impl<S, B, R> Service<Request<B>> for RequestService<S>
where
    S: Service<Request<B>, Response = Response<R>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = ResponseFuture<S::Future>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, req: Request<B>) -> Self::Future {
        let ctx = Client::global().is_enabled().then(|| Ctx {
            method: req.method().clone(),
            route: req.extensions().get::<MatchedPath>().cloned(),
            request_id: req.headers().get("x-request-id").cloned(),
            generated_id: None,
            start: Instant::now(),
            captured: false,
            suppressed: false,
        });
        ResponseFuture {
            inner: self.inner.call(req),
            ctx,
        }
    }
}

pin_project! {
    /// Future returned by [`RequestService`].
    pub struct ResponseFuture<F> {
        #[pin]
        inner: F,
        ctx: Option<Ctx>,
    }
}

// puts the outer request back even if the handler panics mid-poll
struct Restore {
    outer: Option<Ctx>,
    done: bool,
}

impl Restore {
    fn mine(&mut self) -> Option<Ctx> {
        self.done = true;
        CURRENT.with(|c| c.replace(self.outer.take()))
    }
}

impl Drop for Restore {
    fn drop(&mut self) {
        if !self.done {
            CURRENT.with(|c| c.set(self.outer.take()));
        }
    }
}

impl<F, R, E> Future for ResponseFuture<F>
where
    F: Future<Output = Result<Response<R>, E>>,
{
    type Output = F::Output;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.project();
        let Some(ctx) = this.ctx.take() else {
            return this.inner.poll(cx);
        };
        let mut restore = Restore {
            outer: CURRENT.with(|c| c.replace(Some(ctx))),
            done: false,
        };
        let out = this.inner.poll(cx);
        let ctx = restore.mine();
        match out {
            Poll::Pending => *this.ctx = ctx,
            Poll::Ready(Ok(ref resp)) => {
                if let Some(ctx) = ctx {
                    finish(ctx, resp.status());
                }
            }
            Poll::Ready(Err(_)) => {}
        }
        out
    }
}

fn finish(mut ctx: Ctx, status: StatusCode) {
    let Some(s) = &Client::global().0 else { return };
    let took = ctx.start.elapsed();
    s.routes.record(
        method_index(&ctx.method),
        ctx.route(),
        status.as_u16(),
        took,
    );
    if status.is_server_error() && !ctx.captured {
        let error = json!({
            "type": "Http5xx",
            "message": format!("{} {}", status.as_u16(), status.canonical_reason().unwrap_or("")).trim_end().to_owned(),
        });
        let mut ev = event::build(s, Kind::Error, None, error, None);
        ev["payload"]["request"] = ctx.json(Some(status));
        s.push(ev);
    }
    let slow = s
        .opts
        .slow_request_ms
        .is_some_and(|limit| took.as_millis() >= u128::from(limit));
    if slow && s.routes.take_slow_slot() {
        let mut data = Map::new();
        data.insert("request".into(), ctx.json(Some(status)));
        s.push(event::build(
            s,
            Kind::Trace,
            Some("http.server.slow"),
            Value::Null,
            Some(data),
        ));
    }
}

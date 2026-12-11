//! The request path's cost, against the same axum router with a pass-through
//! layer (axum boxes every layered route, which is not this crate's cost).
//! Budgets and how they were derived are in BUDGETS.md.

#![allow(unsafe_code, clippy::unwrap_used, clippy::panic)] // counting allocator; a test fails by panicking

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::future::Future;
use std::pin::pin;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use tower::Service;

struct Counting;

thread_local! {
    // per thread, so the delivery thread's work is not counted
    static ALLOCS: Cell<u64> = const { Cell::new(0) };
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCS.try_with(|n| n.set(n.get() + 1));
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

const ADDED_NS_BUDGET: f64 = 400.0;

fn allocs() -> u64 {
    ALLOCS.with(Cell::get)
}

// a handler that completes at once, polled without a runtime
fn run(router: &mut Router, uri: &'static str) {
    let req = Request::get(uri).body(Body::empty()).unwrap();
    let mut cx = Context::from_waker(Waker::noop());
    let mut fut = pin!(router.call(req));
    match fut.as_mut().poll(&mut cx) {
        Poll::Ready(r) => drop(r.unwrap()),
        Poll::Pending => panic!("handler should complete in one poll"),
    }
}

fn per_request(router: &mut Router, n: u32) -> (Duration, u64) {
    let a0 = allocs();
    let t0 = Instant::now();
    for _ in 0..n {
        run(router, "/v1/items/7");
    }
    (t0.elapsed() / n, (allocs() - a0) / u64::from(n))
}

#[test]
fn the_layer_adds_no_allocation_and_stays_within_budget() {
    let mut opts = sentori::Options::default();
    // nothing listens here; delivery fails in the background, off this thread
    opts.ingest_url = Some("http://127.0.0.1:9".into());
    opts.token = Some("st_perf".into());
    opts.service = "perf".into();
    opts.panic_hook = false;
    let client = sentori::init(opts);
    assert!(client.is_enabled());
    let app = || Router::new().route("/v1/items/{id}", get(|| async { "ok" }));
    let mut plain = app().layer(tower::layer::util::Identity::new());
    let mut wrapped = app().layer(sentori::tower::RequestLayer::new());
    ready(&mut plain);
    ready(&mut wrapped);

    // warm-up: the first request on a route allocates its summary slot
    per_request(&mut plain, 1_000);
    per_request(&mut wrapped, 1_000);

    let (_, a_plain) = per_request(&mut plain, 10_000);
    let (_, a_wrapped) = per_request(&mut wrapped, 10_000);
    assert_eq!(
        a_wrapped, a_plain,
        "allocations per request: {a_wrapped} with the layer, {a_plain} without"
    );

    // timings of an unoptimized build say nothing about production
    if cfg!(debug_assertions) {
        return;
    }
    // Interleave the two so drift in machine load hits both alike, and compare
    // each side's fastest round: other work on a shared machine only ever
    // adds time, so the minimum is the closest reading of the code's own cost.
    let (mut best_plain, mut best_wrapped) = (Duration::MAX, Duration::MAX);
    for _ in 0..30 {
        best_plain = best_plain.min(per_request(&mut plain, 5_000).0);
        best_wrapped = best_wrapped.min(per_request(&mut wrapped, 5_000).0);
    }
    let added = (best_wrapped.as_secs_f64() - best_plain.as_secs_f64()) * 1e9;
    println!(
        "fastest round per request: {best_plain:?} without the layer, {best_wrapped:?} with it, added {added:.0} ns"
    );
    assert!(
        added < ADDED_NS_BUDGET,
        "the layer adds {added:.0} ns per request (budget {ADDED_NS_BUDGET} ns)"
    );
}

// axum's router is always ready; called once to honour the Service contract
fn ready(router: &mut Router) {
    let mut cx = Context::from_waker(Waker::noop());
    assert!(Service::<Request<Body>>::poll_ready(router, &mut cx).is_ready());
}

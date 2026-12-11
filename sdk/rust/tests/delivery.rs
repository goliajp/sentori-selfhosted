//! End to end through a real HTTP listener: everything the crate captures
//! arrives gzipped at `/v1/events:batch`, a 503 is retried with the same ids,
//! and a 5xx after a captured error is not reported twice.

#![allow(clippy::unwrap_used, clippy::panic)] // a test fails by panicking

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::http::{Request, StatusCode};
use axum::routing::get;
use flate2::read::GzDecoder;
use serde_json::Value;
use tower::ServiceExt;
use tracing_subscriber::prelude::*;

struct Received {
    path: String,
    auth: String,
    body: Value,
}

fn serve(fail_first: usize) -> (String, Arc<Mutex<Vec<Received>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&got);
    std::thread::spawn(move || {
        let mut seen = 0;
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            let (mut len, mut auth, mut gzip) = (0usize, String::new(), false);
            loop {
                let mut h = String::new();
                reader.read_line(&mut h).unwrap();
                let h = h.trim_end();
                if h.is_empty() {
                    break;
                }
                let (k, v) = h.split_once(':').unwrap();
                match k.to_ascii_lowercase().as_str() {
                    "content-length" => len = v.trim().parse().unwrap(),
                    "authorization" => auth = v.trim().to_owned(),
                    "content-encoding" => gzip = v.trim() == "gzip",
                    _ => {}
                }
            }
            let mut raw = vec![0; len];
            reader.read_exact(&mut raw).unwrap();
            assert!(gzip, "batches are gzipped");
            let mut text = String::new();
            GzDecoder::new(&raw[..]).read_to_string(&mut text).unwrap();
            seen += 1;
            let status = if seen <= fail_first {
                "503 Service Unavailable"
            } else {
                "200 OK"
            };
            sink.lock().unwrap().push(Received {
                path,
                auth,
                body: serde_json::from_str(&text).unwrap(),
            });
            write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"
            )
            .unwrap();
        }
    });
    (url, got)
}

#[derive(Debug)]
struct Broken;
impl std::fmt::Display for Broken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("disk full")
    }
}
impl std::error::Error for Broken {}

#[tokio::test(flavor = "multi_thread")]
async fn everything_captured_reaches_the_server() {
    let (url, got) = serve(1);
    let mut opts = sentori::Options::default();
    opts.ingest_url = Some(url);
    opts.token = Some("st_test".into());
    opts.service = "orders-api".into();
    opts.release = "1.2.3".into();
    opts.batch_interval = Duration::from_millis(200);
    opts.in_app_prefixes = vec!["delivery::".into()];
    let client = sentori::init(opts);
    assert!(client.is_enabled());
    tracing_subscriber::registry()
        .with(sentori::tracing::layer())
        .init();

    client.capture_error(&Broken);
    client.capture_message(sentori::Level::Warn, "queue backlog over limit");
    tracing::info_span!("job", id = 7).in_scope(|| {
        tracing::error!(order = 42, password = "hunter2", "payment failed");
    });

    let app = Router::new()
        .route("/items/{id}", get(|| async { "ok" }))
        .route("/boom", get(|| async { StatusCode::BAD_GATEWAY }))
        .route(
            "/logged",
            get(|| async {
                tracing::error!("handler failed");
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        )
        .route(
            "/quiet",
            get(|| async {
                sentori::tower::suppress();
                tracing::error!("storing our own report failed");
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        )
        .layer(sentori::tower::RequestLayer::new());
    for uri in ["/items/1", "/items/2", "/boom", "/logged", "/quiet"] {
        let mut req = Request::get(uri).body(axum::body::Body::empty()).unwrap();
        if uri == "/boom" {
            req.headers_mut()
                .insert("x-request-id", "req-abc".parse().unwrap());
        }
        app.clone().oneshot(req).await.unwrap();
    }
    let panicked = std::thread::Builder::new()
        .name("worker".into())
        .spawn(|| panic!("index out of bounds"))
        .unwrap()
        .join();
    assert!(panicked.is_err());

    assert!(
        client.flush(Duration::from_secs(10)),
        "flush delivers after the retry"
    );

    let got = got.lock().unwrap();
    assert!(
        got.iter()
            .all(|r| r.path == "/v1/events:batch" && r.auth == "Bearer st_test")
    );
    // the first batch was refused with 503 and sent again unchanged
    let ids = |r: &Received| -> Vec<String> {
        r.body["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(ids(&got[0]), ids(&got[1]));
    let mut events: Vec<Value> = Vec::new();
    for r in got.iter().skip(1) {
        events.extend(r.body["events"].as_array().unwrap().iter().cloned());
    }
    assert!(events.iter().all(|e| e["platform"] == "server"
        && e["release"] == "1.2.3"
        && e["payload"]["service"]["name"] == "orders-api"));

    check_errors(&events);
    check_requests(&events);
    check_panic_and_summaries(&events);
}

fn find(events: &[Value], pred: impl Fn(&Value) -> bool) -> Vec<Value> {
    events.iter().filter(|e| pred(e)).cloned().collect()
}

fn check_errors(events: &[Value]) {
    let broken = find(events, |e| e["payload"]["error"]["message"] == "disk full");
    assert_eq!(broken.len(), 1);
    assert_eq!(broken[0]["payload"]["error"]["type"], "Broken");

    let warn = find(events, |e| e["kind"] == "warn");
    assert_eq!(warn.len(), 1);
    assert_eq!(warn[0]["name"], "queue backlog over limit");

    let payment = find(events, |e| {
        e["payload"]["error"]["message"] == "payment failed"
    });
    assert_eq!(payment.len(), 1);
    let data = &payment[0]["payload"]["data"];
    assert_eq!(data["order"], 42);
    assert!(
        data.get("password").is_none(),
        "secret-looking fields are dropped"
    );
    assert_eq!(data["spans"], serde_json::json!(["job"]));
}

fn check_requests(events: &[Value]) {
    // a suppressed request reports neither its error nor its 500
    assert_eq!(
        find(events, |e| e["payload"]["request"]["route"] == "/quiet"),
        Vec::<Value>::new()
    );
    let http5xx = find(events, |e| e["payload"]["error"]["type"] == "Http5xx");
    assert_eq!(
        http5xx.len(),
        1,
        "a 5xx after a captured error is not reported again: {http5xx:?}"
    );
    let req = &http5xx[0]["payload"]["request"];
    assert_eq!(
        (
            req["method"].as_str(),
            req["route"].as_str(),
            req["status"].as_u64()
        ),
        (Some("GET"), Some("/boom"), Some(502))
    );
    assert_eq!(req["requestId"], "req-abc");

    let logged = find(events, |e| {
        e["payload"]["error"]["message"] == "handler failed"
    });
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0]["payload"]["request"]["route"], "/logged");
    assert!(
        logged[0]["payload"]["request"]["requestId"]
            .as_str()
            .is_some_and(|s| s.len() == 36)
    );
}

fn check_panic_and_summaries(events: &[Value]) {
    let panic = find(events, |e| e["payload"]["error"]["type"] == "panic");
    assert_eq!(panic.len(), 1);
    assert_eq!(
        panic[0]["payload"]["error"]["message"],
        "index out of bounds"
    );
    assert_eq!(panic[0]["payload"]["data"]["thread"], "worker");
    let stack = panic[0]["payload"]["error"]["stack"].as_array().unwrap();
    assert_eq!(
        stack
            .iter()
            .find(|f| f["inApp"] == true)
            .map(|f| &f["file"]),
        Some(&Value::from("tests/delivery.rs"))
    );

    let mut summaries: Vec<(String, u64, u64)> = find(events, |e| {
        e["kind"] == "trace" && e["name"] == "http.server"
    })
    .iter()
    .map(|e| {
        let d = &e["payload"]["data"];
        (
            d["route"].as_str().unwrap().to_owned(),
            d["count"].as_u64().unwrap(),
            d["errors5xx"].as_u64().unwrap(),
        )
    })
    .collect();
    summaries.sort();
    assert_eq!(
        summaries,
        [
            ("/boom".into(), 1, 1),
            ("/items/{id}".into(), 2, 0),
            ("/logged".into(), 1, 1),
            ("/quiet".into(), 1, 1)
        ]
    );
}

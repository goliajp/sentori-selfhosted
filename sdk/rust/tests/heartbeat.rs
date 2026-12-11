//! Heartbeat check-ins against a local server that knows one monitor.

#![allow(clippy::unwrap_used, clippy::panic)] // a test fails by panicking

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

type Log = Arc<Mutex<Vec<(String, String)>>>;

const KNOWN: &str = "0193f0c2-6a4e-7c1b-9d2e-3f4a5b6c7d8e";

/// Records `(path, authorization)` per request; 202 for the known monitor,
/// 404 for any other heartbeat, 200 for event batches.
fn serve() -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&got);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            let (mut len, mut auth) = (0usize, String::new());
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
                    _ => {}
                }
            }
            let mut body = vec![0; len];
            std::io::Read::read_exact(&mut reader, &mut body).unwrap();
            let status = match path.strip_prefix("/v1/heartbeat/") {
                Some(id) if id == KNOWN => "202 Accepted",
                Some(_) => "404 Not Found",
                None => "200 OK",
            };
            sink.lock().unwrap().push((path, auth));
            write!(
                stream,
                "HTTP/1.1 {status}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"
            )
            .unwrap();
        }
    });
    (url, got)
}

fn beats(got: &Mutex<Vec<(String, String)>>, id: &str) -> usize {
    let path = format!("/v1/heartbeat/{id}");
    got.lock()
        .unwrap()
        .iter()
        .filter(|(p, _)| *p == path)
        .count()
}

fn options(url: String) -> sentori::Options {
    let mut opts = sentori::Options::default();
    opts.ingest_url = Some(url);
    opts.token = Some("st_beat".into());
    opts.service = "nightly-backup".into();
    opts.panic_hook = false;
    opts
}

#[test]
fn a_one_shot_check_in_is_sent_before_flush_returns() {
    let (url, got) = serve();
    let client = sentori::init(options(url));
    client.heartbeat(KNOWN);
    assert!(client.flush(Duration::from_secs(5)));
    assert_eq!(beats(&got, KNOWN), 1);
    assert!(
        got.lock()
            .unwrap()
            .iter()
            .all(|(_, auth)| auth == "Bearer st_beat")
    );
}

#[test]
fn a_periodic_heartbeat_checks_in_right_after_start() {
    let (url, got) = serve();
    let mut opts = options(url);
    opts.heartbeat = Some(sentori::Heartbeat {
        monitor_id: KNOWN.into(),
        // below the minimum: the next check-in waits 10 s, not 1 ms
        interval: Duration::from_millis(1),
    });
    let _client = sentori::init(opts);
    let started = Instant::now();
    while beats(&got, KNOWN) == 0 && started.elapsed() < Duration::from_secs(5) {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(beats(&got, KNOWN), 1, "first check-in arrives at start");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(beats(&got, KNOWN), 1, "the interval is clamped to 10 s");
}

#[test]
fn an_unknown_monitor_is_not_retried() {
    let (url, got) = serve();
    let client = sentori::init(options(url));
    let unknown = "0193f0c2-0000-7000-8000-000000000000";
    client.heartbeat(unknown);
    assert!(client.flush(Duration::from_secs(5)));
    assert_eq!(beats(&got, unknown), 1);
}

#[test]
fn a_disabled_client_ignores_check_ins() {
    let client = sentori::init(sentori::Options::default());
    client.heartbeat(KNOWN);
    assert!(!client.is_enabled());
}

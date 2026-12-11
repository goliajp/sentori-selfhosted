//! An axum service that reports to Sentori.
//!
//! ```sh
//! SENTORI_INGEST_URL=https://sentori.example.com SENTORI_TOKEN=st_... \
//!   cargo run --example service
//! ```
//!
//! `GET /items/{id}` answers, `GET /fail` logs an error and answers 500,
//! `GET /upstream` answers 502 without logging, `GET /panic` panics.

use std::time::Duration;

use axum::Router;
use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::get;
use tracing_subscriber::prelude::*;

#[derive(Debug)]
struct NotFound(u64);

impl std::fmt::Display for NotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "item {} is not in the catalog", self.0)
    }
}

impl std::error::Error for NotFound {}

async fn item(Path(id): Path<u64>) -> String {
    format!("item {id}")
}

async fn fail() -> StatusCode {
    let err = NotFound(404);
    tracing::error!(
        error = &err as &dyn std::error::Error,
        "loading the item failed"
    );
    StatusCode::INTERNAL_SERVER_ERROR
}

async fn upstream() -> StatusCode {
    StatusCode::BAD_GATEWAY
}

#[allow(clippy::unused_async)]
async fn boom() -> &'static str {
    let items: Vec<u64> = Vec::new();
    let _ = items[3];
    "unreachable"
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let sentori = sentori::init(sentori::Options {
        // an example is its own crate, named after the file
        in_app_prefixes: vec!["service::".into()],
        ..sentori::options!()
    });
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer())
        .with(sentori::tracing::layer())
        .init();

    let app = Router::new()
        .route("/items/{id}", get(item))
        .route("/fail", get(fail))
        .route("/upstream", get(upstream))
        .route("/panic", get(boom))
        .layer(sentori::tower::RequestLayer::new());

    let addr = std::env::var("ADDR").unwrap_or_else(|_| "127.0.0.1:0".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    println!("listening on {}", listener.local_addr()?);
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;

    // send what is queued, including this minute's request summaries
    sentori.flush(Duration::from_secs(5));
    Ok(())
}

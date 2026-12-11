# sentori

Report errors, panics and per-route request summaries from a Rust service to a
[Sentori](https://github.com/goliajp/sentori-selfhosted) server.

```toml
[dependencies]
sentori = "0.2"
```

```rust,no_run
use std::time::Duration;
use tracing_subscriber::prelude::*;

#[tokio::main]
async fn main() {
    let sentori = sentori::init(sentori::options!());
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer())
        .with(sentori::tracing::layer())
        .init();

    let app = axum::Router::new()
        .route("/v1/items/{id}", axum::routing::get(|| async { "ok" }))
        .layer(sentori::tower::RequestLayer::new());
    // serve `app` ...

    sentori.flush(Duration::from_secs(5)); // on shutdown
}
```

A complete service is in [`examples/service.rs`](examples/service.rs).

## Configuration

`sentori::options!()` takes the service name and release from your crate's
package name and version, then reads these environment variables:

| variable | meaning |
|---|---|
| `SENTORI_INGEST_URL` | base URL of the Sentori server |
| `SENTORI_TOKEN` | the project's ingest token |
| `SENTORI_SERVICE` | service name (default: package name) |
| `SENTORI_RELEASE` | release (default: package version) |
| `SENTORI_ENVIRONMENT` | environment (default: `production`) |
| `SENTORI_INSTANCE` | host, pod or container (default: the hostname) |
| `SENTORI_HEARTBEAT_MONITOR` | id of a heartbeat monitor to check in to |
| `SENTORI_HEARTBEAT_INTERVAL_SECONDS` | time between check-ins (default: 60) |

Without an ingest URL and a token, every call is a no-op and no thread is
started. Every field can also be set in code: start from `options!()`,
`Options::from_env` or `Options::default()` and assign the fields you need.

```rust,no_run
let mut opts = sentori::options!();
opts.min_level = sentori::Level::Error;
let sentori = sentori::init(opts);
```

Each service becomes one app of the Sentori project, so several services can
share a project and token; their errors never share an issue.

## What is reported

- **tracing**: `ERROR` events become errors, `WARN` events warnings. The
  message and fields go into the event's data, with the names of the
  enclosing spans. Record the error itself as a field named `error`
  (`error = &e as &dyn std::error::Error`) to report its type and source
  chain. Put changing values in fields rather than in the message: warnings
  group by message. Fields whose names contain `password`, `token`,
  `authorization`, `cookie`, `secret` or `api_key` are never sent.
- **panics**: the panic message, thread and stack, with your crate's frames
  marked in-app. The hook waits up to two seconds for delivery, then calls the
  previous hook; whether the process unwinds or aborts does not change.
- **requests** (`tower::RequestLayer`, added with `Router::layer`): one
  summary per route per minute with the request count, 5xx count and p50, p95
  and maximum latency. A 5xx response is reported as an error grouped by
  method, route and status, unless an error was already captured while
  handling that request. Errors captured during a request carry its method,
  route template, duration and request id (`x-request-id` if the request has
  one, otherwise a generated id). Query strings, headers and bodies are never
  sent, and the layer never changes a response.
- **heartbeats**: with `SENTORI_HEARTBEAT_MONITOR` set (or
  `Options::heartbeat`), the background thread checks in to that heartbeat
  monitor right after start and then once per interval (at least 10 seconds),
  so the Status page marks the service down when the process stops or hangs.
  A scheduled job calls `Client::heartbeat(monitor_id)` when it finishes,
  then `flush` before exiting. Create the monitor on the Status page and keep
  the interval at or below the monitor's own.
- `Client::capture_error` and `Client::capture_message` for anything else.

## Cost

Reporting calls never block on the network, never panic and never return an
error. Events wait in a bounded queue (1,000 by default) that one background
thread sends in gzip-compressed batches of up to 200, every 5 seconds or
sooner when a batch is full. Transient failures are retried for up to a
minute with the same event ids. When the queue is full the oldest events are
dropped, and the number dropped is reported with the next batch.

The request layer adds no heap allocation per request once a route has been
seen, and well under a microsecond of work; `BUDGETS.md` in the source
repository has the measured numbers and the limits a release must meet.

HTTPS uses rustls; the crate does not depend on OpenSSL or on a particular
async runtime.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT license](LICENSE-MIT) at your option.

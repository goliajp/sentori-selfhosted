# Backends without a Sentori SDK

A backend service reports to Sentori in one of two ways:

- **Plain HTTP.** Send `server` events to `POST /v1/events:batch` from any
  language. You decide exactly what is sent.
- **OpenTelemetry.** Point an OpenTelemetry SDK or Collector at the OTLP intake.
  Sentori keeps errors, warnings and per-minute request summaries, and drops the
  rest.

Rust services can use the [`sentori` crate](../../sdk/rust/README.md), which
does the first for you.

Both ways use a project's ingest token: `Authorization: Bearer <ingest-token>`.

## Plain HTTP

Each service names itself in `payload.service.name`. That name becomes the
service's identity in the project, and two services never share an issue. The
full contract is in [Protocol](../protocol.md#server-side-services).

Three kinds of event cover most services:

- an error with a stack, sent where the service catches it;
- an `Http5xx` error for a 5xx response that has no underlying error;
- one `http.server` summary per route per minute, rather than one event per
  request.

```json
{
  "events": [{
    "id": "01920000-0000-7000-8000-000000000001",
    "kind": "error",
    "occurredAt": "2026-10-18T06:00:00Z",
    "platform": "server",
    "release": "1.4.0",
    "environment": "production",
    "payload": {
      "service": { "name": "orders-api", "instance": "orders-7f9c" },
      "error": { "type": "KeyError", "message": "'sku'", "stack": [
        { "file": "/srv/orders.py", "function": "total", "line": 12, "inApp": true }
      ] }
    }
  }, {
    "id": "01920000-0000-7000-8000-000000000002",
    "kind": "error",
    "occurredAt": "2026-10-18T06:00:01Z",
    "platform": "server",
    "release": "1.4.0",
    "environment": "production",
    "payload": {
      "service": { "name": "orders-api" },
      "error": { "type": "Http5xx", "message": "upstream timed out" },
      "request": { "method": "POST", "route": "/orders/{id}", "status": 502, "durationMs": 30012 }
    }
  }, {
    "id": "01920000-0000-7000-8000-000000000003",
    "kind": "trace",
    "name": "http.server",
    "occurredAt": "2026-10-18T06:00:00Z",
    "platform": "server",
    "release": "1.4.0",
    "environment": "production",
    "payload": {
      "service": { "name": "orders-api" },
      "data": { "method": "POST", "route": "/orders/{id}", "count": 1240,
                "errors5xx": 3, "p50Ms": 18, "p95Ms": 140, "maxMs": 30012 }
    }
  }]
}
```

Send the route template (`/orders/{id}`), never the raw path, and no query
strings, headers or bodies.

### Delivery rules

- Give every occurrence a new UUID v7 `id`, and keep that `id` when you retry it.
  The server stores an `id` once, so a retry after a lost response does not
  create a second event.
- Queue events in memory with a fixed limit, and send them from a background
  task. Reporting must never slow down or fail the request being served.
- Retry `429`, `5xx` and connection failures with backoff. Do not retry `400`
  or `401`; the same body will fail the same way.
- The response lists an outcome per event. One rejected event does not reject the
  batch.

### Sending a batch

The examples read the token from `SENTORI_TOKEN` and the server from
`SENTORI_INGEST_URL`, and post a file `batch.json` holding the body above (with new
ids).

```bash
curl -fsS -X POST "$SENTORI_INGEST_URL/v1/events:batch" \
  -H "Authorization: Bearer $SENTORI_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @batch.json
```

```js
// Node 18 or later
import { readFile } from 'node:fs/promises'

const response = await fetch(`${process.env.SENTORI_INGEST_URL}/v1/events:batch`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${process.env.SENTORI_TOKEN}`,
    'content-type': 'application/json',
  },
  body: await readFile('batch.json'),
  signal: AbortSignal.timeout(5000),
})
console.log(response.status, await response.json())
```

```python
import json, os, urllib.request

request = urllib.request.Request(
    os.environ["SENTORI_INGEST_URL"] + "/v1/events:batch",
    data=open("batch.json", "rb").read(),
    headers={
        "Authorization": "Bearer " + os.environ["SENTORI_TOKEN"],
        "Content-Type": "application/json",
    },
    method="POST",
)
with urllib.request.urlopen(request, timeout=5) as response:
    print(response.status, json.load(response))
```

```go
package main

import (
	"bytes"
	"fmt"
	"net/http"
	"os"
	"time"
)

func main() {
	body, err := os.ReadFile("batch.json")
	if err != nil {
		panic(err)
	}
	req, err := http.NewRequest(http.MethodPost, os.Getenv("SENTORI_INGEST_URL")+"/v1/events:batch", bytes.NewReader(body))
	if err != nil {
		panic(err)
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("SENTORI_TOKEN"))
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 5 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	fmt.Println(res.Status)
}
```

```java
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.time.Duration;

public class SendBatch {
    public static void main(String[] args) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(System.getenv("SENTORI_INGEST_URL") + "/v1/events:batch"))
            .timeout(Duration.ofSeconds(5))
            .header("Authorization", "Bearer " + System.getenv("SENTORI_TOKEN"))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofFile(Path.of("batch.json")))
            .build();
        HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
        System.out.println(response.statusCode() + " " + response.body());
    }
}
```

In a service, build the body from the caught exception instead of a file, and
send it from the background queue described above.

## OpenTelemetry (OTLP/HTTP)

Sentori accepts OTLP over HTTP, in protobuf or JSON, gzip or uncompressed:

| Signal | Endpoint |
|---|---|
| logs | `POST /v1/otlp/v1/logs` |
| traces | `POST /v1/otlp/v1/traces` |

Metrics and OTLP over gRPC are not accepted.

An OpenTelemetry SDK appends `/v1/logs` and `/v1/traces` to its base endpoint,
so the usual environment variables are enough:

```bash
export OTEL_SERVICE_NAME=orders-api
export OTEL_EXPORTER_OTLP_ENDPOINT="https://sentori.example.com/v1/otlp"
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer st_..."
export OTEL_METRICS_EXPORTER=none
```

From an OpenTelemetry Collector, use the `otlphttp` exporter:

```yaml
exporters:
  otlphttp/sentori:
    endpoint: https://sentori.example.com/v1/otlp
    headers:
      Authorization: Bearer st_...
service:
  pipelines:
    logs:
      exporters: [otlphttp/sentori]
    traces:
      exporters: [otlphttp/sentori]
```

### What is kept

| OpenTelemetry | Stored as |
|---|---|
| log record with severity ERROR or FATAL | `error`; `exception.type`, `exception.message` and `exception.stacktrace` fill the error |
| log record with severity WARN | `warn`, named by its `event_name` or by its message with numbers replaced by `#` |
| span event named `exception` | `error`, with the span's method, route, status, duration and trace id as `request` |
| span of kind SERVER with `http.route` | counted into one `http.server` summary per route per minute |
| everything else (INFO and DEBUG logs, other spans, span attributes) | accepted and dropped |

Resource attributes give every event its origin:

| Resource attribute | Field |
|---|---|
| `service.name` (required) | `payload.service.name` |
| `service.instance.id` | `payload.service.instance` |
| `deployment.environment.name` or `deployment.environment` | environment |
| `service.version` | release |
| `telemetry.sdk.language` | `payload.runtime.name` |

Records from a resource without `service.name` are rejected, and the response
says so in `partialSuccess`.

Stack traces in the formats printed by Java, Python, Node.js and Go are read into
frames, so issues group by where they were thrown. Other formats group by error
type and message.

Request summaries are built in memory and stored 30 seconds after their minute
ends. A server restart loses the minutes still open, at most 90 seconds of
summaries.

### Limits and responses

- At most 4 MiB of decompressed body and 1,000 records (log records, span events
  and SERVER spans together) per request; more is refused with `413`.
- `200` with `partialSuccess` lists the records that were rejected and why.
- `429` and `503` carry `Retry-After`; OpenTelemetry exporters retry both. A
  retried request maps to the same event ids, so it does not store duplicates.
- `400` means the body could not be decoded, and `415` means the content type
  was neither `application/x-protobuf` nor `application/json`.

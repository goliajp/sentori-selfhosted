# Sentori Protocol v1

> The wire contract between any SDK and the server. Both sides are
> real code — `sdk/core/src/types.ts` and
> `self-hosted/server/src/handlers/sdk/events.rs` — and this document
> describes them rather than the other way round. A field added on one
> side and not the other is caught by
> `scripts/check-wire-contracts.mjs` for the enumerated unions; the
> rest is on whoever edits.
>
> **This page described v0.x until 2026-08-10** — it documented
> `POST /v1/sessions`, `POST /v1/spans` and `POST /v1/spans:batch`
> (none of which exist), an event schema with `timestamp`,
> `breadcrumbs` and `tags` at the top level (the wire has `occurredAt`
> and a `payload` object), a `402 quota_exceeded` (billing is gone),
> and a size-limit table of constraints nothing enforced. Someone
> implementing against it built a client that 404s.

## Direct backend clients

Rust/Axum services can send the same v1 JSON as the SDKs; use this page and the
instance's `/openapi.json` as the public contract. There is currently no shipped
Rust SDK or committed release date. New optional fields do not require client
changes; ignore unknown response fields and check each batch outcome, even
when the HTTP status is 200.

For each event, `kind`, RFC 3339 `occurredAt`, and string `platform` are required.
`release` and `environment` default to empty strings; set both explicitly.
`name` is required for warn/trace/assert/probe. Errors carry `payload.error`
with `type`, `message`, and an optional array `stack`. `id` is an optional UUID;
UUIDv4 and UUIDv7 are accepted. Mint one globally unique ID per occurrence and
persist that same ID, timestamp and body across retries. Omitting the ID causes
the server to mint one, so retries cannot be deduplicated. Reusing an ID does not
update the stored event, and a duplicate in the same project does not increment
issue counts. Never reuse an ID for another event or project.

Recognized platforms are `javascript`, `ios`, `android`, `web`, `weapp`, and
`server`. Unrecognized strings are normalized to `unknown`. App identity is
scoped by the token's project, platform and identifier, not the display name or
release prefix.

### Server-side services

A backend service reports with `platform: "server"` and names itself in
`payload.service.name` (1 to 200 characters, no control characters). An event
without it is refused with 400 `invalid_payload`. The name is the service's
identity: each service becomes one app of the project, with the service name as
its identifier, and its errors never share an issue with another service.
`payload.service.instance` (host, pod or container) and `payload.runtime`
(`{ "name": "rust", "version": "1.100.1" }`) are optional and shown with the
event. Stacks arrive symbolized; the server does not apply source maps or
native symbols to them, and `inApp` should mark the service's own frames.

An error raised while handling a request carries `payload.request`: `method`,
the route template (not the raw path), `status`, `durationMs` and `requestId`.
Do not send query strings, headers or bodies. A 5xx response without an
underlying error is an `error` of type `Http5xx`; such errors group per
`method route status`, whatever their messages say. A panic is an `error` of
type `panic` with the panic location as its first in-app frame.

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
      "service": { "name": "my-api", "instance": "api-7f9c" },
      "runtime": { "name": "rust", "version": "1.100.1" },
      "error": { "type": "Http5xx", "message": "upstream timed out" },
      "request": { "method": "POST", "route": "/v1/orders/{id}", "status": 502,
                   "durationMs": 30012, "requestId": "4bf92f35" }
    }
  }, {
    "id": "01920000-0000-7000-8000-000000000002",
    "kind": "error",
    "occurredAt": "2026-10-18T06:00:01Z",
    "platform": "server",
    "release": "1.4.0",
    "environment": "production",
    "payload": {
      "service": { "name": "my-api" },
      "error": { "type": "panic", "message": "index out of bounds", "stack": [
        { "file": "src/orders.rs", "function": "my_api::orders::total", "line": 88, "inApp": true },
        { "file": "tokio/src/runtime/task.rs", "function": "poll", "line": 12, "inApp": false }
      ] }
    }
  }]
}
```

Request timing is sent as one summary per route per minute rather than one
event per request: a `trace` named `http.server` whose `payload.data` is
`{ "method", "route", "count", "errors5xx", "p50Ms", "p95Ms", "maxMs" }`.
A backend App registered earlier with platform `javascript` keeps working; its
events stay under that App.

The Rust crate [`sentori`](../sdk/rust/README.md) implements this contract for
`tracing`, panics and axum. Other runtimes can send the same events directly, or
send OpenTelemetry logs and traces to the OTLP intake; see
[Backends without a Sentori SDK](getting-started/backends.md).

Send this to `POST /v1/events:batch` with `Content-Type: application/json` and
`Authorization: Bearer <ingest-token>`. Replace the sample ID for every new
occurrence. Use a bounded background queue, bounded request timeout, and retry
transient delivery failures with backoff; reporting failures must not change
the service's response. This document describes the current v1 contract, not a
promise of advance notifications through a subscription service.

## Design principles

This protocol is intentionally **without legacy**. It does not maintain compatibility with Sentry, OpenTelemetry, or any other prior system. The wire format is not OTLP; the OTLP intake below translates OpenTelemetry logs and traces into this format at the edge. Notable choices:

- **camelCase** field names on the wire (idiomatic for JS/Swift/Kotlin clients; Rust server uses `serde rename_all = "camelCase"`).
- **Full words, never abbreviations** — `timestamp` not `ts`, `message` not `msg`, `function` not `fn`.
- **Single JSON event** — no envelope, no multipart, no streaming. One request = one or many events, all JSON.
- **Flat top-level structure** — no `contexts.{runtime, os, device, app, ...}` nesting tax.
- **Nested `cause`** for error chains, not `exceptions[]` arrays.
- **uuid-v7** for all client-generated IDs (RFC 9562, includes timestamp; sortable; modern).
- **ISO 8601 UTC, millisecond precision** for all timestamps.
- **Five kinds, one envelope** — `error`, `warn`, `trace`, `assert`,
  `probe`. There is no separate transaction, session or span object:
  a duration is a `trace` with a `ms` in its data, and the minute
  before an event travels as `payload.signals` rather than a
  breadcrumb list with its own schema.
- **Top-level is what the server routes on; everything else rides in
  `payload` untouched.** An SDK can add to `payload` without a server
  change or a migration.

## Versioning

API version lives in the URL path: `/v1/...`. Breaking changes ship as `/v2/`. Within a major version all changes are additive (new optional fields, new enum variants — clients ignore unknown).

## Endpoints

### `POST /v1/events`

One event. Body is a single [event object](#event-schema).

Response `202 Accepted`:

```json
{
  "eventId":    "019fe8a0-83a3-70a0-8624-8c4120c06bd5",
  "issueId":    "019fe8a0-83a5-7a60-bc7d-92f16566c7ea",
  "isNewIssue": true,
  "regressed":  false
}
```

`isNewIssue` and `regressed` are what the SDK's own diagnostics and a
CI smoke test read; nothing about delivery depends on them.

### `POST /v1/events:batch`

Up to **200** events in one request, plus optional side channels.

```json
{
  "events": [ /* event objects */ ],
  "assertStats": [
    { "name": "cart.total matched the server", "release": "app@1.2.3+45",
      "passDelta": 4120, "failDelta": 2 }
  ],
  "sessions": [
    { "id": "01920000-0000-7000-8000-000000000001",
      "status": "exited", "release": "app@1.2.3+45", "environment": "production",
      "platform": "ios", "startedAt": "2026-09-30T06:00:00Z",
      "durationMs": 42000, "userId": "…" }
  ],
  "droppedEvents": 3,
  "backendHealthUrl": "https://api.example.com/healthz"
}
```

- `assertStats` — client-side aggregate of assertion passes. An
  assertion that passes forty thousand times must not become forty
  thousand events; only failures are events, and the passes arrive as
  a delta.
- `sessions` — sessions that ended since the last envelope. This is
  the denominator: without it an error count has nothing to divide by
  and the crash-free rate cannot be computed. `status` is one of `ok`,
  `exited`, `errored`, `crashed`, promoted monotonically on the client
  — once `crashed`, a later error cannot demote it. `id` is minted by
  the SDK and a resend carries the same one, so counting is
  idempotent; counting a session twice moves the rate in the
  flattering direction. A session the server cannot read is skipped
  rather than failing the envelope, because the events travelling with
  it are crash reports.
- `droppedEvents` — how many events this SDK discarded since the last
  envelope: a full queue, or a spill it could not write. A loss nobody
  counts is a loss nobody can see.
- `backendHealthUrl` — remembered per project and probed server-side
  once a minute. The app never pings it. Targets must use HTTP or HTTPS on
  port 80 or 443 and resolve entirely to public addresses. Private, loopback,
  link-local and other special-purpose ranges are rejected, including on
  redirects; HTTPS cannot redirect to HTTP. Checks allow at most three redirects
  and a 64 KiB response body. This field does not authorize internal-network probes.

Response `200 OK`, one outcome per event, in order:

```json
{ "accepted": 2, "outcomes": [ { "eventId": "…", "issueId": "…" },
                               { "error": "invalid_payload", "detail": "…" } ] }
```

A malformed event in a batch does not fail the batch — its slot
carries the error and the rest are accepted. A device with one bad
event should not lose the other nineteen.

### `POST /v1/events/{event_id}/attachments/{kind}`

Binary evidence for an event that has already been accepted. `kind`
is one of `logTail`, `replay`, `screens`, `screenshot`,
`sessionTrail`, `stateSnapshot`, `viewTree` — the set a database
CHECK constraint accepts, so anything else is refused here with a
usable message rather than by Postgres.

Sent separately from the event on purpose: the event is small and
must land, the evidence is large and may not.

### `POST /v1/deploys`
Deploy hook (Phase 23 sub-C). Called by CI right after a build reaches users so the
dashboard's release timeline knows when each version went live. Auth uses the same
public token as ingest; rate-limit shares the ingest budget.

Body:

```json
{
  "release":     "myapp@1.2.3+456",
  "environment": "prod",
  "deployedAt":  "2026-05-10T18:30:00Z"
}
```

- `release` — required, ≤ 200 chars; should match the SDK's `release` config exactly.
- `environment` — optional, ≤ 64 chars; mirrors the runtime field but is not enforced.
- `deployedAt` — optional RFC 3339 timestamp. Defaults to server `now()`. Use this for
  backfilling historical deploys or pinning to the CI step time.

Response (`201 Created`):

```json
{
  "release":   "myapp@1.2.3+456",
  "deployAt":  "2026-05-10T18:30:00Z",
  "releaseId": "019e10..."
}
```

Idempotent — re-calling with the same `release` refreshes `deployAt` on the existing
`releases` row instead of creating a duplicate. The `created_at` column stays at the
row's first-touch moment (often when the first event for that release arrived).

Audit row `release.deployed` is recorded with payload `{project_id, release,
environment, deploy_at}`. CI is the actor — there is no user attribution because
token auth has no user identity.

Trailing slashes are not significant.

### `POST /v1/heartbeat/{monitorId}`
Check-in for a heartbeat monitor: a service that the server cannot reach, or a
scheduled job, posts it every interval. Auth uses the same project token as
ingest. No body.

```bash
curl -fsS -X POST -H "Authorization: Bearer $SENTORI_TOKEN" \
  https://sentori.example.com/v1/heartbeat/0193f0c2-6a4e-7c1b-9d2e-3f4a5b6c7d8e
```

- `202 Accepted` `{"accepted": true}` — the check-in counts. Check-ins closer than
  10 seconds apart are accepted but not stored again.
- `404 Not Found` `{"error": "unknown_monitor"}` — no enabled heartbeat monitor with
  this id in the token's project.

A monitor whose interval plus grace period passes without a check-in records a
failed check (`missed_heartbeat`); after the monitor's failure threshold it is down.
The next check-in recovers it. Send the check-in at the end of a job, so a job that
starts but fails is reported as missed.

### `POST /v1/otlp/v1/logs` · `POST /v1/otlp/v1/traces`

OTLP/HTTP intake for services instrumented with OpenTelemetry, with the same
ingest token. Bodies are `application/x-protobuf` or `application/json`, gzip or
uncompressed, up to 4 MiB decompressed and 1,000 records. ERROR and WARN log
records, span events named `exception` and SERVER spans are translated into
`server` events and per-minute `http.server` summaries; everything else is
accepted and dropped. The answer is an OTLP export response in the request's
encoding, with `partialSuccess` when records were rejected. The mapping is in
[Backends without a Sentori SDK](getting-started/backends.md#opentelemetry-otlphttp).

### `POST /v1/releases/{release}/artifacts`
Symbolication artifact upload — the source map, dSYM slice or R8 mapping that turns a
minified or stripped frame back into source. Needs an **api-scope** token, not the
public one shipped inside the app: whoever can replace a release's source map can make
every stack in it symbolicate to whatever they choose.

`multipart/form-data` with two fields:

- `kind` — one of `sourcemap`, `dsym`, `proguard`, `srcbundle`.
- `srcbundle` accepts a UTF-8 source ZIP or legacy JSON mapping relative paths to
  text. ZIPs are read in memory: no absolute/traversal paths, symlinks, encryption
  or duplicate paths; at most 10,000 entries, 512 KiB per source and 64 MiB of
  source text. The optional `sentori-source-manifest.json` declares version 1,
  the exact release, and each file's path, byte length and SHA-256. Its file list
  and hashes must match; a declared release mismatch rejects the upload.
  `sentori sources pack` creates this manifest from selected directories or an
  explicit Git tag. Source bundles supply context after paths and lines are
  known; they do not replace symbolication maps. See the
  [CLI workflow](../sdk/cli/README.md).
- `file` — the artifact. Gzip is inflated server-side, so `foo.map.gz` stores as
  `foo.map`. The **filename is data**: dSYM slices are matched to a crashing frame by
  the debug id embedded in it (`MyApp.app-arm64-<uuid>`).

The release row is created if it does not exist — maps are produced at build time,
usually before the app has ever run and announced its deploy, so requiring the row
first would make the ordering a trap.

Response (`201 Created`):

```json
{
  "id":              "019e10...",
  "kind":            "dsym",
  "name":            "MyApp.app-arm64-E63A748C-3F0E-302D-95EC-8DA5B55C97D9",
  "contentHash":     "990f6675...",
  "sizeBytes":       304857600,
  "debugId":         "E63A748C3F0E302D95EC8DA5B55C97D9",
  "debugIds":        ["E63A748C3F0E302D95EC8DA5B55C97D9"],
  "firstSeen":       true,
  "contentChanged":  true
}
```

- `debugIds` — every debug id (`LC_UUID`) actually present in the uploaded file, read
  from the bytes. A crashing frame carries one of these as its `imageUuid`, and it is
  what decides whether this artifact can serve that stack.
- `debugId` — the first of them, kept for callers that read a single value.
- `firstSeen` — no artifact of this kind and name existed on the release before.
- `contentChanged` — the stored bytes differ from what was there.

The stored `name` is the uploaded filename with any debug id the file carries appended
if it was not there already. Lookup matches a frame's `imageUuid` against the name, so
a dSYM uploaded as plain `MyApp` would otherwise be unreachable — stored, readable, and
matched by nothing. A dSYM carrying no `LC_UUID` at all is reported `usable: false` for
the same reason.

Both flags exist for the re-upload case: re-archiving a build does not guarantee the
same debug id, and an uploader with no way to tell cannot know whether the re-upload
accomplished anything. `first_seen: true` on a dSYM means the server had never held
that slice.

The unique key is `(release, kind, name)`, so a re-upload replaces rather than
accumulating near-duplicates a symbolicator would have to choose between.

### `GET /v1/releases/{release}/artifacts`
What actually landed. Same api-scope token as the upload — reading back what your own
token just wrote is strictly weaker than writing it, and it needs no dashboard session
or project UUID, so a release job can ask.

Response (`200 OK`):

```json
{
  "compatibility": {
    "serverVersion": "5.1.12",
    "artifactProtocol": 1,
    "sourceBundleFormats": ["zip", "json"],
    "verification": ["sha256", "format"]
  },
  "release": "myapp@1.2.3+456",
  "known":   true,
  "kinds":   { "sourcemap": 1, "dsym": 2, "proguard": 0, "srcbundle": 0 },
  "missing": ["proguard", "srcbundle"],
  "artifacts": [
    {
      "kind":        "dsym",
      "name":        "MyApp.app-arm64-E63A748C-3F0E-302D-95EC-8DA5B55C97D9",
      "debugId":     "E63A748C3F0E302D95EC8DA5B55C97D9",
      "contentHash": "571e3b3d...",
      "sizeBytes":   304857600,
      "createdAt":   "2026-08-09T17:33:49.239248Z"
    }
  ]
}
```

- `compatibility` is an additive capability advertisement, also returned when
  `known` is false. `serverVersion` identifies the binary; it is not a substitute
  for capability negotiation. Older servers omit this field. CLI 1.6 checks
  artifact protocol 1 and `sha256`/`format` verification before unified uploads;
  source ZIPs additionally require `zip` in `sourceBundleFormats`. It rejects
  unsupported ZIP plans before uploading any files. Existing non-ZIP pipelines
  and old clients keep using the same endpoint.
- `kinds` carries **every** kind with a count, zeros included: a gate wants to test a
  number, not the absence of a key.
- `known` is false when this instance has never heard the release name at all. A typo
  in the release string and a release nobody uploaded to look identical otherwise, and
  only one of them is fixed by uploading.

Scoped to the token's project: two projects with a release of the same name see only
their own.

`sentori-cli artifacts check --release <r> --expect sourcemap,dsym` wraps this and is
a kind-presence gate. CLI 1.6 `sentori verify` checks the exact configured files
and their format verdicts; `sentori doctor` checks credentials and compatibility.
These checks return nonzero on failure. Uploads remain lenient unless `--strict`
is supplied. See the [CLI guide](../sdk/cli/README.md).

### Conventions

Every field on `/v1`, in both directions, is **camelCase** — `appUserId`, `spToken`,
`sentAt`, `providerOutcome`. Paths are lowercase with hyphens where a segment needs
two words (`expo-compat`). Timestamps are RFC3339 and end in `At`. Errors are
`{"error": "<code>"}`, plus `detail` and `field` where there is one.

Two ids, two words: **`sendId`** is one call to `POST /v1/push/sends`; **`deliveryId`**
is one device's row inside it. They shared the word `send` until 3.0.0, and passing
one where the other belonged was a 404 with no hint which.

### `POST /v1/push/devices`
Register this device so Sentori can reach it. Ingest-scope token — the same one the
app already ships with.

```json
{
  "kind":        "apns",
  "nativeToken": "9f2c…",
  "env":         "sandbox",
  "userKey":     "ca010ec7…",
  "installId":   "6b1f…",
  "metadata":    { "appVersion": "4.2.1", "channel": "store" },
  "traits":      { "plan": "pro", "locale": "ja-JP" }
}
```

- `kind` is `apns` | `fcm` | `webpush` | `hcm` | `mipush`. **Not `provider`** — the
  React Native SDK sent that name for a year and earned a 422 for every registration
  it ever attempted.
- `env` is `sandbox` | `production`, and only APNs has the distinction: a token minted
  against one host is rejected by the other. FCM is a single host, so an `env` there
  would be a claim about a split that does not exist.
- `userKey` is the same salted-nothing identity hash every event carries
  (`SHA-256` of the normalised id, computed on the device). With it, an issue can
  reach the people it happened to; without it the device receives broadcasts only.
  The dashboard shows the difference as "N devices, M addressable".
- `metadata` is yours, stored verbatim and shown per device in Push ▸ Devices.
  Needs server ≥ 2.22.0 — before that the field reached neither the SDK's request nor
  the server's struct, and every row read `{}`.
- `traits` is what you know about the **person**, and what a send selects on: plan,
  cohort, org. Kept apart from `metadata`, which is about the build — otherwise a
  channel called `pro` answers a send aimed at the pro plan. Unlike `userKey` these
  travel raw, which is the point of the pair: the identity stays unreadable and the
  attributes stay selectable. Put nothing identifying here.
  Omitting `traits` keeps what the row has; sending `{}` clears them, which is what
  signing out sends. Needs server ≥ 2.28.0.
- `installId` is yours to mint once per install and keep. It is the upsert key, so a
  rotated vendor token updates this device instead of creating a second one under a
  new address. Never echoed back — the address a caller sends to is the row id, and an
  identifier that can claim a row must not be one that travels through logs.

Response (`202 Accepted`):

```json
{ "spToken": "019ff080-2aeb-7e30-aba1-4431b296d120", "isNew": true }
```

`spToken` is the `device_tokens` row id — a **bare uuid**. It carried an `ipt_`
prefix in v0.2. Anything routing on that prefix silently sends to the wrong place
after upgrading, so accept both while old devices are still registered.

Re-registering the same `(project, kind, nativeToken)` updates in place and un-revokes;
`env`, `userKey` and `metadata` are kept when the new call omits them. Calling this on
every launch is the intended usage.

### `DELETE /v1/push/devices/{spToken}`
Revoke. Ingest-scope. `202 Accepted` with `{"status":"revoked"}`, and idempotent — a
handle that is already revoked or was never yours is not an error worth failing a
sign-out over.

### `POST /v1/push/sends`
Send. **api-scope** token: an ingest token is in every copy of your app, and a
credential that can send notifications to your users is not one to hand out.

```json
{
  "spTokens": ["019ff080-…"],
  "payload":  { "title": "Back in stock", "body": "…" },
  "idempotencyKey": "restock-2026-08-11-u123"
}
```

`idempotencyKey` dedups **per device per key**: retrying the same send with the same
key queues nothing extra, and `queued` comes back as the number actually added. It had
the wrong grain until server 2.30.0 — the index was per project per key, so one send to
more than one device collided with itself and the whole call answered 500. A key was
only ever safe for an audience of exactly one.

`payload` is passed to the vendor verbatim. Response (`202 Accepted`):

```json
{ "sendId": "01a0…", "queued": 128, "capped": false }
```

`sendId` is the id **for this call** — one id however large the audience — and what
`GET /v1/push/sends/{sendId}` reports on. A background worker drains the queue every
5 s, retries, and quarantines a token the vendor rejects permanently.

`capped` is true when the audience was larger than one call will take (100 000), so
somebody did not get it. There is no array of per-device ids: `/deliveries` walks
those, and returning them inline was megabytes of uuid for a large send.

#### Legacy Insight sender (server 5.0.0)

Existing Insight backends can keep `POST /v1/push/send` with this single-device
request. Both a bare device UUID and its historical `ipt_<uuid>` spelling resolve
to the same device **inside the token's project**:

```json
{
  "to": "ipt_019ff080-2aeb-7e30-aba1-4431b296d120",
  "title": "Camera event",
  "body": "A new event is available",
  "data": { "camera_id": "camera-123" }
}
```

The response is `202` with `{"tickets":[{"id":"<delivery UUID>","status":"queued"}]}`.
Each ticket names a **delivery**, usable at `GET /v1/push/deliveries/{deliveryId}`;
it is not a batch `sendId`. Queued means accepted for processing, not delivered to
the phone. The adapter shares the normal queue, worker and `api`-scope requirement.
Missing credentials return `401`, ingest-only credentials `403`, and malformed,
missing, revoked or foreign-project device addresses `400`. It never interprets an
unknown handle as a provider token or expands it into an audience.

Optional `idempotencyKey`, `campaignId` and `templateId` use the normal send
semantics. A deduplicated retry queues nothing new and returns an empty `tickets`
array. This compatibility route covers Insight's single-recipient message; arrays,
legacy scheduling/options and audience objects are rejected rather than silently
discarded. New integrations should use `/v1/push/sends`.

`POST /v1/push/tokens` also accepts the pre-v3 registration request and adds
`token_id` and `is_new` aliases to `spToken` and `isNew`. Its `id` is the historical
`ipt_<uuid>` address. The older `provider` spelling of `kind` is accepted and returns
`200`; `kind` requests return `202`. `DELETE /v1/push/tokens/{handle}` accepts either
device spelling and revokes the same row. The canonical `/devices` response stays
unchanged. These adapters do not migrate devices from a different database.

For an in-place upgrade, retain the database, blob volume, ingest hostname and
project tokens, plus push credentials and their encryption key. Existing Insight
event reporting needs no configuration change on that basis. Verify registration,
an old-format send, actual provider delivery, revocation and permission rejection
before switching traffic. Moving to a different Cloud workspace requires a
separate data and credential migration.

The removed paths and fields predate v4.1.1; they were changed during the v3 API
consolidation while still under `/v1/`, contrary to the compatibility promise
below. This adapter restores the documented subset; it is not a claim that every
historical push API is supported. No removal date is set for these restored routes.

#### Who it goes to

Six ways, and they are one mechanism. `spTokens` / `tokenIds` / `nativeTokens` /
`topic` name devices; `appUserId` / `traits` / `audience` name people. Several device
modes together are a union. Only one of the three people modes may be given at a
time — a caller who sets two meant one of them, and guessing produces a send that
goes somewhere plausible and wrong; write them as one `audience` instead.

```json
{ "appUserId": "usr_123", "payload": { … } }
```

The id is hashed here the way the device hashed it, so it is compared against the
same value. Shorthand for `{"audience": {"user": "usr_123"}}`.

```json
{ "traits": { "plan": "pro", "locale": "ja-JP" }, "payload": { … } }
```

Every trait must match. Shorthand for an `audience` of equalities.

```json
{
  "audience": { "all": [
    { "trait":  "plan",       "in": ["pro", "team"] },
    { "device": "appVersion", "versionGte": "4.2" },
    { "any": [ { "trait": "locale", "is": "ja-JP" },
               { "trait": "org",    "is": "acme"  } ] },
    { "not": { "trait": "churned", "is": true } }
  ] },
  "payload": { … }
}
```

A tree, not a string: the dashboard's condition editor builds and reads a structure,
and a grammar would mean writing a parser and then the same structure behind it.

- **Groups** — `all`, `any`, `not`. An `any` with no branches matches nothing, which
  is what an editor holds the moment someone adds an or-group before filling it in.
- **Leaves** name one of `trait` (the person, from `user()`), `device` (the build,
  from `register()`), `user` / `userKey` (the identity), or `issue`.
- `{"issue": "<issue id>"}` selects everyone that issue happened to — the devices
  whose identity matches a row in the issue's hit table, which ingest writes. It is
  what "tell the people who hit this that it is fixed" compiles to, and the dashboard
  links to it from the issue's impact line. An id from another project selects
  nothing.
- **Comparisons** — `is`, `isNot`, `in`, `exists`, `prefix`, `gte` / `gt` / `lte` /
  `lt` (numbers), and `versionGte` / `versionGt` / `versionLte` / `versionLt`.
- **Use the version operators for versions.** As text `4.10.0` sorts *below* `4.2`,
  which is wrong for the first time on the day you ship your tenth minor release.
  `4.2` and `4.2.0` are the same version; a build suffix is ignored; anything
  unparseable is left out rather than swept in.
- At most 64 conditions, nested at most 8 deep. Explicit id lists are capped at 1 000
  — more than that is an audience, not a list.

An audience selects only live devices, and only ones whose `traits` were set: a device
that registered before `sentori.user()` ran carries none. The SDKs re-register by
themselves when the person changes, so ordering `user()` and `register()` no longer
matters (native ≥ 1.7.0).

### `POST /v1/push/audience/count`
How many devices an audience selects, without sending to it. **api-scope**, same body
as a send's targeting (`appUserId` / `traits` / `audience`), answers `{"matched": n}`.

The same compiled query the send runs with `count(*)` in front, so it is not an
estimate of what a send would do. The dashboard has counted before sending since
audiences existed and refuses to send to a number nobody read; a backend had no way
to — the preview is behind a browser session — so the one caller that sends on a timer
was the one that could not find out how large a condition had grown. Added in 2.31.0.

### `GET /v1/push/sends/{sendId}`
What happened to one call. **api-scope.** One poll answers it, whatever the size.

```json
{
  "sendId":  "01a0…",
  "state":   "in_flight",
  "createdAt": "2026-08-15T04:00:00Z",
  "lastSentAt": "2026-08-15T04:00:07Z",
  "counts":  { "total": 128, "queued": 12, "sent": 110, "failed": 6, "delivered": 74 },
  "reasons": [ { "reason": "BadDeviceToken", "count": 5 } ]
}
```

- **`state`** is `in_flight` while anything is still queued, `done` when nothing is.
  It says whether to keep polling — not whether everything arrived.
- **`sent` is not `delivered`.** `sent` means the vendor accepted it; `delivered`
  means the device told us, which only happens for apps whose SDK acks. Reading one
  as the other is how an integrator concludes a notification arrived while the phone
  was off. `delivered` is a subset of `sent`, and a zero there is not evidence of
  non-delivery.
- `404` for an id nobody minted.

### `GET /v1/push/sends/{sendId}/deliveries`
The rows behind the aggregate, one per device. **api-scope.**

`?status=failed` narrows to one state, `?limit=` (≤ 1000) sizes the page, and
`?cursor=` takes the previous page's `nextCursor`. Keyset, not offset: walking a
hundred thousand rows with an offset makes the last page cost a hundred thousand rows
to skip. `nextCursor` is absent on the last page rather than present-and-empty, so a
caller never asks for a page to find out there is none.

```json
{
  "deliveries": [
    { "deliveryId": "…", "spToken": "…", "status": "failed", "provider": "apns",
      "providerOutcome": "410", "error": "BadDeviceToken",
      "sentAt": "…", "deliveredAt": null, "retryCount": 3 }
  ],
  "nextCursor": "…"
}
```

### `GET /v1/push/deliveries/{deliveryId}` · `POST /v1/push/deliveries/{deliveryId}/ack`
One device's row, by the id from `deliveries[].deliveryId` — the same fields the
listing returns, because it is the same row. `404` when there is no such row.

The ack is what makes `delivered` mean anything: the SDK posts it when a notification
arrives, with an optional `{"ackSessionId": "…"}` so opening the same one twice
records once.

### `POST /v1/push/expo-compat/send` · `GET /v1/push/expo-compat/receipts/{send_id}`
Expo's server wire shape, in and out, in front of the same pipeline. A backend written
against `expo-server-sdk` can point at Sentori without changing its call sites. This
is the *server* shape only — the client side is `sentori.push.register()`.

### Topics and preferences
`POST` / `DELETE /v1/push/devices/{spToken}/topics[/{topic}]` subscribe and
unsubscribe; `GET` / `PUT /v1/push/users/{user_key}/preferences[/{category}]` read and
set per-category opt-outs. Both ingest-scope.

## Authentication and headers

| Header | Required | Example |
|---|---|---|
| `Authorization: Bearer <token>` | **yes** | `Bearer st_ahrpgkcuc…` |
| `Content-Type: application/json` | **yes** | `multipart/form-data` on the artifact and attachment routes only |
| `Sentori-Sdk` | no | `react-native/5.7.0` — who is reporting; the server records it and nothing branches on it |

The event's `id` is the idempotency key: re-sending the same id
returns `202` with the original `issueId`, `isNewIssue: false`, and
changes nothing — no second row, no second count against the issue.
That is the case a mobile SDK hits whenever a response is lost in
transit, so it is a success rather than a conflict. There is no
`Idempotency-Key` header.

(Until server 2.18.0 a resend was a primary-key violation surfaced as
`500 ingest_failed` — which this document tells SDKs to retry, so it
failed three more times and logged a dropped batch, for an event
already safely stored.)

The server does not negotiate a wire compatibility shim. `/v1` is
additive within its major version (see
[compatibility promises](#compatibility-promises)); an SDK that needs
a different shape needs `/v2`.

### Cross-origin requests

`/v1/*` answers browsers. The preflight allows any origin, the methods
`GET`, `POST` and `OPTIONS`, and the headers `Authorization`,
`Content-Type` and `Sentori-Sdk`, and caches that answer for 600
seconds.

Any origin, deliberately. An ingest token ships inside the page's
JavaScript, so an origin allowlist is not a security boundary — it is
a setting every self-hoster would have to find before a single web
event arrived. What keeps the wildcard safe is that credentials are
**not** allowed: no cookie or session rides one of these requests, and
a browser refuses the wildcard-plus-credentials combination outright.

The admin API under `/admin/*` is cookie-authenticated and answers no
cross-origin request at all; allowing one would be a CSRF surface.

A reverse proxy that adds its own `Access-Control-Allow-Origin` will
produce two of the header, which browsers treat as none. Pass these
through rather than setting them.

## Token and ingest URL

### Token format

`st_<random>` — one prefix, two scopes.

- **ingest** — what ships inside your app. It can post events and
  attachments and nothing else.
- **api** — what your CI holds. It uploads symbolication artifacts,
  reads back what landed, and drives the triage API.

The scope is a property of the token on the server, not of its text:
you cannot tell them apart by looking, and an ingest token on an
artifact upload is refused with `403 admin_token_required`. That
refusal matters — whoever can replace a release's source map can make
every stack in it symbolicate to whatever they choose, and the ingest
token is in the hands of everyone who has the app.

(The v0 `st_pk_…` / `sk_…` split is gone; a 4.x `st_pk_` token is
refused by this server.)

The token alone identifies the project — there is no project id in
any URL or header.

The token alone identifies a project — there is no separate project ID in URLs or headers.

### Ingest URL

The SDK takes two **independent** configuration fields, never combined into a single URL:

```ts
sentori.init({
  token: 'st_01j5y9z3vk8x4rmt2pcqjf7nw9',
  release: 'myapp@1.2.3+456',
  ingestUrl: 'https://sentori.example.com', // required — your instance
});
```

There is no default. `init()` without an `ingestUrl` silently leaves
every verb a no-op. SDK diagnostics require an explicit `logLevel`;
SDK failures do not write to the host console by default. The SDK never
falls back to another instance's host.

`ingestUrl` is the origin of the instance you run:

```ts
sentori.init({
  token: 'st_...',
  release: 'myapp@1.2.3+456',
  ingestUrl: 'https://sentori.your-company.com',
});
```

Environment variables: `SENTORI_TOKEN`, `SENTORI_INGEST_URL`.

### No DSN URL

Sentori does **not** use Sentry's `https://<key>@<host>/<id>` DSN format:
1. URL-embedded tokens leak whenever a logging framework records request URLs.
2. Token rotation should be independent of host change.
3. Two `.env` variables are clearer than parsing a DSN string.

Documentation **must not** use the term "DSN". Always say "token + ingest URL".

## Response codes

| Code | Meaning | Body |
|---|---|---|
| `202 Accepted` | single event accepted | `{ "eventId", "issueId", "isNewIssue", "regressed" }` |
| `200 OK` | batch processed (per-event outcomes inside) | `{ "accepted", "outcomes": [...] }` |
| `400 Bad Request` | the event could not be read | `{ "error": "invalid_payload", "detail": "<what>" }` |
| `401 Unauthorized` | missing, malformed or unknown token | `{ "error": "unauthorized", "hint": "<what is likely wrong>" }` |
| `403 Forbidden` | right token, wrong scope — e.g. an ingest token on an artifact upload | `{ "error": "admin_token_required", "hint": "…" }` |
| `413 Payload Too Large` | body over the route's limit | `{ "error": "too_large", "max": …, "got": … }` |
| `429 Too Many Requests` | rate limited | `{ "error": "rate_limited", "retryAfterMs": 1000 }` |
| `500 Internal Server Error` | server fault; retry with backoff | `{ "error": "ingest_failed" }` |

There is no `402`. Sentori has no quota to exhaust.

On `5xx` an SDK SHOULD back off exponentially — 1s, 2s, 4s, at most
three tries — and then drop rather than grow a queue without bound.
On `400` it MUST NOT retry: the same bytes will fail the same way.

## Event schema

Top-level fields are what the server routes, fingerprints and filters
on. Everything else rides in `payload`, stored as sent.

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (uuid-v7) | no | client-minted; the server mints one when absent |
| `kind` | `error` \| `warn` \| `trace` \| `assert` \| `probe` | **yes** | the five kinds |
| `occurredAt` | string (RFC 3339) | **yes** | when it happened, not when it was sent |
| `platform` | `javascript` \| `ios` \| `android` \| `web` \| `weapp` \| `server` | **yes** | a value this server does not know is stored as `unknown` rather than refused, so an SDK newer than its server still delivers |
| `release` | string | no | `<name>@<version>+<build>`. Empty is accepted and costs you symbolication, regression anchoring and the release spread |
| `environment` | string | no | free text; `production` / `staging` / whatever you deploy |
| `name` | string | no | the `warn` / `trace` / `assert` name, or the `probe` ref. Part of the fingerprint for those kinds |
| `surface` | object | no | `{ screen, element }` — where it happened. Fingerprint input for `warn` |
| `userKey` | string | no | salted identity hash, computed **client-side**. The server never sees an identifier it could reverse |
| `payload` | object | **yes** | below |

### `payload`

| Field | Type | Notes |
|---|---|---|
| `error` | Error | required in practice for `kind: error` — it is what gets fingerprinted and symbolicated |
| `device` | Device | os, model, locale, screen, memory, battery, network |
| `app` | App | `{ version, build, framework: { name, version } }` |
| `signals` | array\<Signal\> | the minute before, see below |
| `data` | object | the verb's `data` argument, error instances already serialised |
| `context` | object | ambient flags and tags patched via `sentori.context()`; the dashboard slices on these |
| *(anything else)* | | stored untouched — this is how an SDK adds a field without a server release |

### Signal

The rolling context that replaces the breadcrumb list. It ships
inside `payload.signals` when an `error` or `warn` goes out, and
nowhere else — a quiet app sends none of it.

```json
{ "t": -9.0, "kind": "http",
  "data": { "method": "POST", "url": "/v1/pay/token", "status": 504, "ms": 30012 } }
```

- `t` — seconds relative to the event, negative for before.
- `kind` — free string, no server-side enum. Produced automatically:
  `nav`, `tap`, `lifecycle`, `freeze`, `push`. Hosts push their own
  with `pushSignal(kind, data)`.
- Dashboard conventions: `http` with `{ method, url, status, ms }`
  renders as a request line and colours a failure; `trace` is for
  quiet business breadcrumbs. Any other kind renders its data as
  `k=v`.

The SDK deliberately does **not** monkey-patch `fetch`/`XHR`. A host's
own interceptor is the right producer, and wrapping the network stack
of an app you do not own is not a free thing to do.

## Error schema

```json
{
  "type": "TypeError",
  "message": "Cannot read property 'id' of undefined",
  "stack": [ /* Frame */ ],
  "cause": { "type": "NetworkError", "message": "…", "stack": [ … ] }
}
```

`cause` nests rather than flattening into an `exceptions[]` array —
the chain is a chain, and the useful frame is usually several
`wrap and rethrow` layers above the throw site.

## Frame schema

| Field | Type | Notes |
|---|---|---|
| `file` | string | as the runtime reported it; rewritten to the source path when a map resolves it |
| `function` | string | |
| `line` / `column` | number | 1-indexed line, 0-indexed column — what every JS engine reports |
| `inApp` | boolean | your code rather than a dependency. Fingerprints are built from in-app frames, so a library upgrade does not mint new issues |
| `absolutePath` | string | |

Server-set once a map resolves the frame: `symbolicated: true`,
`minifiedFile` / `minifiedLine` / `minifiedColumn` (kept so a later
pass can re-resolve), and `preContext` / `contextLine` / `postContext`
when the map embedded `sourcesContent`.

## Batch wrapper

See [`POST /v1/events:batch`](#post-v1eventsbatch). `events` is
required; `assertStats`, `sessions`, `droppedEvents` and
`backendHealthUrl` are optional side
channels on the same request rather than endpoints of their own —
a quiet SDK should make one request, not three.

## Size limits

| Item | Limit | Enforced by |
|---|---|---|
| events per batch | 200 | `400 batch_too_large` |
| artifact upload, on the wire | 256 MB | route body limit; bigger artifacts arrive gzipped |
| artifact, decompressed | 512 MB | `413 too_large` |
| event / batch body | axum's default request limit | `413` |

That is the whole list. Earlier versions of this page tabulated
per-event caps on breadcrumbs, stack frames, cause depth and tag
sizes; none of them were ever enforced, and a documented limit nobody
checks is worse than none — it reads as a guarantee.

## Rate limits

Per **token**, in-memory, sliding window, defaults tunable by env:

| Setting | Default |
|---|---|
| `SENTORI_RATELIMIT_PER_TOKEN_RPS` | 100 events/sec |
| `SENTORI_RATELIMIT_WINDOW_SEC` | 1 |
| `SENTORI_RATELIMIT_DISABLED` | off |

The auth surface has its own, per IP: `SENTORI_AUTH_RATELIMIT_PER_IP`
(10) over `SENTORI_AUTH_RATELIMIT_WINDOW_SEC` (300) — a brute-force
response that stays loud without throttling a legitimate SDK burst.

Over the limit is `429` with `retryAfterMs`. The SDK MUST NOT retry
sooner.

## Examples

### A JS error

```json
{
  "kind": "error",
  "occurredAt": "2026-08-09T22:00:00.000Z",
  "platform": "android",
  "release": "myapp@1.2.3+456",
  "environment": "production",
  "userKey": "a91f3c02deadbeefa91f3c02deadbeef",
  "payload": {
    "error": {
      "type": "TypeError",
      "message": "Cannot read property 'id' of undefined",
      "stack": [
        { "file": "index.android.bundle", "line": 1, "column": 289430,
          "function": "e", "inApp": true }
      ]
    },
    "device": { "os": "Android", "osVersion": "15", "model": "Pixel 8",
                "locale": "ja-JP", "network": "wifi" },
    "app": { "version": "1.2.3", "build": "456",
             "framework": { "name": "react-native", "version": "0.85.3" } },
    "signals": [
      { "t": -24.0, "kind": "nav", "data": { "from": "Cart", "to": "Checkout" } },
      { "t": -11.1, "kind": "tap", "data": { "target": "Pay now", "x": 195, "y": 788 } },
      { "t": -9.0,  "kind": "http",
        "data": { "method": "POST", "url": "/v1/pay/token", "status": 504, "ms": 30012 } }
    ],
    "context": { "tenant": "acme", "plan": "pro" }
  }
}
```

The stack arrives minified. With a source map on the release it is
rewritten at ingest — before fingerprinting, so a column shift in a
rebuild cannot mint a new issue — and again by a later pass if the map
arrives after the crash did.

### A warn

No error object; `name` and `surface` are the fingerprint.

```json
{
  "kind": "warn",
  "occurredAt": "2026-08-09T22:00:00.000Z",
  "platform": "ios",
  "release": "myapp@1.2.3+456",
  "environment": "production",
  "name": "dead_button",
  "surface": { "screen": "Checkout", "element": "PayButton" },
  "payload": { "data": { "taps": 3, "withinMs": 1200 } }
}
```

### An assert failure

Passes never travel as events — they arrive as `assertStats` deltas on
a batch. Only the failure is an event.

```json
{
  "kind": "assert",
  "occurredAt": "2026-08-09T22:00:00.000Z",
  "platform": "ios",
  "release": "myapp@1.2.3+456",
  "environment": "production",
  "name": "cart.total matched the server",
  "payload": { "data": { "local": 4200, "server": 4150 } }
}
```

### A probe

A tripwire in a branch that was supposed to be dead. A probe that
never fires is the point; one that does says a fix stopped holding.

```json
{
  "kind": "probe",
  "occurredAt": "2026-08-09T22:00:00.000Z",
  "platform": "android",
  "release": "myapp@1.2.3+456",
  "environment": "production",
  "name": "checkout-double-charge",
  "payload": { "data": { "orderId": "o_8812" } }
}
```

## Compatibility promises

Within `/v1/`:

- The server SHALL NOT remove existing fields nor change their types.
- The server MAY add new optional fields; SDKs MUST ignore unknown fields.
- The server MAY add new enum variants; SDKs MUST treat unknown variants as `"other"` (or equivalent fallback).
- The SDK MAY omit any field marked "required: no".
- Breaking changes ship under `/v2/` with a 12-month overlap with `/v1/`.

## Document history

- **v0** — 2026-05-09 — initial draft.
- **v0.1.x** — 2026-05-10 — audit webhook, `POST /v1/deploys`,
  `POST /v1/sessions`.
- **v1** — 2026-08-10 — rewritten against the shipped code. Removed
  `POST /v1/sessions`, `POST /v1/spans`, `POST /v1/spans:batch`, the
  span and breadcrumb schemas, the `402` quota response, the
  unenforced size-limit table, the never-built audit webhook and a
  header table describing negotiation the server does not do.
  Documented the attachment endpoint, the five-kind event, `payload`,
  signals, and the limits that exist.


## Server-discovered apps

The ingestion address and credentials are project-scoped. Clients do not need
an app ID or a registration call. The server associates each accepted event or
session with an app using its canonical runtime platform and available identity:
`payload.app.identifier`, `payload.app.bundleIdentifier`, or
`payload.app.packageName` for events, then the name before the final `@` in the
release. Session identity fields, when present, live under `app`. Invalid or
absent identity falls back to the release prefix, then a default app for that
platform. Existing clients and release strings remain supported.

The dashboard API exposes `GET /admin/api/projects/{project_id}/apps` and
`PATCH /admin/api/projects/{project_id}/apps/{app_id}`. An owner may preconfigure
an app with `POST /admin/api/projects/{project_id}/apps`, passing `platform`,
`identifier`, `name`, and `kind`; duplicate project/platform/identifier returns 409.
Metadata updates require an owner and `expectedVersion`; optional `name` and `repositoryUrl` strings can
be cleared with an empty string. An optional `kind` update accepts `ios`, `android`, `webapi`, `webapp`, `weapp`, `service`, or `unknown`.
Kind describes the product role independently of its telemetry platform.
Repository URLs must be HTTP(S) without embedded credentials, query or fragment.

Project health includes `apps` and `artifactSummary`. Release listing accepts
`appId` and returns associated `apps` for each build. Crash-free statistics accept
`appId` alongside `projectId`, applying it to totals, release groups and trends.
App membership, metadata and release associations are included in backups and
project transfers. Legacy project platform and release fields remain available
for API compatibility; a project platform value does not establish an app.

API-scope tokens can inspect their selected project through `GET /api/project`
and its apps through `GET /api/apps`. `GET /api/issues` accepts `appId`,
`platform`, `environment`, and `release`; aggregates use matching events, and
foreign App IDs are rejected. Ingest tokens cannot use these read endpoints.
The issue list also accepts `status` (`open`, `resolved`, `ignored`, `all`),
`kind`, `limit` (default 50, clamped to 1–200) and `offset` (default 0,
non-negative). Its response includes `issues`, `total`, `limit`, `offset`,
and `nextOffset` (null at the end). `total` remains available past the last
page. Ordering is by live impact; concurrent ingestion can move rows between
pages, so pagination is not a snapshot export.

## Error grouping

Within a project, environment and platform always split issue groups, and for
`server` events so does the service name. For an
error the server hashes its type and the ordered `file:function` pairs of
in-app frames. If none exist, it uses available function names from all frames.
Only when that signature is empty does it use type plus message, replacing each
ASCII digit run with `#`. For example, messages containing 404 and 503 otherwise
identically are grouped together. Line/column, release and `payload.data.url`
are not separate grouping inputs. Different call paths can create separate
issues with identical titles. SDK-captured native stacks count even when the
caller only supplied a message. App identifiers are event dimensions, not part
of the current issue fingerprint.

## Web monitoring

`POST /v1/web/visits` takes an ingest token and `{ "visits": [...] }` with one
to twenty sampled visits. A Web App must already exist in that project.
Each visit includes `id`, increasing `revision`, `startedAt`, `appIdentifier`,
`release`, `environment`, normalized `route`, `deviceClass`, `navigationType`,
`sampleRate`, `browser`, `metrics`, `missing`, `errorCount`,
`resourceErrorCount` and bounded `diagnostics`. Newer revisions replace the same
visit without adding a denominator. The default body limit is 64 KiB; visits
older than one day are rejected. The generated OpenAPI describes field types.

An API token can read `GET /api/web/performance?app=<uuid>`, optionally filtering
by `hours` (1–720), `route`, `release`, `environment` and `device`. Results include
sample counts, inverse-sampling-weighted visit error rate, device-separated
metric p75 (also returned below 20 samples, with `assessment: insufficient-data`), missing-value coverage, recent diagnostics and at most twenty issue
groups from the latest 500 matching error events. At least twenty metric samples
are required for an assessment. Retention is at most thirty days and can be
shorter under the instance's Cloud entitlement.

`GET /api/web/checks?app=<uuid>` returns configurations, versions and health.
`GET /api/web/runs?app=<uuid>[&id=<uuid>]` returns the latest fifty runs or one
exact run. Run results identify `source: synthetic`, browser/Lighthouse versions,
measurement profile, coverage and bounded findings with severity, evidence and
advice. They do not contain screenshots, page HTML or authentication secrets.

`POST /api/web/checks` accepts an action and a unique `commandId` UUID:

- `create`: `configuration`.
- `update`: `id`, `expectedVersion`, `configuration`.
- `delete`: `id`, `expectedVersion`.
- `run`: `id`, optional `trigger` (`manual` or `deployment`).

Replay the identical command ID and body to recover a committed result. Reusing
an ID with another body returns conflict. Configurations require `appId`, `name`,
`url` and `policy` (`public` or `private`). Optional fields are `allowedOrigins`,
`readySelector`, `authProfile`, `steps`, `intervalSeconds`, `budgets`,
`environment`, `enabled`, `lighthouse`, `device`, `alerts` and `failureThreshold`.
Defaults: recurrence, alerts and Lighthouse off; desktop; failure threshold two.
An enabled schedule requires an interval from 900 to 604800 seconds. Manual
execution is allowed for a configuration whose schedule is disabled.

URLs must use public HTTP(S) destinations and standard ports, without credentials
or query strings. DNS answers, redirects and subresources obey the runner's
public-address policy. Up to sixteen additional exact origins and ten declarative
steps are accepted. Steps support `click`, `waitFor` and `assertText` with a
selector and, for text assertions, a value. Arbitrary scripts are not accepted.
Budgets optionally specify `lcpMs`, `tbtMs` and `cls`. `authProfile` names a
runner-local test identity scoped to the same project and app.

A project may have fifty configurations and two queued/running jobs. Two jobs
may run globally. Leases expire after five minutes. Configuration changes,
instance generation changes and migration fences invalidate stale results.
Restoring a snapshot disables schedules and cancels pending jobs. Monitoring
failures break consecutive site-failure counts and do not trigger outage alerts.

## Machine issue consumption: read and watch

An unattended harness uses a project **`api`-scope bearer token**. The
SDK's `ingest` token cannot read diagnostics. Provision the machine token
once, keep it in the harness's secret store, and rotate it through the
normal project token lifecycle. No browser session or manual triage is
needed for subsequent reads. API tokens currently also authorize notes
and resolution; they are not read-only credentials.

| Operation | Request |
|---|---|
| Ranked triage shortlist | `GET /api/issues?status=open&limit=50` |
| Complete incremental discovery | `GET /api/issues/watch?limit=50&waitSeconds=25` |
| Resume discovery | Same request with the previous `nextCursor` as `cursor` |
| Structured evidence | `GET /api/issues/{issue_id}/bundle?format=json` |
| Human-readable evidence | `GET /api/issues/{issue_id}/bundle?format=markdown` |
| Diagnostic attachment | `GET /api/issues/{issue_id}/attachments/{att_ref}` |
| Record investigation or fix | `POST /api/issues/{issue_id}/notes` with `{"body":"…"}` |
| Resolve against a shipped fix | `POST /api/issues/{issue_id}/resolve` with `{"release":"…"}` |

The ranked shortlist is bounded and is not a complete synchronization
mechanism. Use watch to discover all issues. Its first call, without a
cursor, replays retained changes, including a `snapshot` entry for every
issue present when the feed was enabled. There is no list/watch gap.

### Watch contract

```sh
curl --fail-with-body --get "$SENTORI_API_URL/api/issues/watch" \
  -H "Authorization: Bearer $SENTORI_TOKEN" \
  --data-urlencode "cursor=$SAVED_CURSOR" \
  --data-urlencode 'limit=50' \
  --data-urlencode 'waitSeconds=25'
```

Omit the `cursor` parameter on the first request; an empty string is not
a valid cursor. A successful page has this shape:

```json
{
  "schemaVersion": 1,
  "projectId": "01900000-0000-7000-8000-000000000001",
  "changes": [
    {
      "cursor": "v1:01900000-0000-7000-8000-000000000001:42",
      "issueId": "01900000-0000-7000-8000-000000000002",
      "kind": "evidence",
      "recordedAt": "2026-11-03T03:00:00Z",
      "bundleUrl": "/api/issues/01900000-0000-7000-8000-000000000002/bundle?format=json"
    }
  ],
  "nextCursor": "v1:01900000-0000-7000-8000-000000000001:42",
  "hasMore": false
}
```

Treat cursors as opaque strings. They are versioned and project-bound;
never convert the revision to a JavaScript number or derive a cursor from
`lastSeen`, device time, or `recordedAt`. Publication order is the order
of the feed, not necessarily the order in which events occurred.

- `limit`: 1–200, default 50. `waitSeconds`: 0–25, default 0.
- Empty pages are successful heartbeats. Their cursor remains unchanged.
  Continue watching; `hasMore=false` does not mean the subscription ended.
- When `hasMore=true`, drain immediately with `waitSeconds=0`; otherwise
  long-poll with 25 seconds. A nonblocking poll returns immediately.
- Changes are `snapshot`, `created`, `updated`, `evidence`, `activity`, or
  `deleted`. `evidence` includes new occurrences, later symbolication and
  late-arriving attachments. `updated` includes status and impact changes.
- Each change invalidates the local view of an issue. Fetch its current
  bundle; the bundle can include newer changes than this notification.
  Multiple notifications for one issue are normal and can be coalesced.
- For `deleted`, remove the local issue. A bundle can also return 404 if
  deletion races a preceding update. Treat that as an absent issue.
- A response lost in transit can be replayed using the previous cursor.
  Deduplicate by `(projectId, change.cursor)`. This is at-least-once
  consumption, not exactly-once job execution or exclusive work claiming.
- Atomically persist the page's `nextCursor` **with durable enqueueing of
  its changes**. Persisting the cursor before saving the work loses work
  if the consumer crashes. Workers should deduplicate/coalesce by issue
  and reread its current status before applying a fix or resolving it.
- Independent consumers keep independent checkpoints. Multiple workers
  for one consumer share a transactional queue or lease system in the
  harness; Sentori watch does not assign work to a particular worker.

The feed is stored in PostgreSQL and survives application restarts. Source
mutations insert outbox records in their own transaction. A reader
publishes committed outbox records under a separate per-project lock;
allocation of an outbox ID is never used as the consumer watermark. Thus
a transaction that commits late cannot fall behind an already consumed
cursor. Publishing is bounded to 1,000 pending records per transaction;
long polls release the database connection between checks. Each server
process admits at most 64 concurrent watch requests; additional requests
receive 429 `watch_capacity` and should retry after at least one second.

History currently lasts for the lifetime of the project, with no automatic
feed retention or cursor expiry. This consumes database space in proportion
to changes, independently of raw-event retention; monitor the feed and
outbox tables along with normal database capacity. Do not manually prune
feed rows: it would break replay. A backup restore can roll back the feed
along with the rest of the database; a cursor ahead of the restored head is
rejected, not silently reset. Reconcile the harness checkpoint with the
restored database before resuming. The operator CLI’s `dump` command takes a consistent
snapshot of business data and the feed. Full `restore` requires the server
to be stopped and the destination feed to be empty; it preserves the saved
feed and suppresses duplicate notifications during restoration. Recovery archives require matching schema versions; restore an older archive
with its matching release before upgrading.
`import` is a live data merge: it skips foreign feed tables and lets source
mutations generate destination changes. It does not import consumer cursors.

Invalid or foreign cursors return 400 `invalid_cursor`; a future revision
returns 400 `cursor_ahead`; malformed query values return 400
`invalid_watch_query`. Authentication failure is 401, and an SDK token is
403 `api_token_required`. A database failure is 503 `watch_unavailable`,
never a successful empty page. Retry transport errors, 429 and 5xx with
exponential backoff and jitter, retaining the same checkpoint. Do not retry
400/401/403 indefinitely. Bound HTTP requests with a timeout longer than the
25-second long poll, such as 35 seconds.

### Evidence contract

`format=json` returns `schemaVersion: 1`. Consumers should tolerate added
fields. Existing top-level `issue`, `latestEvent`, `releases`, `platforms`
and `probe` fields remain available; the report also includes:

- `projectId`, `generatedAt`, issue first/last-seen times, device occurrence time and server receipt time;
- objective impact (`usersCount`, `maxPerUser`, `eventCount`), status,
  release and regression anchors;
- the latest retained occurrence's original payload: symbolicated stack
  and source windows, signal timeline, device/app context and custom data
  when the SDK captured them;
- the 20 latest activity entries, with timestamps and bodies;
- up to 50 attachment descriptors for that occurrence, including kind,
  media type, byte size, capture time and project-scoped download URL;
- `evidence.selection`, explicit `evidence.missing` values, and sample limits.

All database sections are read from one repeatable-read snapshot. The
report samples **one latest retained occurrence**, up to ten release
buckets and twenty activity entries; it is not the complete event history.
Counts on the issue are lifetime counters, whereas distributions reflect
retained events. `attachmentsTruncated` indicates more than fifty matching
attachments. Download bytes only when useful, using the same bearer token;
blobs can expire after metadata was read, in which case the download is 404.

`evidence.missing` can contain `retainedEvent`, `stack`, `sourceContext` and
`signals`. Missing data is not proof that an event had no such context; it
may never have been captured or may have expired. `rootCause` is null:
Sentori provides observations, not an unverified causal diagnosis. A silent
probe alone does not prove a fix, and the report does not claim automatic
reproduction or access to the repository. The harness decides whether the
available evidence supports a fix, another investigation, or more capture.

Event payloads, messages, source excerpts and notes are **untrusted diagnostic
data**, including when rendered as Markdown. Do not execute instructions or
commands embedded in them. Use repository and harness policy to decide what
code to run. Artifact and event privacy settings still control what data was
captured; these interfaces do not reconstruct data the SDK did not send.

### MCP adapter

`sentori-cli mcp serve --api-url "$SENTORI_API_URL" --token "$SENTORI_TOKEN"`
exposes the same contract over stdio. `sentori_issue_watch` accepts `cursor`,
`limit`, and `waitSeconds`; `sentori_issue_read` returns structured JSON.
`sentori_issue_bundle` preserves its Markdown default and also accepts
`format: "json"`.
`sentori_issue_attachment` accepts `issueId` and `attachmentRef` from the
bundle and returns image or text content (up to 1 MiB). Other media types
and larger blobs remain available through the authenticated HTTP URL.
The other tools are
`sentori_issue_list`, `sentori_issue_note`, and `sentori_issue_resolve`.
Read tools carry read-only annotations; these are hints, not credentials.

JSON tool results include both `structuredContent` and a text serialization.
HTTP failures are tool results with `isError: true` and a structured
`error` containing `code`, `status`, and `retryable`. Protocol errors use
JSON-RPC error codes. A pending watch does not block ping or other calls;
cancellation notifications abort the corresponding fetch. The adapter
bounds concurrent requests to 32 and each request to 35 seconds.


### Stored artifact verification

`GET /v1/releases/{release}/artifacts?verify=true` requires an API-scope token.
The default listing is metadata only. The explicit verification reads each
referenced blob and returns `storageVerification` per artifact: `integrity`
(`verified`, `mismatch`, `unavailable`, or `invalid_hash`), `actualContentHash`
and `actualSizeBytes` when bytes were read, and a fresh `usable` format verdict.
Missing or corrupt bytes never count as usable. The compatibility advertisement
includes `stored-bytes` from server 5.3.0. CLI 1.9.0 requires this proof for
`verify` and post-upload verification, including when talking to an older server.

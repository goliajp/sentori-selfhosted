# @goliapkg/sentori-cli

## 1.14.0

- Expand the explicitly installed web addon to 75 rules, including render-time state updates, props immutability, button/link safety, WXML Boolean/condition strings and six imported-type checks.
- Add opt-in `type_aware = true` with bundled type-analysis binaries, explicit per-file coverage and full-scan/cache guards.
- Correct upstream scope, numeric precision and control-flow differences using selective AST validation; reuse ESLint configuration, load framework plugins on demand and run React Compiler checks through the validated stable native port.
- Add locked stable upstream source, coverage and performance comparison tooling. Web 0.2 requires reviewed baseline migration; native-only installs and baseline policy are unchanged.

## 1.13.1

- Install only native analyzers by default. Web/mini-program lint users explicitly add `@goliapkg/sentori-lint-web@0.1.0`; missing-addon errors include the installation command. Swift optional dependencies remain enabled.

## 1.13.0

- Add opt-in web/mini-program lint with 63 stable rule IDs, separate React/Preact/Solid/Vue profiles, Vue SFC template checks and WeChat WXML/WXS checks.
- Provide a pinned npm analyzer, original UTF-16 locations, shared JSON/SARIF/baseline/allowance policies, content-hash caching and conservative incremental rescans on policy/manifest changes. Web analysis requires Node 22.18+ on 22.x, or 24.11+.

- Support optional `count` caps on reviewed rule/file allowances. Overflow remains unsuppressed in text/JSON/SARIF and cannot enter a baseline; overlapping allowances use the strictest cap. Existing unlimited allowances and baselines remain compatible.

## 1.11.0

- Ship fixed-version Swift analyzer packages for macOS arm64 and Linux x64, plus the complete Kotlin JVM distribution. Resolve them automatically from the npm installation; Kotlin requires Java 17+.
- Preserve explicit analyzer overrides and the existing ruleset/baseline format. No compiler or local source checkout is required for normal lint checks.
- Drain stdout before exiting so large JSON/SARIF reports remain complete through pipes, including exit code 1.

## 1.10.0

### Minor Changes

- Add `sentori lint` for Swift and Kotlin with standalone SwiftSyntax 604.0.0 and
  Kotlin PSI 2.4.21 analyzers. Check forced operations, coroutine/concurrency escape
  hatches, function and file lengths, parameter policies and Android Kotlin style.
- Report text, JSON and SARIF with UTF-16 locations. Ratchet rule/file counts,
  enforce independent hard limits, and require reviewed concurrency allowances.
  Test files participate only in function length; generated exclusions apply to all rules.
- Default parameter and Android style policies to warnings. Preview 0.3.0 requires
  an explicit migration from older baselines and verifies both analyzer protocols.
- Preserve Swift-only toolchain formatting; mixed/Kotlin `--fix` requests fail
  before modifying sources. Runtime SDK dependencies are unchanged.
- Add `issue list --limit` and `--offset` and retain pagination metadata in JSON.

## 1.9.0

- Add durable issue watch, structured evidence reads, and diagnostic attachment tools to MCP. Preserve Markdown bundle compatibility and support cancellation and structured errors.

## 1.8.0

### Minor Changes

- Inspect Web performance and manage isolated browser checks with idempotent commands, strict deployment results and explicit token-project verification for uploads.

## 1.7.0

### Minor Changes

- Carry stable browser app identity in events and sessions. Inspect the token-selected project and its apps, and filter issue aggregates by app, platform, environment and release. Accept SENTORI_API_TOKEN for inspection and direct uploads.

## 1.6.0

### Minor Changes

- Add the sentori command and retain sentori-cli as an alias. Configure, pack source ZIPs from directories or exact Git tags, upload all selected debug artifacts and verify their exact stored bytes. Add --version and doctor; negotiate server artifact capabilities before source ZIP uploads. Document CLI/server compatibility, installation, platform recipes and strict CI gates.

## 0.6.0

### Minor Changes

- [`4022db4`](https://github.com/goliajp/sentori-selfhosted/commit/4022db4fcff42568412158948c513851d099e0e0) Thanks [@doracawl](https://github.com/doracawl)! - v2.12 — HCM + MiPush server providers + framework push hooks + sentori-cli push commands. Closes the v2.7→v2.12 Push rollout.

  Sixth and final phase of the multi-version Push capability. v2.7
  shipped the server foundation, v2.8-v2.11 lit Web Push / RN iOS /
  RN Android / Expo plugin + dashboard. v2.12 wraps the series with
  the Chinese-market provider impls + framework wrappers + CLI.

  **Server — `hcm.rs` (Huawei HMS Push Kit)**

  - OAuth `client_credentials` token mint via
    `oauth-login.cloud.huawei.com/oauth2/v3/token`; cached per app_id
    for `expires_in - 60s`.
  - POST `push-api.cloud.huawei.com/v1/<app_id>/messages:send` with
    `Bearer <access_token>`. Message envelope packs `token: [reg_id]`,
    `notification: { title, body }`, and HMS's required-string-encoded
    `data` field. Android urgency mapped from NativeMessage priority.
  - Outcome classifier: 80000000=Sent / 80200001 + 80200003 =
    PermanentlyInvalidToken / 80300008 = MessageTooBig / 80100003 =
    Transient / 401 / 429 / 5xx all handled per HMS docs.
  - 6 unit tests cover the classifier matrix + HMS message build.

  **Server — `mipush.rs` (Xiaomi MiPush)**

  - `Authorization: key=<AppSecret>` auth (no OAuth dance — much
    simpler than HCM).
  - Form-encoded POST to `api.xmpush.xiaomi.com/v3/message/regid`
    (CN) or `.global.xmpush.xiaomi.com` (global). Body fields:
    registration_id / payload / restricted_package_name /
    pass_through / notify_type / title / description / time_to_live.
  - Outcome classifier: 200+code=0+result=ok→Sent / 22000 =
    PermanentlyInvalidToken / 22020 = Transient / 22021 = MessageTooBig
    / 401 / 429 / 5xx.
  - 5 unit tests cover the classifier matrix.

  **Framework hooks**

  - `@goliapkg/sentori-react` — `useSentoriPush({ vapidPublicKey })`
    hook returning `{ ipt, permission, error, register, unregister }`.
    Reactive over the cached ipt + Notification.permission. Hosts
    bind UI to the returned state idiomatically.
  - `@goliapkg/sentori-vue` / `@goliapkg/sentori-svelte` /
    `@goliapkg/sentori-solid` — passthrough re-exports of
    `registerWeb` / `unregisterWeb` / `readCachedIpt` / push types
    from `@goliapkg/sentori-javascript` + `@goliapkg/sentori-core`.
    Each framework's idiomatic state wrapper (composable / store /
    signal) is host-shaped enough that we ship the primitives + types
    and stop short of bundling one for everyone.

  **`@goliapkg/sentori-cli` push commands**

  Five subcommands wrapping the v2.7 admin REST + ingest endpoints:

  - `sentori push send -p <proj> --to <ipt> --title --body [--priority high|normal] [--ttl <s>] [--data @json] [--idempotency-key <s>]`
  - `sentori push receipt -p <proj> <send-id>`
  - `sentori push creds list -p <proj>`
  - `sentori push creds set <provider> -p <proj> --config @config.json --secret @secret.json`
  - `sentori push creds delete <provider> -p <proj>`

  Same admin Bearer auth as the existing `issue` subcommand;
  SENTORI_ADMIN_TOKEN env var + SENTORI_PROJECT_ID env var picked up
  automatically.

  `@file.json` shorthand for `--config` / `--data` / `--secret` reads
  the file from disk + parses as JSON. Plain JSON literals also
  accepted for one-off ad-hoc sends.

  **Series close**

  v2.7→v2.12 ships an end-to-end push capability: 5 providers (APNs

  - FCM + Web Push + HCM + MiPush) on the server side, opt-in browser
  - RN-iOS + RN-Android SDKs, Expo config plugin auto-injecting the
    host setup, dashboard credential management, and CLI for operator
    workflows. 167 server lib tests, 186 RN tests, full SDK matrix
    clean. Wire shape held stable across all six versions — customers
    who integrated against the v2.7 raw REST stay working with no
    changes through v2.12.

## 0.6.0

### Minor Changes

- [`4022db4`](https://github.com/goliajp/sentori-selfhosted/commit/4022db4fcff42568412158948c513851d099e0e0) Thanks [@doracawl](https://github.com/doracawl)! - v2.12 — HCM + MiPush server providers + framework push hooks + sentori-cli push commands. Closes the v2.7→v2.12 Push rollout.

  Sixth and final phase of the multi-version Push capability. v2.7
  shipped the server foundation, v2.8-v2.11 lit Web Push / RN iOS /
  RN Android / Expo plugin + dashboard. v2.12 wraps the series with
  the Chinese-market provider impls + framework wrappers + CLI.

  **Server — `hcm.rs` (Huawei HMS Push Kit)**

  - OAuth `client_credentials` token mint via
    `oauth-login.cloud.huawei.com/oauth2/v3/token`; cached per app_id
    for `expires_in - 60s`.
  - POST `push-api.cloud.huawei.com/v1/<app_id>/messages:send` with
    `Bearer <access_token>`. Message envelope packs `token: [reg_id]`,
    `notification: { title, body }`, and HMS's required-string-encoded
    `data` field. Android urgency mapped from NativeMessage priority.
  - Outcome classifier: 80000000=Sent / 80200001 + 80200003 =
    PermanentlyInvalidToken / 80300008 = MessageTooBig / 80100003 =
    Transient / 401 / 429 / 5xx all handled per HMS docs.
  - 6 unit tests cover the classifier matrix + HMS message build.

  **Server — `mipush.rs` (Xiaomi MiPush)**

  - `Authorization: key=<AppSecret>` auth (no OAuth dance — much
    simpler than HCM).
  - Form-encoded POST to `api.xmpush.xiaomi.com/v3/message/regid`
    (CN) or `.global.xmpush.xiaomi.com` (global). Body fields:
    registration_id / payload / restricted_package_name /
    pass_through / notify_type / title / description / time_to_live.
  - Outcome classifier: 200+code=0+result=ok→Sent / 22000 =
    PermanentlyInvalidToken / 22020 = Transient / 22021 = MessageTooBig
    / 401 / 429 / 5xx.
  - 5 unit tests cover the classifier matrix.

  **Framework hooks**

  - `@goliapkg/sentori-react` — `useSentoriPush({ vapidPublicKey })`
    hook returning `{ ipt, permission, error, register, unregister }`.
    Reactive over the cached ipt + Notification.permission. Hosts
    bind UI to the returned state idiomatically.
  - `@goliapkg/sentori-vue` / `@goliapkg/sentori-svelte` /
    `@goliapkg/sentori-solid` — passthrough re-exports of
    `registerWeb` / `unregisterWeb` / `readCachedIpt` / push types
    from `@goliapkg/sentori-javascript` + `@goliapkg/sentori-core`.
    Each framework's idiomatic state wrapper (composable / store /
    signal) is host-shaped enough that we ship the primitives + types
    and stop short of bundling one for everyone.

  **`@goliapkg/sentori-cli` push commands**

  Five subcommands wrapping the v2.7 admin REST + ingest endpoints:

  - `sentori push send -p <proj> --to <ipt> --title --body [--priority high|normal] [--ttl <s>] [--data @json] [--idempotency-key <s>]`
  - `sentori push receipt -p <proj> <send-id>`
  - `sentori push creds list -p <proj>`
  - `sentori push creds set <provider> -p <proj> --config @config.json --secret @secret.json`
  - `sentori push creds delete <provider> -p <proj>`

  Same admin Bearer auth as the existing `issue` subcommand;
  SENTORI_ADMIN_TOKEN env var + SENTORI_PROJECT_ID env var picked up
  automatically.

  `@file.json` shorthand for `--config` / `--data` / `--secret` reads
  the file from disk + parses as JSON. Plain JSON literals also
  accepted for one-off ad-hoc sends.

  **Series close**

  v2.7→v2.12 ships an end-to-end push capability: 5 providers (APNs

  - FCM + Web Push + HCM + MiPush) on the server side, opt-in browser
  - RN-iOS + RN-Android SDKs, Expo config plugin auto-injecting the
    host setup, dashboard credential management, and CLI for operator
    workflows. 167 server lib tests, 186 RN tests, full SDK matrix
    clean. Wire shape held stable across all six versions — customers
    who integrated against the v2.7 raw REST stay working with no
    changes through v2.12.

## 0.6.0

### Minor Changes

- [`4022db4`](https://github.com/goliajp/sentori-selfhosted/commit/4022db4fcff42568412158948c513851d099e0e0) Thanks [@doracawl](https://github.com/doracawl)! - v2.12 — HCM + MiPush server providers + framework push hooks + sentori-cli push commands. Closes the v2.7→v2.12 Push rollout.

  Sixth and final phase of the multi-version Push capability. v2.7
  shipped the server foundation, v2.8-v2.11 lit Web Push / RN iOS /
  RN Android / Expo plugin + dashboard. v2.12 wraps the series with
  the Chinese-market provider impls + framework wrappers + CLI.

  **Server — `hcm.rs` (Huawei HMS Push Kit)**

  - OAuth `client_credentials` token mint via
    `oauth-login.cloud.huawei.com/oauth2/v3/token`; cached per app_id
    for `expires_in - 60s`.
  - POST `push-api.cloud.huawei.com/v1/<app_id>/messages:send` with
    `Bearer <access_token>`. Message envelope packs `token: [reg_id]`,
    `notification: { title, body }`, and HMS's required-string-encoded
    `data` field. Android urgency mapped from NativeMessage priority.
  - Outcome classifier: 80000000=Sent / 80200001 + 80200003 =
    PermanentlyInvalidToken / 80300008 = MessageTooBig / 80100003 =
    Transient / 401 / 429 / 5xx all handled per HMS docs.
  - 6 unit tests cover the classifier matrix + HMS message build.

  **Server — `mipush.rs` (Xiaomi MiPush)**

  - `Authorization: key=<AppSecret>` auth (no OAuth dance — much
    simpler than HCM).
  - Form-encoded POST to `api.xmpush.xiaomi.com/v3/message/regid`
    (CN) or `.global.xmpush.xiaomi.com` (global). Body fields:
    registration_id / payload / restricted_package_name /
    pass_through / notify_type / title / description / time_to_live.
  - Outcome classifier: 200+code=0+result=ok→Sent / 22000 =
    PermanentlyInvalidToken / 22020 = Transient / 22021 = MessageTooBig
    / 401 / 429 / 5xx.
  - 5 unit tests cover the classifier matrix.

  **Framework hooks**

  - `@goliapkg/sentori-react` — `useSentoriPush({ vapidPublicKey })`
    hook returning `{ ipt, permission, error, register, unregister }`.
    Reactive over the cached ipt + Notification.permission. Hosts
    bind UI to the returned state idiomatically.
  - `@goliapkg/sentori-vue` / `@goliapkg/sentori-svelte` /
    `@goliapkg/sentori-solid` — passthrough re-exports of
    `registerWeb` / `unregisterWeb` / `readCachedIpt` / push types
    from `@goliapkg/sentori-javascript` + `@goliapkg/sentori-core`.
    Each framework's idiomatic state wrapper (composable / store /
    signal) is host-shaped enough that we ship the primitives + types
    and stop short of bundling one for everyone.

  **`@goliapkg/sentori-cli` push commands**

  Five subcommands wrapping the v2.7 admin REST + ingest endpoints:

  - `sentori push send -p <proj> --to <ipt> --title --body [--priority high|normal] [--ttl <s>] [--data @json] [--idempotency-key <s>]`
  - `sentori push receipt -p <proj> <send-id>`
  - `sentori push creds list -p <proj>`
  - `sentori push creds set <provider> -p <proj> --config @config.json --secret @secret.json`
  - `sentori push creds delete <provider> -p <proj>`

  Same admin Bearer auth as the existing `issue` subcommand;
  SENTORI_ADMIN_TOKEN env var + SENTORI_PROJECT_ID env var picked up
  automatically.

  `@file.json` shorthand for `--config` / `--data` / `--secret` reads
  the file from disk + parses as JSON. Plain JSON literals also
  accepted for one-off ad-hoc sends.

  **Series close**

  v2.7→v2.12 ships an end-to-end push capability: 5 providers (APNs

  - FCM + Web Push + HCM + MiPush) on the server side, opt-in browser
  - RN-iOS + RN-Android SDKs, Expo config plugin auto-injecting the
    host setup, dashboard credential management, and CLI for operator
    workflows. 167 server lib tests, 186 RN tests, full SDK matrix
    clean. Wire shape held stable across all six versions — customers
    who integrated against the v2.7 raw REST stay working with no
    changes through v2.12.

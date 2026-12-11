# Performance budgets

Checked by `tests/perf_gate.rs`. Timings are checked only in optimized builds
(`cargo test --release --test perf_gate`); allocations in every build.

| what | budget | derivation |
|---|---|---|
| heap allocations added per request by `tower::RequestLayer` (response not 5xx, route already seen) | 0 | exact; compared with the same router behind a pass-through layer |
| time added per request by `tower::RequestLayer` | 400 ns | 30 interleaved rounds of 5,000 requests through each router; the fastest round of one minus the fastest round of the other, since load from other work only adds time. Measured 2026-12-11 on an Apple M-series dev machine, five runs: 104 to 113 ns, so 3 × P95 rounded up. The product ceiling is 2 µs |

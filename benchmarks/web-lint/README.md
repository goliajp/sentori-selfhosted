# Web lint upstream comparison

Development-only tooling. Nothing here enters the CLI's default dependency graph.
Run commands from the Sentori Git root. Node 24.22.2 and Python 3.9+ are used;
performance collection additionally needs psutil 7.1.0 and Linux CPU affinity.

See the [comparison report](../../docs/cli-web-lint-comparison.md) and
[recorded results](results/2026-11-08.json) for the completed release comparison.

```sh
python3 benchmarks/web-lint/verify-stable.py
python3 benchmarks/web-lint/fetch-upstreams.py
python3 benchmarks/web-lint/setup-tools.py --lock
python3 benchmarks/web-lint/prepare-baselines.py
node benchmarks/web-lint/coverage.mjs
node benchmarks/web-lint/typescript-latest.mjs
python3 benchmarks/web-lint/import-biome-rules.py
node benchmarks/web-lint/smoke.mjs
node benchmarks/web-lint/import-core-cases.mjs
node benchmarks/web-lint/import-framework-cases.mjs
node benchmarks/web-lint/prepare-corpus.mjs
/usr/local/bin/bench-lock heavy --max-wait 600 env SENTORI_TYPE_AWARE=1 \
  node benchmarks/web-lint/correctness.mjs output/web-lint-comparison candidate
```

`verify-stable.py` fails if a compared linter/plugin is no longer registry
`dist-tags.latest`; source commits, package versions and npm integrity are retained.
No prerelease substitutes, forced peer dependencies or project executable lint
configuration are loaded. Upstream source tests are parsed statically, never run.
The npm locks pin the full isolated comparison dependency graph.

TypeScript 7.0.2 has a separate latest lane. typescript-eslint 8.72.1 declares
TypeScript `<6.1.0`, so its officially supported lane uses 6.0.3; ESLint itself
remains stable-latest 10.14.0. Latest Preact/Taro/WXML presets require older ESLint
major versions; their source/rule metadata inform compatibility work, but older
ESLint binaries are not ranked as the current ESLint competitor. The latest classic React and JSX-a11y plugins also exclude ESLint 10 in
their peer ranges; their sources are audited without forcing installation.
Preact profiles disable incompatible React DOM/children/Compiler assumptions,
and web profiles disable React Native text constraints. WXML/WXS are
reported unsupported in the three general-purpose current-version tool lanes.

## Configurations

- ESLint: core `all`, Unicorn `all`, typescript-eslint `all` with project service, React-X `all`,
  Hooks `recommended-latest`, Vue's highest recommended Vue 3 preset, Solid's
  TypeScript preset. Vue 2 rules, Solid 2 rules and incompatible React DOM
  assumptions are not imposed on other runtimes. Presets are not literally all
  enabled together when they describe different framework generations.
- Oxlint: all six non-nursery rule categories, applicable built-in plugins,
  type-aware analysis and its current Go helper. An additional `maximal` lane
  enables nursery rules and experimental full TypeScript checking, exposing
  the extra capabilities available in the stable binary.
- Biome: every applicable JS/HTML/CSS rule is enabled explicitly, filtered
  against the stable binary schema and official source domain metadata. Types
  and project scanning and full HTML/Vue support are enabled. React Native,
  unrelated framework and test-only rules are excluded from webapp inputs.
  Group severity alone did not activate all nursery type rules in the pilot;
  three Promise controls now assert that all engines perform type-aware checks.
- Matched core: 21 named Sentori core rules, with explicit source-derived Biome
  equivalents. Separate this from strongest-configuration performance.

The additional framework audit imports 731 attributable Vue/Solid cases. Standalone
component scripts whose upstream filename is `.vue` are wrapped in an SFC script
block; this adaptation is recorded. Case-specific parser/options/settings are
excluded. Upstream `valid`/`invalid` labels concern one rule, not complete program
validity: syntax/compiler rejections and cases that disagree with the published
reference plugin must be reviewed before treating them as regression oracles.

75 hand-adjudicated cases comprise 33 positive and 42 negative framework/runtime
and type-checking cases. 1,197 default-option upstream core cases retain file,
line and commit provenance. Two source `globals:off` policy cases are excluded;
Sentori deliberately does not allow source configuration to suppress policy.
Tester-specific script/module/TypeScript parsing modes are preserved.

Scores concern the named semantic target in each case. All raw diagnostics are
retained: a style warning is neither automatically a caught bug nor automatically
a false positive. Unsupported inputs and syntax/tool rejections are separate
counts. Inspect exceptions and full diagnostics before interpreting any table.
These corpora are regression evidence, not an exhaustive ranking of all tools.

## Performance

Install the real webapp's locked dependencies before measuring that workload.
An idle runner is required; inspect `bench-lock status` and `uptime` first.

```sh
/usr/local/bin/bench-lock heavy --max-wait 600 bun install --cwd webapp --frozen-lockfile
/usr/local/bin/bench-lock bench --max-wait 600 \
  python3 benchmarks/web-lint/performance.py --workload plain \
  --samples 3 --threads 2 --output output/web-lint-comparison/perf-plain.json
```

Other workloads: `react`, `vue`, `solid`, `preact`, `real-react`. Rotate tool
order, constrain all tools to the same two CPU cores, retain raw process streams
and collect whole-process-tree RSS every 50ms. Record maximum sampled load and
reject contaminated runs. The initial load ceiling is 1.0; the predeclared
maximum sampled load is 5.0 on the eight-core runner. Summed process CPU time
is compared with system busy time, with a mean background budget of 0.5 cores.
Thread budgets do not bound Linux runnable-thread load to the number of pinned
cores. The earlier load-ceiling-3 pilot was discarded; it is retained separately. Fresh-process latency includes startup; filesystem
caches are not globally flushed. RSS is summed RSS, not PSS.

The optional `output/comparison-before` source snapshot comes from the released
web 0.1 analyzer. `output/comparison-optimized63` uses the same 63-rule catalog
with implementation optimizations; it separates runtime changes from coverage
expansion. No cache result is claimed for type-aware mode. A fast run with fatal
configuration/syntax errors is not accepted as a performance success.

## Native React Compiler validation

```sh
node benchmarks/web-lint/compare-react-compiler.mjs --prepare-only
node benchmarks/web-lint/compare-react-compiler.mjs --prepared --check-native
```

152 parseable official mutation/state fixtures compare the maintained JS plugin
with the stable native compiler port, by rule/file counts. Flow and unsupported
fixture syntax are retained as exclusions. The native port preserves all JS
findings. Two additional findings follow aliases from `Object.entries` and
`Object.values` back to `props.object`; direct mutation is a bug. These extras
are explicitly adjudicated, and immutable copies have a product regression test.
A missing reference finding or a new unreviewed difference fails `--check-native`.
This is corpus evidence, not a guarantee of equivalence on every React program.

For additional configurations without re-running an unchanged matrix, use
`performance.py --only oxlint-maximal` (or a comma-separated variant list).
Matched-core ESLint content-cache measurements accompany the Sentori caches;
type-aware source-only caches are not presented as dependency-safe results.

`node benchmarks/web-lint/audit-real.mjs` compares diagnostic counts on Sentori's
actual webapp, including imported-type checks. Run it under a heavy lock; its
shared-runner execution deliberately does not report performance numbers.

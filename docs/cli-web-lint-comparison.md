# Web lint: upstream comparison and remaining gaps

The comparison produced CLI **1.14.0** and the separately installed Web analyzer
**0.2.0**. It improved selected correctness checks and runtime, but does **not**
establish overall superiority over the compared tools. Sentori currently exposes
75 Web rules, including only 21 general JavaScript rules and six type-aware rules.
Its coverage and speed still have substantial gaps.

The [reproducible harness](../benchmarks/web-lint/README.md),
[version/source pins](../benchmarks/web-lint/upstreams.json), and
[machine-readable results](../benchmarks/web-lint/results/2026-11-08.json)
record the configurations, provenance, exclusions and results. See
[installation and supported behavior](cli-web-lint.md) for the shipped interface.

## Current stable competitors and configuration

The registry `latest` tags were verified for 17 packages; 15 upstream repositories
were fetched at recorded commits. Main binaries are ESLint **10.14.0**, Oxlint
**1.92.0** and Biome **2.6.6**. Framework sources include React Hooks, React-X,
Vue, Solid, classic React, JSX-a11y, Preact, Taro and WXML. Stylelint **18.0.0**
informs the missing stylesheet coverage.

The strongest applicable configurations enable ESLint core/Unicorn/React-X `all`,
typescript-eslint `all` with project service, React Hooks `recommended-latest`,
Vue 3's highest recommended preset and Solid's TypeScript preset. ESLint chooses
its own automatic concurrency within the same two-core CPU affinity. Different
framework generations and React DOM constraints are not mixed indiscriminately.

Oxlint enables all six regular rule categories, applicable plugins and type-aware
analysis. A separate maximal configuration adds nursery rules and experimental
TypeScript checking. Biome explicitly enables every rule applicable to the input
and exposed by its stable schema, including type/project domains and Vue support.
Three Promise controls verify that type-aware rules actually run in all engines.
Simply setting nursery group severity did not enable those rules in an early
pilot; those timings are excluded from the final strongest-configuration results.

Compatibility is part of the result. Current classic React, JSX-a11y, Preact,
Taro and WXML presets declare older ESLint peer ranges. Their sources were
audited, without silently downgrading the main ESLint lane or forcing incompatible
peers. typescript-eslint supports TypeScript below 6.1, so its supported lane uses
6.0.3. Stable-latest TypeScript **7.0.2** has a separate compiler and imported
Promise smoke test. This is not general TypeScript 7 certification.

## Correctness evidence

Scores identify the particular semantic rule targeted by each case. They do not
treat every style warning as either a caught bug or a false positive. Raw tool
diagnostics, unsupported inputs and tool/parser rejections remain separate.

| Corpus | Sentori outcome | Interpretation |
| --- | --- | --- |
| 1,197 attributable upstream core cases | 535 positive and 662 negative cases classified as expected | Coverage of the selected 21 core rules; case-level target presence, not complete diagnostic equivalence |
| 75 hand-adjudicated framework/runtime/type cases | 33 positive and 42 negative cases classified as expected | Includes WXML/WXS; narrow regression evidence rather than a general ranking |
| 152 official React state/mutation fixtures | All reference findings preserved; counts identical in 150 cases | Two native-only findings follow aliases back to mutated props; both reviewed, with immutable-copy countertests |
| 731 imported Vue/Solid cases | 259 positive, 352 negative, 48 apparent misses, 5 apparent false positives, 67 rejected | An unfinished source audit; rule-isolated snippets are not always valid full programs |

For the core corpus, matched ESLint also classified all 1,197 cases as expected.
Matched Oxlint had five missed positive cases and ten positive classifications of
negative cases; matched Biome had 67 and 12 respectively. These describe the
selected source cases and mappings, not overall product quality. ESLint's strongest
configuration rejected 13 cases, including upstream assertion failures and parser
constraints; rejections are not counted as successful scans.

On the hand-adjudicated corpus, strongest ESLint classified 26 positive and 35
negative cases correctly, missed one, and did not support 13 inputs. Oxlint's
corresponding counts were 20/35/7/13, and Biome's were 19/35/8/13. The unsupported
inputs are mini-program formats. This composition favors Sentori's chosen scope
and must not be extrapolated to all Web bugs.

The Vue/Solid audit needs further adjudication. Five Solid source expectations
also disagree with the published reference plugin in the adapted environment.
Some Vue snippets rejected by the compiler intentionally violate unrelated
whole-program constraints while testing one rule. These results remain visible;
they are not advertised as a passing 731-case regression suite.

On Sentori's actual 101-file webapp, the old analyzer, new analyzer and maintained
JavaScript React Compiler reference all reported the same three Hook warnings.
Optional type-aware analysis added 41 findings needing review: 12 floating
Promises, 26 misused Promises and three unsafe assignments. These have not all
been adjudicated as confirmed application defects.

## Changes learned from upstream

The release adds button type and target/rel checks, render-time state updates,
mutation of immutable React values, mini-program literal boolean pitfalls and
six type-aware checks. The latter cover floating/misused Promises, awaiting
non-thenables, unsafe assignment/member access and unbound methods.

Source tests exposed numeric, scope and control-flow differences in the native
core engine. Selective maintained ESLint AST checks correct the affected rule
families. React Compiler checks use the native implementation after comparison
against official fixtures. Vue and Solid retain their maintained parsers/plugins;
Preact does not inherit incompatible React DOM or Compiler assumptions.

Runtime work reuses ESLint configuration objects, lazily loads framework plugins
and avoids redundant native subprocess batches. Imported-type checking runs as
an explicit full-project mode with its packaged helper. Source-only caches are
not used for that mode because imported dependencies can change the result.

## Performance

Measurements use an idle Linux ARM64 runner, the same two big CPU cores, Node
24.22.2 and three fresh-process samples per variant. Tool order rotates; process
tree memory and runner load are sampled throughout. Reported memory is summed
RSS, not PSS. OS filesystem caches are not globally flushed. All listed final
framework runs passed the maximum load and background-CPU gates.

The following medians include analyzer startup and configuration, but exclude
the enclosing CLI's Git discovery/policy/JSON work. Workloads contain 200 generated
framework files. The rule coverage differs; a shorter time does not establish
equivalent checks. Vue type-aware analysis is unsupported by Sentori.

| Workload | Sentori AST | Sentori typed | ESLint strongest | Oxlint strongest | Biome strongest |
| --- | ---: | ---: | ---: | ---: | ---: |
| React | 1,804 ms | 2,137 ms | 19,409 ms | 712 ms | 879 ms |
| Preact | 1,701 ms | 2,030 ms | 14,025 ms | 551 ms | 881 ms |
| Solid | 1,291 ms | 1,498 ms | 10,221 ms | 409 ms | 408 ms |
| Vue | 2,083 ms | Unsupported | 12,963 ms | 165 ms | 988 ms |

Sentori remains slower than Oxlint and Biome on these framework workloads.
Compared with its released Web 0.1 analyzer on identical generated inputs, new
AST mode improves React latency by about 18%, Preact by 23%, Solid by 33%, and
Vue by 17%. React's maintained JS Compiler reference takes 4,651 ms against the
new native AST mode's 1,804 ms, a 2.58× ratio on this workload.

For 1,000 generated plain JS files, Sentori falls from 477 ms to 341 ms, about
29%. Matched-core Oxlint takes 205 ms and Biome 751 ms. Strongest configurations
do substantially more work; their timings must be read separately from matched
core. Final JSON also retains an earlier ESLint two-worker configuration and
the subsequent automatic-concurrency rerun, identified separately.
On this plain-JS corpus, explicit two-worker ESLint was faster than `auto`:
matched core took 8,768 versus 10,692 ms, and strongest took 76,817 versus
95,446 ms. Both strongest configurations emitted the same 361,000 diagnostics.
Both configurations are retained in the results.

End-to-end CLI results, cache hits and a deliberately failing changed-file scan
are recorded separately in the machine-readable results. Their latency must not
be substituted for the analyzer-only table.
For the same 1,000-file JS workload, CLI 1.14.0 takes **533 ms** median for a full
scan and **415 ms** with all 1,000 AST cache entries hit. A changed-file scan
checks one file, detects the deliberately introduced error and exits 1 in
712 ms. Cache fill takes 653 ms; fresh process and policy/discovery overhead
remain material even when analysis is cached. These are source-built CLI runs;
the separately verified npm install tests establish the published consumer path.

On the actual 101-file webapp, the corrected Oxlint helper-resolution rerun takes
2,896 ms in strongest mode and 3,556 ms in maximal mode, reporting 17,306 and
17,568 diagnostics respectively. Earlier helper-resolution failures are excluded
from successful timings. This is a separate real-project workload, not a
substitute for the generated framework table.

## Coverage priorities

Rule counts are inventories, not comparable counts of unique bug classes. Still,
they reveal the size of the remaining work: Oxlint exposes 872 rules including
61 type-aware checks; typescript-eslint exposes 63 type-aware checks; Vue has
252 active rules; Stylelint exposes 153 stylesheet rules. Sentori's public catalog
has 75 total, six typed, and no stylesheet checks.

The inventory also identifies concrete checks to learn from, rather than just
increasing a rule count. These are current upstream rules absent as independently
configurable rules in Sentori's public catalog; some overlapping cases can still
be diagnosed by another check or rejected by a parser.

| Area | Upstream capabilities to evaluate | Reason |
| --- | --- | --- |
| General JavaScript | ESLint `for-direction`, `no-cond-assign`, `no-unexpected-multiline` | Loop termination and subtle expression/control-flow mistakes |
| Project types | typescript-eslint `switch-exhaustiveness-check`, `no-unnecessary-condition`, `no-unsafe-call`, `no-unsafe-argument`, `no-unsafe-return` | Exhaustiveness and unsafe values crossing function boundaries |
| Vue | `no-async-in-computed-properties`, `no-watch-after-await`, `no-lifecycle-after-await` | Async work can break computed/lifecycle/reactivity assumptions |
| React | Hooks `refs`, `purity`, `set-state-in-effect` | Expand beyond the four currently governed Hook rules; validate native/JS parity first |
| Stylesheets | Stylelint `declaration-block-no-duplicate-properties`, `no-descending-specificity` | Cover currently unscanned CSS/WXSS declarations and cascade problems |

These candidates were checked against the downloaded stable rule inventories.
They are follow-up work, not claims about features already shipped.

1. Expand general JS correctness and type-aware coverage, starting with upstream
   positive/negative fixtures and imported-type scenarios. Keep parser failures,
   unsupported checks and missed findings visible in reports.
2. Add Vue SFC project type analysis and finish adjudicating the Vue/Solid source
   corpus before treating it as a release gate.
3. Reduce framework startup/configuration cost and remaining maintained JS plugin
   cost. Preserve reviewed correctness while measuring against the fastest native
   tools with comparable checks.
4. Add reviewed safe fixes with idempotence tests, and CSS/SCSS/WXSS coverage.
5. Broaden real mini-program and mixed-framework project fixtures. Current support
   does not establish full parity with every Taro, uni-app or platform-specific
   plugin rule.

The released product passed its required 68-task frontend/CLI acceptance profile,
plus actual npm installation checks on macOS ARM64 and Linux x64. Default native
installs still contain four packages on those platforms; the Web analyzer remains
an explicit additional dependency. The later comparison/report commits do not
change the published consumer package sources.

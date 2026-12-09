# Web and mini-program lint

`sentori lint` checks JavaScript/TypeScript, JSX/TSX, Vue single-file components,
and WeChat WXML/WXS using the same reviewed configuration, rule/file baseline,
allowance counts and JSON/SARIF reports as Swift/Kotlin lint.

The [upstream comparison and coverage gaps](cli-web-lint-comparison.md) records
the stable-version configurations, measured improvements and remaining limits.

## Install

```sh
npm install --save-dev --save-exact @goliapkg/sentori-cli@1.14.0 @goliapkg/sentori-lint-web@0.2.0
npx --no-install sentori lint --help
```

Web analysis requires Node **22.18+ on 22.x, or 24.11+**. Swift/Kotlin commands keep
their existing Node 18.17+ runtime requirement. The web analyzer is explicitly
installed; default CLI installs include only the native analyzers. Install it
alongside the CLI in the same project. No Java, Swift, source checkout, project
Babel configuration, or project lint plugins are needed for a
web-only scan. Missing tools and unsupported syntax fail with exit code 2.

Place this configuration at the Git root:

```toml
version = 1
languages = ["web"]
include = ["src/**", "pages/**", "components/**"]
exclude = ["**/dist/**", "**/generated/**", "**/*.d.ts"]
```

Run the installed command:

```sh
npx --no-install sentori lint
npx --no-install sentori lint --format json
npx --no-install sentori lint --format sarif > lint.sarif
npx --no-install sentori lint --cache node_modules/.cache/sentori-lint
npx --no-install sentori lint --changed HEAD
npx --no-install sentori lint --explain HOOK001
```

Default configurations continue to select Swift/Kotlin only. To scan both native
and frontend sources, use `languages = ["swift", "kotlin", "web"]`. Changing the
language selection or explicit framework mapping changes the baseline policy
digest. Baselines also record automatically detected per-file frameworks, so a
manifest change cannot silently erase old framework debt. Either kind of framework
policy change requires an explicitly reviewed baseline migration.

## Framework selection

| Profile | Checks |
| --- | --- |
| `javascript` | Common JS/TS correctness, without assuming a JSX runtime |
| `react` | JSX correctness, accessibility and React Hooks |
| `preact` | Preact-compatible JSX and Hooks; raw HTML `class` is accepted |
| `solid` | Solid reactivity, props and JSX; React Hooks constraints are absent |
| `vue` | Vue script/setup/TypeScript/TSX and template semantics |
| `wechat` | Mini-program script/runtime checks, WXML and ES5 WXS |
| `uniapp` | Vue and mini-program checks while allowing universal browser code |
| `taro` | React/Hooks and mini-program checks while allowing universal browser code |

Automatic selection uses the nearest declared framework in `package.json`, falling
back to parent packages when a workspace leaf declares no framework. `.vue`
files select Vue (or uni-app); `.wxml`/`.wxs` select WeChat. Taro with a Vue runtime
selects Vue. Mixed JSX packages with competing runtimes require an explicit
mapping. Package aliases or JSX import-source conventions should use explicit
profiles rather than relying on dependency detection.

For a monorepo, declare disjoint path patterns:

```toml
version = 1
languages = ["web"]
include = ["apps/**"]

[[project]]
path = "apps/dashboard/**"
framework = "react"

[[project]]
path = "apps/storefront/**"
framework = "solid"

[[project]]
path = "apps/mobile-web/**"
framework = "preact"

[[project]]
path = "apps/wechat/**"
framework = "wechat"
```

Conflicting mappings and incompatible source/profile combinations fail explicitly.
JSON/SARIF report the profile used for every scanned web file. The
[complete example](../sdk/cli/examples/web-lint.toml) also includes Vue and uni-app.

### uni-app conditional compilation

The Vue 3 uni-app profile supports standalone-line `#ifdef`, `#ifndef`, and
`#endif` directives in JS/TS comments and Vue HTML comments, including nested
conditions, `!`, `&&`, `||` and parentheses. It checks H5 and MP-WEIXIN by default;
select the platforms your application actually builds:

```toml
[[project]]
path = "apps/uni/**"
framework = "uniapp"
targets = ["H5", "MP-WEIXIN", "APP-ANDROID", "APP-IOS"]
```

Every selected platform is analyzed with its inactive code masked, retaining the
original UTF-16 positions. Equivalent variants are analyzed once; JSON/SARIF
findings carry their target names. `VUE3` is enabled; this profile does not enable
Vue 2 or Vapor. Unknown flags, unsupported directive syntax and unbalanced blocks
fail explicitly. Target selection is part of the baseline policy and cache key.
Custom build transforms and nonstandard platform flags need a separate build check.

## Rules and policy

The catalog contains 75 rules: common correctness, React JSX/Hooks,
accessibility, Vue templates/reactivity, Solid reactivity, and mini-program
runtime/template checks. `--explain RULE` gives the default severity, source,
reference and framework applicability. The default mode uses syntax and scope.
Six opt-in type-aware rules additionally resolve imported types.

Common bug patterns and invalid template constructs default to errors. Advisory
rules, including missing Hook dependencies, Solid recommendations, image/ARIA
checks and synchronous wx calls, default to warnings. Existing debt can use a
rule/file baseline; a new file starts at zero. Source comments cannot suppress
configured findings. Review exceptions in TOML:

```toml
[rules]
JS001 = "error"
HOOK002 = "warn"

[[allow]]
rule = "MINI003"
path = "pages/boot/index.ts"
reason = "One small startup setting is read before the first render."
count = 1
```

`count` is a per-rule/per-file maximum. If exceeded, that group remains
unsuppressed and fails at error severity; baselines cannot absorb the overflow.
See [native/shared lint policy](cli-lint.md) for initialization, lowering,
allowance overlap, migration and exit-code contracts. Template/source syntax
errors never create or update a baseline. `--fix` remains Swift-only; a scan
selecting web sources fails before modifying anything.

## Type-aware checks

Enable imported Promise, unsafe `any`, await and unbound-method checks explicitly:

```toml
version = 1
languages = ["web"]
type_aware = true
include = ["src/**"]
```

Install the project dependencies and provide a `tsconfig.json` in each source
project's ancestry. The web addon bundles a pinned Go type-analysis helper;
no local Go compiler is required. This mode requires a full scan: `--cache`,
`--changed`, and positional paths are rejected because source-only invalidation
cannot establish that imported types are unchanged. JSON/SARIF include
`web.typeAnalysis.checkedFiles` and `uncheckedFiles`; Vue SFC, WXML and WXS keep
syntax/scope checking and do not receive type-aware checks. Conditional uni-app
JS/TS variants require checking emitted target sources and fail explicitly in
this mode. This is a selected
lint rule set, not a replacement for `tsc` or `vue-tsc`.

Web 0.2 changes the web ruleset policy to `web-quality-v2`; review and migrate
existing web baselines explicitly. Native-only baseline policy is unchanged.

## Performance and incremental checks

Common JS/TS rules run through the native Oxlint engine in batches, with a default
budget of two threads (`--threads 1` through `--threads 8`). React compiler checks use the stable native compiler port. Other framework
checks use the maintained ESLint plugins within one persistent analyzer process. The CLI
never starts one Node process per source file.

`--changed REF` checks modified and untracked sources. A package manifest or lint
configuration change triggers a conservative rescan because unchanged sources may
now use a different framework. Partial scans cannot initialize/update a baseline.

`--cache DIR` is opt-in. It hashes source contents, selected profile, analyzer
code/package metadata and Node version; mtime is not used. Changed sources,
profile changes, invalid cache files and tool updates are reanalyzed. Cache hits
still participate in current severity, allowance and baseline decisions. Use the
JSON `web.stats.cacheHits` field to verify cache behavior. Keep the cache outside
tracked source paths, and omit `--cache` for uncached CI acceptance.

The upstream comparison harness is `benchmarks/web-lint/`. It locks stable
releases, downloads their sources, imports attributable upstream test cases and
retains raw findings alongside target-rule scores. The smaller benchmark recipe
is `sdk/cli/analyzers/web/test/benchmark.mjs`. Run it under
`bench-lock bench` on an idle runner; it records per-run load samples, cold/warm
wall times and a same-rule ESLint comparison. Generated corpus measurements are
not a guarantee for every repository; track real-project results alongside them.

## Supported syntax and current boundaries

Supported file extensions are `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`,
`.tsx`, `.vue`, `.wxml`, and `.wxs`. Locations remain 1-based UTF-16 positions in
the original file, including Vue blocks, inline WXS, Unicode and CRLF.

Vue HTML templates and JS/JSX/TS/TSX script blocks are supported, including script
setup and generic declarations. Pug/CoffeeScript and external Vue script/template `src`
blocks fail explicitly. Preprocess or inline those sources for full SFC checking.
WXS uses its ES5 syntax profile. WXML rules cover stable list keys, duplicate
attributes and incompatible conditional directives; they do not implement the
entire platform compiler or runtime API compatibility checker. Literal `"false"`
on built-in Boolean properties and conditional directives is also checked;
custom component string properties are preserved.

CSS/WXSS/SCSS, arbitrary embedded template languages, framework build transforms,
and complete project-wide type checking remain outside this catalog. Keep the framework
compiler, `tsc`/`vue-tsc`, and platform build checks in CI alongside lint.

## Design references

- [Oxlint built-in plugins](https://oxc.rs/docs/guide/usage/linter/plugins)
- [ESLint programmatic API](https://eslint.org/docs/latest/integrate/nodejs-api)
- [React Hooks rules](https://react.dev/reference/eslint-plugin-react-hooks/lints/rules-of-hooks)
- [Vue official ESLint rules](https://eslint.vuejs.org/rules/)
- [Solid ESLint plugin](https://github.com/solidjs-community/eslint-plugin-solid)
- [Preact platform differences](https://preactjs.com/guide/v10/differences-to-react/)
- [uni-app conditional compilation](https://uniapp.dcloud.net.cn/tutorial/platform.html)
- [WeChat WXML lists](https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html)

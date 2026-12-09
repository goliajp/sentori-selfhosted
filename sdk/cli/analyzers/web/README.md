# Sentori web and mini-program analyzer

Install explicitly alongside `@goliapkg/sentori-cli`; native-only CLI installs
do not include this addon.

```sh
npm add -D -E @goliapkg/sentori-cli@1.14.0 @goliapkg/sentori-lint-web@0.2.0
```
Run `sentori lint` with `languages = ["web"]` in `sentori-lint.toml`.
Requires Node 22.18+ on 22.x, or Node 24.11+. Keep npm optional dependencies enabled.

Uses pinned stable Oxlint for batched JavaScript/TypeScript correctness checks,
and ESLint with the maintained React Hooks, Vue and Solid plugins for framework
semantics. Vue SFC scripts/templates and WeChat WXML/ES5 WXS are checked with
original source positions. Preact and Solid have separate profiles. uni-app and
Taro universal code is not assumed to run only in WeChat.

Configuration, rule IDs, baseline, allowances, JSON/SARIF and incremental scanning
are shared with the CLI. `--cache DIR` enables a content-hash diagnostic cache;
configuration policy and baseline decisions are reapplied on every scan.

The catalog has 75 rules. Set `type_aware = true` to enable six imported-type
checks through the bundled pinned Go helper. This mode requires installed project
dependencies, a tsconfig and a full uncached scan; Vue/WXML/WXS remain syntax/scope
checks. Web baselines from 0.1 require an explicit ruleset migration.

See [the web lint guide](https://github.com/goliajp/sentori-selfhosted/blob/master/docs/cli-web-lint.md)
for supported files, explicit monorepo profiles and current limits.

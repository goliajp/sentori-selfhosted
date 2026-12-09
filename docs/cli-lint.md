# Swift and Kotlin lint preview 0.3.0

`sentori lint` is a local quality gate. The existing `sentori-cli` command remains
available, including `sentori-cli lint`. This preview checks Swift and Kotlin sources. There is no upload, build plugin, or server dependency.

The analyzer is a separate developer tool. Installing the iOS runtime SDK does
not add SwiftSyntax or change the SDK's supported Swift version.

For web and mini-program sources, see the [web lint guide](cli-web-lint.md).

## Install and run

Install the CLI as a pinned project development dependency (Node 18.17+):

```sh
npm install --save-dev --save-exact @goliapkg/sentori-cli@1.14.0 @goliapkg/sentori-lint-web@0.2.0
npx --no-install sentori lint --help
```

The CLI automatically resolves fixed-version analyzer packages from its own npm
installation. No source checkout, environment variable, compiler, postinstall
download, or build script is needed to lint:

| Analyzer package | Platform / runtime |
| --- | --- |
| `@goliapkg/sentori-lint-swift-darwin-arm64` | macOS arm64; native executable |
| `@goliapkg/sentori-lint-swift-linux-x64` | Linux x64 with glibc (Ubuntu 24.04+); Swift runtime linked statically |
| `@goliapkg/sentori-lint-kotlin` | Complete JVM distribution; Java 17+ via `JAVA_HOME` or `PATH` |

Swift packages are platform-filtered optional dependencies; keep optional
dependencies enabled. Kotlin is a regular dependency. Only analyzers for selected
languages run. Unsupported Swift platforms need an explicit compatible analyzer.
Kotlin does not require the Android SDK, Gradle, or a Kotlin compiler installation.
Its compiler PSI and runtime jars are included. Commit your npm lockfile with the
CLI version; checks can use `npx --no-install sentori lint` without local paths.

`--swift-analyzer` / `--kotlin-analyzer` override `SENTORI_LINT_SWIFT` /
`SENTORI_LINT_KOTLIN`, which override the bundled packages. Overrides may name a
PATH executable or an explicit path. Missing or incompatible packages fail with
exit code 2; the CLI never silently skips a selected language or downloads a tool.

The ruleset remains preview 0.3.0: existing 1.10.0 baselines require no migration.
JSON and SARIF output drains completely before exit, including exit code 1, so it
can be read from a pipe. Use shell `pipefail` if the lint status must determine the
pipeline status. `--fix` still requires an installed `swift format` toolchain.

The Swift analyzer uses official `swiftlang/swift-syntax` 604.0.0; Kotlin uses
compiler PSI 2.4.21 plus its transitive JVM runtime dependencies. They parse syntax,
do not load the application's build or compiler plugins, and return a versioned
JSON response. The CLI rejects mismatched, incomplete, or malformed responses.

## Build analyzers from source

For developers changing analyzers, use Swift 6.4.2 and Java 17+:

```sh
bash sdk/cli/tools/build-analyzers.sh all
bun run --cwd sdk/cli build
node sdk/cli/tools/check-install.mjs
```

The build stages platform packages under `sdk/cli/analyzers/` with dependency
licenses, linkage information and artifact SHA-256 hashes. npm packing verifies
those hashes. Linux uses `sdk/cli/tools/Dockerfile.analyzers`; macOS builds on an
arm64 Mac. Run heavy builds on the configured runner under `bench-lock heavy`.
The install check packs and installs staged artifacts into a separate directory,
then exercises both languages and a baseline without analyzer overrides.

For a custom analyzer build, the existing executable overrides remain available.
Keep the complete Kotlin `installDist` directory together; its shell launcher
needs the adjacent `lib/` jars. The runtime iOS/Android SDKs do not depend on these
build tools.

Place `sentori-lint.toml` at the repository root. Then:

```sh
sentori lint
sentori lint --format sarif > sentori-lint.sarif
sentori lint --explain SWCON001
sentori lint --changed HEAD
sentori lint Sources/Feature
sentori lint --fix
```

Files come from Git's tracked and untracked, non-ignored file lists. Paths are
relative to the Git root, and positional paths are resolved from the working
directory. Deleted files are omitted; source symlinks are rejected. Generated sources are
excluded only when explicitly configured. Configured test files participate in function-length checks only; other rules skip them. All `#if`
branches are analyzed, independent of the platform running the tool. The analyzer
parses syntax, not types or runtime behavior.

`--fix` delegates formatting to the installed toolchain's `swift format` and
rescans afterward. It never rewrites forced casts, error handling, or concurrency
semantics. A scan selecting Kotlin sources rejects `--fix` before modifying any file;
select Swift paths explicitly to format only those sources. Inspect the resulting source diff before committing it.

Exit codes are **0** for a passing gate, **1** for rule/file count regressions or hard-limit violations,
and **2** for invalid configuration, parse failures, missing tools, or other
execution errors. A full scan selecting no Swift or Kotlin files fails explicitly. An empty
incremental scan succeeds and reports zero files. Both `.swift` and `.kt` files participate; Kotlin scripts (`.kts`) are outside this preview.

## Configuration

This preview supports a strict TOML subset: single-line quoted string values,
single-line arrays of double-quoted strings, `version = 1`, a `[rules]` table,
and `[[allow]]` entries. Comments are supported outside strings. Unsupported
syntax, unknown keys, duplicate keys, and unknown rule IDs fail rather than
silently changing policy. There is no runtime TOML library dependency.

```toml
version = 1
include = ["Sources/**"]
exclude = []
tests = ["**/Tests/**", "**/*Tests.swift", "**/*Test.swift"]
excludePathRegex = ["generated"]

[rules]
SWSAFE001 = "error"
SWSAFE002 = "error"

[[allow]]
rule = "SWCON002"
path = "Sources/LockedBox.swift"
reason = "All mutable state is protected by the instance lock; reviewed in PR 123."
count = 1
```

Path patterns support `*`, `**`, and `?`, use `/`, and match the entire
repository-relative path. Brace expansion and character classes are rejected.
`excludePathRegex` contains case-insensitive JavaScript regular expressions,
matched anywhere in the repository-relative path. An allowance needs a known
rule, a relative path pattern, and a nonempty reason. Allowances remain visible
in text/JSON and as external SARIF suppressions. Source comments cannot suppress
findings. Safety, concurrency and length rules default to `error`; parameter and Android style policies default to `warn`. The three
`SWSAFE` rules can be `off` or `warn`;
the `SWCON` and `KTCON` rules always require a reviewed allowance to bypass the gate.
`SWAPI001` and `SWAPI002` default to `warn`. Enabled length rules always treat hard-limit
violations as errors, even when their target checks are configured as warnings.

[The insight example](../sdk/cli/examples/insight-lint.toml) restricts scanning to its four
active trees, applies only function-length checks to configured test files, and
excludes any path containing `generated`, case-insensitively. It deliberately includes no allowances.

### Bounded allowances

Add `count = 1` to an `[[allow]]` entry to approve at most one occurrence of that
rule **per matching file**. `count` accepts nonnegative safe integers, including
zero. When the count exceeds the limit, every finding in the rule/file group
remains unsuppressed and the error-level group fails with `allowance-count`.
Neither baseline initialization nor baseline updates can absorb this overflow.
JSON/SARIF expose `allowanceCount` and `allowanceLimit`; text output prints both.

Globs give each matching file its own cap. Overlapping allowances use the smallest
explicit count; budgets never add and an unlimited entry cannot bypass a cap.
A count does not identify individual approved statements: replacing one violation
with another at the same count still needs code review. Test and disabled-rule
filtering applies before counting; warning rules keep warning severity.

Existing entries without `count` retain their unlimited file allowance and existing
baselines continue to work. Adding or changing a cap changes the reviewed policy
hash: retain the old baseline, initialize a new baseline file after reviewing the
new policy, and compare before replacing it. Count limits are manually reviewed
configuration; `--update-baseline` never raises or rewrites them.

## Rules

These are **project policies informed by official documentation**, not claims
that either language prohibits these language features. `--explain` supplies the official
reference, section, group, rationale, severity, and fixability for each rule.

| Rule | Check | Baseline permitted |
| --- | --- | --- |
| SWSAFE001 | `try!` expressions | Yes |
| SWSAFE002 | `as!` expressions | Yes |
| SWCON001 | `nonisolated(unsafe)` modifiers | No |
| SWCON002 | `@unchecked Sendable` conformances | No |
| SWCON003 | `Task.detached` / `Swift.Task.detached` calls | No |
| SWMAINT001 | Function length: target 50, hard limit 200 lines | Target only |
| SWMAINT002 | File length: target 300, hard limit 500 lines | Target only |
| KTSAFE001 | Kotlin postfix not-null assertions (`value!!`) | Yes |
| KTCON001 | Imported/qualified `kotlinx.coroutines.GlobalScope` uses | No |
| KTCON002 | Imported/qualified `kotlinx.coroutines.runBlocking` calls in main sources | No |
| KTMAINT001 | Kotlin function length: target 50, hard limit 200 lines | Target only |
| KTMAINT002 | Kotlin file length: target 300, hard limit 500 lines | Target only |
| KTAPI001 | More than 5 function/constructor parameters (warning) | If configured as error |
| KTAPI002 | Explicit non-nullable `Boolean` parameters (warning) | If configured as error |
| AKS001 | Wildcard imports (warning) | If configured as error |
| AKS002 | Control-flow braces, with single-line branch exceptions (warning) | If configured as error |
| AKS003 | ASCII `const val` names outside UPPER_SNAKE_CASE (warning) | If configured as error |
| SWSAFE003 | Postfix force unwrap expressions (`value!`) | Yes |
| SWAPI001 | More than 5 explicit declaration parameters (default warning) | If configured as error |
| SWAPI002 | Explicit `Bool` parameters (default warning) | If configured as error |

The detached-task rule recognizes explicit names, including generic arguments;
it does not resolve shadowed `Task` names, aliases, or indirect calls. An
allowance can document a same-spelled unrelated type. Findings use 1-based UTF-16
columns, including Unicode and CRLF source files. Strings and comments are not
analyzed as code.

Function length starts at the `func` keyword's physical line and ends at its
body's closing brace, counting blank lines and comments. Attribute lines before
`func` are not counted. Named nested/operator functions and test functions are
included. Initializers, accessors, and closures are not measured by this rule.
File length counts physical lines, including comments and blanks, without a
phantom line after the final terminator. LF, CRLF, and lone CR are supported.
The numeric limits are project policies, not official Swift limits.

Parameter count includes functions, initializers, and subscripts, including
parameters with defaults and variadics; it excludes closure parameters and
function-type argument lists. The Bool policy matches `Bool`, `Swift.Bool`, and
attributed forms such as `inout Bool`, but not optional or collection types,
aliases, or closure parameters. Force unwraps use expression nodes and never
count IUO type declarations (`var value: String!`) or logical negation.

Kotlin functions are measured from `fun` through the end of the body, including
named nested and expression-body functions. Constructors, accessors and lambdas
are excluded. File and function limits use the same physical-line policy as Swift.
Configured tests participate only in function length, including its hard limit.

Coroutine checks recognize explicit, aliased and wildcard imports and fully
qualified names; they do not resolve local shadowing, indirect calls or type aliases.
Imports themselves are not GlobalScope usages. `!!` checks parse expression nodes,
so comments and string text do not create debt; code inside string interpolation
does. Kotlin findings also use 1-based UTF-16 columns with LF, CRLF and lone CR support.

SPM/Gradle integration plugins and server uploads are not part of this preview.

## Baselines

```sh
sentori lint --baseline sentori-lint-baseline.json --init-baseline
sentori lint --baseline sentori-lint-baseline.json
sentori lint --baseline sentori-lint-baseline.json --update-baseline
```

Initialization requires a nonexistent destination and a successful full scan.
Resolve or explicitly allow concurrency escape hatches and hard-limit
violations before initializing.
Thereafter, updates can only lower existing error counts or remove resolved
entries; they cannot add files/rules or increase counts. A new file starts at
zero. Warnings do not fail the gate and are not baseline debt. Partial scans and
`--changed` cannot initialize/update baselines. Tool or parse errors never write
a baseline, and rule regressions leave it unchanged.

Length targets participate in the count ratchet. Their hard limits are checked
independently: a baselined 51-line function growing to 201 lines fails even though
its rule/file count stays at one. Hard-limit findings never enter a baseline;
only an explicit allowance with a reason can waive them. JSON findings include
`measured` and `hardLimitExceeded`; aggregate regressions distinguish `count`
from `hard-limit`. SARIF preserves these measurements in result properties.

Counts are tracked by rule and file, not diagnostic fingerprint. Replacing one
finding with another in the same rule/file bucket is therefore not detected.
Renamed files are treated as new files. Full scans can drop debt for deleted files.

The baseline records the ruleset and a configuration digest. Changing exclusions,
allowances, or severities requires an explicit policy migration: retain the old
baseline, initialize a different file under the reviewed new policy, and review
the count differences before replacing it. `--update-baseline` does not perform
that migration or accept a policy change silently. Updates use a lock and atomic
replacement. A lock left by a killed writer must be removed only after confirming
that writer has exited.

SARIF 2.1.0 output includes **all enabled findings**, including baseline debt;
a count baseline cannot truthfully mark individual findings as unchanged.
Aggregate regressions appear in run properties. Consumers should use the CLI
exit status for the ratchet gate rather than treating every SARIF error-level
finding as a new violation. JSON includes scanned files, scope completeness,
findings, allowances, regressions, and whether the baseline can decrease.

## Moving from preview 0.1.0

The 0.2.1 analyzer and CLI use the `swift-quality-v2.1` ruleset. Pair matching
versions; a mismatched analyzer or a 0.1.0 baseline fails explicitly. Retain the
old baseline, initialize a separate 0.2.1 baseline, and review the old rule counts
as well as the new debt before adopting it. This is an explicit policy migration,
not a way to increase the old rules' allowances unnoticed. Test files now
participate in function-length checks, so the total scanned-file count increases
while the previous five rules still exclude configured tests.

Preview 0.2.1 also changes the parameter-count default from the 0.2.0 error
level to warning. Its ruleset revision rejects old baselines so this policy
change cannot silently erase error debt. Explicit `error` remains supported.


## Moving to preview 0.3.0

Swift's analyzer protocol remains `swift-syntax-604.0.0/swift-quality-v2.1`;
Kotlin uses `kotlin-2.4.21/kotlin-quality-v1`. The CLI verifies each independently.
Reports and baselines record the combined ruleset. Retain any 0.2.1 baseline,
initialize a separate 0.3.0 baseline, and compare the Swift counts before adopting
it alongside the new Kotlin debt. An old baseline is rejected explicitly; updating
never silently migrates policies. JSON `language` is `swift`, `kotlin`, or `mixed`.

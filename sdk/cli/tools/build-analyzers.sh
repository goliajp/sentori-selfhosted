#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
language="${1:-all}"
case "$language" in swift|kotlin|all) ;; *) echo 'usage: build-analyzers.sh [swift|kotlin|all]' >&2; exit 2;; esac
if [[ "$language" == swift || "$language" == all ]]; then
  flags=(--package-path sdk/native/ios/Lint -c release --jobs 2 --disable-experimental-prebuilts)
  package=(node sdk/cli/tools/package-analyzer.mjs --language swift --input sdk/native/ios/Lint/.build/release/sentori-lint-swift)
  if [[ "$(uname -s)" == Linux ]]; then
    flags+=(--static-swift-stdlib)
    package+=(--swift-license "${SWIFT_RUNTIME_LICENSE:-/usr/share/swift/LICENSE.txt}")
  fi
  swift build "${flags[@]}"
  "${package[@]}"
fi
if [[ "$language" == kotlin || "$language" == all ]]; then
  (cd sdk/native/android/lint && ./gradlew --no-daemon --max-workers=2 check installDist)
  node sdk/cli/tools/package-analyzer.mjs --language kotlin --input sdk/native/android/lint/build/install/sentori-lint-kotlin
fi

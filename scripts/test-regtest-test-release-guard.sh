#!/usr/bin/env bash
# Proves the regtest test build cannot reach a release build: compiling `regtest-test`
# with the release profile must fail on the guard in src-tauri/src/network_policy.rs.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"

# tauri-build needs both bundled binaries to exist; empty placeholders, as in CI.
TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
created=()
for PLACEHOLDER in "bin/konsensus-${TRIPLE}" "bin/bitsov-mcp-${TRIPLE}"; do
  if [ ! -e "$PLACEHOLDER" ]; then : > "$PLACEHOLDER"; created+=("$PLACEHOLDER"); fi
done
cleanup() { if [ "${#created[@]}" -gt 0 ]; then rm -f "${created[@]}"; fi; }
trap cleanup EXIT

log="$(mktemp)"
for FEATURES in regtest-test regtest-test,mobile; do
  if cargo check --release --features "$FEATURES" --bin bitsov-app >"$log" 2>&1; then
    cat "$log"; echo "FAIL: release + $FEATURES compiled"; exit 1
  fi
  if ! grep -qF "feature \`regtest-test\` is DEV ONLY" "$log"; then
    cat "$log"; echo "FAIL: release + $FEATURES failed, but not on the regtest-test guard"; exit 1
  fi
  echo "PASS: release + $FEATURES is a compile error"
done

grep -q '^default = \[\]' Cargo.toml || { echo "FAIL: default features changed"; exit 1; }
echo "PASS: regtest-test is not a default feature"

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

# The mainnet beta never combines with the regtest test build, in any profile.
if BITSOV_BUILD_NETWORK=mainnet cargo check --features mainnet-beta,regtest-test --bin bitsov-app >"$log" 2>&1; then
  cat "$log"; echo "FAIL: mainnet-beta + regtest-test compiled"; exit 1
fi
if ! grep -qF "feature \`mainnet-beta\` cannot be combined with \`regtest-test\`" "$log"; then
  cat "$log"; echo "FAIL: mainnet-beta + regtest-test failed, but not on its guard"; exit 1
fi
echo "PASS: mainnet-beta + regtest-test is a compile error"

# Real bitcoin: the network flag and the feature go together, or neither (src/build_network.rs).
refused() {
  local name="$1" words="$2"; shift 2
  if "$@" >"$log" 2>&1; then cat "$log"; echo "FAIL: $name compiled"; exit 1; fi
  if ! grep -qF -- "$words" "$log"; then cat "$log"; echo "FAIL: $name failed, but not on its guard"; exit 1; fi
  echo "PASS: $name stops the build"
}
CHECK=(cargo check --bin bitsov-app)
refused "mainnet-beta without a network flag" "needs BITSOV_BUILD_NETWORK=mainnet" env -u BITSOV_BUILD_NETWORK "${CHECK[@]}" --features mainnet-beta
refused "mainnet-beta on signet" "needs BITSOV_BUILD_NETWORK=mainnet" env BITSOV_BUILD_NETWORK=signet VITE_STARTER_BALANCE=0 "${CHECK[@]}" --features mainnet-beta
refused "the mainnet flag without mainnet-beta" "needs the \`mainnet-beta\` feature" env BITSOV_BUILD_NETWORK=mainnet "${CHECK[@]}"
refused "mainnet-beta with another identifier" "go together" env BITSOV_BUILD_NETWORK=mainnet TAURI_CONFIG='{"identifier":"tech.mindlink.bitsov.beta"}' "${CHECK[@]}" --features mainnet-beta
refused "the mainnet identifier on signet" "go together" env BITSOV_BUILD_NETWORK=signet VITE_STARTER_BALANCE=0 TAURI_CONFIG='{"identifier":"tech.mindlink.bitsov.mainnetbeta"}' "${CHECK[@]}"

grep -q '^default = \[\]' Cargo.toml || { echo "FAIL: default features changed"; exit 1; }
echo "PASS: regtest-test is not a default feature"

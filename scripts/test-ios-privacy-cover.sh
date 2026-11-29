#!/usr/bin/env bash
# Headless check of the app-switcher cover's notice handling (no UIKit, no UI).
set -euo pipefail
cd "$(dirname "$0")/.."
probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/bitsov-ios-privacy-cover.XXXXXX")
trap 'rm -rf "$probe_dir"' EXIT
xcrun swiftc -module-cache-path "$probe_dir/cache" \
  src-tauri/native/privacy_cover.swift src-tauri/native/tests/privacy-cover/main.swift \
  -o "$probe_dir/probe"
"$probe_dir/probe"

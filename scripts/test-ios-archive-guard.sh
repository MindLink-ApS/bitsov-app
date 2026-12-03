#!/usr/bin/env bash
# Tests for scripts/ios-archive-guard.sh, on small apps built here with the
# system compiler (macOS only: the guard reads Mach-O files with Apple's
# tools). Also checks that the checked-in privacy manifest is bundled by the
# Xcode project and that the app still carries the build-profile marker.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
guard=$root/scripts/ios-archive-guard.sh
manifest=$root/src-tauri/gen/apple/bitsov-app_iOS/PrivacyInfo.xcprivacy
pbxproj=$root/src-tauri/gen/apple/bitsov-app.xcodeproj/project.pbxproj

if [[ $(uname -s) != Darwin ]]; then
  echo "IOS ARCHIVE GUARD TESTS: skipped (needs macOS)"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pass=0
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { pass=$((pass + 1)); echo "PASS: $*"; }

# The checked-in manifest: valid, no tracking, and copied into the app bundle.
plutil -lint -s "$manifest" > /dev/null || fail "the checked-in manifest is not a valid plist"
[[ $(plutil -extract NSPrivacyTracking raw -o - "$manifest") == false ]] || fail "the manifest declares tracking"
[[ $(grep -c 'PrivacyInfo.xcprivacy in Resources' "$pbxproj") -eq 2 ]] || fail "the manifest is not in the app's Resources phase"
ok "the checked-in manifest is valid, declares no tracking and is bundled"

# The app keeps the marker the guard reads, for both profiles.
for marker in bitsov-build-profile=debug bitsov-build-profile=release; do
  grep -qF "\"$marker\"" "$root/src-tauri/src/lib.rs" || fail "src-tauri/src/lib.rs lost $marker"
done
ok "the app carries the build-profile marker"

# make_app <name> <profile marker or empty> <extra C string or empty> [linker flags...]
# A tiny app that calls stat() and systemUptime, like BitSov does.
make_app() {
  local name=$1 marker=$2 extra=$3
  shift 3
  local dir=$work/$name/BitSov.app
  mkdir -p "$dir"
  cat > "$work/$name/main.m" <<EOF
#import <Foundation/Foundation.h>
#include <sys/stat.h>
static const char *marker __attribute__((used)) = "$marker";
static const char *extra __attribute__((used)) = "$extra";
int main(int argc, char **argv) {
  struct stat st;
  stat(argv[0], &st);
  NSLog(@"%f", [[NSProcessInfo processInfo] systemUptime]);
  return (int)(marker[0] + extra[0]);
}
EOF
  cc -fobjc-arc -framework Foundation "$work/$name/main.m" -o "$dir/BitSov" "$@" 2> /dev/null
  plutil -create xml1 "$dir/Info.plist"
  plutil -insert CFBundleExecutable -string BitSov "$dir/Info.plist"
  cp "$manifest" "$dir/PrivacyInfo.xcprivacy"
  echo "$dir"
}

# expect_refused <app> <reason substring> <label>
expect_refused() {
  local out
  if out=$(bash "$guard" "$1" 2>&1); then
    fail "$3: accepted"
  fi
  grep -qF "$2" <<< "$out" || fail "$3: refused without '$2': $out"
  ok "$3"
}

release=$(make_app release bitsov-build-profile=release "")
out=$(bash "$guard" "$release") || fail "a release app was refused: $out"
ok "a signed release app with the manifest passes"

mkdir -p "$work/ipa/Payload"
cp -R "$release" "$work/ipa/Payload/"
(cd "$work/ipa" && zip -qry "$work/BitSov.ipa" Payload)
bash "$guard" "$work/BitSov.ipa" > /dev/null || fail "the same app as an .ipa was refused"
ok "the same app as an .ipa passes"

mkdir -p "$work/BitSov.xcarchive/Products/Applications"
cp -R "$release" "$work/BitSov.xcarchive/Products/Applications/"
bash "$guard" "$work/BitSov.xcarchive" > /dev/null || fail "the same app in an .xcarchive was refused"
ok "the same app in an .xcarchive layout passes"

expect_refused "$(make_app debug bitsov-build-profile=debug "")" "a debug build" "a debug build is refused"
expect_refused "$(make_app unmarked "" "")" "no build-profile marker" "an app without the marker is refused"
expect_refused "$(make_app inspectable bitsov-build-profile=release "setInspectable:")" "inspector" "a linked web view inspector is refused"
expect_refused "$(make_app unsigned bitsov-build-profile=release "" -Wl,-no_adhoc_codesign)" "not code signed" "an unsigned app is refused"

app=$(make_app nomanifest bitsov-build-profile=release "")
rm "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "no PrivacyInfo.xcprivacy" "an app without a manifest is refused"

app=$(make_app tracking bitsov-build-profile=release "")
plutil -replace NSPrivacyTracking -bool YES "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "NSPrivacyTracking must be false" "a manifest that declares tracking is refused"

app=$(make_app noboottime bitsov-build-profile=release "")
plutil -remove NSPrivacyAccessedAPITypes.1 "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "systemUptime but declares no reason for NSPrivacyAccessedAPICategorySystemBootTime" "an undeclared boot-time API is refused"

app=$(make_app notimestamp bitsov-build-profile=release "")
plutil -remove NSPrivacyAccessedAPITypes.0 "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "_stat but declares no reason for NSPrivacyAccessedAPICategoryFileTimestamp" "an undeclared file-timestamp API is refused"

app=$(make_app malformed bitsov-build-profile=release "")
plutil -insert NSPrivacyAccessedAPITypes.0 -string bogus "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "each NSPrivacyAccessedAPITypes entry must be a dictionary" "a manifest entry of the wrong type is refused"

app=$(make_app noreasons bitsov-build-profile=release "")
plutil -replace NSPrivacyAccessedAPITypes.0.NSPrivacyAccessedAPITypeReasons -json '[]' "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "needs a non-empty array of reason strings" "an API entry with no reasons is refused"

app=$(make_app unknowncode bitsov-build-profile=release "")
plutil -replace NSPrivacyAccessedAPITypes.0.NSPrivacyAccessedAPITypeReasons -json '["ZZZZ.9"]' "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "unknown reason code ZZZZ.9" "an unknown reason code is refused"

app=$(make_app wrongcategory bitsov-build-profile=release "")
plutil -replace NSPrivacyAccessedAPITypes.0.NSPrivacyAccessedAPITypeReasons -json '["35F9.1"]' "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "reason 35F9.1 belongs to NSPrivacyAccessedAPICategorySystemBootTime" "a reason code from another category is refused"

app=$(make_app unknowncategory bitsov-build-profile=release "")
plutil -replace NSPrivacyAccessedAPITypes.0.NSPrivacyAccessedAPIType -string NSPrivacyAccessedAPICategoryMadeUp "$app/PrivacyInfo.xcprivacy"
expect_refused "$app" "unknown required-reason API category NSPrivacyAccessedAPICategoryMadeUp" "an unknown API category is refused"

# A symbol scan that cannot run is refused, never read as "imports nothing".
mkdir -p "$work/broken-tools"
for tool in nm otool; do
  printf '#!/bin/sh\necho "%s: cannot read this file" >&2\nexit 1\n' "$tool" > "$work/broken-tools/$tool"
  chmod +x "$work/broken-tools/$tool"
done
for tool in nm otool; do
  mkdir -p "$work/only-$tool"
  cp "$work/broken-tools/$tool" "$work/only-$tool/$tool"
  if out=$(PATH="$work/only-$tool:$PATH" bash "$guard" "$release" 2>&1); then
    fail "a failed $tool scan was accepted"
  fi
  grep -qF "($tool)" <<< "$out" || fail "a failed $tool scan was refused for another reason: $out"
  ok "a failed $tool scan is refused"
done

# The entitlement rule: get-task-allow true is refused; false or absent is not.
plutil -create xml1 "$work/none.plist"
cp "$work/none.plist" "$work/allow.plist"
plutil -insert get-task-allow -bool YES "$work/allow.plist"
cp "$work/none.plist" "$work/deny.plist"
plutil -insert get-task-allow -bool NO "$work/deny.plist"
bash "$guard" --check-entitlements "$work/none.plist" || fail "no get-task-allow was refused"
bash "$guard" --check-entitlements "$work/deny.plist" || fail "get-task-allow false was refused"
if bash "$guard" --check-entitlements "$work/allow.plist" 2> /dev/null; then
  fail "get-task-allow true was accepted"
fi
ok "get-task-allow true is refused; false or absent is not"

echo "IOS ARCHIVE GUARD TESTS: PASS ($pass cases)"

#!/usr/bin/env bash
# Refuse an iOS build that must not go to TestFlight.
#
#   bash scripts/ios-archive-guard.sh <BitSov.ipa | BitSov.xcarchive | BitSov.app>
#
# Run it on the exported .ipa, the file that is uploaded. An .xcarchive is
# signed for development before export, so it carries get-task-allow and is
# refused. Exit 0: none of the checks below refused it. Exit 1: refused (each
# reason is printed). Exit 64: usage.
#
# Refused when the build is:
#   1. a debug build: the profile marker (src-tauri/src/lib.rs) says debug, or
#      is missing;
#   2. web-inspectable: the web view inspector selector is linked in, or the
#      app is signed with get-task-allow (a debugger may attach);
#   3. missing its privacy manifest, declares tracking, or imports a
#      required-reason API that the manifest does not declare.
#
# Read-only. It never builds, signs, uploads or touches a certificate.
#
#   bash scripts/ios-archive-guard.sh --check-entitlements <entitlements.plist>
# applies check 2's entitlement rule to one plist (used by the tests).
set -euo pipefail

refused=0
refuse() {
  echo "ios-archive-guard: REFUSED: $*" >&2
  refused=1
}

# get-task-allow true lets a debugger attach and makes the web view inspectable.
entitlements_ok() {
  local plist=$1 value
  if ! value=$(plutil -extract get-task-allow raw -o - "$plist" 2>/dev/null); then
    return 0
  fi
  [[ $value != true ]]
}

if [[ ${1:-} == --check-entitlements ]]; then
  [[ $# -eq 2 && -f $2 ]] || { echo "usage: $0 --check-entitlements <plist>" >&2; exit 64; }
  entitlements_ok "$2" && exit 0
  echo "ios-archive-guard: REFUSED: signed with get-task-allow" >&2
  exit 1
fi

[[ $# -eq 1 && -e $1 ]] || { echo "usage: $0 <BitSov.ipa | BitSov.xcarchive | BitSov.app>" >&2; exit 64; }
input=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

shopt -s nullglob
case $input in
  *.ipa)
    unzip -q "$input" -d "$work/ipa"
    apps=("$work"/ipa/Payload/*.app)
    ;;
  *.xcarchive)
    apps=("$input"/Products/Applications/*.app)
    ;;
  *.app)
    apps=("$input")
    ;;
  *)
    echo "ios-archive-guard: not an .ipa, .xcarchive or .app: $input" >&2
    exit 64
    ;;
esac
shopt -u nullglob
if [[ ${#apps[@]} -ne 1 ]]; then
  echo "ios-archive-guard: REFUSED: expected exactly one app in $input, found ${#apps[@]}" >&2
  exit 1
fi
app=${apps[0]}
exe=$(plutil -extract CFBundleExecutable raw -o - "$app/Info.plist" 2>/dev/null) || {
  echo "ios-archive-guard: REFUSED: no CFBundleExecutable in $app/Info.plist" >&2
  exit 1
}
bin=$app/$exe
[[ -f $bin ]] || { echo "ios-archive-guard: REFUSED: no executable at $bin" >&2; exit 1; }

# 1. The build profile.
if LC_ALL=C grep -aqF 'bitsov-build-profile=debug' "$bin"; then
  refuse "a debug build (the web view inspector is on in debug builds)"
elif ! LC_ALL=C grep -aqF 'bitsov-build-profile=release' "$bin"; then
  refuse "no build-profile marker: not built from this app's release profile"
fi

# 2. Inspectable.
if LC_ALL=C grep -aqF 'setInspectable:' "$bin"; then
  refuse "the web view inspector (setInspectable:) is linked in"
fi
if codesign -d --entitlements - --xml "$app" > "$work/entitlements.plist" 2> "$work/codesign.err"; then
  if [[ -s $work/entitlements.plist ]] && ! entitlements_ok "$work/entitlements.plist"; then
    refuse "signed with get-task-allow (a development signature; check the exported .ipa)"
  fi
else
  refuse "not code signed: $(head -1 "$work/codesign.err")"
fi

# 3. The privacy manifest.
manifest=$app/PrivacyInfo.xcprivacy
if [[ ! -f $manifest ]]; then
  refuse "no PrivacyInfo.xcprivacy in the app bundle"
elif ! plutil -lint -s "$manifest" > /dev/null; then
  refuse "PrivacyInfo.xcprivacy is not a valid property list"
else
  # A scan that could not run proves nothing: refuse rather than read it as empty.
  scanned=1
  if ! nm -u "$bin" > "$work/imports.txt" 2> "$work/nm.err"; then
    refuse "could not read the imported symbols (nm): $(head -1 "$work/nm.err")"
    scanned=0
  fi
  if ! otool -v -s __TEXT __objc_methname "$bin" > "$work/selectors.txt" 2> "$work/otool.err"; then
    refuse "could not read the Objective-C selectors (otool): $(head -1 "$work/otool.err")"
    scanned=0
  fi
  if ! plutil -convert json -o "$work/manifest.json" "$manifest" 2> "$work/plutil.err"; then
    refuse "could not read PrivacyInfo.xcprivacy: $(head -1 "$work/plutil.err")"
    scanned=0
  fi
fi
if [[ ${scanned:-0} -eq 1 ]]; then
  status=0
  problems=$(python3 -I - "$work/manifest.json" "$work/imports.txt" "$work/selectors.txt" <<'PY'
import json, re, sys

def fail(message):
    print(message)
    sys.exit(1)

manifest = json.load(open(sys.argv[1]))
# The shape Apple documents; anything else is refused, never skipped.
if not isinstance(manifest, dict):
    fail("the manifest is not a dictionary")
for key in ("NSPrivacyTrackingDomains", "NSPrivacyCollectedDataTypes", "NSPrivacyAccessedAPITypes"):
    if not isinstance(manifest.get(key), list):
        fail(f"{key} must be an array")
for entry in manifest["NSPrivacyAccessedAPITypes"]:
    if not isinstance(entry, dict):
        fail("each NSPrivacyAccessedAPITypes entry must be a dictionary")
    if not isinstance(entry.get("NSPrivacyAccessedAPIType"), str):
        fail("each NSPrivacyAccessedAPITypes entry needs a NSPrivacyAccessedAPIType string")
    reasons = entry.get("NSPrivacyAccessedAPITypeReasons")
    if not isinstance(reasons, list) or not reasons or not all(isinstance(r, str) and r for r in reasons):
        fail(f"{entry['NSPrivacyAccessedAPIType']} needs a non-empty array of reason strings")

# The reason codes Apple accepts for each category ("Describing use of
# required reason API"). A code outside its category's list is refused.
ALLOWED_REASONS = {
    "NSPrivacyAccessedAPICategoryFileTimestamp": {"DDA9.1", "C617.1", "3B52.1", "0A2A.1"},
    "NSPrivacyAccessedAPICategorySystemBootTime": {"35F9.1", "8FFB.1", "3D61.1"},
    "NSPrivacyAccessedAPICategoryDiskSpace": {"85F4.1", "E174.1", "7D9E.1", "B728.1"},
    "NSPrivacyAccessedAPICategoryActiveKeyboards": {"3EC4.1", "54BD.1"},
    "NSPrivacyAccessedAPICategoryUserDefaults": {"CA92.1", "1C8F.1", "C56D.1", "AC6B.1"},
}
for entry in manifest["NSPrivacyAccessedAPITypes"]:
    category = entry["NSPrivacyAccessedAPIType"]
    allowed = ALLOWED_REASONS.get(category)
    if allowed is None:
        fail(f"unknown required-reason API category {category}")
    for reason in entry["NSPrivacyAccessedAPITypeReasons"]:
        if reason in allowed:
            continue
        owner = next((other for other, codes in ALLOWED_REASONS.items() if reason in codes), None)
        if owner:
            fail(f"reason {reason} belongs to {owner}, not {category}")
        fail(f"unknown reason code {reason} for {category}")
# "_stat$INODE64" and the like are the same call.
imports = {line.strip().split("$INODE64")[0] for line in open(sys.argv[2]) if line.strip()}
selectors = set(re.findall(r"[A-Za-z_][A-Za-z0-9_:]*", open(sys.argv[3]).read()))

# Apple's required-reason API list: imported C symbols and Objective-C
# selectors or constants that put an app in each category.
CATEGORIES = {
    "NSPrivacyAccessedAPICategoryFileTimestamp": (
        {"_stat", "_fstat", "_lstat", "_fstatat", "_getattrlist", "_fgetattrlist",
         "_getattrlistat", "_getattrlistbulk", "_setattrlist", "_setattrlistbulk",
         "_NSFileCreationDate", "_NSFileModificationDate",
         "_NSURLContentModificationDateKey", "_NSURLCreationDateKey"},
        {"creationDate", "modificationDate", "fileModificationDate"}),
    "NSPrivacyAccessedAPICategorySystemBootTime": (
        {"_mach_absolute_time"}, {"systemUptime"}),
    "NSPrivacyAccessedAPICategoryDiskSpace": (
        {"_statfs", "_statvfs", "_fstatfs", "_fstatvfs", "_NSFileSystemFreeSize",
         "_NSFileSystemSize", "_NSURLVolumeAvailableCapacityKey",
         "_NSURLVolumeAvailableCapacityForImportantUsageKey",
         "_NSURLVolumeAvailableCapacityForOpportunisticUsageKey",
         "_NSURLVolumeTotalCapacityKey"}, set()),
    "NSPrivacyAccessedAPICategoryUserDefaults": (
        {"_OBJC_CLASS_$_NSUserDefaults"}, {"standardUserDefaults"}),
    "NSPrivacyAccessedAPICategoryActiveKeyboards": (
        set(), {"activeInputModes"}),
}

problems = []
if manifest.get("NSPrivacyTracking") is not False:
    problems.append("NSPrivacyTracking must be false")
if manifest["NSPrivacyTrackingDomains"] != []:
    problems.append("NSPrivacyTrackingDomains must be empty")
declared = {entry["NSPrivacyAccessedAPIType"]: entry["NSPrivacyAccessedAPITypeReasons"]
            for entry in manifest["NSPrivacyAccessedAPITypes"]}
for category, (symbols, sels) in CATEGORIES.items():
    hits = sorted((imports & symbols) | (selectors & sels))
    if hits and not declared.get(category):
        problems.append(f"imports {', '.join(hits)} but declares no reason for {category}")
print("\n".join(problems))
sys.exit(1 if problems else 0)
PY
  ) || status=$?
  if [[ $status -ne 0 ]]; then
    # Any non-zero exit refuses, with or without a message (a crash has none).
    [[ -n $problems ]] || problems="the manifest check failed (exit $status)"
    while IFS= read -r line; do [[ -n $line ]] && refuse "privacy manifest: $line"; done <<< "$problems"
  fi
fi

if [[ $refused -ne 0 ]]; then
  exit 1
fi
echo "ios-archive-guard: ok: $app"

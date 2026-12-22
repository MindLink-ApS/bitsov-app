#!/usr/bin/env bash
# Sign, verify and optionally notarize a macOS app that is already built.
# scripts/package-mac.sh calls it for every Mac package, so there is one signing
# path. Run it directly to sign a package that CI built and people tested,
# without building it again. It works on either architecture.
#
# Nothing is published. This script never opens, launches or executes the app.
#
# Usage:
#   scripts/sign-mac-app.sh --app APP --work-dir DIR [--dmg OUT]
#   scripts/sign-mac-app.sh --from-dmg FILE --sha256 HEX --work-dir DIR --dmg OUT
#   --app       app bundle to sign in place
#   --from-dmg  take the app out of this image instead. FILE must match --sha256,
#               is never changed, and needs a Developer ID identity
#   --work-dir  directory for temporary signing files
#   --dmg       create a .dmg with the verified app and a link to Applications,
#               laid out to drag the app onto it (scripts/mac_dmg_layout.py)
#
# Settings (docs/MAC_PACKAGE.md): BITSOV_MAC_SIGNING_IDENTITY, default ad-hoc;
# BITSOV_MAC_PROVISION_PROFILE; BITSOV_MAC_ENTITLEMENTS; BITSOV_MAC_NOTARY_PROFILE.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

APP=""
SOURCE_DMG=""
SOURCE_SHA256=""
WORK_DIR=""
DMG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --app|--from-dmg|--sha256|--work-dir|--dmg)
      if [ -z "${2:-}" ]; then
        echo "$1 needs a value" >&2
        exit 2
      fi
      case "$1" in
        --app) APP="$2" ;;
        --from-dmg) SOURCE_DMG="$2" ;;
        --sha256) SOURCE_SHA256="$2" ;;
        --work-dir) WORK_DIR="$2" ;;
        --dmg) DMG="$2" ;;
      esac
      shift ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$WORK_DIR" ]; then
  echo "--work-dir is required" >&2
  exit 2
fi
if { [ -n "$APP" ] && [ -n "$SOURCE_DMG" ]; } || { [ -z "$APP" ] && [ -z "$SOURCE_DMG" ]; }; then
  echo "give either --app or --from-dmg" >&2
  exit 2
fi

# The certificate must already be imported/unlocked by the caller. Keep the
# default independent of Tauri's APPLE_* environment variables.
SIGNING_IDENTITY="${BITSOV_MAC_SIGNING_IDENTITY:--}"
NOTARY_PROFILE="${BITSOV_MAC_NOTARY_PROFILE:-}"
PROVISION_PROFILE="${BITSOV_MAC_PROVISION_PROFILE:-}"
ENTITLEMENTS="${BITSOV_MAC_ENTITLEMENTS:-$ROOT/src-tauri/Entitlements.plist}"
if [ "$SIGNING_IDENTITY" != - ] && [ ! -f "$PROVISION_PROFILE" ]; then
  echo "A signed package requires BITSOV_MAC_PROVISION_PROFILE for private Keychain access." >&2
  exit 2
fi
if [ -n "$NOTARY_PROFILE" ] && [ "$SIGNING_IDENTITY" = - ]; then
  echo "BITSOV_MAC_NOTARY_PROFILE requires a Developer ID signing identity." >&2
  exit 2
fi

if [ -n "$SOURCE_DMG" ]; then
  if [ "$SIGNING_IDENTITY" = - ]; then
    echo "--from-dmg requires a Developer ID signing identity." >&2
    exit 2
  fi
  if [ -z "$DMG" ]; then
    echo "--from-dmg requires --dmg for the signed image" >&2
    exit 2
  fi
  # An existing output is never replaced, so the tested input cannot be lost.
  if [ -e "$DMG" ]; then
    echo "$DMG already exists; choose a new file" >&2
    exit 2
  fi
  if ! [[ "$SOURCE_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
    echo "--from-dmg requires --sha256 with 64 lowercase hex characters" >&2
    exit 2
  fi
  ACTUAL_SHA256="$(shasum -a 256 "$SOURCE_DMG" | cut -d' ' -f1)"
  if [ "$ACTUAL_SHA256" != "$SOURCE_SHA256" ]; then
    echo "checksum mismatch for $SOURCE_DMG" >&2
    echo "  expected sha256 $SOURCE_SHA256" >&2
    echo "  actual sha256   $ACTUAL_SHA256" >&2
    exit 1
  fi
  echo "== app from $SOURCE_DMG =="
  mkdir -p "$WORK_DIR"
  UNPACKED="$(mktemp -d "$WORK_DIR/unpacked.XXXXXX")"
  MOUNT="$UNPACKED/mount"
  mkdir "$MOUNT" "$UNPACKED/app"
  trap 'hdiutil detach "$MOUNT" >/dev/null 2>&1 || true' EXIT
  hdiutil attach -readonly -nobrowse -mountpoint "$MOUNT" "$SOURCE_DMG" >/dev/null
  APPS=()
  while IFS= read -r -d '' found; do APPS+=("$found"); done \
    < <(find "$MOUNT" -maxdepth 1 -type d -name '*.app' -print0)
  if [ "${#APPS[@]}" != 1 ]; then
    echo "expected exactly one app in $SOURCE_DMG, found ${#APPS[@]}" >&2
    exit 1
  fi
  APP="$UNPACKED/app/$(basename "${APPS[0]}")"
  ditto "${APPS[0]}" "$APP"
  hdiutil detach "$MOUNT" >/dev/null
  trap - EXIT
fi

mkdir -p "$WORK_DIR"
SIGN_ARGS=(--force --sign "$SIGNING_IDENTITY")
if [ "$SIGNING_IDENTITY" != - ]; then
  SIGN_ARGS+=(--options runtime --timestamp)
fi
APP_SIGN_ARGS=("${SIGN_ARGS[@]}")
if [ "$SIGNING_IDENTITY" != - ]; then
  APP_SIGN_ARGS+=(--entitlements "$ENTITLEMENTS")
fi

echo "== final signing (inside out) =="
# Do not use --deep to sign. Visit real files/directories deepest first;
# framework symlinks are deliberately not followed or signed twice.
while IFS= read -r -d '' code; do
  if [ -f "$code" ] && [ ! -L "$code" ]; then
    if file -b "$code" | grep -q 'Mach-O'; then
      # The main executable is signed with its containing app below.
      if [ "$code" != "$APP/Contents/MacOS/bitsov-app" ]; then
        codesign "${SIGN_ARGS[@]}" "$code"
      fi
    fi
  elif [ -d "$code" ] && [ ! -L "$code" ]; then
    case "$code" in
      *.framework|*.app|*.xpc|*.appex|*.bundle)
        codesign "${SIGN_ARGS[@]}" "$code" ;;
    esac
  fi
done < <(find "$APP/Contents" -depth -print0)
codesign "${APP_SIGN_ARGS[@]}" "$APP"

if [ "$SIGNING_IDENTITY" != - ]; then
  # Read the actual signing team, then seal a private Keychain access group.
  # No team identifiers or machine-specific signing settings live in source.
  TEAM_ID="$(codesign -dv --verbose=4 "$APP" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
  BUNDLE_ID="$(plutil -extract CFBundleIdentifier raw -o - "$APP/Contents/Info.plist")"
  KEYCHAIN_ENTITLEMENTS="$WORK_DIR/mac-keychain-entitlements.plist"
  PROFILE_PLIST="$WORK_DIR/mac-provision-profile.plist"
  security cms -D -i "$PROVISION_PROFILE" -o "$PROFILE_PLIST"
  CERTIFICATE_PREFIX="$WORK_DIR/mac-signing-certificate-"
  rm -f "${CERTIFICATE_PREFIX}0"
  codesign --display --extract-certificates="$CERTIFICATE_PREFIX" "$APP"
  python3 "$ROOT/scripts/mac-keychain-entitlements.py" \
    "$ENTITLEMENTS" \
    "$KEYCHAIN_ENTITLEMENTS" "$TEAM_ID" "$BUNDLE_ID" "$PROFILE_PLIST" "${CERTIFICATE_PREFIX}0"
  cp "$PROVISION_PROFILE" "$APP/Contents/embedded.provisionprofile"
  codesign "${SIGN_ARGS[@]}" --entitlements "$KEYCHAIN_ENTITLEMENTS" "$APP"
fi

verify_app() {
  # A linker signature on a standalone executable is not a bundle seal.
  test -s "$APP/Contents/_CodeSignature/CodeResources"
  codesign --verify --deep --strict --verbose=2 "$APP"
}

echo "== signature verification =="
verify_app
# Submit a zip, then staple the app BEFORE DMG creation, so both the app and
# the image can carry the notarization ticket.
if [ -n "$NOTARY_PROFILE" ]; then
  NOTARY_ZIP="$WORK_DIR/BitSov-notary.zip"
  rm -f "$NOTARY_ZIP"
  ditto -c -k --keepParent "$APP" "$NOTARY_ZIP"
  xcrun notarytool submit "$NOTARY_ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$APP"
  rm -f "$NOTARY_ZIP"
  verify_app
fi
# Gatekeeper trust is separate from signature integrity. A notarized app must be
# accepted. Without notarization a rejection is expected and only reported.
if spctl -a -vv -t exec "$APP"; then
  echo "Gatekeeper assessment: accepted"
elif [ -n "$NOTARY_PROFILE" ]; then
  echo "Gatekeeper rejected the notarized app" >&2
  exit 1
else
  echo "Gatekeeper assessment: rejected (informational; expected without notarization)"
fi

if [ -n "$DMG" ]; then
  echo "== dmg from verified app =="
  mkdir -p "$(dirname "$DMG")"
  # Any failure from here on removes the image: it must never look finished.
  IMAGE_DIR="$WORK_DIR/mac-image"
  trap 'rm -f "$DMG"; rm -rf "$IMAGE_DIR"' EXIT
  # The image shows the app next to a link to Applications, to drag it across.
  rm -rf "$IMAGE_DIR"
  mkdir "$IMAGE_DIR"
  ditto "$APP" "$IMAGE_DIR/$(basename "$APP")"
  ln -s /Applications "$IMAGE_DIR/Applications"
  # The window it opens with: the app left, an arrow, Applications right
  # (a picture without words and a Finder layout, written without a display).
  python3 "$ROOT/scripts/mac_dmg_layout.py" write "$IMAGE_DIR" "$(basename "$APP")"
  # Hosted runners sometimes report a transient busy device. Retry that one
  # error once, from a clean path; every other failure stops at once.
  for attempt in 1 2; do
    rm -f "$DMG"
    if hdiutil_out="$(hdiutil create -srcfolder "$IMAGE_DIR" -volname BitSov -format UDZO "$DMG" 2>&1)"; then
      printf '%s\n' "$hdiutil_out"
      break
    else
      hdiutil_status=$?
    fi
    printf '%s\n' "$hdiutil_out" >&2
    rm -f "$DMG"
    if [ "$attempt" = 1 ] && printf '%s' "$hdiutil_out" | grep -q 'Resource busy'; then
      echo "hdiutil reported Resource busy; retrying once in 15 s" >&2
      sleep 15
      continue
    fi
    exit "$hdiutil_status"
  done
  if [ "$SIGNING_IDENTITY" != - ]; then
    codesign --force --sign "$SIGNING_IDENTITY" --timestamp "$DMG"
  fi
  if [ -n "$NOTARY_PROFILE" ]; then
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG"
  fi
  # Checksum verification of the image; does not mount it.
  hdiutil verify "$DMG"
  trap - EXIT
  rm -rf "$IMAGE_DIR"
  du -h "$DMG"
  # Signing and stapling change the file, so publish this checksum.
  shasum -a 256 "$DMG"
fi

echo 'SIGN: PASS (final code signature)'

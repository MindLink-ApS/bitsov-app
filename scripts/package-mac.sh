#!/usr/bin/env bash
# Build, sign and verify a native BitSov.app (optionally also a .dmg) on macOS.
# Ad-hoc by default; see docs/MAC_PACKAGE.md for Developer ID / notary hooks.
#
# No publishing. This script never opens, launches or executes the built app
# or the bundled node. Notarization is opt-in; nothing here binds a port.
#
# Usage: scripts/package-mac.sh [--arch arm64|x86_64] [--dmg] [--beta [--release]|--remote-only|--mainnet-beta] [--call-seal] [--use-existing-sidecar]
#   --arch                  native host architecture; cross builds are refused
#   --beta                  use the separate signet-only beta profile
#   --release               the signet beta DMG for testers (with --beta --dmg):
#                           refuses to build unless every release input is
#                           set and real, checks the finished app carries
#                           them, and writes a manifest beside the DMG
#                           (scripts/release-mac.py, docs/MAC_PACKAGE.md)
#   --remote-only           use the existing signet-only remote test profile,
#                           with no sidecar fetch or bundled node
#   --mainnet-beta          REAL BITCOIN: the mainnet beta, which connects only
#                           to a box elsewhere and has no node of its own.
#                           Needs BITSOV_BUILD_NETWORK=mainnet and
#                           VITE_BETA_FUNDING_CAP_SATS, both set by hand. Every
#                           other mode refuses BITSOV_BUILD_NETWORK=mainnet.
#   --dmg                   create a .dmg from the verified app: it opens
#                           with the app, an arrow and an Applications link
#   --call-seal             enable sealed call audio for a test build
#   --use-existing-sidecar  bundle the sidecar already at
#                           src-tauri/bin/konsensus-<target> instead
#                           of fetching. Every sidecar is still re-verified
#                           against the pinned release before packaging.
#                           Same as BITSOV_USE_EXISTING_SIDECAR=1.
# Default: remove every src-tauri/bin/konsensus-* and fetch the pinned release
# with scripts/fetch-node-sidecar.sh (fail-closed signature + sha256 check) into
# a throwaway GNUPGHOME.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WANT_DMG=0
CALL_SEAL=0
BETA=0
REMOTE_ONLY=0
MAINNET=0
RELEASE=0
ARCH=""
TARGETED=0
USE_EXISTING="${BITSOV_USE_EXISTING_SIDECAR:-0}"
while [ $# -gt 0 ]; do
  case "$1" in
    --arch)
      case "${2:-}" in
        arm64|x86_64) ;;
        *) echo "--arch requires arm64 or x86_64" >&2; exit 2 ;;
      esac
      ARCH="$2"; TARGETED=1; shift ;;
    --dmg) WANT_DMG=1 ;;
    --call-seal) CALL_SEAL=1 ;;
    --beta) BETA=1 ;;
    --remote-only) REMOTE_ONLY=1 ;;
    --mainnet-beta) MAINNET=1 ;;
    --use-existing-sidecar) USE_EXISTING=1 ;;
    --release) RELEASE=1 ;;
    -h|--help) sed -n '2,31p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
# Real bitcoin and test money never mix: the mainnet flag builds only the mainnet
# beta, and the mainnet beta is built only with it. Checked before anything else.
if [ "$MAINNET" = 1 ]; then
  if [ "$BETA" = 1 ] || [ "$REMOTE_ONLY" = 1 ] || [ "$RELEASE" = 1 ] || [ "$USE_EXISTING" = 1 ] || [ "$CALL_SEAL" = 1 ]; then
    echo "--mainnet-beta cannot be combined with --beta, --remote-only, --release, --call-seal or existing-sidecar mode." >&2
    exit 2
  fi
  if [ "${BITSOV_BUILD_NETWORK:-}" != mainnet ]; then
    echo "--mainnet-beta is for real bitcoin: set BITSOV_BUILD_NETWORK=mainnet by hand (it is '${BITSOV_BUILD_NETWORK:-not set}'). Nothing was built." >&2
    exit 2
  fi
  if ! [[ "${VITE_BETA_FUNDING_CAP_SATS:-}" =~ ^[1-9][0-9]*$ ]]; then
    echo "--mainnet-beta needs VITE_BETA_FUNDING_CAP_SATS: the most a box may hold, in whole sats. Nothing was built." >&2
    exit 2
  fi
  for TEST_ONLY in VITE_BETA_SPEND_LIMITS VITE_STARTER_BALANCE VITE_STARTER_AUTO; do
    if [ "${!TEST_ONLY:-0}" != 0 ]; then
      echo "--mainnet-beta refuses $TEST_ONLY=${!TEST_ONLY}: it is for test money. Nothing was built." >&2
      exit 2
    fi
  done
  if [ -n "${BITSOV_STARTER_HUB_NODE_ID:-}${BITSOV_STARTER_HUB_ADDR:-}${BITSOV_STARTER_HUB_LN_PUBKEY:-}${BITSOV_STARTER_HUB_LN_ADDR:-}" ]; then
    echo "--mainnet-beta refuses a starter hub: it is for test money. Nothing was built." >&2
    exit 2
  fi
  node -e '
    const c = require("./src-tauri/tauri.mainnet-beta.conf.json");
    if (c.identifier !== "tech.mindlink.bitsov.mainnetbeta" ||
        c.productName !== "BitSov Mainnet Beta" ||
        !Array.isArray(c.bundle.externalBin) || c.bundle.externalBin.length !== 0) {
      throw new Error("Mainnet beta packaging requires its own identifier, product and no external binaries");
    }
  '
else
  case "${BITSOV_BUILD_NETWORK:-}" in
    mainnet|bitcoin)
      [ "$BETA" != 1 ] || echo "--beta builds for signet only, not BITSOV_BUILD_NETWORK=$BITSOV_BUILD_NETWORK." >&2
      echo "BITSOV_BUILD_NETWORK=$BITSOV_BUILD_NETWORK builds only with --mainnet-beta. Nothing was built." >&2
      exit 2 ;;
  esac
fi
# A release DMG: every input is named and real before anything is fetched or built.
# Without --release nothing here applies, and the build is as before.
if [ "$RELEASE" = 1 ]; then
  if [ "$BETA" != 1 ] || [ "$WANT_DMG" != 1 ]; then
    echo "--release builds the signet beta DMG: use it with --beta --dmg." >&2
    exit 2
  fi
  # The box version this checkout bundles: the pinned tag, never changed here.
  NODE_TAG="$(bash -c 'source scripts/fetch-node-sidecar.sh && printf %s "$TAG"')"
  BASE_VERSION="$(node -p 'require("./src-tauri/tauri.conf.json").version')"
  DIRTY=""
  if [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null || echo unknown)" ]; then
    DIRTY=--dirty
  fi
  python3 scripts/release-mac.py inputs --tag "$NODE_TAG" --base-version "$BASE_VERSION" ${DIRTY:+"$DIRTY"}
  # The frontend build records its flags (build-flags.json) for the check after the build.
  export BITSOV_RELEASE=1
else
  unset BITSOV_RELEASE BITSOV_APP_VERSION
fi
# The beta profile is signet-only. Its first-run onboarding (starter balance, paste on
# Welcome and the rest, docs/STARTER-BALANCE.md) is on only when the build names its
# network, so a beta package names it and refuses any other.
if [ "$BETA" = 1 ]; then
  case "${BITSOV_BUILD_NETWORK:-}" in
    ""|signet) export BITSOV_BUILD_NETWORK=signet ;;
    *) echo "--beta builds for signet only, not BITSOV_BUILD_NETWORK=$BITSOV_BUILD_NETWORK." >&2; exit 2 ;;
  esac
  # Beta builds leave the sidebar's Advanced fold out; "Add someone" stays under Contacts.
  export VITE_RAIL_ADVANCED=off
  # The starter balance also needs a starter hub (src-tauri/src/build_network.rs). With
  # none named and no explicit choice, it stays off and the other onboarding steps stay on.
  if [ -z "${BITSOV_STARTER_HUB_NODE_ID:-}${BITSOV_STARTER_HUB_ADDR:-}${BITSOV_STARTER_HUB_LN_PUBKEY:-}${BITSOV_STARTER_HUB_LN_ADDR:-}" ] \
    && [ -z "${VITE_STARTER_BALANCE:-}" ]; then
    export VITE_STARTER_BALANCE=0 VITE_STARTER_AUTO=0
    echo "--beta: no starter hub named, so this build has no starter balance."
  fi
fi
if [ "$REMOTE_ONLY" = 1 ] && { [ "$BETA" = 1 ] || [ "$USE_EXISTING" = 1 ]; }; then
  echo "--remote-only cannot be combined with --beta or existing-sidecar mode." >&2
  exit 2
fi
if [ "$REMOTE_ONLY" = 1 ]; then
  node -e '
    const c = require("./src-tauri/tauri.remote-only.conf.json");
    if (c.identifier !== "tech.mindlink.bitsov.remotetest" ||
        c.productName !== "BitSov Remote Test" ||
        !Array.isArray(c.bundle.externalBin) || c.bundle.externalBin.length !== 0) {
      throw new Error("Remote-only packaging requires the remote test identifier, product and no external binaries");
    }
  '
fi

HOST_ARCH="$(uname -m)"
if [ "$(uname -s)" != Darwin ]; then
  echo "package-mac.sh requires a native macOS arm64 or x86_64 host." >&2
  exit 2
fi
ARCH="${ARCH:-$HOST_ARCH}"
case "$ARCH" in
  arm64) TRIPLE="aarch64-apple-darwin"; DMG_ARCH=aarch64 ;;
  x86_64) TRIPLE="x86_64-apple-darwin"; DMG_ARCH=x86_64; TARGETED=1 ;;
  *) echo "--arch must be arm64 or x86_64; universal packages are unsupported." >&2; exit 2 ;;
esac
if [ "$HOST_ARCH" != "$ARCH" ]; then
  echo "--arch $ARCH requires a native $ARCH host (found $HOST_ARCH)." >&2
  exit 2
fi
if [ "$ARCH" = x86_64 ]; then
  if ! TRANSLATED="$(sysctl -in sysctl.proc_translated 2>/dev/null)"; then
    echo "Cannot determine whether this Intel process is translated." >&2
    exit 2
  fi
  if [ "$TRANSLATED" = 1 ]; then
    echo "The Intel package requires a native Intel host; Rosetta builds are unsupported." >&2
    exit 2
  fi
fi
# Preserve the original implicit arm64 command and paths. Explicit native
# targets use Cargo's target subdirectory and honor the caller's target root.
TARGET_DIR="src-tauri/target"
BUNDLE_DIR="$TARGET_DIR/release/bundle"
if [ "$TARGETED" = 1 ]; then
  TARGET_DIR="${CARGO_TARGET_DIR:-src-tauri/target}"
  BUNDLE_DIR="$TARGET_DIR/$TRIPLE/release/bundle"
fi
case "$TARGET_DIR" in
  /*) CARGO_OUTPUT="$TARGET_DIR" ;;
  *) CARGO_OUTPUT="$ROOT/$TARGET_DIR" ;;
esac
SIDECAR="src-tauri/bin/konsensus-$TRIPLE"
# The MCP shim (crate bitsov-mcp), built from this checkout for the same target.
SHIM="src-tauri/bin/bitsov-mcp-$TRIPLE"
APP="$BUNDLE_DIR/macos/BitSov.app"
if [ "$BETA" = 1 ]; then
  APP="$BUNDLE_DIR/macos/BitSov Beta.app"
fi
if [ "$REMOTE_ONLY" = 1 ]; then
  APP="$BUNDLE_DIR/macos/BitSov Remote Test.app"
fi
if [ "$MAINNET" = 1 ]; then
  APP="$BUNDLE_DIR/macos/BitSov Mainnet Beta.app"
fi
# An image with real bitcoin never carries the name of one for test money.
DMG_NAME=BitSov
if [ "$MAINNET" = 1 ]; then
  DMG_NAME=BitSov_Mainnet_Beta
fi
# Neither of these two profiles has a node of its own.
NO_NODE=0
if [ "$REMOTE_ONLY" = 1 ] || [ "$MAINNET" = 1 ]; then
  NO_NODE=1
fi
DMG_DIR="$BUNDLE_DIR/dmg"

# Everything temporary is removed in one place, on any exit. The DMG is built,
# signed and checked in a private staging folder and moved to its final name,
# together with its manifest, only as the very last step. A failure or a signal
# at any point before that leaves neither the DMG nor the manifest behind.
GPG_TMP=""
STAGE=""
MOVED_MANIFEST=""
MOVED_DMG=""
FINISHED=0
cleanup() {
  if [ "$FINISHED" != 1 ]; then
    if [ -n "$MOVED_DMG" ]; then rm -f "$MOVED_DMG"; fi
    if [ -n "$MOVED_MANIFEST" ]; then rm -f "$MOVED_MANIFEST"; fi
  fi
  if [ -n "$STAGE" ]; then rm -rf "$STAGE"; fi
  if [ -n "$GPG_TMP" ]; then rm -rf "$GPG_TMP"; fi
}
trap cleanup EXIT
# A closed terminal sends HUP to the whole job. The shell runs these only once
# the running step has ended, so the image check detaches before the staging
# folder is removed.
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# The start of the build cleans the bundle folder and the dmg folder in it, and
# stages under the target folder: never through a link to somewhere else.
LINK_AT="$TARGET_DIR"
LINK_REST="${DMG_DIR#"$TARGET_DIR"/}"
while :; do
  if [ -L "$LINK_AT" ]; then
    echo "Refused: the build output folder target${LINK_AT#"$TARGET_DIR"} is a link. Make it a real folder, then build again. Nothing was built." >&2
    exit 2
  fi
  if [ -z "$LINK_REST" ]; then break; fi
  LINK_AT="$LINK_AT/${LINK_REST%%/*}"
  case "$LINK_REST" in
    */*) LINK_REST="${LINK_REST#*/}" ;;
    *) LINK_REST="" ;;
  esac
done
# The image is made under the volume name BitSov: one already mounted under
# that name would leave the check reading the wrong volume.
if [ "$WANT_DMG" = 1 ]; then
  MOUNTS="$(hdiutil info 2>/dev/null | awk -F'\t' 'NF > 1 { print $NF }')" || MOUNTS=""
  if printf '%s\n' "$MOUNTS" | grep -qx '/Volumes/BitSov'; then
    echo "A volume named BitSov is already mounted. Eject it, then build again. Nothing was built." >&2
    exit 2
  fi
  # An earlier image check that could not detach stays mounted at its own folder here.
  while IFS= read -r mounted; do
    case "${mounted##*/}" in
      image-check-*)
        if [ -d "$TARGET_DIR/${mounted##*/}" ]; then
          echo "An earlier image check is still mounted at $TARGET_DIR/${mounted##*/}. Eject it with: hdiutil detach -force \"$TARGET_DIR/${mounted##*/}\" Then build again. Nothing was built." >&2
          exit 2
        fi
        ;;
    esac
  done <<< "$MOUNTS"
fi

# The certificate must already be imported/unlocked by the caller. Keep the
# default independent of Tauri's APPLE_* environment variables.
SIGNING_IDENTITY="${BITSOV_MAC_SIGNING_IDENTITY:--}"
NOTARY_PROFILE="${BITSOV_MAC_NOTARY_PROFILE:-}"
PROVISION_PROFILE="${BITSOV_MAC_PROVISION_PROFILE:-}"
if [ "$SIGNING_IDENTITY" != - ] && [ ! -f "$PROVISION_PROFILE" ]; then
  echo "A signed package requires BITSOV_MAC_PROVISION_PROFILE for private Keychain access." >&2
  exit 2
fi
if [ -n "$NOTARY_PROFILE" ] && [ "$SIGNING_IDENTITY" = - ]; then
  echo "BITSOV_MAC_NOTARY_PROFILE requires a Developer ID signing identity." >&2
  exit 2
fi
echo "== 1. sidecar =="
if [ "$NO_NODE" = 1 ]; then
  echo "→ this profile has no node of its own: no sidecar"
else
  if [ "$USE_EXISTING" = 1 ]; then
    if [ ! -x "$SIDECAR" ]; then
      echo "--use-existing-sidecar: $SIDECAR is missing or not executable" >&2
      exit 1
    fi
    echo "→ using existing $SIDECAR (subject to pinned-release verification)"
  else
    rm -f src-tauri/bin/konsensus-*
    GPG_TMP="$(mktemp -d)"
    GNUPGHOME="$GPG_TMP" bash scripts/fetch-node-sidecar.sh
  fi
  test -x "$SIDECAR"
  # No existing-sidecar bypass: verify every entry, including other targets.
  bash scripts/fetch-node-sidecar.sh --verify-only
fi

echo "== 1b. MCP shim =="
if [ "$NO_NODE" = 1 ]; then
  echo "→ this profile has no node of its own: no MCP shim"
else
  # Never bundle a stale or foreign shim: build it from this checkout every time.
  rm -f src-tauri/bin/bitsov-mcp-*
  CARGO_TARGET_DIR="$CARGO_OUTPUT" cargo build --locked --release \
    --manifest-path src-tauri/Cargo.toml -p bitsov-mcp --target "$TRIPLE"
  cp "$CARGO_OUTPUT/$TRIPLE/release/bitsov-mcp" "$SHIM"
  chmod 0755 "$SHIM"
  test -x "$SHIM"
fi

echo "== 2. app bundle build =="
npm ci --ignore-scripts --no-audit --no-fund
# Never inspect or upload stale artifacts. Build only the app: Tauri's DMG
# would snapshot it before our final signing and verification.
if [ -d "$BUNDLE_DIR" ]; then
  for stale in "$BUNDLE_DIR"/* "$BUNDLE_DIR"/.[!.]*; do
    if [ -e "$stale" ] || [ -L "$stale" ]; then
      if [ "$stale" != "$DMG_DIR" ]; then rm -rf "$stale"; fi
    fi
  done
fi
# This build's own name only, also for an app-only build: an earlier DMG under another name is left as it is.
STALE_VERSION="$(node -p 'require("./src-tauri/tauri.conf.json").version')"
if [ "$RELEASE" = 1 ]; then
  STALE_VERSION="$BITSOV_APP_VERSION"
fi
# Of the dmg folder only earlier DMGs (and their manifests) stay; every other stale output goes.
if [ -d "$DMG_DIR" ]; then
  for stale in "$DMG_DIR"/* "$DMG_DIR"/.[!.]*; do
    case "${stale##*/}" in
      "${DMG_NAME}_${STALE_VERSION}_${DMG_ARCH}.dmg"|"${DMG_NAME}_${STALE_VERSION}_${DMG_ARCH}.dmg.manifest.txt") rm -rf "$stale" ;;
      BitSov_*.dmg|BitSov_*.dmg.manifest.txt) if [ -L "$stale" ] || [ ! -f "$stale" ]; then rm -rf "$stale"; fi ;;
      *) if [ -e "$stale" ] || [ -L "$stale" ]; then rm -rf "$stale"; fi ;;
    esac
  done
fi
rm -rf "$TARGET_DIR"/dmg-stage.*
BUILD_LOG="$TARGET_DIR/package-mac.log"
mkdir -p "$TARGET_DIR"
BUILD_ARGS=(build --bundles app --no-sign --ci)
if [ "$TARGETED" = 1 ]; then
  BUILD_ARGS+=(--target "$TRIPLE")
  BUILD_LOG="$TARGET_DIR/package-mac-$TRIPLE.log"
fi
if [ "$BETA" = 1 ]; then
  BUILD_ARGS+=(--config src-tauri/tauri.beta.conf.json)
  if [ "$RELEASE" = 1 ]; then
    # This drop's app version, for the bundle and the DMG name; the repository's stays as it is.
    RELEASE_CONF="$TARGET_DIR/release-version.conf.json"
    printf '{"version": "%s"}\n' "$BITSOV_APP_VERSION" > "$RELEASE_CONF"
    BUILD_ARGS+=(--config "$RELEASE_CONF")
  fi
  # Beta builds offer video on node-routed calls (docs/CALLS.md: both nodes can
  # read the video and the call card says so). A sealed build keeps video off.
  export VITE_CALL_VIDEO=node
fi
if [ "$REMOTE_ONLY" = 1 ]; then
  BUILD_ARGS+=(--config src-tauri/tauri.remote-only.conf.json)
fi
if [ "$MAINNET" = 1 ]; then
  BUILD_ARGS+=(--config src-tauri/tauri.mainnet-beta.conf.json)
fi
# A package that bundles the node sets it up in the app: recovery words on
# screen and Touch ID approvals, no terminal step (docs/LOCAL_OWNER_CEREMONY.md).
# The profiles without a node of their own do not need this.
FEATURES=()
if [ "$NO_NODE" != 1 ]; then
  FEATURES+=(local-owner-ceremony)
fi
if [ "$MAINNET" = 1 ]; then
  FEATURES+=(mainnet-beta)
fi
if [ "$CALL_SEAL" = 1 ]; then
  FEATURES+=(call-seal)
  export VITE_CALL_SEAL=sealed
fi
if [ "${#FEATURES[@]}" -gt 0 ]; then
  BUILD_ARGS+=(--features "$(IFS=,; echo "${FEATURES[*]}")")
fi
# Tauri finishes sidecar placement, resources and Info.plist before returning.
# Its release environment also excludes assistant.html from dist.
# Use the same output root for Cargo and every packaging/checking step.
CARGO_TARGET_DIR="$CARGO_OUTPUT" CI=true TAURI_BUNDLER_DMG_IGNORE_CI=false \
  npm run tauri -- "${BUILD_ARGS[@]}" -- --locked 2>&1 | tee "$BUILD_LOG"

if [ "$WANT_DMG" = 1 ]; then
  VERSION="$(node -p 'require("./src-tauri/tauri.conf.json").version')"
  if [ "$RELEASE" = 1 ]; then
    VERSION="$BITSOV_APP_VERSION"
  fi
  DMG_PATH="$DMG_DIR/${DMG_NAME}_${VERSION}_${DMG_ARCH}.dmg"
  # Private to this run (mktemp -d is owner-only), on the same disk as the final name.
  STAGE="$(mktemp -d "$TARGET_DIR/dmg-stage.XXXXXX")"
  STAGED_DMG="$STAGE/$(basename "$DMG_PATH")"
fi

echo "== 3. static checks =="
CHECK_ARGS=(--arch "$ARCH" --app "$APP" --sidecar "$SIDECAR" --dist dist)
if [ "$REMOTE_ONLY" = 1 ]; then
  CHECK_ARGS+=(--remote-only)
elif [ "$MAINNET" = 1 ]; then
  CHECK_ARGS+=(--mainnet-beta)
else
  CHECK_ARGS+=(--shim "$SHIM")
fi
bash scripts/check-mac-bundle.sh "${CHECK_ARGS[@]}"
if [ "$RELEASE" = 1 ]; then
  # Read the finished app before it is signed or imaged: a silent miss stops here.
  BOX_SHA256="$(bash -c 'source scripts/fetch-node-sidecar.sh && pinned_checksum "$1"' _ "bitsov-darwin-$DMG_ARCH")"
  python3 scripts/release-mac.py inspect --app "$APP" --dist dist --tag "$NODE_TAG" --box-sha256 "$BOX_SHA256" \
    --dmg-name "$(basename "$DMG_PATH")"
fi

# This byte-for-byte comparison must precede signing: codesign changes the
# bundled sidecar, but must never change the authenticated source in bin/.
echo "== 4. sign, verify and image =="
SIGN_APP_ARGS=(--app "$APP" --work-dir "$TARGET_DIR")
if [ "$WANT_DMG" = 1 ]; then
  SIGN_APP_ARGS+=(--dmg "$STAGED_DMG")
fi
if [ "$RELEASE" = 1 ]; then
  # A release log is public: never the signing identity or team (pipefail keeps the exit status).
  bash scripts/sign-mac-app.sh "${SIGN_APP_ARGS[@]}" 2>&1 | python3 scripts/release-mac.py redact
  # Signed by the team every earlier release came from, or an update loses the app's keychain entry.
  python3 scripts/release-mac.py team --app "$APP" --dmg "$STAGED_DMG"
  # The finished image holds the app, the link to /Applications and its layout: nothing else.
  python3 scripts/release-mac.py image --dmg "$STAGED_DMG" --app-name "$(basename "$APP")" --work-dir "$TARGET_DIR"
  # Notarized is what the stapler finds on the finished image and app, nothing else.
  STAPLED=no
  if xcrun stapler validate "$STAGED_DMG" >/dev/null 2>&1 && xcrun stapler validate "$APP" >/dev/null 2>&1; then
    STAPLED=yes
  fi
  python3 scripts/release-mac.py manifest --dmg "$STAGED_DMG" --dist dist --arch "$DMG_ARCH" \
    --tag "$NODE_TAG" --box-sha256 "$BOX_SHA256" --stapled "$STAPLED"
else
  bash scripts/sign-mac-app.sh "${SIGN_APP_ARGS[@]}"
fi

echo "== 5. inspection (informational) =="
if [ "$NO_NODE" = 1 ]; then
  file "$APP/Contents/MacOS/bitsov-app"
  otool -L "$APP/Contents/MacOS/bitsov-app"
else
  file "$APP/Contents/MacOS/bitsov-app" "$APP/Contents/MacOS/konsensus"
  otool -L "$APP/Contents/MacOS/bitsov-app" "$APP/Contents/MacOS/konsensus"
  echo "sidecar Mach-O minimum:"
  otool -l "$APP/Contents/MacOS/konsensus" | awk '/LC_BUILD_VERSION/{f=1} f&&/minos/{print "  " $0; exit}'
fi
if [ "$RELEASE" = 1 ]; then
  # The signature was verified above; a release log never names who signed it.
  echo "signature: verified (signing identity not printed in a release)"
else
  codesign -dvv "$APP" 2>&1 || true
fi
du -sh "$APP"

if [ "$WANT_DMG" = 1 ]; then
  # The last step: after every check, the manifest and the DMG take their final names.
  mkdir -p "$DMG_DIR"
  if [ -f "$STAGED_DMG.manifest.txt" ]; then
    MOVED_MANIFEST="$DMG_PATH.manifest.txt"
    mv -f "$STAGED_DMG.manifest.txt" "$MOVED_MANIFEST"
  fi
  MOVED_DMG="$DMG_PATH"
  mv -f "$STAGED_DMG" "$MOVED_DMG"
  FINISHED=1
  echo "DMG: $(basename "$DMG_PATH")"
fi

echo
echo 'PACKAGE: PASS (structure, source sidecar integrity and final code signature)'

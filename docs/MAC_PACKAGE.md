# macOS package (ad-hoc signed by default)

**Signed pin:** rc25 is published, and all five binary pins come from its
verified signed `SHA256SUMS`. Fetch and pre-bundle verification enforce those pins.
Runtime, packaging and hardware acceptance remain separate gates.
See the [pinned release verifier](../scripts/fetch-node-sidecar.sh).

Internal native build of `BitSov.app` for Apple Silicon or Intel. By default it has a valid
ad-hoc signature, no Developer ID identity, and no notarization. It is not published. It is for internal testers who accept a
Gatekeeper warning. It is not a public download. The protocol pin stays
`v0.3.0-rc25`. Windows packaging is out of scope.

See [the assistant-page packaging policy](#deviation-release-excludes-the-assistant-page)
for the release bundle's frontend boundary.

## Keychain and Touch ID

The same ad-hoc artifact supports remote pairing: Keychain writes try data
protection first and retry the local login keychain **only** for missing
entitlement (`-34018`), preserving service/account. Reads prefer data protection;
only not-found/missing-entitlement searches legacy. Signed builds retain data
protection and existing signed items remain readable. The legacy login keychain
uses its unlocked state and application ACL; it has no exact `ThisDeviceOnly`
class and is not synchronized.

“Remember on this Mac” stores an encrypted envelope in either keychain. Its
Secure Enclave agreement key requires the current Touch ID enrollment to decrypt,
so ad-hoc builds do not depend on data-protection entitlements for biometric
gating. Enrollment changes invalidate the saved copy: type the password and
Remember again (restore approval first if the signing key also invalidated).
See [HOME_NODE_UNLOCK.md](HOME_NODE_UNLOCK.md) for wrapping and migration details.

## Build locally

Needs macOS arm64 or x86_64, Node 22, Rust, Apple command-line tools, `gh`, and `gpg`.
Use a checkout that is not the tree your running app was built from.

```bash
bash scripts/package-mac.sh            # .app only
bash scripts/package-mac.sh --dmg      # .app and .dmg
```

### Explicit native architecture

Use a matching native host. Cross builds, Rosetta builds and universal packages are refused:

```bash
bash scripts/package-mac.sh --arch x86_64 --dmg  # Intel host
bash scripts/package-mac.sh --arch arm64 --dmg   # Apple Silicon host
```

An explicit `--arch` passes `--target x86_64-apple-darwin` or
`--target aarch64-apple-darwin` to Tauri. These builds honor
`CARGO_TARGET_DIR` (default `src-tauri/target`), including paths with spaces.
Outputs are isolated under `<target-dir>/<triple>/release/bundle/`:

| Architecture | Source sidecar | App | DMG |
|---|---|---|---|
| Intel | `src-tauri/bin/konsensus-x86_64-apple-darwin` | `macos/BitSov.app` | `dmg/BitSov_<version>_x86_64.dmg` |
| Apple Silicon | `src-tauri/bin/konsensus-aarch64-apple-darwin` | `macos/BitSov.app` | `dmg/BitSov_<version>_aarch64.dmg` |

The native fetcher already maps these names to `bitsov-darwin-x86_64` and
`bitsov-darwin-aarch64` in the signed rc25 `SHA256SUMS`. There is no renamed
or combined universal sidecar. Existing-sidecar mode still authenticates
every installed sidecar. Before signing, the checker requires the app and
node to be thin Mach-O executables of the selected architecture and compares
the bundled node to its authenticated source bytes.

On Intel, omitting `--arch` also selects the Intel target path. The original
implicit ARM command retains its original arguments, fixed target root and
`src-tauri/target/release/bundle/` output for existing callers. Use explicit
`--arch arm64` to select a custom Cargo target root on Apple Silicon.
Explicit target build logs are `<target-dir>/package-mac-<triple>.log`.

For a separate pre-signing check, use
`bash scripts/check-mac-bundle.sh --arch x86_64` (or `arm64`). It selects the
same target-specific app and source-sidecar defaults and honors
`CARGO_TARGET_DIR`; `--app`, `--sidecar` and `--dist` can override paths.
The checker requires `--arch`, including when all paths are supplied. For the
implicit ARM package, also pass
`--app src-tauri/target/release/bundle/macos/BitSov.app`.

### The mainnet beta (real bitcoin)

```bash
BITSOV_BUILD_NETWORK=mainnet VITE_BETA_FUNDING_CAP_SATS=<sats> \
  bash scripts/package-mac.sh --mainnet-beta
```

`BitSov Mainnet Beta.app` (`tech.mindlink.bitsov.mainnetbeta`) connects only to a
box on another computer, and only to one that reports mainnet. It has no node of
its own, its own Keychain names, and an image named `BitSov_Mainnet_Beta_…`.

- Real bitcoin and test money never mix. The network flag, the `mainnet-beta`
  feature and the identifier must all say mainnet, or none of them may:
  `src-tauri/src/build_network.rs` stops any other build, whichever script started
  it. An unset flag is a refusal, not a default. Every other mode of this script
  refuses `BITSOV_BUILD_NETWORK=mainnet`.
- The test-money limits, a starter hub, call sealing, `--release`, `--beta` and
  `--remote-only` are refused with it. There is no release path for it yet.
- `VITE_BETA_FUNDING_CAP_SATS` is the most a box may hold as the app counts it.
  The app then makes no more addresses or invoices. An address already given out
  still takes any amount. A deposit is held to the ceiling by the page and by the
  host, which reads the same build setting (`src-tauri/src/funding_cap.rs`): the
  box is asked for the balance to reach, never above the ceiling, and a box at
  its ceiling starts no new deposit. Invoices and addresses are held by the page.
  The number has at most fifteen digits; with a longer one the build stops. A
  release of the host stops too when its own compile does not see the setting:
  the page and the host are compiled apart, and each reads it for itself.
- The ceiling and the spend limits are this app's own. The box does not hold
  them: another BitSov paired with the same box, or the box's own terminal, is
  not held by them.
- It listens on a loopback port of its own, never on the address a box listens
  at, so it can be open beside another BitSov.
- Its spend limits are three numbers at the top of `src-tauri/src/mainnet_limits.rs`
  and nowhere else.

### Local Intel remote-only archive build

The local preview uses the existing `tech.mindlink.bitsov.remotetest` identifier
and `BitSov Remote Test` product. That immutable identifier selects the existing
signet-only, remote-only policy. `--beta` is a different profile and still
bundles a node. The local wrapper passes `--remote-only` to the existing package
script; it neither downloads nor bundles a node and needs no GitHub credentials.

On the source-producing checkout, choose the exact reviewed commit and create a
source archive, recording its full SHA separately:

```bash
source_sha=$(git rev-parse HEAD)
git archive --format=tar "$source_sha" | gzip > "bitsov-source-$source_sha.tar.gz"
printf '%s\n' "$source_sha"
```

Transfer that archive and SHA through the approved private channel. On the
native Intel build host, extract it into an otherwise empty directory and run:

```bash
export CARGO_BUILD_JOBS=2
export CARGO_TARGET_DIR="$PWD/local-target"
bash scripts/build-local-mac-intel.sh <full-source-sha>
```

Replace `<full-source-sha>` with the producer's full 40-character lowercase SHA.
The extracted source needs no `.git` directory. The argument records producer
provenance; it cannot authenticate an archive by itself. The operator must
supply the exact reviewed archive. Requires native Intel macOS, Node 22,
Rust/Cargo with the `x86_64-apple-darwin` target, Python 3, and Apple Command Line
Tools (`xcrun clang`, `codesign`, `ditto`, `otool`, `hdiutil`, and `plutil`). Full
Xcode, `gh`, `gpg`, Rustup and Git are not required on this build path. Package
installation still needs registry access for locked npm/Cargo dependencies.

The wrapper refuses other hosts, Rosetta, failed translation probes, missing or
malformed SHAs, the wrong profile configuration, wrong bundle identity, and a
node anywhere in the remote-only bundle. It always selects ad-hoc signing and
no notarization, regardless of inherited `BITSOV_MAC_*` signing settings. The
existing resource-seal and strict signature verification run before packaging.
It never launches the app or node and never uploads artifacts.

Outputs sit together in
`<target-dir>/x86_64-apple-darwin/release/bundle/dmg/`:

- `BitSov_<version>_x86_64.dmg`
- `BitSov-remote-test-macos-x86_64.app.zip`
- `build-info.txt`: supplied full source SHA, actual bundle identifier/product,
  checked app architecture, plist deployment minimum, each Mach-O deployment
  minimum (including legacy load commands), Node/npm/Rust/Cargo/Clang/macOS
  versions, selected profile, and SHA256 hashes of its source selector/config.
- `SHA256SUMS`: DMG, app ZIP and build-info hashes, verified before success.

Verify the same manifest again after copying the artifacts:

```bash
shasum -a 256 -c SHA256SUMS
```

Stop on any mismatch. Missing deployment-minimum metadata or failed toolchain
version collection also stops the wrapper. The receipt reports build evidence;
it does not establish runtime compatibility or protected-storage support.
Keep artifacts private for no more than seven days. Local build operation is
limited to one run at a time, eight runs per day across platforms and 90 minutes
per run; the operator stops and records an overlong run.

### Manual Intel CI artifact (separate product path)

The existing `.github/workflows/mac-package-intel.yml` remains manual-only and
builds the ordinary product profile. It is not the remote-only local preview.
Do not dispatch it for local preview work: no hosted runner is authorized for
this path. No workflow triggers or permissions are changed.

`python3 scripts/test-package-mac-arch.py` exercises native target selection,
custom output roots, source-asset selection and architecture refusals offline.
The existing packaging and bundle-checker tests remain unchanged.

Every profile that bundles the node builds with `--features local-owner-ceremony`,
so a first-time owner sets up the node on this Mac inside the app (recovery
words on screen, three words back, Touch ID), with no terminal step and no
runtime variable. `--remote-only` has no node of its own and leaves it out.
See [local owner ceremony](LOCAL_OWNER_CEREMONY.md).

For a test build with sealed call audio, add `--call-seal` (with or without
`--dmg`). It adds `call-seal` to the feature list
(`--features local-owner-ceremony,call-seal`) and sets
`VITE_CALL_SEAL=sealed` for the build, matching the enabled CI configuration.
Without this option, the build environment stays unchanged.

What the script does:

1. **Sidecar.** Deletes every `src-tauri/bin/konsensus-*`. Then it runs
   `scripts/fetch-node-sidecar.sh` with a throwaway `GNUPGHOME`. That script
   fetches the pinned rc25 release and checks its signature and hash fail-closed.
   For local dev, `--use-existing-sidecar` (or
   `BITSOV_USE_EXISTING_SIDECAR=1`) keeps an existing
   `src-tauri/bin/konsensus-aarch64-apple-darwin` and skips the fetch. The
   script then runs `bash scripts/fetch-node-sidecar.sh --verify-only` to
   re-verify **every** existing sidecar against freshly downloaded, signed
   SHA256SUMS from the pinned release. Neither the flag nor the environment
   variable bypasses verification. Unknown targets or mismatched hashes stop
   packaging with expected/actual sha256 diagnostics.
1b. **MCP shim.** Except for the remote-only profile, deletes every
   `src-tauri/bin/bitsov-mcp-*` and builds `bitsov-mcp` from this checkout
   (`cargo build --locked --release -p bitsov-mcp --target <triple>`) into
   `src-tauri/bin/bitsov-mcp-<triple>`. Tauri bundles it as the second
   `externalBin`, at `Contents/MacOS/bitsov-mcp`: the path an AI app's
   settings point to.
2. **Build.** Runs `npm ci --ignore-scripts --no-audit --no-fund`. It deletes
   `src-tauri/target/release/bundle` so a stale bundle cannot be checked or
   uploaded. Then it runs
   `npm run tauri -- build --bundles app --no-sign --ci -- --locked`.
   Tauri's `beforeBundleCommand` runs the same verification again immediately
   before bundling, including when invoked directly outside this script.
   Tauri completes sidecar placement, resources and plist generation here.
   The script pins `CARGO_TARGET_DIR` to this checkout’s `src-tauri/target`,
   overriding any caller setting so the built and checked paths agree.
   Build output is retained in `src-tauri/target/package-mac.log`.
3. **Pre-signing static checks.** Runs `scripts/check-mac-bundle.sh` (below),
   including a byte-for-byte comparison of the bundled node with the
   authenticated source, and of the bundled MCP shim with the one just built. This comparison must run **before** re-signing,
   which changes the bundled Mach-O bytes. The source in `src-tauri/bin/`
   stays untouched and remains verifiable against the release manifest.
4. **Final signing.** Signs nested Mach-O files (including
   `Contents/MacOS/konsensus`, `Contents/MacOS/bitsov-mcp` and framework binaries), then their containing
   code bundles/frameworks, deepest first. Symlinks are not followed. Finally
   signs the outer app with `codesign --force --sign -`. The main executable
   is signed as part of the outer app. There are no bundle edits after this
   point except optional notarization stapling, followed by re-verification.
   Signing deliberately does not use `--deep`.
5. **Hard signature gate.** Requires nonempty
   `Contents/_CodeSignature/CodeResources` and runs
   `codesign --verify --deep --strict --verbose=2`. Any failure stops packaging.
   `spctl -a -vv -t exec` reports Gatekeeper's assessment; rejection is expected
   for ad-hoc signatures and is informational. Code integrity and Gatekeeper
   trust are separate checks.
6. **Inspection.** Prints `file`, `otool -L`, the sidecar's Mach-O `minos`, and
   `codesign -dvv` diagnostics.
7. **DMG.** With `--dmg`, creates a compressed image using
   `hdiutil create -volname BitSov -format UDZO`, then requires `hdiutil verify`
   to pass. The image contains a copy of the **already verified** app, a link
   to `/Applications` and the window it opens with: the app on the left, a grey
   arrow, and Applications on the right, so the app is dragged across to install
   it. The picture has no words, so nothing needs translating.
   `scripts/mac_dmg_layout.py` writes the picture (`.background/background.png`)
   and the Finder layout (`.DS_Store`) with Python's standard library only: no
   Finder, no display and nothing downloaded, so CI builds the same image.
   The layout sets icon view, so a Finder set to list or column view still
   shows the arrangement.
   There is no Tauri DMG generation before signing.
   Build, signing, signature verification and image failures are fatal.

It prints `PACKAGE: PASS (structure, source sidecar integrity and final code signature)`.
The script never opens, launches, or executes the app or the node, and binds
no port. A running app uses port 3141 and the normal application data
directory. A package build does not touch either.

Output:

- `src-tauri/target/release/bundle/macos/BitSov.app`
- `src-tauri/target/release/bundle/dmg/BitSov_<version>_aarch64.dmg` (with `--dmg`)

### Why the final signature is required

The old packaging command used `--no-sign`, inspected signatures only with
`codesign -dvv || true`, and could create the DMG before bundle checks. An
arm64 executable's linker-generated ad-hoc signature is not a signature of
its containing app. The reported artifact had no
`Contents/_CodeSignature/CodeResources`, and strict verification reported
“code has no resources but signature indicates they must be present”. A
post-signing bundle edit can also invalidate a seal; the old script enforced
neither a final seal nor its validity.

The final inside-out signing stage follows
[Apple's nested-code signing guidance](https://developer.apple.com/library/archive/technotes/tn2206/).
It runs after all Tauri modifications and replaces any stale signatures.
The DMG always comes afterward. This also replaces the earlier Tauri DMG
fallback (#120) with the same plain `hdiutil` image path on every run,
avoiding Finder automation entirely.

`python3 scripts/test-package-mac.py` exercises the real package script and
bundle checker with a real GPG release fixture and stubbed build/macOS tools.
It covers nested signing order, missing resource seals, signing and strict
verification failures, informational `spctl` rejection, image creation after
verification, optional Developer ID/notary settings, stale outputs, app-only
mode, paths with spaces, and fatal build/check/image errors. It performs no
real build, mount, app launch, or network access. Real signature/DMG evidence
requires running the package script on macOS.

### Local verification (2026-10-20)

Built on macOS 26.6.2 arm64 with Node 22.19.0 using
`bash scripts/package-mac.sh --dmg --use-existing-sidecar` after the fetch
script authenticated rc14’s signed checksum manifest. This is historical rc14
evidence, not rc25 acceptance. The unchanged source
node SHA256 was
`1b8fdecb87a308aff657a476eb92c5b100496c64076e90a45e3bee0fb2301305`.

The unsealed Tauri output reproduced the reported strict verification error.
After final signing, `Contents/_CodeSignature/CodeResources` was present and
`codesign --verify --deep --strict --verbose=2` exited 0:

```text
BitSov.app: valid on disk
BitSov.app: satisfies its Designated Requirement
```

`codesign -dvv` reported `Signature=adhoc` and `Sealed Resources version=2`.
`spctl -a -vv -t exec` rejected the app as expected. `hdiutil verify` passed
for `BitSov_0.0.1_aarch64.dmg`; a separate read-only mount confirmed the image
contains `BitSov.app`, whose strict signature verification also passed. The
image was detached afterward. Neither the app nor the node was launched.
This verifies packaging integrity; it does not establish notarization,
quarantine-launch behavior, or runtime compatibility on another Mac.

### Future Developer ID and notarization hooks

Both are off by default. No certificate or notarization credentials are
loaded by the workflow. A release operator can opt in locally or wire these
variables into a future protected release job:

```bash
BITSOV_MAC_SIGNING_IDENTITY='Developer ID Application: Example (TEAMID)' \
BITSOV_MAC_NOTARY_PROFILE='bitsov-notary' \
  bash scripts/package-mac.sh --dmg
```

- `BITSOV_MAC_SIGNING_IDENTITY`: defaults to `-` (ad-hoc). A real identity must
  already be available in an unlocked keychain. It enables hardened runtime
  and secure timestamps for app/nested code, and signs the DMG if requested.
- `BITSOV_MAC_ENTITLEMENTS`: optional app entitlements path for Developer ID
  builds; defaults to `src-tauri/Entitlements.plist`. Ad-hoc builds do not
  receive restricted entitlements. Review app and sidecar runtime needs before
  enabling a production identity; the sidecar receives no extra entitlements.
- `BITSOV_MAC_NOTARY_PROFILE`: unset/empty disables notarization. When set,
  requires a non-ad-hoc identity and a previously configured `notarytool`
  keychain profile. The script submits an app zip with `--wait`, staples the
  app, and re-verifies it before image creation. With `--dmg`, it also submits
  and staples the signed DMG. Submission/stapling failures are fatal.

`scripts/sign-mac-app.sh` does the signing for every Mac package. To sign a
package that CI built and people tested, without building it again, give it the
image and its published checksum. It runs on either architecture, so an Apple
chip Mac can sign the Intel package:

```bash
BITSOV_MAC_SIGNING_IDENTITY='Developer ID Application: Example (TEAMID)' \
BITSOV_MAC_PROVISION_PROFILE='/path/to/profile.provisionprofile' \
BITSOV_MAC_NOTARY_PROFILE='bitsov-notary' \
  bash scripts/sign-mac-app.sh --from-dmg BitSov.dmg --sha256 <checksum> \
    --work-dir signing --dmg BitSov-signed.dmg
```

It refuses a wrong checksum, an image without exactly one app, and an output
that already exists. It never changes the input. With a notary profile set,
Gatekeeper must accept the app before the image is made. Signing changes the
file, so publish the checksum it prints.

The real Developer ID/notarization path still needs credentialed release
validation; offline tests only cover its command flow. `APPLE_*` environment
variables do not opt this script into signing/notarization: Tauri runs with
`--no-sign`, and the final stage uses the explicit `BITSOV_MAC_*` settings.

## Signet beta release DMG (`--release`)

`--release` (with `--beta --dmg`) builds the DMG that goes to testers. It
refuses to build, before anything is fetched or built (exit 2), unless every
input is set and real. All values come from the environment of the person who
builds; none is in this repository.

```
BITSOV_APP_VERSION=<X.Y.Z, bumped for each drop> \
BITSOV_EXPECT_NODE_TAG=<the box tag this checkout pins> \
BITSOV_STARTER_HUB_NODE_ID=<hub mesh id, 64 hex> \
BITSOV_STARTER_HUB_ADDR=<hub ip:port> \
BITSOV_STARTER_HUB_LN_PUBKEY=<hub Lightning key, 66 hex> \
BITSOV_STARTER_HUB_LN_ADDR=<hub host:port> \
VITE_STARTER_BALANCE=1 VITE_STARTER_AUTO=1 VITE_BETA_SPEND_LIMITS=1 \
VITE_BETA_FUNDING_CAP_SATS=<sats per box> \
BITSOV_MAC_SIGNING_IDENTITY=<identity> BITSOV_MAC_PROVISION_PROFILE=<path> \
BITSOV_MAC_NOTARY_PROFILE=<profile> \
bash scripts/package-mac.sh --beta --dmg --release
```

Refused inputs (`scripts/release-mac.py inputs`):

- a missing hub value; a hub id or Lightning key of the wrong shape;
- a hub address that no tester's Mac can reach: documentation and benchmark
  ranges (the CI placeholders among them), loopback, unspecified, link-local,
  multicast, reserved, and `.invalid`, `.test`, `.example`, `.localhost` and
  `example.*` names. An IPv4 address written as IPv6 (mapped `::ffff:`, NAT64
  `64:ff9b::`, 6to4 `2002::`) is judged as that IPv4 address. A private
  address or `.local` name passes only with `BITSOV_HUB_PRIVATE_OK=1`, for a
  hub on the testers' own network; none of the above ever does;
- the starter balance, its auto step or the beta spend limits not exactly `1`;
- a funding ceiling that is not a whole number of sats from 1 to 50000 (the owner's ceiling per box), written as the app reads it: ASCII digits, no leading zero, nothing around them;
- `BITSOV_EXPECT_NODE_TAG` missing or not the tag `scripts/fetch-node-sidecar.sh` pins;
- `BITSOV_APP_VERSION` missing, not `X.Y.Z`, or still the repository's version;
- uncommitted changes in the checkout.

After the build and the bundle checks, and before signing or imaging
(`release-mac.py inspect`, exit 1 on any miss): the app binary carries the
four hub values, the frontend's `build-flags.json` (written by
`vite.config.ts` for a release build only) shows the flags asked for, and the
bundled box is the pinned build of the expected tag (by its pinned sha256; the
box is never run). The app version is a build input, and the check reads it
back: the built app's `Info.plist` (`CFBundleShortVersionString`,
`CFBundleVersion`), the DMG name and the version the app shows (Copy
versions) must all be `BITSOV_APP_VERSION`.

A release is always signed by the same Developer ID team: macOS may stop an
update signed by anyone else from reading the app's own keychain entry, and
then the box cannot start. So `--release` refuses an ad-hoc or missing
`BITSOV_MAC_SIGNING_IDENTITY` before anything is built, and needs
`BITSOV_MAC_EXPECT_TEAM` (the 10-character team). After signing,
`release-mac.py team` checks the team of the finished app, of every Mach-O
inside it and of the DMG against it, and names only what differs, by its place
in the app, without printing either team. The manifest records the team only as `signing_team_sha256`.
Give the last release's manifest as `BITSOV_PREVIOUS_MANIFEST` and the build is
refused unless its app version is higher and its signing team the same.

After signing, `release-mac.py image` mounts the finished DMG read-only (not
shown in Finder) and requires its top level to be exactly the app, a link to
exactly `/Applications`, `.background/background.png` and a `.DS_Store` that
opens in icon view, places the two icons and shows the picture. The one thing macOS adds by
itself is allowed: `.fseventsd`, which a volume gets once it was mounted
writable (a freshly made image has none; one converted to read-write, mounted
and back has it). It must be a real folder of plain, non-executable files with
the names macOS gives them (`fseventsd-uuid` and 16-digit hex ids); a link, a
subfolder, an executable or another name in it fails. `.Trashes`,
`.Spotlight-V100` and any other name were not seen on such a volume and fail.
Anything more or other fails the release before the manifest is written.
An attach that fails is a failed check. The check reads `.background` and
`.DS_Store` only as what they are: a link there fails, and nothing is read
through it. Ctrl-C, a stop or a closed terminal (INT, TERM, HUP) during the
check, the attach itself included, waits for the attach, detaches and then
ends the run. A closed terminal sends HUP to the whole job: the package
script also traps it, and runs its cleanup only after the check has detached.
The check mounts out of Finder's sight at its own `image-check-*` folder in
the target folder, not under `/Volumes`. If even a forced detach fails, it
names that folder and the `hdiutil detach -force` line that ejects it, and
fails; the next `--dmg` build is refused while that mount stands.

The Mac Package job runs these checks on real `hdiutil` images; the layout
tests in `scripts/test-package-mac.py` mount real images there and run
`release-mac.py image` on them. Linux runs them on a copied folder.

### The DMG, with or without `--release`

These apply to every `--dmg` build, not only a release:

- The DMG is built, signed and checked in a private staging folder under the
  target folder. Only after every check do the manifest (release only) and
  the DMG move to their final names, as the last step. A failure or a signal
  at any point before that leaves neither behind.
- At the start, the dmg folder keeps earlier DMGs under another name (and
  their manifests); this build's own name and every other stale file there
  are removed. The local Intel build lists only its own DMG in `SHA256SUMS`.
- A volume named `BitSov` that is already mounted is refused before anything
  is built.
- If the target folder, or any folder between it and the dmg folder, is a
  link, the build is refused before anything is built or cleaned.
- The picture and layout are never written through a link.
- The log names the DMG by its file name only.

A release log never names the signing identity or team: the signing output
is copied through `release-mac.py redact`, and the closing `codesign -dvv` is
left out. Lines that only name the signer (`Authority=`, `TeamIdentifier=`,
`origin=`) are dropped; in any other line the identity becomes
`[signing identity]` and its team `[team]`, so a failed signing still says why.

Beside the DMG, `BitSov_<version>_<arch>.dmg.manifest.txt` lists the DMG
sha256, arch, app commit and version, box tag and sha256, network, the hub id
(first 12 characters), the flags, whether it was notarized (what
`xcrun stapler validate` finds on both the DMG and the app, not whether a
notary profile was set), and the date. It
holds no address, key, path or name. Without `--release` nothing changes: the
CI nightly's `--beta` build with no hub still builds with the starter balance off.

## Bundle checks

`scripts/check-mac-bundle.sh --arch arm64|x86_64 [--app PATH] [--sidecar PATH] [--dist PATH]`
runs on the **pre-signing** app and reads files only. Re-signing the sidecar
changes its bytes, so use `codesign --verify --deep --strict` on the final app
instead of rerunning the source-byte comparison. A failed bundle check means
exit 1 and `MAC BUNDLE CHECK: FAIL`. Missing, empty or unsupported `--arch`
means exit 2 before bundle inspection.

| Check | Why |
|---|---|
| `Contents/MacOS/bitsov-app` and `Contents/MacOS/konsensus` are executable | The app and the bundled node exist |
| Both executables are thin Mach-O files of the selected architecture | Wrong-architecture and universal binaries are refused |
| `cmp` of the bundled `konsensus` against the verified sidecar | The output must contain the exact bytes accepted by the pre-bundle release check |
| `Contents/Resources/icon.icns` is non-empty | Icon packaging (spike blocker) |
| `Info.plist` lints (`plutil -lint`, or `plistlib` off macOS) | Well-formed bundle |
| `LSMinimumSystemVersion` is `11.0` | Matches the sidecar's Mach-O minimum |
| No `*.sb` anywhere in the bundle | The sandbox profile is passed to `sandbox-exec` as an argument, never shipped as a file (plan §4) |
| Release `dist/` has `index.html` and no `assistant.html` / `assistant-*` | Release excludes the assistant page |
| No `assistant.html` file anywhere in the bundle | Same |
| App binary contains none of the markers below | Release excludes the page and the fixture |

Binary markers:

| Marker | Source |
|---|---|
| `assets/assistant-` | Asset key of the page's Vite chunk. Tauri stores asset keys uncompressed. |
| `script-src 'self'; style-src 'self'; img-src 'none'` | The CSP in `assistant.html`. It is only found if the page was embedded uncompressed. Tauri brotli-compresses asset bodies, so the `dist/` check is the main gate for the page. |
| `Positive controls are answerable from a fresh read` | The `rule` field of `jarvis/fixtures/questions.json` |
| `first_channel_local_msat` | A question key in the fixture. The fixture is embedded only by `include_str!` in `sit_mock.rs`, uncompressed. |

`/assistant.html` is **not** a marker. `main.rs` compiles that navigation
literal into every build.

`scripts/test-check-mac-bundle.sh` tests the checker on fake bundle trees.
It uses no network and builds nothing. It has 20 cases: the good tree passes,
and each of these fails: missing or mismatched sidecar, missing verified
sidecar, missing or non-executable app, missing icon, malformed plist,
10.13 minimum, a `*.sb` file, the assistant page or chunk in dist, missing
dist, a loose `assistant.html`, and each of the four binary markers. Omitting
`--arch` is refused even with an otherwise valid bundle and explicit paths.
`scripts/test-package-mac-arch.py` also covers the implicit ARM build's
arguments, fixed target root, bundle and image paths, and native checks with
both fetched and existing sidecars, including a conflicting caller target root.
Authority Check runs it on Linux, together with `shellcheck` on the three
scripts. Mac Package runs it on macOS.

## Deviation: release excludes the assistant page

Plan §3 proposed shipping the sealed assistant window in the release package
(`v2`). This package does **not** do that. The three release gates keep the
release behavior main intended for them:

| Gate | Release behavior (unchanged) |
|---|---|
| `vite.config.ts` `assistantIncluded` | false under a Tauri release build (fixed here, see below) |
| `src-tauri/build.rs` capabilities | `PROFILE=release` compiles `capabilities/default.json` only |
| `assistant_dev_enabled` | debug build with `BITSOV_ASSISTANT=1` only |

**Fix to the Vite gate.** The first local package build of this branch failed
`check-mac-bundle.sh`. The release `dist/` had `assistant.html`,
`assets/assistant-*.js`, and `assets/assistant-*.css`, and the app binary
carried the `/assets/assistant-*` asset keys. Main's gate was
`TAURI_ENV_DEBUG !== 'false'`. Tauri CLI 2.11.4
(`crates/tauri-cli/src/helpers/mod.rs`, `command_env`) sets
`TAURI_ENV_DEBUG=true` only for debug builds and never sets it to `false`, so
the gate never excluded the page. It now reads: under Tauri
(`TAURI_ENV_PLATFORM` set, which every CLI hook gets), include the page only
when `TAURI_ENV_DEBUG === 'true'`. Outside Tauri (plain `npm run build`),
include it. `tests/vite-release-gate.test.tsx` covers the four cases. The
capability gate and the window gate were already correct; the page was dead
weight in the binary, not a reachable window.

The bundle checks above enforce this on every package build. The 50-question
fixture (`jarvis/fixtures/questions.json`) is test data only and never ships.
Shipping the assistant window needs a separate ticket that changes all three
gates together and removes the matching checks.

## Minimum macOS version

`tauri.conf.json` sets `bundle.macOS.minimumSystemVersion` to `"11.0"`, so
`Info.plist` has `LSMinimumSystemVersion` 11.0. Before this, the Tauri default
was 10.13, while the rc7 arm64 sidecar's Mach-O minimum is 11.0 (spike,
2026-09-14). JSON has no comments, so this note is the record.
`package-mac.sh` prints the sidecar `minos`. 11.0 is the build floor, not a
tested support claim. Recheck the rc25 sidecar minos in CI using its published signed assets; the historical rc7 inspection is not rc25 binary evidence. No macOS version has runtime evidence yet.

## CI artifact

`.github/workflows/mac-package.yml` ("Mac Package") does not run on every
push to `main`. The ad-hoc signed app
bundle runs nightly (05:00 UTC, default branch), on `v*` tags, on
`workflow_dispatch`, and on a pull request when `full-ci` is added. The
label sticks: later pushes to that PR build again. Adding or removing any
other label (for example `merge-ready`) does not start a build. There is no iOS simulator
job; an iOS bundle would use these same triggers. The separate
[Windows and Android previews](../README.md#preview-builds) use relevant
pull requests and manual runs, with three-day artifacts. They remain
unsupported previews. These packaging jobs are not required checks.

- Runner: `macos-15` (arm64). GitHub stopped accepting `macos-14` jobs in
  November 2026. Toolchain: Node 22 and stable Rust. Permissions:
  `contents: read` only. It uses `github.token` read-only for `gh release download`.
- Fetches the pinned sidecar and explicitly re-verifies all sidecars before
  `scripts/package-mac.sh --dmg --use-existing-sidecar`. The offline checker
  unit tests run on Linux. The
  package script and Tauri hook re-check the sidecars too.
  The package script compares the bundled node to the source before signing.
  Before zipping, CI requires the resource seal and repeats strict signature
  verification on the finished app.
- Uploads the artifact `bitsov-unsigned-macos-arm64-<sha>`:
  `BitSov-unsigned-macos-arm64.app.zip` (`ditto -c -k --keepParent`) and the
  `.dmg`. The artifact is kept for 7 days.
- Download it from the run's **Summary → Artifacts** page, or with
  `gh run download <run-id> -n bitsov-unsigned-macos-arm64-<sha>`.

The artifact names retain `unsigned` for compatibility; their contents are
ad-hoc signed. No Developer ID secrets, notarization, or `gh release` are
used. A `v*` tag runs the workflow; it still does not publish a GitHub
Release. Mac Package is **not a merge gate**. Like the `sidecar` job, it
depends on network access and on the genome's published release. Keep it out
of branch protection.

Follow [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) for G1 verification evidence
and the remaining release requirements.

## Install the ad-hoc app (internal testers)

1. Unzip `BitSov-unsigned-macos-arm64.app.zip`, or open the `.dmg`. Drag
   `BitSov.app` to `/Applications`.
2. The app is not notarized and Gatekeeper may block it. Depending on macOS
   policy/version, an override may be available:
   - Right-click (Control-click) `BitSov.app` → **Open** → **Open**.
   - Try to open it once. Then go to **System Settings → Privacy & Security**,
     find the "BitSov was blocked" message, choose **Open Anyway**, and
     confirm.
3. **Alternative (manual, advanced).** Remove the quarantine attribute that
   the download added:

   ```bash
   xattr -dr com.apple.quarantine /Applications/BitSov.app
   ```

   This skips the Gatekeeper prompt for this copy only. Use it only for a
   build you got from this repository's CI or built yourself.

The app starts a local node on port 3141 and uses the normal application data
directory. Do not run it next to another BitSov app instance.

## Intel Mac tester install (not ready yet)

> **Installation remains on hold.** The local remote-only build path above
> produces private operator artifacts, not a tester handoff. No successful
> native build or physical Intel acceptance is established by these instructions.

Use the [local Intel archive path](#local-intel-remote-only-archive-build) for
packaging. Do not substitute an ARM artifact, the ordinary product app, or the
separate `--beta` profile. A handoff needs the exact reviewed source SHA,
verified `SHA256SUMS`, matching remote test identifier/product, and both plist
and Mach-O minimum-OS evidence for the intended machine.

The initial build host has Intel i7 hardware, macOS 13.7.8, Apple T1 and Command
Line Tools only. The intended host toolchain is Homebrew Rust 1.99.1 and Node
22.17.1. These are build inputs, not evidence of a completed build or a supported
minimum OS. T1 does not provide the T2/Secure Enclave pairing path. Building a
package does not authorize pairing, installation or a fallback store on that
host; protected-storage support remains a separate prerequisite.

After an approved handoff on supported hardware, follow the
[signet pairing instructions](../README.md#pair-with-your-own-signet-node) with
the designated signet node and its owner-approved spending limit. First launch,
pair/quit/reopen, messaging and separately authorized signet payments still
need physical acceptance. An ad-hoc signature is not notarization or independent
proof of provenance. Stop on an unexplained integrity or storage failure.

## HUMAN

These remain release-operator responsibilities; the default CI does not enable
the optional Developer ID/notarization hooks.

| Step | What remains human |
|---|---|
| Developer ID signing | Provision the certificate/keychain and opt into `BITSOV_MAC_SIGNING_IDENTITY`; validate the signed app and sidecar. |
| Hardened runtime and entitlements | Choose and review the entitlements that the app and the sidecar need under the hardened runtime. Examples: network client/server for the node, and `sandbox-exec` child launch. |
| Notarization | Configure the team’s `notarytool` profile and opt into `BITSOV_MAC_NOTARY_PROFILE`; validate tickets on the `.app` / `.dmg`. |
| Gatekeeper on a clean machine | `spctl -a -vv` and a first launch on a machine that has never seen the app, with no existing node or wallet |
| Publishing | No release, tag, website download, or release metadata until a signed and notarized build exists. `/bitsov/app` stays a waitlist. |
| PR #13 | `factory/mac-package-spike` stays open. A human decides whether to close it. |
| Pin | `v0.3.0-rc25`; fetch and verify signed checksums before packaging. |

Set `BITSOV_MAC_PROVISION_PROFILE` to the Developer ID provisioning profile
authorized for the app and its private Keychain group. Packaging validates its
team, signing certificate, application identity, groups, distribution scope, and
expiry, and embeds it before final signing.
Signed packages derive their private Keychain access group from the signing team
and bundle identifier. Pairing identities and device-key blobs require owner
presence and stay on this device. The first read migrates older storage only
after a protected readback succeeds; an authentication or migration error stops
access. The running app checks its application-identifier entitlement before
selecting storage. Ad-hoc builds keep the existing Secure-Enclave-sealed client
identity and enclave-wrapped device-key file; no plaintext fallback is allowed.
Only an entitled build migrates those files, retaining the same identity.
Keep the signing team and bundle identifier stable across releases: changing
either can make previously migrated Keychain identities inaccessible.

The Mac package workflow invokes the built executable with
`--keychain-smoke-test` before archiving. This exits before Tauri or any window
starts. It creates and reloads a throwaway client identity through the production
storage selector: an enclave-sealed file for ad-hoc apps, or the user-presence
data-protection Keychain for entitled apps. It prints the path and add/read/delete
results and removes the exact temporary identity. Authentication UI is disabled;
an entitled protected read that requires a prompt fails instead of opening one.
Status polling uses only the public record and file metadata. Protected device
material is read only for signing, on a blocking worker, with one authentication
context shared by the read, migration readback, and enclave signature.

Headless hardware tests can opt into `native-test-keys` in debug macOS builds.
The feature is rejected for release and iOS builds; ordinary builds reject the
prompt-free creation policy. Run the library tests with
`cargo test --lib --features dev-node,local-owner-ceremony,native-test-keys`.

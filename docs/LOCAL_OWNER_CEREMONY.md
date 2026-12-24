# Local owner ceremony (on in the Mac package)

**Signed pin:** rc19.2 is published, and all five binary pins come from its
verified signed `SHA256SUMS`. Fetch and pre-bundle verification enforce those pins.
Runtime, packaging and hardware acceptance remain separate gates.
See [rc19.2 release gates](NODE_RC19_2_UPGRADE.md).

The bundled `v0.3.0-rc19.2` node (`04fe65e03aad949ade90c10c8e8ccf36daf2b0f6`) contains #237, so
`BUNDLED_NODE_SUPPORTS_LOCAL_OWNER` is true. `local-owner-ceremony` remains a
non-default Cargo feature, but `scripts/package-mac.sh` builds every profile with a
bundled node with it. In such a build the ceremony runs by default on macOS: a
first-time owner never sets a variable in a terminal. Only an explicit
`BITSOV_LOCAL_OWNER_CEREMONY=0` (or `off`/`false`/`no`) keeps the older first-run
`init` path, for development. External and remote nodes cannot use the ceremony.
Builds without the feature (plain `tauri dev`, Linux, Windows) are unchanged.

**Macs without Touch ID.** Touch ID is checked before the setup starts, never
after the recovery phrase is shown. A node still waiting for its identity on a
Mac without usable Touch ID (no sensor, none enrolled) starts with
`--password-fd 0` but without `--local-owner-device`, so the node does not ask
for a device. The setup is the same (phrase on screen, three words back,
password in Keychain) and finalize sends no device. The owner screen says before
anything is created that this Mac cannot approve spending; the app keeps that
note after setup. A committed identity starts with the device flag as before.
If Touch ID goes away after a device-enrolling node started, "Create identity"
refuses before any phrase exists and names the way on.

**Restore with the setup on.** The owner screen also offers "Restore an existing
identity". The phrase goes once to the node's first-run restore route, which
keeps it under the same Keychain password; the app then restarts its own child
and checks the identity. A restore enrolls no device, so the app says that this
Mac cannot approve spending yet. Refusals never repeat the node's text.

**Trust disclosure in setup (`VITE_TRUST_IN_SETUP`, on only in test-network
builds).** By default, finishing local owner setup still shows the separate
local-trust page (Gate G6) before the wallet opens. A build for a test network
(`BITSOV_BUILD_NETWORK=signet` or `regtest`, see docs/STARTER-BALANCE.md,
"Onboarding flags and the build network") shows that same local-trust disclosure inside the
Mac owner setup on the backup-confirmation step, so pressing "Confirm backup
with Touch ID" also acknowledges Gate G6 once the new identity has settled.
This saves one decision on the first run. Turning it on is an owner decision
because it changes how Gate G6 is acknowledged. It applies only to creating a
new identity on a Mac with Touch ID; restore, Macs without Touch ID, remote
nodes, phones, sample mode, and any failed save fall back to the separate trust
page.

Fresh local directories use the encrypted two-phase flow. Retained plaintext
identities use ordinary startup, bypassing Keychain password lookup, so marker
repair and then price-floor consent remain reachable. They never receive a new
password or first-device enrollment on upgrade. Encrypted ceremony installs
continue to use the existing Keychain item on restart. See
[rc7 → rc9 upgrade checks](NODE_RC9_UPGRADE.md) and
[current rc19.2 changes and compatibility gaps](NODE_RC19_2_UPGRADE.md).

Implementation plan:
1. Add a native, narrowly scoped Keychain adapter and descriptor-only launch.
   Store 32 random bytes (base64) before spawning; never replace a missing password
   for an existing installation. No password in arguments, environment or files.
2. Add host-only two-phase API commands, serialized across create/cancel/finalize.
   Retain public ceremony metadata, not the phrase; sign the pending identity's
   registration tuple with the existing Secure Enclave code. Save the public key
   record before finalize so a lost response can be reconciled after relaunch.
3. Add a dedicated phrase/backup screen. Clear phrase references and DOM before
   asking for words; clear words on submit/cancel/unmount. No clipboard or storage.
4. Mock node responses and exercise one-time display, cancel failures, orphaned
   pending state, refusals, uncertain finalize and the default-off boundary. Run
   TypeScript, Vitest and Rust tests with only externalBin removed from bundle
   configuration; review and commit locally.

Recovery rules: a lost create response is cancelled using the same-client
`pending/current` alias. Cancellation never claims success without a node reply.
After a lost finalize response, reconcile by explicit restart of the owned child
and live identity/device binding, never by resubmitting finalize automatically.
Partial commits remain node refusals and use the existing explicit repair screen.
The app never deletes a Keychain password on cancel or invents missing authority.

Security limits: first-run local trust is the root of enrollment, and the node
cannot attest Enclave hardware. Unsigned development builds do not provide a
strong application Keychain ACL. Rust-owned secret buffers are zeroized; WebView
strings/IPC copies are cleared and released but cannot be reliably zeroized by
JavaScript. The phrase remains visible to screenshots/accessibility while shown.

Development activation uses a node binary built with #237 and a fresh private
`BITSOV_DEV_DATA_DIR`, following [the dev-sidecar setup](DEV_NODE_FROM_MAIN.md):
`BITSOV_LOCAL_OWNER_CEREMONY=1`, Cargo features `dev-node,local-owner-ceremony`, and
`src-tauri/tauri.dev-node.conf.json`. The normal dev launcher supplies only
`dev-node`; it does not turn on this ceremony. Enabling the runtime variable alone
has no effect. The bundled rc19.2 path needs only `local-owner-ceremony` and the runtime opt-in;
`dev-node` is only for an unverified development override.

The node determines emptiness and authority. Encrypted ceremony installations with no
matching Keychain item stop with an explanation, never a replacement password.
Cancel does not delete that item. Orphan recovery uses `pending/current`; a screen
that received its handle cancels that specific ceremony, preventing a late reply
from cancelling a newer screen's attempt. Failed backup checks can be cancelled
and restarted with a fresh phrase. Unknown finalize outcomes are never replayed.
The public attempt receipt and device record are synced before submission.
A startup missing device enrollment shows a persistent console-recovery warning
while retaining the node's actual read/receive access.

Validation covers mocked loopback responses, UI lifecycle and cleanup, refusal
codes, orphan/lost responses, scope-safe cancellation, unchanged default arguments,
Keychain adapter failures and missing-item preservation, and pipe EOF delivery.
Real signed-bundle Keychain ACL and interactive Touch ID lifecycle remain release
acceptance checks; automated tests do not claim to prove those OS protections.

Owner startup persists the Keychain password **before** atomically writing a
bootstrap-only `konsensus.toml`, then passes the password through stdin. Node
#237 has no config-only CLI. The app therefore mirrors
`NodeConfig::default_for_tier(Full)` from `cli/owner.rs::prepare_start`: it writes
the required sections, absolute identity/storage/backup/audit paths, full-tier
network and LDK settings, fresh Esplora primary/fallback providers, and payment
verification. Remaining values use the node's matching serde defaults. No identity,
marker or database is created. Keep these defaults aligned when updating the pin.
Existing config is never overwritten, and a nonempty directory missing config is
refused. Finalize's node-owned alignment changes the mnemonic path to `.enc`.

`local_owner::config_tests::bootstrap_config_matches_node_init` guards this mirror
against the node binary itself. It shares discovery with the real lifecycle test
below, runs `init --tier full --non-interactive --network <signet|bitcoin> --dir <scratch>`
for each explicit network, and compares parsed TOML with
`write_bootstrap_config_for_network`. Product first-run also passes `--network signet`
so a later node-default change cannot silently retarget the wallet. Both scratch
directories are removed afterward; init's disposable mnemonic and stdout/stderr
never enter test logs.
The test explicitly lists every permitted difference: absolute scratch roots,
`mnemonic.txt` versus the owner's `identity/mnemonic.txt`, and the exact serde
defaults intentionally omitted by the app (including the empty identity
passphrase). It checks path suffixes and omitted default values before normalizing;
unknown fields and changed values fail. Older pins may omit listed defaults too.

One value differs from `init` on purpose: on signet the app writes
`admission_mode = "price_open"`, so a new box can be reached by anyone who holds
its card and pays its first-contact price, with no contact list on both sides.
The node's own default is `whitelist`, and a mainnet config keeps it by leaving
the key out. The guard checks both and fails on any other value. The node
refuses to start in this mode unless `[payment_gate] verify_lightning_settlement`
is on, which the same config writes.

The app also writes `[calls] max_renewed_call_minutes = 60` (the node's own default is
120): one call ends after 60 minutes in all, however often it is made longer. Only for a
bundled box of v0.3.0-rc27 or later, as an older one refuses the unknown key and does not
start. A signet box set up before gets the one line in its `[calls]` at its next start;
a value that is there, a `max_call_minutes` above 60 and a mainnet config are never changed.
An app from before this change bundles an older box: do not go back to one on the same folder.
The rc9 `lightning.lsps2_service` block (node #233) is intentionally omitted from
bootstrap because the node supplies it through serde defaults. The guard checks
`enabled = false` and every tariff/resource default individually; it does not
ignore the section, so changed values and additional fields still fail. Since rc11, the node
also inherits `cookie_mode = "adaptive"`, the twelve reviewed `[dos_edge]`
limits, and empty `[node]` / `[tower.clients]`; these are explicitly listed in
the guard. The rc12 source review found no new config fields or serialized init
defaults. The existing writer retains setup port 8080 and channel/total caps of
1,000,000/2,000,000 sats. rc19.2's signed manifest and binary pins are verified;
retain the strict guard without new allowances. Config
compatibility must still be checked against the verified rc19.2 binary in CI.
The optional Lightning delay remains omitted in the app bootstrap config. The rc12 policy introduced 2016
blocks at home-profile startup (`--local-owner-device` or
`--remote-unlock`, embedded LDK, service disabled), with a 288-block floor for
explicit values. Ordinary starts retain 144; existing channels are unchanged.
The list permits two reviewed sets of inherited web defaults: rc7's 50 msat
content/page price and 4 MiB page limit, and the owner node's 1000 msat and 256 KiB.
Other values or mixtures fail; neither set is written by the app.

The **Sidecar** job fetches and re-verifies the signed pin in
`scripts/fetch-node-sidecar.sh`, then runs this exact test with
`BITSOV_OWNER_TEST_BINARY` pointing to that verified binary and the ceremony/dev
features enabled. This runs on every PR and main push, so every bundled pin
change is covered; the explicit path prevents an absent binary from skipping CI.
The job also runs the real create/finalize/restart lifecycle against the same
verified rc19.2 binary, before the live-network CS-1 smoke. The existing Sidecar job remains outside required merge checks because it
depends on release downloads; inspect its config-drift step before promoting a
pin. Review any failure against the new node defaults and update the writer or
the explicit intentional-difference list rather than broadly ignoring sections.

To run only the guard locally against a particular binary:

```sh
BITSOV_OWNER_TEST_BINARY=/absolute/path/to/konsensus \
TAURI_CONFIG='{"bundle":{"externalBin":[]}}' \
cargo test --manifest-path src-tauri/Cargo.toml --features dev-node,local-owner-ceremony \
  --bin bitsov-app local_owner::config_tests::bootstrap_config_matches_node_init -- --exact --nocapture
```

Contract §5 A is exercised in a host subprocess with a separate HTTP/descriptor
fixture process. It captures node stdout/stderr and host stdout/stderr, exercises
host create/finalize and durable receipts, and scans every generated regular file.
The forbidden set contains the password (byte substring) and **every** phrase word
(alphabetic tokens, so `act` inside `active` is not a leak). A scanner control
checks each canary, and synthetic secret-bearing diagnostics exercise the host's
owner-mode log suppression. Failures never dump captured secret-bearing output.

An additional real-node subprocess test discovers
`../pa-ownerB/{target-review-node,target}/debug/konsensus`, or uses an explicit
`BITSOV_OWNER_TEST_BINARY`. It skips with a diagnostic only when no binary was
configured or found; an explicit missing/broken binary fails. It uses the app's
bootstrap config, descriptor handoff, pairing, create and finalize code; verifies
`.enc` alignment and the marker; restarts with `--local-owner-device`; then checks
the live identity and enabled device listing. It scans the same surfaces for the
password and complete random phrase before finalize and after restart. Individual
random words can coincide with public config/log tokens such as `network` or
`true`; strict every-word coverage belongs to the deterministic host fixture.
Only the live restart substitutes mock chain
and wallet backends and an ephemeral P2P port to avoid external services. Its
software P-256 enrollment proof does not test Touch ID or Keychain ACLs.

Run with the ceremony and development features on, preserving the app identifier
and capabilities and overriding only the sidecar bundle list:

```sh
npx tsc --noEmit
npm test
scripts/authority-check.sh
TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo test --manifest-path src-tauri/Cargo.toml --features dev-node,local-owner-ceremony
```

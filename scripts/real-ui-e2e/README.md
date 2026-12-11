# Real-window regtest

`scripts/ui-e2e-real-regtest.sh /absolute/path/to/genome-with-PR106`
combines the real WKWebView driver from `scripts/ui-e2e-two-node.sh` with the
Bitcoin Core, Esplora electrs and routing-only LDK fixture from genome PR #106.
Set `BITCOIND_EXE` and `ELECTRS_EXE` to existing cached executables. Rust, npm,
and the Tauri CLI dependencies must already exist; downloads are disabled.
The genome integration must contain both main `a97ab0e` (or a descendant)
and PR #106. The runner checks ancestry before building: the cached PR branch
alone can predate the required main even when its own latest commit is newer.

The app starts its own production konsensus node A through `dev-node`. A and B
use real LDK and Esplora on regtest. C is the harness's LSPS2-enabled private
channel router. There is no A–B channel. Fresh coinbase funds only the disposable
regtest wallets. A–C and C–B each have 1,000,000-sat capacity; a 50,000,000-msat
payment supplies reply liquidity before measured UI actions.

The fixture is included only in a disposable archive of the specified genome
commit. The original checkout is not edited. The Tauri app source remains at
its checked-out revision. A separate bundle identifier keeps test UI caches
separate from the normal app. Node data, fixture files, generated Swift cache,
and that identifier's UI caches are removed on exit. Pre-existing shared Cargo
and executable caches are retained; never delete another run's cache.

The harness never uses 127.0.0.1:3141 or 1420, so a pilot node on 3141 keeps
running untouched. The debug `dev-node` app build is pointed at node A's
ephemeral API port with `BITSOV_DEV_API_BASE` (loopback `http://127.0.0.1:<port>`
only; release builds ignore it and always use 3141), and Vite moves with
`BITSOV_VITE_PORT` plus a matching `devUrl` in a private `--config`. Every other
listener also uses an ephemeral 127.0.0.1 port. Cargo builds go to private
directories inside the run dir (`CARGO_TARGET_DIR` / `APP_CARGO_TARGET_DIR`
override that to share a cache on purpose). The harness never stops a process
it did not start. Seatbelt accepts `localhost`, which includes local LAN
addresses; explicit configuration and sampled socket checks constrain and
observe the actual nodes. The checks cannot prove absence of short-lived
connections between samples.

The UI scenario checks first-contact quote and owner CLI consent, real paid
delivery, a listed peer's paid reply, a fee-cap refusal, Body counters,
readiness, payment preimages and msat-exact channel reconciliation. B's owner
sends the reply via its real API; A receives it in the real window. To exercise
the UI's fixed 5,000-msat routing ceiling, C temporarily advertises a
6,000-msat fee. The fixture confirms that fee in B's invoice route hint before
the UI attempts payment, then restores C's 1,000-msat fee.

Steps 11-15 cover the EUT-3 beats: My front door publish with its share QR
(the rendered SVG path must equal the app encoder's output for the link);
Discover reading B's card, its QR, local-address consent and Knock; a PNG B
sends that A saves from the window (with `BITSOV_UI_E2E=1` the dev build writes
Save to `BITSOV_UI_E2E_SAVE_DIR` instead of opening the native dialog; release
builds always open the dialog); a call offer B places through its API that
rings A's window and that A declines (a paid hangup, no microphone needed);
and Pay -> Direct (keysend) 21 sats. Keysend has no route hints and cannot cross
the private C-B channel, so step 15 first opens a direct A-B channel. Each step
reconciles channel balances against the settled payment records to the msat.

Evidence goes to a private `/tmp/real-ui-e2e-evidence.*` directory. The driver
serializes the real window DOM, and the harness attempts native captures of
windows belonging to its own app descendants. It never captures the desktop.
Native screenshot failure is reported, not silently treated as success.
Evidence is scanned with the run's exact known credentials and the existing
media-aware scanner. Native image pixels are not OCR-scanned; only the test
app window is captured, using disposable identities.

## Phone mode (`REAL_UI_PHONE=1`, off by default)

For a phone app (a debug `regtest-test` build in the iOS Simulator) instead of
the Mac window. With the exact value `1`, node A starts on its own, exactly as
B does: no Mac app, no window driver, no window captures. A gets one extra
listener, `[remote_access]` on its own ephemeral `127.0.0.1` port with
`mdns = false`. A loopback listener advertises only itself, so the ticket names
exactly that port. The run refuses 3141, 3242 and 1420 for every port it picks.

After the channels are set up, `konsensus pair-ticket --ttl 30m` cuts one
enrollment ticket. It is written at `0600` to `phone-pair-ticket` in the
private run directory, never to evidence, and never through the command log
(which records output). The runner logs the path, then keeps the network up
until `phone-done` appears in the run directory, or `REAL_UI_PHONE_MINUTES`
(default 30, at most 120) pass. While it holds, it checks the node socket
guard on every pass and stops on a violation, and sends the fixture a read-only
`snapshot` every 10 minutes so the fixture never reaches its own idle limit. Node A runs with `--owner-control`, so a spend grant needs the phrase A prints
on its own terminal, which is this runner's. During the hold, the operator asks
for it by writing one line `<op> <sats> <for>` (for example `op123 20 10m`) to
`phone-grant` in the run directory, as a `0600` file of the same user. The
runner then issues the grant itself through `konsensus grant`, once per run, at
most 50 sats and 24 h, deletes the file, and logs "grant issued by the test
runner on A's console, on a run-dir request (same uid)" with the op (never the phrase).
`phone-after.json` records it as `spend_grant` with `grant_source:
"runner-file"`.

**This bypasses the human-at-console step, and it is for regtest only.** Any
process of the same user can write that file, so such a grant is the runner's,
not an owner's approval, and a run that uses it must never be reported as
owner-approved. A malformed, second, linked or
non-`0600` request is refused, logged and deleted; a file of another user or a
run directory that is not `0700` stops the run. It records A's payments and the channel
capacities in `phone-after.json`; deciding whether the phone's message counts is
the run plan's job, not this script's. Exit 0 means `phone-done` was created; 2
means it timed out.

The phone steps and the simulator's socket watch are not part of this script.
The iOS Simulator shares this Mac's loopback, so a phone run also needs the
socket watch and stop rule from its run plan.

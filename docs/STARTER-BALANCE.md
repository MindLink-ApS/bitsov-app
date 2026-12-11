# Signet starter balance

The wallet's “Get your starter balance” entry is disabled by default. A build
for a test network enables both the renderer and host: set
`BITSOV_BUILD_NETWORK=signet` (or `regtest`) in the parent process environment
(for example, `BITSOV_BUILD_NETWORK=signet npm run tauri -- build`). That also
turns on the other onboarding flags; see "Onboarding flags and the build
network" below. It appears only when the
node reports `network: "signet"`, advertises `starter_channel_request_v1`, and
the authenticated starter GET returns `hub_configured: true`. Mainnet and
unknown networks remain hidden. Opening the entry shows a dedicated screen
with one request action; Back returns to the wallet.

Requires node main `aebaa5f9` (#373), following
`docs/design/N-M7A-STARTER-REQUEST.md` (Hub discovery and no-approval ruling)
and `docs/ops/starter-hub.md` in BitSov-bitsov. Before a request, GET returns
200 `not_requested`; a 404 is not an empty state. The optional hub alias is
display text only. No node config, funding amount or fee is chosen by the app.

The host uses the paired receive session to POST only `{request_id}`. There
is no owner approval or spend-window action. The renderer saves a UUIDv4 in
device storage, keyed by node identity, before sending it. Replays after a
timeout or app restart use that UUID. Storage failure prevents dispatch.
Keep device storage intact while a request is unresolved.

The app polls every five seconds while the wallet is mounted. Node-scheduled
retries preserve the original request lineage; delivery exhaustion offers
same-ID replay. Only a terminal refusal offers an explicit fresh request.
An older terminal response cannot clear a newer uncertain request ID.

“Ready” requires both `state: "ready"` and `verified: true`. Any displayed
amount is a historical, node-confirmed receipt. Current wallet spendability
continues to come from the node's wallet breakdown, since a historical starter
receipt does not prove a channel remains usable. Copy is available in English
and Danish and uses the app's space-grouped amount formatter.

## Build gate and payment networks

The single source of truth is the build process environment: only a build for
a test network (`BITSOV_BUILD_NETWORK=signet` or `regtest`) enables starter
balance, and `VITE_STARTER_BALANCE=0` turns it off there. Vite explicitly defines
its renderer constant from `process.env`; Vite-only `.env` / `.env.local` /
mode files cannot enable this flag. Rust captures the same variable with
`option_env!`; `build.rs` sets it from the same rule
(`src-tauri/src/build_network.rs`) and tracks both variables, so switching
either rebuilds the host.
Restart the dev/build process when changing it; separately built frontend and
host artifacts must use the same environment. No runtime setting enables it.
The registered IPC commands and main-window grants remain stable on desktop
and mobile, but both starter commands refuse before network access when off.
The assistant retains no starter grants. Starter command failures return fixed
copy; raw node error bodies and transport details are discarded.

For local and remote nodes, a reported network takes precedence over host
configuration. Only `bitcoin`/`mainnet`, `testnet`, `signet`, and `regtest` are
accepted (`bitcoin` normalizes to `mainnet`). An unrecognized report becomes
unknown and cannot fall back to configuration; only an absent report from an
older LDK node may use the configured network. The BOLT11 checks refuse both
unknown networks and invoice/network mismatches before offering chat payment.

## Automatic request (`VITE_STARTER_AUTO`)

Automatic starter requests are on only in a build for a test network, with
both `VITE_STARTER_BALANCE` and `VITE_STARTER_AUTO` left on. When on, the app asks once per node identity, only right after a
local box finishes setup on this Mac in the same app session (tracked in memory
only, never persisted across launches), and never after the owner chooses
“Not now” in the wallet step (`bitsov.starter-declined.<nodeId>`). The owner
can still ask by hand from the wallet step later.

The request uses the same path and payload as a manual request, so the hub
learns only the node ID and the starter amount. The owner decided to turn it
on in test-network builds only. The node repository's documentation states
that every starter balance request is an explicit owner request, so it changes
together with the first such build.

## Onboarding flags and the build network

Six build flags bring the first paid message to five decisions in the app:

| Flag | What it does |
|------|--------------|
| `VITE_TRUST_IN_SETUP` | Shows the local-trust disclosure inside owner setup |
| `VITE_TOUCH_SEND_FIRST` | Sends the first message right after its Touch ID approval |
| `VITE_STARTER_BALANCE` | Offers the signet starter balance |
| `VITE_STARTER_AUTO` | Asks for the starter balance once, right after local setup |
| `VITE_KNOCK_IN_SEND` | Folds the knock into the first "Approve & send" |
| `VITE_PASTE_ON_WELCOME` | Reads a contact's card pasted on the start screen |

The rule lives in `vite.config.ts` (`n4Flag`) and, for the host, in
`src-tauri/src/build_network.rs`:

- With `BITSOV_BUILD_NETWORK=signet` or `regtest`, all six are on. Any one of
  them can be turned off with the exact value `0`.
- Every other build, mainnet included, has all six off. Setting one of them to
  `1` there stops the build with an error instead of building something else.

The build label is not enough on its own: a test-network build pointed at a
mainnet node must not run them. So at run time each flag also needs the node
to report a test network (`src/control/testNetwork.ts`):

- The knock fold, the paste box on the start screen and the first-message
  Touch ID send need the app's own node overview to report `signet` or
  `regtest`. An unknown network, or a reading from another node, counts as no.
- The starter balance and its automatic request need the node to report
  `signet`.
- The trust disclosure in setup shows only while this Mac creates its local
  box, which the host always creates on signet (pinned by a test).

Each flag reads its own constant (`import.meta.env.VITE_…`) rather than the
whole env object, so a Vite `.env` file cannot turn one on. A test runs a real
build with a `.env.production` that sets all six to `1` and checks that every
one stays off.

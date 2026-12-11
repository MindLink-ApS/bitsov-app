# Signet starter balance

The wallet's “Get your starter balance” entry is disabled by default. Build
with `VITE_STARTER_BALANCE=1` in the parent process environment to enable both
the renderer and host (for example, `VITE_STARTER_BALANCE=1 npm run tauri -- build`). It appears only when the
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

The single source of truth is the build process environment: only the exact
value `VITE_STARTER_BALANCE=1` enables starter balance. Vite explicitly defines
its renderer constant from `process.env`; Vite-only `.env` / `.env.local` /
mode files cannot enable this flag. Rust captures the same variable with
`option_env!`, and `build.rs` tracks changes so switching it rebuilds the host.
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

Automatic starter requests are disabled by default and require both
`VITE_STARTER_BALANCE=1` and `VITE_STARTER_AUTO=1` in the build process
environment. When on, the app asks once per node identity, only right after a
local box finishes setup on this Mac in the same app session (tracked in memory
only, never persisted across launches), and never after the owner chooses
“Not now” in the wallet step (`bitsov.starter-declined.<nodeId>`). The owner
can still ask by hand from the wallet step later.

The request uses the same path and payload as a manual request, so the hub
learns only the node ID and the starter amount. Turning `VITE_STARTER_AUTO=1`
on in a shipped build requires the owner's decision and a matching update to
the node repository's documentation, which currently states that every starter
balance request is an explicit owner request.

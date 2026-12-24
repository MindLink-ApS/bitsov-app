import type { BoxEnd } from '../control/boxEnd';
import { hostText } from '../control/hostCopy';
import { t } from '../i18n';

/** Same guidance, naming the device in the reader's hand. The phone sentence is the host status string. */
export function firstRunGuidance(device: 'phone' | 'iPad'): string {
  return `This box isn't set up yet. Finish setup on a Mac, then add this ${device}.`;
}

/** Host status string for an unclaimed node. The UI may name an iPad; the match stays this sentence. */
export const FIRST_RUN_PHONE_MESSAGE = firstRunGuidance('phone');

// First-run onboarding model: Start node → Pair this app → Create/restore identity → Fund.
// Pure functions over what the host reports (`node_status`, `pairing_status`), so the
// step logic is testable without a window. The host never sends a token or key here.

/** The app's own format check refused the text: its message is for the owner as written. */
export class PairingLinkFormatError extends Error {}

/** Envelope only. The existing Rust parser remains authoritative for the ticket,
 * signed keys, expiry and endpoint, and runs before anything is persisted. */
export function normalizePairingLink(input: string): string {
  const link = input.trim();
  const prefix = 'bitsov://pair/';
  if (!link.startsWith(prefix) || link.length > prefix.length + 16384 ||
      !/^[A-Za-z0-9_-]+$/.test(link.slice(prefix.length))) {
    throw new PairingLinkFormatError(t('obUsePairingTicket'));
  }
  return link;
}

/** Why a scan gave no link, in the few causes a person can act on. */
export type ScanProblem = 'cancelled' | 'camera' | 'not_bitsov' | 'unread';

/** Reads the cause only; scanner text may hold what the camera saw, so none of it is passed on. */
export function scanProblem(error: unknown): ScanProblem {
  if (error instanceof PairingLinkFormatError) return 'not_bitsov';
  const e = error && typeof error === 'object' ? error as { kind?: unknown; message?: unknown } : { message: error };
  if (e.kind === 'camera') return 'camera';
  // The native scanner's own fixed word for a scan that was closed.
  return e.kind === 'cancelled' || e.message === 'cancelled' ? 'cancelled' : 'unread';
}

/** Structured host failures; detail belongs in connection diagnostics. */
export type ConnectionError = {
  kind: 'unclaimed' | 'local_network' | 'unreachable' | 'busy' | 'expired' | 'clock' | 'used' | 'tailscale' | 'claim_mismatch' | 'device_unavailable' | 'secure_storage_unavailable' | 'other';
  /** Diagnostic text or a stable code (e.g. `remote_unreachable`); never shown as the reason. */
  detail: string;
};

export type NetworkRefusal = 'none' | 'mainnet' | 'unknown' | 'other' | 'local_unavailable';

export type LiveStoreBackup = 'excluded' | 'not_yet' | 'failed';

export type NodeStatus = {
  /** Host has inspected the saved descriptor; null means startup is unresolved. */
  phone_setup?: boolean | null;
  /** `pending`: a new box is in use and not confirmed, the old one is kept. `compare`: it waits for the person
   * here to compare its code. `refused`: they said no. `undone`: the old one is in use again. */
  box_switch?: 'pending' | 'compare' | 'refused' | 'undone' | null;
  /** The short code to compare with the box now, on a switch or in a first pairing. */
  box_compare?: string | null;
  /** The four words of a switch this device has not confirmed yet. */
  box_switch_words?: string | null;
  /** A payment without a final result is open here, for the box in use. */
  open_payment?: boolean;
  /** The box of the completed pairing on disk, whether or not it answers; null when there is none, absent
   * while that is not known. */
  saved_box?: { code: string; name: string | null } | null;
  connection_error?: ConnectionError | null;
  locked?: boolean;
  typed_unlock_supported?: boolean;
  unlock_state?: 'ready' | 'no-password' | 'not-enrolled' | 'pending-approval';
  pending_device?: { fingerprint: string | null; owner_action: string | null } | null;
  attempts_left?: number | null;
  remember_offer?: boolean;
  local_owner?: boolean;
  owner_warning?: string | null;
  /** The owner setup runs without Touch ID: this Mac cannot approve spending. */
  owner_no_touch_id?: boolean;
  /** A signed package with the private Keychain entitlement; absent or false shows the unsigned note. */
  keychain_protected?: boolean;
  /** Fresh Mac: nothing was created; the owner chooses where BitSov runs. */
  local_setup_needed?: boolean;
  initialization_repair?: 'none' | 'required' | 'repairing' | 'price_floor_required' | 'price_floor_repairing';
  network_refusal?: NetworkRefusal;
  /** Debug build with the `regtest-test` feature: it also accepts regtest nodes. */
  regtest_test_build?: boolean;
  retry_after_secs?: number | null;
  /** Somebody has a box behind this app. Null while startup has not looked yet; absent from an older host. */
  returning?: boolean | null;
  /** A link to a box elsewhere was saved here but could not be read. */
  link_unreadable?: boolean;
  /** The box on this computer is starting and has taken longer than a minute. */
  box_slow?: boolean;
  /** A setup's identity is committed on this Mac and its box is starting for the first time. */
  setup_box_starting?: boolean;
  /**
   * Whether the live stores of the box on this computer are out of Time Machine: `excluded`
   * once Time Machine reports every one excluded; `not_yet` while one does not exist; `failed`
   * when the exclusion was refused or not confirmed. Absent for a box elsewhere and off macOS.
   */
  live_store_backup?: LiveStoreBackup | null;
  /** The box this app started has ended by itself and is not running yet again. */
  box_stopped?: boolean;
  /** This app started the box and it still runs; absent from an older host. */
  box_started_here?: boolean;
  /** What becomes of a box that ended: being started again, or why it is not. */
  box_end?: BoxEnd | null;
  ready: boolean;
  node_id: string | null;
  error: string | null;
};

/** Mirrors `bitsov_app::pairing::PairingView`. */
export type PairingView = {
  /** The running node uses the pinned remote transport. */
  remote: boolean;
  state: 'starting' | 'pending' | 'paired' | 'failed' | 'fallback';
  scopes: string[];
  short_code: string | null;
  /** The code was read from the node's own stdout and matched the challenge file. */
  code_from_node: boolean;
  reason: string | null;
  /** `bootstrap` on an identity-free node. */
  bootstrap: string | null;
  /** Display-only label from the saved remote pairing link; capped by the host. */
  hosted_by?: string | null;
  /** Durable acknowledgement from the host, bound to this connection mode. */
  trust_acknowledged_node_id?: string | null;
  /**
   * The node refused this app's saved pairing (unknown or revoked app, used
   * ticket). The host no longer reconnects on its own; only pairing again helps.
   */
  refused?: boolean;
};

export type StepStatus = 'todo' | 'active' | 'done' | 'failed' | 'skipped' | 'blocked';
export type Step = { id: 'node' | 'pair' | 'identity' | 'fund'; label: string; status: StepStatus };

export const INITIAL_PAIRING: PairingView = {
  remote: false,
  state: 'starting',
  scopes: [],
  short_code: null,
  code_from_node: false,
  reason: null,
  bootstrap: null,
};

/**
 * The setup steps. `phone`: an Android or iOS build has no node of its own, so
 * there is no "Start node" step; until it is paired to a remote node, pairing
 * is the step in progress (never a local-node failure).
 */
export function onboardingSteps(status: NodeStatus, pairing: PairingView, trustAck: boolean, phone = false): Step[] {
  const nodeUp = pairing.state !== 'starting' || status.ready;
  const node: StepStatus = nodeUp ? 'done' : status.error ? 'failed' : 'active';

  const pair: StepStatus = phone && (!pairing.remote || !nodeUp)
    ? 'active'
    : !nodeUp
    ? 'todo'
    : pairing.state === 'pending'
      ? 'active'
      : pairing.state === 'failed'
        ? 'failed'
        : pairing.state === 'fallback'
          ? 'skipped'
          : 'done';

  const authed = pair === 'done' || pair === 'skipped';
  const identity: StepStatus = !authed
    ? 'todo'
    : pairing.bootstrap
      ? (pairing.bootstrap === 'bootstrap' ? 'active' : 'blocked')
      : !status.ready
        ? 'todo'
        : trustAck || (pairing.remote && !!status.node_id)
          ? 'done'
          : 'active';

  const fund: StepStatus = identity === 'done' ? 'active' : 'todo';

  return [
    ...(phone ? [] : [{ id: 'node', label: 'Start node', status: node } as Step]),
    { id: 'pair', label: 'Pair this app', status: pair },
    { id: 'identity', label: 'Create or restore identity', status: identity },
    { id: 'fund', label: 'Fund', status: fund },
  ];
}

const SCOPE_WORD = { read: 'obScopeRead', receive: 'obScopeReceive', spend: 'obScopeSpend', identity: 'obScopeIdentity' } as const;

/** Only the map's own keys: `in` would also match inherited names such as `constructor`. */
const hasScopeWord = (scope: string): scope is keyof typeof SCOPE_WORD =>
  Object.prototype.hasOwnProperty.call(SCOPE_WORD, scope);

/** What a pairing lets this app do, in plain words ("read, receive and pay").
 * A scope without a plain word stays as the node names it. */
export function scopeWords(scopes: string[]): string {
  const words = scopes.map(s => hasScopeWord(s) ? t(SCOPE_WORD[s]) : s);
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} ${t('obScopeAnd')} ${words[words.length - 1]}`;
}

/** Older hosts can include terminal instructions, even in diagnostic details. */
export function onboardingDiagnostic(message: string, help: string): string {
  return /\bkonsensus\s/i.test(message) ? help : hostText(message);
}

/** Host detail when an existing pairing was left untouched for its original Mac. */
export const SECURE_STORAGE_KEPT = 'secure_storage_unavailable_identity_kept';

/** A Mac without a Secure Enclave: permanent, so the copy offers no retry. */
export function secureStorageRefusal(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('kind' in error) || error.kind !== 'secure_storage_unavailable') return null;
  const kept = 'detail' in error && error.detail === SECURE_STORAGE_KEPT;
  return kept ? `${t('pairing.secureStorageUnavailable')} ${t('pairing.secureStorageKept')}` : t('pairing.secureStorageUnavailable');
}

/** A pairing problem to show: `known` is the app's own owner-facing message, shown as the summary. */
export type PairingProblem = { text: string; known: boolean };

export function pairingProblem(error: unknown): PairingProblem {
  if (error instanceof PairingLinkFormatError) return { text: error.message, known: true };
  const refusal = secureStorageRefusal(error);
  return refusal ? { text: refusal, known: true } : { text: connectionErrorDetail(error), known: false };
}

/** Details show the reason itself, without a leading "Error:" (or "TypeError:") from String(error). */
export const withoutErrorPrefix = (text: string) => text.replace(/^[A-Za-z]*Error:\s*/, '');

/** Host connection errors carry sanitized diagnostic copy. */
export function connectionErrorDetail(error: unknown): string {
  const refusal = secureStorageRefusal(error);
  if (refusal) return refusal;
  if (error && typeof error === 'object' && 'detail' in error && typeof error.detail === 'string') return error.detail;
  return String(error);
}

import { createSignal } from 'solid-js';
import { language, t } from '../i18n';
import type { Source } from './source';
import type { WalletOverview } from './types';
import { loggedActivity } from './wallet';
import { MONEY_NOT_READY } from './readiness';

/**
 * Two guards in front of every way money comes into the box.
 *
 * 1. Recovery words: no deposit, funding address or invoice until the owner
 *    confirmed the recovery words on this device. The Mac setup already makes
 *    that check (write down, then retype three words before the box is
 *    finished); this file keeps a record that it passed, per box. A box set up
 *    before the record existed, or elsewhere, has no record and is held here.
 * 2. Beta cap: a build-time ceiling per box (`VITE_BETA_FUNDING_CAP_SATS`,
 *    off when unset). At or over it, no address or invoice is made; below it,
 *    an invoice never asks for more than what is left. An on-chain address
 *    cannot refuse a payment: the screen says so instead of claiming it can.
 *
 * The starter balance the hub opens is a channel the hub pushes, not a deposit:
 * it is not blocked here, but its sats count in the box's balance.
 */

const wordsKey = (nodeId: string) => `bitsov.words-saved.${nodeId}`;
const norm = (nodeId: string | null | undefined) => (nodeId ?? '').trim().toLowerCase();
const [revision, setRevision] = createSignal(0);
// Kept for this session when storage is off, so a finished setup is not held.
const sessionMarks = new Set<string>();
let assumeSavedForTests = false;

/** The recovery-words check passed for this box (setup retype, or a restore from the full phrase). */
export function markWordsSaved(nodeId: string | null | undefined): void {
  const id = norm(nodeId);
  if (!id) return;
  sessionMarks.add(id);
  try { localStorage.setItem(wordsKey(id), '1'); } catch { /* this session still knows */ }
  setRevision((r) => r + 1);
}

/** Whether this device holds the record that the recovery-words check passed for this box. Reactive. */
export function wordsRecorded(nodeId: string | null | undefined): boolean {
  revision();
  const id = norm(nodeId);
  if (!id) return false;
  if (sessionMarks.has(id)) return true;
  try { return localStorage.getItem(wordsKey(id)) === '1'; } catch { return false; }
}

/** The gate's reading of that record. */
export function wordsSaved(nodeId: string | null | undefined): boolean {
  return assumeSavedForTests || wordsRecorded(nodeId);
}

/** Test seam: older tests reach receive screens beyond this gate. */
export function assumeWordsSavedForTests(on: boolean): void {
  assumeSavedForTests = on;
  sessionMarks.clear();
  setRevision((r) => r + 1);
}

/** The build's beta cap in sats, or null when off (unset, empty, 0 or not a whole number). */
export function betaCapSats(raw: unknown = import.meta.env.VITE_BETA_FUNDING_CAP_SATS): number | null {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const sats = Number(text);
  return sats > 0 && Number.isSafeInteger(sats) ? sats : null;
}

const known = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * What the box holds, wallet plus channels, in whole sats rounded up; null when
 * not read. The larger of the node's own total and the sum of the parts, so a
 * figure the node leaves out never lowers it. The node's on-chain categories
 * overlap (its total already holds unconfirmed coins), so on-chain counts once:
 * the larger of the total and the pending figure, never their sum.
 */
export function heldSats(wallet: WalletOverview | null | undefined): number | null {
  if (!wallet) return null;
  const channelsMsat = (wallet.channels ?? []).reduce((sum, c) => sum + known(c.local_balance_msat), 0);
  const onchain = Math.max(known(wallet.onchain_total_sats), known(wallet.onchain_pending_sats));
  const parts = onchain + Math.ceil(channelsMsat / 1000);
  return Math.max(Math.ceil(known(wallet.balance_msat) / 1000), parts);
}

/**
 * Room this app has taken under the ceiling for requests it made: invoices, gifts (sponsor
 * requests) and deposit targets. A hold is taken before a request is sent, so two requests at
 * once cannot both see the same room; it is given back on a proven failure and kept on an
 * unknown result until it expires. Kept on this device (all boxes, so it can only count too
 * much). An invoice's hold has the activity log's id, so a logged invoice counts once.
 */
type HoldKind = 'invoice' | 'gift' | 'deposit' | 'sending';
/** `gen`: this hold's own generation; a reconciliation releases only the generation it asked about. */
type Hold = { id: string; kind: HoldKind; msat: number; expiresAtMs: number; hash?: string; nodeId?: string; gen?: string };
let holdCounter = 0;
const newGen = () => `${Date.now().toString(36)}.${(holdCounter += 1).toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
const HOLDS_KEY = 'bitsov.funding-holds';
/** How long a request with no known answer keeps its room. */
const UNKNOWN_HOLD_MS = 3_600_000;
/** How long a deposit target keeps its room unless the box reports it funded or gone. */
const DEPOSIT_HOLD_MS = 86_400_000;
const [holds, setHolds] = createSignal<Hold[]>(readHolds());
function readHolds(): Hold[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(HOLDS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((h) => h && typeof h.id === 'string' && typeof h.kind === 'string' && known(h.msat) > 0 && known(h.expiresAtMs) > 0) : [];
  } catch { return []; }
}
function saveHolds(next: Hold[]): void {
  const live = next.filter((h) => h.expiresAtMs > Date.now());
  setHolds(live);
  try {
    if (live.length) globalThis.localStorage?.setItem(HOLDS_KEY, JSON.stringify(live));
    else globalThis.localStorage?.removeItem(HOLDS_KEY);
  } catch { /* this session still counts them */ }
}
const putHold = (hold: Hold) => saveHolds([...holds().filter((h) => h.id !== hold.id), { ...hold, gen: hold.gen ?? newGen() }]);
const dropHolds = (drop: (h: Hold) => boolean) => { if (holds().some(drop)) saveHolds(holds().filter((h) => !drop(h))); };
/** Test seam. */
export function resetSponsorAsks(): void { saveHolds([]); }

/**
 * What requests this app made, still open and not expired, may yet bring in, in msat: invoices
 * from the activity log (any not known paid or failed: one the box cannot read may still be paid)
 * and the holds above (an invoice hold only until its log entry exists).
 */
export function openInvoiceMsat(now = Date.now(), except?: (h: Hold) => boolean): number {
  const logged = loggedActivity().filter((a) => a.kind === 'invoice');
  const invoices = logged
    .filter((a) => a.status !== 'paid' && a.status !== 'failed' && (a.expiresAt ?? 0) > now)
    .reduce((sum, a) => sum + known(a.msat), 0);
  const ids = new Set(logged.map((a) => a.id));
  return invoices + holds().filter((h) => h.expiresAtMs > now && !ids.has(h.id) && !except?.(h)).reduce((sum, h) => sum + h.msat, 0);
}

/**
 * Settle this box's saved holds against the box, whatever screen is open. A hold is released only
 * by a positive answer about that exact hold from that box: a gift the box reports received for
 * that payment hash, a deposit the box reports funded. An empty answer (no deposit state yet, which
 * is normal right after a start), a failed read, or another box's answer releases nothing: such a
 * hold ends only at its own expiry. Runs on start and with the ordinary wallet refresh (through
 * `fundingSource`). Never throws.
 */
export async function reconcileFundingHolds(
  source: Pick<Source, 'sponsorRequestStatus'> & Partial<Pick<Source, 'fundState'>>,
  nodeId: string | null | undefined,
): Promise<void> {
  const box = norm(nodeId);
  if (!box) return;
  // Each answer releases only the exact hold (id and generation) it was asked about, so a hold
  // replaced while the read was out is never released by the older answer.
  const same = (h: Hold) => (x: Hold) => x.id === h.id && x.gen === h.gen;
  for (const h of holds().filter((x) => x.kind === 'gift' && x.hash && x.nodeId === box)) {
    try {
      const st = await source.sponsorRequestStatus(h.hash!);
      if (st?.state === 'received' && st.payment_hash === h.hash) dropHolds(same(h));
    } catch { /* unread: the hold stays until it expires */ }
  }
  const deposit = holds().find((x) => x.kind === 'deposit' && x.nodeId === box);
  if (deposit && source.fundState) {
    try {
      const st = await source.fundState();
      if (st && st.funded === true) dropHolds(same(deposit));
    } catch { /* unread: the hold stays until it expires */ }
  }
}

/**
 * A rejection that proves nothing was made at the box. Only these host answers prove it
 * (src-tauri/src/app.rs, act.rs):
 * - checked before anything was sent: `invalid` (invoice_body, sponsor::read), `sponsor_unavailable`
 *   (sponsor_node), "the funding amount must be at least 1 sat" (fund_start), and call_api_gated's
 *   "…: not sent, its authority ended" and "the node is not authenticated yet";
 * - the box answered with a refusal: api_error's "<path> failed (4xx)…", a readiness refusal
 *   (`not_ready`, MONEY_NOT_READY, "not_ready:chain_unavailable"), and sponsor_error's node codes.
 * Everything else may hide a request the box made and keeps its hold: "<path> request failed: …"
 * (transport, timeout), "<path> response read failed: …", "<path> decode failed: …", a 5xx answer,
 * a 2xx answer that does not match the offer, a thrown exception or any unknown shape.
 */
const SPONSOR_REFUSALS = new Set([
  'sponsor_disabled', 'sponsor_kit_open', 'sponsor_daily_limit', 'sponsor_purse_exhausted', 'sponsor_candidate_exists',
  'sponsor_kit_closed', 'sponsor_kit_expired', 'sponsor_code_mismatch', 'sponsor_kit_not_ready', 'sponsor_invalid',
  'sponsor_kit_unknown', 'sponsor_owner_approval_required', 'sponsor_unavailable',
]);
function provenNothingMade(e: unknown): boolean {
  const object = !!e && typeof e === 'object' && !(e instanceof Error);
  const code = object && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null;
  const message = typeof e === 'string' ? e : object && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : null;
  if (message === null) return false;
  if (code === 'invalid' || code === 'not_ready' || (code !== null && SPONSOR_REFUSALS.has(code))) return true;
  if (code !== null && code !== 'node') return false;
  if (message === MONEY_NOT_READY || message === 'not_ready:chain_unavailable') return true;
  if (/^\/[^\s]* failed \(4\d\d\)/.test(message)) return true;
  if (/: not sent, its authority ended$/.test(message)) return true;
  return message === 'the node is not authenticated yet' || message === 'the funding amount must be at least 1 sat';
}

export type FundingGate = {
  /** The box this gate is for; the words button records against it. */
  nodeId: string;
  /** False: show the words line and its button instead of any address or invoice. */
  words: boolean;
  /** The beta cap in sats, or null when this build has none. */
  capSats: number | null;
  /** The box's balance in sats, or null when not read. */
  heldSats: number | null;
  /** Cap on and no room left (balance at or over it, open invoices take the rest, or not read): no address or invoice. */
  full: boolean;
  /** Full only because this app's open invoices take what the balance leaves. */
  openFull: boolean;
  /**
   * Cap on: the most a new invoice may ask for, in msat, in whole sats (open invoices
   * already taken off; under one sat is no room). `full` is read from this same number.
   */
  roomMsat: number | null;
};

/** `exempt`: no words record can exist on this device for the box (a paired device, sample data). */
export function fundingGate(
  nodeId: string | null | undefined,
  wallet: WalletOverview | null | undefined,
  exempt = false,
  cap: number | null = betaCapSats(),
  pendingMsat: number = cap === null ? 0 : openInvoiceMsat(),
): FundingGate {
  const held = heldSats(wallet);
  const roomMsat = cap === null ? null
    : held === null ? 0 : Math.floor(Math.max(0, (cap - held) * 1000 - known(pendingMsat)) / 1000) * 1000;
  const full = roomMsat !== null && roomMsat === 0;
  return {
    nodeId: norm(nodeId),
    words: exempt || wordsSaved(nodeId),
    capSats: cap,
    heldSats: held,
    full,
    openFull: full && held !== null && held < cap!,
    roomMsat,
  };
}

/** The amount an invoice may ask for: the typed one, or less under the cap. Zero means none. */
export function capInvoiceMsat(msat: number, gate: Pick<FundingGate, 'capSats' | 'roomMsat'>): number {
  if (gate.capSats === null || gate.roomMsat === null) return msat;
  if (gate.roomMsat <= 0) return 0;
  return msat > 0 && msat <= gate.roomMsat ? msat : gate.roomMsat;
}

/** A whole number with the language's thousands mark: 50.000 in Danish, 50,000 in English. */
export function capNumber(sats: number): string {
  return String(sats).replace(/\B(?=(\d{3})+(?!\d))/g, language() === 'da' ? '.' : ',');
}

export const WORDS_NOT_SAVED = 'words_not_saved';
export const BETA_CAP_REACHED = 'beta_cap_reached';
export const BETA_CAP_UNREAD = 'beta_cap_unread';

/** A refusal from `fundingSource`: its own plain line (words, cap reached or full, balance unread), or null for any other error. */
export function fundingRefusal(e: unknown): string | null {
  if (!e || typeof e !== 'object' || !('code' in e) || !('message' in e)) return null;
  const { code, message } = e as { code: unknown; message: unknown };
  return [WORDS_NOT_SAVED, BETA_CAP_REACHED, BETA_CAP_UNREAD].includes(code as string) && typeof message === 'string' ? message : null;
}

/** Every call that makes a way for money to come in. The hub's starter channel is not one. */
const fundingMethods = new Set<keyof Source>(['fundingAddress', 'fundStart', 'sponsorRequest', 'invoiceCreate']);

/**
 * Refuses the funding calls behind both guards, whichever screen asks. The
 * balance is read fresh for each call while a cap is on; an invoice amount is
 * lowered to what is left under the cap.
 */
export function fundingSource(
  get: () => Source,
  scope: () => { nodeId: string | null | undefined; exempt: boolean },
  cap: () => number | null = () => betaCapSats(),
): Source {
  // One queue for every funding call: each reads the room and takes its hold before the next reads.
  let queue: Promise<unknown> = Promise.resolve();
  const inQueue = <T,>(step: () => Promise<T>): Promise<T> => {
    const run = queue.then(step, step);
    queue = run.catch(() => undefined);
    return run;
  };
  let lastReconcile = 0;
  return new Proxy({} as Source, {
    get(_target, key: keyof Source) {
      const value = get()[key];
      if (typeof value !== 'function') return value;
      // A gift seen arriving is in the balance now: it stops counting as an open request.
      if (key === 'sponsorRequestStatus') {
        return async (hash: string) => {
          const st = await get().sponsorRequestStatus(hash);
          if (st?.state === 'received' && st.payment_hash === hash) dropHolds((h) => h.kind === 'gift' && h.hash === hash);
          return st;
        };
      }
      // The ordinary wallet refresh also settles saved holds, whichever screen is open (at most every 20 s).
      if (key === 'wallet') {
        return async () => {
          const w = await get().wallet();
          if (holds().length && Date.now() - lastReconcile >= 20_000) {
            lastReconcile = Date.now();
            void reconcileFundingHolds(get(), scope().nodeId);
          }
          return w;
        };
      }
      if (!fundingMethods.has(key)) return value.bind(get());
      return async (...args: unknown[]) => {
        const { nodeId, exempt } = scope();
        if (!exempt && !wordsSaved(nodeId)) throw { code: WORDS_NOT_SAVED, message: t('fundWordsFirst') };
        const limit = cap();
        if (limit === null) return Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
        const box = norm(nodeId);
        // A new deposit target replaces this box's earlier one, so the earlier one's hold is not counted against it.
        const replaced = (h: Hold) => key === 'fundStart' && h.kind === 'deposit' && h.nodeId === box;
        const pending = `sending:${key}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        // Read the room and take the hold, one call at a time.
        let giftEndsMs: number | null = null;
        const amount = await inQueue(async () => {
          const wallet = await get().wallet().catch(() => null);
          const gate = fundingGate(nodeId, wallet, true, limit, openInvoiceMsat(Date.now(), replaced));
          if (gate.heldSats === null) throw { code: BETA_CAP_UNREAD, message: t('fundCapUnread') };
          if (gate.full) throw { code: BETA_CAP_REACHED, message: t(gate.openFull ? 'fundCapOpen' : 'fundCapReached') };
          const room = gate.roomMsat!;
          let msat = 0;
          if (key === 'invoiceCreate') msat = args[0] = capInvoiceMsat(Number(args[0]), gate);
          // A deposit target is what the box will wait for: never more than the room.
          if (key === 'fundStart') {
            msat = Number(args[0]) * 1000;
            if (!(msat <= room)) throw { code: BETA_CAP_REACHED, message: t('fundCapRoomOnly', capNumber(room / 1000)) };
          }
          // A gift's amount is the giver's, not ours: read it first, and ask only if it fits the room.
          if (key === 'sponsorRequest') {
            const offer = await get().introductionRead(String(args[0]));
            const gift = offer?.starter?.gift_msat;
            if (typeof gift !== 'number' || !Number.isSafeInteger(gift) || gift <= 0) throw { code: 'invalid', message: t('fundGiftUnread') };
            if (gift > room) throw { code: BETA_CAP_REACHED, message: t('fundCapGiftTooBig', capNumber(Math.ceil(gift / 1000)), capNumber(room / 1000)) };
            msat = gift;
            // The box's gift invoice never outlives the offer (node: expiry clamped to the offer's end).
            const ends = offer?.starter?.expires_at;
            giftEndsMs = typeof ends === 'number' && ends > 0 ? ends * 1000 : null;
          }
          // Taken before the request is sent. Without a proven "nothing made" it ends only at its expiry:
          // an invoice's hour (the host asks for 3600 s), the gift offer's end, or a day for a deposit target.
          const expiresAtMs = key === 'fundStart' ? Date.now() + DEPOSIT_HOLD_MS : key === 'sponsorRequest' && giftEndsMs ? giftEndsMs : Date.now() + UNKNOWN_HOLD_MS;
          if (msat > 0) putHold({ id: pending, kind: 'sending', msat, expiresAtMs });
          return msat;
        });
        let result: unknown;
        try {
          result = await Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
        } catch (e) {
          // Nothing was made: the room goes back. Otherwise the hold stays until it expires.
          if (provenNothingMade(e)) dropHolds((h) => h.id === pending);
          throw e;
        }
        const keep: Hold[] = holds().filter((h) => h.id !== pending && !replaced(h));
        if (key === 'invoiceCreate' && amount > 0) {
          const inv = result as { bolt11?: unknown; amount_msat?: unknown; expires_at_ms?: unknown } | null;
          if (inv && typeof inv.bolt11 === 'string') {
            keep.push({ gen: newGen(), id: `i:${inv.bolt11.slice(0, 120)}`, kind: 'invoice', msat: known(inv.amount_msat as number) || amount,
              expiresAtMs: known(inv.expires_at_ms as number) || Date.now() + UNKNOWN_HOLD_MS });
          }
        } else if (key === 'sponsorRequest' && amount > 0) {
          const ask = result as { payment_hash?: unknown; amount_msat?: unknown; expires_at?: unknown } | null;
          if (ask && typeof ask.payment_hash === 'string') {
            keep.push({ gen: newGen(), id: `g:${ask.payment_hash}`, kind: 'gift', hash: ask.payment_hash, nodeId: box, msat: known(ask.amount_msat as number) || amount,
              expiresAtMs: known(ask.expires_at as number) > 0 ? (ask.expires_at as number) * 1000 : Date.now() + UNKNOWN_HOLD_MS });
          }
        } else if (key === 'fundStart' && amount > 0) {
          keep.push({ gen: newGen(), id: `d:${box}`, kind: 'deposit', nodeId: box, msat: amount, expiresAtMs: Date.now() + DEPOSIT_HOLD_MS });
        }
        saveHolds(keep);
        return result;
      };
    },
  });
}

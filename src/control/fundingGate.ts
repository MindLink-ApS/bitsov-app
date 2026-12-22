import { createSignal } from 'solid-js';
import { language, t } from '../i18n';
import type { Source } from './source';
import type { WalletOverview } from './types';
import { loggedActivity } from './wallet';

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
 * Gift (sponsor) requests this app asked for and not yet seen arrive: each is an invoice to this
 * box the giver may still pay. Kept on this device (all boxes, so it can only count too much),
 * keyed by payment hash so asking again for the same invoice counts it once.
 */
type SponsorAsk = { hash: string; msat: number; expiresAtMs: number };
const SPONSOR_KEY = 'bitsov.sponsor-asks';
const [sponsorAsks, setSponsorAsks] = createSignal<SponsorAsk[]>(readSponsorAsks());
function readSponsorAsks(): SponsorAsk[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(SPONSOR_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((a) => a && typeof a.hash === 'string' && known(a.msat) > 0 && known(a.expiresAtMs) > 0) : [];
  } catch { return []; }
}
function saveSponsorAsks(next: SponsorAsk[]): void {
  const live = next.filter((a) => a.expiresAtMs > Date.now());
  setSponsorAsks(live);
  try { globalThis.localStorage?.setItem(SPONSOR_KEY, JSON.stringify(live)); } catch { /* this session still counts them */ }
}
/** Test seam. */
export function resetSponsorAsks(): void { saveSponsorAsks([]); }

/**
 * What requests this app made, still open and not expired, may yet bring in, in msat: invoices
 * from the activity log (any not known paid or failed: one the box cannot read may still be paid)
 * and open gift requests. Read on this device for all boxes, so it can only count too much.
 */
export function openInvoiceMsat(now = Date.now()): number {
  const invoices = loggedActivity()
    .filter((a) => a.kind === 'invoice' && a.status !== 'paid' && a.status !== 'failed' && (a.expiresAt ?? 0) > now)
    .reduce((sum, a) => sum + known(a.msat), 0);
  return invoices + sponsorAsks().filter((a) => a.expiresAtMs > now).reduce((sum, a) => sum + a.msat, 0);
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
  return new Proxy({} as Source, {
    get(_target, key: keyof Source) {
      const value = get()[key];
      if (typeof value !== 'function') return value;
      // A gift seen arriving is in the balance now: it stops counting as an open request.
      if (key === 'sponsorRequestStatus') {
        return async (hash: string) => {
          const st = await get().sponsorRequestStatus(hash);
          if (st?.state === 'received') saveSponsorAsks(sponsorAsks().filter((a) => a.hash !== hash));
          return st;
        };
      }
      if (!fundingMethods.has(key)) return value.bind(get());
      return async (...args: unknown[]) => {
        const { nodeId, exempt } = scope();
        if (!exempt && !wordsSaved(nodeId)) throw { code: WORDS_NOT_SAVED, message: t('fundWordsFirst') };
        const limit = cap();
        if (limit !== null) {
          const gate = fundingGate(nodeId, await get().wallet().catch(() => null), true, limit);
          if (gate.heldSats === null) throw { code: BETA_CAP_UNREAD, message: t('fundCapUnread') };
          if (gate.full) throw { code: BETA_CAP_REACHED, message: t(gate.openFull ? 'fundCapOpen' : 'fundCapReached') };
          const room = gate.roomMsat!;
          if (key === 'invoiceCreate') args[0] = capInvoiceMsat(Number(args[0]), gate);
          // A deposit target is what the box will wait for: never more than the room.
          if (key === 'fundStart' && !(Number(args[0]) * 1000 <= room)) {
            throw { code: BETA_CAP_REACHED, message: t('fundCapRoomOnly', capNumber(room / 1000)) };
          }
          // A gift's amount is the giver's, not ours: read it first, and ask only if it fits the room.
          if (key === 'sponsorRequest') {
            const gift = (await get().introductionRead(String(args[0])))?.starter?.gift_msat;
            if (typeof gift !== 'number' || !Number.isSafeInteger(gift) || gift <= 0) throw { code: 'invalid', message: t('fundGiftUnread') };
            if (gift > room) throw { code: BETA_CAP_REACHED, message: t('fundCapGiftTooBig', capNumber(Math.ceil(gift / 1000)), capNumber(room / 1000)) };
            const ask = await (get().sponsorRequest(String(args[0])));
            if (ask && typeof ask.payment_hash === 'string' && known(ask.amount_msat) > 0) {
              const expiresAtMs = known(ask.expires_at) > 0 ? ask.expires_at * 1000 : Date.now() + 3_600_000;
              saveSponsorAsks([...sponsorAsks().filter((a) => a.hash !== ask.payment_hash), { hash: ask.payment_hash, msat: ask.amount_msat, expiresAtMs }]);
            }
            return ask;
          }
        }
        return Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
      };
    },
  });
}

import { createSignal } from 'solid-js';
import { language, t } from '../i18n';
import type { Source } from './source';
import type { WalletOverview } from './types';
import { mainnetBuild, mayBeRealMoney } from './testMoney';
import { loggedActivity } from './wallet';

/**
 * Three guards in front of every way money comes into the box.
 *
 * 0. A channel partner: no deposit, funding address or invoice until the box
 *    names somebody it may have a channel with (its wallet read says how many).
 *    A box that names nobody cannot send, so money that came in would only sit
 *    there. A box that already has a channel, or says it takes one with anyone,
 *    is not held to its names. Where the box has not said, money that may be
 *    real waits for its answer; with test money nothing is held, as before the
 *    box was asked.
 * 1. Recovery words: no deposit, funding address or invoice until the owner
 *    confirmed the recovery words on this device. The Mac setup already makes
 *    that check (write down, then retype three words before the box is
 *    finished); this file keeps a record that it passed, per box. A box set up
 *    before the record existed, or elsewhere, has no record and is held here.
 *    For a box on another computer this app can know one of two things: that it
 *    ran that box's setup and the words were retyped then, or only what the
 *    person says. It asks, and says that it cannot see it. With test money such
 *    a box is not held at all.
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

// The box is on another computer: this app did not see its words, unless it set the box up itself.
const [elsewhere, setElsewhere] = createSignal(false);
export const setWordsElsewhere = (on: boolean): void => { setElsewhere(on); };
export const wordsElsewhere = elsewhere;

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
 * What invoices this app made, still open and not expired, may yet bring in, in
 * msat. Read from the app's own activity log (all boxes on this device, so it
 * can only count too much, never too little).
 */
export function openInvoiceMsat(now = Date.now()): number {
  return loggedActivity()
    .filter((a) => a.kind === 'invoice' && a.status === 'waiting' && (a.expiresAt ?? 0) > now)
    .reduce((sum, a) => sum + known(a.msat), 0);
}

/**
 * The box names somebody it may have a channel with (or is not held to names at all), names
 * nobody, or has not said. A box that lists a channel is never read as naming nobody, whatever
 * its list says: the channel may be older than the list, or with a key the list does not show.
 */
export type PartnerState = 'named' | 'none' | 'unread';
export function partnerState(wallet: WalletOverview | null | undefined): PartnerState {
  const said = wallet?.channel_partners;
  if (!said || !Number.isSafeInteger(said.named) || said.named < 0) return 'unread';
  if (said.named > 0 || said.beyond_names === true) return 'named';
  return Array.isArray(wallet?.channels) && wallet.channels.length > 0 ? 'named' : 'none';
}

/** Text about a hub stands only where the box says it has one. Not said: as before with test money, never where money may be real. */
export function hubHere(wallet: WalletOverview | null | undefined): boolean {
  const said = wallet?.channel_partners;
  return said ? said.hub === true : !mayBeRealMoney();
}

const hubKey = (nodeId: string) => `bitsov.box-hub.${nodeId}`;
/** What the box last said about a hub, kept for when it is locked or away and cannot be asked. */
export function rememberHub(nodeId: string | null | undefined, wallet: WalletOverview | null | undefined): void {
  const id = norm(nodeId);
  const said = wallet?.channel_partners;
  if (!id || !said) return;
  try { localStorage.setItem(hubKey(id), said.hub === true ? '1' : '0'); } catch { /* asked again next time */ }
}
/** For a box that cannot be asked now: what it said last; never said is as `hubHere` with no answer. */
export function hubRemembered(nodeId: string | null | undefined): boolean {
  const id = norm(nodeId);
  let kept: string | null = null;
  try { kept = id ? localStorage.getItem(hubKey(id)) : null; } catch { /* not known */ }
  return kept === '1' || (kept !== '0' && !mayBeRealMoney());
}

export type FundingGate = {
  /** The box this gate is for; the words button records against it. */
  nodeId: string;
  /** What the box says about who it may have a channel with. */
  partner: PartnerState;
  /** True: in place of any address or invoice, the line that the box cannot send yet (or has not said). */
  partnerHeld: boolean;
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

/** `exempt`: sample data, or a box elsewhere with test money. Never where the money may be real. */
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
  const partner = partnerState(wallet);
  return {
    nodeId: norm(nodeId),
    partner,
    partnerHeld: partner === 'none' || (partner === 'unread' && mayBeRealMoney()),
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
export const NO_CHANNEL_PARTNER = 'no_channel_partner';
export const CHANNEL_PARTNER_UNREAD = 'channel_partner_unread';

/** The one line for a box that is held for its channel partner: it names nobody, or it has not said. */
export const partnerLine = (partner: PartnerState): string => t(partner === 'none' ? 'fundNoPartner' : 'fundPartnerUnread');

/** A refusal from `fundingSource`: its own plain line (no partner, words, cap reached or full, balance unread), or null for any other error. */
export function fundingRefusal(e: unknown): string | null {
  if (!e || typeof e !== 'object' || !('code' in e) || !('message' in e)) return null;
  const { code, message } = e as { code: unknown; message: unknown };
  return [NO_CHANNEL_PARTNER, CHANNEL_PARTNER_UNREAD, WORDS_NOT_SAVED, BETA_CAP_REACHED, BETA_CAP_UNREAD].includes(code as string) && typeof message === 'string' ? message : null;
}

/** Where each of them takes the person's word that the words are on paper: the mainnet beta's host refuses without it. */
const wordsArg: Partial<Record<keyof Source, number>> = { fundState: 0, fundingAddress: 0, fundStart: 1, invoiceCreate: 2 };

/** Every call that makes a way for money to come in. The hub's starter channel is not one. */
const fundingMethods = new Set<keyof Source>(['fundingAddress', 'fundStart', 'sponsorRequest', 'invoiceCreate']);

/**
 * Refuses the funding calls behind the guards, whichever screen asks. Who the
 * box may have a channel with is taken from the wallet the page last read
 * (`wallet` in the scope; the host asks the box itself before it makes
 * anything). The balance is read fresh for each call while a cap is on; an
 * invoice amount is lowered to what is left under the cap.
 */
export function fundingSource(
  get: () => Source,
  scope: () => { nodeId: string | null | undefined; exempt: boolean; wallet?: WalletOverview | null },
  cap: () => number | null = () => betaCapSats(),
): Source {
  return new Proxy({} as Source, {
    get(_target, key: keyof Source) {
      const value = get()[key];
      if (typeof value !== 'function') return value;
      const at = wordsArg[key];
      if (!fundingMethods.has(key) && at === undefined) return value.bind(get());
      return async (...args: unknown[]) => {
        const { nodeId, exempt, wallet } = scope();
        if (at !== undefined && mainnetBuild() && wordsSaved(nodeId)) args[at] = true;
        if (!fundingMethods.has(key)) return Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
        const held = fundingGate(nodeId, wallet, true, null, 0);
        if (held.partnerHeld) throw { code: held.partner === 'none' ? NO_CHANNEL_PARTNER : CHANNEL_PARTNER_UNREAD, message: partnerLine(held.partner) };
        if (!exempt && !wordsSaved(nodeId)) throw { code: WORDS_NOT_SAVED, message: t('fundWordsFirst') };
        const limit = cap();
        if (limit !== null) {
          const gate = fundingGate(nodeId, await get().wallet().catch(() => null), true, limit);
          if (gate.heldSats === null) throw { code: BETA_CAP_UNREAD, message: t('fundCapUnread') };
          if (gate.full) throw { code: BETA_CAP_REACHED, message: t(gate.openFull ? 'fundCapOpen' : 'fundCapReached') };
          if (key === 'invoiceCreate') args[0] = capInvoiceMsat(Number(args[0]), gate);
        }
        return Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
      };
    },
  });
}

import { createSignal } from 'solid-js';
import { language, t } from '../i18n';
import { MIN_PAYMENT_MSAT } from './amountInput';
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
 *    A deposit is asked of the box as the balance to reach (the box counts one
 *    by its whole balance): what the box holds plus what the person adds, never
 *    above the ceiling. Until the box holds that much the rest is money on its
 *    way, and the person can stop it.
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
  setDeposits({});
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
 * What the box itself counts, in whole sats rounded down: its balance figure, Lightning plus what it may spend
 * on-chain. A box's deposit is done when this reaches the number it was given. It leaves out an anchor channel's
 * reserve and coins not yet confirmed, which `heldSats` counts. Null when not read.
 */
export function boxSats(wallet: WalletOverview | null | undefined): number | null {
  return wallet ? Math.floor(known(wallet.balance_msat) / 1000) : null;
}

/** What the box counts, or will once coins on their way confirm: the balance less an anchor reserve, never below `boxSats`. */
export function countedSats(wallet: WalletOverview | null | undefined): number | null {
  const held = heldSats(wallet);
  return held === null ? null : Math.max(boxSats(wallet) ?? 0, held - known(wallet?.anchor_reserve_sats));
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

// A deposit that was started and is not seen yet: the balance the box was asked to reach, per box, in sats.
// The box counts a deposit by its whole balance, and it is done when the box holds that much. Noted from the
// box's own answer each time a guarded call reads or starts one, and with the balance while one is under way.
const [deposits, setDeposits] = createSignal<Record<string, number>>({});
// Boxes whose deposit this app stopped, for this run: the stopped address still takes coins, and the panel says so
// until a new deposit is started.
const [stops, setStops] = createSignal<Record<string, boolean>>({});
/** This app stopped a deposit for this box, and no new one was started since. Reactive. */
export const stoppedHere = (nodeId: string | null | undefined): boolean => stops()[norm(nodeId)] === true;
// Counts the box's answers as they are kept: an answer asked for before a newer one was kept is left out.
let depositNotes = 0;

/** Keep what the box said about its deposit. Anything else notes nothing. */
function noteDeposit(nodeId: string | null | undefined, fund: unknown): void {
  const id = norm(nodeId);
  if (!id || (fund !== null && (typeof fund !== 'object' || !('funding_amount_sats_received' in fund)))) return;
  const f = fund as { funded?: boolean; current_step?: string; funding_amount_sats_required?: number | null } | null;
  // Only a record in the box's own "funding" step is a deposit under way: one it rewrote for a friend it joined is not.
  const target = !f || f.funded || f.current_step !== 'funding' ? 0 : known(f.funding_amount_sats_required);
  depositNotes++;
  if (deposits()[id] !== target) setDeposits({ ...deposits(), [id]: target });
}

/**
 * What a deposit started for this box may still bring in, in msat: the balance it asks for, less what
 * the box counts now or will once coins on their way confirm (`countedSats`). Money that has arrived is in the balance, so it is never counted twice. Reactive.
 */
export const depositOnWayMsat = (nodeId: string | null | undefined, held: number | null): number =>
  Math.max(0, (deposits()[norm(nodeId)] ?? 0) - (held ?? 0)) * 1000;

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
  /** What the box itself counts toward a deposit, or null when not read (`boxSats`). */
  boxSats: number | null;
  /** What the box counts, or will once coins on their way confirm: the balance less an anchor reserve, never below `boxSats`. */
  countedSats: number | null;
  /** Cap on and no room left (balance at or over it, open invoices take the rest, or not read): no address or invoice. */
  full: boolean;
  /** Full only because this app's open invoices take what the balance leaves. */
  openFull: boolean;
  /**
   * Cap on: the most a new invoice may ask for, in msat, in whole sats (open invoices
   * already taken off; under one sat is no room). `full` is read from this same number.
   */
  roomMsat: number | null;
  /** What a deposit that was started may still bring in, in msat: it takes room as open invoices do. */
  depositMsat: number;
  /** Full only because of that deposit: its own panel keeps its address and its progress. */
  depositFull: boolean;
};

/** `exempt`: sample data, or a box elsewhere with test money. Never where the money may be real. */
export function fundingGate(
  nodeId: string | null | undefined,
  wallet: WalletOverview | null | undefined,
  exempt = false,
  cap: number | null = betaCapSats(),
  pendingMsat: number = cap === null ? 0 : openInvoiceMsat(),
  depositMsat: number = cap === null ? 0 : depositOnWayMsat(nodeId, countedSats(wallet)),
): FundingGate {
  const held = heldSats(wallet);
  const room = (onWayMsat: number) => (cap === null ? null
    : held === null ? 0 : Math.floor(Math.max(0, (cap - held) * 1000 - onWayMsat) / 1000) * 1000);
  const roomMsat = room(known(pendingMsat) + known(depositMsat));
  const full = roomMsat !== null && roomMsat === 0;
  const partner = partnerState(wallet);
  return {
    nodeId: norm(nodeId),
    partner,
    partnerHeld: partner === 'none' || (partner === 'unread' && mayBeRealMoney()),
    words: exempt || wordsSaved(nodeId),
    capSats: cap,
    heldSats: held,
    boxSats: boxSats(wallet),
    countedSats: countedSats(wallet),
    full,
    openFull: full && held !== null && held < cap!,
    roomMsat,
    depositMsat: known(depositMsat),
    depositFull: full && room(known(pendingMsat))! > 0,
  };
}

/** The amount a deposit may ask for, in sats: the typed one, or less under the cap. Zero means none. */
export function capDepositSats(sats: number, gate: Pick<FundingGate, 'capSats' | 'roomMsat'>): number {
  if (gate.capSats === null || gate.roomMsat === null) return sats;
  const room = Math.floor(gate.roomMsat / 1000);
  return sats > 0 && sats <= room ? sats : Math.max(0, room);
}

/** The amount a form shows before the press, for an invoice and for the QR beside an address: the typed one, or less under the cap. Zero means none. */
export function capInvoiceMsat(msat: number, gate: Pick<FundingGate, 'capSats' | 'roomMsat'>): number {
  if (gate.capSats === null || gate.roomMsat === null) return msat;
  if (gate.roomMsat <= 0) return 0;
  return msat > 0 && msat <= gate.roomMsat ? msat : gate.roomMsat;
}

/**
 * What an invoice of `msat` under the cap is refused with, or null when it fits. The amount is never changed here: a form
 * that knows the room lowers it and says so before the press, and any other amount above the room is said, not lowered.
 */
export function invoiceRefusal(msat: number, gate: Pick<FundingGate, 'capSats' | 'roomMsat'>): { code: string; message: string } | null {
  if (gate.capSats === null || gate.roomMsat === null) return null;
  if (!Number.isInteger(msat) || msat < MIN_PAYMENT_MSAT) return { code: INVOICE_NO_AMOUNT, message: t('fundInvoiceNoAmount') };
  return msat > gate.roomMsat ? { code: INVOICE_ABOVE_ROOM, message: t('fundInvoiceRoomNow', capNumber(Math.floor(gate.roomMsat / 1000))) } : null;
}

/** A whole number with the language's thousands mark: 50.000 in Danish, 50,000 in English. */
export function capNumber(sats: number): string {
  return String(sats).replace(/\B(?=(\d{3})+(?!\d))/g, language() === 'da' ? '.' : ',');
}

export const WORDS_NOT_SAVED = 'words_not_saved';
export const BETA_CAP_REACHED = 'beta_cap_reached';
export const BETA_CAP_UNREAD = 'beta_cap_unread';
export const INVOICE_NO_AMOUNT = 'invoice_no_amount';
export const INVOICE_ABOVE_ROOM = 'invoice_above_room';
export const NO_CHANNEL_PARTNER = 'no_channel_partner';
export const CHANNEL_PARTNER_UNREAD = 'channel_partner_unread';

/** The one line for a box that is held for its channel partner: it names nobody, or it has not said. */
export const partnerLine = (partner: PartnerState): string => t(partner === 'none' ? 'fundNoPartner' : 'fundPartnerUnread');

/** A refusal from `fundingSource`: its own plain line (no partner, words, cap reached or full, balance unread), or null for any other error. */
export function fundingRefusal(e: unknown): string | null {
  if (!e || typeof e !== 'object' || !('code' in e) || !('message' in e)) return null;
  const { code, message } = e as { code: unknown; message: unknown };
  return [NO_CHANNEL_PARTNER, CHANNEL_PARTNER_UNREAD, WORDS_NOT_SAVED, BETA_CAP_REACHED, BETA_CAP_UNREAD, INVOICE_NO_AMOUNT, INVOICE_ABOVE_ROOM].includes(code as string) && typeof message === 'string' ? message : null;
}

/** Where each of them takes the person's word that the words are on paper: the mainnet beta's host refuses without it. */
const wordsArg: Partial<Record<keyof Source, number>> = { fundState: 0, fundingAddress: 0, fundStart: 1, invoiceCreate: 2, sponsorRequest: 1 };

/** Every call that makes a way for money to come in. The hub's starter channel is not one. */
const fundingMethods = new Set<keyof Source>(['fundingAddress', 'fundStart', 'sponsorRequest', 'invoiceCreate']);

/** The most a deposit can be told to the box as: its field is 32 bits wide. */
const MOST_DEPOSIT_SATS = 4_294_967_295;

/**
 * Refuses the funding calls behind the guards, whichever screen asks. Who the
 * box may have a channel with is taken from the wallet the page last read
 * (`wallet` in the scope; the host asks the box itself before it makes
 * anything). The balance and a deposit under way are read fresh for each call
 * while a cap is on; a deposit amount is lowered to what is left under the cap,
 * and an invoice above it, or of nothing, is refused in words and never changed.
 * `fundStart(sats)` takes what the person wants to add
 * and asks the box for the balance to reach; `fundStart(0, words, true)` ends a
 * deposit under way by asking the box to reach nothing, and is never held for a channel
 * partner: it lets no more money in.
 */
export function fundingSource(
  get: () => Source,
  scope: () => { nodeId: string | null | undefined; exempt: boolean; wallet?: WalletOverview | null },
  cap: () => number | null = () => betaCapSats(),
): Source {
  const readDeposit = (nodeId: string | null | undefined) =>
    Promise.resolve().then(() => get().fundState(mainnetBuild() && wordsSaved(nodeId) ? true : undefined));
  return new Proxy({} as Source, {
    get(_target, key: keyof Source) {
      const value = get()[key];
      if (typeof value !== 'function') return value;
      // The balance every screen shows is read here. While a cap is on, the box is asked about a deposit with it:
      // until this page knows of one for this box, and for as long as one is under way. A page that was closed
      // while a deposit arrived, or opened again beside one, then counts what the box says, not what it remembers.
      if (key === 'wallet') return async (...args: unknown[]) => {
        const wallet = await Reflect.apply(value as (...a: unknown[]) => unknown, get(), args);
        const { nodeId } = scope();
        if (cap() !== null && norm(nodeId) && deposits()[norm(nodeId)] !== 0) {
          // A start or a stop that is answered while this read is out is the newer word: this answer is then left out.
          const asked = depositNotes;
          void readDeposit(nodeId).then((fund) => { if (asked === depositNotes) noteDeposit(nodeId, fund); }, () => undefined);
        }
        return wallet;
      };
      const at = wordsArg[key];
      if (!fundingMethods.has(key) && at === undefined) return value.bind(get());
      return async (...args: unknown[]) => {
        const { nodeId, exempt, wallet } = scope();
        if (at !== undefined && mainnetBuild() && wordsSaved(nodeId)) args[at] = true;
        // What the box says about a deposit is kept as it passes: started here, or read by the deposit panel.
        const call = async () => {
          const asked = depositNotes;
          const result = await Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args);
          // A start or a stop is the newest word. A read that was out while one was answered is older, and is not kept.
          if (key === 'fundStart' || (key === 'fundState' && asked === depositNotes)) noteDeposit(nodeId, result);
          if (key === 'fundStart' && norm(nodeId)) setStops({ ...stops(), [norm(nodeId)]: args[2] === true });
          return result;
        };
        if (!fundingMethods.has(key)) return call();
        const stop = key === 'fundStart' && args[2] === true;
        const held = fundingGate(nodeId, wallet, true, null, 0);
        if (held.partnerHeld && !stop) throw { code: held.partner === 'none' ? NO_CHANNEL_PARTNER : CHANNEL_PARTNER_UNREAD, message: partnerLine(held.partner) };
        if (!exempt && !wordsSaved(nodeId)) throw { code: WORDS_NOT_SAVED, message: t('fundWordsFirst') };
        // The person sends no more: the box is asked to reach nothing, so it waits for nothing, whatever it holds
        // and whatever is paid out before it looks again. That needs no read and no room.
        if (stop) { args[0] = 0; return call(); }
        const limit = cap();
        if (limit !== null) {
          // A deposit under way is asked of the box, not of this page's memory.
          const [wallet, deposit] = await Promise.all([get().wallet().catch(() => null), readDeposit(nodeId).catch(() => undefined)]);
          if (deposit !== undefined) noteDeposit(nodeId, deposit);
          // A new start takes the place of a deposit under way at the box, so that one takes no room from it.
          const gate = key === 'fundStart' ? fundingGate(nodeId, wallet, true, limit, undefined, 0) : fundingGate(nodeId, wallet, true, limit);
          // No answer about the balance, or about a deposit beside which this would be made: no room is known.
          if (gate.heldSats === null || (deposit === undefined && key !== 'fundStart')) throw { code: BETA_CAP_UNREAD, message: t('fundCapUnread') };
          if (gate.full) throw { code: BETA_CAP_REACHED, message: t(gate.depositFull ? 'fundCapDeposit' : gate.openFull ? 'fundCapOpen' : 'fundCapReached') };
          if (key === 'invoiceCreate') {
            const refusal = invoiceRefusal(Number(args[0]), gate);
            if (refusal) throw refusal;
          }
          // The box counts a deposit by its whole balance: what it counts once coins on their way confirm (never an
          // anchor reserve it does not count), plus what is added. The room is still read from all it holds.
          // The host is told the amount itself, and sets the number from its own read: a payment between the two reads
          // then changes nothing in what the box waits for.
          if (key === 'fundStart') {
            const add = capDepositSats(Number(args[0]), gate);
            args[0] = Math.min((gate.countedSats ?? 0) + add, MOST_DEPOSIT_SATS);
            args[3] = add;
          }
        }
        return call();
      };
    },
  });
}

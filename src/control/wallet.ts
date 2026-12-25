import { t as tr } from '../i18n';
import { t } from '../i18n';
/**
 * The Wallet page's reads, in plain words. Display only: nothing here pays.
 * Sending goes through the composer's own actions (`pay`, `keysend`) and the
 * host checks that already guard them; this file only shapes what is shown.
 */
import { createRoot, createSignal } from 'solid-js';
import { CALL_ANSWER, CALL_HANGUP, CALL_ICE, CALL_OFFER, isCallKind, isCallTrafficKind } from './call';
import { invoicePaymentHash } from './bolt11';
import { amount as fmtAmount } from './format';
import type { Artifact, Channel, InvoiceStatus, Message, PaymentRecord, WalletOverview } from './types';

// ---- balance -----------------------------------------------------------------

export type BalanceSplit = {
  /** All display amounts are msat; the reported total is unchanged. */
  total: number;
  hasBreakdown: boolean;
  /** Null means the node API does not provide this amount. */
  lightning: number | null;
  onchain: number | null;
  onchainTotal: number | null;
  pending: number | null;
  reserved: number | null;
  closing: number | null;
  contested: number | null;
};

/** Independent observations, never summed into a spendable balance.
 * Pending is only known when explicitly reported by the node.
 * Closing sweeps may overlap on-chain funds; contested claims are conditional. */
export function splitBalance(w: WalletOverview): BalanceSplit {
  const msat = (sats: number | null | undefined) => sats == null ? null : sats * 1000;
  return {
    pending: msat(w.onchain_pending_sats),
    total: w.balance_msat,
    hasBreakdown: [w.lightning_spendable_sats, w.onchain_spendable_sats, w.onchain_total_sats,
      w.onchain_pending_sats, w.anchor_reserve_sats, w.closing_sats, w.contested_sats].some((value) => value != null),
    lightning: msat(w.lightning_spendable_sats),
    onchain: msat(w.onchain_spendable_sats),
    onchainTotal: msat(w.onchain_total_sats),
    reserved: msat(w.anchor_reserve_sats),
    closing: msat(w.closing_sats),
    contested: msat(w.contested_sats),
  };
}

/**
 * Channels each box could use at some point and still lists, kept on this device under the box's own id: a
 * channel id means nothing outside its box. A channel in the list says only whether it can be used this
 * moment; that it could before tells one that lost its connection from one that is opening for the first time.
 */
const USABLE_KEY = 'bitsov.channels.usable.v1';
const MAX_USABLE = 100;
const MAX_BOXES = 10;
const boxId = (box: string | null | undefined) => (box ?? '').trim().toLowerCase();
/** The same box, however its id is written; a box not known yet is no box. */
export const sameBox = (a: string | null | undefined, b: string | null | undefined): boolean => boxId(a) !== '' && boxId(a) === boxId(b);
let usable: Map<string, string[]> | null = null;
const usableByBox = (): Map<string, string[]> => {
  if (usable) return usable;
  usable = new Map();
  try {
    const kept = JSON.parse(localStorage.getItem(USABLE_KEY) ?? 'null') as unknown;
    if (kept && typeof kept === 'object' && !Array.isArray(kept)) {
      for (const [box, ids] of Object.entries(kept)) {
        if (Array.isArray(ids)) usable.set(box, ids.filter((id): id is string => typeof id === 'string'));
      }
    }
  } catch { /* damaged or no storage: nothing is known */ }
  return usable;
};
/**
 * Called with every wallet read, before it is shown. `box` is the box that was asked. A channel it no longer
 * lists is forgotten, so a later one with the same id starts anew. A box not known yet keeps nothing.
 */
export function rememberUsable(w: WalletOverview, box: string | null | undefined): void {
  const id = boxId(box);
  if (!id) return;
  const all = usableByBox();
  const before = all.get(id) ?? [];
  const next = w.channels.filter((c) => c.active || before.includes(c.channel_id)).map((c) => c.channel_id).slice(0, MAX_USABLE);
  if (next.length === before.length && next.every((c) => before.includes(c))) return;
  // The box read last stands last; the oldest is let go.
  all.delete(id);
  if (next.length > 0) all.set(id, next);
  for (const oldest of [...all.keys()].slice(0, Math.max(0, all.size - MAX_BOXES))) all.delete(oldest);
  try { localStorage.setItem(USABLE_KEY, JSON.stringify(Object.fromEntries(all))); } catch { /* known until the app closes */ }
}
export function resetUsableChannelsForTests(o: { keepStored?: boolean } = {}): void {
  usable = null;
  if (!o.keepStored) localStorage.removeItem(USABLE_KEY);
}

/** Whole sats; or the money is there and its channel is only waiting for its connection; or not known. */
export type SpendNow = number | 'connecting' | null;

/**
 * What the person can spend now, from the host's `lightning_spendable_sats` only (whole sats,
 * shown as is). Unknown, never 0, when the field is missing or null, or when the box is not
 * ready for money (offline or not caught up).
 *
 * The box counts only channels it can use this moment. When it counts 0 because none of them is connected,
 * and one that worked before still holds money of ours, that is no figure: the money is there. While the box
 * itself is not known, which of the two it is cannot be said either: not known.
 */
export function spendNow(w: WalletOverview | null, moneyBlocked: boolean, box: string | null | undefined): SpendNow {
  if (!w || moneyBlocked) return null;
  const n = w.lightning_spendable_sats;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return null;
  if (n > 0 || w.channels.some((c) => c.active)) return n;
  const away = w.channels.filter((c) => c.local_balance_msat > 0);
  if (away.length === 0) return n;
  const id = boxId(box);
  if (!id) return null;
  const known = usableByBox().get(id) ?? [];
  return away.some((c) => known.includes(c.channel_id)) ? 'connecting' : n;
}

/**
 * The avatar menu's figure next to "Wallet": the Wallet page headline's own ({@link spendNow}),
 * and none while this app holds its sends (the headline shows no figure then either). Never the
 * legacy `balance_msat`, which the host documents as not a spendable balance.
 */
export function menuSpendNow(w: WalletOverview | null, notReady: boolean, held: boolean, box: string | null | undefined): SpendNow {
  return held ? null : spendNow(w, notReady, box);
}

/** Coins on the chain that a channel could use: shown only when the host reports more than 0. */
export function onchainMore(w: WalletOverview | null, moneyBlocked: boolean): number | null {
  if (!w || moneyBlocked) return null;
  const n = w.onchain_spendable_sats;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Money the box holds that cannot be used now, each part as the box names it: coming in on the chain, in a
 * channel that is closing, held back for channel fees, or in a channel of ours that cannot be used this moment
 * (still opening, or its other end away). Only parts above 0; they are not added up, because the box's parts can
 * overlap. A disputed claim is not one of them: it may never come. Nothing while the figures are not from now.
 */
export type WaitingPart = { what: 'pending' | 'closing' | 'reserve' | 'channel'; sats: number };
export function waitingMoney(w: WalletOverview | null, moneyBlocked: boolean): WaitingPart[] {
  if (!w || moneyBlocked) return [];
  const idle = w.channels.filter((c) => !c.active && Number.isSafeInteger(c.local_balance_msat) && c.local_balance_msat > 0).reduce((n, c) => n + c.local_balance_msat, 0);
  const parts: [WaitingPart['what'], number | null | undefined][] = [['pending', w.onchain_pending_sats], ['closing', w.closing_sats], ['reserve', w.anchor_reserve_sats], ['channel', Math.floor(idle / 1000)]];
  return parts.flatMap(([what, n]) => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? [{ what, sats: n }] : []));
}

// ---- channels ----------------------------------------------------------------

/** One channel in plain words. */
export function channelWords(c: Channel): { state: 'open' | 'offline'; title: string; line: string } {
  if (c.active) {
    return {
      state: 'open',
      title: tr('caOpen'),
      line: tr('caYouCanSendUpToAndReceiveUpTo', fmtAmount(c.local_balance_msat, 'down'), fmtAmount(c.remote_balance_msat, 'down')),
    };
  }
  return {
    state: 'offline',
    title: tr('caNotUsableNow'),
    line: tr('caTheirNodeIsOfflineOrTheChannelIsStill'),
  };
}

/** Channels to show: usable ones first, then by what you can send. */
export const sortedChannels = (cs: Channel[]): Channel[] =>
  [...cs].sort((a, b) => Number(b.active) - Number(a.active) || b.local_balance_msat - a.local_balance_msat || a.channel_id.localeCompare(b.channel_id));

// ---- on-chain receive --------------------------------------------------------

/**
 * A BIP 21 `bitcoin:` request for the QR. The address text stays the source
 * of truth. On-chain amounts are whole sats; `null` when the amount has less.
 */
export function bitcoinUri(address: string, msat: number | null): string | null {
  if (msat === null) return `bitcoin:${address}`;
  if (msat <= 0 || msat % 1000 !== 0) return null;
  const sats = msat / 1000;
  const whole = Math.floor(sats / 100_000_000);
  const frac = String(sats % 100_000_000).padStart(8, '0').replace(/0+$/, '');
  return `bitcoin:${address}?amount=${whole}${frac ? `.${frac}` : ''}`;
}

// ---- send: what the owner pasted --------------------------------------------

export type Recipient =
  | { kind: 'invoice'; text: string }
  | { kind: 'node'; pubkey: string }
  | { kind: 'onchain' }
  | { kind: 'unknown' };

const BILL = /^(lightning:)?ln[a-z0-9]+$/i;
/** Which way a pasted recipient pays. Only the host's decode is trusted for an invoice. */
export function readRecipient(input: string): Recipient {
  const v = input.trim();
  if (!v) return { kind: 'unknown' };
  if (BILL.test(v)) return { kind: 'invoice', text: v };
  if (/^0[23][0-9a-f]{64}$/i.test(v)) return { kind: 'node', pubkey: v.toLowerCase() };
  // A code with both an address on the chain and a bill: the bill is the part this app can pay.
  const both = /^bitcoin:[^?]*\?(.*)$/i.exec(v);
  for (const part of both ? both[1].split('&') : []) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).toLowerCase() !== 'lightning') continue;
    let bill = part.slice(at + 1);
    try { bill = decodeURIComponent(bill); } catch { /* as written */ }
    if (BILL.test(bill)) return { kind: 'invoice', text: bill };
  }
  if (/^(bitcoin:)?(bc1|tb1|bcrt1|[13mn2])[a-z0-9]{20,90}(\?.*)?$/i.test(v)) return { kind: 'onchain' };
  return { kind: 'unknown' };
}

// ---- activity ----------------------------------------------------------------

export type ActivityKind = 'message' | 'call' | 'file' | 'payment' | 'invoice';
export type Activity = {
  id: string;
  at: number;
  kind: ActivityKind;
  direction: 'in' | 'out';
  /** As the node or host reported it; `null` when not known yet. */
  msat: number | null;
  /** A contact node id or room id, when there is one. */
  who: string | null;
  label: string;
  /** Payments and invoices: settled, waiting, failed… */
  status?: string;
};

export type KindFilter = 'all' | 'messages' | 'calls' | 'payments';
export type DirectionFilter = 'all' | 'in' | 'out';

const CALL_LABEL: Record<number, string> = {
  get [CALL_OFFER]() { return t('uiCall'); },
  get [CALL_ANSWER]() { return t('extraAnsweredACall'); },
  get [CALL_ICE]() { return t('extraCallSetup'); },
  get [CALL_HANGUP]() { return t('callEnded'); },
};

/** Paid messages, calls and files, from the node's history with one contact or room. */
export function messageActivity(messages: Message[], own: string): Activity[] {
  const me = own.toLowerCase();
  return messages
    .filter((m) => (m.payment_amount_msat ?? 0) > 0)
    .map((m): Activity => {
      const out = m.sender.toLowerCase() === me;
      const kind: ActivityKind = isCallTrafficKind(m.kind) ? 'call' : m.kind === 200 ? 'file' : 'message';
      return {
        id: `m:${m.id}`,
        at: m.timestamp,
        kind,
        direction: out ? 'out' : 'in',
        msat: m.payment_amount_msat,
        who: (out ? m.recipient : m.sender).toLowerCase(),
        label: kind === 'call' ? CALL_LABEL[m.kind] ?? t('uiCall') : kind === 'file' ? (out ? t('extraSentAFile') : t('extraReceivedAFile')) : out ? t('extraMessageSent') : t('extraMessageReceived'),
      };
    });
}

/** Everything, newest first, each item once. */
export function mergeActivity(...lists: Activity[][]): Activity[] {
  const byId = new Map<string, Activity>();
  for (const list of lists) for (const a of list) byId.set(a.id, a);
  return [...byId.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

/** What one person and one day moved one way, or one payment or request on its own. */
export type Gathered = {
  id: string; at: number; who: string | null; direction: 'in' | 'out';
  what: 'messages' | 'calls' | 'one';
  /** How many messages; null when the day may hold more than was read, and for calls. */
  count: number | null;
  /** The sum, or null when it is not known: no figure then, never a part of one. */
  msat: number | null;
  /** The sum leaves out fees that were not told. */
  plusFee: boolean;
  /** The one item of a row of its own: its state is said, and it is never added to another. */
  item?: Activity;
};

/**
 * Messages and calls gathered per person, day and direction, newest first. A payment or a request stands alone,
 * so one that failed or is not known is never in the same sum as money that moved.
 * `cost`: what an own message cost in all, null when the fee was never told.
 * `readFrom`: for a person whose history was read only in part, the oldest time that was read; the day it falls
 * on may hold more, so that row says neither a number nor a sum.
 */
export function gatherActivity(items: Activity[], cost: (messageId: string) => number | null, readFrom: (who: string) => number | null = () => null): Gathered[] {
  const day = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  const rows = new Map<string, Gathered>(), out: Gathered[] = [];
  for (const a of items) {
    if (a.kind === 'payment' || a.kind === 'invoice' || !a.who) { out.push({ id: a.id, at: a.at, who: a.who, direction: a.direction, what: 'one', count: null, msat: a.msat, plusFee: false, item: a }); continue; }
    const what = a.kind === 'call' ? 'calls' : 'messages', key = `${a.who}|${day(a.at)}|${what}|${a.direction}`;
    const whole = a.direction === 'out' && what === 'messages' ? cost(a.id.replace(/^m:/, '')) : null;
    const from = readFrom(a.who), partial = from !== null && day(a.at) <= day(from);
    let row = rows.get(key);
    if (!row) { row = { id: key, at: a.at, who: a.who, direction: a.direction, what, count: what === 'messages' ? 0 : null, msat: 0, plusFee: false }; rows.set(key, row); out.push(row); }
    row.at = Math.max(row.at, a.at);
    if (row.count !== null) row.count = partial ? null : row.count + 1;
    row.msat = row.msat === null || partial || a.msat === null ? null : row.msat + (whole ?? a.msat);
    if (a.direction === 'out' && whole === null) row.plusFee = true;
  }
  return out.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export function filterActivity(items: Activity[], kind: KindFilter, direction: DirectionFilter): Activity[] {
  return items.filter((a) =>
    (kind === 'all'
      || (kind === 'messages' && (a.kind === 'message' || a.kind === 'file'))
      || (kind === 'calls' && a.kind === 'call')
      || (kind === 'payments' && (a.kind === 'payment' || a.kind === 'invoice')))
    && (direction === 'all' || a.direction === direction));
}

/**
 * Money that moved in the listed items. An invoice counts once it is paid; a
 * payment counts as sent once it settled. A payment whose result is not known
 * yet is kept apart (`unknown`), and a failed one is final at 0 paid.
 */
export function activityTotals(items: Activity[]): { in: number; out: number; unknown: number } {
  let inMsat = 0;
  let outMsat = 0;
  let unknownMsat = 0;
  for (const a of items) {
    if (a.msat === null || (a.kind === 'invoice' && a.status !== 'paid')) continue;
    if (a.kind === 'payment' && a.status === 'failed') continue;
    if (a.kind === 'payment' && a.status !== 'settled') { unknownMsat += a.msat; continue; }
    if (a.direction === 'in') inMsat += a.msat;
    else outMsat += a.msat;
  }
  return { in: inMsat, out: outMsat, unknown: unknownMsat };
}

// ---- payments and invoices made on this device ------------------------------
//
// The node lists messages but not its Lightning payments, so the app keeps a
// small local log of the ones made here: amounts and status only (an invoice we
// issued keeps its text, so its status can be read; a bill paid here keeps its
// text only until its result is known). It never gates a payment.

export type LoggedActivity = Activity & {
  /** Invoices we issued: the invoice itself, to read whether it was paid. A payment not final yet: the bill it paid, to read the box's own record of it. */
  bolt11?: string;
  expiresAt?: number;
  /** The box it was made at. Older entries have none. */
  box?: string;
  /** A payment not final when logged: its ledger id in the box's book, to read its outcome later. */
  pendingId?: string;
  /** A request we made: when the box said, after its time ran out, that it was still not paid. */
  readLate?: number;
  /** A payment of a bill: that bill's payment hash. The box has one payment under it, so one row at most is paid by it. */
  hash?: string;
  /**
   * A try at a bill whose answer was lost: nothing says yet that it left this box. Kept out of every list and
   * sum until the box's own record of the bill says that it did; forgotten after {@link UNPROVEN_KEEP_MS}.
   */
  unproven?: true;
  /** A payment its box was asked about and cannot tell the end of: its book no longer holds its line, and no bill was kept to ask by. */
  untold?: true;
  /** A row that turned out to tell a payment another row of the same bill tells: it is in no list and no sum. */
  twin?: true;
};
/** How long a try that nothing proves is kept to be asked about. */
export const UNPROVEN_KEEP_MS = 14 * 86_400_000;

const LOG_KEY = 'bitsov.wallet.activity.v1';
const LOG_MAX = 300;

function loadLog(): LoggedActivity[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(LOG_KEY) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter((a): a is LoggedActivity => !!a && typeof a === 'object' && typeof (a as Activity).id === 'string' && typeof (a as Activity).at === 'number')
      : [];
  } catch {
    return [];
  }
}

const log = createRoot(() => {
  const [items, setItems] = createSignal<LoggedActivity[]>(loadLog());
  return { items, setItems };
});

function saveLog(next: LoggedActivity[]) {
  const kept = next.filter((a) => !a.unproven || a.at > Date.now() - UNPROVEN_KEEP_MS).sort((a, b) => b.at - a.at).slice(0, LOG_MAX);
  log.setItems(kept);
  try {
    globalThis.localStorage?.setItem(LOG_KEY, JSON.stringify(kept));
  } catch {
    /* private mode: kept for this session */
  }
}

export const loggedActivity = (): LoggedActivity[] => log.items();

/** What a payment row keeps of the bill it paid: its hash, and the bill itself only while the result is not final. */
const billOf = (bolt11: string | undefined, open: boolean): Pick<LoggedActivity, 'bolt11' | 'hash'> => {
  const hash = bolt11 ? invoicePaymentHash(bolt11) : null;
  return { ...(hash ? { hash } : {}), ...(bolt11 && open ? { bolt11 } : {}) };
};

/**
 * A try at a bill whose answer never came: it may have left, or not. Logged out of sight ({@link LoggedActivity.unproven}),
 * so that the box's own record of the bill can be asked about later. Null for a bill whose hash cannot be read:
 * nothing could ever be asked about it.
 */
export function lostBill(bolt11: string, msat: number, who: string | null, at: number): LoggedActivity | null {
  const hash = invoicePaymentHash(bolt11);
  // Made as every other row of a bill is, then marked: no answer, so its result is not known and it is not shown.
  const row = hash ? artifactActivity({ id: '', at, type: 'payment', invoice: bolt11, receipt: { method: 'invoice', amount_msat: msat, status: 'pending', paid_at_ms: at } }, who) : null;
  return row && hash ? { ...row, id: `p:lost:${at}:${hash.slice(0, 16)}`, status: 'unknown', unproven: true } : null;
}

/** A payment or invoice card, as one log entry. `who`: the contact it was made with. */
export function artifactActivity(a: Artifact, who: string | null): LoggedActivity | null {
  if (a.type === 'payment') {
    const r = a.receipt;
    return {
      // Keyed by its ledger id when the box gave one, so a later outcome finds this row and no other.
      id: r.pending_id ? `p:${r.pending_id}` : `p:${r.method}:${r.paid_at_ms}:${r.amount_msat}`,
      ...(r.pending_id ? { pendingId: r.pending_id } : {}),
      at: r.paid_at_ms || a.at,
      kind: 'payment',
      direction: 'out',
      msat: r.amount_msat,
      who,
      label: r.method === 'invoice' ? 'Paid an invoice' : 'Paid a node directly',
      status: r.status,
      ...billOf(a.invoice, r.status !== 'settled' && r.status !== 'failed'),
    };
  }
  if (a.type === 'invoice') {
    const inv = a.invoice;
    return {
      id: `i:${inv.bolt11.slice(0, 120)}`,
      at: a.at,
      kind: 'invoice',
      direction: 'in',
      msat: inv.amount_msat,
      who,
      label: inv.note ? `Invoice · ${inv.note}` : 'Invoice',
      status: 'waiting',
      bolt11: inv.bolt11,
      expiresAt: inv.expires_at_ms,
    };
  }
  return null;
}

/** Entries made at this box. A try that nothing proves is not one of them. */
export const ofBox = (items: LoggedActivity[], box: string): LoggedActivity[] => items.filter((a) => sameBox(a.box, box) && !a.unproven && !a.twin);
/** Older entries that never said their box: nobody can tell whose they are, so they are in no sum and no list of this box's. */
export const ofNoBox = (items: LoggedActivity[]): LoggedActivity[] => items.filter((a) => !a.box && !a.unproven && !a.twin).sort((a, b) => b.at - a.at);

/** Add entries not logged yet, with the box they were made at. An entry already logged keeps its status. */
export function logActivity(added: LoggedActivity[], box?: string | null) {
  const entries = boxId(box) ? added.map((a) => ({ ...a, box: boxId(box) })) : added;
  const known = new Set(log.items().map((a) => a.id));
  const fresh = entries.filter((a) => !known.has(a.id));
  if (fresh.length) saveLog([...log.items(), ...fresh]);
}

/**
 * What the box's book now records about a payment logged while not final. Forward only:
 * a row not known yet becomes settled, never back, and only a row that carries its ledger
 * id (an older row stays as it is). The book cannot tell a failure from a second attempt at
 * a payment already made, so "did not go through" never comes from here: it comes from the
 * send's own reply, or from a check that found the payment failed ({@link endPayment}).
 */
export function updatePayment(pendingId: string, outcome: string) {
  if (outcome !== 'settled') return;
  const items = log.items();
  const i = items.findIndex((a) => a.kind === 'payment' && a.pendingId === pendingId);
  if (i < 0 || items[i].status === 'settled' || items[i].status === 'failed') return;
  const next = [...items];
  next[i] = { ...items[i], status: outcome };
  saveLog(next);
}

const final = (a: Activity) => a.status === 'settled' || a.status === 'failed';

/**
 * A logged payment ends, on proof only: the box's own record of its bill, or a check that found it failed for
 * good. Forward only: a row that is final stays as it is. Its bill is not kept past its end.
 * `msat`: what the box says was sent, when it says.
 */
export function endPayment(id: string, outcome: 'settled' | 'failed', msat?: number | null) {
  const items = log.items();
  const i = items.findIndex((a) => a.kind === 'payment' && a.id === id);
  if (i < 0 || final(items[i])) return;
  const { bolt11: _bill, unproven: _shown, untold: _untold, ...kept } = items[i];
  const next = [...items];
  next[i] = { ...kept, status: outcome, ...(outcome === 'settled' && typeof msat === 'number' && msat > 0 ? { msat } : {}) };
  saveLog(next);
}

/**
 * What the box's own record of a bill proves about the payment logged here (`record`: its answer for exactly this
 * bill's hash). Paid: the box has a payment it sent under that hash, settled. Not paid: only when a check has just
 * found the payment the host held failed for good (`checkFailed`), and the box dates its failure at or after this
 * payment left, by its own clock (`boxOffset`: the box's clock minus this device's; not known, nothing is proven).
 * Anything else proves nothing.
 */
export function billOutcome(a: LoggedActivity, record: PaymentRecord | undefined, o: { checkFailed: boolean; boxOffset: number | null }): 'settled' | 'failed' | 'before' | null {
  if (!record || record.direction !== 'sent') return null;
  // A try whose answer was lost is paid by the box's payment only if the box dates that at or after the try left:
  // one it settled before is an earlier payment of the same bill, and this press paid nothing again.
  if (record.state === 'settled' && lostTry(a)) return o.boxOffset === null || record.at_ms === null ? null : record.at_ms >= Math.floor((a.at + o.boxOffset) / 1000) * 1000 ? 'settled' : 'before';
  if (record.state === 'settled') return 'settled';
  if (record.state !== 'failed' || !o.checkFailed || o.boxOffset === null || record.at_ms === null) return null;
  // The box dates its records in whole seconds.
  return record.at_ms >= Math.floor((a.at + o.boxOffset) / 1000) * 1000 ? 'failed' : null;
}

/** The box's own record says this try left: it is shown from now on, its result still not known. */
export function billLeft(id: string) {
  const items = log.items();
  const i = items.findIndex((a) => a.id === id && a.unproven);
  if (i < 0) return;
  const { unproven: _shown, ...kept } = items[i];
  const next = [...items];
  next[i] = kept;
  saveLog(next);
}
/** A try at a bill whose answer was lost: only such a row is made here, not from a card. */
export const lostTry = (a: Pick<LoggedActivity, 'id'>): boolean => a.id.startsWith('p:lost:');
/**
 * A row that tells the same payment as another row of its bill: the box has one payment under a bill's hash.
 * A try whose answer was lost goes; a row made from a card stays, out of every list and sum, so it is not made again.
 */
export function endTwin(id: string) {
  const items = log.items();
  const i = items.findIndex((a) => a.id === id && a.kind === 'payment');
  if (i < 0) return;
  if (lostTry(items[i])) { saveLog(items.filter((_, j) => j !== i)); return; }
  if (items[i].twin) return;
  const { bolt11: _bill, unproven: _shown, untold: _untold, ...kept } = items[i];
  const next = [...items];
  next[i] = { ...kept, status: 'settled', twin: true };
  saveLog(next);
}
/** Its box cannot tell how this payment ended: it leaves what is not finished for the list, its result not known. */
export function markUntold(id: string) {
  const items = log.items();
  const i = items.findIndex((a) => a.id === id && a.kind === 'payment');
  if (i < 0 || final(items[i]) || items[i].untold || items[i].bolt11) return;
  const next = [...items];
  next[i] = { ...items[i], untold: true };
  saveLog(next);
}
/** Another row of the same box already says the payment under this bill's hash was made: the box has only one. */
export const paidTwin = (items: LoggedActivity[], a: LoggedActivity): boolean =>
  !!a.hash && items.some((x) => x.id !== a.id && x.kind === 'payment' && !x.unproven && x.status === 'settled' && x.hash === a.hash && sameBox(x.box, a.box));
/** Another row of this box tells a payment of this bill that did not fail: a new try at it is not a second payment. */
export const billTold = (items: LoggedActivity[], box: string, hash: string, except?: string): boolean =>
  items.some((x) => x.id !== except && x.kind === 'payment' && !x.twin && x.status !== 'failed' && x.hash === hash && sameBox(x.box, box));
/** Which of a bill's rows is paid when the box says it was: the one with its ledger id, else the oldest that is not a lost try, else the oldest. */
export const payFirst = (a: LoggedActivity, b: LoggedActivity): number =>
  Number(!a.pendingId) - Number(!b.pendingId) || Number(lostTry(a)) - Number(lostTry(b)) || a.at - b.at;

/** The chat card of a payment that ended on such proof, by its ledger id or by the bill it paid; null when this card is not it or is final. */
export function endPaymentCard(a: Artifact, of: { pendingId?: string; bolt11?: string }, outcome: 'settled' | 'failed'): Artifact | null {
  if (a.type !== 'payment' || a.receipt.status === 'settled' || a.receipt.status === 'failed') return null;
  const same = (of.pendingId !== undefined && a.receipt.pending_id === of.pendingId) || (of.bolt11 !== undefined && a.invoice === of.bolt11);
  return same ? { ...a, receipt: { ...a.receipt, status: outcome } } : null;
}

/**
 * The chat card for the same payment, moved the same way as its row: forward to settled only
 * when the box's book says settled (a proven payment above 0), and never back. Returns the
 * updated card, or null when this card is not that payment or is already final.
 */
export function settleCard(a: Artifact, pendingId: string, outcome: string): Artifact | null {
  if (outcome !== 'settled' || a.type !== 'payment' || a.receipt.pending_id !== pendingId) return null;
  if (a.receipt.status === 'settled' || a.receipt.status === 'failed') return null;
  return { ...a, receipt: { ...a.receipt, status: 'settled' } };
}

/** Payment cards whose outcome the box's book can still tell: their ledger ids. */
export const openPaymentCards = (all: Artifact[]): string[] =>
  all.flatMap((a) => (a.type === 'payment' && a.receipt.pending_id && a.receipt.status !== 'settled' && a.receipt.status !== 'failed' ? [a.receipt.pending_id] : []));

/** Payments logged here whose outcome the box's book can still tell. */
export const openPayments = (items: LoggedActivity[]): LoggedActivity[] =>
  items.filter((a) => a.kind === 'payment' && !!a.pendingId && a.status !== 'settled' && a.status !== 'failed');

/** Whether this row is money that moved: a request only once it was paid, a payment only once it settled. */
export const moneyMoved = (a: Activity): boolean => a.kind === 'invoice' ? a.status === 'paid' : a.kind !== 'payment' || a.status === 'settled';

/** Payments logged at this box that are not final and keep their bill, shown or not: the box's own record of that bill can be read. */
export const openBills = (items: LoggedActivity[], box: string): LoggedActivity[] => items.filter((a) => a.kind === 'payment' && !!a.bolt11 && !final(a) && sameBox(a.box, box));

/** A payment may still land this long after a request's time ran out. */
const AFTER_EXPIRY_MS = 60_000;
/** A request whose time, and the moment after it, has run out. */
export const ranOut = (a: LoggedActivity, now: number): boolean => (a.expiresAt ?? 0) <= now - AFTER_EXPIRY_MS;

/**
 * What the node now says about an invoice we issued. "Still not paid", said after its time ran out, is kept
 * ({@link LoggedActivity.readLate}): only then is the request expired, and it is not asked about again.
 */
export function updateInvoice(id: string, status: InvoiceStatus, now = Date.now()) {
  const items = log.items();
  const i = items.findIndex((a) => a.id === id);
  if (i < 0 || status.state === 'unknown') return;
  const late = status.state === 'waiting' && ranOut(items[i], now) && !items[i].readLate;
  if (items[i].status === status.state && !late) return;
  const next = [...items];
  next[i] = { ...items[i], status: status.state, msat: status.state === 'paid' ? status.amount_msat : status.amount_msat ?? items[i].msat, ...(late ? { readLate: now } : {}) };
  saveLog(next);
}

/**
 * Invoices whose outcome is still open: worth reading again. One whose time ran out stays among them until the
 * box has answered for it once after that: it may have been paid while nobody was looking.
 */
export const openInvoices = (items: LoggedActivity[], now: number): LoggedActivity[] =>
  items.filter((a) => a.kind === 'invoice' && a.bolt11 && a.status === 'waiting' && (!ranOut(a, now) || !a.readLate));

/** Tests only. */
export function resetActivityLog() {
  saveLog([]);
}

/** Translate legacy persisted labels at display time; never translate invoice notes. */
export function activityLabel(a: Activity): string {
  if (a.kind === 'payment') {
    const invoice = a.label === 'Paid an invoice';
    if (invoice || a.label === 'Paid a node directly') {
      // Only a settled payment is "Paid"; 'failed' is final and booked as 0 paid.
      if (a.status === 'settled') return t(invoice ? 'walletPaidInvoice' : 'walletPaidDirect');
      if (a.status === 'failed') return t(invoice ? 'walletInvoicePaymentDidNotGoThrough' : 'walletDirectPaymentDidNotGoThrough');
      return t(invoice ? 'walletInvoicePaymentResultUnknown' : 'walletDirectPaymentResultUnknown');
    }
  }
  if (a.kind === 'invoice') {
    if (a.label === 'Invoice') return t('uiInvoice');
    if (a.label.startsWith('Invoice · ')) return t('walletInvoiceNote', a.label.slice('Invoice · '.length));
  }
  return a.label;
}

/** Plain words for a payment or invoice status. */
export function statusWords(a: Activity, now: number): string | null {
  if (a.kind === 'invoice') {
    if (a.status === 'paid') return t('extraReceived');
    if (a.status === 'failed') return t('extraNotPaid');
    const expires = (a as LoggedActivity).expiresAt;
    if (!expires || expires >= now) return t('extraWaitingToBePaid');
    // Its time ran out. Expired only once the box has said since that it was not paid; until then it is not known.
    return (a as LoggedActivity).readLate || !(a as LoggedActivity).bolt11 ? t('extraExpired') : tr('caInvoiceStateUnknown');
  }
  if (a.kind === 'payment') {
    const l = a as LoggedActivity;
    // Nothing more can be asked about it: its box cannot tell, or it kept neither its ledger id nor its bill.
    if (a.status !== 'settled' && a.status !== 'failed' && (l.untold || (!l.pendingId && !l.bolt11))) return t('notDoneUnknown');
    return a.status === 'settled' ? t('extraPaid') : a.status === 'failed' ? t('extraFailed') : t('extraInProgress');
  }
  return null;
}

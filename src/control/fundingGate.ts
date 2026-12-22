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
 * The ceiling, in one place.
 *
 * Invariant: what the box can end up holding is never above the ceiling. The box holds what a
 * wallet reading shows plus whatever may still come in for requests this app made (its holds).
 * So the room is: ceiling − (wallet by a reading asked after the last release) − (every hold
 * still kept). `fundingGate` is the only place that number is computed.
 *
 * - Readings are ordered by when they were asked (`askSeq`). A reading asked before the last
 *   release may lack sats whose hold is gone; it is stale and gives no room (`fundingGate` with
 *   its `askedSeq`). The funding calls read again instead.
 * - A hold is taken before its request is sent, one funding call at a time.
 * - A hold is released only by `release(hold, proof)`, and only when `proves` accepts the proof for
 *   that hold by its own identity. A proof that nothing was made removes it at once; every other
 *   proof marks it settled, and the next wallet reading asked after that removes it (the reading
 *   then holds whatever came in).
 * - Each hold names its box; it counts only there (`openInvoiceMsat`). A request goes to the box
 *   that was current as it was sent, so that is where anything for it arrives.
 *
 * Every release, and what proves that nothing more can arrive for that hold:
 *
 * | Hold | Released when | Proof, by the hold's own identity |
 * |---|---|---|
 * | any request not yet sent | the box changed while it waited, or the app stopped before it was sent (checked as each run starts) | `not-sent`: it has no `sentAtMs` (stamped just before sending) |
 * | any request sent | the host or the box refused it | `refused`: `provenNothingMade` on that request's own error |
 * | invoice | paid or failed | `invoice-ended`: the activity log row with this invoice's id (its bolt11) |
 * | invoice | past its expiry | `expired`, checked as each reading is asked: at or after the expiry the box gave (or 1 h after the failure, past the 3600 s the host asks for) |
 * | gift | received | `gift-received`: that box's status for this payment hash, asked and answered while it was the box |
 * | gift | past the offer's end | `expired`: the box never lets a gift invoice outlive its offer; an offer without an end is refused before any request |
 * | deposit start, answered (or its target adopted) | the box's deposit state | `box-state`: a read of this box sent after its answer was applied, showing its one target funded, or showing another answered start's target. A target nobody here knows keeps it: that may be a start with no answer written late, and this hold is its room |
 * | deposit start, no answer | never by time or by any state read | none by time: the box gives no deadline. A start may be written at any point after the app gave up (node `handlers/onboarding.rs:156-213`: no timeout on the route; `get_funding_address` at :194 is a blocking wallet call and the upsert at :210 commits once sent, whatever the client does; the host's 15 s limit, `remote_access.rs:2703`, only ends its own wait). It ends by `later-start`, `never-shown`, or its target is adopted (below) |
 * | deposit start, no answer | the box shows a target this app never learned (`bitsov.funding-targets`), for its amount | adopted: it takes that address and is from then on judged as answered (`box-state`) |
 * | deposit start, answered or not | a later start answered | `later-start`: a start sent after this one was answered or failed, and answered: the box wrote the later one after it. One with no answer may still be written after that: its amount is kept (`bitsov.funding-let-go`), and the page never shows an address this app never learned for that amount, nor a learned one whose hold ended (`addressShown`); it offers "Try again" instead, so nothing can be paid to it through this app |
 * | deposit start, no answer | the person presses "Try again" (`unansweredStart` shows the line) | `never-shown`: its amount is kept as for `later-start`, so the page never shows the address the box may still give it (`addressShown`). The new start takes its own room |
 * | box change, restart | never by themselves | a restart keeps every hold whose request was sent (`orphan`; a deposit start becomes one with no answer); one never sent is let go first (`not-sent`), before any is kept as lasting |
 *
 * A deposit has no expiry: the box waits for its target until it is funded or replaced.
 */
type HoldKind = 'invoice' | 'gift' | 'deposit' | 'sending';
/**
 * `gen`: this hold's own generation; a reconciliation marks only the generation it asked about.
 * `settledSeq`: the last reading asked when its settlement became known; only a later reading releases it.
 */
/**
 * `lifeMs`, `endMs`: for a hold whose request is out, its full lifetime and the latest it may end (a gift's offer end).
 * `orphan`: its request was out when an earlier run of the app stopped; its lifetime was restarted once.
 */
/** `started`: a deposit start the box answered; `address`: the target's address in that answer, if it gave one.
 *  `sentAtMs`: when its request was sent (none: never sent). `answeredRead`: the deposit-state reads sent in this
 *  run before its answer was applied; a later one shows this start or a newer one. */
type Hold = { id: string; kind: HoldKind; msat: number; expiresAtMs: number; hash?: string; nodeId?: string; gen?: string; settledSeq?: number;
  lifeMs?: number; endMs?: number; orphan?: boolean; started?: true; address?: string; sentAtMs?: number; answeredRead?: number };
let holdCounter = 0;
const newGen = () => `${Date.now().toString(36)}.${(holdCounter += 1).toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
const HOLDS_KEY = 'bitsov.funding-holds';
/** How long a request with no known answer keeps its room. */
const UNKNOWN_HOLD_MS = 3_600_000;
/**
 * A deposit target has no end of its own: the node waits for it until it is funded or a newer start
 * replaces it (`/onboarding/start` keeps one record per box, and nothing else ends or cancels it).
 * So its hold has no expiry; it ends only when the box shows it funded or no longer its target.
 */
const NEVER = Number.MAX_SAFE_INTEGER;
/** Its start was answered: the box worked on it before any start sent after that answer. */
const answered = (h: Hold) => h.kind === 'deposit' && h.started === true;
const FUND_START_PENDING = 'sending:fundStart:';
/** Deposit-state reads sent in this run, in order (`answeredRead`). */
let stateReads = 0;
/**
 * Every deposit address this app learned as a start's own (answered or adopted), per box, kept after its hold
 * ends: a target shown later that is in it is not a start with no answer written late.
 */
const TARGETS_KEY = 'bitsov.funding-targets';
function knownTargets(box: string): Set<string> {
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(TARGETS_KEY) ?? '{}') as Record<string, unknown>;
    const list = all[box];
    return new Set(Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : []);
  } catch { return new Set(); }
}
const sessionTargets = new Map<string, Set<string>>();
function learnTarget(box: string, address: string): void {
  const mine = sessionTargets.get(box) ?? new Set<string>();
  mine.add(address);
  sessionTargets.set(box, mine);
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(TARGETS_KEY) ?? '{}') as Record<string, string[]>;
    all[box] = [...new Set([...(Array.isArray(all[box]) ? all[box] : []), address])].slice(-50);
    globalThis.localStorage?.setItem(TARGETS_KEY, JSON.stringify(all));
  } catch { /* this session still knows */ }
}
const targetsOf = (box: string) => new Set([...knownTargets(box), ...(sessionTargets.get(box) ?? [])]);
/** The amounts (msat) of starts with no answer this app let go, per box: the box may still write any of them. */
const LET_GO_KEY = 'bitsov.funding-let-go';
const sessionLetGo = new Map<string, Set<number>>();
function letGoOf(box: string): Set<number> {
  const out = new Set(sessionLetGo.get(box) ?? []);
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(LET_GO_KEY) ?? '{}') as Record<string, unknown>;
    const list = all[box];
    if (Array.isArray(list)) for (const m of list) if (typeof m === 'number') out.add(m);
  } catch { /* this session still knows */ }
  return out;
}
function letGo(box: string | undefined, msat: number): void {
  if (!box) return;
  const mine = sessionLetGo.get(box) ?? new Set<number>();
  mine.add(msat);
  sessionLetGo.set(box, mine);
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(LET_GO_KEY) ?? '{}') as Record<string, number[]>;
    all[box] = [...new Set([...(Array.isArray(all[box]) ? all[box] : []), msat])].slice(-50);
    globalThis.localStorage?.setItem(LET_GO_KEY, JSON.stringify(all));
  } catch { /* this session still knows */ }
}
type FundStateAnswer = { funded?: unknown; funding_address?: unknown; funding_amount_sats_required?: unknown } | null | undefined;

/** The only ways a hold may end (see the table above). */
type Proof =
  | { kind: 'not-sent' }
  | { kind: 'refused'; error: unknown }
  | { kind: 'invoice-ended'; id: string }
  | { kind: 'gift-received'; box: string; hash: string }
  | { kind: 'expired'; atMs: number }
  | { kind: 'box-state'; box: string; read: number; state: FundStateAnswer; answeredAddresses: ReadonlySet<string> }
  | { kind: 'later-start'; box: string; before: ReadonlySet<string | undefined> }
  | { kind: 'never-shown'; box: string };

/** Whether this proof shows that nothing more can arrive for this hold. */
function proves(h: Hold, p: Proof): boolean {
  switch (p.kind) {
    case 'not-sent': return h.kind === 'sending' && h.sentAtMs === undefined;
    case 'refused': return h.kind === 'sending' && provenNothingMade(p.error);
    case 'invoice-ended': return h.kind === 'invoice' && h.id === p.id;
    case 'gift-received': return h.kind === 'gift' && !!h.hash && h.hash === p.hash && h.nodeId === p.box;
    // Deposits have no expiry (`NEVER`), so time alone never ends one.
    case 'expired': return h.kind !== 'deposit' && h.expiresAtMs !== NEVER && h.expiresAtMs <= p.atMs;
    // One with no answer may still be written after the later one, but its address is then one no hold carries, and
    // the page never shows such an address (`addressShown`): nothing can be paid to it through this app.
    case 'later-start': return h.kind === 'deposit' && h.nodeId === p.box && p.before.has(h.gen);
    // The person pressed "Try again" on a start with no answer: its address was never learned here, and from now on no
    // hold carries it, so the page never shows it (`addressShown`).
    case 'never-shown': return h.kind === 'deposit' && h.nodeId === p.box && !h.started;
    case 'box-state': {
      if (h.kind !== 'deposit' || h.nodeId !== p.box) return false;
      // Only a start the box answered (or whose target was adopted): one with no answer may still be written at
      // any time, so no state proves it over. The read must show this start or a newer one: sent after its answer.
      if (!h.started || !((h.answeredRead ?? 0) < p.read)) return false;
      const st = p.state;
      // No record at all, after an answer: nothing proven.
      if (st === null || st === undefined) return false;
      // The box's one target is funded: if it is this start's, it is in the balance; if not, this one was replaced.
      if (st.funded === true) return true;
      // Replaced by another answered start's target. A target nobody here knows may be a start with no answer
      // written late: this hold stays, as room for it.
      const target = typeof st.funding_address === 'string' && st.funding_address ? st.funding_address : null;
      return target !== null && target !== h.address && p.answeredAddresses.has(target);
    }
  }
}

const [holds, setHolds] = createSignal<Hold[]>(readHolds());
/**
 * The saved holds, as a run of the app starts.
 * - Reading order starts again with each run, so a hold saved as settled counts as settled before
 *   this run's first reading (order 0): that reading, asked after it, releases it.
 * - A hold whose request was out when the last run stopped: the box may have made the request at any
 *   point until then, which is before now. Its lifetime starts again from now, once (never past a
 *   gift offer's end).
 */
function readHolds(): Hold[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(HOLDS_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((h) => h && typeof h.id === 'string' && typeof h.kind === 'string' && known(h.msat) > 0 && known(h.expiresAtMs) > 0)
        .map((h: Hold) => (h.settledSeq === undefined ? h : { ...h, settledSeq: 0 }))
        // Reads are counted again in this run: every read from now on is sent after every answer applied before.
        .map((h: Hold) => (h.answeredRead === undefined ? h : { ...h, answeredRead: 0 }))
        // A deposit start that was sent when the app stopped: the box may wait for it, as for one never answered. One
        // not yet sent (no `sentAtMs`: only queued) stays as it is, and `dropUnsent` lets it go as this run starts.
        .map((h: Hold) => (h.kind === 'sending' && h.id.startsWith(FUND_START_PENDING) && h.nodeId && h.sentAtMs !== undefined ? { ...h, kind: 'deposit' as const, expiresAtMs: NEVER, orphan: true } : h))
        .map((h: Hold) => (h.kind !== 'sending' || h.orphan || !h.lifeMs ? h
          : { ...h, orphan: true, expiresAtMs: Math.min(h.endMs ?? Infinity, Math.max(h.expiresAtMs, Date.now() + h.lifeMs)) }))
      : [];
  } catch { return []; }
}
/** Saves the holds as given: an expired hold stays until a reading releases it. */
function saveHolds(next: Hold[]): void {
  setHolds(next);
  try {
    if (next.length) globalThis.localStorage?.setItem(HOLDS_KEY, JSON.stringify(next));
    else globalThis.localStorage?.removeItem(HOLDS_KEY);
  } catch { /* this session still counts them */ }
}
// What this run read at its start is saved at once, so a restarted lifetime is restarted only once.
saveHolds(holds());
const putHold = (hold: Hold) => saveHolds([...holds().filter((h) => h.id !== hold.id), { ...hold, gen: hold.gen ?? newGen() }]);

/**
 * The one way a hold ends. Only a proof `proves` accepts for that exact hold (id and generation) counts.
 * Nothing made (`not-sent`, `refused`): removed now. Otherwise settled: the next reading asked after it removes it.
 */
function release(h: Hold, proof: Proof): boolean {
  if (!proves(h, proof)) return false;
  const same = (x: Hold) => x.id === h.id && x.gen === h.gen;
  if (proof.kind === 'not-sent' || proof.kind === 'refused') saveHolds(holds().filter((x) => !same(x)));
  else markSettled(same);
  // A start with no answer let go while the box may still write it: its amount is kept, so the page never shows an
  // address the box later gives for it (`addressShown`).
  if (h.kind === 'deposit' && h.started !== true && (proof.kind === 'later-start' || proof.kind === 'never-shown')) letGo(h.nodeId, h.msat);
  return true;
}
const releaseId = (id: string, proof: Proof) => { const h = holds().find((x) => x.id === id); return h ? release(h, proof) : false; };

/**
 * One deposit start at a time, from its request until its answer has been applied or the call has
 * failed. Turns are taken in the order the calls took their room. The host gives every request an
 * answer or an error within its own timeout (15 s), so a turn always ends; if the app stops
 * instead, the next run starts with no turn taken and the request's hold is an orphan
 * (`readHolds`). A start that failed without a proof that nothing was made becomes a deposit hold
 * with no answer: it has no end of its own, and ends only by a `box-state` proof (see the table).
 */
let depositTurn: Promise<void> = Promise.resolve();
/** Waits for the turn; the returned function ends it. */
function takeDepositTurn(): Promise<() => void> {
  let end!: () => void;
  const mine = new Promise<void>((resolve) => { end = resolve; });
  const before = depositTurn;
  depositTurn = before.then(() => mine);
  return before.then(() => end);
}

/**
 * Holds whose request is still out in this run: never released, whatever their expiry, since the box
 * may still make the request. If the app stops first, the next run restarts their lifetime (`readHolds`).
 */
const inFlight = new Set<string>();

/** Order of wallet readings, by when they were asked; and the reading that made the last release. */
let askSeq = 0;
let lastReleaseSeq = 0;

/** Marks the matching holds' settlement as known now. They keep counting until a later reading. */
function markSettled(match: (h: Hold) => boolean): void {
  if (!holds().some((h) => match(h) && h.settledSeq === undefined)) return;
  saveHolds(holds().map((h) => (match(h) && h.settledSeq === undefined ? { ...h, settledSeq: askSeq } : h)));
}

/** An invoice the activity log reports paid or failed is settled: known now. */
function noteLoggedSettlements(): void {
  const done = new Set(loggedActivity().filter((a) => a.kind === 'invoice' && (a.status === 'paid' || a.status === 'failed')).map((a) => a.id));
  for (const id of done) releaseId(id, { kind: 'invoice-ended', id });
}

/** One wallet reading, with the order it was asked in. */
export type WalletReading = { askedSeq: number; askedAtMs: number; wallet: WalletOverview | null; error?: unknown };

/** The refusal for an answer that arrived after the box changed: it is not this box's. */
const boxChanged = () => ({ code: BETA_CAP_UNREAD, message: t('fundCapUnread') });

/**
 * Reads the wallet and, with that reading, releases every hold whose end was known before it was
 * asked (settled earlier, or expired before it). Readings asked earlier become stale.
 *
 * `sameBox`: whether the box the caller began with is still the current one. The source reaches
 * whichever box is current when it is called, so it is checked as the read is sent and again on the
 * answer. A reading that is not that box's does nothing at all: it releases nothing, makes no other
 * reading stale and gives no wallet (no room, no balance on screen).
 */
export async function readWallet(read: () => Promise<WalletOverview>, sameBox: () => boolean = () => true): Promise<WalletReading> {
  noteLoggedSettlements();
  // Past its own expiry: settled now, so this reading (asked after) removes it.
  const nowMs = Date.now();
  for (const h of holds()) if (!inFlight.has(h.id)) release(h, { kind: 'expired', atMs: nowMs });
  const askedSeq = ++askSeq;
  const askedAtMs = Date.now();
  if (!sameBox()) return { askedSeq, askedAtMs, wallet: null, error: boxChanged() };
  let error: unknown;
  const wallet = await read().catch((e: unknown) => { error = e; return null; });
  if (wallet && !sameBox()) return { askedSeq, askedAtMs, wallet: null, error: boxChanged() };
  if (wallet) {
    const ends = (h: Hold) => !inFlight.has(h.id) && h.settledSeq !== undefined && h.settledSeq < askedSeq;
    if (holds().some(ends)) {
      saveHolds(holds().filter((h) => !ends(h)));
      lastReleaseSeq = Math.max(lastReleaseSeq, askedSeq);
    }
  }
  return wallet ? { askedSeq, askedAtMs, wallet } : { askedSeq, askedAtMs, wallet, error };
}

/** Whether a reading asked at this point is still good for the room: asked after the last release. */
export const readingCurrent = (askedSeq: number): boolean => askedSeq >= lastReleaseSeq;

/** Test seam. */
export function resetSponsorAsks(): void {
  saveHolds([]); lastReleaseSeq = askSeq; sessionTargets.clear(); sessionLetGo.clear();
  try { globalThis.localStorage?.removeItem(TARGETS_KEY); globalThis.localStorage?.removeItem(LET_GO_KEY); } catch { /* none kept */ }
}

/** Test seam: the app stops and starts again. Only what is saved on the device survives. */
export function restartForTests(): void {
  askSeq = 0;
  lastReleaseSeq = 0;
  stateReads = 0;
  inFlight.clear();
  depositTurn = Promise.resolve();
  saveHolds(readHolds());
  dropUnsent();
}

/** As a run starts: a request whose hold was saved but that was never sent (`not-sent`) can bring nothing in. */
function dropUnsent(): void {
  for (const h of holds()) release(h, { kind: 'not-sent' });
}
dropUnsent();

/**
 * A deposit start of this box with no answer, if any: its amount in sats. The page then says the box did not
 * answer and offers to try again; an answered new start ends it (`later-start`).
 */
export function unansweredStart(nodeId: string | null | undefined): number | null {
  const box = norm(nodeId);
  const h = holds().find((x) => x.kind === 'deposit' && x.nodeId === box && !x.started && x.settledSeq === undefined && !inFlight.has(x.id));
  return h ? h.msat / 1000 : null;
}

/**
 * What requests this app made may yet bring in, in msat: every hold still kept (expired or settled
 * ones too, until a reading releases them), and logged invoices this app holds no hold for that are
 * not known paid or failed and not expired (one the box cannot read may still be paid).
 */
export function openInvoiceMsat(now = Date.now(), except?: (h: Hold) => boolean, box?: string | null): number {
  const ids = new Set(holds().map((h) => h.id));
  // A hold made at another box: what it may bring in arrives there, not in this box's balance.
  const elsewhere = (h: Hold) => box != null && h.nodeId !== undefined && norm(h.nodeId) !== norm(box);
  const logged = loggedActivity()
    .filter((a) => a.kind === 'invoice' && !ids.has(a.id) && a.status !== 'paid' && a.status !== 'failed' && (a.expiresAt ?? 0) > now)
    .reduce((sum, a) => sum + known(a.msat), 0);
  return logged + holds().filter((h) => !except?.(h) && !elsewhere(h)).reduce((sum, h) => sum + h.msat, 0);
}

/**
 * Asks this box about its saved holds, whatever screen is open. A hold's settlement is known only
 * from a positive answer about that exact hold from that box: a gift the box reports received for
 * that payment hash, a deposit the box reports funded. An empty answer (no deposit state yet, which
 * is normal right after a start), a failed read, or another box's answer settles nothing: such a
 * hold ends only at its own expiry. A settled hold is released by the next wallet reading asked
 * after it (`readWallet`). Runs with the ordinary wallet refresh (through `fundingSource`). Never throws.
 */
export async function reconcileFundingHolds(
  source: Pick<Source, 'sponsorRequestStatus'> & Partial<Pick<Source, 'fundState'>>,
  nodeId: string | null | undefined,
  /** The box the app talks to now. `source` may reach whichever box is current when it is called, so an answer
   *  that arrives after the box changed is thrown away: it may be another box's. */
  current: () => string | null | undefined = () => nodeId,
): Promise<void> {
  const box = norm(nodeId);
  if (!box) return;
  const still = () => norm(current()) === box;
  // Each answer settles only the exact hold (id and generation) it was asked about (`release`), so a hold
  // replaced while the read was out is never settled by the older answer.
  for (const h of holds().filter((x) => x.kind === 'gift' && x.hash && x.nodeId === box)) {
    try {
      if (!still()) return;
      const st = await source.sponsorRequestStatus(h.hash!);
      if (!still()) return;
      if (st?.state === 'received' && st.payment_hash === h.hash) release(h, { kind: 'gift-received', box, hash: st.payment_hash });
    } catch { /* unread: the hold stays until it expires */ }
  }
  // The box keeps one deposit target. It answers which (its address) and whether it is funded.
  const deposits = holds().filter((x) => x.kind === 'deposit' && x.nodeId === box && !inFlight.has(x.id) && x.settledSeq === undefined);
  if (deposits.length && source.fundState) {
    try {
      if (!still()) return;
      // When the read is sent, in order: `proves` judges only answered starts it can show.
      const read = ++stateReads;
      const state = await source.fundState();
      if (!still()) return;
      const answeredAddresses = adopt(box, state, read);
      for (const h of holds().filter((x) => x.kind === 'deposit' && x.nodeId === box && !inFlight.has(x.id) && x.settledSeq === undefined)) {
        release(h, { kind: 'box-state', box, read, state, answeredAddresses });
      }
    } catch { /* unread: a deposit hold stays */ }
  }
}

/**
 * A target this app never learned, for the amount of a start with no answer: that start was written (funded or not).
 * It takes the address and is judged as answered from this read on (`read`). Another amount: not adopted.
 * Returns the addresses this app knows as starts' own for the box, as before this read.
 */
function adopt(box: string, state: FundStateAnswer, read: number): Set<string> {
  const known = new Set([...targetsOf(box), ...holds().filter((x) => answered(x) && x.nodeId === box && x.address).map((x) => x.address!)]);
  const target = typeof state?.funding_address === 'string' && state.funding_address ? state.funding_address : null;
  const required = state?.funding_amount_sats_required;
  if (target !== null && typeof required === 'number' && !known.has(target)) {
    const h = holds().find((x) => x.kind === 'deposit' && x.nodeId === box && !x.started && x.settledSeq === undefined && !inFlight.has(x.id) && x.msat === required * 1000);
    if (h) {
      learnTarget(box, target);
      saveHolds(holds().map((x) => (x.id === h.id && x.gen === h.gen ? { ...x, started: true, address: target, answeredRead: read - 1 } : x)));
    }
  }
  return known;
}

/**
 * Whether the page may show this deposit address of this box. Shown while a hold of the box carries it (an answered
 * or adopted start), or a start with no answer of that amount would take it (`adopt`). Not shown: an address this app
 * learned whose hold has ended (a replaced target), or one it never learned for the amount of a start it let go with
 * no answer (`letGo`): that start may have been written late, with no room kept, and must never be paid through this
 * app. Any other address (a deposit begun before this version, or elsewhere) is shown as before.
 */
export function addressShown(nodeId: string | null | undefined, address: string, requiredSats: number | null | undefined): boolean {
  const box = norm(nodeId);
  if (holds().some((x) => x.kind === 'deposit' && x.nodeId === box && x.address === address && x.settledSeq === undefined)) return true;
  if (typeof requiredSats === 'number' && holds().some((x) => x.kind === 'deposit' && x.nodeId === box && !x.started && x.settledSeq === undefined && x.msat === requiredSats * 1000)) return true;
  if (!box) return true;
  if (targetsOf(box).has(address)) return false;
  return !(typeof requiredSats === 'number' && letGoOf(box).has(requiredSats * 1000));
}

/** "Try again": lets go of this box's starts with no answer (`never-shown`). The new start then takes its own room. */
export function releaseUnanswered(nodeId: string | null | undefined): void {
  const box = norm(nodeId);
  for (const h of holds()) release(h, { kind: 'never-shown', box });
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

/**
 * The room under the ceiling: the only place it is computed (see the invariant above).
 * `exempt`: no words record can exist on this device for the box (a paired device, sample data).
 * `askedSeq`: when the wallet reading was asked (`readWallet`); a screen's own copy counts as current.
 */
export function fundingGate(
  nodeId: string | null | undefined,
  wallet: WalletOverview | null | undefined,
  exempt = false,
  cap: number | null = betaCapSats(),
  pendingMsat: number = cap === null ? 0 : openInvoiceMsat(Date.now(), undefined, nodeId),
  askedSeq: number = lastReleaseSeq,
): FundingGate {
  // A reading asked before the last release may lack sats whose hold is gone: no room from it.
  const held = readingCurrent(askedSeq) ? heldSats(wallet) : null;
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
      // A gift seen arriving is settled: the next wallet reading asked after this holds it, and releases its hold.
      // The page's own reads of the deposit state adopt a start with no answer that the box shows now.
      if (key === 'fundState') {
        return async () => {
          const box = norm(scope().nodeId);
          const read = ++stateReads;
          const st = await get().fundState();
          if (box && norm(scope().nodeId) === box) adopt(box, st, read);
          return st;
        };
      }
      if (key === 'sponsorRequestStatus') {
        return async (hash: string) => {
          const box = norm(scope().nodeId);
          const st = await get().sponsorRequestStatus(hash);
          // An answer that arrives after the box changed may be another box's: it settles nothing.
          if (norm(scope().nodeId) === box && st?.state === 'received' && st.payment_hash === hash) {
            for (const h of holds().filter((x) => x.kind === 'gift')) release(h, { kind: 'gift-received', box, hash });
          }
          return st;
        };
      }
      // Every wallet read is an ordered reading (it may release holds); it also asks the box about
      // saved holds, whichever screen is open (at most every 20 s).
      if (key === 'wallet') {
        return async () => {
          const box = norm(scope().nodeId);
          const reading = await readWallet(() => get().wallet(), () => norm(scope().nodeId) === box);
          if (!reading.wallet) throw reading.error;
          const w = reading.wallet;
          if (holds().length && Date.now() - lastReconcile >= 20_000) {
            lastReconcile = Date.now();
            void reconcileFundingHolds(get(), box, () => scope().nodeId);
          }
          return w;
        };
      }
      if (!fundingMethods.has(key)) return value.bind(get());
      const fund = async (...args: unknown[]) => {
        // The source reaches whichever box is current when it is called, so nothing can pin a box. Instead the
        // call keeps the box it began with, and any answer that arrives after the box changed is thrown away.
        const { nodeId, exempt } = scope();
        const call = (): Promise<unknown> => Promise.resolve(Reflect.apply(get()[key] as (...a: unknown[]) => unknown, get(), args));
        if (!exempt && !wordsSaved(nodeId)) throw { code: WORDS_NOT_SAVED, message: t('fundWordsFirst') };
        const limit = cap();
        if (limit === null) return call();
        const box = norm(nodeId);
        const sameBox = () => norm(scope().nodeId) === box;
        const changed = boxChanged;
        // Every read and request reaches the box current when it is sent: check it then, as well as on the answer
        // (the box may change and change back while an answer is out).
        const ask = <T,>(send: () => Promise<T>): Promise<T> => (sameBox() ? send() : Promise.reject(changed()));
        // The address of a deposit target this box already holds room for: its room is taken, so no new room is asked.
        if (key === 'fundingAddress' && holds().some((h) => h.kind === 'deposit' && h.nodeId === box)) {
          const address = await ask(call);
          if (!sameBox()) throw changed();
          return address;
        }
        // A new deposit target replaces this box's earlier starts: those sent before this request was sent. One
        // answered was written before this one; one with no answer may be written after it, but its amount is then
        // kept (`letGo`), so the page never shows the address the box gives it (`addressShown`).
        let earlier = new Set<string | undefined>();
        const pending = `${key === 'fundStart' ? FUND_START_PENDING : `sending:${key}:`}${Date.now()}:${Math.random().toString(36).slice(2)}`;
        // Read the room and take the hold, one call at a time.
        let giftEndsMs: number | null = null;
        const amount = await inQueue(async () => {
          // The room comes from a reading asked after the last release; a stale one is read again.
          // A reading that is not this box's does nothing (`readWallet`); the call then stops.
          let reading = await readWallet(() => get().wallet(), sameBox);
          for (let tries = 0; tries < 3 && reading.wallet && !readingCurrent(reading.askedSeq); tries++) reading = await readWallet(() => get().wallet(), sameBox);
          if (!reading.wallet && !sameBox()) throw changed();
          // An earlier deposit target of this box still counts: it may have been paid after the reading above was asked.
          const gate = fundingGate(nodeId, reading.wallet, true, limit, openInvoiceMsat(Date.now(), undefined, nodeId), reading.askedSeq);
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
          // The room above was read together with the holds it counted, so a release while the offer is read cannot make it larger than true.
          if (key === 'sponsorRequest') {
            const offer = await ask(() => get().introductionRead(String(args[0])));
            if (!sameBox()) throw changed();
            const gift = offer?.starter?.gift_msat;
            if (typeof gift !== 'number' || !Number.isSafeInteger(gift) || gift <= 0) throw { code: 'invalid', message: t('fundGiftUnread') };
            if (gift > room) throw { code: BETA_CAP_REACHED, message: t('fundCapGiftTooBig', capNumber(Math.ceil(gift / 1000)), capNumber(room / 1000)) };
            msat = gift;
            // The box's gift invoice never outlives the offer (node: expiry clamped to the offer's end).
            // Without an end, nothing would ever prove its invoice over: refused before any request.
            const ends = offer?.starter?.expires_at;
            if (typeof ends !== 'number' || !(ends > 0)) throw { code: 'invalid', message: t('fundGiftUnread') };
            giftEndsMs = ends * 1000;
          }
          // Taken before the request is sent. Without a proven "nothing made" it ends only at its expiry:
          // an invoice's hour (the host asks for 3600 s), the gift offer's end; a deposit target has none (`NEVER`).
          const expiresAtMs = key === 'fundStart' ? NEVER : key === 'sponsorRequest' && giftEndsMs ? giftEndsMs : Date.now() + UNKNOWN_HOLD_MS;
          if (msat > 0) {
            inFlight.add(pending);
            putHold({ id: pending, kind: 'sending', msat, expiresAtMs, nodeId: box,
              ...(key === 'fundStart' ? {} : { lifeMs: UNKNOWN_HOLD_MS }),
              ...(key === 'sponsorRequest' && giftEndsMs ? { endMs: giftEndsMs } : {}) });
          }
          return msat;
        });
        // A deposit start waits for the one before it to be answered and applied (`takeDepositTurn`).
        const endTurn = key === 'fundStart' ? await takeDepositTurn() : () => {};
        try {
          let result: unknown;
          try {
            // The box changed while this call waited its turn: nothing is sent, and its room goes back.
            if (!sameBox()) { if (amount > 0) releaseId(pending, { kind: 'not-sent' }); throw changed(); }
            // Every start of this box answered or failed before this one is sent: if this one is answered, the box
            // wrote it after them, and its target is this one's.
            earlier = new Set(holds().filter((h) => h.kind === 'deposit' && h.nodeId === box).map((h) => h.gen));
            // Stamped just before it is sent: from here on it may have been made (no `not-sent`).
            if (amount > 0) { const sentAtMs = Date.now(); saveHolds(holds().map((h) => (h.id === pending ? { ...h, sentAtMs } : h))); }
            result = await ask(call);
            // Answered after the box changed: the request was sent to this box (checked as it was sent), so its hold
            // stays here, its full time from now, and the answer is not used.
            if (!sameBox()) throw changed();
          } catch (e) {
            // Nothing was made: the room goes back. Otherwise the hold stays until it expires, counted from now:
            // the box may have made the request at any point until this answer, so its lifetime starts here at the
            // latest. A gift's hold keeps the offer's end, which the box never goes past. A deposit start becomes a
            // target the box may wait for, with no address: it ends when the box shows it is not waiting for it.
            if (releaseId(pending, { kind: 'refused', error: e })) { /* nothing was made */ }
            else if (key === 'fundStart') {
              if (holds().some((h) => h.id === pending)) saveHolds(holds().map((h) => (h.id === pending ? { ...h, kind: 'deposit' as const, nodeId: box, expiresAtMs: NEVER } : h)));
            } else {
              const until = key === 'sponsorRequest' && giftEndsMs ? giftEndsMs : Date.now() + UNKNOWN_HOLD_MS;
              if (holds().some((h) => h.id === pending)) saveHolds(holds().map((h) => (h.id === pending ? { ...h, expiresAtMs: until } : h)));
            }
            throw e;
          } finally {
            inFlight.delete(pending);
          }
          // A new deposit target ends the box's earlier ones: settled now, released by the next reading asked after it.
          if (key === 'fundStart' && amount > 0) for (const h of holds()) release(h, { kind: 'later-start', box, before: earlier });
          const keep: Hold[] = holds().filter((h) => h.id !== pending);
          if (key === 'invoiceCreate' && amount > 0) {
            const inv = result as { bolt11?: unknown; amount_msat?: unknown; expires_at_ms?: unknown } | null;
            if (inv && typeof inv.bolt11 === 'string') {
              keep.push({ gen: newGen(), id: `i:${inv.bolt11.slice(0, 120)}`, kind: 'invoice', nodeId: box, msat: known(inv.amount_msat as number) || amount,
                expiresAtMs: known(inv.expires_at_ms as number) || Date.now() + UNKNOWN_HOLD_MS });
            }
          } else if (key === 'sponsorRequest' && amount > 0) {
            const ask = result as { payment_hash?: unknown; amount_msat?: unknown; expires_at?: unknown } | null;
            if (ask && typeof ask.payment_hash === 'string') {
              keep.push({ gen: newGen(), id: `g:${ask.payment_hash}`, kind: 'gift', hash: ask.payment_hash, nodeId: box, msat: known(ask.amount_msat as number) || amount,
                expiresAtMs: known(ask.expires_at as number) > 0 ? (ask.expires_at as number) * 1000 : Date.now() + UNKNOWN_HOLD_MS });
            }
          } else if (key === 'fundStart' && amount > 0) {
            const address = (result as { funding_address?: unknown } | null)?.funding_address;
            const sentAtMs = holds().find((h) => h.id === pending)?.sentAtMs;
            if (typeof address === 'string' && address) learnTarget(box, address);
            keep.push({ gen: newGen(), id: `d:${box}:${newGen()}`, kind: 'deposit', nodeId: box, msat: amount, expiresAtMs: NEVER, started: true,
              answeredRead: stateReads, ...(sentAtMs !== undefined ? { sentAtMs } : {}), ...(typeof address === 'string' && address ? { address } : {}) });
          }
          saveHolds(keep);
          return result;
        } finally { endTurn(); }
      };
      return fund;
    },
  });
}

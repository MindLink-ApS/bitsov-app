import { createEffect, createMemo, createRoot, createSignal, on, onCleanup, untrack } from 'solid-js';
import type { PaymentRecord } from './types';
import { t as tr } from '../i18n';
import { amount } from './format';
import { pausedUntilText } from './WeeklyBudget';

/**
 * What this box's own payment record says about the requests in a chat, by
 * payment hash. Never from what a contact wrote. `settled` is final at the box,
 * so it is kept on this device per box and not read again; the rest is read:
 * - when a chat with an open request opens, a new one arrives, the window comes
 *   back to the front, a payment here ends, and when Pay is pressed;
 * - every {@link POLL_MS} while the chat is on screen and one of the owner's own
 *   requests can still be paid, or a payment is not settled yet.
 * One read answers for up to {@link READ_MAX} cards; a chat with more gets more reads, newest first.
 */
export const POLL_MS = 10_000;
/** An own request is still asked about this long after it expired: a payment may land at the last moment. */
const AFTER_EXPIRY_MS = 60_000;
/** This long after expiry, "not paid" is not asked about again. */
const CLOSED_AFTER_MS = 600_000;
/** The host's limit for one read (`PAYMENT_RECORDS_MAX`). */
const READ_MAX = 50;
const KEEP = 300;
const KEY = 'bitsov.payment-records.v1';

/** `fee`: the routing fee really paid; absent when the box gave none. */
export type Settled = { direction: 'sent' | 'received'; msat: number | null; at: number | null; fee?: number };
const feeOf = (fee: unknown): { fee?: number } => (Number.isSafeInteger(fee) && (fee as number) >= 0 ? { fee: fee as number } : {});
/**
 * One try to pay a request. `before`: what the box's record last said of it before
 * the try (`at`: that failure's own time), so a failure written since can be told
 * from an older one. Absent when it was not known. `shared`: another attempt at the
 * same request was open meanwhile, so a failure at the box may be that one's.
 * `most`: the most it can cost, fee included, as reviewed: the box never pays more.
 */
type Attempt = { at: number; boxAt?: number; shared?: true; before?: { state: 'none' | 'failed'; at: number | null }; msat?: number; most?: number; exp?: number; from?: number };
/**
 * `tried`: this device's attempts, by attempt id, that may have paid. `closed`: expired, and not paid when last read.
 * `unknown`: the box's final word was "unknown": never offered again as unpaid, until the box says it settled.
 */
type Book = { settled: Record<string, Settled>; tried: Record<string, Record<string, Attempt>>; closed: Record<string, number>; unknown: Record<string, number> };

const empty = (): Book => ({ settled: {}, tried: {}, closed: {}, unknown: {} });
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function load(): Record<string, Book> {
  const out: Record<string, Book> = {};
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    if (!isObject(raw)) return out;
    for (const [box, saved] of Object.entries(raw)) {
      if (!isObject(saved)) continue;
      const book = empty();
      if (isObject(saved.settled)) for (const [hash, s] of Object.entries(saved.settled)) {
        if (isObject(s) && (s.direction === 'sent' || s.direction === 'received')) {
          book.settled[hash] = { direction: s.direction, msat: typeof s.msat === 'number' ? s.msat : null, at: typeof s.at === 'number' ? s.at : null, ...feeOf(s.fee) };
        }
      }
      if (isObject(saved.closed)) for (const [hash, at] of Object.entries(saved.closed)) if (typeof at === 'number') book.closed[hash] = at;
      if (isObject(saved.unknown)) for (const [hash, at] of Object.entries(saved.unknown)) if (typeof at === 'number') book.unknown[hash] = at;
      if (isObject(saved.tried)) for (const [hash, attempts] of Object.entries(saved.tried)) {
        if (!isObject(attempts)) continue;
        for (const [id, a] of Object.entries(attempts)) {
          if (isObject(a) && typeof a.at === 'number') (book.tried[hash] ??= {})[id] = { at: a.at, ...(typeof a.boxAt === 'number' ? { boxAt: a.boxAt } : {}), ...(a.shared === true ? { shared: true as const } : {}), ...(isObject(a.before) && (a.before.state === 'none' || a.before.state === 'failed') ? { before: { state: a.before.state, at: typeof a.before.at === 'number' ? a.before.at : null } } : {}), ...(typeof a.msat === 'number' ? { msat: a.msat } : {}), ...(typeof a.most === 'number' ? { most: a.most } : {}), ...(typeof a.exp === 'number' ? { exp: a.exp } : {}), ...(typeof a.from === 'number' ? { from: a.from } : {}) };
        }
      }
      out[box] = book;
    }
  } catch { /* unreadable: the box is asked again */ }
  return out;
}

const store = createRoot(() => {
  const [books, setBooks] = createSignal<Record<string, Book>>(load());
  // Another window of this app wrote what it learned: this one shows it too.
  globalThis.addEventListener?.('storage', (e) => { if ((e as StorageEvent).key === KEY) setBooks(load()); });
  return { books, setBooks };
});
const bookOf = (box: string): Book => store.books()[box.toLowerCase()] ?? empty();
const newest = <T,>(rows: Record<string, T>, at: (row: T) => number): Record<string, T> =>
  Object.fromEntries(Object.entries(rows).sort((a, b) => at(b[1]) - at(a[1])).slice(0, KEEP));
/** False once a save failed: what is saved is then older than what this window knows. */
let saves = true;
function change(box: string, edit: (book: Book) => void) {
  // Read again first: another window may have written since.
  const all = saves ? load() : { ...untrack(store.books) };
  const id = box.toLowerCase();
  const book = structuredClone(all[id] ?? empty());
  edit(book);
  // Attempts are never dropped to make room: a forgotten one could be paid again.
  // Like attempts, an unknown is never dropped to make room: forgetting it would offer Pay again.
  all[id] = { settled: newest(book.settled, (s) => s.at ?? 0), tried: book.tried, closed: newest(book.closed, (at) => at), unknown: book.unknown };
  store.setBooks(all);
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(all)); } catch { saves = false; /* kept for this session */ }
}

/** The requests this page is paying right now, by box and hash, with how many presses are out on each: from the press until the host has answered. Never saved. */
const [payingHere, setPayingHere] = createRoot(() => createSignal<ReadonlyMap<string, number>>(new Map()));
/**
 * Longest the calm "being paid" line stays for one press with no answer: past the host's own
 * limit for a payment's request (120 s), with room. After it the card says what it says of
 * any payment with no result yet.
 */
export const PAYING_LONGEST_MS = 180_000;
/**
 * This page's own payment of a request has begun; call the result once its answer is on the
 * page (thrown included). Each press counts once: a second press on the same request keeps
 * the line until its own answer, and an answer that never comes ends it after {@link PAYING_LONGEST_MS}.
 */
export function payingNow(box: string, hash: string): () => void {
  const key = seenKey(box, hash);
  setPayingHere((old) => new Map(old).set(key, (old.get(key) ?? 0) + 1));
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    setPayingHere((old) => {
      const left = new Map(old);
      const n = (left.get(key) ?? 0) - 1;
      if (n > 0) left.set(key, n); else left.delete(key);
      return left;
    });
  };
  const limit = setTimeout(end, PAYING_LONGEST_MS);
  return end;
}

/** The last "none" or "failed" read of each request, by box and hash. */
const seen = new Map<string, NonNullable<Attempt['before']>>();
const seenKey = (box: string, hash: string) => `${box.toLowerCase()} ${hash}`;
/** Each box's clock minus this computer's, from its last read that gave one. */
const boxOffsets = new Map<string, number>();

/**
 * Saved before a payment leaves: a restart in the middle still knows not to offer
 * the request again. Every attempt has its own id (an operation id, when the
 * payment has one). Only proof takes it away: its own answer ({@link endAttempt}),
 * or the box's record of a payment that settled, or failed since it began. Never
 * silence: the box writes its record just after the payment has left, so a box
 * stopped in between has no record of a payment it did send.
 */
export function startAttempt(box: string, hash: string, id: string = crypto.randomUUID(), info?: { msat: number; expiresAtMs: number; mostMsat?: number }): string {
  const before = seen.get(seenKey(box, hash));
  change(box, (b) => {
    const attempts = (b.tried[hash] ??= {});
    // When the box's clock is known, the start in its time: its failures are dated by it.
    const offset = boxOffsets.get(box.toLowerCase());
    attempts[id] = { at: Date.now(), ...(offset !== undefined ? { boxAt: Date.now() + offset } : {}), ...(before ? { before } : {}), ...(info ? { msat: info.msat, exp: info.expiresAtMs, ...(info.mostMsat !== undefined ? { most: info.mostMsat } : {}) } : {}) };
    if (Object.keys(attempts).length > 1) for (const a of Object.values(attempts)) a.shared = true;
    delete b.closed[hash];
  });
  return id;
}
/**
 * The attempt answered. `not_paid`: proven for this very attempt (it never left, or
 * the box says it failed for good); says nothing about any other attempt at the same
 * request. `open`: anything else, a settled answer too: the box's record decides,
 * so another window never sees the attempt gone before it can see "paid".
 */
export function endAttempt(box: string, hash: string, id: string, outcome: 'not_paid' | 'open' | 'unknown') {
  if (outcome === 'open') return;
  // What the box said before may be older than this attempt's own failure: the next attempt starts not knowing.
  seen.delete(seenKey(box, hash));
  change(box, (b) => {
    const attempts = b.tried[hash];
    if (!attempts?.[id]) return;
    // The box's final "unknown": the attempt stays, and the request is kept as unknown.
    if (outcome === 'unknown') { b.unknown[hash] = Date.now(); return; }
    delete attempts[id];
    if (!Object.keys(attempts).length) delete b.tried[hash];
  });
}
/**
 * The box said from when this attempt's payment can end as unknown (its
 * `unknown_from`, the box's clock, ms). Kept with the attempt, gone with it.
 */
export function noteAttemptFrom(box: string, hash: string, id: string, fromBoxMs: number) {
  if (!Number.isFinite(fromBoxMs) || fromBoxMs <= 0) return;
  change(box, (b) => {
    const a = b.tried[hash]?.[id];
    if (a) a.from = fromBoxMs;
  });
}
/**
 * A check answered with the box's final "unknown" for the payment it held:
 * every request with an attempt here that may be it is kept as unknown.
 */
export function markTriedUnknown(box: string) {
  change(box, (b) => {
    for (const hash of Object.keys(b.tried)) b.unknown[hash] = Date.now();
  });
}
/**
 * This failure is the attempt's own: no other attempt was ever open beside it, and the
 * box dates it after the attempt began and after what it said before. A failure without
 * a time proves nothing. The start is the box's own time when its clock was known, so a
 * computer whose clock runs behind never takes an older failure for a newer one.
 */
function failedSince(attempts: Record<string, Attempt> | undefined, record: PaymentRecord): boolean {
  const open = Object.values(attempts ?? {});
  if (open.length !== 1 || record.state !== 'failed' || record.direction !== 'sent' || record.at_ms === null) return false;
  const [{ at, boxAt, before, shared }] = open;
  // The box dates its records in whole seconds: one in the attempt's own second is not older than it.
  if (shared || before === undefined || record.at_ms < Math.floor((boxAt ?? at) / 1000) * 1000) return false;
  return before.state === 'none' || (before.at !== null && record.at_ms > before.at);
}
/**
 * How long after its invoice expired a payment the box's wallet does not know
 * may hold back other payments (node `HELD_AT_MOST_SECS`: 2016 blocks of ten
 * minutes). Only then, with the wallet ready and still not knowing it, does the
 * box stop waiting; it ends sooner when the wallet settles or fails it.
 */
export const HELD_AT_MOST_MS = 2016 * 600 * 1000;
/**
 * When the box can stop waiting, in this computer's time: the invoice's own
 * expiry plus {@link HELD_AT_MOST_MS}, past that second by the box's clock.
 * Null without the box's clock (`offset`, the box's minus this computer's) or the expiry.
 */
export function heldUntilMs(expiresAtMs: number | null | undefined, offset: number | null | undefined): number | null {
  if (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs) || typeof offset !== 'number') return null;
  return expiresAtMs + HELD_AT_MOST_MS + 1000 - offset;
}
/**
 * When the box can stop waiting, in this computer's time: the box's own word
 * (`fromBoxMs`, its clock) when it gave one, moved by its clock when that is
 * known; else this app's figure from the invoice ({@link heldUntilMs}).
 */
export function heldWhen(fromBoxMs: number | null | undefined, expiresAtMs: number | null | undefined, offset: number | null | undefined): number | null {
  if (typeof fromBoxMs === 'number' && Number.isFinite(fromBoxMs) && fromBoxMs > 0) return fromBoxMs - (offset ?? 0);
  return heldUntilMs(expiresAtMs, offset);
}
/** The box's clock minus this computer's, from its last read that gave one. */
export const boxOffsetOf = (box: string): number | null => boxOffsets.get(box.toLowerCase()) ?? null;
/**
 * The box's now: this computer's clock moved by the box's, when known. Every
 * time the box counts on its own clock (a key-change pause) is compared with
 * this, never with the page's clock alone.
 */
export const boxNowMs = (box: string | null | undefined, localNowMs = Date.now()): number => localNowMs + (box ? boxOffsetOf(box) ?? 0 : 0);
/**
 * The one payment made here that may hold back the others: an attempt without
 * an answer that is not the box's final "unknown", with what it was. Null when
 * there is none, or more than one and the app cannot tell which.
 */
export function heldPayment(box: string, except?: string): { hash: string; msat: number; expiresAtMs: number; fromBoxMs?: number } | null {
  const b = bookOf(box);
  const open = Object.entries(b.tried).filter(([hash]) => hash !== except && b.unknown[hash] === undefined);
  if (open.length !== 1) return null;
  const [hash, attempts] = open[0];
  const known = Object.values(attempts).filter((a) => typeof a.msat === 'number' && typeof a.exp === 'number');
  if (!known.length) return null;
  const a = known.reduce((x, y) => (y.exp! > x.exp! ? y : x));
  const from = Object.values(attempts).map((x) => x.from).filter((f): f is number => typeof f === 'number');
  return { hash, msat: a.msat!, expiresAtMs: a.exp!, ...(from.length ? { fromBoxMs: Math.max(...from) } : {}) };
}
/**
 * What the person is told while a payment with an unknown result holds back the others.
 * `ownOpen`: this Mac's own record of that payment is still open. Then this Mac sends
 * nothing paid at all until it is settled, messages and new calls included. Otherwise
 * (the box refused, so this Mac holds no open record) only payments wait. The host asks
 * the box about its own open record by itself (`pay_once_watch`); the card says so.
 */
export function heldText(msat: number | null, untilMs: number | null, ownOpen: boolean): string {
  const what = msat === null ? tr('payHeldEarlier') : tr('payHeldWhat', amount(msat, 'up'));
  const until = untilMs === null ? tr('payHeldUntilKnown') : tr('payHeldUntilKnownOr', pausedUntilText(untilMs));
  return ownOpen ? `${what} ${until} ${tr('payHeldMessagesWait')} ${tr('payHeldAsksItself')}` : `${what} ${until} ${tr('payHeldStillWorks')}`;
}

/** Tests only. */
export function resetPaymentRecords() {
  try { globalThis.localStorage?.removeItem(KEY); } catch { /* none */ }
  saves = true;
  seen.clear();
  boxOffsets.clear();
  store.setBooks({});
}

export type ChatRequest = { bolt11: string; hash: string; own: boolean; expiresAtMs: number };
export type PaymentRecords = {
  settled: (hash: string) => Settled | null;
  tried: (hash: string) => boolean;
  /** This page's own payment of it is under way: the host has not answered yet. */
  paying?: (hash: string) => boolean;
  /** The box's final word on a payment of it here was "unknown". */
  unknown?: (hash: string) => boolean;
  /** The last read this session, or "none" for one that closed unpaid; undefined before the box has answered. */
  record: (hash: string) => PaymentRecord | undefined;
  /** Ask the box now: for this one, or for every request in the chat that is not settled. */
  refresh: (hash?: string) => Promise<void>;
  /**
   * This computer's time `now` on the box's clock, from the box's last read
   * that gave one: a request expires by the box's clock. `now` itself until then.
   */
  boxNow?: (now: number) => number;
  /** The box's clock minus this computer's, from its last read that gave one; null until then. */
  boxOffset?: () => number | null;
  /** The box's own word on from when an attempt here at this request can end as unknown (its clock, ms). */
  heldFrom?: (hash: string) => number | null;
  /** The most an attempt here at this request can have cost, fee included; null when not kept. */
  mostLeft?: (hash: string) => number | null;
};

export function createPaymentRecords(opts: {
  box: () => string;
  requests: () => ChatRequest[];
  read: (bolt11: string[]) => Promise<PaymentRecord[]>;
  /** The box answers at all right now. */
  live: () => boolean;
  /** Changes when a payment made here ended. */
  changed?: () => unknown;
  /** A new object each time a pending result was checked: the box's record may say more now. */
  checked?: () => object | null;
}): PaymentRecords {
  const [records, setRecords] = createSignal<Record<string, PaymentRecord>>({});
  /** The box's clock minus this computer's, from the last read that gave one. */
  const [offset, setOffset] = createSignal<number | null>(null);
  // Another box: its clock is not known until it answers.
  createEffect(on(() => opts.box(), () => setOffset(null), { defer: true }));
  const book = createMemo(() => bookOf(opts.box()));
  /** Settled as kept, or as the box just said: the device keeps only the newest, and an older one is no less paid. */
  const settledOf = (hash: string): Settled | null => {
    const read = records()[hash];
    return book().settled[hash] ?? (read?.state === 'settled' && read.direction !== null ? { direction: read.direction, msat: read.amount_msat, at: read.at_ms, ...feeOf(read.fee_paid_msat) } : null);
  };
  /** Newest first: what is on screen is answered first. */
  const open = () => opts.requests().filter((r) => !settledOf(r.hash) && !book().closed[r.hash]).reverse();
  let running: Promise<void> | null = null;
  /** Asked for since the running read began: some hashes, or everything open. */
  let queued: Set<string> | 'all' | null = null;
  let alive = true;
  onCleanup(() => { alive = false; });

  /** At most {@link READ_MAX} of them. False: nobody is there to hear the rest. */
  const readBatch = async (asked: ChatRequest[]): Promise<boolean> => {
    const box = untrack(opts.box);
    const answers = await opts.read(asked.map((r) => r.bolt11)).catch(() => null);
    const readAt = Date.now();
    // Another box, or the chat is gone: this answer is about something else.
    if (!alive || untrack(opts.box) !== box) return false;
    const boxTime = answers?.find((a) => typeof a?.box_now_ms === 'number' && a.box_now_ms > 0)?.box_now_ms;
    if (boxTime !== undefined) {
      setOffset(boxTime - readAt);
      boxOffsets.set(box.toLowerCase(), boxTime - readAt);
    }
    const got: Record<string, PaymentRecord> = {};
    asked.forEach((r, i) => {
      const a = answers?.[i];
      // Only an answer for exactly this hash; anything else is no answer.
      got[r.hash] = a && a.payment_hash === r.hash ? a : { payment_hash: r.hash, direction: null, state: 'unread', amount_msat: null, at_ms: null };
    });
    setRecords((old) => ({ ...old, ...got }));
    const now = Date.now() + (untrack(offset) ?? 0);
    const settled = Object.values(got).filter((r) => r.state === 'settled' && r.direction !== null);
    const closed = asked.filter((r) => r.expiresAtMs + CLOSED_AFTER_MS < now && (got[r.hash].state === 'none' || got[r.hash].state === 'failed'));
    const failed = asked.filter((r) => failedSince(untrack(book).tried[r.hash], got[r.hash]));
    for (const { hash } of asked) {
      const { state, at_ms } = got[hash];
      if (state === 'none' || state === 'failed') seen.set(seenKey(box, hash), { state, at: at_ms });
    }
    if (settled.length || closed.length || failed.length) change(box, (b) => {
      for (const r of failed) if (failedSince(b.tried[r.hash], got[r.hash])) delete b.tried[r.hash];
      for (const r of settled) { b.settled[r.payment_hash] = { direction: r.direction!, msat: r.amount_msat, at: r.at_ms, ...feeOf(r.fee_paid_msat) }; delete b.tried[r.payment_hash]; }
      // "Failed" may be an earlier attempt's: it closes nothing while one is not answered for.
      for (const r of closed) if (!b.tried[r.hash]) b.closed[r.hash] = now;
    });
    return true;
  };
  /** One read at a time; a call during one gets an answer read after it was asked. */
  const refresh = (hash?: string | string[]): Promise<void> => {
    const hashes = hash === undefined ? null : [hash].flat();
    queued = hashes === null || queued === 'all' ? 'all' : new Set([...(queued ?? []), ...hashes]);
    running ??= (async () => {
      // Never done before `running` is set: a call meanwhile is queued, and the end below is seen at once.
      await null;
      try {
        while (queued && alive && untrack(opts.live)) {
          const wanted = queued;
          queued = null;
          const asked = untrack(open).filter((r) => wanted === 'all' || wanted.has(r.hash));
          // Another box meanwhile: the rest of this list is not its; what was queued for it is read next.
          for (let i = 0; i < asked.length; i += READ_MAX) if (!await readBatch(asked.slice(i, i + READ_MAX))) break;
        }
      } finally { running = null; queued = null; }
    })();
    return running;
  };

  // A memo: a message list read again with the same requests asks nothing.
  const wanted = createMemo(() => (opts.live() ? `${opts.box()} ${open().map((r) => r.hash).sort().join()}` : ''));
  createEffect(on(wanted, (now, before) => {
    // One that settled leaves the list; only a new one, another box or a box that is back is a reason to ask.
    const had = new Set(before?.split(/[ ,]/));
    if (now.split(/[ ,]/).some((part) => part && !had.has(part))) void refresh();
  }));
  const ended = createMemo(() => opts.changed?.());
  createEffect(on(ended, () => { void refresh(); }, { defer: true }));
  createEffect(on(() => opts.checked?.() ?? null, () => { void refresh(); }, { defer: true }));

  const shown = () => document.visibilityState !== 'hidden';
  const back = () => { if (shown()) void refresh(); };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  const timer = setInterval(() => {
    if (!shown()) return;
    const now = Date.now();
    // Only those that can change by themselves, not every open request in the chat.
    const waits = untrack(() => open().filter((r) => r.own
      ? now < r.expiresAtMs + AFTER_EXPIRY_MS && records()[r.hash]?.state !== 'hidden'
      : (!!book().tried[r.hash] && now < r.expiresAtMs + CLOSED_AFTER_MS) || (records()[r.hash]?.state === 'open' && records()[r.hash]?.direction === 'sent')).map((r) => r.hash));
    if (waits.length) void refresh(waits);
  }, POLL_MS);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  });

  /** The highest of one figure over this device's attempts at a request. */
  const highest = (hash: string, of: (a: Attempt) => number | undefined): number | null => {
    const known = Object.values(book().tried[hash] ?? {}).map(of).filter((n): n is number => typeof n === 'number');
    return known.length ? Math.max(...known) : null;
  };
  return {
    settled: settledOf,
    tried: (hash) => book().tried[hash] !== undefined,
    paying: (hash) => (payingHere().get(seenKey(opts.box(), hash)) ?? 0) > 0,
    unknown: (hash) => book().unknown[hash] !== undefined,
    record: (hash) => records()[hash]
      ?? (book().closed[hash] ? { payment_hash: hash, direction: null, state: 'none', amount_msat: null, at_ms: null } : undefined),
    refresh,
    boxNow: (now) => now + (offset() ?? 0),
    boxOffset: () => offset(),
    heldFrom: (hash) => highest(hash, (a) => a.from),
    mostLeft: (hash) => highest(hash, (a) => a.most),
  };
}

export type PayerState = 'settled' | 'unknown' | 'paying' | 'unresolved' | 'untold' | 'checking' | 'expired' | 'used' | 'unread' | 'payable';
/**
 * What the card of a request someone sent the owner may say and offer.
 * `session`: the box's reply to a payment made here since the app started.
 * `paying`: this page's own payment is under way, and the host has not answered. Nothing is unclear yet, and
 * Pay is not offered.
 * `untold`: tried, expired, and the box has no word of how it ended.
 * Pay is offered only when the box has no payment for it, or one that failed
 * for good. `onceOnly`: a box that takes each request once, also after such a failure (`used`;
 * its 409 `payment_invoice_used`): there a new request is asked for, never this one again.
 * A session that may not read payments (`hidden`) keeps the box's own
 * refusal of a second payment as its guard.
 */
export function payerState(o: { settled: Settled | null; record: PaymentRecord | undefined; tried: boolean; session: string | undefined; expired: boolean; unknown?: boolean; paying?: boolean; onceOnly?: boolean }): PayerState {
  const sent = o.record?.direction === 'sent' ? o.record.state : null;
  if (o.settled?.direction === 'sent' || sent === 'settled' || o.session === 'settled') return 'settled';
  // The box's final "unknown": no Pay, whatever the wallet says or does not say.
  if (o.unknown) return 'unknown';
  if (o.paying) return 'paying';
  if (sent === 'open') return 'unresolved';
  // An attempt without an answer outranks "none" (the box may have stopped before it wrote
  // its record) and "failed" (that may be an earlier attempt's).
  if (o.tried || (sent !== 'failed' && o.session !== undefined && o.session !== 'failed')) {
    return o.expired && o.record !== undefined && o.record.state !== 'unread' ? 'untold' : 'unresolved';
  }
  if (o.record === undefined) return 'checking';
  if (o.expired) return 'expired';
  if (o.onceOnly && sent === 'failed') return 'used';
  return o.record.state === 'unread' ? 'unread' : 'payable';
}

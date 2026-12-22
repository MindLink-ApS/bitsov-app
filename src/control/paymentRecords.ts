import { createEffect, createMemo, createRoot, createSignal, on, onCleanup, untrack } from 'solid-js';
import type { PaymentRecord } from './types';

/**
 * What this box's own payment record says about the requests in a chat, by
 * payment hash. Never from what a contact wrote. `settled` is final at the box,
 * so it is kept on this device per box and not read again; the rest is read:
 * - when a chat with an open request opens, a new one arrives, the window comes
 *   back to the front, a payment here ends, and when Pay is pressed;
 * - every {@link POLL_MS} while the chat is on screen and one of the owner's own
 *   requests can still be paid, or a payment is not settled yet.
 * One read answers for every card in the chat.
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

export type Settled = { direction: 'sent' | 'received'; msat: number | null; at: number | null };
/** `tried`: this device sent a payment for it and has no final answer. `closed`: expired, and not paid when last read. */
type Book = { settled: Record<string, Settled>; tried: Record<string, number>; closed: Record<string, number> };

const empty = (): Book => ({ settled: {}, tried: {}, closed: {} });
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
          book.settled[hash] = { direction: s.direction, msat: typeof s.msat === 'number' ? s.msat : null, at: typeof s.at === 'number' ? s.at : null };
        }
      }
      for (const part of ['tried', 'closed'] as const) {
        const from = saved[part];
        if (isObject(from)) for (const [hash, at] of Object.entries(from)) if (typeof at === 'number') book[part][hash] = at;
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
function change(box: string, edit: (book: Book) => void) {
  // Read again first: another window may have written since.
  const all = load();
  const id = box.toLowerCase();
  const book = structuredClone(all[id] ?? untrack(() => bookOf(id)));
  edit(book);
  all[id] = { settled: newest(book.settled, (s) => s.at ?? 0), tried: newest(book.tried, (at) => at), closed: newest(book.closed, (at) => at) };
  store.setBooks(all);
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(all)); } catch { /* private mode: kept for this session */ }
}

/** Saved before a payment leaves: a restart in the middle still knows not to offer it again. */
export const markTried = (box: string, hash: string) => change(box, (b) => { if (!b.settled[hash]) b.tried[hash] = Date.now(); });
/** The box proved nothing was paid, or that the attempt failed for good. */
export const clearTried = (box: string, hash: string) => { if (untrack(() => bookOf(box)).tried[hash]) change(box, (b) => { delete b.tried[hash]; }); };
/** Tests only. */
export function resetPaymentRecords() {
  try { globalThis.localStorage?.removeItem(KEY); } catch { /* none */ }
  store.setBooks({});
}

export type ChatRequest = { bolt11: string; hash: string; own: boolean; expiresAtMs: number };
export type PaymentRecords = {
  settled: (hash: string) => Settled | null;
  tried: (hash: string) => boolean;
  /** The last read this session, or "none" for one that closed unpaid; undefined before the box has answered. */
  record: (hash: string) => PaymentRecord | undefined;
  /** Ask the box now, for every request in the chat that is not settled. */
  refresh: () => Promise<void>;
};

export function createPaymentRecords(opts: {
  box: () => string;
  requests: () => ChatRequest[];
  read: (bolt11: string[]) => Promise<PaymentRecord[]>;
  /** The box answers at all right now. */
  live: () => boolean;
  /** Changes when a payment made here ended. */
  changed?: () => unknown;
  /** The latest check of a pending result, a new object each time; `fenceCleared`: this app has none left. */
  checked?: () => { fenceCleared: boolean } | null;
}): PaymentRecords {
  const [records, setRecords] = createSignal<Record<string, PaymentRecord>>({});
  const book = createMemo(() => bookOf(opts.box()));
  const open = () => opts.requests().filter((r) => !book().settled[r.hash] && !book().closed[r.hash]).slice(-READ_MAX);
  let running: Promise<void> | null = null;
  let again = false;
  let alive = true;
  onCleanup(() => { alive = false; });

  const readOnce = async () => {
    const box = untrack(opts.box);
    const asked = untrack(open);
    if (!asked.length || !untrack(opts.live)) return;
    const answers = await opts.read(asked.map((r) => r.bolt11)).catch(() => null);
    // Another box, or the chat is gone: this answer is about something else.
    if (!alive || untrack(opts.box) !== box) return;
    const got: Record<string, PaymentRecord> = {};
    asked.forEach((r, i) => {
      const a = answers?.[i];
      // Only an answer for exactly this hash; anything else is no answer.
      got[r.hash] = a && a.payment_hash === r.hash ? a : { payment_hash: r.hash, direction: null, state: 'unread', amount_msat: null, at_ms: null };
    });
    setRecords((old) => ({ ...old, ...got }));
    const now = Date.now();
    const settled = Object.values(got).filter((r) => r.state === 'settled' && r.direction !== null);
    const failed = asked.filter((r) => got[r.hash].state === 'failed' && book().tried[r.hash]);
    const closed = asked.filter((r) => !book().tried[r.hash] && r.expiresAtMs + CLOSED_AFTER_MS < now
      && (got[r.hash].state === 'none' || got[r.hash].state === 'failed'));
    if (!settled.length && !failed.length && !closed.length) return;
    change(box, (b) => {
      for (const r of settled) { b.settled[r.payment_hash] = { direction: r.direction!, msat: r.amount_msat, at: r.at_ms }; delete b.tried[r.payment_hash]; }
      for (const r of failed) delete b.tried[r.hash];
      for (const r of closed) b.closed[r.hash] = now;
    });
  };
  /** One read at a time; a call during one gets an answer read after it was asked. */
  const refresh = (): Promise<void> => {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await readOnce(); } while (again && alive);
    })().finally(() => { running = null; });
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
  createEffect(on(() => opts.checked?.() ?? null, (check) => {
    void refresh().then(() => {
      if (!alive || !check?.fenceCleared) return;
      // Checked: this app has nothing pending, and the box has no such payment.
      for (const r of untrack(open)) {
        const state = untrack(records)[r.hash]?.state;
        if (state === 'none' || state === 'hidden') clearTried(untrack(opts.box), r.hash);
      }
    });
  }, { defer: true }));

  const shown = () => document.visibilityState !== 'hidden';
  const back = () => { if (shown()) void refresh(); };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  const timer = setInterval(() => {
    if (!shown()) return;
    const now = Date.now();
    const waits = untrack(() => open().some((r) => r.own
      ? now < r.expiresAtMs + AFTER_EXPIRY_MS && records()[r.hash]?.state !== 'hidden'
      : !!book().tried[r.hash] || (records()[r.hash]?.state === 'open' && records()[r.hash]?.direction === 'sent')));
    if (waits) void refresh();
  }, POLL_MS);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  });

  return {
    settled: (hash) => book().settled[hash] ?? null,
    tried: (hash) => book().tried[hash] !== undefined,
    record: (hash) => records()[hash]
      ?? (book().closed[hash] ? { payment_hash: hash, direction: null, state: 'none', amount_msat: null, at_ms: null } : undefined),
    refresh,
  };
}

export type PayerState = 'settled' | 'unresolved' | 'checking' | 'expired' | 'unread' | 'payable';
/**
 * What the card of a request someone sent the owner may say and offer.
 * `session`: the box's reply to a payment made here since the app started.
 * Pay is offered only when the box has no payment for it, or one that failed
 * for good; a session that may not read payments (`hidden`) keeps the box's own
 * refusal of a second payment as its guard.
 */
export function payerState(o: { settled: Settled | null; record: PaymentRecord | undefined; tried: boolean; session: string | undefined; expired: boolean }): PayerState {
  const sent = o.record?.direction === 'sent' ? o.record.state : null;
  if (o.settled?.direction === 'sent' || sent === 'settled' || o.session === 'settled') return 'settled';
  if (sent === 'open') return 'unresolved';
  if (sent !== 'failed' && (o.tried || (o.session !== undefined && o.session !== 'failed'))) return 'unresolved';
  if (o.record === undefined) return 'checking';
  if (o.expired) return 'expired';
  return o.record.state === 'unread' ? 'unread' : 'payable';
}

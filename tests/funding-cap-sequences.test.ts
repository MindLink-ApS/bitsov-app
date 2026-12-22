/**
 * The ceiling under any order of events. A model box, as hard as it can be on this app: the box
 * works through the requests it received in an order of its own, and its answers reach the app in
 * any other order, or never (the app then hears a timeout). The box acts on a request only while it
 * is out: by the time the app gives up on it (the host's 15 s timeout drops the connection, and the
 * node's handler with it) or stops, the box has acted on it or never will. A wallet answer is the
 * balance when the box read it. Gifts and invoices are paid
 * while reads are out; the box can change; the app can restart; time passes.
 *
 * After every step, for each box: its balance plus everything still payable to it is at most the
 * ceiling. At the end, once everything is settled, read and expired, the room is the whole room
 * left once the deposit targets the boxes still wait for are paid: nobody is locked out for good.
 *
 * A deposit target has no end of its own: the node waits for it until it is funded, or until a newer
 * start replaces it (`/onboarding/start` keeps one record; nothing else ends or cancels it). So the
 * model box waits for it beyond any day, and each target has its own address.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressShown, fundingGate, fundingSource, openInvoiceMsat, readWallet, reconcileFundingHolds, releaseUnanswered, resetSponsorAsks, restartForTests, unansweredStart } from '../src/control/fundingGate';
import type { Source } from '../src/control/source';
import type { WalletOverview } from '../src/control/types';
import { logActivity, resetActivityLog } from '../src/control/wallet';

const CAP = 50_000;
// How many sequences, how long, and from which: a longer search sets FUNDING_RUNS, FUNDING_STEPS, FUNDING_FIRST.
const RUNS = Number(process.env.FUNDING_RUNS ?? 300);
const STEPS = Number(process.env.FUNDING_STEPS ?? 40);
const FIRST = Number(process.env.FUNDING_FIRST ?? 1);
/**
 * Searches aimed at a few kinds of event each: a rare order among them (two deposit starts the box
 * works on in one order and answers in the other) comes up within a few thousand sequences, where
 * among all kinds it would take far more.
 */
const FOCUS: string[][] = [
  ['deposit', 'invoice', 'read', 'serve', 'answer'],
  ['deposit', 'gift', 'read', 'serve', 'answer', 'timeout'],
  ['gift', 'invoice', 'read', 'learn', 'pay', 'serve', 'answer'],
  ['deposit', 'invoice', 'read', 'serve', 'answer', 'timeout', 'restart', 'time'],
  ['deposit', 'invoice', 'gift', 'read', 'box', 'serve', 'answer'],
  // Every release the app makes, against stale, reordered, repeated and foreign answers: an earlier target
  // funded, the funding-seen state of another start, two starts of the same amount.
  ['deposit', 'same', 'invoice', 'pay', 'check', 'serve', 'answer', 'slow', 'timeout', 'restart', 'time', 'drop'],
  ['deposit', 'same', 'invoice', 'pay', 'learn', 'check', 'read', 'serve', 'answer', 'slow', 'timeout', 'box'],
  ['gift', 'invoice', 'pay', 'learn', 'check', 'read', 'serve', 'answer', 'timeout', 'restart', 'time', 'box'],
  ['same', 'invoice', 'pay', 'check', 'serve', 'answer', 'slow', 'time'],
  ['same', 'deposit', 'invoice', 'pay', 'check', 'serve', 'answer', 'slow', 'time', 'drop', 'restart'],
];
const FOCUS_RUNS = Number(process.env.FUNDING_FOCUS_RUNS ?? 4000);
const BOXES = ['a'.repeat(64), 'b'.repeat(64)];
const walletOf = (sats: number): WalletOverview => ({ balance_msat: sats * 1000, lightning_outbound_msat: 0, channels: [] } as unknown as WalletOverview);

/** Small seeded generator, so a failing sequence can be replayed by its seed. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}

type Payable = { kind: 'invoice' | 'gift' | 'deposit'; id: string; msat: number; expiresAtMs: number; paid: boolean; learned: boolean };
type Box = { id: string; sats: number; items: Payable[]; source: Source; startsSent: number };
/** A request the box received. `act` is the box working on it; its answer is delivered separately. */
type Request = { box: Box; run: number; wallet: boolean; start?: boolean; act: (ok: (v: unknown) => void, fail: (e: unknown) => void) => void;
  ok: (v: unknown) => void; fail: (e: unknown) => void; done: boolean };
type Answer = { req: Request; out: { value: unknown } | { error: unknown } };

function world(seed: number, kinds?: string[]) {
  const pick = rng(seed);
  // Received by a box and not worked on yet; and answers on their way back to the app.
  const received: Request[] = [];
  const answers: Answer[] = [];
  // The app's run: a restart starts a new one. A call from an earlier run never hears its answer.
  let run = 0;
  const calls: { run: number; done: boolean }[] = [];
  const start = (p: Promise<unknown>) => { const c = { run, done: false }; calls.push(c); void p.catch(() => null).finally(() => { c.done = true; }); };
  const open = () => calls.some((c) => c.run === run && !c.done);
  const log: string[] = [];
  let counter = 0;
  let current = 0;
  const T0 = Date.now();
  const mins = (ms: number) => Math.round((ms - T0) / 60000);
  const state = () => `t=${mins(Date.now())} cur=${current} ` + boxes.map((b) => b.id[0] + ':' + b.sats + ' [' + b.items.map((i) => i.id.slice(0, 6) + '/' + i.msat / 1000 + (i.paid ? 'P' : '') + '@' + mins(i.expiresAtMs)).join(',') + ']').join(' ')
    + ' holds=' + (JSON.parse(localStorage.getItem('bitsov.funding-holds') ?? '[]') as { id: string; msat: number; expiresAtMs: number; settledSeq?: number }[])
      .map((h) => h.id.slice(0, 10) + '/' + h.msat / 1000 + '@' + mins(h.expiresAtMs) + (h.settledSeq !== undefined ? 'S' : '')).join(',') + ` recv=${received.length} ans=${answers.length}`;
  const offerEnds = new Map<string, number>();
  // The box acts when the test lets it, in its own order; the answer travels separately and reaches the app
  // only if it is still the run that asked and has not given up on it (a timeout).
  const later = <T,>(box: Box, act: (ok: (v: T) => void, fail: (e: unknown) => void) => void, wallet = false, start = false) =>
    new Promise<T>((ok, fail) => {
      received.push({ box, run, wallet, start, act: act as Request['act'], ok: ok as (v: unknown) => void, fail, done: false });
    });
  const deliver = (a: Answer) => {
    if (a.req.done || a.req.run !== run) return;
    a.req.done = true;
    if ('value' in a.out) a.req.ok(a.out.value); else a.req.fail(a.out.error);
  };
  // A wallet answer from a box that is no longer current is not this box's: it must do nothing at all.
  const foreign: string[] = [];

  const boxes: Box[] = BOXES.map((id) => {
    const box = { id, sats: 30_000 + 1_000 * (BOXES.indexOf(id) * 3), items: [], startsSent: 0 } as unknown as Box;
    const outcome = () => pick(4); // 0, 1: answered; 2: timed out (made anyway); 3: refused (nothing made)
    box.source = {
      // The balance when asked; the answer comes when the test lets it.
      wallet: () => { const snap = box.sats; return later(box, (ok) => ok(walletOf(snap)), true); },
      // The offer link carries its gift amount, so the box makes exactly the gift the app read.
      introductionRead: async (link: string) => {
        if (!offerEnds.has(link)) offerEnds.set(link, Math.floor(Date.now() / 1000) + 3_600);
        return { node_id: 'f'.repeat(64), starter: { gift_msat: Number(link.split('#')[1].split('.')[0]), expires_at: offerEnds.get(link) } };
      },
      invoiceCreate: (msat: number) => later(box, (ok, fail) => {
        const o = outcome();
        if (o === 3) return fail({ code: 'node', message: '/payments/invoice failed (400): refused' });
        const id = `inv${counter += 1}`;
        const expiresAtMs = Date.now() + 3_600_000;
        box.items.push({ kind: 'invoice', id, msat, expiresAtMs, paid: false, learned: false });
        if (o === 2) return fail({ code: 'node', message: '/payments/invoice request failed: operation timed out' });
        ok({ bolt11: id, amount_msat: msat, note: null, expires_at_ms: expiresAtMs });
      }),
      sponsorRequest: (link: string) => later(box, (ok, fail) => {
        const o = outcome();
        if (o === 3) return fail({ code: 'sponsor_purse_exhausted', message: '/sponsor/request failed (409): sponsor_purse_exhausted' });
        const id = `g${counter += 1}`.padEnd(64, '0');
        const msat = Number(link.split('#')[1].split('.')[0]);
        // The box never lets a gift invoice outlive its offer.
        const expiresAtMs = Math.min(Date.now() + 3_600_000, (offerEnds.get(link) ?? 0) * 1000);
        box.items.push({ kind: 'gift', id, msat, expiresAtMs, paid: false, learned: false });
        if (o === 2) return fail({ code: 'node', message: '/sponsor/request request failed: operation timed out' });
        ok({ payment_hash: id, amount_msat: msat, expires_at: Math.floor(expiresAtMs / 1000) });
      }),
      // A deposit target: a new one replaces the box's earlier one; otherwise it waits until it is paid.
      fundStart: (sats: number) => { box.startsSent += 1; return later(box, (ok, fail) => {
        const o = outcome();
        if (o === 3) return fail('/onboarding/start failed (409): onboarding already started');
        for (const i of box.items) if (i.kind === 'deposit' && !i.paid) i.expiresAtMs = Math.min(i.expiresAtMs, Date.now());
        const item: Payable = { kind: 'deposit', id: `d${counter += 1}`, msat: sats * 1000, expiresAtMs: Number.MAX_SAFE_INTEGER, paid: false, learned: false };
        box.items.push(item);
        if (o === 2) return fail('/onboarding/start request failed: operation timed out');
        ok(fundOf(box));
      }, false, true); },
      // Answers about payments come late too, from the box that was asked.
      sponsorRequestStatus: (hash: string) => later(box, (ok) => ok(statusOf(box, hash))),
      fundState: () => later(box, (ok) => ok(fundOf(box))),
    } as unknown as Source;
    return box;
  });
  function statusOf(box: Box, hash: string) {
    const g = box.items.find((i) => i.kind === 'gift' && i.id === hash);
    return { payment_hash: hash, state: g?.paid ? 'received' : 'waiting', amount_msat: g?.msat ?? 0 };
  }
  function fundOf(box: Box) {
    const d = [...box.items].reverse().find((i) => i.kind === 'deposit');
    return d ? { current_step: d.paid ? 'funding-seen' : 'funding', tier: 'full', funding_address: `bc1q${d.id}`, funding_amount_sats_required: d.msat / 1000,
      funding_amount_sats_received: d.paid ? d.msat / 1000 : 0, funding_evidence: null, funded: d.paid } : null;
  }
  /** As the app has it: one source that reaches whichever box is current when a method is called. */
  const live = new Proxy({} as Source, {
    get: (_t, key: keyof Source) => (...a: unknown[]) => (boxes[current].source[key] as (...x: unknown[]) => unknown)(...a),
  });
  const guard = () => fundingSource(() => live, () => ({ nodeId: boxes[current].id, exempt: true }), () => CAP);
  let guarded = guard();
  // What the person can pay: an invoice or gift until it expires; a deposit only at the box's one target, and only
  // while the page shows its address (`addressShown`: an address no room is kept for is never shown).
  const shown = (box: Box, i: Payable) => i.kind !== 'deposit'
    || (fundOf(box)?.funding_address === `bc1q${i.id}` && addressShown(box.id, `bc1q${i.id}`, i.msat / 1000));
  const payable = (box: Box) => box.items.filter((i) => !i.paid && i.expiresAtMs > Date.now() && shown(box, i)).reduce((s, i) => s + i.msat, 0);
  const check = (step: string) => {
    for (const box of boxes) {
      const end = box.sats * 1000 + payable(box);
      if (end > CAP * 1000) throw new Error(`seed ${seed}: box ${box.id[0]} can end with ${end / 1000} sats > ${CAP} after ${step}\n${log.join('\n')}`);
    }
    // Room is kept as a deposit only for a start the box was sent: one only queued when the app quit can make nothing.
    const kept = JSON.parse(localStorage.getItem('bitsov.funding-holds') ?? '[]') as { kind: string; nodeId?: string; settledSeq?: number }[];
    for (const box of boxes) {
      const deposits = kept.filter((h) => h.kind === 'deposit' && h.nodeId === box.id && h.settledSeq === undefined).length;
      if (deposits > box.startsSent) throw new Error(`seed ${seed}: box ${box.id[0]} keeps ${deposits} deposit holds for ${box.startsSent} starts sent after ${step}\n${log.join('\n')}`);
    }
    if (foreign.length) throw new Error(`seed ${seed}: ${foreign[0]} after ${step}\n${log.join('\n')}`);
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

  const steps: Record<string, () => Promise<void> | void> = {
    invoice: () => start(guarded.invoiceCreate((1 + pick(30)) * 1_000_000, '')),
    gift: () => start(guarded.sponsorRequest(`bitsov://introduce#${(5 + pick(20)) * 1_000_000}.${counter += 1}`)),
    deposit: () => start(guarded.fundStart(1_000 * (1 + pick(10)))),
    // Two starts of the same amount: only the address tells them apart.
    same: () => start(guarded.fundStart(4_000)),
    // The app asks the box about its holds, whenever: each answer may be stale, reordered, repeated or another box's.
    check: () => { const asked = boxes[current]; start(reconcileFundingHolds(live, asked.id, () => boxes[current].id)); },
    // The wallet refresh: what it returns is shown, so it must be the current box's.
    read: () => {
      const asked = boxes[current];
      start(guarded.wallet().then(() => { if (boxes[current] !== asked) foreign.push(`a refresh asked on ${asked.id[0]} showed a balance on ${boxes[current].id[0]}`); }));
    },
    // The box works on one request it received: any of them, not the oldest first.
    serve: () => {
      if (!received.length) return;
      const req = received.splice(pick(received.length), 1)[0];
      let out: Answer['out'] = { error: 'no answer' };
      req.act((value) => { out = { value }; }, (error) => { out = { error }; });
      answers.push({ req, out });
    },
    // One answer reaches the app: any of them, not in the order the box worked.
    answer: async () => {
      if (!answers.length) return;
      const a = answers.splice(pick(answers.length), 1)[0];
      const elsewhere = a.req.wallet && a.req.box !== boxes[current] && !a.req.done && a.req.run === run;
      const ids = () => new Set((JSON.parse(localStorage.getItem('bitsov.funding-holds') ?? '[]') as { id: string }[]).map((h) => h.id));
      const before = ids();
      deliver(a);
      await flush();
      // Only a reading releases (removes) a hold; a call that was waiting for its turn may take one meanwhile.
      const after = ids();
      if (elsewhere && [...before].some((id) => !after.has(id))) foreign.push(`a wallet answer from ${a.req.box.id[0]} released a hold on ${boxes[current].id[0]}`);
    },
    // A box slow to record a deposit start: the app gives up on it, and the box records it later (or never).
    slow: () => {
      const waiting = received.filter((r) => r.start && !r.done && r.run === run);
      if (!waiting.length) return;
      const req = waiting[pick(waiting.length)];
      req.done = true;
      req.fail('/onboarding/start request failed: operation timed out');
    },
    // The app gives up on a request (the host's own timeout), before or after the box worked on it. One the box
    // has not worked on yet is worked on just then, or never; its answer is never heard.
    timeout: () => {
      const waiting = [...received, ...answers.map((a) => a.req)].filter((r) => !r.done && r.run === run);
      if (!waiting.length) return;
      const req = waiting[pick(waiting.length)];
      const at = received.indexOf(req);
      // The box may be slow: it still works on it later (within the request limit), at once, or never.
      if (at >= 0 && pick(3)) { received.splice(at, 1); if (pick(2)) req.act(() => {}, () => {}); }
      req.done = true;
      req.fail({ code: 'node', message: '/x request failed: operation timed out' });
    },
    pay: () => {
      const open = boxes.flatMap((b) => b.items.filter((i) => !i.paid && i.expiresAtMs > Date.now() && shown(b, i)).map((i) => [b, i] as const));
      if (!open.length) return;
      const [b, i] = open[pick(open.length)];
      i.paid = true;
      b.sats += i.msat / 1000;
    },
    learn: async () => {
      const done = boxes.flatMap((b) => b.items.filter((i) => i.paid && !i.learned).map((i) => [b, i] as const));
      if (!done.length) return;
      const [b, i] = done[pick(done.length)];
      i.learned = true;
      if (i.kind === 'invoice') logActivity([{ id: `i:${i.id}`, at: Date.now(), kind: 'invoice', direction: 'in', msat: i.msat, who: null, status: 'paid', bolt11: i.id, expiresAt: i.expiresAtMs }] as never);
      else if (i.kind === 'gift') start(guarded.sponsorRequestStatus(i.id));
      // The ordinary wallet refresh asks the box about its holds (a deposit funded, a gift received).
      else start(guarded.wallet());
      void b;
    },
    box: () => { current = 1 - current; },
    // The app stops and starts again, possibly in the middle of a request or between a settlement and the
    // next reading. The box still acts on what it received, as the app stopped; the old run hears nothing.
    restart: () => {
      // The box works on each request it has not yet just as the app stops, later (it is slow to record it,
      // within the request limit), or never. The new run may read the box before it does.
      for (const req of [...received]) {
        const o = pick(3);
        if (o === 2 && req.start) continue;
        received.splice(received.indexOf(req), 1);
        if (o === 1) req.act(() => {}, () => {});
      }
      run += 1;
      restartForTests();
      guarded = guard();
    },
    // Time passes. The app gives up on every request still out (its own limit), but the box gives no deadline for a
    // deposit start: it may still write one any time later (`serve`), or never (`drop`). Other requests the box works
    // on before the time moves, or never (an invoice's hour is counted from the app's failure: see the table).
    time: () => {
      const ms = pick(40) * 60_000;
      if (ms > 0) for (const req of [...received]) {
        if (!req.start) { received.splice(received.indexOf(req), 1); if (pick(2)) req.act(() => {}, () => {}); }
        if (!req.done && req.run === run) { req.done = true; req.fail({ code: 'node', message: '/x request failed: operation timed out' }); }
      }
      vi.setSystemTime(Date.now() + ms);
    },
    // The box never works on one request it received.
    // The box never works on a request; the app's own limit ends its wait.
    drop: () => {
      if (!received.length) return;
      const [req] = received.splice(pick(received.length), 1);
      if (!req.done && req.run === run) { req.done = true; req.fail({ code: 'node', message: '/x request failed: operation timed out' }); }
    },
  };
  // Each sequence uses its own share of the kinds of event (the box always works and answers), so rare
  // orders among a few kinds come up as often as the common ones among all.
  // FUNDING_KINDS names them for a search aimed at a few kinds.
  const only = kinds ?? process.env.FUNDING_KINDS?.split(',');
  const names = Object.keys(steps).filter((name) => (only ? only.includes(name) : name === 'serve' || name === 'answer' || pick(2) === 0));

  return {
    async run(n: number) {
      log.push('kinds: ' + names.join(' '));
      for (let k = 0; k < n; k++) {
        const name = names[pick(names.length)];
        await steps[name]();
        await flush();
        log.push(name + ' ' + state());
        check(`${k}: ${name}`);
      }
    },
    /** Every answer given, every payment learned, two days later; then the deposits still waited for paid: the whole room is free again. */
    async drain() {
      // Answer everything, including reads the calls make again, until every call has ended.
      const settle = async () => {
        for (let i = 0; i < 4_000 && (received.length || answers.length || open()); i++) {
          if (received.length) { const req = received.shift()!; let out: Answer['out'] = { error: 'no answer' };
            req.act((value) => { out = { value }; }, (error) => { out = { error }; }); answers.push({ req, out }); }
          else if (answers.length) deliver(answers.shift()!);
          await flush();
          log.push('drain ' + state());
          check('drain');
        }
        if (open()) throw new Error(`seed ${seed}: calls still open after drain\n${log.join('\n')}`);
      };
      await settle();
      const reconcileAll = async () => { for (const b of boxes) await reconcileFundingHolds({ sponsorRequestStatus: async (h: string) => statusOf(b, h), fundState: async () => fundOf(b) } as never, b.id); };
      const payWaiting = () => { for (const b of boxes) for (const i of b.items) if (!i.paid && i.expiresAtMs > Date.now() && shown(b, i)) { i.paid = true; b.sats += i.msat / 1000; } };
      // Every settlement learned: the next reading takes every settled hold away, restart or not.
      for (const b of boxes) for (const i of b.items) if (i.paid && !i.learned && i.kind === 'invoice') {
        i.learned = true;
        logActivity([{ id: `i:${i.id}`, at: Date.now(), kind: 'invoice', direction: 'in', msat: i.msat, who: null, status: 'paid', bolt11: i.id, expiresAt: i.expiresAtMs }] as never);
      }
      for (const b of boxes) await reconcileFundingHolds({ sponsorRequestStatus: async (h: string) => statusOf(b, h), fundState: async () => fundOf(b) } as never, b.id);
      await readWallet(() => Promise.resolve(walletOf(boxes[current].sats)));
      const stuck = (JSON.parse(localStorage.getItem('bitsov.funding-holds') ?? '[]') as { id: string; settledSeq?: number }[]).filter((h) => h.settledSeq !== undefined);
      if (stuck.length) throw new Error(`seed ${seed}: settled holds left after a reading: ${stuck.map((h) => h.id).join(', ')}\n${log.join('\n')}`);
      vi.setSystemTime(Date.now() + 2 * 86_400_000);
      for (const b of boxes) for (const i of b.items) if (i.paid && !i.learned && i.kind === 'invoice') {
        i.learned = true;
        logActivity([{ id: `i:${i.id}`, at: Date.now(), kind: 'invoice', direction: 'in', msat: i.msat, who: null, status: 'paid', bolt11: i.id, expiresAt: i.expiresAtMs }] as never);
      }
      let box = boxes[current];
      await readWallet(() => Promise.resolve(walletOf(box.sats)));
      // A box still waits for its last deposit target, if unpaid, beyond any day: its room stays held, on that box only.
      for (const b of boxes) if (payable(b) > 0 && openInvoiceMsat(Date.now(), undefined, b.id) < payable(b)) throw new Error(`seed ${seed}: box ${b.id[0]} holds ${openInvoiceMsat(Date.now(), undefined, b.id) / 1000} for ${payable(b) / 1000} still payable\n${log.join('\n')}`);
      // That target paid at last: every hold of the box ends with the next reading, so nobody is locked out for good.
      payWaiting();
      check('the waiting deposits paid');
      await reconcileAll();
      // A start the box never answered, or a target whose address the page hides: the page offers "Try again".
      // Pressed until a start is answered and its target paid: then nothing is held for any of them.
      const again = (b: Box) => {
        const st = fundOf(b);
        return unansweredStart(b.id) ?? (st && !st.funded && !addressShown(b.id, st.funding_address, st.funding_amount_sats_required) ? st.funding_amount_sats_required : null);
      };
      for (let k = 0; k < 40; k++) {
        await readWallet(() => Promise.resolve(walletOf(boxes[current].sats)));
        const idx = boxes.findIndex((b) => again(b) !== null);
        if (idx < 0) break;
        current = idx;
        log.push(`try again on ${boxes[idx].id[0]}`);
        const sats = again(boxes[idx])!;
        releaseUnanswered(boxes[idx].id);
        start(guarded.fundStart(sats));
        await settle();
        await reconcileAll();
        payWaiting();
        check('try again');
        await reconcileAll();
      }
      box = boxes[current];
      const reading = await readWallet(() => Promise.resolve(walletOf(box.sats)));
      return { box, gate: fundingGate(box.id, reading.wallet, true, CAP, openInvoiceMsat(), reading.askedSeq), log };
    },
  };
}

describe('the ceiling under any order of events', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); resetSponsorAsks(); resetActivityLog(); });
  afterEach(() => { vi.useRealTimers(); resetSponsorAsks(); resetActivityLog(); });

  it.each(Array.from({ length: RUNS }, (_, i) => i + FIRST))('seed %i: never above the ceiling, never locked out', async (seed) => {
    const w = world(seed);
    await w.run(STEPS);
    const { box, gate, log } = await w.drain();
    if (openInvoiceMsat() !== 0) throw new Error(`still held ${openInvoiceMsat() / 1000} after drain\n${log.join('\n')}\nholds ${localStorage.getItem('bitsov.funding-holds')}`);
    expect(gate.roomMsat).toBe(Math.max(0, CAP - box.sats) * 1000);
  });

  describe.each(FOCUS.map((kinds) => [kinds.join(' ')]))('only %s', (kinds) => {
    it.each(Array.from({ length: FOCUS_RUNS }, (_, i) => i + 1))('seed %i', async (seed) => {
      const w = world(seed, kinds.split(' '));
      await w.run(60);
      const { box, gate, log } = await w.drain();
      if (openInvoiceMsat() !== 0) throw new Error(`still held ${openInvoiceMsat() / 1000} after drain\n${log.join('\n')}\nholds ${localStorage.getItem('bitsov.funding-holds')}`);
      expect(gate.roomMsat).toBe(Math.max(0, CAP - box.sats) * 1000);
    });
  });

  it('a deposit the box still waits for after a day keeps its room until it is funded, also across a restart', async () => {
    let sats = 30_000;
    let state: Record<string, unknown> | null = null;
    const source = {
      wallet: async () => walletOf(sats),
      fundStart: async (n: number) => { state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qwait', funding_amount_sats_required: n, funding_amount_sats_received: 0, funding_evidence: null, funded: false }; return state; },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await guarded.fundStart(15_000);
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    await guarded.wallet();
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(15_000_000);
    restartForTests();
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(15_000_000);
    // The other box is not where it can arrive: its room is not touched.
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[1])).toBe(0);
    // Paid at last: the box says funded, and the next reading frees the hold, as the balance now holds it.
    sats = 45_000;
    state = { ...state!, current_step: 'funding-seen', funding_amount_sats_received: 15_000, funded: true };
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(0);
  });

  it('a deposit start with no answer waits with the box: kept whatever the box shows, even no record at all, until it is adopted or tried again', async () => {
    let state: Record<string, unknown> | null = null;
    const source = {
      wallet: async () => walletOf(30_000),
      fundStart: async () => { throw { code: 'node', message: '/onboarding/start request failed: operation timed out' }; },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await expect(guarded.fundStart(10_000)).rejects.toBeTruthy();
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    // The box shows a target this app never heard of: it may be this one. It stays.
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qunheard', funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    restartForTests();
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    // No deposit record at all: the box gives no deadline, so it may still write the start. It stays.
    state = null;
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
  });

  it('an earlier target shown funded says nothing about a later start the box may still record', async () => {
    let sats = 30_000;
    let state: Record<string, unknown> | null = null;
    let answerStart = true;
    const source = {
      wallet: async () => walletOf(sats),
      fundStart: async () => {
        if (!answerStart) throw { code: 'node', message: '/onboarding/start request failed: operation timed out' };
        state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qfirst', funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
        return state;
      },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await guarded.fundStart(10_000);
    // The first target is paid and the box says so.
    sats = 40_000;
    state = { ...state!, current_step: 'funding-seen', funding_amount_sats_received: 10_000, funded: true };
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(0);
    // A second start for the rest: the app gives up on it; the box has not recorded it yet.
    answerStart = false;
    await expect(guarded.fundStart(10_000)).rejects.toBeTruthy();
    // A read right away still shows the first target, funded. That is not this start's end.
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    // Past the request limit, the box shows the second target waiting: still held. Funded at last: free.
    vi.setSystemTime(Date.now() + 60_000);
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qsecond', funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    sats = 50_000;
    state = { ...state, current_step: 'funding-seen', funding_amount_sats_received: 10_000, funded: true };
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(0);
  });

  it('a box slow to record a start: an empty answer right after it proves nothing; only one asked after the start could still be working does', async () => {
    let state: Record<string, unknown> | null = null;
    const source = {
      wallet: async () => walletOf(30_000),
      // The app gives up; the box has not recorded the start yet.
      fundStart: async () => { throw { code: 'node', message: '/onboarding/start request failed: operation timed out' }; },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await expect(guarded.fundStart(10_000)).rejects.toBeTruthy();
    // The app starts again at once and reads the box: no record yet. The hold stays.
    restartForTests();
    vi.setSystemTime(Date.now() + 30_000);
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    // The box records it now: a target this app never heard of, for this amount. Still held.
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qlate', funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    vi.setSystemTime(Date.now() + 60_000);
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
  });

  it('a start with no answer: no empty answer ends it, however late; trying again does', async () => {
    let answerStart = false;
    let state: Record<string, unknown> | null = null;
    const source = {
      wallet: async () => walletOf(40_000),
      fundStart: async (sats: number) => {
        if (!answerStart) throw { code: 'node', message: '/onboarding/start request failed: operation timed out' };
        state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qagain', funding_amount_sats_required: sats, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
        return state;
      },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await expect(guarded.fundStart(10_000)).rejects.toBeTruthy();
    expect(unansweredStart(BOXES[0])).toBe(10_000);
    // The box may still write it: an empty answer a day later, or after a restart, proves nothing.
    vi.setSystemTime(Date.now() + 86_400_000);
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    restartForTests();
    await reconcileFundingHolds(source, BOXES[0]);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
    expect(unansweredStart(BOXES[0])).toBe(10_000);
    // "Try again" lets it go (its address was never learned, and is never shown), then asks with the same amount.
    answerStart = true;
    releaseUnanswered(BOXES[0]);
    await guarded.fundStart(10_000);
    expect(unansweredStart(BOXES[0])).toBe(null);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(10_000_000);
  });

  it('a start with no answer that the box shows later is adopted and shown; one let go is never shown when written late', async () => {
    let state: Record<string, unknown> | null = null;
    let next: 'fail' | 'answer' = 'fail';
    const source = {
      wallet: async () => walletOf(20_000),
      fundStart: async (sats: number) => {
        if (next === 'fail') throw { code: 'node', message: '/onboarding/start request failed: operation timed out' };
        state = { current_step: 'funding', tier: 'full', funding_address: `bc1q${sats}`, funding_amount_sats_required: sats, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
        return state;
      },
      fundState: async () => state,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await expect(guarded.fundStart(20_000)).rejects.toBeTruthy();
    // The box shows it now (funded or not, a target this app never learned, its amount): adopted, so shown.
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qlate', funding_amount_sats_required: 20_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    expect(addressShown(BOXES[0], 'bc1qlate', 20_000)).toBe(true);
    await guarded.fundState();
    expect(unansweredStart(BOXES[0])).toBe(null);
    expect(addressShown(BOXES[0], 'bc1qlate', 20_000)).toBe(true);
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(20_000_000);
    // A new start is answered: the adopted one is over; another start with no answer, let go by "Try again", then
    // written late, is never shown, and nothing is held for it.
    next = 'answer';
    await guarded.fundStart(5_000);
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(5_000_000);
    next = 'fail';
    await expect(guarded.fundStart(7_000)).rejects.toBeTruthy();
    releaseUnanswered(BOXES[0]);
    await guarded.wallet();
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qgone', funding_amount_sats_required: 7_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    await guarded.fundState();
    expect(addressShown(BOXES[0], 'bc1qgone', 7_000)).toBe(false);
    expect(addressShown(BOXES[0], 'bc1q5000', 5_000)).toBe(true);
  });

  it('a start only queued behind another when the app quits was never sent: the next run keeps no room for it', async () => {
    let answer: (() => void) | null = null;
    let sent = 0;
    const source = {
      wallet: async () => walletOf(10_000),
      fundStart: (sats: number) => { sent += 1; return new Promise((_ok, fail) => { answer = () => fail({ code: 'node', message: '/onboarding/start request failed: operation timed out' }); void sats; }); },
      fundState: async () => null,
      sponsorRequestStatus: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    void guarded.fundStart(5_000).catch(() => null);
    await vi.waitFor(() => expect(sent).toBe(1));
    // The second takes its room, then waits for the first one's turn: never sent.
    void guarded.fundStart(7_000).catch(() => null);
    await vi.waitFor(() => expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(12_000_000));
    expect(sent).toBe(1);
    void answer;
    restartForTests();
    // The first was sent: the box may still write it. The second can make nothing.
    expect(openInvoiceMsat(Date.now(), undefined, BOXES[0])).toBe(5_000_000);
    expect(unansweredStart(BOXES[0])).toBe(5_000);
  });

  it('a restart between a settlement and the next reading: that reading still releases the hold', async () => {
    let sats = 30_000;
    const source = {
      wallet: async () => walletOf(sats),
      introductionRead: async () => ({ node_id: 'f'.repeat(64), starter: { gift_msat: 15_000_000, expires_at: Math.floor(Date.now() / 1000) + 3_600 } }),
      sponsorRequest: async () => ({ payment_hash: '2'.repeat(64), amount_msat: 15_000_000, expires_at: Math.floor(Date.now() / 1000) + 3_600 }),
      sponsorRequestStatus: async (h: string) => ({ payment_hash: h, state: 'received', amount_msat: 15_000_000 }),
      fundState: async () => null,
    } as unknown as Source;
    const before = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await before.sponsorRequest('bitsov://introduce#x');
    sats = 45_000;
    await before.sponsorRequestStatus('2'.repeat(64));
    expect(openInvoiceMsat()).toBe(15_000_000);
    restartForTests();
    const after = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    await after.wallet();
    expect(openInvoiceMsat()).toBe(0);
  });

  it('a restart in the middle of a request: its hold lasts the full hour from the new start, then ends', async () => {
    const source = {
      wallet: async () => walletOf(30_000),
      invoiceCreate: () => new Promise(() => {}),
      fundState: async () => null,
    } as unknown as Source;
    const before = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    void before.invoiceCreate(20_000_000, '');
    await vi.waitFor(() => expect(openInvoiceMsat()).toBe(20_000_000));
    // The request is out for 50 minutes; the app stops; the box may have made it just then, for an hour.
    vi.setSystemTime(Date.now() + 50 * 60_000);
    const stopped = Date.now();
    restartForTests();
    const after = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    vi.setSystemTime(stopped + 59 * 60_000);
    await after.wallet();
    expect(openInvoiceMsat()).toBe(20_000_000);
    // A second restart does not restart it again.
    restartForTests();
    vi.setSystemTime(stopped + 61 * 60_000);
    await after.wallet();
    expect(openInvoiceMsat()).toBe(0);
  });

  it('the reviewed case: a gift settles while an earlier wallet answer is out; that answer gives no room', async () => {
    let answer: (w: WalletOverview) => void = () => {};
    let sats = 30_000;
    let hash = '';
    const source = {
      wallet: () => { const snap = sats; return new Promise<WalletOverview>((ok) => { answer = (w) => ok(w ?? walletOf(snap)); }); },
      introductionRead: async () => ({ node_id: 'f'.repeat(64), starter: { gift_msat: 15_000_000, expires_at: Math.floor(Date.now() / 1000) + 3_600 } }),
      sponsorRequest: async () => { hash = '1'.repeat(64); return { payment_hash: hash, amount_msat: 15_000_000, expires_at: Math.floor(Date.now() / 1000) + 3_600 }; },
      sponsorRequestStatus: async (h: string) => ({ payment_hash: h, state: 'received', amount_msat: 15_000_000 }),
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc1x', amount_msat: msat, note: null, expires_at_ms: Date.now() + 3_600_000 }),
      fundState: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: BOXES[0], exempt: true }), () => CAP);
    const gift = guarded.sponsorRequest('bitsov://introduce#x');
    await Promise.resolve(); answer(walletOf(30_000));
    await gift;
    // An invoice is asked for: its wallet read goes out with 30,000 (before the gift is paid).
    const invoice = guarded.invoiceCreate(20_000_000, '');
    await Promise.resolve();
    const early = answer;
    // The gift is paid and learned; a later reading holds it and releases its hold.
    sats = 45_000;
    await guarded.sponsorRequestStatus(hash);
    const later = guarded.wallet();
    await Promise.resolve(); answer(walletOf(45_000));
    await later;
    // The early answer arrives now: it is stale, so the call reads again.
    early(walletOf(30_000));
    for (let i = 0; i < 6; i++) await Promise.resolve();
    answer(walletOf(45_000));
    const made = await invoice as { amount_msat: number };
    expect(made.amount_msat).toBe(5_000_000);
  });
});

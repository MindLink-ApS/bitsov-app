/**
 * The ceiling under any order of events. A model box, as hard as it can be on this app: a wallet
 * answer is the balance when it was asked (the oldest it could be) and may arrive late and in any
 * order; a request that timed out may still exist at the box; gifts and invoices are paid while
 * reads are out; the box can change; time passes.
 *
 * After every step, for each box: its balance plus everything still payable to it is at most the
 * ceiling. At the end, once everything is settled, read and expired, the room is the whole room
 * left: nobody is locked out for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fundingGate, fundingSource, openInvoiceMsat, readWallet, reconcileFundingHolds, resetSponsorAsks, restartForTests } from '../src/control/fundingGate';
import type { Source } from '../src/control/source';
import type { WalletOverview } from '../src/control/types';
import { logActivity, resetActivityLog } from '../src/control/wallet';

const CAP = 50_000;
const BOXES = ['a'.repeat(64), 'b'.repeat(64)];
const walletOf = (sats: number): WalletOverview => ({ balance_msat: sats * 1000, lightning_outbound_msat: 0, channels: [] } as unknown as WalletOverview);

/** Small seeded generator, so a failing sequence can be replayed by its seed. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}

type Payable = { kind: 'invoice' | 'gift' | 'deposit'; id: string; msat: number; expiresAtMs: number; paid: boolean; learned: boolean };
type Box = { id: string; sats: number; items: Payable[]; source: Source };
type Deferred = { box: Box; run: number; settle: () => void; wallet?: boolean };

function world(seed: number) {
  const pick = rng(seed);
  const deferred: Deferred[] = [];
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
      .map((h) => h.id.slice(0, 10) + '/' + h.msat / 1000 + '@' + mins(h.expiresAtMs) + (h.settledSeq !== undefined ? 'S' : '')).join(',') + ` def=${deferred.length}`;
  const offerEnds = new Map<string, number>();
  // The box acts when the test lets it; the answer reaches the app only if the app is still the run that asked.
  const later = <T,>(box: Box, act: (ok: (v: T) => void, fail: (e: unknown) => void) => void, wallet = false) =>
    new Promise<T>((ok, fail) => { const asked = run; deferred.push({ box, run: asked, wallet, settle: () => (asked === run ? act(ok, fail) : act(() => {}, () => {})) }); });
  // A wallet answer from a box that is no longer current is not this box's: it must do nothing at all.
  const foreign: string[] = [];

  const boxes: Box[] = BOXES.map((id) => {
    const box = { id, sats: 30_000 + 1_000 * (BOXES.indexOf(id) * 3), items: [] } as unknown as Box;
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
      // A deposit target: a new one replaces the box's earlier one; it waits a day.
      fundStart: (sats: number) => later(box, (ok, fail) => {
        const o = outcome();
        if (o === 3) return fail('/onboarding/start failed (409): onboarding already started');
        for (const i of box.items) if (i.kind === 'deposit' && !i.paid) i.expiresAtMs = Math.min(i.expiresAtMs, Date.now());
        const item: Payable = { kind: 'deposit', id: `d${counter += 1}`, msat: sats * 1000, expiresAtMs: Date.now() + 86_400_000, paid: false, learned: false };
        box.items.push(item);
        if (o === 2) return fail('/onboarding/start request failed: operation timed out');
        ok(fundOf(box));
      }),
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
    return d ? { current_step: 'awaiting_funding', tier: 'full', funding_address: 'bc1q', funding_amount_sats_required: d.msat / 1000,
      funding_amount_sats_received: d.paid ? d.msat / 1000 : 0, funding_evidence: null, funded: d.paid } : null;
  }
  /** As the app has it: one source that reaches whichever box is current when a method is called. */
  const live = new Proxy({} as Source, {
    get: (_t, key: keyof Source) => (...a: unknown[]) => (boxes[current].source[key] as (...x: unknown[]) => unknown)(...a),
  });
  const guard = () => fundingSource(() => live, () => ({ nodeId: boxes[current].id, exempt: true }), () => CAP);
  let guarded = guard();
  const payable = (box: Box) => box.items.filter((i) => !i.paid && i.expiresAtMs > Date.now()).reduce((s, i) => s + i.msat, 0);
  const check = (step: string) => {
    for (const box of boxes) {
      const end = box.sats * 1000 + payable(box);
      if (end > CAP * 1000) throw new Error(`seed ${seed}: box ${box.id[0]} can end with ${end / 1000} sats > ${CAP} after ${step}\n${log.join('\n')}`);
    }
    if (foreign.length) throw new Error(`seed ${seed}: ${foreign[0]} after ${step}\n${log.join('\n')}`);
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

  const steps: Record<string, () => Promise<void> | void> = {
    invoice: () => start(guarded.invoiceCreate((1 + pick(30)) * 1_000_000, '')),
    gift: () => start(guarded.sponsorRequest(`bitsov://introduce#${(5 + pick(20)) * 1_000_000}.${counter += 1}`)),
    deposit: () => start(guarded.fundStart(1_000 * (1 + pick(20)))),
    // The wallet refresh: what it returns is shown, so it must be the current box's.
    read: () => {
      const asked = boxes[current];
      start(guarded.wallet().then(() => { if (boxes[current] !== asked) foreign.push(`a refresh asked on ${asked.id[0]} showed a balance on ${boxes[current].id[0]}`); }));
    },
    answer: async () => {
      if (!deferred.length) return;
      const d = deferred.splice(pick(deferred.length), 1)[0];
      const elsewhere = d.wallet && d.box !== boxes[current];
      const before = localStorage.getItem('bitsov.funding-holds');
      d.settle();
      await flush();
      if (elsewhere && localStorage.getItem('bitsov.funding-holds') !== before) foreign.push(`a wallet answer from ${d.box.id[0]} changed the holds on ${boxes[current].id[0]}`);
    },
    pay: () => {
      const open = boxes.flatMap((b) => b.items.filter((i) => !i.paid && i.expiresAtMs > Date.now()).map((i) => [b, i] as const));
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
      run += 1;
      for (const d of deferred.splice(0).filter((x) => x.run < run)) d.settle();
      restartForTests();
      guarded = guard();
    },
    time: () => { vi.setSystemTime(Date.now() + pick(40) * 60_000); },
  };
  const names = Object.keys(steps);

  return {
    async run(n: number) {
      for (let k = 0; k < n; k++) {
        const name = names[pick(names.length)];
        await steps[name]();
        await flush();
        log.push(name + ' ' + state());
        check(`${k}: ${name}`);
      }
    },
    /** Every answer given, every payment learned, two days later: the whole room is free again. */
    async drain() {
      // Answer everything, including reads the calls make again, until every call has ended.
      for (let i = 0; i < 2_000 && (deferred.length || open()); i++) {
        if (deferred.length) deferred.shift()!.settle();
        await flush();
        log.push('drain ' + state());
        check('drain');
      }
      expect(open()).toBe(false);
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
      const box = boxes[current];
      const settled = readWallet(() => Promise.resolve(walletOf(box.sats)));
      const reading = await settled;
      return { box, gate: fundingGate(box.id, reading.wallet, true, CAP, openInvoiceMsat(), reading.askedSeq), log };
    },
  };
}

describe('the ceiling under any order of events', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); resetSponsorAsks(); resetActivityLog(); });
  afterEach(() => { vi.useRealTimers(); resetSponsorAsks(); resetActivityLog(); });

  it.each(Array.from({ length: 300 }, (_, i) => i + 1))('seed %i: never above the ceiling, never locked out', async (seed) => {
    const w = world(seed);
    await w.run(40);
    const { box, gate } = await w.drain();
    expect(openInvoiceMsat()).toBe(0);
    expect(gate.roomMsat).toBe(Math.max(0, CAP - box.sats) * 1000);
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

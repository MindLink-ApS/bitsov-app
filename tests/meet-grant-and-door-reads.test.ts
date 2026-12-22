import { afterEach, describe, expect, it } from 'vitest';
import { meetState, type MeetFacts } from '../src/control/meetState';
import { doorQuoteReader, gatedPay, messageSendPath, type DoorRead } from '../src/control/sendPath';
import { setLanguagePref } from '../src/i18n';
import type { BudgetView, FirstContactQuote } from '../src/control/types';

afterEach(() => setLanguagePref('en'));

const PEER = 'ef'.repeat(32);
const NOW = 70_000_000;
const WRITE = 'You can write now.';
const WAIT = 'Their price for a message has not arrived yet.';
const APPROVE = 'Approve an amount for messages first.';
const USED = 'What you approved for messages is used up. Approve more first.';

describe('a live Touch ID grant while the price is not known yet', () => {
  // Autopay off, no window: Send pays through a live grant for this contact, or asks for one.
  const view = (grant: 'none' | 'live' | 'small'): BudgetView => ({
    paused: false, waiting_for_owner: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
    preset: 'everyday', ceiling_msat: 40_000, spent_msat: 0, unsettled_msat: 0, accounted_msat: 0,
    rows: [{ target: PEER, room: false, limit_msat: 20_000, spent_msat: 0, accounted_msat: 0 }],
    presets: [], window_ms: 86_400_000, max_daily_msat: 100_000,
    node_grant: grant === 'none' ? null : {
      expires_at_ms: NOW + 86_400_000, budget_msat: 50_000, remaining_msat: grant === 'live' ? 25_000 : 2_000,
      per_call_max_msat: 6_000, message_per_payment_max_msat: 6_000, envelopes: { [PEER]: NOW + 86_400_000 },
    },
  } as unknown as BudgetView);
  const next = (grant: 'none' | 'live' | 'small', cost: number | null) => {
    const facts: MeetFacts = {
      known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, connected: true, reached: true, waited: 0, answering: 0,
      session: true, cost, funds: 100_000, keepsDialing: true, remote: false,
      ...gatedPay(true, messageSendPath({
        budget: view(grant), target: PEER, room: false, costMsat: cost, nowMs: NOW, budgetStale: false, spendPending: false,
        noEnvelopeFor: null, readmit: false, message: true, windowOpen: false, touchable: true,
      })),
    };
    return meetState(facts, 'Anna').next;
  };

  it.each<[grant: 'none' | 'live' | 'small', cost: number | null, line: string]>([
    // No grant: nothing approved, price or not.
    ['none', null, APPROVE],
    ['none', 3_000, APPROVE],
    // A grant, price unknown: Send would not ask again, so the page waits for the price.
    ['live', null, WAIT],
    ['live', 3_000, WRITE],
    // A grant too small for this price: what was approved is used up.
    ['small', 3_000, USED],
    // Too small is only known with a price: until then, wait.
    ['small', null, WAIT],
  ])('grant %s, price %s: %s', (grant, cost, line) => {
    expect(next(grant, cost)).toBe(line);
  });
});

describe('door quote reads: one at a time per contact, and a failure never replaces a valid quote', () => {
  const quote = (expiresAtSecs: number): FirstContactQuote =>
    ({ recipient: PEER, admission_msat: 0, message_msat: 1_000, max_routing_fee_msat: 2_000, total_msat: 3_000, expires_at: expiresAtSecs });

  function world() {
    let now = NOW;
    let held: DoorRead | null = null;
    const pending: { ok: (q: FirstContactQuote | null) => void; fail: (e: unknown) => void }[] = [];
    const reads: string[] = [];
    const tick = doorQuoteReader(
      (peer) => { reads.push(peer); return new Promise((ok, fail) => pending.push({ ok, fail })); },
      () => held, (d) => { held = d; }, () => now,
    );
    const settle = () => new Promise((r) => setTimeout(r, 0));
    return { tick, pending, reads, held: () => held, at: (ms: number) => { now = ms; }, settle };
  }

  it('a read still under way: no second read starts', async () => {
    const w = world();
    w.tick(PEER); w.tick(PEER); w.tick(PEER);
    expect(w.reads.length).toBe(1);
    w.pending[0].ok(quote(NOW / 1000 + 60));
    await w.settle();
    expect(w.held()?.quote?.total_msat).toBe(3_000);
  });

  it('quote first, then a failed refresh while it is still valid: the quote stays', async () => {
    const w = world();
    w.tick(PEER);
    w.pending[0].ok(quote(NOW / 1000 + 20));
    await w.settle();
    // Close to its end it is read again; that read fails while the quote is still valid.
    w.at(NOW + 10_000);
    w.tick(PEER);
    expect(w.reads.length).toBe(2);
    w.pending[1].fail({ code: 'node', message: 'rate limited' });
    await w.settle();
    expect(w.held()?.quote?.total_msat).toBe(3_000);
    // Once it has run out, a failure is what there is.
    w.at(NOW + 30_000);
    w.tick(PEER);
    w.pending[2].fail({ code: 'node', message: 'offline' });
    await w.settle();
    expect(w.held()?.quote).toBe(null);
    expect(w.held()?.error).toBeTruthy();
  });

  it('failure first, then a quote: the quote replaces the failure', async () => {
    const w = world();
    w.tick(PEER);
    w.pending[0].fail({ code: 'node', message: 'offline' });
    await w.settle();
    expect(w.held()?.quote).toBe(null);
    w.tick(PEER);
    w.pending[1].ok(quote(NOW / 1000 + 60));
    await w.settle();
    expect(w.held()?.quote?.total_msat).toBe(3_000);
    expect(w.held()?.error).toBeUndefined();
  });

  it('a valid quote far from its end is not read again', () => {
    const w = world();
    w.tick(PEER);
    w.pending[0].ok(quote(NOW / 1000 + 60));
    return w.settle().then(() => { w.tick(PEER); expect(w.reads.length).toBe(1); });
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { meetState, type MeetFacts } from '../src/control/meetState';
import { doorQuoteProblem, firstContactWanted, gatedPay, messagePrice, messageSendPath } from '../src/control/sendPath';
import { budgetStand, costToSend } from '../src/control/state';
import { setLanguagePref } from '../src/i18n';
import type { BudgetView, FirstContactQuote, PriceQuote } from '../src/control/types';

afterEach(() => setLanguagePref('en'));

/*
 * After an accept, "You can write now" goes by the figure Send stands against the budget (`messagePrice`).
 * The page reads it only once the box holds a session with them, so it is the plain price: their door's
 * total, which the box would refuse for them, is never promised. Until it is read, nothing is.
 */
const PEER = 'cd'.repeat(32);
const NOW = 50_000_000;
const PRICE: PriceQuote = { kind: 0, own_msat: 1_000, peer_msat: 2_000, peer_age_secs: 3, peer_stale: false, max_routing_fee_msat: 1_000 };
const PLAIN = costToSend({ kind: 'peer', id: PEER }, PRICE)!.msat; // 3,000: the message and its fee ceiling
const door = (admission: number, expiresAt = NOW / 1000 + 60): FirstContactQuote =>
  ({ recipient: PEER, admission_msat: admission, message_msat: 2_000, max_routing_fee_msat: 1_000, total_msat: admission + 3_000, expires_at: expiresAt });

// Autopay open, no line for them in the book (a first contact), a grant with `left` remaining.
const view = (left: number): BudgetView => ({
  paused: false, waiting_for_owner: false,
  autopay: { state: 'open', open_until_ms: NOW + 600_000, ceiling_msat: 40_000, basis: null },
  preset: 'everyday', ceiling_msat: 40_000, spent_msat: 0, unsettled_msat: 0, accounted_msat: 0, rows: [],
  presets: [{ id: 'everyday', contact_msat: 20_000, room_msat: 20_000, ceiling_msat: 40_000 }], window_ms: 86_400_000, max_daily_msat: 100_000,
  node_grant: { expires_at_ms: NOW + 86_400_000, budget_msat: 50_000, remaining_msat: left, per_call_max_msat: 6_000, message_per_payment_max_msat: 6_000 },
} as unknown as BudgetView);

function page(b: BudgetView, quote: PriceQuote | null): { next?: string; canWrite: boolean; needsBudget?: true; cost: number | null } {
  const cost = messagePrice({ quote, session: true, doorWanted: false, door: null, doorRefused: () => false, name: 'Anna' }).msat;
  const facts: MeetFacts = {
    known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, connected: true, reached: true, waited: 0, answering: 0,
    session: true, cost, funds: 100_000, keepsDialing: true, remote: false,
    ...gatedPay(true, messageSendPath({
      budget: b, target: PEER, room: false, costMsat: cost, nowMs: NOW, budgetStale: false, spendPending: false,
      noEnvelopeFor: null, readmit: false, message: true, session: true, windowOpen: false, touchable: false,
    })),
  };
  return { ...meetState(facts, 'Anna'), cost };
}

const WRITE = 'You can write now.';
const WAIT = 'Their price for a message has not arrived yet.';
const USED = 'What you approved for messages is used up. Approve more first.';

it('someone new is priced by the door quote', () => {
  expect(firstContactWanted(view(50_000), PEER, false, false, false, true)).toBe(true);
});

it('the plain price, with a line in the book or none: it can be written', () => {
  const b = view(50_000);
  expect(page(b, PRICE)).toMatchObject({ cost: PLAIN, next: WRITE });
  (b as { rows: unknown[] }).rows = [{ target: PEER, room: false, limit_msat: 20_000, spent_msat: 0, accounted_msat: 0 }];
  expect(page(b, PRICE)).toMatchObject({ cost: PLAIN, next: WRITE });
});

it('less left than the message, or a price over the box\'s limit for one message: not promised', () => {
  expect(page(view(2_000), PRICE)).toMatchObject({ cost: PLAIN, next: USED, canWrite: false });
  // 2 sats and 5 of routing: 7, over the 6 the box takes for one message, however roomy the approval is.
  const roomy = view(50_000);
  (roomy.node_grant as { per_call_max_msat: number }).per_call_max_msat = 700_000;
  expect(page(roomy, { ...PRICE, max_routing_fee_msat: 5_000 })).toMatchObject({ cost: 7_000, canWrite: false });
});

it('not read yet, none shared, or stale: waited for, and nothing is promised', () => {
  for (const quote of [null, { ...PRICE, peer_msat: null }, { ...PRICE, peer_stale: true }])
    expect(page(view(50_000), quote)).toMatchObject({ cost: null, next: WAIT, canWrite: false });
});

describe('as Send does it, at the same moment', () => {
  const offView = (): BudgetView => {
    const b = view(50_000);
    (b as { autopay: unknown }).autopay = { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null };
    (b as { node_grant: unknown }).node_grant = null;
    return b;
  };

  it('nothing approved yet: the approval comes first, before any price is read, as Send offers it first', () => {
    const s = page(offView(), null);
    expect(s.cost).toBe(null);
    expect(s.next).toBe('Approve an amount for messages first.');
    expect(s.needsBudget).toBe(true);
  });

  it('approved, and their box gives no quote or the read fails: Send\'s own line, never a wait for ever', () => {
    const b = view(50_000);
    const facts = (problem: string | null): MeetFacts => ({
      known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, connected: true, reached: true, waited: 0, answering: 0,
      session: true, cost: null, funds: 100_000, keepsDialing: true, remote: false, approved: true, left: null, priceProblem: problem,
    });
    void b;
    const none = doorQuoteProblem({ quote: null }, 'Anna');
    expect(none).toBe('Price unavailable · first-contact quote unavailable');
    expect(meetState(facts(none), 'Anna').next).toBe(none);
    expect(meetState(facts(none), 'Anna').canWrite).toBe(false);
    const offline = doorQuoteProblem({ quote: null, error: { code: 'node', message: 'recipient offline' } }, 'Anna');
    expect(offline).toBeTruthy();
    expect(meetState(facts(offline), 'Anna').next).toBe(offline);
    expect(doorQuoteProblem({ quote: door(0) }, 'Anna')).toBe(null);
    expect(doorQuoteProblem({ quote: { ...door(0), total_msat: 0 } }, 'Anna')).toBe('price unavailable · invalid price');
    // Still being read: the wait it was.
    expect(meetState(facts(null), 'Anna').next).toBe(WAIT);
  });
});

describe('a contact the box holds a session with', () => {
  const b = view(50_000); // autopay open, no line for them in this app's book
  it('is no first contact, whatever their price read says; a re-admission still goes by the door', () => {
    expect(firstContactWanted(b, PEER, false, false, false, true, true)).toBe(false);
    expect(firstContactWanted(b, PEER, false, true, false, true, true)).toBe(true);
  });
  it('is held to the limit for one message (6 sats), as the box holds it, never to a first contact\'s', () => {
    const roomy = view(50_000);
    (roomy.node_grant as { per_call_max_msat: number }).per_call_max_msat = 700_000;
    expect(budgetStand(roomy, PEER, false, 6_000, false, true, true).kind).toBe('first');
    expect(budgetStand(roomy, PEER, false, 6_001, false, true, true).kind).toBe('grant_limited');
    // Someone new: the owner's one-time OK covers the door total.
    expect(budgetStand(roomy, PEER, false, 12_000).kind).toBe('first');
  });
});

describe('one decision for the message box and the page', () => {
  const at = (over: Partial<Parameters<typeof messagePrice>[0]>) => messagePrice({ quote: PRICE, session: false, doorWanted: false, door: null, doorRefused: () => false, name: 'Anna', ...over });
  const D = { quote: door(2_000) };
  it('a price read that failed, or a ceiling that cannot be confirmed, has no figure, whatever their door says', () => {
    for (const doorWanted of [false, true]) {
      expect(at({ quote: null, error: { error: new Error('x') }, doorWanted, door: D })).toMatchObject({ msat: null, problem: { unread: true } });
      for (const q of [PRICE, { ...PRICE, peer_msat: null }, { ...PRICE, peer_stale: true }])
        expect(at({ quote: { ...q, send_unavailable: 'host words' }, doorWanted, door: D })).toMatchObject({ msat: null, problem: { unread: true } });
      expect(at({ quote: null, doorWanted, door: D })).toMatchObject({ msat: null, problem: { reading: true } });
    }
  });
  it('a first contact stands on their door once it is read; the plain price never stands in for a missing or refused one', () => {
    expect(at({ doorWanted: true, door: D })).toMatchObject({ msat: 5_000, problem: null });
    expect(at({ doorWanted: true, door: { quote: null, loading: true } })).toMatchObject({ msat: null, problem: { reading: true } });
    expect(at({ doorWanted: true, door: { quote: null } }).msat).toBe(null);
    expect(at({ doorWanted: true, door: D, doorRefused: (t) => t <= 5_000 }).problem?.text).toBe('Their node refused this total before anything was paid. Get a fresh price to send.');
  });
  it('whether the box knows them could not be read: no figure of either kind, asked for again', () => {
    expect(at({ sessionUnread: true, door: D })).toMatchObject({ msat: null, problem: { retry: true } });
  });
  it('someone offline is asked again when they are back, and on the clock when they already are', () => {
    const offline = { quote: null, error: { error: new Error('/messages/first-contact/quote failed (503): Recipient is offline. Nothing was paid.') } };
    expect(at({ ...offline, reach: { connected: false, reached: true } }).problem?.retry).toBeUndefined();
    expect(at({ ...offline, reach: { connected: true, reached: true } }).problem?.retry).toBe(true);
  });
  it('else the plain price with its fee ceiling, and none that is missing, stale or broken', () => {
    expect(at({ door: D })).toEqual({ msat: PLAIN, problem: null });
    for (const no of [{ peer_msat: null }, { peer_stale: true }, { peer_msat: -1 }, { max_routing_fee_msat: undefined }]) {
      const p = at({ quote: { ...PRICE, ...no } as PriceQuote });
      expect(p.msat).toBe(null); expect(p.problem?.reading ?? p.problem?.unread).toBeUndefined();
    }
    // With a session one that is not in yet is waited for, and asked for again.
    for (const no of [{ peer_msat: null }, { peer_stale: true }])
      expect(at({ session: true, quote: { ...PRICE, ...no } }).problem).toEqual({ text: WAIT, retry: true });
  });
});

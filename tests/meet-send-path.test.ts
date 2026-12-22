import { afterEach, expect, it } from 'vitest';
import { meetState, type MeetFacts } from '../src/control/meetState';
import { gatedPay, messageSendPath } from '../src/control/sendPath';
import { setLanguagePref } from '../src/i18n';
import type { BudgetView } from '../src/control/types';

afterEach(() => setLanguagePref('en'));

/*
 * "You can write now" after an accept uses the decision Send makes (`messageSendPath`): which way one
 * message would be paid, and what is left that way. A ten-minute window does not go through the book,
 * so a used-up book does not hide it; autopay does, so a used-up book or weekly grant does.
 */
const PEER = 'ab'.repeat(32);
const NOW = 10_000_000;
const COST = 3_000;

type Weekly = 'none' | 'left' | 'used';
function view(autopay: boolean, bookUsed: boolean, weekly: Weekly): BudgetView {
  return {
    paused: false, waiting_for_owner: false,
    autopay: { state: autopay ? 'open' : 'off', open_until_ms: autopay ? NOW + 600_000 : null, ceiling_msat: 40_000, basis: null },
    preset: 'everyday', ceiling_msat: 40_000, spent_msat: bookUsed ? 40_000 : 10_000, unsettled_msat: 0, accounted_msat: bookUsed ? 40_000 : 10_000,
    rows: [{ target: PEER, room: false, limit_msat: 20_000, spent_msat: 1_000, accounted_msat: 1_000 }],
    presets: [], window_ms: 86_400_000, max_daily_msat: 100_000,
    node_grant: weekly === 'none' ? null : {
      expires_at_ms: NOW + 7 * 86_400_000, budget_msat: 50_000, remaining_msat: weekly === 'left' ? 25_000 : 0,
      per_call_max_msat: 6_000, message_per_payment_max_msat: 6_000, envelopes: { [PEER]: NOW + 86_400_000 },
    },
  } as unknown as BudgetView;
}

const facts = (b: BudgetView, windowOpen: boolean, touchable: boolean, deviceMaySpend = true): MeetFacts => ({
  known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, connected: true, reached: true, waited: 0, answering: 0,
  session: true, cost: COST, funds: 100_000, keepsDialing: true, remote: false,
  ...gatedPay(deviceMaySpend, messageSendPath({
    budget: b, target: PEER, room: false, costMsat: COST, nowMs: NOW, budgetStale: false, spendPending: false,
    noEnvelopeFor: null, readmit: false, message: true, windowOpen, touchable,
  })),
});

const WRITE = 'You can write now.';
const APPROVE = 'Approve an amount for messages first.';
const USED = 'What you approved for messages is used up. Approve more first.';

// window open × autopay × book used up × weekly budget (no Touch ID on this device).
it.each<[window: boolean, autopay: boolean, bookUsed: boolean, weekly: Weekly, next: string]>([
  // Autopay open: Send pays through the book, so the book and the weekly grant both count, window or not.
  [false, true, false, 'none', WRITE],
  [false, true, false, 'left', WRITE],
  [false, true, false, 'used', USED],
  [false, true, true, 'none', USED],
  [false, true, true, 'left', USED],
  [false, true, true, 'used', USED],
  [true, true, false, 'none', WRITE],
  [true, true, false, 'left', WRITE],
  [true, true, false, 'used', USED],
  [true, true, true, 'none', USED],
  [true, true, true, 'left', USED],
  [true, true, true, 'used', USED],
  // Autopay off, window open: Send pays through the window, which does not go through the book.
  [true, false, false, 'none', WRITE],
  [true, false, false, 'left', WRITE],
  [true, false, false, 'used', WRITE],
  [true, false, true, 'none', WRITE],
  [true, false, true, 'left', WRITE],
  [true, false, true, 'used', WRITE],
  // Neither: nothing is approved.
  [false, false, false, 'none', APPROVE],
  [false, false, false, 'left', APPROVE],
  [false, false, false, 'used', APPROVE],
  [false, false, true, 'none', APPROVE],
  [false, false, true, 'left', APPROVE],
  [false, false, true, 'used', APPROVE],
])('window %s, autopay %s, book used up %s, weekly %s: %s', (windowOpen, autopay, bookUsed, weekly, next) => {
  const s = meetState(facts(view(autopay, bookUsed, weekly), windowOpen, false), 'Anna');
  expect(s.next).toBe(next);
  expect(s.canWrite).toBe(next === WRITE);
});

it('with Touch ID on this device and no window, a live grant for them pays: what is left of it decides', () => {
  expect(meetState(facts(view(false, true, 'left'), false, true), 'Anna').next).toBe(WRITE);
  // A live grant too small for this price: what was approved is used up (Send asks for a fresh Touch ID).
  expect(meetState(facts(view(false, false, 'used'), false, true), 'Anna').next).toBe(USED);
});

it('a device that may not spend has nothing approved, whatever the way', () => {
  expect(meetState(facts(view(true, false, 'left'), true, false, false), 'Anna').next).toBe(APPROVE);
});

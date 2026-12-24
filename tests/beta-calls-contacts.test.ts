import { describe, expect, it } from 'vitest';
import { FIRST_CONTACT_DEFAULT_MSAT, firstContactDefaultMsat } from '../src/control/state';
import { callHoldBounds, callHoldMsat, callMinHoldMsat, ringBlockedByContactBudget, ringBudgetShort } from '../src/control/ringBudget';
import type { CallQuote, NodeGrantSummary } from '../src/control/types';

const ON = { VITE_BETA_SPEND_LIMITS: '1' };
const OFF = {};

describe('beta flag: a first contact’s budget', () => {
  it('flag on: at least 500 sats a day, a cap and not a spend; flag off: 100 as before', () => {
    expect(FIRST_CONTACT_DEFAULT_MSAT).toBe(100_000);
    expect(firstContactDefaultMsat(OFF)).toBe(100_000);
    expect(firstContactDefaultMsat(ON)).toBe(500_000);
    expect(firstContactDefaultMsat()).toBe(100_000);
  });
});

describe('beta flag: Ring when the contact’s budget cannot hold the call', () => {
  const NOW = 1_800_000_000_000;
  const PEER = `02${'ab'.repeat(32)}`;
  const quote = { block_msat: 5_000, block_max_routing_fee_msat: 5_000, offer_msat: 1_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000 } as unknown as CallQuote;
  const grant = (left: number): NodeGrantSummary => ({
    expires_at_ms: NOW + 3_600_000, budget_msat: 25_000_000, remaining_msat: 25_000_000, per_call_max_msat: 6_000_000,
    recipient_left_msat_by_recipient: { [PEER]: left },
  });
  it('flag on: Ring is off when the known hold is above what is left for this contact', () => {
    const hold = callHoldMsat(quote, 20)!;
    expect(hold).toBe(20 * 10_000 + 6_000 + 6_000);
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, 20, NOW, false, ON)).toBe(true);
    expect(ringBlockedByContactBudget(grant(hold), PEER, quote, 20, NOW, false, ON)).toBe(false);
  });
  it('flag off: Ring stays as it is today (the note only warns)', () => {
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, 20, NOW, false, OFF)).toBe(false);
  });
  it('an unknown limit or remainder never blocks', () => {
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, null, NOW, null, ON)).toBe(false);
    expect(ringBlockedByContactBudget({ ...grant(0), recipient_left_msat_by_recipient: {} }, PEER, quote, 20, NOW, null, ON)).toBe(false);
  });

  describe('one hold for the engine, the gate and the card, by route', () => {
    const least = callMinHoldMsat(quote, 20)!;
    const hold = callHoldMsat(quote, 20)!;
    const blocked = (left: number, direct: boolean | null) => ringBlockedByContactBudget(grant(left), PEER, quote, 20, NOW, direct, ON);
    const warned = (left: number, direct: boolean | null) => ringBudgetShort(grant(left), PEER, quote, 20, NOW, direct) !== null;
    it('the figures', () => {
      expect(least).toBe(20 * 5_000 + 1_000 + 1_000);
      expect(hold).toBe(212_000);
      // The engine checks the least hold only on a known direct channel, else the routed one: as before.
      expect(callHoldBounds(quote, 20, true).checked).toBe(least);
      expect(callHoldBounds(quote, 20, false).checked).toBe(hold);
      expect(callHoldBounds(quote, 20, null).checked).toBe(hold);
    });
    it('direct channel: the minutes carry no fee, so the least hold blocks; the warning is at what Ring authorises (the ring keeps its ceilings)', () => {
      // 20 minutes at 5 sats, no routing, plus the offer and hangup at their ceilings: the card's one figure.
      const authorised = 20 * 5_000 + 1_000 + 5_000 + 6_000;
      expect(callHoldBounds(quote, 20, true).most).toBe(authorised);
      expect(blocked(least, true)).toBe(false);
      expect(blocked(least - 1, true)).toBe(true);
      expect(warned(authorised, true)).toBe(false);
      expect(warned(authorised - 1, true)).toBe(true);
    });
    it('routed: the whole hold with every routing allowance is the line', () => {
      expect(blocked(hold, false)).toBe(false);
      expect(blocked(hold - 1, false)).toBe(true);
      expect(warned(hold, false)).toBe(false);
      expect(warned(hold - 1, false)).toBe(true);
    });
    it('unknown route: blocked only below the least hold, a warning between the two', () => {
      expect(blocked(least - 1, null)).toBe(true);
      expect(blocked(least, null)).toBe(false);
      expect(warned(least, null)).toBe(true);
      expect(blocked(hold - 1, null)).toBe(false);
      expect(warned(hold - 1, null)).toBe(true);
      expect(warned(hold, null)).toBe(false);
    });
  });
});

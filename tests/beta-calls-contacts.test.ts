import { describe, expect, it } from 'vitest';
import { FIRST_CONTACT_DEFAULT_MSAT, firstContactDefaultMsat } from '../src/control/state';
import { callHoldMsat, ringBlockedByContactBudget } from '../src/control/ringBudget';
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
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, 20, NOW, ON)).toBe(true);
    expect(ringBlockedByContactBudget(grant(hold), PEER, quote, 20, NOW, ON)).toBe(false);
  });
  it('flag off: Ring stays as it is today (the note only warns)', () => {
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, 20, NOW, OFF)).toBe(false);
  });
  it('an unknown limit or remainder never blocks', () => {
    expect(ringBlockedByContactBudget(grant(100_000), PEER, quote, null, NOW, ON)).toBe(false);
    expect(ringBlockedByContactBudget({ ...grant(0), recipient_left_msat_by_recipient: {} }, PEER, quote, 20, NOW, ON)).toBe(false);
  });
});

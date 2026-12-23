import { describe, expect, it } from 'vitest';
import { callAsks, type CallAsksFacts } from '../src/control/callAsks';

const tr = (key: string) => key;
const facts = (more: Partial<CallAsksFacts> = {}): CallAsksFacts => ({
  remote: false, linkDown: false, moneyBlocked: false, gate: null, budgetRead: true, paused: false,
  roomCanSpend: false, ownMacOff: null, weeklyNeeded: false, spendUnavailable: false, ...more,
});

// Ring returns at once (`ringCall`) while money is blocked or the call waits at its gate:
// the card never promises that Ring asks for an approval then. No Ring, and the true reason.
describe('what the Ring card says a press leads to', () => {
  it('no grant on this Mac: Ring asks for an approval', () => {
    expect(callAsks(facts(), tr)).toEqual({ words: 'caCallAsksApproval', live: true });
    expect(callAsks(facts({ weeklyNeeded: true }), tr)).toEqual({ words: 'caCallAsksWeekly', live: true });
  });
  it.each([
    ['the link is down', facts({ moneyBlocked: true, linkDown: true }), 'callWaitsForConnection'],
    ['money is not ready', facts({ moneyBlocked: true }), 'callWaitsForPayments'],
    ['money is not ready, with no budget read yet', facts({ moneyBlocked: true, budgetRead: false }), 'callWaitsForPayments'],
    ['the box has no channel', facts({ gate: 'callNoChannelYet' }), 'callNoChannelYet'],
    ['a weekly approval would be asked, but money is not ready', facts({ moneyBlocked: true, weeklyNeeded: true }), 'callWaitsForPayments'],
  ] as const)('%s: no Ring, and the true reason', (_, f, words) => {
    expect(callAsks(f, tr)).toEqual({ words, live: false });
  });
  it('a phone or another Mac asks nobody from here: the card says what it always said', () => {
    expect(callAsks(facts({ remote: true }), tr)).toBeNull();
    expect(callAsks(facts({ remote: true, weeklyNeeded: true }), tr)).toBeNull();
  });
});

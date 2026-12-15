import { describe, expect, it } from 'vitest';
import { callLargeForYou } from '../src/control/callLarge';
import type { BudgetView, NodeGrantSummary } from '../src/control/types';

const PEER = 'ab'.repeat(33);
const NOW = 1_800_000_000_000;
const grant = (o: Partial<NodeGrantSummary> = {}): NodeGrantSummary => ({ expires_at_ms: NOW + 60_000, budget_msat: 1_000_000, remaining_msat: 1_000_000, per_call_max_msat: 1_000_000, ...o });
const book = (o: Partial<BudgetView> = {}): BudgetView => ({
  paused: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, waiting_for_owner: false, preset: 'careful',
  ceiling_msat: 1_000_000, spent_msat: 0, unsettled_msat: 0, rows: [], presets: [], window_ms: 86_400_000, max_daily_msat: 100_000_000, node_grant: null, ...o,
});
const ask = (o: Partial<Parameters<typeof callLargeForYou>[0]>) => callLargeForYou({ ceilingMsat: 100_000, holdMsat: null, grant: null, book: null, peer: PEER, now: NOW, ...o });

describe('large for you: when the Ring tap asks first', () => {
  it('a device with a grant: above the limit for one call, or more than half of what is left', () => {
    expect(ask({ grant: grant() })).toBe(false);
    expect(ask({ grant: grant({ per_call_max_msat: 100_000 }) })).toBe(false);
    expect(ask({ grant: grant({ per_call_max_msat: 99_999 }) })).toBe(true);
    expect(ask({ grant: grant({ remaining_msat: 200_000 }) })).toBe(false);
    expect(ask({ grant: grant({ remaining_msat: 199_999 }) })).toBe(true);
  });

  it('a device with a grant: more than half of what is left for this contact', () => {
    expect(ask({ grant: grant({ recipient_left_msat_by_recipient: { [PEER]: 200_000 } }) })).toBe(false);
    expect(ask({ grant: grant({ recipient_left_msat_by_recipient: { [PEER]: 199_999 } }) })).toBe(true);
    // Another contact's remainder says nothing about this one.
    expect(ask({ grant: grant({ recipient_left_msat_by_recipient: { ['cd'.repeat(33)]: 1 } }) })).toBe(false);
    expect(ask({ peer: PEER.toUpperCase(), grant: grant({ recipient_left_msat_by_recipient: { [PEER]: 199_999 } }) })).toBe(true);
  });

  it('judges what the box will hold when its call limit is known, never more than the ceiling shown', () => {
    const tight = grant({ per_call_max_msat: 50_000 });
    expect(ask({ grant: tight })).toBe(true);
    expect(ask({ grant: tight, holdMsat: 50_000 })).toBe(false);
    expect(ask({ grant: tight, holdMsat: 50_001 })).toBe(true);
    // A hold figure above the ceiling is not believed: the ceiling is judged.
    expect(ask({ ceilingMsat: 40_000, grant: tight, holdMsat: 90_000 })).toBe(false);
  });

  it('an expired grant is no grant: the budget book decides', () => {
    const old = grant({ expires_at_ms: NOW, per_call_max_msat: 1 });
    expect(ask({ grant: old })).toBe(false);
    expect(ask({ grant: old, book: book({ rows: [{ target: PEER, room: false, limit_msat: 150_000, spent_msat: 0 }] }) })).toBe(true);
  });

  it('the owner’s own session: the contact’s limit in the budget book, by the same half rule', () => {
    const row = (limit: number | null, spent = 0, room = false) => book({ rows: [{ target: PEER, room, limit_msat: limit, spent_msat: spent }] });
    expect(ask({ book: row(200_000) })).toBe(false);
    expect(ask({ book: row(199_999) })).toBe(true);
    // What is already used counts against the limit.
    expect(ask({ book: row(300_000, 100_001) })).toBe(true);
    expect(ask({ book: row(300_000, 100_000) })).toBe(false);
    // No limit set for them, or only a room's row: nothing to judge by, and no number is invented.
    expect(ask({ book: row(null) })).toBe(false);
    expect(ask({ book: row(1, 0, true) })).toBe(false);
    expect(ask({ book: book() })).toBe(false);
    expect(ask({})).toBe(false);
  });

  it('the owner’s own session: above what is left under an open spending ceiling asks', () => {
    const open = (ceiling: number, spent = 0) => book({ spent_msat: spent, autopay: { state: 'open', open_until_ms: NOW + 60_000, ceiling_msat: ceiling, basis: 'node_grant' } });
    expect(ask({ book: open(100_000) })).toBe(false);
    expect(ask({ book: open(99_999) })).toBe(true);
    expect(ask({ book: open(150_000, 50_001) })).toBe(true);
    // The daily total bounds the ceiling too.
    expect(ask({ book: { ...open(500_000), ceiling_msat: 99_999 } })).toBe(true);
    // A ceiling that is not open is not a limit in force.
    expect(ask({ book: book({ autopay: { state: 'expired', open_until_ms: null, ceiling_msat: 1, basis: null } }) })).toBe(false);
  });

  it('an amount that cannot be counted safely always asks', () => {
    expect(ask({ ceilingMsat: Number.MAX_SAFE_INTEGER + 2 })).toBe(true);
    expect(ask({ ceilingMsat: Number.NaN })).toBe(true);
  });
});

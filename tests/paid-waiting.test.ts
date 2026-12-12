import { describe, expect, it } from 'vitest';
import { paidWaitingOf } from '../src/control/Shell';
import type { Artifact } from '../src/control/types';

// UX-RT 27 item 1: which card holds new sends (the host refuses them while it waits).
const A = 'a'.repeat(64);
const op = (state: string, kind = 'message') => ({ op_id: 'op-1', kind, peer: A, call_id: null, state, cap_msat: 2000, paid_msat: 2000, message_id: null });
const card = (a: object) => a as unknown as Artifact;
const P = 'pending-1';
const undelivered = (retry: boolean, extra: { due?: number; admission?: number; id?: string; pendingId?: string | null } = {}) => card({ id: extra.id ?? 'u1', at: 1, type: 'undelivered', text: 'hi', pendingId: extra.pendingId === undefined ? P : extra.pendingId,
  paid: { paid_msat: 2000, retry, ...(extra.due !== undefined ? { message_due_msat: extra.due } : {}) }, note: null,
  admission: extra.admission === undefined ? null : { admission_msat: 0, message_msat: 2000, max_routing_fee_msat: extra.admission - 2000, total_msat: extra.admission, quoted: true } });
// The host's current record is P throughout, unless a test says otherwise.
const pw = (all: Record<string, Artifact[] | undefined>) => paidWaitingOf(all, P);
const base = { approveMsat: null, messageDueMsat: null, ambiguous: false };

describe('paidWaitingOf', () => {
  it('only the host’s current record holds: a stale id, no id, or a cleared host record never blocks Send', () => {
    expect(pw({ [`peer:${A}`]: [undelivered(true, { pendingId: 'older' })] })).toBeNull();
    expect(pw({ [`peer:${A}`]: [undelivered(true, { pendingId: null })] })).toBeNull();
    // The host cleared its record (a Deliver again whose answer was lost, confirmed later): no hold.
    expect(paidWaitingOf({ [`peer:${A}`]: [undelivered(false)] }, null)).toBeNull();
    const stale = card({ id: 'f9', at: 1, type: 'failed', action: 'send', error: { code: 'payment_settled_undelivered', message: 'm', pending_id: 'older' } });
    expect(pw({ [`peer:${A}`]: [stale] })).toBeNull();
    // Beside a stale card, the current one alone holds, by name, with its own button.
    expect(pw({ [`peer:${A}`]: [undelivered(true, { id: 'old', pendingId: 'older' }), undelivered(true)] })).toMatchObject({ cardId: 'u1', ambiguous: false, retry: true });
  });
  it('names the contact and card of a paid, undelivered message, with its retry flag', () => {
    expect(pw({ [`peer:${A}`]: [undelivered(true)] })).toEqual({ peer: A, cardId: 'u1', retry: true, ...base });
    expect(pw({ [`peer:${A}`]: [undelivered(false)] })).toEqual({ peer: A, cardId: 'u1', retry: false, ...base });
  });
  it('carries what is still due: the shown approval price, or the message price before it is known', () => {
    expect(pw({ [`peer:${A}`]: [undelivered(true, { admission: 14000 })] })).toMatchObject({ retry: true, approveMsat: 14000, messageDueMsat: null });
    expect(pw({ [`peer:${A}`]: [undelivered(true, { due: 2000 })] })).toMatchObject({ retry: true, approveMsat: null, messageDueMsat: 2000 });
    expect(pw({ [`peer:${A}`]: [undelivered(true, { due: 0 })] })).toMatchObject({ messageDueMsat: null });
  });
  it('with more than one candidate card, no name and no Deliver again', () => {
    const B = 'b'.repeat(64);
    expect(pw({ [`peer:${A}`]: [undelivered(true)], [`peer:${B}`]: [undelivered(true, { id: 'u2' })] })).toMatchObject({ ambiguous: true, retry: false });
  });
  it('a card restored from the operation history does not hold (the host still refuses; its words are a follow-up)', () => {
    for (const s of ['paid_undelivered', 'settled', 'unpaid', 'unknown', 'dispatching']) expect(pw({ [`peer:${A}`]: [card({ id: 'r1', at: 1, type: 'restored', op: op(s) })] })).toBeNull();
    expect(pw({ [`peer:${A}`]: [card({ id: 'r1', at: 1, type: 'restored', op: op('paid_undelivered', 'call_offer') })] })).toBeNull();
  });
  it('a failed paid-undelivered card holds until a receipt or the node closes it; other failures and rooms do not', () => {
    const failed = (extra: object) => card({ id: 'f1', at: 1, type: 'failed', action: 'send', error: { code: 'payment_settled_undelivered', message: 'm', pending_id: P }, ...extra });
    expect(pw({ [`peer:${A}`]: [failed({})] })).toEqual({ peer: A, cardId: 'f1', retry: false, ...base });
    expect(pw({ [`peer:${A}`]: [failed({ confirmedBy: 'm1' })] })).toBeNull();
    expect(pw({ [`peer:${A}`]: [failed({ op: op('settled') })] })).toBeNull();
    expect(pw({ [`peer:${A}`]: [card({ id: 'f2', at: 1, type: 'failed', action: 'send', error: { code: 'payment_unknown', message: 'm' } })] })).toBeNull();
    expect(pw({ 'room:x': [undelivered(true)] })).toBeNull();
    expect(pw({})).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { paidWaitingOf } from '../src/control/Shell';
import type { Artifact } from '../src/control/types';

// UX-RT 27 item 1: which card holds new sends (the host refuses them while it waits).
const A = 'a'.repeat(64);
const op = (state: string, kind = 'message') => ({ op_id: 'op-1', kind, peer: A, call_id: null, state, cap_msat: 2000, paid_msat: 2000, message_id: null });
const card = (a: object) => a as unknown as Artifact;
const undelivered = (retry: boolean) => card({ id: 'u1', at: 1, type: 'undelivered', text: 'hi', paid: { paid_msat: 2000, retry }, note: null, admission: null });

describe('paidWaitingOf', () => {
  it('names the contact and card of a paid, undelivered message, with its retry flag', () => {
    expect(paidWaitingOf({ [`peer:${A}`]: [undelivered(true)] })).toEqual({ peer: A, cardId: 'u1', retry: true });
    expect(paidWaitingOf({ [`peer:${A}`]: [undelivered(false)] })).toEqual({ peer: A, cardId: 'u1', retry: false });
  });
  it('a card restored from the operation history does not hold (the host still refuses; its words are a follow-up)', () => {
    for (const s of ['paid_undelivered', 'settled', 'unpaid', 'unknown', 'dispatching']) expect(paidWaitingOf({ [`peer:${A}`]: [card({ id: 'r1', at: 1, type: 'restored', op: op(s) })] })).toBeNull();
    expect(paidWaitingOf({ [`peer:${A}`]: [card({ id: 'r1', at: 1, type: 'restored', op: op('paid_undelivered', 'call_offer') })] })).toBeNull();
  });
  it('a failed paid-undelivered card holds until a receipt or the node closes it; other failures and rooms do not', () => {
    const failed = (extra: object) => card({ id: 'f1', at: 1, type: 'failed', action: 'send', error: { code: 'payment_settled_undelivered', message: 'm' }, ...extra });
    expect(paidWaitingOf({ [`peer:${A}`]: [failed({})] })).toEqual({ peer: A, cardId: 'f1', retry: false });
    expect(paidWaitingOf({ [`peer:${A}`]: [failed({ confirmedBy: 'm1' })] })).toBeNull();
    expect(paidWaitingOf({ [`peer:${A}`]: [failed({ op: op('settled') })] })).toBeNull();
    expect(paidWaitingOf({ [`peer:${A}`]: [card({ id: 'f2', at: 1, type: 'failed', action: 'send', error: { code: 'payment_unknown', message: 'm' } })] })).toBeNull();
    expect(paidWaitingOf({ 'room:x': [undelivered(true)] })).toBeNull();
    expect(paidWaitingOf({})).toBeNull();
  });
});

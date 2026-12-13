import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failureHeading } from '../src/control/Shell';
import { provenUnpaid } from '../src/control/paymentOutcome';

// A failed message's heading says what is known about the money: "not sent"
// only for a code proven to dispatch nothing; paid outcomes say paid; anything
// else, an unknown code included, says it is not sure.

const NOT_SENT = 'Message not sent';
const UNSURE = 'Not sure this message was sent';
const source = readFileSync(join(__dirname, '..', 'src', 'control', 'types.ts'), 'utf8');
const union = (() => {
  const start = source.indexOf('export type ActionError = {');
  const from = source.indexOf('code:', start);
  // The union ends at the next field; comments inside it may hold ';' or quotes.
  const rest = source.slice(from + 5);
  const body = rest.slice(0, rest.search(/\n  [a-z_]+\??:/));
  return [...body.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
})();

describe('the message card heading, for every code the host can send', () => {
  it('the union was read (a parsing slip cannot pass vacuously)', () => {
    expect(union.length).toBeGreaterThan(50);
    expect(union).toContain('spend_unknown');
    expect(union).toContain('failed_paid');
  });

  it.each([...union, 'zz_invented_code'])('%s', (code) => {
    const h = failureHeading(code as never, NOT_SENT, UNSURE);
    if (code === 'room_partial') expect(h).toBe(NOT_SENT);
    else if (provenUnpaid(code)) expect(h).toBe(NOT_SENT);
    else if (code === 'failed_paid') expect(h).toBe('Paid · refused by their node');
    else if (code === 'payment_settled_undelivered' || code === 'undelivered_pending') expect(h).toBe('Paid, not delivered.');
    else expect(h).toBe(UNSURE);
  });

  it('no code outside PROVEN_UNPAID is ever headed "not sent" (room_partial names its parts)', () => {
    for (const code of [...union, 'zz_invented_code'])
      if (!provenUnpaid(code) && code !== 'room_partial') expect(failureHeading(code as never, NOT_SENT, UNSURE), code).not.toBe(NOT_SENT);
  });

  it('the unknown set is not empty: the codes D7 named are in it', () => {
    for (const code of ['spend_unknown', 'payment_unknown', 'budget_unreadable', 'zz_invented_code'])
      expect(failureHeading(code as never, NOT_SENT, UNSURE), code).toBe(UNSURE);
  });

  it('payments and files keep their own labels until they have words', () => {
    expect(failureHeading('node' as never, 'Payment not sent')).toBe('Payment not sent');
    expect(failureHeading('spend_unknown', 'Payment not sent')).toBe('Outcome unknown / pending');
  });
});

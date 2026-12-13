import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failureHeading } from '../src/control/Shell';
import { provenUnpaid } from '../src/control/paymentOutcome';

// A failed message, payment or file's heading says what is known about the money: "not sent"
// only for a code proven to dispatch nothing; paid outcomes say paid; anything
// else, an unknown code included, says it is not sure.

const source = readFileSync(join(__dirname, '..', 'src', 'control', 'types.ts'), 'utf8');
const union = (() => {
  const start = source.indexOf('export type ActionError = {');
  const from = source.indexOf('code:', start);
  // The union ends at the next field; comments inside it may hold ';' or quotes.
  const rest = source.slice(from + 5);
  const body = rest.slice(0, rest.search(/\n  [a-z_]+\??:/));
  return [...body.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
})();

const KINDS = [
  ['message', 'Message not sent', 'Not sure this message was sent'],
  ['payment', 'Payment not sent', 'Not sure this payment was sent'],
  ['file', 'File not sent', 'Not sure this file was sent'],
] as const;

it('the union was read (a parsing slip cannot pass vacuously)', () => {
  expect(union.length).toBeGreaterThan(50);
  expect(union).toContain('spend_unknown');
  expect(union).toContain('failed_paid');
});

describe.each(KINDS)('the %s card heading, for every code the host can send', (_kind, NOT_SENT, UNSURE) => {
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

  it('the codes D7 named are unsure', () => {
    for (const code of ['spend_unknown', 'payment_unknown', 'budget_unreadable', 'node', 'zz_invented_code'])
      expect(failureHeading(code as never, NOT_SENT, UNSURE), code).toBe(UNSURE);
  });
});

it('every paid action passes its own unsure heading (a call site cannot leave it out)', () => {
  const shell = readFileSync(join(__dirname, '..', 'src', 'control', 'Shell.tsx'), 'utf8');
  const calls = [...shell.matchAll(/recordFailure\(t, ([^\n]+)\);/g)].map((m) => m[1]);
  expect(calls.length).toBe(4);
  expect(calls.filter((c) => c.includes("tr('failedNotSureSent')"))).toHaveLength(1);
  expect(calls.filter((c) => c.includes("tr('failedNotSurePaymentSent')"))).toHaveLength(2);
  expect(calls.filter((c) => c.includes("tr('failedNotSureFileSent')"))).toHaveLength(1);
});

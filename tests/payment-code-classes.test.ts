import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failureHeading } from '../src/control/Shell';
import { CODE_CLASSES, checkFacts, provenUnpaid, sendFacts } from '../src/control/paymentOutcome';

// Every code the host can send has exactly one class for what it says about the money,
// and every place that sorts codes agrees with it. A new code without a class fails here.

const source = readFileSync(join(__dirname, '..', 'src', 'control', 'types.ts'), 'utf8');
const union = (() => {
  const start = source.indexOf('export type ActionError = {');
  const from = source.indexOf('code:', start);
  const rest = source.slice(from + 5);
  const body = rest.slice(0, rest.search(/\n  [a-z_]+\??:/));
  return [...body.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
})();

const classOf = (code: string) => (Object.entries(CODE_CLASSES) as [keyof typeof CODE_CLASSES, readonly string[]][])
  .filter(([, codes]) => codes.includes(code)).map(([name]) => name);

const NOT_SENT = 'Payment not sent';
const UNSURE = 'Not sure this payment was sent';

it('the union was read', () => {
  expect(union.length).toBeGreaterThan(100);
  expect(union).toContain('payment_unknown_final');
});

describe('every code the host can send', () => {
  it.each(union)('%s has exactly one class, and every sorter agrees with it', (code) => {
    const classes = classOf(code);
    expect(classes, `${code} needs a class in CODE_CLASSES`).toHaveLength(1);
    const heading = failureHeading(code as never, NOT_SENT, UNSURE);
    const sent = sendFacts(code);
    const checked = checkFacts({ ok: false, error: { code } });
    switch (classes[0]) {
      case 'unpaid':
        expect([provenUnpaid(code), heading, sent, checked]).toEqual([true, NOT_SENT, { paymentKnown: true, fenceCleared: true }, { paymentKnown: false, fenceCleared: false }]);
        break;
      case 'paidClosed':
        expect([provenUnpaid(code), heading, sent, checked]).toEqual([false, 'Paid · refused by their box', { paymentKnown: true, fenceCleared: true }, { paymentKnown: true, fenceCleared: true }]);
        break;
      case 'paidHeld':
        expect([provenUnpaid(code), heading, sent, checked]).toEqual([false, 'Paid, not delivered.', { paymentKnown: true, fenceCleared: false }, { paymentKnown: true, fenceCleared: false }]);
        break;
      case 'unknownFinal':
        // Nobody knows whether it was paid; nothing is held any more.
        expect([provenUnpaid(code), heading, sent, checked]).toEqual([false, UNSURE, { paymentKnown: false, fenceCleared: true }, { paymentKnown: false, fenceCleared: true }]);
        break;
      case 'partial':
        expect([provenUnpaid(code), heading, sent]).toEqual([false, NOT_SENT, { paymentKnown: false, fenceCleared: false }]);
        break;
      case 'unsure':
        expect([provenUnpaid(code), heading, sent, checked]).toEqual([false, UNSURE, { paymentKnown: false, fenceCleared: false }, { paymentKnown: false, fenceCleared: false }]);
        break;
    }
  });
});

it('the classes name no code the host cannot send (PROVEN_UNPAID also holds older codes the call rules share)', () => {
  for (const [name, codes] of Object.entries(CODE_CLASSES)) if (name !== 'unpaid') for (const code of codes) expect(union, code).toContain(code);
});

it('the codes the one-approval payment added are where they belong', () => {
  expect(classOf('payment_unknown_final')).toEqual(['unknownFinal']);
  for (const code of ['pay_refused', 'pay_once_unavailable', 'approval_changed', 'grant_box_limit', 'approval_key_cooldown']) expect(classOf(code), code).toEqual(['unpaid']);
});

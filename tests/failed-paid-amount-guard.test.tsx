/**
 * A send the node refused for good (`failed_paid`) is said as paid only when this
 * app's record of it names an amount above zero. Anything else (no record, no
 * amount, a recorded zero, which is not proof): the words of a result not known
 * yet, never "Paid" and never "Nothing was paid". Display only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { failedPaidLabel, failedPaidReason, opStateText, refusedPaid } from '../src/control/Shell';
import type { ActionError, OpView } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { controlDa, controlEn } from '../src/controlCopy';

const op = (paid_msat: number | null, state: OpView['state'] = 'failed_paid'): OpView => ({ state, paid_msat } as OpView);
const refused: ActionError = { code: 'failed_paid', message: 'Paid, and the recipient’s box refused this message for good.' };

describe('refused for good, by the amount this app recorded', () => {
  afterEach(() => setLanguagePref('en'));

  it('is paid only above zero; anything else is not known', () => {
    expect(refusedPaid(op(5_000))).toBe('paid');
    expect(refusedPaid(op(1))).toBe('paid');
    // A recorded zero is not proof (an earlier unpaid attempt keeps it): not known.
    expect(refusedPaid(op(0))).toBe('unknown');
    expect(refusedPaid(op(null))).toBe('unknown');
    expect(refusedPaid(undefined)).toBe('unknown');
    // A record in another state says nothing about this refusal.
    expect(refusedPaid(op(5_000, 'paid'))).toBe('unknown');
  });

  it('the record line without the node’s proof (after a restart) claims nothing, whatever the record holds', () => {
    setLanguagePref('en');
    for (const o of [op(5_000), op(0), op(null)]) {
      const line = opStateText(o, 'This message');
      expect(line).toBe('This message: their box refused it. The payment result isn’t shown here.');
      expect(line).not.toMatch(/\bpaid\b/i);
    }
  });

  it('the card: "Paid" and the node’s own words only above zero', () => {
    setLanguagePref('en');
    expect(failedPaidLabel({ error: refused, op: op(5_000) })).toBe('Paid · refused by their node');
    expect(failedPaidReason({ error: refused, op: op(5_000) })).toBeNull();
    for (const unknown of [{ error: refused }, { error: refused, op: op(null) }, { error: refused, op: op(0) }]) {
      expect(failedPaidLabel(unknown)).toBe('Refused by their box');
      // A final refusal is not in Pending: the card points nowhere (D7).
      expect(failedPaidReason(unknown)).toBe('The payment result isn’t shown here.');
    }
    // Any other failure keeps its own label and words.
    const other: ActionError = { code: 'spend_unknown', message: 'x' };
    expect(failedPaidLabel({ error: other, op: op(5_000) })).toBeNull();
    expect(failedPaidReason({ error: other })).toBeNull();
  });

  it('never says nothing was paid, whatever the record holds (an admission may have been paid)', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const o of [undefined, op(null), op(0), op(5_000)]) {
        const words = [failedPaidLabel({ error: refused, op: o }), failedPaidReason({ error: refused, op: o }), o ? opStateText(o, 'X') : ''].join(' ');
        expect(words).not.toMatch(/nothing was paid|intet blev betalt|ikke betalt/i);
      }
    }
  });

  it('the removed "nothing paid" keys stay removed, so a rewording cannot bring the claim back', () => {
    for (const key of ['caFailedPaidNothingPaid', 'caOpRefusedNothingPaid', 'caPaidRefusedByTheirNode']) {
      expect(Object.keys(controlEn)).not.toContain(key);
      expect(Object.keys(controlDa)).not.toContain(key);
    }
  });

  it('Danish', () => {
    setLanguagePref('da');
    expect(failedPaidLabel({ error: refused })).toBe('Afvist af deres boks');
    expect(failedPaidLabel({ error: refused, op: op(5_000) })).toBe('Betalt · afvist af deres node');
  });
});

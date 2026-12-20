// A refused-for-good line follows the node's own proof by the same rule as its card, and
// after a restart (no proof in hand) it claims nothing the live card may not have said (D7).
import { afterEach, describe, expect, it } from 'vitest';
import { failedPaidLabel, failedPaidReason, failedPaidSpoken, opStateText } from '../src/control/Shell';
import type { ActionError, OpView } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

const op = (paid_msat: number | null): OpView => ({ state: 'failed_paid', paid_msat } as OpView);
const refused = (paid?: boolean | null, settled_msat?: number): ActionError =>
  ({ code: 'failed_paid', message: 'x', ...(paid !== undefined ? { paid } : {}), ...(settled_msat !== undefined ? { settled_msat } : {}) });
const line = (record: number | null, paid?: boolean | null, settled?: number) =>
  opStateText(op(record), 'X', { paid, settled_msat: settled });

describe('a refused-for-good line', () => {
  afterEach(() => setLanguagePref('en'));

  it('beside the node’s true: its settled figure, "at least" when this app recorded more, none without one', () => {
    setLanguagePref('en');
    expect(line(2_000, true, 2_000)).toBe('X: paid 2 sats; their node refused it.');
    expect(line(5_000, true, 2_000)).toBe('X: paid at least 2 sats; their node refused it.');
    expect(line(null, true, 2_000)).toBe('X: paid at least 2 sats; their node refused it.');
    // Floored when it is a lower bound: 1.5 sats paid is at least 1 sat.
    expect(line(5_000, true, 1_500)).toBe('X: paid at least 1 sat; their node refused it.');
    // Below 1 sat a lower bound says nothing: no figure.
    expect(line(5_000, true, 999)).toBe('X: paid; their box refused it.');
    expect(line(5_000, true, 0)).toBe('X: paid; their box refused it.');
    expect(line(5_000, true)).toBe('X: paid; their box refused it.');
  });

  it('"Nothing was paid" only on the node’s false with every figure at 0; else not shown here', () => {
    setLanguagePref('en');
    expect(line(0, false, 0)).toBe('X: their box refused it. Nothing was paid.');
    expect(line(null, false, 0)).toBe('X: their box refused it. Nothing was paid.');
    for (const [record, paid, settled] of [[5_000, false, 0], [0, false, 2_000], [5_000, null, 0], [0, null, 0]] as const) {
      expect(line(record, paid, settled)).toBe('X: their box refused it. The payment result isn’t shown here.');
    }
  });

  it('an older node (no flag) keeps the record rule, with no figure from the record', () => {
    setLanguagePref('en');
    expect(line(5_000)).toBe('X: paid; their box refused it.');
    expect(line(0)).toBe('X: their box refused it. The payment result isn’t shown here.');
  });

  it('after a restart there is no proof in hand: neutral whatever the record holds, and it points nowhere', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const o of [op(5_000), op(0), op(null)]) {
        const words = opStateText(o, 'X');
        expect(words).toBe(lang === 'en' ? 'X: their box refused it. The payment result isn’t shown here.'
          : 'X: deres boks afviste den. Betalingens resultat vises ikke her.');
        expect(words).not.toMatch(/\bpaid\b|betalt|pending|afventende/i);
      }
    }
  });

  it('the card and its line agree on "Paid" for every flag, figure and record', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const paid of [true, false, null, undefined]) for (const settled of [undefined, 0, 2_000]) for (const record of [null, 0, 2_000, 5_000]) {
        const card = failedPaidLabel({ error: refused(paid, settled), op: op(record) })!;
        const own = line(record, paid, settled);
        const cardPaid = /^(Paid|Betalt) ·/.test(card);
        const linePaid = /^X: (paid|betalt)\b/.test(own);
        expect(linePaid, `${lang} ${paid} ${settled} ${record}: ${card} | ${own}`).toBe(cardPaid);
      }
    }
  });

  it('the refused card and its line never point at Pending: a final refusal is not listed there', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const paid of [true, false, null, undefined]) for (const settled of [undefined, 0, 2_000]) for (const record of [null, 0, 2_000, 5_000]) {
        const f = { error: refused(paid, settled), op: op(record) };
        const words = [failedPaidLabel(f), failedPaidReason(f), failedPaidSpoken(f.error), line(record, paid, settled), opStateText(op(record), 'X')].join(' ');
        expect(words, `${lang} ${paid} ${settled} ${record}`).not.toMatch(/pending|afventende|afventer/i);
      }
    }
  });

  it('what a refusal says aloud is its card’s own label and reason, once each (EN+DA)', () => {
    setLanguagePref('en');
    expect(failedPaidSpoken(refused(true, 2_000))).toBe('Paid · refused by their node');
    expect(failedPaidSpoken(refused(false, 0))).toBe('Refused by their box. Nothing was paid.');
    expect(failedPaidSpoken(refused(null, 0))).toBe('Refused by their box. The payment result isn’t shown here.');
    expect(failedPaidSpoken(refused())).toBe('Refused by their box. The payment result isn’t shown here.');
    setLanguagePref('da');
    expect(failedPaidSpoken(refused(true, 2_000))).toBe('Betalt · afvist af deres node');
    expect(failedPaidSpoken(refused(false, 0))).toBe('Afvist af deres boks. Intet blev betalt.');
    expect(failedPaidSpoken(refused(null, 0))).toBe('Afvist af deres boks. Betalingens resultat vises ikke her.');
  });

  it('Danish', () => {
    setLanguagePref('da');
    expect(line(5_000, true, 2_000)).toBe('X: betalt mindst 2 sats; deres node afviste den.');
    expect(line(5_000, true)).toBe('X: betalt; deres boks afviste den.');
    expect(line(0, false, 0)).toBe('X: deres boks afviste den. Intet blev betalt.');
    expect(line(5_000, null, 0)).toBe('X: deres boks afviste den. Betalingens resultat vises ikke her.');
  });
});

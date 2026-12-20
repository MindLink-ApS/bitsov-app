/**
 * Phase B (app half): the node's own proof of whether money moved (fpa d3d49490:
 * `paid` true / false / null on a reply and an operation error body), and the
 * paid-undelivered words only above zero. D7's words; display only.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { failedPaidLabel, failedPaidReason, opStateText, refusedPaid } from '../src/control/Shell';
import { asActionError, undeliveredCopy } from '../src/control/state';
import type { ActionError, OpView } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

const op = (paid_msat: number | null, state: OpView['state'] = 'failed_paid'): OpView => ({ state, paid_msat } as OpView);
const refused = (paid?: boolean | null): ActionError =>
  ({ code: 'failed_paid', message: 'x', ...(paid === undefined ? {} : { paid }) });

describe('a refusal for good follows the node’s paid', () => {
  afterEach(() => setLanguagePref('en'));

  it('true is paid, false is proven unpaid, null and absent are not known', () => {
    expect(refusedPaid(undefined, true)).toBe('paid');
    expect(refusedPaid(op(0), true)).toBe('paid');
    expect(refusedPaid(undefined, false)).toBe('unpaid');
    expect(refusedPaid(op(0), false)).toBe('unpaid');
    // Absent is never false.
    expect(refusedPaid(undefined, null)).toBe('unknown');
    expect(refusedPaid(undefined, undefined)).toBe('unknown');
    expect(refusedPaid(op(0))).toBe('unknown');
    // Absent (an older node): a record above zero is paid (Phase A).
    expect(refusedPaid(op(5_000))).toBe('paid');
    expect(refusedPaid(op(2_000), undefined)).toBe('paid');
    // The node's null is "not proven": a record never turns it into paid (D7 P3).
    expect(refusedPaid(op(2_000), null)).toBe('unknown');
    expect(refusedPaid(op(2_000), null, 2_000)).toBe('unknown');
  });

  it.each([
    ['en', 'Refused by their box', 'Refused by their box. Nothing was paid.'],
    ['da', 'Afvist af deres boks', 'Afvist af deres boks. Intet blev betalt.'],
  ] as const)('%s: "Nothing was paid" only on the node’s false', (lang, label, unpaid) => {
    setLanguagePref(lang);
    expect(failedPaidLabel({ error: refused(false) })).toBe(label);
    expect(failedPaidReason({ error: refused(false) })).toBe(unpaid);
    for (const p of [null, undefined] as const) {
      const words = `${failedPaidLabel({ error: refused(p) })} ${failedPaidReason({ error: refused(p) })}`;
      expect(words).not.toMatch(/nothing was paid|intet blev betalt/i);
      expect(words).not.toMatch(/^paid|^betalt/i);
    }
    // The node's true: "Paid", and the node's own words.
    expect(failedPaidLabel({ error: refused(true) })).toMatch(lang === 'en' ? /^Paid/ : /^Betalt/);
    expect(failedPaidReason({ error: refused(true) })).toBeNull();
  });

  it('a room leg never says nothing was paid: its reply is never false, and room.ts does not read paid', () => {
    const room = readFileSync('src/control/room.ts', 'utf8');
    expect(room).not.toMatch(/\.paid\s*===\s*false|refusedPaid|caRefusedByTheirNodeNothingPaid/);
  });
});

describe('paid, not delivered: paid words only above zero', () => {
  afterEach(() => setLanguagePref('en'));

  it.each([
    ['en', 'Paid 2 sats. The message has not arrived yet.', 'At least 2 sats paid. The message has not arrived yet.', 'Payment result not known yet. Not arrived yet.'],
    ['da', 'Betalt 2 sats. Beskeden er ikke kommet frem endnu.', 'Mindst 2 sats betalt. Beskeden er ikke kommet frem endnu.', 'Betalingens resultat kendes ikke endnu. Ikke kommet frem endnu.'],
  ] as const)('%s: the card', (lang, exact, floor, unknown) => {
    setLanguagePref(lang);
    expect(undeliveredCopy({ paid_msat: 2_000, retry: true }).title).toBe(exact);
    expect(undeliveredCopy({ paid_msat: 2_000, retry: true, floor: true }).title).toBe(floor);
    expect(undeliveredCopy({ paid_msat: 0, retry: true }).title).toBe(unknown);
    expect(undeliveredCopy({ paid_msat: 0, retry: false, floor: true }).title).toBe(unknown);
    expect(undeliveredCopy({ paid_msat: 0, retry: true }).title).not.toMatch(/\b0 sats?\b/);
    // The floor carries its unit and rounds DOWN to whole sats (a lower bound must never exceed
    // what was paid), with no "about": "at least" already says it.
    expect(undeliveredCopy({ paid_msat: 2_999, retry: true, floor: true }).title).toBe(floor);
    expect(undeliveredCopy({ paid_msat: 2_000_000, retry: true, floor: true }).title).toMatch(lang === 'en' ? /^At least 2\u202f000 sats paid\./ : /^Mindst 2\u202f000 sats betalt\./);
    // D7's four pins. Under one whole sat a floor is proven but unbounded: "a payment was made".
    expect(undeliveredCopy({ paid_msat: 999, retry: true, floor: true }).title).toBe(lang === 'en'
      ? 'A payment was made; the total isn’t known yet. The message has not arrived yet.'
      : 'Der blev betalt; det samlede beløb kendes ikke endnu. Beskeden er ikke kommet frem endnu.');
    expect(undeliveredCopy({ paid_msat: 2_001, retry: true, floor: true }).title).toBe(floor);
    // An exact 999 msat keeps the paid line's own rounding (up, with "about"), unchanged here.
    expect(undeliveredCopy({ paid_msat: 999, retry: true }).title).toMatch(lang === 'en' ? /^Paid about 1 sat\./ : /^Betalt ca\. 1 sat\./);
  });

  it('the record line: paid N only above zero', () => {
    expect(opStateText(op(2_000, 'paid_undelivered'), 'X')).toBe('X: paid 2 sats, not delivered. Check pending result to retry delivery or stop retrying.');
    for (const o of [op(0, 'paid_undelivered'), op(null, 'paid_undelivered')]) {
      const line = opStateText(o, 'X');
      expect(line).toBe('X: the result is not known yet. Check pending result before sending it again.');
      expect(line).not.toMatch(/\bpaid\b/i);
    }
  });
});

describe('the node’s paid on a paid-undelivered 502 (Groot option a)', () => {
  afterEach(() => setLanguagePref('en'));

  it.each([
    ['en', 'Paid. The message has not arrived yet.', 'Nothing was paid. The message has not arrived yet.', 'Payment result not known yet. Not arrived yet.'],
    ['da', 'Betalt. Beskeden er ikke kommet frem endnu.', 'Intet blev betalt. Beskeden er ikke kommet frem endnu.', 'Betalingens resultat kendes ikke endnu. Ikke kommet frem endnu.'],
  ] as const)('%s: true shows a figure only above zero, false only with nothing settled', (lang, paidNoFigure, nothing, unknown) => {
    setLanguagePref(lang);
    expect(undeliveredCopy({ paid_msat: 0, retry: true, paid: true }).title).toBe(paidNoFigure);
    expect(undeliveredCopy({ paid_msat: 0, retry: true, paid: true }).title).not.toMatch(/\b0 sats?\b/);
    expect(undeliveredCopy({ paid_msat: 2_000, retry: true, paid: true, settled_msat: 2_000 }).title).toMatch(lang === 'en' ? /^Paid 2 sats\./ : /^Betalt 2 sats\./);
    expect(undeliveredCopy({ paid_msat: 0, retry: true, paid: false }).title).toBe(nothing);
    // A false beside a settled amount contradicts itself: not known, never "nothing".
    expect(undeliveredCopy({ paid_msat: 2_000, retry: true, paid: false }).title).toBe(unknown);
    expect(undeliveredCopy({ paid_msat: 0, retry: true }).title).toBe(unknown);
  });

  it('the host’s paid and floor reach the card; null and junk stay absent, never false', () => {
    const host = (paid: unknown, floor?: unknown) => asActionError({ code: 'payment_settled_undelivered', message: 'x', paid,
      undelivered: { paid_msat: 0, retry: true, ...(floor === undefined ? {} : { floor }) } });
    expect(host(true).paid).toBe(true);
    expect(host(true).undelivered?.paid).toBe(true);
    expect(host(false).undelivered?.paid).toBe(false);
    // An absent field is an older node: absent. A null or junk field is the node saying "not proven": null.
    expect(host(undefined).paid).toBeUndefined();
    expect(host(undefined).undelivered).not.toHaveProperty('paid');
    for (const junk of [null, 'false', 0]) {
      expect(host(junk).paid).toBeNull();
      expect(host(junk).undelivered?.paid).toBeNull();
    }
    expect(host(true, true).undelivered?.floor).toBe(true);
    expect(host(true, 'yes').undelivered).not.toHaveProperty('floor');
    // A refusal's paid reaches the refusal words too.
    expect(asActionError({ code: 'failed_paid', message: 'x', paid: false }).paid).toBe(false);
  });
});

describe('D7 pins on the paid-undelivered titles', () => {
  afterEach(() => setLanguagePref('en'));
  const card = (paid: unknown, paid_msat: number, floor?: unknown) => {
    const e = asActionError({ code: 'payment_settled_undelivered', message: 'x', paid,
      undelivered: { paid_msat, retry: true, ...(floor === undefined ? {} : { floor }) } });
    return undeliveredCopy(e.undelivered!).title;
  };

  it('a host error reaches the screen: paid and floor change the card', () => {
    expect(card(true, 0)).toBe('Paid. The message has not arrived yet.');
    expect(card(false, 0)).toBe('Nothing was paid. The message has not arrived yet.');
    // The floor marker (a handover, which carries no paid) reaches the card.
    expect(card(undefined, 2_000, true)).toBe('At least 2 sats paid. The message has not arrived yet.');
    // Beside the node's true with no settled figure, "Paid." wins (Groot), floor or not.
    expect(card(true, 2_000, true)).toBe('Paid. The message has not arrived yet.');
  });

  it('a known settled amount wins over the bare "Paid."', () => {
    const known = undeliveredCopy(asActionError({ code: 'payment_settled_undelivered', message: 'x', paid: true, settled_msat: 2_000,
      undelivered: { paid_msat: 2_000, retry: true } }).undelivered!).title;
    expect(known).toMatch(/^Paid 2 sats\./);
    expect(known).not.toBe('Paid. The message has not arrived yet.');
  });

  it('absent, null or junk paid: never either new title', () => {
    for (const junk of [undefined, null, 'true', 'false', 1, 0, {}]) {
      for (const lang of ['en', 'da'] as const) {
        setLanguagePref(lang);
        const title = card(junk, 0);
        expect(title).toBe(lang === 'en' ? 'Payment result not known yet. Not arrived yet.'
          : 'Betalingens resultat kendes ikke endnu. Ikke kommet frem endnu.');
        expect(title).not.toMatch(/^Paid\.|^Betalt\.|nothing was paid|intet blev betalt/i);
      }
    }
  });

  it('"Nothing was paid" is 1:1 only: rooms never draw this card nor read paid', () => {
    for (const f of ['src/control/room.ts', 'src/control/RoomPanel.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src).not.toMatch(/undeliveredCopy|undeliveredTitleNothingPaid|caRefusedByTheirNodeNothingPaid|\.paid\s*===\s*false/);
    }
  });
});

describe('compatibility rule (Groot, deliberate): an older node’s settled 502 without paid', () => {
  afterEach(() => setLanguagePref('en'));

  it('payment_settled_undelivered with an amount and no paid keeps "Paid N" (node code asserts settlement)', () => {
    const e = asActionError({ code: 'payment_settled_undelivered', message: 'x', undelivered: { paid_msat: 2_000, retry: true } });
    expect(e.paid).toBeUndefined();
    expect(undeliveredCopy(e.undelivered!).title).toBe('Paid 2 sats. The message has not arrived yet.');
  });

  it('the card is only ever drawn for that code, so any other code with absent paid never says paid', () => {
    const lines = readFileSync('src/control/Shell.tsx', 'utf8').split('\n');
    const makes = lines.map((l, i) => [l, i] as const).filter(([l]) => l.includes("addArtifact(t, { type: 'undelivered'"));
    expect(makes.length).toBe(2);
    for (const [, i] of makes) expect(lines.slice(Math.max(0, i - 6), i + 1).join('\n')).toContain("code === 'payment_settled_undelivered'");
  });
});

describe('the figure beside the node’s paid is its settled amount (D7 + Groot)', () => {
  afterEach(() => setLanguagePref('en'));
  const card = (u: Record<string, unknown>) => undeliveredCopy(asActionError({ code: 'payment_settled_undelivered', message: 'x',
    ...('paid' in u ? { paid: u.paid } : {}), ...('settled' in u ? { settled_msat: u.settled } : {}),
    undelivered: { paid_msat: u.amount, retry: true } }).undelivered!).title;

  it('settled wins over the amount, both ways', () => {
    expect(card({ paid: true, settled: 3_000, amount: 1_000 })).toBe('Paid 3 sats. The message has not arrived yet.');
    // D7: a reported total above the settled message part (admission or an earlier payment) → a floor.
    expect(card({ paid: true, settled: 1_000, amount: 3_000 })).toBe('At least 1 sat paid. The message has not arrived yet.');
    expect(card({ paid: true, settled: 2_500, amount: 4_500 })).toBe('At least 2 sats paid. The message has not arrived yet.');
    expect(card({ paid: true, settled: 2_000, amount: 2_000 })).toBe('Paid 2 sats. The message has not arrived yet.');
    expect(card({ paid: true, settled: 2_500, amount: 2_000 })).toBe('Paid about 3 sats. The message has not arrived yet.');
  });

  it('paid true with settled 0, absent or junk: "Paid." with no figure, never the amount', () => {
    for (const settled of [0, undefined, -1, '3000']) {
      const u = settled === undefined ? { paid: true, amount: 2_000 } : { paid: true, settled, amount: 2_000 };
      expect(card(u)).toBe('Paid. The message has not arrived yet.');
    }
  });

  it('an older node (no paid) keeps the amount, and a settled figure without paid is ignored', () => {
    expect(card({ amount: 2_000 })).toBe('Paid 2 sats. The message has not arrived yet.');
    expect(card({ settled: 9_000, amount: 2_000 })).toBe('Paid 2 sats. The message has not arrived yet.');
    // The figure is kept for the decision, but without paid the card ignores it.
    expect(asActionError({ code: 'payment_settled_undelivered', message: 'x', settled_msat: 9_000,
      undelivered: { paid_msat: 2_000, retry: true } }).undelivered?.settled_msat).toBe(9_000);
    // Groot: false + settled 3000 → no figure; null + settled 3000 → not known, no figure.
    expect(card({ paid: false, settled: 3_000, amount: 0 })).toBe('Payment result not known yet. Not arrived yet.');
    expect(card({ paid: false, settled: 3_000, amount: 2_000 })).toBe('Payment result not known yet. Not arrived yet.');
    expect(card({ paid: null, settled: 3_000, amount: 0 })).toBe('Payment result not known yet. Not arrived yet.');
    for (const u of [{ paid: false, settled: 3_000, amount: 0 }, { paid: null, settled: 3_000, amount: 0 }]) expect(card(u)).not.toMatch(/\d/);
    // Only beside a proven payment: the node's false or null never carries a figure (D5).
    for (const paid of [false, null]) {
      const e = asActionError({ code: 'payment_settled_undelivered', message: 'x', paid, settled_msat: 3_000, undelivered: { paid_msat: 0, retry: true } });
      expect(undeliveredCopy(e.undelivered!).title).toBe('Payment result not known yet. Not arrived yet.');
    }
  });
});

describe('Groot’s full rule, end to end through asActionError, EN and DA', () => {
  afterEach(() => setLanguagePref('en'));
  const W = {
    en: { unknown: 'Payment result not known yet. Not arrived yet.', nothing: 'Nothing was paid. The message has not arrived yet.',
      bare: 'Paid. The message has not arrived yet.', three: 'Paid 3 sats. The message has not arrived yet.', two: 'Paid 2 sats. The message has not arrived yet.',
      refusedNothing: 'Refused by their box. Nothing was paid.', refusedUnknown: 'The payment result isn’t shown here.' },
    da: { unknown: 'Betalingens resultat kendes ikke endnu. Ikke kommet frem endnu.', nothing: 'Intet blev betalt. Beskeden er ikke kommet frem endnu.',
      bare: 'Betalt. Beskeden er ikke kommet frem endnu.', three: 'Betalt 3 sats. Beskeden er ikke kommet frem endnu.', two: 'Betalt 2 sats. Beskeden er ikke kommet frem endnu.',
      refusedNothing: 'Afvist af deres boks. Intet blev betalt.', refusedUnknown: 'Betalingens resultat vises ikke her.' as string | null },
  };
  const card = (wire: Record<string, unknown>, amount: number) => undeliveredCopy(asActionError({ code: 'payment_settled_undelivered', message: 'x', ...wire,
    undelivered: { paid_msat: amount, retry: true } }).undelivered!).title;

  it.each(['en', 'da'] as const)('%s: every row of the card', (lang) => {
    setLanguagePref(lang);
    const w = W[lang];
    // true: the settled figure; 0 or absent → "Paid." with no figure.
    expect(card({ paid: true, settled_msat: 3_000 }, 0)).toBe(w.three);
    expect(card({ paid: true, settled_msat: 0 }, 2_000)).toBe(w.bare);
    expect(card({ paid: true }, 2_000)).toBe(w.bare);
    // false: "Nothing" only when every figure is 0; any figure > 0 → not known.
    expect(card({ paid: false, settled_msat: 0 }, 0)).toBe(w.nothing);
    expect(card({ paid: false }, 0)).toBe(w.nothing);
    expect(card({ paid: false, settled_msat: 3_000 }, 0)).toBe(w.unknown);
    expect(card({ paid: false, settled_msat: 1 }, 0)).toBe(w.unknown);
    expect(card({ paid: false, settled_msat: 0 }, 1)).toBe(w.unknown);
    // null (D4's payment_in_flight shape: paid null, settled ≥ 0) → not known, never "Paid N".
    expect(card({ paid: null, settled_msat: 3_000 }, 0)).toBe(w.unknown);
    // absent: the older-node 502 keeps its reported amount; nothing reported → not known.
    expect(card({}, 2_000)).toBe(w.two);
    expect(card({ settled_msat: 3_000 }, 0)).toBe(w.unknown);
    for (const row of [w.unknown, w.nothing]) expect(row).not.toMatch(/\d/);
  });

  it.each(['en', 'da'] as const)('%s: the refused-for-good card follows the same rule', (lang) => {
    setLanguagePref(lang);
    const w = W[lang];
    const refused = (wire: Record<string, unknown>) => asActionError({ code: 'failed_paid', message: 'x', ...wire });
    const reason = (wire: Record<string, unknown>, o?: OpView) => failedPaidReason({ error: refused(wire), op: o });
    expect(reason({ paid: false })).toBe(w.refusedNothing);
    expect(reason({ paid: false, settled_msat: 0 }, op(0))).toBe(w.refusedNothing);
    // D7 P2: false beside this app's own record, or beside the node's settled figure → not known.
    for (const [wire, o] of [[{ paid: false }, op(5_000)], [{ paid: false, settled_msat: 3_000 }, undefined], [{ paid: false, settled_msat: 1 }, op(0)]] as const) {
      expect(refusedPaid(o, refused(wire).paid, refused(wire).settled_msat)).toBe('unknown');
      expect(reason(wire, o)).not.toMatch(/nothing was paid|intet blev betalt/i);
      if (w.refusedUnknown) expect(reason(wire, o)).toBe(w.refusedUnknown);
    }
    expect(refusedPaid(undefined, refused({ paid: null, settled_msat: 3_000 }).paid, 3_000)).toBe('unknown');
    expect(refusedPaid(undefined, true, 0)).toBe('paid');
  });
});

describe('D7: the node’s explicit null is not an absent field', () => {
  afterEach(() => setLanguagePref('en'));
  const card = (wire: Record<string, unknown>, amount: number) => undeliveredCopy(asActionError({ code: 'payment_settled_undelivered', message: 'x', ...wire,
    undelivered: { paid_msat: amount, retry: true } }).undelivered!).title;

  it.each([
    ['en', 'Payment result not known yet. Not arrived yet.', 'Paid 2 sats. The message has not arrived yet.'],
    ['da', 'Betalingens resultat kendes ikke endnu. Ikke kommet frem endnu.', 'Betalt 2 sats. Beskeden er ikke kommet frem endnu.'],
  ] as const)('%s: settled 502 + null + 2000 → not known; no paid field + 2000 → "Paid 2 sats"', (lang, unknown, two) => {
    setLanguagePref(lang);
    expect(card({ paid: null }, 2_000)).toBe(unknown);
    expect(card({ paid: null, settled_msat: 2_000 }, 2_000)).toBe(unknown);
    expect(card({ paid: 'true' }, 2_000)).toBe(unknown);
    expect(card({}, 2_000)).toBe(two);
    expect(card({ paid: undefined }, 2_000)).toBe(two);
  });

  it('a null never takes the older-node floor either', () => {
    expect(card({ paid: null }, 2_000)).not.toMatch(/\d/);
    const e = asActionError({ code: 'payment_settled_undelivered', message: 'x', paid: null, undelivered: { paid_msat: 2_000, retry: true, floor: true } });
    expect(undeliveredCopy(e.undelivered!).title).toBe('Payment result not known yet. Not arrived yet.');
  });
});

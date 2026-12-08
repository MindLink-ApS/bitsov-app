import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ENVELOPE_BUDGET_MSAT,
  contactKeyLabel,
  contactTermsText,
  envelopePerAct,
  groupedAmount,
} from '../src/control/contactTerms';
import {
  ENVELOPE_BUDGET_MSAT as SHELL_ENVELOPE_BUDGET_MSAT,
  envelopePerAct as shellEnvelopePerAct,
} from '../src/control/Shell';

interface FixtureCase {
  name: string;
  peer: string;
  quoted_msat: number | null;
  budget_msat?: number | null;
  sentence: string;
}

const fixturePath = join(__dirname, 'fixtures/contact-intent-terms.json');
const cases: FixtureCase[] = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('contactTerms shared fixture', () => {
  it('covers at least 6 cases including null, <1 sat, normal, >budget, >=1000 sats, and 66-hex peer', () => {
    expect(cases.length).toBeGreaterThanOrEqual(6);
    expect(cases.some((c) => c.quoted_msat === null)).toBe(true);
    expect(cases.some((c) => c.quoted_msat !== null && c.quoted_msat < 1_000)).toBe(true);
    expect(cases.some((c) => c.quoted_msat !== null && c.quoted_msat >= 1_000 && c.quoted_msat < ENVELOPE_BUDGET_MSAT)).toBe(true);
    expect(cases.some((c) => c.quoted_msat !== null && c.quoted_msat > ENVELOPE_BUDGET_MSAT && c.budget_msat == null)).toBe(true);
    expect(cases.some((c) => c.sentence.includes('\u202f') && c.sentence.includes('sats'))).toBe(true);
    expect(cases.some((c) => c.peer.length === 66)).toBe(true);
  });

  it.each(cases)('matches fixture: $name', (c) => {
    const budget = c.budget_msat ?? ENVELOPE_BUDGET_MSAT;
    const result = contactTermsText(c.peer, c.quoted_msat, budget);
    expect(result.sentence).toBe(c.sentence);
    expect(result.budgetMsat).toBe(budget);
    expect(result.perActMsat).toBe(envelopePerAct(c.quoted_msat, budget));
    expect(result.budgetText).toBe(groupedAmount(budget));
    expect(result.perActText).toBe(groupedAmount(result.perActMsat));
    expect(result.peerKey).toBe(contactKeyLabel(c.peer));
  });
});

describe('contactTerms helpers', () => {
  it('uses Rust DEFAULT_BUDGET_MSAT (200_000 msat) and re-exports the same source from Shell', () => {
    expect(ENVELOPE_BUDGET_MSAT).toBe(200_000);
    expect(SHELL_ENVELOPE_BUDGET_MSAT).toBe(ENVELOPE_BUDGET_MSAT);
    expect(shellEnvelopePerAct).toBe(envelopePerAct);
  });

  it('clamps per-act msat identically to Rust default_per_act', () => {
    expect(envelopePerAct(null)).toBe(10_000);
    expect(envelopePerAct(0)).toBe(1_000);
    expect(envelopePerAct(500)).toBe(1_000);
    expect(envelopePerAct(2_000)).toBe(2_000);
    expect(envelopePerAct(200_000)).toBe(200_000);
    expect(envelopePerAct(500_000)).toBe(200_000);
    expect(envelopePerAct(null, 200_000)).toBe(10_000);
    expect(envelopePerAct(0, 200_000)).toBe(1_000);
    expect(envelopePerAct(500, 200_000)).toBe(1_000);
    expect(envelopePerAct(2_000, 200_000)).toBe(2_000);
    expect(envelopePerAct(200_000, 200_000)).toBe(200_000);
    expect(envelopePerAct(500_000, 200_000)).toBe(200_000);
    expect(envelopePerAct(null, 500)).toBe(1_000);
  });

  it('formats amounts identically to Rust format::grouped_amount', () => {
    expect(groupedAmount(0)).toBe('0 sats');
    expect(groupedAmount(500)).toBe('500 msat');
    expect(groupedAmount(1_000)).toBe('1 sat');
    expect(groupedAmount(1_500)).toBe('1\u202f500 msat');
    expect(groupedAmount(2_000)).toBe('2 sats');
    expect(groupedAmount(21_187)).toBe('21\u202f187 msat');
    expect(groupedAmount(200_000)).toBe('200 sats');
    expect(groupedAmount(1_000_000)).toBe('1\u202f000 sats');
    expect(groupedAmount(1_234_567_000)).toBe('1\u202f234\u202f567 sats');
  });

  it('formats contact node key with first 8 and last 8 hex separated by U+2026', () => {
    const k64 = 'ab12cd34' + '0'.repeat(48) + 'ef56ab78';
    const k66 = '02a1b2c3' + '0'.repeat(50) + '6d7e8f9a';
    expect(contactKeyLabel(k64)).toBe('node ab12cd34…ef56ab78');
    expect(contactKeyLabel(k66)).toBe('node 02a1b2c3…6d7e8f9a');
  });
});

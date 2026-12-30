/**
 * Every refusal the host's budget book gives before anything is reserved or
 * sent must be known to each list that sorts refusals. A new code in the
 * book's plan fails here until each list has it, or this file says why not.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { provenUnpaid } from '../src/control/paymentOutcome';
import { asActionError, isBudgetStop } from '../src/control/state';
import { outboundKind } from '../src/control/body';
import { softenError } from '../src/control/userFacing';
import { clock, day } from '../src/control/format';
import { setLanguagePref as setLanguage } from '../src/i18n';

const read = (path: string) => readFileSync(path, 'utf8');

/** The codes `budget::plan` refuses with, read from the host's own source. */
function planCodes(): string[] {
  const src = read('src-tauri/src/budget.rs');
  const start = src.indexOf('pub fn plan(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  return [...new Set([...body.matchAll(/ActionError::new\(\s*"([a-z_]+)"/g)].map((m) => m[1]))];
}

/** A limit the owner set (or the build set): refused until it is raised or rolls on. */
const isLimit = (code: string) => code.endsWith('_exhausted');

/** Each list, the codes it leaves out on purpose, and why. */
const NOT_IN = {
  isBudgetStop: { budget_ledger_full: 'too many open results: the pending checks say so, not the budget note' },
  setpoint: {
    first_contact: 'an ask for the owner’s OK, not a refusal',
    budget_ledger_full: 'open results, not a limit',
  },
} as const;

describe('budget refusals: every list knows every code the host plan refuses with', () => {
  const codes = planCodes();

  it('reads the plan’s codes, the week included', () => {
    expect(codes).toEqual(expect.arrayContaining(['budget_paused', 'budget_ledger_full', 'budget_exhausted', 'ceiling_exhausted', 'week_exhausted', 'first_contact']));
  });

  it.each(codes)('%s: proven unpaid, a budget stop, and a setpoint refusal', (code) => {
    const e = { code, message: 'x' } as never;
    expect(provenUnpaid(code), 'provenUnpaid').toBe(true);
    expect(isBudgetStop(e), 'isBudgetStop').toBe(!(code in NOT_IN.isBudgetStop));
    expect(outboundKind(e) === 'setpoint', 'outboundKind').toBe(!(code in NOT_IN.setpoint));
  });

  it.each(codes)('%s: named in the error type', (code) => {
    expect(read('src/control/types.ts')).toContain(`'${code}'`);
  });

  it.each(codes.filter(isLimit))('%s: a limit, so calls, the call end, its settings hint and money words know it', (code) => {
    expect(read('src/control/callMinutes.ts').match(/const LIMIT_REFUSAL = new Set\(\[([^\]]*)\]/)?.[1]).toContain(`'${code}'`);
    expect(read('src/control/callEnd.ts')).toContain(`limit === '${code}'`);
    expect(read('src/control/Shell.tsx')).toContain(`limit().code === '${code}'`);
    expect(softenError(`refused: ${code}`).money).toBe(true);
    expect(read('docs/CONTROL_CENTER_BUDGET.md')).toContain(`\`${code}\``);
  });
});

describe('the week refusal says when the week opens again', () => {
  const message = 'You have used 24,000 sats of your 25,000 sats weekly limit (rolling 7 days), and this costs 2,000 sats. Nothing was sent.';
  const opens = Date.UTC(2026, 11, 29, 15, 30);
  it('with the time the host knows, in the person’s words', () => {
    setLanguage('en');
    const e = asActionError({ code: 'week_exhausted', message, opens_at_ms: opens });
    expect(e.message).toBe(`${message} It opens again ${day(opens)} at ${clock(opens)}.`);
    expect(e.opens_at_ms).toBe(opens);
    setLanguage('da');
    expect(asActionError({ code: 'week_exhausted', message, opens_at_ms: opens }).message).toContain(`Den åbner igen ${day(opens)} kl. ${clock(opens)}.`);
    setLanguage('en');
  });
  it('without it, only the host’s line', () => {
    expect(asActionError({ code: 'week_exhausted', message }).message).toBe(message);
    expect(asActionError({ code: 'week_exhausted', message, opens_at_ms: -1 }).message).toBe(message);
    expect(asActionError({ code: 'budget_exhausted', message: 'x', opens_at_ms: opens }).opens_at_ms).toBeUndefined();
  });
  it('the app’s own fixed day says when it has room again, the same way', () => {
    const fixed = 'You have used 2 400 sats of the 2 500 sats this app pays in 24 hours, and this costs 600 sats. That limit is fixed in this app. Nothing was sent.';
    setLanguage('en');
    const e = asActionError({ code: 'ceiling_exhausted', message: fixed, opens_at_ms: opens });
    expect(e.message).toBe(`${fixed} It opens again ${day(opens)} at ${clock(opens)}.`);
    expect(e.opens_at_ms).toBe(opens);
    expect(asActionError({ code: 'ceiling_exhausted', message: fixed }).message).toBe(fixed);
  });
});

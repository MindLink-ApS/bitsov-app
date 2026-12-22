import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { copy, setLanguagePref, t, type CopyKey } from '../src/i18n';
import { asActionError } from '../src/control/state';
import { callErrorLine, recoveryFailed } from '../src/control/call';
import { softenError } from '../src/control/userFacing';
import { hostPart } from '../src/textMark';

/**
 * A call's recovery that could not start says why. The app's own reasons are marked where the app
 * makes them, so they stay Danish on a Danish screen; only the host's words with no Danish are judged.
 * Every reason the engine words itself is read from its source (`recoveryRefused(conn, tr('…'))`).
 */
const source = readFileSync('src/control/call.ts', 'utf8');
const APP_KEYS = [...new Set([...source.matchAll(/recoveryRefused\(conn,\s*(?:[^;]*?\?\?\s*)?tr\('([A-Za-z0-9_]+)'/g)].map((m) => m[1] as CopyKey))];
// The hang-up line the engine words through its helper (`hangupOverMessageCapCopy`).
const HELPER_KEYS = ['caHangingUpThisCallCostsMoreThanMessageMax', 'caHangingUpThisCallCostsMoreThanMessageCap'] as CopyKey[];
const slots = (key: CopyKey) => (copy.da[key].match(/\{\d+\}/g) ?? []).map(() => '1.000 sats');
const shown = (recoveryError: string) => softenError(callErrorLine({ phase: 'reconnecting', recoveryError, error: recoveryError }));
const GENERAL = 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.';

afterEach(() => setLanguagePref('en'));

describe('a recovery that could not start, in Danish', () => {
  it('the scan finds the engine\'s own reasons', () => {
    expect(APP_KEYS).toEqual(expect.arrayContaining(['caCallRecoveryNeedsSpendingApproval', 'caTheRemainingNodeGrantCannotCoverCallRecoveryAsk']));
    expect(source).toContain('hangupOverMessageCapCopy(q, recoveryHangupCap)');
  });
  it.each([...APP_KEYS, ...HELPER_KEYS])('the app\'s own reason %s is shown in Danish, never the general line', (key) => {
    setLanguagePref('da');
    const reason = t(key, ...slots(key));
    const soft = shown(reason);
    expect(soft.summary).not.toBe(GENERAL);
    expect(soft.summary).toContain(reason);
    expect(soft.summary).toContain('Genoprettelsen kunne ikke starte');
    expect(soft.detail).toBeNull();
  });
  it('the host\'s words: translated, shown; with no Danish, the general line and the words under Details', () => {
    setLanguagePref('da');
    const known = asActionError({ code: 'x', message: 'this call has ended; start a new call' }).message;
    expect(shown(known).summary).toContain('Opkaldet er slut. Start et nyt opkald.');
    const raw = asActionError({ code: 'x', message: 'Your box has a mood today and will think about it.' }).message;
    expect(shown(raw)).toEqual({ summary: GENERAL, detail: expect.stringContaining('Your box has a mood today') });
    const failed = recoveryFailed({ code: 'x', message: 'Your box has a mood today and will think about it.' });
    expect(shown(failed).summary).toBe(GENERAL);
  });
  it('an app line passed through any hole as a host part stays the app\'s', () => {
    setLanguagePref('da');
    const line = t('caCouldnTEndTheCall', hostPart(t('caCallRecoveryNeedsSpendingApproval')));
    expect(softenError(line).summary).toBe(line.text);
  });
});

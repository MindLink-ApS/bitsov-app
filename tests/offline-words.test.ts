import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { offlineLine, refusalLine, type OfflineReason, type Reach } from '../src/control/offlineWords';

afterEach(() => setLanguagePref('en'));

const back: Reach = { connected: true, reached: true };
const backNew: Reach = { connected: true, reached: false };
const away: Reach = { connected: false, reached: true };
const never: Reach = { connected: false, reached: false };

// Every combination of what was refused and what is known now.
const TABLE: [OfflineReason, string, Reach, string, string][] = [
  ['price', 'connected now', back, 'Anna is connected now. Try again.', 'Anna er på nu. Prøv igen.'],
  ['price', 'connected now, first time', backNew, 'Anna is connected now. Try again.', 'Anna er på nu. Prøv igen.'],
  ['price', 'away', away, 'Anna is offline. Try again when they are online.', 'Anna er offline. Prøv igen, når de er online.'],
  ['price', 'never reached', never, 'Your box has not reached Anna yet.', 'Din boks har ikke nået Anna endnu.'],
  ['unsent', 'connected now', back, 'Anna was offline. Nothing was sent or paid. They are connected now.', 'Anna var offline. Intet blev sendt eller betalt. De er på nu.'],
  ['unsent', 'connected now, first time', backNew, 'Anna was offline. Nothing was sent or paid. They are connected now.', 'Anna var offline. Intet blev sendt eller betalt. De er på nu.'],
  ['unsent', 'away', away, 'They’re offline. Nothing was sent or paid.', 'De er offline. Intet blev sendt eller betalt.'],
  ['unsent', 'never reached', never, 'Your box has not reached Anna yet. Nothing was sent or paid.', 'Din boks har ikke nået Anna endnu. Intet blev sendt eller betalt.'],
  ['unproven', 'connected now', back, 'Anna was offline. They are connected now.', 'Anna var offline. De er på nu.'],
  ['unproven', 'connected now, first time', backNew, 'Anna was offline. They are connected now.', 'Anna var offline. De er på nu.'],
  ['unproven', 'away', away, 'Anna is offline.', 'Anna er offline.'],
  ['unproven', 'never reached', never, 'Your box has not reached Anna yet.', 'Din boks har ikke nået Anna endnu.'],
];

describe('offline, in words', () => {
  it('the table has every combination once', () => {
    expect(new Set(TABLE.map(([reason, , now]) => `${reason}|${now.connected}|${now.reached}`)).size).toBe(3 * 2 * 2);
    expect(TABLE).toHaveLength(12);
  });

  it.each(TABLE)('%s, %s', (reason, _when, now, en, da) => {
    expect(offlineLine(reason, now, 'Anna')).toBe(en);
    setLanguagePref('da');
    expect(offlineLine(reason, now, 'Anna')).toBe(da);
    // "Nothing was sent or paid" only where the refusal proved it.
    expect(/Nothing was sent or paid/.test(en)).toBe(reason === 'unsent');
    expect(/Intet blev sendt eller betalt/.test(da)).toBe(reason === 'unsent');
  });

  it('reads the proof from the refusal, and leaves every other refusal alone', () => {
    const proven = { message: 'They’re offline. Nothing was sent or paid.', recipient_offline: true } as const;
    expect(refusalLine(proven, back, 'Anna')).toBe('Anna was offline. Nothing was sent or paid. They are connected now.');
    expect(refusalLine({ message: '/messages/compose failed (400): Recipient is offline.' }, back, 'Anna')).toBe('Anna was offline. They are connected now.');
    expect(refusalLine({ message: 'The price changed.' }, back, 'Anna')).toBe('The price changed.');
  });
});

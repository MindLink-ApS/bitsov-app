// The plain line at backup and restore: the phrase brings back the account and the wallet;
// money in open channels needs a helper to run the box's recovery, which takes days
// (UX-RT 411 M2). It never says the channel money comes back by itself.
import { afterEach, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';

afterEach(() => setLanguagePref('en'));

const EN_LINE = 'Your phrase brings back your account and your wallet. Money in open payment channels needs a helper to run the recovery. That takes days.';
it('says what the phrase brings back and that channel money needs a helper and days (EN+DA)', () => {
  setLanguagePref('en');
  expect(t('obPhraseBringsBack')).toBe(EN_LINE);
  setLanguagePref('da');
  const da = t('obPhraseBringsBack');
  expect(da).toBe('Din sætning henter din konto og din tegnebog tilbage. Penge i åbne betalingskanaler kræver, at en hjælper kører gendannelsen. Det tager dage.');
  for (const s of [da, EN_LINE]) {
    expect(s).not.toMatch(/\u2014|mainnet|real money|instantly|right away/i);
    expect(s).toMatch(/days|dage/);
    // It names who acts for the channel money, and never says it comes back by itself.
    expect(s).toMatch(/needs a helper|kræver, at en hjælper/);
    expect(s).not.toMatch(/savings|opsparing|comes back only|kommer først tilbage|will come back/i);
  }
});

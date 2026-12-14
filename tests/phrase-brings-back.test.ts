// The plain line at backup and restore: the phrase brings back the account and the savings
// wallet; channel money comes back only when the channels close, which can take days.
import { afterEach, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';

afterEach(() => setLanguagePref('en'));

it('says what the phrase brings back and that channel money can take days (EN+DA)', () => {
  setLanguagePref('en');
  expect(t('obPhraseBringsBack')).toBe('Your phrase brings back your account and savings wallet. Money in open payment channels comes back when they close, which can take days.');
  setLanguagePref('da');
  const da = t('obPhraseBringsBack');
  expect(da).toBe('Din sætning henter din konto og din opsparingstegnebog tilbage. Penge i åbne betalingskanaler kommer tilbage, når kanalerne lukkes, og det kan tage dage.');
  for (const s of [da, 'Your phrase brings back your account and savings wallet. Money in open payment channels comes back when they close, which can take days.']) {
    expect(s).not.toMatch(/\u2014|mainnet|real money|instantly|right away/i);
    expect(s).toMatch(/days|dage/);
  }
});

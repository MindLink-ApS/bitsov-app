// The plain line at backup and restore: the phrase brings back the account and the wallet;
// channel money comes back only after the other side closes each channel. A restored box
// cannot close a channel itself and nothing times out, so the line never promises a time.
import { afterEach, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';

afterEach(() => setLanguagePref('en'));

it('says what the phrase brings back and that channel money can take days (EN+DA)', () => {
  setLanguagePref('en');
  expect(t('obPhraseBringsBack')).toBe('Your phrase brings back your account and your wallet. Money in open payment channels comes back only after the other side closes each channel. That can take days or longer.');
  setLanguagePref('da');
  const da = t('obPhraseBringsBack');
  expect(da).toBe('Din sætning henter din konto og din tegnebog tilbage. Penge i åbne betalingskanaler kommer først tilbage, når den anden side lukker hver kanal. Det kan tage dage eller længere.');
  for (const s of [da, 'Your phrase brings back your account and your wallet. Money in open payment channels comes back only after the other side closes each channel. That can take days or longer.']) {
    expect(s).not.toMatch(/\u2014|mainnet|real money|instantly|right away/i);
    expect(s).toMatch(/days|dage/);
    // It names who closes, and never says when or that it will happen.
    expect(s).toMatch(/other side closes|den anden side lukker/);
    expect(s).not.toMatch(/savings|opsparing|when they close|når kanalerne lukkes|will come back/i);
  }
});

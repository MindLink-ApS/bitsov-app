import { afterEach, describe, expect, it } from 'vitest';
import { nodePill } from '../src/control/state';
import { setLanguagePref, t } from '../src/i18n';
import type { NodeOverview, NodeReadiness } from '../src/control/types';

// Owner feedback 15 Dec (UX-RT 281/282/285): plain words for a 70-year-old.
const readiness = (state: string): NodeReadiness => ({ money_ready: false, state, retry_attempt: 2, retry_after_secs: 30, events: [] });

afterEach(() => setLanguagePref('en'));

describe.each([
  ['en', 'Waiting for next block', 'Payments paused'],
  ['da', 'Venter på næste blok', 'Betalinger på pause'],
] as const)('status pill (%s)', (lang, block, paused) => {
  const pill = (state: string) => {
    setLanguagePref(lang);
    const now = Date.now();
    return nodePill({ ready: true, error: null, link: 'open', nowMs: now,
      overview: { money_ready: false, read_at: now, readiness: readiness(state) } as NodeOverview });
  };

  it('says the block wait in one short line, with no time, retry count or jargon', () => {
    expect(pill('synchronizing').text).toBe(block);
  });

  it('says payments are paused for any other not-ready state', () => {
    for (const s of ['retrying', 'waiting', 'failed']) expect(pill(s).text).toBe(paused);
  });

  it('keeps every not-ready and reconnect line short and free of times and "OK"', () => {
    setLanguagePref(lang);
    for (const text of [pill('synchronizing').text, pill('retrying').text, t('uiLocalOKMoneyReady'), t('uiNodeUpLiveFeedReconnecting')]) {
      expect(text.length).toBeLessThanOrEqual(24);
      expect(text).not.toMatch(/\d|\bOK\b/);
    }
  });
});

describe.each(['en', 'da'] as const)('paid-send words (%s)', (lang) => {
  it('a send dropped while payments are not ready says nothing was paid, never "offline"', () => {
    setLanguagePref(lang);
    for (const k of ['uiYourNodeWentOfflineBeforeItWasSent', 'uiYourNodeWentOfflineBeforeItWasApproved'] as const) {
      expect(t(k)).toMatch(lang === 'en' ? /Nothing was paid\.$/ : /Intet er betalt\.$/);
      expect(t(k)).not.toMatch(/offline/i);
    }
  });

  it('a send dropped while the box itself is unreachable says so, and that nothing was paid (D7 P3)', () => {
    setLanguagePref(lang);
    for (const k of ['uiBoxWentOfflineBeforeItWasSent', 'uiBoxWentOfflineBeforeItWasApproved'] as const) {
      expect(t(k)).toMatch(lang === 'en' ? /^Your box went offline .*Nothing was paid\.$/ : /^Din boks gik offline.*Intet er betalt\.$/);
    }
  });

  it('the composer budget line says what can still be sent and that the smallest limit decides', () => {
    setLanguagePref(lang);
    expect(t('sendBudgetRemaining', '49 sats')).toBe(lang === 'en'
      ? 'You can send up to 49 sats here. The smallest of your limits decides.'
      : 'Du kan sende for op til 49 sats her. Den mindste af dine grænser bestemmer.');
  });
});

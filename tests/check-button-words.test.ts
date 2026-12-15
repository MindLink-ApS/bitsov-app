import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';

// Every line that tells the user to check a result names the real button, in its own words
// ("Check pending result" / "Kontrollér afventende resultat"). An article or "first" between the
// words is grammar, not another button; a different name is a button that does not exist.
const LABEL_KEY = 'uiCheckPendingResult390';
const langs = [
  { lang: 'en', copy: { ...appEn, ...controlEn } as Record<string, string>, mentions: /\bcheck(?:ed)?\b[^.]{0,24}?\bresults?\b/i, filler: /\b(?:the|first)\s+/gi },
  { lang: 'da', copy: { ...appDa, ...controlDa } as Record<string, string>, mentions: /\bkontrollér\b[^.]{0,30}?resultat\w*/i, filler: /\b(?:det|først)\s+/gi },
] as const;

describe('lines that name the check button use its label', () => {
  it.each(langs)('$lang', ({ copy, mentions, filler }) => {
    const label = copy[LABEL_KEY].toLowerCase();
    expect(label.length).toBeGreaterThan(5);
    const named = Object.entries(copy).filter(([, text]) => mentions.test(text));
    expect(named.length).toBeGreaterThan(10);
    const wrong = named
      .filter(([, text]) => !text.toLowerCase().replace(filler, '').includes(label))
      .map(([key, text]) => `${key}: ${text}`);
    expect(wrong).toEqual([]);
  });

  it('the paid line on an unknown result names it, in English and Danish', () => {
    expect(appEn.uiPaidAmountUnknownCheckPaymentResult).toBe('paid amount unknown · check pending result');
    expect(appDa.uiPaidAmountUnknownCheckPaymentResult).toBe('betalt beløb ukendt · kontrollér afventende resultat');
  });
});

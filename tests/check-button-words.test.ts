import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { hostText } from '../src/control/hostCopy';

// One name for one thing: the button that asks the box how a payment ended is "Check now" / "Tjek nu",
// and every line that sends a person to it says just that. A line that names another button names one that is not there.
const LABEL_KEY = 'uiCheckPendingResult390';
const langs = [
  { lang: 'en', copy: { ...appEn, ...controlEn } as Record<string, string>, label: 'Check now', press: 'press Check now' },
  { lang: 'da', copy: { ...appDa, ...controlDa } as Record<string, string>, label: 'Tjek nu', press: 'tryk Tjek nu' },
] as const;
const OLD = /check(?:ed)?\b[^.'"]{0,24}?\bresults?\b|kontrollér\b[^.'"]{0,30}?resultat|tjek (?:først )?(?:det |de )?(?:af)?ventende/i;

describe('lines that name the check button use its label', () => {
  it.each(langs)('$lang', ({ copy, label, press }) => {
    expect(copy[LABEL_KEY]).toBe(label);
    // And no other button wears its name.
    expect(Object.entries(copy).filter(([, text]) => text === label).map(([key]) => key)).toEqual([LABEL_KEY]);
    const named = Object.entries(copy).filter(([key, text]) => key !== LABEL_KEY && text.includes(label));
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter(([, text]) => !text.toLowerCase().includes(press.toLowerCase())).map(([key, text]) => `${key}: ${text}`)).toEqual([]);
    expect(Object.entries(copy).filter(([, text]) => OLD.test(text)).map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });

  it('no Danish line of the host’s keeps the old name, and its English is put right as it is shown', () => {
    for (const file of readdirSync('src/control').filter((f) => /^host.*Copy\.ts$/.test(f))) expect(readFileSync(join('src/control', file), 'utf8'), file).not.toMatch(/kontrollér det afventende resultat/i);
    expect(hostText('The message is still pending. Check pending result.', 'en')).toBe('The message is still pending. Press Check now.');
    expect(hostText('The message is still pending. Check pending result.', 'da')).toBe('Beskeden afventer stadig. Tryk Tjek nu.');
    // Only the name: another sentence of the host's stays as it was written.
    expect(hostText('Payment failed. Nothing was sent.', 'en')).toBe('Payment failed. Nothing was sent.');
  });

  it('the host’s refusal for too many unresolved sends names the button too, in both languages', () => {
    const line = 'Too many unresolved sends to track another one. Check the pending results first.';
    expect(hostText(line, 'en')).toBe('Too many unresolved sends to track another one. Press Check now first.');
    expect(hostText(line, 'da')).toBe('For mange uafklarede afsendelser til at følge en til. Tryk Tjek nu først.');
    const used = 'This contact approval was already used. Check the pending message result. Nothing was sent.';
    expect(hostText(used, 'en')).toBe('This contact approval was already used. Press Check now. Nothing was sent.');
    expect(hostText(used, 'da')).toBe('Denne godkendelse af kontakten er allerede brugt. Tryk Tjek nu. Intet blev sendt.');
    // The Danish half of the app's own pattern, over the host's lines as well.
    for (const file of readdirSync('src/control').filter((f) => /^host.*Copy\.ts$/.test(f))) expect(readFileSync(join('src/control', file), 'utf8'), file).not.toMatch(/kontrollér\b[^.'"]{0,30}?resultat|tjek (?:først )?(?:det |de )?(?:af)?ventende/i);
  });

  it('the paid line on an unknown result names it, in English and Danish', () => {
    expect(appEn.uiPaidAmountUnknownCheckPaymentResult).toBe('paid amount unknown · press Check now');
    expect(appDa.uiPaidAmountUnknownCheckPaymentResult).toBe('betalt beløb ukendt · tryk Tjek nu');
  });
});

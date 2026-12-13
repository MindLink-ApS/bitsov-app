import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { custodyBadge } from '../src/control/custody';
import { setLanguagePref } from '../src/i18n';

// One name for the words that restore a box: "recovery phrase" / "gendannelsessætning", as Help
// says. Never the jargon word, anywhere a person can read it, in English or Danish.
const all = [appEn, controlEn, appDa, controlDa].flatMap((c) => Object.entries(c as Record<string, string>));
const JARGON = [/\bseeds?\b/i, /\bfrø\b/i];

describe('the recovery phrase has one name on screen', () => {
  it('no copy string, English or Danish, uses the jargon word', () => {
    expect(all.length).toBeGreaterThan(1000);
    const hits = all.filter(([, text]) => JARGON.some((w) => w.test(text))).map(([k, text]) => `${k}: ${text}`);
    expect(hits).toEqual([]);
  });

  it.each([
    ['en', 'Recovery phrase on this computer, not encrypted', 'Encrypted recovery phrase'],
    ['da', 'Gendannelsessætning på denne computer, ikke krypteret', 'Krypteret gendannelsessætning'],
  ] as const)('%s: the badge says where it is and whether it is encrypted, on the badge itself', (lang, local, enc) => {
    setLanguagePref(lang);
    try {
      expect(custodyBadge('local_seed')).toMatchObject({ label: local, tone: 'plain' });
      expect(custodyBadge('encrypted_seed')).toMatchObject({ label: enc, tone: 'ok' });
      const hosted = custodyBadge('hosted_custody')!.title;
      expect(hosted).toMatch(lang === 'en' ? /^The recovery phrase is on another computer or server/ : /^Gendannelsessætningen er på en anden computer eller server/);
      expect(hosted).toMatch(lang === 'en' ? /Whoever can reach that computer or server can spend/ : /Den, der har adgang til den computer eller server, kan bruge/);
      expect(hosted).not.toMatch(/machine/);
    } finally { setLanguagePref('en'); }
  });
});

import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { custodyBadge } from '../src/control/custody';
import { setLanguagePref } from '../src/i18n';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';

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

// UX-RT 192 P3 (D7 words): setup calls the words the recovery phrase too: never "backup words",
// "written backup" or an "identity" to restore. A backup of the box's data stays a backup.
describe('setup calls it the recovery phrase too', () => {
  const PHRASE_KEYS = ['obEnterThreeOrdered', 'obEnterThree', 'obBackupMismatch', 'obRestoreIdentity'] as const;
  it.each(PHRASE_KEYS)('%s names the recovery phrase, in English and Danish', (k) => {
    expect(onboardingEn[k]).toMatch(/recovery phrase/);
    expect(onboardingDa[k]).toMatch(/gendannelsessætning/);
    expect(onboardingEn[k]).not.toMatch(/backup|identity/i);
    expect(onboardingDa[k]).not.toMatch(/sikkerhedskopi|backup|identitet/i);
  });
  it('no setup line says "written backup" or "backup words"', () => {
    const lines = [...Object.values(onboardingEn), ...Object.values(onboardingDa)];
    expect(lines.filter((l) => /written backup|backup words|nedskrevne sikkerhedskopi/i.test(l))).toEqual([]);
  });
  it('the words read as D7 approved', () => {
    expect(onboardingEn.obBackupMismatch).toBe('The words did not match your recovery phrase. Check your written recovery phrase and enter them again.');
    expect(onboardingEn.obRestoreIdentity).toBe('Restore from your recovery phrase');
    expect(onboardingDa.obRestoreIdentity).toBe('Gendan fra din gendannelsessætning');
    expect(onboardingDa.obBackupMismatch).toBe('Ordene passer ikke til din gendannelsessætning. Tjek din nedskrevne gendannelsessætning, og indtast dem igen.');
  });
});

// UX-RT 193 P2 (D7 words, Groot: "recovery words" only; "identity" stays): no screen says
// "recovery words" / "gendannelsesord", and the confirm buttons name the phrase, not a backup.
describe('no screen says "recovery words"', () => {
  it('no copy string, English or Danish, says recovery words', () => {
    const lines = [...all, ...Object.entries(onboardingEn), ...Object.entries(onboardingDa)];
    expect(lines.filter(([, l]) => /recovery words|gendannelsesord/i.test(l)).map(([k]) => k)).toEqual([]);
  });
  it.each([
    ['obConfirmBackup', 'Confirm recovery phrase', 'Bekræft gendannelsessætning'],
    ['obConfirmBackupTouchId', 'Confirm with Touch ID', 'Bekræft med Touch ID'],
    ['obLocalTrustInSetup', 'Confirming your recovery phrase with Touch ID means you have read this.', 'At bekræfte din gendannelsessætning med Touch ID betyder, at du har læst dette.'],
  ] as const)('%s reads as D7 approved', (k, en, da) => {
    expect(onboardingEn[k]).toBe(en);
    expect(onboardingDa[k]).toBe(da);
  });
});

// D7 r1 on 50889b2b: the Mac setup line ends at "unless you restore your own." and makes no claim
// about where the phrase stays; the phone line names the phone (the Mac shows it once at setup).
describe('the setup lines make no claim about where the phrase stays', () => {
  it('neither language says the phrase stays on this Mac', () => {
    expect(onboardingEn.obSetUpMacExplain).toMatch(/unless you restore your own\.$/);
    expect(onboardingDa.obSetUpMacExplain).toMatch(/medmindre du gendanner din egen\.$/);
    expect(onboardingEn.obSetUpMacExplain).not.toMatch(/stays? on this Mac/);
    expect(onboardingDa.obSetUpMacExplain).not.toMatch(/bliver på denne Mac/);
  });
  it('the phone line names the phone', () => {
    expect(onboardingEn.obPhoneTrustKeys).toBe('The keys stay in your box. This phone never shows or copies your recovery phrase.');
    expect(onboardingDa.obPhoneTrustKeys).toBe('Nøglerne bliver i din boks. Denne telefon viser eller kopierer aldrig din gendannelsessætning.');
  });
});

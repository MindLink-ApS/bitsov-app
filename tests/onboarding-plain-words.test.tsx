import { afterEach, describe, expect, it } from 'vitest';
import { copy, setLanguagePref, type CopyKey } from '../src/i18n';
import { scopeWords } from '../src/onboarding/pairing';

// First run for someone who has never heard of a node, sats or a loopback
// address: the words on the Mac's first-run screens (where BitSov runs, create
// the box, the owner setup, the trust page and the setup steps) say "box" and
// "money". Technical words stay in Details and in the node's own reports.

afterEach(() => setLanguagePref('en'));

const FIRST_RUN_KEYS: CopyKey[] = [
  'obAddSats', 'caAddSats', 'phoneAddSats',
  'obMacOnlyHint', 'obComputerAtHome', 'obHomeComputerHint', 'obTicketWhere',
  'obSetUpMacExplain', 'obSetUpMacConfirm', 'obSetUpMacShort', 'obSetUpDetails',
  'obPaymentsShort', 'obMacAwakeShort', 'obHomeComputerShort', 'obChoiceDetails', 'obSetupAdvanced', 'obBackupTouchIdAsks', 'obCheckWords', 'obWordMissing', 'obWordMisspelt', 'obWordsNotMatching', 'obPhraseGone','obLocalTrustShort', 'obLocalTrustTitle',
  'obCreateIdentityBelow', 'obReadTrust', 'obRestoreOnMac', 'obRestoreAtNode',
  'obRecoveryControlsIdentity',
  'obLocalTrustAwake', 'obLocalTrustPrograms', 'obLocalTrustInSetup', 'obTrustContinue',
  'obAccess', 'obScopeRead', 'obScopeReceive', 'obScopeSpend', 'obScopeIdentity',
];

// "sats" only: Danish "sat op" (set up) is plain Danish.
const JARGON = [/\bsats\b/i, /\bnode\b/i, /hjemmenode/i, /127\.0\.0\.1/, /\bseed\b/i, /\+/];

describe('first-run plain words', () => {
  for (const lang of ['en', 'da'] as const) {
    it(`first-run screens use no jargon in ${lang}`, () => {
      for (const key of FIRST_RUN_KEYS) {
        const text = copy[lang][key];
        for (const word of JARGON) expect(`${key}: ${text}`).not.toMatch(word);
      }
    });
  }

  it('names the setup step and the welcome card "add money"', () => {
    expect(copy.en.obAddSats).toBe('Add money');
    expect(copy.da.obAddSats).toBe('Indsæt penge');
    expect(copy.en.caAddSats).toBe(copy.en.obAddSats);
    expect(copy.da.caAddSats).toBe(copy.da.obAddSats);
  });

  it('the trust button says where it goes: on, not to a deposit screen', () => {
    expect(copy.en.obTrustContinue).toBe('I understand — continue');
    expect(copy.da.obTrustContinue).toBe('Jeg forstår — fortsæt');
  });
});

describe('scopeWords', () => {
  it('says what the pairing lets the app do, in English', () => {
    setLanguagePref('en');
    expect(scopeWords(['read', 'receive', 'spend'])).toBe('read, receive and pay');
    expect(scopeWords(['read', 'receive'])).toBe('read and receive');
    expect(scopeWords(['read'])).toBe('read');
    expect(scopeWords([])).toBe('');
    expect(scopeWords(['read', 'wallet_read', 'messages_read', 'receive']))
      .toBe('read, see your wallet, read your messages and receive');
  });

  it('says it in Danish', () => {
    setLanguagePref('da');
    expect(scopeWords(['read', 'receive', 'spend'])).toBe('læse, modtage og betale');
    expect(scopeWords(['read', 'receive', 'identity'])).toBe('læse, modtage og sætte din identitet op');
    expect(scopeWords(['read', 'wallet_read', 'messages_read', 'receive', 'identity']))
      .toBe('læse, se din tegnebog, læse dine beskeder, modtage og sætte din identitet op');
  });

  it('keeps a scope without a plain word as the node names it', () => {
    setLanguagePref('en');
    expect(scopeWords(['read', 'front_door'])).toBe('read and front_door');
  });

  it('keeps scopes named like built-in object properties as the node names them', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
        expect(scopeWords([name])).toBe(name);
      }
      expect(scopeWords(['constructor', '__proto__'])).toBe(`constructor ${copy[lang].obScopeAnd} __proto__`);
    }
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';

// The approval path, first words: the notification says something is waiting for her, and the three
// lines that wait for HER say so and say where, as a prompt and not as one more machine wait ending
// in dots. The sheet's title is left alone on purpose: its main button spends, so the title says
// what is being asked and never what to answer.

afterEach(() => setLanguagePref('en'));

const YOUR_TURN = ['uiWaitingForYourApprovalAtTheNode', 'extraWaitingForYourApprovalAtTheNode', 'caWaitingForYourApprovalAtTheNode'] as const;

describe.each([
  ['en', 'Approval requested', 'An app is waiting for your approval', 'Waiting for you: approve at your box'],
  ['da', 'Anmodning om godkendelse', 'En app venter på din godkendelse', 'Venter på dig: godkend på din boks'],
] as const)('the approval path in %s', (lang, title, notification, yourTurn) => {
  it('the notification says it waits for her; the title of the spending sheet does not tell her what to answer', () => {
    setLanguagePref(lang);
    expect(t('ownerApprovalTitle')).toBe(title);
    expect(t('ownerApprovalNotification')).toBe(notification);
    expect(t('ownerApprovalTitle').toLowerCase()).not.toMatch(/^(approve|godkend)\b/);
  });

  it('a wait for her is a prompt: who is waited for, what to do, where; no dots', () => {
    setLanguagePref(lang);
    for (const key of YOUR_TURN) {
      const text = t(key as never);
      expect(text.replace(/\.$/, ''), key).toBe(yourTurn);
      expect(text, key).not.toContain('…');
    }
  });

  it('the notification and the three wait lines never say "node" or call an approval a request', () => {
    setLanguagePref(lang);
    for (const key of ['ownerApprovalNotification', ...YOUR_TURN]) {
      expect(t(key as never).toLowerCase(), key).not.toMatch(/\bnode|anmod|request/);
    }
  });

  it('the place is worded as the first-spend screen already words it', () => {
    setLanguagePref(lang);
    // "Approve at your box" / "Godkend på din boks" is the app's existing name for this step.
    expect(yourTurn.toLowerCase()).toContain(t('firstSpendOwnerBox').toLowerCase());
  });
});

import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { OWN_MAC_OFF_LINES, ownMacOff } from '../src/control/ownMacOff';
import { hostText } from '../src/control/hostCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { answerCost } from '../src/control/call';
import { freeReplies } from '../src/control/callCapabilities';
import type { CallQuote, DeviceView, Peer } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

const away: DeviceView = { available: false, state: 'unavailable', fingerprint: null, owner_action: null, expires_at_ms: null };
afterEach(() => setLanguagePref('en'));

it('is said only on this Mac\'s own box, only while an approval is needed, and with no reason guessed', () => {
  const at = { remote: false, localOwner: true, startedHere: true, device: away };
  expect(ownMacOff(at)).toBe('touch_not_now');
  expect(ownMacOff({ ...at, spending: true })).toBeNull();
  expect(ownMacOff({ ...at, remote: true })).toBeNull();
  // A box somebody runs another way on this computer has its own way to approve.
  expect(ownMacOff({ ...at, localOwner: false })).toBeNull();
  // The lid is open again: the next read of the device ends it.
  expect(ownMacOff({ ...at, device: { ...away, available: true, state: 'registered' } })).toBeNull();
  const [line, step] = OWN_MAC_OFF_LINES.touch_not_now;
  expect(`${controlDa[line]} ${controlDa[step]}`).toBe('Touch ID kan ikke bruges lige nu. Åbn låget, lås Mac’en op med din adgangskode, og se, at der er et fingeraftryk i Systemindstillinger. Prøv så igen. Har din Mac ikke Touch ID, kan boksen kun modtage beskeder og penge.');
});

it('a key this Mac no longer has: only on its own box, and only where the box counts the owner device it was', () => {
  const at = { remote: false, localOwner: true, startedHere: true, device: { ...away, available: true, state: 'none' as const, owner_device_count: 1 } };
  expect(ownMacOff(at)).toBe('key_gone');
  expect(ownMacOff({ ...at, spending: true })).toBeNull();
  expect(ownMacOff({ ...at, remote: true })).toBeNull();
  expect(ownMacOff({ ...at, localOwner: false })).toBeNull();
  // Never enrolled, or not known: another matter, and not said to be a changed fingerprint.
  expect(ownMacOff({ ...at, device: { ...at.device, owner_device_count: 0 } })).toBeNull();
  expect(ownMacOff({ ...at, device: { ...at.device, owner_device_count: null } })).toBeNull();
  const [line, step] = OWN_MAC_OFF_LINES.key_gone;
  expect(`${controlDa[line]} ${controlDa[step]}`).toBe('Denne Macs nøgle til at godkende virker ikke længere. Det sker, når fingeraftrykkene på Mac’en er ændret. Intet er betalt. Boksen modtager stadig beskeder og penge. Slet ikke BitSov, og begynd ikke forfra. Kopiér oplysningerne, og send dem til den, der hjælper dig. Afslut ikke BitSov, og genstart ikke Mac’en, før du har talt med den, der hjælper dig: Boksen kan måske ikke starte igen.');
  expect(controlEn[step]).toMatch(/before you have spoken to the person who helps you: the box may not start again\.$/);
});

it('the host\'s own refusal at Touch ID says the same steps in Danish', () => {
  setLanguagePref('da');
  const said = hostText('Touch ID cannot be used right now. Nothing was approved. Open the lid, unlock this Mac with your password, and check that there is a fingerprint in System Settings. Then try again.');
  expect(said).toContain('Intet blev godkendt. Åbn låget');
  expect(said).not.toMatch(/den, der har sat/);
});

/*
 * Why a box that cannot approve does not "receive calls": it can ring, but an answer is a paid signal
 * to the caller. It is free only when both boxes list `call_reply_free_v1`, which a box does only with
 * `[calls] call_reply_free_v1` on in its settings; it is off unless written, and this app does not
 * write it. If that changes, this fails: an answer may then need no approval, and the words change.
 */
it('a box that cannot approve cannot answer calls, and no text says that it receives them', () => {
  const settings = readFileSync('src-tauri/src/bootstrap-product.toml', 'utf8');
  expect(settings).toContain('[calls]');
  expect(settings).not.toContain('call_reply_free');
  expect(readFileSync('src-tauri/src/local_owner.rs', 'utf8')).not.toContain('call_reply_free');
  // Neither box lists it, so the reply is not free, and its cost is the signal's price with its fee.
  expect(freeReplies(['call_continuity_v1'], { connected: true, free_replies: false } as Peer)).toBe(false);
  expect(answerCost({ offer_msat: 1, signal_msat: 1000, signal_max_routing_fee_msat: 5 } as CallQuote)).toBe(1005);
  const said = [onboardingDa.obWithoutTouchId, onboardingDa.obOwnerNoTouchId, controlDa.ownMacTouchNotNowStep, controlDa.ownMacKeyGoneStep,
    onboardingEn.obWithoutTouchId, onboardingEn.obOwnerNoTouchId, controlEn.ownMacTouchNotNowStep, controlEn.ownMacKeyGoneStep];
  for (const text of said) {
    expect(text).toMatch(/beskeder og penge|messages and money/);
    expect(text).not.toMatch(/beskeder, opkald|messages, calls/);
  }
  for (const text of [onboardingDa.obWithoutTouchId, onboardingDa.obOwnerNoTouchId]) expect(text).toContain('ikke skrive, ringe, besvare opkald eller betale');
  for (const text of [onboardingEn.obWithoutTouchId, onboardingEn.obOwnerNoTouchId]) expect(text).toContain('cannot write, call, answer calls or pay');
});

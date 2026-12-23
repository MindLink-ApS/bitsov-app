import { afterEach, expect, it } from 'vitest';
import { OWN_MAC_OFF_LINES, ownMacOff } from '../src/control/ownMacOff';
import { hostText } from '../src/control/hostCopy';
import { controlDa } from '../src/controlCopy';
import type { DeviceView } from '../src/control/types';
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
  expect(`${controlDa[line]} ${controlDa[step]}`).toBe('Touch ID kan ikke bruges lige nu. Åbn låget, lås Mac’en op med din adgangskode, og se, at der er et fingeraftryk i Systemindstillinger. Prøv så igen. Har din Mac ikke Touch ID, kan boksen kun modtage.');
});

it('the host\'s own refusal at Touch ID says the same steps in Danish', () => {
  setLanguagePref('da');
  const said = hostText('Touch ID cannot be used right now. Nothing was approved. Open the lid, unlock this Mac with your password, and check that there is a fingerprint in System Settings. Then try again.');
  expect(said).toContain('Intet blev godkendt. Åbn låget');
  expect(said).not.toMatch(/den, der har sat/);
});

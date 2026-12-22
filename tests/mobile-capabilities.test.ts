import { expect, it } from 'vitest';
import desktopRaw from '../src-tauri/capabilities/default.json?raw';
import mobileRaw from '../src-tauri/mobile-capabilities/default.json?raw';

type Capability = { permissions: (string | { identifier: string })[] };

const commands = (raw: string): string[] =>
  (JSON.parse(raw) as Capability).permissions
    .map((permission) => (typeof permission === 'string' ? permission : permission.identifier))
    .filter((identifier) => identifier.startsWith('allow-'));

/**
 * Commands the phone must never call. Each one needs a reason; an empty list
 * means every app command the computer may call, the phone may call too.
 */
const desktopOnly: Record<string, string> = {
  'allow-window-hide': 'the Mac hides its window and keeps the box running; a phone has no such window',
  'allow-tray-ring-state': "words for the Mac's menu-bar item while the window is hidden; a phone has no menu bar",
  'allow-open-privacy-settings': "opens the Mac's own Microphone or Camera pane in System Settings; a phone opens its app page instead",
  'allow-contact-reach': 'tries a contact’s address on the Mac’s own private network, from the box’s own Mac',
  'allow-tailscale-state': 'looks for the Mac app and this Mac’s own interfaces; the phone has its own recovery page',
  'allow-tailscale-open-app': 'opens the Mac app; the phone uses open_tailscale',
  'allow-tailscale-open-download': 'opens the Mac download page',
  'allow-invites-open': 'lists open invites on the box’s own Mac, where they are made and cancelled',
  'allow-account-first-name': "reads the name on the computer's user account; a phone has none to read",
  'allow-invite-address-mine': 'reads the network address of the computer the box runs on; a phone runs no box',
  'allow-app-quit': 'quits BitSov, box first, when the box on this computer did not start or has stopped; a phone runs no box',
  'allow-quit-hold': 'a computer asks about an unsent message before BitSov quits; a phone app is closed by the phone',
};

/**
 * Commands only the phone may call. The phone is the less trusted side, so a
 * grant there that the computer does not have must be named here with a reason.
 */
const mobileOnly: Record<string, string> = {
  'allow-pairing-link-take': 'reads the pairing link the phone was opened with; a computer has none',
  'allow-open-app-settings': "opens the phone's own settings page for this app",
  'allow-secure-setup-retry': 'finishes secure setup after a fresh install, when the phone held it back',
  'allow-open-tailscale': 'opens the Tailscale app on the phone to reach the box',
};

it('lets the phone call every app command the computer can, unless it is named desktop-only', () => {
  const mobile = new Set(commands(mobileRaw));
  const missing = commands(desktopRaw).filter((command) => !mobile.has(command) && !(command in desktopOnly));
  expect(missing, 'add these to mobile-capabilities/default.json, or to desktopOnly with a reason').toEqual([]);
});

it('names only real desktop commands as desktop-only, and never grants them on the phone', () => {
  const desktop = new Set(commands(desktopRaw));
  const mobile = new Set(commands(mobileRaw));
  for (const command of Object.keys(desktopOnly)) {
    expect(desktop.has(command), `${command} is not a desktop command`).toBe(true);
    expect(mobile.has(command), `${command} is desktop-only but granted on the phone`).toBe(false);
    expect(desktopOnly[command].trim(), `${command} needs a reason`).not.toBe('');
  }
});

it('grants the phone no app command the computer lacks, unless it is named mobile-only', () => {
  const desktop = new Set(commands(desktopRaw));
  const extra = commands(mobileRaw).filter((command) => !desktop.has(command) && !(command in mobileOnly));
  expect(extra, 'add these to desktop capabilities, or to mobileOnly with a reason').toEqual([]);
});

it('names only real phone commands as mobile-only, and never grants them on the computer', () => {
  const desktop = new Set(commands(desktopRaw));
  const mobile = new Set(commands(mobileRaw));
  for (const command of Object.keys(mobileOnly)) {
    expect(mobile.has(command), `${command} is not a phone command`).toBe(true);
    expect(desktop.has(command), `${command} is mobile-only but granted on the computer`).toBe(false);
    expect(mobileOnly[command].trim(), `${command} needs a reason`).not.toBe('');
  }
});

it('lets the phone read how a payment ended, so Activity can move an unknown payment to settled', () => {
  expect(commands(mobileRaw)).toContain('allow-payment-outcome');
});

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
const desktopOnly: Record<string, string> = {};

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

it('lets the phone read how a payment ended, so Activity can move an unknown payment to settled', () => {
  expect(commands(mobileRaw)).toContain('allow-payment-outcome');
});

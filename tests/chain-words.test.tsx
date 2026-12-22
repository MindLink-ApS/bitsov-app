import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter, setShowLegacyRoomsUi } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { boxCause, boxCauseLine } from '../src/control/boxCause';
import { setLanguagePref } from '../src/i18n';
import { appDa, appEn } from '../src/appCopy';
import type { NodeOverview } from '../src/control/types';

// The box says only offline / retrying when it cannot get Bitcoin data: its own network, or
// the public chain source limiting it ("too many requests"). Neither says this Mac is off the
// net; only the Mac itself (navigator.onLine false) does.
let dispose: (() => void) | undefined;
let mount: HTMLElement;
const setOnline = (on: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', { value: on, configurable: true });
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
};
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setOnline(true); setLanguagePref('en'); setShowLegacyRoomsUi(false); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const DA_LINE = 'Din boks kan ikke hente Bitcoin-data lige nu. Den prøver igen af sig selv.';
const DA_MAC = 'Tjek, at din Mac er på nettet.';

describe('the words when the box cannot get Bitcoin data', () => {
  it('say only what is true in both cases, Danish and English', () => {
    expect(appDa.causeOffline).toBe(DA_LINE);
    expect(appEn.causeOffline).toBe('Your box can’t get Bitcoin data right now. It keeps trying by itself.');
    expect(appDa.causeThisDeviceOffline).toBe('Tjek, at din {0} er på nettet.');
    expect(appEn.causeThisDeviceOffline).toBe('Check that this {0} is online.');
    for (const s of [appDa.causeOffline, appEn.causeOffline]) expect(s).not.toMatch(/Mac|på nettet|online|nå Bitcoin-nettet|reach the Bitcoin network/i);
    expect('causeOfflineRemote' in appEn).toBe(false);
  });

  it.each(['offline', 'retrying'])('box state %s: the line, and the Mac only when the Mac says so', (state) => {
    setLanguagePref('da');
    const cause = boxCause({ live: true, ready: true, overview: { money_ready: false, readiness: { state } } as unknown as NodeOverview });
    expect(cause).toBe('offline');
    for (const remote of [false, true]) {
      expect(boxCauseLine(cause, remote)).toBe(DA_LINE);
      expect(boxCauseLine(cause, remote, null, false)).toBe(DA_LINE);
      expect(boxCauseLine(cause, remote, null, true)).toBe(`${DA_LINE} ${DA_MAC}`);
    }
    // No other cause gains the Mac line.
    for (const other of ['stopped', 'starting', 'link', 'catching-up', 'held', 'not-ready'] as const) {
      expect(boxCauseLine(other, false, null, true)).not.toContain(DA_MAC);
    }
  });

  // The device is named as the rest of the app names it, never "Mac" on a phone.
  const onDevice = (userAgent: string, maxTouchPoints = 0) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(maxTouchPoints);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
  };
  it.each([
    ['Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15', 0, 'Tjek, at din Mac er på nettet.', 'Check that this Mac is online.'],
    ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 0, 'Tjek, at din computer er på nettet.', 'Check that this computer is online.'],
    ['Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 0, 'Tjek, at din computer er på nettet.', 'Check that this computer is online.'],
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 5, 'Tjek, at din telefon er på nettet.', 'Check that this phone is online.'],
    ['iPad', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 5, 'Tjek, at din iPad er på nettet.', 'Check that this iPad is online.'],
    ['Android', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile', 5, 'Tjek, at din telefon er på nettet.', 'Check that this phone is online.'],
  ])('this device offline on %s: the line names it as the app does', (_name, ua, touch, da, en) => {
    onDevice(ua, touch);
    setLanguagePref('da');
    expect(boxCauseLine('offline', false, null, true)).toBe(`${DA_LINE} ${da}`);
    setLanguagePref('en');
    expect(boxCauseLine('offline', false, null, true)).toBe(`${appEn.causeOffline} ${en}`);
  });

  it('the way back: ready again, no line at all', () => {
    expect(boxCause({ live: true, ready: true, overview: { money_ready: true, readiness: { state: 'ready' } } as unknown as NodeOverview })).not.toBe('offline');
  });
});

describe('in the app', () => {
  async function start() {
    setShowLegacyRoomsUi(true);
    setLanguagePref('da');
    const source = sampleSource({ firstLiveMs: 1e9 });
    const base = await source.nodeOverview();
    source.nodeOverview = async () => ({ ...base, read_at: Date.now(), money_ready: false, readiness: {
      money_ready: false, state: 'retrying', retry_attempt: 2, retry_after_secs: 30,
      events: [{ sequence: 1, timestamp: Math.floor(Date.now() / 1000) - 60, state: 'retrying', money_ready: false }],
    } } as never);
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect(mount.querySelector('[data-money-notice][data-cause="offline"]')).not.toBeNull());
  }
  const notice = () => mount.querySelector('[data-money-notice]')!.textContent;

  it('a limited box on a Mac that is online: no word about the Mac', async () => {
    setOnline(true);
    await start();
    expect(notice()).toBe(DA_LINE);
  });

  it('this Mac goes offline: the Mac line comes; back online: it goes again', async () => {
    setOnline(true);
    await start();
    setOnline(false);
    await vi.waitFor(() => expect(notice()).toBe(`${DA_LINE} ${DA_MAC}`));
    setOnline(true);
    await vi.waitFor(() => expect(notice()).toBe(DA_LINE));
  });
});

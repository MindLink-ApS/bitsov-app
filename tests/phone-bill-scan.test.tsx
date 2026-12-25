import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';

// The plugin itself: a scan ends only on a code or on its own cancel, which rejects the scan with "cancelled".
const scanner = vi.hoisted(() => {
  const s = {
    end: null as null | { read: (text: string) => void; fail: (why: unknown) => void },
    checkPermissions: vi.fn(async () => 'granted'), requestPermissions: vi.fn(async () => 'granted'),
    scan: vi.fn((_: unknown) => new Promise<{ content: string }>((res, rej) => { s.end = { read: (content) => res({ content }), fail: rej }; })),
    cancel: vi.fn(async () => { s.end?.fail('cancelled'); s.end = null; }),
  };
  return s;
});
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' }, checkPermissions: scanner.checkPermissions, requestPermissions: scanner.requestPermissions, scan: scanner.scan, cancel: scanner.cancel }));

import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { resetActivityLog } from '../src/control/wallet';
import { setLanguagePref } from '../src/i18n';

let dispose: (() => void) | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 160; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); resetActivityLog(); setLanguagePref('en'); scanner.end = null; vi.clearAllMocks(); });
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; delete document.documentElement.dataset.scanThrough; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function scanning() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network: 'signet', node_id: SAMPLE_OWN_ID, money_ready: true });
  source.wallet = async () => ({ ...base, lightning_spendable_sats: 12_345 });
  source.messages = async () => [];
  source.invoiceAmount = async (bolt11) => ({ bolt11, amount_msat: 500_000, payee: '02' + 'ab'.repeat(32), description: null, expires_at_ms: Date.now() + 3_600_000, network: 'signet', payment_hash: 'ab'.repeat(32) });
  dispose = render(() => <ControlCenter source={source} active ready live phone remote localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  $('[data-wallet-go="send"]')!.click(); await settle();
  $('[data-send-scan]')!.click(); await settle();
}
const out = () => $<HTMLButtonElement>('[data-scan-cancel]');

it('Scan a code has a way out in sight: the camera shows under the page, and Cancel stops it without a fault', async () => {
  await scanning();
  expect(scanner.scan).toHaveBeenCalledWith({ cameraDirection: 'back', windowed: true, formats: ['QR_CODE'] });
  expect(out()!.textContent).toBe('Cancel');
  expect(document.documentElement.dataset.scanThrough, 'the page lets the camera through').toBe('');
  out()!.click(); await settle();
  expect(scanner.cancel).toHaveBeenCalledTimes(1);
  expect(out()).toBeNull();
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
  expect($('[data-send-scan-error]'), 'calling it off is no fault').toBeNull();
  expect($('[data-wallet-send]'), 'still on the send page').not.toBeNull();
});

it('the page lets the camera through only while scanning, and keeps only the way out in sight', () => {
  const css = readFileSync('src/styles.css', 'utf8');
  expect(css).toMatch(/html\[data-scan-through\],\s*html\[data-scan-through\] body\s*\{[^}]*background:\s*transparent\s*!important/);
  expect(css).toMatch(/html\[data-scan-through\] body\s*\{[^}]*visibility:\s*hidden/);
  expect(/\.scan-through\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/visibility:\s*visible/);
});

it('a code that is read ends the scan and is taken as the bill', async () => {
  await scanning();
  scanner.end!.read('lnbc5u1bill'); await settle();
  expect(out()).toBeNull();
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
  expect($<HTMLTextAreaElement>('[data-send-to]')!.value).toBe('lnbc5u1bill');
  expect(scanner.cancel).not.toHaveBeenCalled();
});

it('a scan that fails for another reason still says so', async () => {
  await scanning();
  scanner.end!.fail(new Error('NSCameraError 12')); await settle();
  expect($('[data-send-scan-error]')!.textContent).toBe('The code could not be read. Try again.');
  expect(out()).toBeNull();
});

it('Back while scanning stops the camera and stays on the page', async () => {
  await scanning();
  $('[data-ios-back="wallet"]')!.click(); await settle();
  expect(scanner.cancel).toHaveBeenCalledTimes(1);
  expect($('[data-wallet-send]')).not.toBeNull();
  expect(out()).toBeNull();
});

it('the camera is stopped when the app goes to the back, and when the page is left', async () => {
  await scanning();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange')); await settle();
  expect(scanner.cancel).toHaveBeenCalledTimes(1);
  expect(out()).toBeNull();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  $('[data-send-scan]')!.click(); await settle();
  expect(out()).not.toBeNull();
  dispose!(); dispose = undefined; await settle();
  expect(scanner.cancel).toHaveBeenCalledTimes(2);
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
});

it('a camera that was refused is said as that, with the way to turn it on, and no see-through page', async () => {
  scanner.checkPermissions.mockResolvedValueOnce('denied');
  scanner.requestPermissions.mockResolvedValueOnce('denied');
  await scanning();
  expect($('[data-send-scan-error]'), 'not "could not be read"').toBeNull();
  expect($('[data-send-camera-off]')!.textContent).toBe('The camera is off for BitSov.');
  expect($('[data-send-camera-settings]')!.textContent).toBe('Open Settings');
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
  expect(out()).toBeNull();
});

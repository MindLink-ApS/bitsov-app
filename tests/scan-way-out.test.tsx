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

import { cancelScan, endScan, scanCancelled, scanPairingLink } from '../src/pairingScanner';
import { PairAnotherNode } from '../src/onboarding/PairAnotherNode';
import { setLanguagePref } from '../src/i18n';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
let dispose: (() => void) | undefined;
beforeEach(() => { setLanguagePref('en'); scanner.end = null; vi.clearAllMocks(); });
afterEach(() => { dispose?.(); dispose = undefined; endScan(); document.body.innerHTML = ''; delete document.documentElement.dataset.scanThrough; vi.useRealTimers(); vi.restoreAllMocks(); });

it('a pairing scan has its way out in sight too: the camera under the page, Cancel over it', async () => {
  const scanned = scanPairingLink().catch((e: unknown) => e);
  await settle();
  expect(scanner.scan).toHaveBeenCalledWith({ cameraDirection: 'back', windowed: true, formats: ['QR_CODE'] });
  expect(document.documentElement.dataset.scanThrough, 'the page lets the camera through').toBe('');
  expect($('[data-scan-cancel]')!.textContent).toBe('Cancel');
  expect(document.activeElement).toBe($('[data-scan-cancel]'));
  $('[data-scan-cancel]')!.click(); await settle();
  expect(scanner.cancel).toHaveBeenCalled();
  expect(scanCancelled(await scanned), 'called off, not a fault').toBe(true);
  expect($('[data-scan-cancel]')).toBeNull();
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
});

it('a pairing scan stops when the app goes to the back', async () => {
  const scanned = scanPairingLink().catch((e: unknown) => e);
  await settle();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange')); await settle();
  expect(scanner.cancel).toHaveBeenCalled();
  expect(scanCancelled(await scanned)).toBe(true);
  expect($('[data-scan-cancel]')).toBeNull();
});

it('a Cancel during the camera question ends the scan before the camera opens', async () => {
  let answer: (v: string) => void = () => {};
  scanner.checkPermissions.mockImplementationOnce(() => new Promise<string>((res) => { answer = res; }));
  const scanned = scanPairingLink().catch((e: unknown) => e);
  await settle();
  expect($('[data-scan-cancel]'), 'nothing is see-through before the camera may open').toBeNull();
  void cancelScan();
  answer('granted'); await settle();
  expect(scanner.scan, 'the camera never opens').not.toHaveBeenCalled();
  expect(scanCancelled(await scanned)).toBe(true);
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
});

it('a Cancel while the camera is still starting is sent once more a moment later, and never ends a newer scan', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
  const first = scanPairingLink().catch((e: unknown) => e);
  await settle();
  $('[data-scan-cancel]')!.click(); await settle();
  expect(scanCancelled(await first)).toBe(true);
  expect(scanner.cancel).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2000); await settle();
  expect(scanner.cancel, 'a camera that came up after the first cancel is stopped too').toHaveBeenCalledTimes(2);

  // A Cancel, then a new scan within the moment: the late cancel is not sent.
  const second = scanPairingLink().catch((e: unknown) => e);
  await settle();
  $('[data-scan-cancel]')!.click(); await settle();
  await second;
  const third = scanPairingLink().catch((e: unknown) => e);
  await settle();
  const sent = scanner.cancel.mock.calls.length;
  vi.advanceTimersByTime(2000); await settle();
  expect(scanner.cancel.mock.calls.length, 'the newer scan keeps running').toBe(sent);
  expect($('[data-scan-cancel]')).not.toBeNull();
  scanner.end!.read('x'); await third;
});

it('a camera that was refused draws no see-through page and says why', async () => {
  scanner.checkPermissions.mockResolvedValueOnce('denied');
  scanner.requestPermissions.mockResolvedValueOnce('denied');
  await expect(scanPairingLink()).rejects.toMatchObject({ kind: 'camera' });
  expect(document.documentElement.dataset.scanThrough).toBeUndefined();
  expect($('[data-scan-cancel]')).toBeNull();
});

it('a pairing scan that is called off in the box-change page is no fault', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <PairAnotherNode currentNodeId={() => 'aa'.repeat(32)} currentHostedBy={() => null}
    onPreview={async () => ({ endpoint: 'x', node_id_fingerprint: 'y' })} onReplace={async () => ({ endpoint: 'x', node_id_fingerprint: 'y', restart_required: false })}
    onScan={scanPairingLink} mobile phone />, mount);
  mount.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await settle();
  mount.querySelector<HTMLButtonElement>('[data-scan-pairing-qr]')!.click(); await settle();
  $('[data-scan-cancel]')!.click(); await settle();
  expect(mount.textContent).not.toContain('Scanning did not complete');
});

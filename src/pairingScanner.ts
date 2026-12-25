import { normalizePairingLink } from './onboarding/pairing';
import { t } from './i18n';
import { appPlatform } from './platform';
import {
  cancel,
  checkPermissions,
  Format,
  requestPermissions,
  scan,
} from '@tauri-apps/plugin-barcode-scanner';

/** Native barcode scanner is registered on both mobile targets. */
export function mobileQrScannerAvailable(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0,
): boolean {
  return ['android', 'ios'].includes(appPlatform(userAgent, maxTouchPoints));
}

/** Which scan is the newest, whether a cancel was asked for it, and when it reached the camera. */
let turn = 0, asked = false, running = false, startedAt = 0;
/** A cancel this soon after the camera was asked for may land before it is up; it is sent once more after this long. */
const STARTING_MS = 1500;

/**
 * The way out of a scan. The camera shows under the page, so the page lets it through and keeps one thing in sight:
 * Cancel. The scanner draws no button of its own and ends only on a code or on its cancel. Returns its removal.
 */
function wayOut(): () => void {
  const root = document.documentElement, before = document.activeElement as HTMLElement | null;
  root.dataset.scanThrough = '';
  const layer = document.createElement('div');
  layer.className = 'scan-through'; layer.setAttribute('role', 'dialog'); layer.setAttribute('aria-label', t('sendScanBill')); layer.dataset.sendScanning = '';
  const say = document.createElement('p'); say.textContent = t('sendScanHold');
  const out = document.createElement('button'); out.type = 'button'; out.dataset.scanCancel = ''; out.textContent = t('uiCancel');
  out.addEventListener('click', () => void cancelScan());
  layer.append(say, out);
  document.body.appendChild(layer);
  out.focus();
  // The app goes to the back: the camera does not stay on behind it.
  const hidden = () => { if (document.visibilityState === 'hidden') void cancelScan(); };
  document.addEventListener('visibilitychange', hidden);
  return () => {
    document.removeEventListener('visibilitychange', hidden);
    layer.remove(); delete root.dataset.scanThrough;
    if (before?.isConnected) before.focus();
  };
}

/** The text of the one QR code the camera is held up to; what it means is for the caller to read. Every scan has its way out in sight ({@link wayOut}). */
export async function scanCode(what: string): Promise<string> {
  const mine = ++turn;
  asked = false; running = true;
  let close: (() => void) | null = null;
  try {
    let permission = await checkPermissions();
    if (permission !== 'granted' && !asked && mine === turn) permission = await requestPermissions();
    // Cancel came while the camera was asked about: it does not open after it.
    if (asked || mine !== turn) throw new Error('cancelled');
    if (permission !== 'granted') {
      throw Object.assign(new Error('Camera access is required to scan ' + what), { kind: 'camera' });
    }
    // Only now may the camera show: the page lets it through once it can.
    close = wayOut();
    startedAt = Date.now();
    const result = await scan({
      cameraDirection: 'back',
      windowed: true,
      formats: [Format.QRCode],
    });
    const text = result.content.trim();
    if (!text) throw new Error('The scanned QR code was empty.');
    return text;
  } finally {
    close?.();
    if (mine === turn) running = false;
  }
}

export const scanPairingLink = async (): Promise<string> => normalizePairingLink(await scanCode('a pairing QR code.'));

/**
 * Ends a scan that is under way: its own call then fails with the scanner's word for that. A cancel asked while the
 * camera is still starting may come before it is up (it would then run on, unseen): it is sent once more a moment
 * later, unless another scan has begun since.
 */
export const cancelScan = async (): Promise<void> => {
  asked = true;
  const mine = turn, starting = running && Date.now() - startedAt < STARTING_MS;
  if (starting) setTimeout(() => { if (mine === turn && !running) void cancel().catch(() => {}); }, STARTING_MS);
  await cancel();
};
export const cancelPairingScan = cancelScan;
/** Ends this app's scan if one is under way, and does nothing otherwise: for a page that is left. */
export const endScan = () => { if (running) void cancelScan().catch(() => {}); };
/** A scan that was called off (the scanner's "cancelled"): not a fault. */
export const scanCancelled = (e: unknown): boolean => /^cancell?ed$/i.test((typeof e === 'string' ? e : (e as { message?: unknown } | null)?.message ?? '').toString().trim());

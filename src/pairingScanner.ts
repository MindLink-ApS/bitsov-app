import { normalizePairingLink } from './onboarding/pairing';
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

/**
 * The text of the one QR code the camera is held up to; what it means is for the caller to read.
 * `under`: the camera shows under the page instead of over it. The page must then let it through and keep its
 * own way out in sight ({@link cancelScan}): the scanner draws none, and over the page it would cover every button.
 */
export async function scanCode(what: string, under = false): Promise<string> {
  let permission = await checkPermissions();
  if (permission !== 'granted') permission = await requestPermissions();
  if (permission !== 'granted') {
    throw Object.assign(new Error('Camera access is required to scan ' + what), { kind: 'camera' });
  }
  const result = await scan({
    cameraDirection: 'back',
    windowed: under,
    formats: [Format.QRCode],
  });
  const text = result.content.trim();
  if (!text) throw new Error('The scanned QR code was empty.');
  return text;
}

export const scanPairingLink = async (): Promise<string> => normalizePairingLink(await scanCode('a pairing QR code.'));

export const cancelPairingScan = () => cancel();
/** Ends a scan that is under way: its own call then fails with the scanner's word for that. */
export const cancelScan = () => cancel();
/** A scan that was called off (the scanner's "cancelled"): not a fault. */
export const scanCancelled = (e: unknown): boolean => /^cancell?ed$/i.test((typeof e === 'string' ? e : (e as { message?: unknown } | null)?.message ?? '').toString().trim());

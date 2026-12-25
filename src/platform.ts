/**
 * Which platform this app runs on, from the app's own runtime: a Tauri
 * webview (`__TAURI_INTERNALS__`) plus the platform the webview reports. No
 * width or layout guess. iPadOS reports itself as "Macintosh"; touch points
 * tell it apart from a Mac. (A Tauri OS plugin would be the stronger signal;
 * it is not part of this app.)
 */
export type AppPlatform = 'android' | 'ios' | 'desktop';

export function appPlatform(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0,
  tauri = '__TAURI_INTERNALS__' in globalThis,
): AppPlatform {
  if (!tauri) return 'desktop';
  if (/\bAndroid\b/i.test(userAgent)) return 'android';
  if (/\biPhone\b|\biPad\b|\biPod\b/i.test(userAgent)) return 'ios';
  if (/\bMacintosh\b/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  return 'desktop';
}

/**
 * The Mac app keeps running when its window closes: the window hides and the
 * box stays reachable. Windows and Linux quit with their last window.
 */
export function keepsRunningOnClose(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  platform: AppPlatform = appPlatform(),
): boolean {
  return platform === 'desktop' && /\bMacintosh\b/i.test(userAgent);
}

/** Distinguish iPadOS (including its desktop UA) when copy names this device. */
export function isIpad(
  platform: AppPlatform = appPlatform(),
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0,
): boolean {
  return platform === 'ios' && (/\biPad\b/i.test(userAgent) || (/\bMacintosh\b/i.test(userAgent) && maxTouchPoints > 1));
}

/** The device noun for copy, independent of native scanner/approval capabilities. */
export const deviceWord = (platform: AppPlatform = appPlatform()) =>
  platform === 'desktop' ? 'computer' : isIpad(platform) ? 'iPad' : 'phone';

/** A phone or tablet build (Android or iOS): there is no "This Mac" to run a node on. */
export const isMobilePlatform = (platform: AppPlatform = appPlatform()) => platform !== 'desktop';

/** Native desktop capabilities; browser previews keep the reference desktop copy. */
export function isMacOS(
  userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0,
  tauri = '__TAURI_INTERNALS__' in globalThis,
): boolean {
  if (!tauri) return true;
  return /\bMacintosh\b|\bMac OS X\b|\bDarwin\b/i.test(userAgent)
    && !/\biPhone\b|\biPad\b|\biPod\b/i.test(userAgent)
    && appPlatform(userAgent, maxTouchPoints, tauri) === 'desktop';
}

/** Portrait screens of the iPhones with a Home button that still run this app; every other iPhone has Face ID. */
const HOME_BUTTON_SCREENS = ['320x568', '375x667', '414x736'];
/**
 * What Apple calls the unlock on this iPhone, read from its screen (no plugin reports the sensor).
 * An iPad comes with either ('either'), so its words name neither brand. Null on Android and on a computer.
 */
export function appleBiometry(
  platform: AppPlatform = appPlatform(),
  size: { width: number; height: number } | undefined = typeof screen === 'undefined' ? undefined : screen,
): 'Face ID' | 'Touch ID' | 'either' | null {
  if (platform !== 'ios') return null;
  if (isIpad(platform)) return 'either';
  const sides = size ? [size.width, size.height].sort((a, b) => a - b).join('x') : '';
  return HOME_BUTTON_SCREENS.includes(sides) ? 'Touch ID' : 'Face ID';
}

/**
 * The words for this device and its biometric, per platform: a Mac keeps
 * Touch ID and "this Mac"; phones use biometrics (the available sensor varies).
 */
export type DeviceWords = {
  /** "this {device}". */
  device: 'Mac' | 'iPhone' | 'iPad' | 'phone';
  /** What unlocks or approves here, as a noun: "unlock with {biometric}". */
  biometric: string;
  /** "Try again when {available} available." */
  available: string;
  /** The unlock button. */
  unlockButton: string;
};

export function deviceWords(platform: AppPlatform = appPlatform()): DeviceWords {
  switch (platform) {
    case 'ios': return { device: isIpad(platform) ? 'iPad' : 'iPhone', biometric: 'biometrics', available: 'biometrics are', unlockButton: 'Unlock with biometrics' };
    case 'android': return { device: 'phone', biometric: 'biometrics', available: 'biometrics are', unlockButton: 'Unlock with biometrics' };
    default: return { device: 'Mac', biometric: 'Touch ID', available: 'Touch ID is', unlockButton: 'Unlock with Touch ID' };
  }
}

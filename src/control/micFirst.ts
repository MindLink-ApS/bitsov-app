import { isMacOS } from '../platform';

/**
 * The first time BitSov uses the microphone, macOS asks the owner itself. The
 * Ring confirm says so in one line just before that question comes, and only
 * until the app has once asked for the microphone on this Mac.
 */
const KEY = 'bitsov.micAsked';

export function micAskedBefore(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return true; }
}

/** Called right before the app asks for the microphone. */
export function markMicAsked(): void {
  try { localStorage.setItem(KEY, '1'); } catch { /* the line shows again next time */ }
}

export const micLineFirst = (): boolean => isMacOS() && !micAskedBefore();

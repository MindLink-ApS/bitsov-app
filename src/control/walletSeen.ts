/**
 * The last figure this device read of what a box's owner can use, for the day the box does not answer.
 *
 * Kept in this app's own storage, per box: whole sats and when they were read, nothing else. Shown only with
 * that time, never as what can be used now, and nothing decides by it. Removing a box deletes that box's.
 */
const KEY = 'bitsov.wallet-seen.v1.';
/** The box whose figure was read last. A device has one box at a time, and a box that is left takes this with it. */
const LAST = 'bitsov.wallet-seen.last.v1';
export type WalletSeen = { sats: number; at: number };
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const name = (box: string | null | undefined) => { const id = (box ?? '').trim().toLowerCase(); return id ? KEY + id : null; };

export function rememberSeen(box: string | null | undefined, seen: WalletSeen): void {
  const key = name(box);
  if (!key || !whole(seen.sats) || !whole(seen.at)) return;
  try { localStorage.setItem(key, JSON.stringify([seen.sats, seen.at])); localStorage.setItem(LAST, key.slice(KEY.length)); } catch { /* nothing kept: nothing is shown later */ }
}
export function lastSeen(box: string | null | undefined): WalletSeen | null {
  const key = name(box);
  if (!key) return null;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(kept) && whole(kept[0]) && whole(kept[1]) ? { sats: kept[0], at: kept[1] } : null;
  } catch { return null; }
}
/** The boxes this device keeps a last figure for. */
export const seenBoxes = (): string[] => { try { return Object.keys(localStorage).flatMap((key) => (key.startsWith(KEY) ? [key.slice(KEY.length)] : [])); } catch { return []; } };
/** Without a box, every box's figure goes. */
export function forgetSeen(box?: string | null): void {
  const key = name(box);
  if (key) { try { localStorage.removeItem(key); if (localStorage.getItem(LAST) === key.slice(KEY.length)) localStorage.removeItem(LAST); } catch { /* nothing to delete */ } return; }
  try { localStorage.removeItem(LAST); for (const key of Object.keys(localStorage)) if (key.startsWith(KEY)) localStorage.removeItem(key); } catch { /* nothing to delete */ }
}
/**
 * For a start where the box is away and has not yet said who it is: the figure of the box this device last
 * read one from. Null when that was never noted, or when that box was left since.
 */
export function lastSeenHere(): WalletSeen | null {
  return lastSeen(lastSeenBox());
}
/** The box this device last read a figure from, while that figure is kept. */
export function lastSeenBox(): string | null {
  try { const id = localStorage.getItem(LAST); return id && localStorage.getItem(KEY + id) !== null ? id : null; } catch { return null; }
}

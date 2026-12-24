/**
 * A box that is locked watches nothing, and a box that is off answers nothing: neither can warn
 * its owner. So the app counts itself, on this device and per box: since when the box has been
 * locked (what the box says in its lock status, and when this app first saw it locked), and
 * when the box last answered. After a day of either, the page says so in plain words.
 */

/** How long a box may be locked, or silent, before it is said in so many words. */
export const BOX_DAY_MS = 24 * 60 * 60 * 1000;
/** The last answer is written down at most this often. */
const WRITE_EVERY_MS = 60 * 1000;

const id = (box: string | null | undefined) => (box ?? '').trim().toLowerCase();
const answeredKey = (box: string) => `bitsov.box-answered.${box}`;
const lockedKey = (box: string) => `bitsov.box-locked-seen.${box}`;
// Kept for this run where storage is off: the count then starts over with the app.
const memory = new Map<string, number>();

function read(key: string): number | null {
  let kept: string | null = null;
  try { kept = localStorage.getItem(key); } catch { /* this run's memory below */ }
  const ms = kept === null ? memory.get(key) : Number(kept);
  return typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}
function write(key: string, ms: number): void {
  memory.set(key, ms);
  try { localStorage.setItem(key, String(ms)); } catch { /* this run still knows */ }
}
function forget(key: string): void {
  memory.delete(key);
  try { localStorage.removeItem(key); } catch { /* nothing kept */ }
}

/** The box answered this app now. */
export function noteBoxAnswered(box: string | null | undefined, now = Date.now()): void {
  const b = id(box);
  if (!b) return;
  const last = read(answeredKey(b));
  if (last === null || now - last >= WRITE_EVERY_MS || now < last) write(answeredKey(b), now);
}

/** When this box last answered this app (unix ms); null when it never did on this device. */
export function boxLastAnswered(box: string | null | undefined): number | null {
  const b = id(box);
  return b ? read(answeredKey(b)) : null;
}

/** The box is locked now: the first sight of it is kept until it is unlocked again. */
export function noteBoxLocked(box: string | null | undefined, now = Date.now()): void {
  const b = id(box);
  if (b && read(lockedKey(b)) === null) write(lockedKey(b), now);
}

/** The box answers unlocked: a later lock is counted from its own start. */
export function noteBoxUnlocked(box: string | null | undefined): void {
  const b = id(box);
  if (b) forget(lockedKey(b));
}

/**
 * Since when the box has been locked (unix ms): the earlier of what the box says (`saidSecs`,
 * its lock status, on its own clock) and this app's first sight of it locked. A box that started
 * again while locked says the later start, and one that says nothing is counted from the first
 * sight alone. Null when neither is known.
 */
export function boxLockedSince(box: string | null | undefined, saidSecs: number | null | undefined): number | null {
  const b = id(box);
  const seen = b ? read(lockedKey(b)) : null;
  const said = typeof saidSecs === 'number' && Number.isSafeInteger(saidSecs) && saidSecs > 0 ? saidSecs * 1000 : null;
  if (seen === null) return said;
  return said === null ? seen : Math.min(seen, said);
}

/** A day or more has passed since `sinceMs`. Unknown is never a day. */
export const aDayOrMore = (sinceMs: number | null | undefined, now = Date.now()): boolean =>
  typeof sinceMs === 'number' && sinceMs > 0 && now - sinceMs >= BOX_DAY_MS;

/** Test seam. */
export function resetBoxWatchForTests(): void { memory.clear(); }

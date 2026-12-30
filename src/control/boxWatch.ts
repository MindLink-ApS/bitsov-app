/**
 * A box that is locked watches nothing, and a box that is off answers nothing: neither can warn
 * its owner. So the app counts itself, on this device and per box: since when the box has been
 * locked (what the box says in its lock status, and when this app first saw it locked), and
 * when the box last answered. After a day of either, the page says so in plain words.
 *
 * "Answered" is only what the host saw the box itself answer. That the host still calls the box
 * ready is no answer: a computer that slept says so about a box that went off in the night.
 */

/** How long a box may be locked, or silent, before it is said in so many words. */
export const BOX_DAY_MS = 24 * 60 * 60 * 1000;
/** How long this run must itself have asked the box in vain before a silent day is said. */
export const ASKED_IN_VAIN_MS = 60 * 1000;
/** The most that the time between two reads adds to that: a computer that slept was not asking. */
export const ASK_STEP_MS = 5 * 1000;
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

/** The box itself answered at `now`: the time the host gives for it, never the moment a status was read. */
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
  if (!b) return;
  const seen = read(lockedKey(b));
  // A first sight that lies ahead of now was written under a wrong clock: a day would never be reached from it.
  if (seen === null || seen > now) write(lockedKey(b), now);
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

/**
 * One more status read came back: how long this run has now asked the box in vain without a
 * break (ms); null while the box answers. Counted only while the app was awake and able to ask:
 * the time between two reads adds at most `ASK_STEP_MS`, so the hours a computer slept are not
 * "asked", and while this device says it is off the net nothing is counted at all.
 */
export function askedInVain(prev: number | null, notAnswering: boolean, deviceOffline: boolean, sinceLastRead: number): number | null {
  if (!notAnswering) return null;
  if (deviceOffline || prev === null) return 0;
  return prev + Math.min(Math.max(sinceLastRead, 0), ASK_STEP_MS);
}

/**
 * Since when a box that does not answer may be called silent for a day (unix ms); null: not said.
 * Three things must hold. The box itself last answered a day or more ago (`answered`). This
 * device does not say that it is off the net: then it is the device that cannot ask, and the box
 * is not blamed. And this run has itself asked in vain for a while (`askedMs`, see
 * `askedInVain`): one dial that fails right after a start, or after the computer woke, says
 * nothing about the days the app was closed or asleep.
 */
export function boxSilentSince(answered: number | null | undefined, askedMs: number | null | undefined, deviceOffline: boolean, now = Date.now()): number | null {
  if (deviceOffline || typeof askedMs !== 'number' || askedMs < ASKED_IN_VAIN_MS) return null;
  return aDayOrMore(answered, now) ? answered! : null;
}

/** Test seam. */
export function resetBoxWatchForTests(): void { memory.clear(); }

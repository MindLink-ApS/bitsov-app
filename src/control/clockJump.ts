/**
 * What a closed lid does to this page: nothing runs, and on waking the wall clock has moved on
 * while a timer still has the rest of its time to wait. There is no wake signal to listen to, so
 * whatever must be true by the clock is looked at again, soon after the page runs.
 */

/**
 * How long the clock moved past what was waited for, between two looks `every` ms apart; 0 when it
 * did not (a late timer, a clock set back). `atLeast` is what counts: a hidden page may be woken
 * only once a minute, which is no sleep.
 */
export function clockJump(last: number, now: number, every: number, atLeast = 10_000): number {
  const gone = now - last - every;
  return gone >= atLeast ? gone : 0;
}

/** How soon after a wake a look comes by itself, when nothing else says the page runs again. */
export const CLOCK_LOOK_MS = 5_000;

/** Calls `look` every few seconds, and at once when the page is shown or gets the focus. Returns the stop. */
export function lookAtClock(look: () => void): () => void {
  const timer = setInterval(look, CLOCK_LOOK_MS);
  const targets: [EventTarget, string][] = [[window, 'focus'], [window, 'pageshow'], [document, 'visibilitychange']];
  for (const [target, name] of targets) target.addEventListener(name, look);
  return () => {
    clearInterval(timer);
    for (const [target, name] of targets) target.removeEventListener(name, look);
  };
}

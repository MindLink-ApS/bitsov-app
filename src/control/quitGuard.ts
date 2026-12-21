import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';

/** The parts of a Tauri window this guard uses (getCurrentWindow() on desktop). */
export type ClosableWindow = {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
  destroy(): Promise<void>;
};

/** Where closing the window hides it and the box runs on (the Mac). */
export type KeepRunning = {
  /** Hide the window; the host keeps the box running and shows its menu-bar item. */
  hide: () => Promise<void>;
  /** End the call the way End does: the contact is told, minutes stop, mic and media close. */
  endCall: () => Promise<void>;
};

/**
 * Closing the window during a call asks first: "You are in a call with X. …".
 * This guard is the one place that decides what a close does.
 *
 * Without `keep` (Windows, Linux): display only. Confirming closes the window
 * exactly as an unguarded close does, and staying changes nothing. The listener
 * exists only while a call is live, so every other close is untouched.
 *
 * With `keep` (the Mac): the listener is always there, so every close comes
 * here and the host never hides the window by itself. During a call the window
 * stays visible and the question asks; confirming ends the call once, the way
 * End does, and then hides the window (it never quits); staying changes
 * nothing. With no call the window hides at once. A page that does not answer
 * hides nothing: the close was already held open for it.
 */
export function createCallQuitGuard(
  inCallWith: () => string | null,
  win: () => ClosableWindow | null,
  keep: () => KeepRunning | null = () => null,
) {
  const [asking, setAsking] = createSignal<string | null>(null);
  const live = createMemo(() => inCallWith() !== null);
  const keeping = createMemo(() => keep() !== null);
  let ending = false;
  const hide = () => { void keep()?.hide().catch(() => { /* The window stays; nothing else changes. */ }); };
  createEffect(() => {
    if (!live()) setAsking(null);
    if (!live() && !keeping()) return;
    let w: ClosableWindow | null;
    try { w = win(); } catch { return; /* No window API here: nothing to guard. */ }
    if (!w || typeof w.onCloseRequested !== 'function') return; /* No close events here: nothing to guard. */
    let unlisten: (() => void) | null = null;
    let disposed = false;
    w.onCloseRequested((event) => {
      const name = inCallWith();
      if (name === null && keep() === null) return;
      event.preventDefault();
      if (name !== null) { setAsking(name); return; }
      hide();
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => { /* No window API: nothing to guard. */ });
    onCleanup(() => { disposed = true; unlisten?.(); });
  });
  return {
    asking,
    stay: () => setAsking(null),
    quit: () => {
      setAsking(null);
      const k = keep();
      if (k) {
        if (ending) return;
        ending = true;
        void k.endCall().catch(() => { /* End reports on the call card. */ })
          .then(() => k.hide())
          .catch(() => { /* The window stays; nothing else changes. */ })
          .finally(() => { ending = false; });
        return;
      }
      try { void win()?.destroy().catch(() => { /* The window is already gone. */ }); } catch { /* No window API. */ }
    },
  };
}

import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { CallView } from './call';

/** The parts of a Tauri window this guard uses (getCurrentWindow() on desktop). */
export type ClosableWindow = {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
  destroy(): Promise<void>;
};

/** Where closing the window hides it and the box runs on (the Mac). */
export type KeepRunning = {
  /** Hide the window; the host keeps the box running and shows its menu-bar item. */
  hide: () => Promise<void>;
  /**
   * End whatever call there is the way End does (the contact is told, minutes stop, mic and media
   * close), and with no call: silence what rings and cancel an answer or ring still being set up.
   */
  endCall: () => Promise<void>;
};

/** Which call a close asks about where the window hides: the one on the card, else one still ringing beside it. */
export function callToEndOnHide(view: CallView, waiting: CallView[]): CallView | null {
  return onCard(view) ? view : stillRinging(waiting)[0] ?? null;
}
const onCard = (view: CallView) => !!view.peer && (view.state === 'ringing' || view.state === 'connecting' || view.state === 'live' || view.state === 'reconnecting');
const stillRinging = (waiting: CallView[]) => waiting.filter((v) => v.phase === 'incoming' && !v.silenced && !!v.peer);

/** The calls still ringing beside the one the question names: nobody turned them down, so hiding the window makes them missed calls. `meeting`: the question names a meeting. */
export function missedOnHide(view: CallView, waiting: CallView[], meeting = false): CallView[] {
  return meeting || onCard(view) ? stillRinging(waiting) : stillRinging(waiting).slice(1);
}

/** The call a question is about: `key` tells it from every other call, `name` is who it is with. */
export type NamedCall = { key: string; name: string };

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
 * nothing. With no call nothing is asked, but "no call" can still hold a Ring
 * waiting for its approval: that is cancelled before the window hides, so no
 * microphone opens and nothing is paid behind it. A page that does not answer
 * hides nothing: the close was already held open for it.
 *
 * The question is about the one call it names. When that call ends by itself the
 * question goes, also while another one still waits: a yes meant for the first
 * never ends the second, and closing again asks about that one.
 */
export function createCallQuitGuard(
  inCallWith: () => NamedCall | null,
  win: () => ClosableWindow | null,
  keep: () => KeepRunning | null = () => null,
) {
  const [askedAbout, setAskedAbout] = createSignal<string | null>(null);
  /** The call the last question named, kept for a press that comes just as it goes. */
  let named: string | null = null;
  const live = createMemo(() => inCallWith() !== null);
  const keeping = createMemo(() => keep() !== null);
  let ending = false;
  /** The one way to the hidden window: whatever call or setup there is ends first. */
  const endAndHide = (k: KeepRunning) => {
    if (ending) return;
    ending = true;
    void k.endCall().catch(() => { /* End reports on the call card. */ })
      .then(() => k.hide())
      .catch(() => { /* The window stays; nothing else changes. */ })
      .finally(() => { ending = false; });
  };
  createEffect(() => { const about = askedAbout(); if (about !== null && inCallWith()?.key !== about) setAskedAbout(null); });
  // Where the window hides, one listener lives as long as the page: a new one is only there once its
  // promise resolves, and a close in between would destroy the window. So calls never replace it; the
  // handler reads what is on at that moment. Elsewhere it is there during a call only.
  const listening = createMemo(() => keeping() || live());
  createEffect(() => {
    if (!listening()) return;
    let w: ClosableWindow | null;
    try { w = untrack(win); } catch { return; /* No window API here: nothing to guard. */ }
    if (!w || typeof w.onCloseRequested !== 'function') return; /* No close events here: nothing to guard. */
    let unlisten: (() => void) | null = null;
    let disposed = false;
    w.onCloseRequested((event) => untrack(() => {
      const call = inCallWith();
      const k = keep();
      if (call === null && k === null) return;
      event.preventDefault();
      if (call !== null) { named = call.key; setAskedAbout(call.key); return; }
      if (k) endAndHide(k);
    })).then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => { /* No window API: nothing to guard. */ });
    onCleanup(() => { disposed = true; unlisten?.(); });
  });
  return {
    /** The name in the open question, or null. */
    asking: () => (askedAbout() === null ? null : inCallWith()?.name ?? null),
    stay: () => setAskedAbout(null),
    quit: () => {
      setAskedAbout(null);
      const now = inCallWith();
      if (now !== null && now.key !== named) return;
      const k = keep();
      if (k) { endAndHide(k); return; }
      try { void win()?.destroy().catch(() => { /* The window is already gone. */ }); } catch { /* No window API. */ }
    },
  };
}

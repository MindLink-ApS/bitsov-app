import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isMobilePlatform } from '../platform';
import { hostSource } from './source';
import type { TypedText } from './typedText';

export { callToEndOnHide, missedOnHide } from './callsOnHide';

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

/** What quitting BitSov would lose besides a call, and how the host asks and is answered. */
export type UnsentQuit = {
  /** Something typed is not sent, in any chat. */
  unsent: () => boolean;
  /** Cmd-Q, the menu's Quit or Quit BitSov was pressed while something was unsent: the host waits for this page. */
  onQuitAsked: (handler: () => void) => Promise<() => void>;
  /** This page heard it; the host no longer quits by itself. */
  heard: () => Promise<void>;
  /** The owner's answer: quit now, box first. */
  quitNow: () => Promise<void>;
};

export const QUIT_ASKED = 'quit-asked';
export const desktopWindow = (): ClosableWindow | null => (isTauri() && !isMobilePlatform() ? getCurrentWindow() : null);
export const unsentQuit = (typed: Pick<TypedText, 'any'>): UnsentQuit => ({
  unsent: () => typed.any(),
  onQuitAsked: (handler) => (isTauri() && !isMobilePlatform() ? getCurrentWindow().listen(QUIT_ASKED, handler) : Promise.resolve(() => {})),
  heard: () => hostSource.quitHold(typed.any()),
  quitNow: () => hostSource.appQuit(true),
});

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
 * With `text`: quitting (Cmd-Q, the menu, Quit BitSov) with a message that is
 * not sent asks too, in the same one question; confirming quits, box first.
 * Closing asks about it only where closing quits: a hidden window loses nothing.
 */
export function createCallQuitGuard(
  inCallWith: () => string | null,
  win: () => ClosableWindow | null,
  keep: () => KeepRunning | null = () => null,
  text?: UnsentQuit,
) {
  const [asked, setAsked] = createSignal<'close' | 'quit' | null>(null);
  const unsent = createMemo(() => text?.unsent() === true);
  const live = createMemo(() => inCallWith() !== null || unsent());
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
  createEffect(() => { if (!live()) setAsked(null); });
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
      const name = inCallWith();
      const k = keep();
      if (name === null && k === null && !unsent()) return;
      event.preventDefault();
      // A question about quitting that is already open stays that question.
      if (asked() === 'quit') return;
      if (name === null && k) { endAndHide(k); return; }
      setAsked('close');
    })).then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => { /* No window API: nothing to guard. */ });
    onCleanup(() => { disposed = true; unlisten?.(); });
  });
  if (text) {
    const quitNow = () => { void text.quitNow().catch(() => { /* The host still has Cmd-Q. */ }); };
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const listening = (() => { try { return text.onQuitAsked(() => {
      if (disposed) return;
      void text.heard().catch(() => {});
      // Sent or cleared in the same moment: nothing is lost, nothing to ask.
      if (!unsent()) { quitNow(); return; }
      setAsked('quit');
    }); } catch { return null; /* No window API here. */ } })();
    void listening?.then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => { /* The host quits by itself. */ });
    onCleanup(() => { disposed = true; unlisten?.(); });
  }
  return {
    /** The open question, or null: the call it is about (if any), whether a message would be lost, and whether yes hides instead of quits. */
    question: () => {
      const how = asked();
      const hides = how === 'close' && keeping();
      return how && { name: inCallWith(), unsent: unsent() && !hides, hides };
    },
    asking: () => (asked() ? inCallWith() : null),
    stay: () => setAsked(null),
    quit: () => {
      const how = asked();
      setAsked(null);
      if (how === 'quit' && text) { void text.quitNow().catch(() => { /* The host still has Cmd-Q. */ }); return; }
      const k = keep();
      if (k) { endAndHide(k); return; }
      try { void win()?.destroy().catch(() => { /* The window is already gone. */ }); } catch { /* No window API. */ }
    },
  };
}

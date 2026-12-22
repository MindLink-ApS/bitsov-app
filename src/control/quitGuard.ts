import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isMobilePlatform } from '../platform';
import { hostSource } from './source';
import type { TypedText } from './typedText';

/** The parts of a Tauri window this guard uses (getCurrentWindow() on desktop). */
export type ClosableWindow = {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
  destroy(): Promise<void>;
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
 * One question before a call or a typed message is lost.
 *
 * Closing the window during a live call, or with a message that is not sent,
 * asks first; confirming closes the window exactly as an unguarded close does.
 * Quitting (Cmd-Q, the menu, Quit BitSov) with a message that is not sent asks
 * the same question; confirming quits, box first. Staying changes nothing. It
 * is one question whatever it is about and however often it is pressed. The
 * listener for a close exists only while there is something to lose, so every
 * other close is untouched.
 */
export function createCallQuitGuard(inCallWith: () => string | null, win: () => ClosableWindow | null, text?: UnsentQuit) {
  const [asked, setAsked] = createSignal<'close' | 'quit' | null>(null);
  const unsent = createMemo(() => text?.unsent() === true);
  const live = createMemo(() => inCallWith() !== null || unsent());
  createEffect(() => {
    if (!live()) { setAsked(null); return; }
    let w: ClosableWindow | null;
    try { w = win(); } catch { return; /* No window API here: nothing to guard. */ }
    if (!w || typeof w.onCloseRequested !== 'function') return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    w.onCloseRequested((event) => {
      if (inCallWith() === null && !unsent()) return;
      event.preventDefault();
      // A question about quitting that is already open stays that question.
      setAsked((how) => how ?? 'close');
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => { /* No window API: nothing to guard. */ });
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
    /** The open question, or null: the call it is about (if any), and whether a message is unsent. */
    question: () => (asked() && { name: inCallWith(), unsent: unsent() }),
    asking: () => (asked() ? inCallWith() : null),
    stay: () => setAsked(null),
    quit: () => {
      const how = asked();
      setAsked(null);
      if (how === 'quit' && text) { void text.quitNow().catch(() => { /* The host still has Cmd-Q. */ }); return; }
      try { void win()?.destroy().catch(() => { /* The window is already gone. */ }); } catch { /* No window API. */ }
    },
  };
}

// One Escape at a time: only the most recently opened dialog, sheet or menu
// closes. Each opener registers while it is open; one window listener calls
// the top entry. Before this, every open layer had its own window listener, so
// Escape in Settings also cancelled a meeting plan underneath it.

type Entry = { close: () => void; sounds?: () => boolean };
const stack: Entry[] = [];

function onKey(e: KeyboardEvent) {
  // A focused dialog that handled Escape itself (e.g. the pairing dialog) wins.
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.close();
}

/**
 * Register `close` as the topmost Escape target; call the returned function when the layer closes.
 * `sounds`: only for the ringing call's card, whose `close` quiets the ringtone. It says whether that ringtone sounds now.
 */
export function onEscape(close: () => void, sounds?: () => boolean): () => void {
  const entry: Entry = { close, sounds };
  if (stack.length === 0 && typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  stack.push(entry);
  return () => {
    const i = stack.lastIndexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    if (stack.length === 0 && typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  };
}

/** How long after a ringtone stopped a press of Escape still belongs to it. */
export const RING_ESCAPE_MS = 1_000;
let ringStoppedAt = Number.NEGATIVE_INFINITY;
/** From the owner of the ringtone: one stopped just now (quieted, answered, or the call is over). */
export function ringtoneStopped() { ringStoppedAt = Date.now(); }

/**
 * For a sheet that holds the focus and answers Escape itself, outside this stack: a ringtone
 * takes the press first, wherever the call's card is in the stack. One that sounds goes quiet.
 * One that stopped within the last second takes the press too, and nothing more happens: a
 * second press of the same hand, or a ring that ended as the finger came down, is not an
 * answer to the sheet. Returns true when the press was the ringtone's (the sheet then stays
 * as it is); false when none sounds or just did. A clock set back counts as no ringtone.
 */
export function escapeQuietsRing(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (!stack[i].sounds?.()) continue;
    stack[i].close();
    ringtoneStopped();
    return true;
  }
  const since = Date.now() - ringStoppedAt;
  return since >= 0 && since < RING_ESCAPE_MS;
}

/** Open layers, for tests. */
export const escapeDepth = () => stack.length;

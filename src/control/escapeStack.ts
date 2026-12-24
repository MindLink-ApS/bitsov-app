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

/**
 * For a sheet that holds the focus and answers Escape itself, outside this stack: a ringtone
 * that sounds takes the press first, wherever the call's card is in the stack. Quiets it and
 * returns true (the sheet then stays as it is); false when no ringtone sounds.
 */
export function escapeQuietsRing(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (!stack[i].sounds?.()) continue;
    stack[i].close();
    return true;
  }
  return false;
}

/** Open layers, for tests. */
export const escapeDepth = () => stack.length;

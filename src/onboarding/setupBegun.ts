/**
 * Whether a set-up on this Mac showed its recovery words and is known not to have used them:
 * the app quit or stopped before they were sent, so they fit nothing (the box held them in
 * memory only). One flag, never a word, a count or an id. Set when the words are shown, and
 * again only on the host's proven `setup_not_committed`. Cleared the moment the words are
 * sent to be confirmed (from there they may be valid), and when the set-up finishes, is
 * cancelled, the box says the phrase is gone, or the line has been shown once.
 */
const KEY = 'bitsov.setupBegun';

export function markSetupBegun(): void {
  try { localStorage.setItem(KEY, '1'); } catch { /* private mode: the line is then not shown */ }
}

export function clearSetupBegun(): void {
  try { localStorage.removeItem(KEY); } catch { /* nothing kept */ }
}

export function setupBegunBefore(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

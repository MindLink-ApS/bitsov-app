/**
 * Whether a set-up on this Mac showed its recovery words and was not finished: the app
 * quit or stopped in between, so those words no longer fit anything (the box held them in
 * memory only). One flag, never a word, a count or an id. Set when the words are shown;
 * cleared when the set-up finishes, is cancelled, or the box says the phrase is gone.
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

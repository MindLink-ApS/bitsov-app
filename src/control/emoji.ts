/**
 * Built-in emoji for the composer. Fixed list, no network fetch.
 */

/** Small set shown in the picker (order is display order). */
export const EMOJIS = [
  '😀', '😂', '🙂', '😍', '🙏', '👍', '👎', '❤️',
  '🔥', '🎉', '✅', '❌', '👀', '💬', '📎', '📸',
  '☕', '🚀', '⚡', '🫂', '😅', '🫡', '🤝', '✨',
] as const;

/** Insert `emoji` into `text` at [start, end), returning the next text and caret. */
export function insertEmoji(text: string, emoji: string, start: number, end: number): { next: string; caret: number } {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return { next: text.slice(0, from) + emoji + text.slice(to), caret: from + emoji.length };
}

/** Most emoji a message may hold and still show large, like other messengers. */
export const BIG_EMOJI_MAX = 3;

// One emoji: a pictograph or flag letter, with only joiners, variation
// selectors, skin tones, keycap marks and tag characters inside it. Plain
// digits, # and * are emoji-capable but are not shown large on their own.
const EMOJI_START = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]️?⃣)/u;
const EMOJI_PART = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}#*0-9‍️⃣\u{E0020}-\u{E007F}]+$/u;

/**
 * How many emoji a message is made of when it is nothing but 1 to
 * BIG_EMOJI_MAX emoji (spaces and line breaks allowed between them); 0 for
 * anything else, including when the platform cannot split text into
 * characters as people see them.
 */
export function bigEmojiCount(text: string | null | undefined): number {
  if (!text) return 0;
  const trimmed = text.replace(/\s+/g, '');
  if (!trimmed || trimmed.length > 64) return 0;
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: 'grapheme' }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (!Seg) return 0;
  let count = 0;
  for (const { segment } of new Seg(undefined, { granularity: 'grapheme' }).segment(trimmed)) {
    if (!EMOJI_START.test(segment) || !EMOJI_PART.test(segment)) return 0;
    count += 1;
    if (count > BIG_EMOJI_MAX) return 0;
  }
  return count;
}

/** How many recently picked emoji the picker shows first. */
export const RECENT_MAX = 8;
/** Kept only in this device's storage: never synced, sent or counted anywhere. */
const RECENT_KEY = 'bitsov.emoji.recent';

/** The recent list after picking `emoji`: it moves to the front, once, at most RECENT_MAX. */
export function nextRecent(list: readonly string[], emoji: string): string[] {
  return [emoji, ...list.filter((e) => e !== emoji)].slice(0, RECENT_MAX);
}

/** Recently picked emoji on this device; only ones the picker offers, so stored junk never shows. */
export function loadRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    const offered = new Set<string>(EMOJIS);
    return Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string' && offered.has(e)).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

export function saveRecent(list: readonly string[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* storage off: recents stay for this session only */ }
}

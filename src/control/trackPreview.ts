/**
 * The chat list row's second line: the newest text message in a thread, as
 * other messengers show it. Text only: files, calls and payments are not
 * summarized here, and no amount is ever shown in the list.
 */
export type PreviewMessage = { kind: number; plaintext: string | null; timestamp: number };

/** Longest preview kept; the row ellipsizes what does not fit anyway. */
const PREVIEW_MAX = 80;

export function lastLine(
  messages: readonly PreviewMessage[] | undefined,
  isFile: (plaintext: string) => boolean,
): { text: string; at: number } | null {
  let best: PreviewMessage | null = null;
  for (const m of messages ?? []) {
    if (m.kind !== 0 || !m.plaintext?.trim() || isFile(m.plaintext)) continue;
    if (!best || m.timestamp >= best.timestamp) best = m;
  }
  if (!best) return null;
  const text = (best.plaintext ?? "").replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return { text: chars.length > PREVIEW_MAX ? `${chars.slice(0, PREVIEW_MAX).join('')}…` : text, at: best.timestamp };
}

/** One or two letters for the row's round avatar, from the shown name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const first = (w: string) => Array.from(w)[0] ?? '';
  const pair = words.length > 1 ? first(words[0]) + first(words[1]) : Array.from(words[0]).slice(0, 2).join('');
  return pair.toLocaleUpperCase();
}

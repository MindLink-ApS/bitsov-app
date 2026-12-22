/**
 * A mark on a text the person may be shown: made by the app (its own copy filled in,
 * a host line it translated, or a join of such parts) or raw (the host's own words,
 * with no Danish). A string carries no mark of its own, so the marks are kept here by
 * value.
 *
 * Marks never expire once they matter: every mark set from host text, and every mark
 * that has been read (a line that was judged, so it may be on screen), is kept for the
 * life of the page. Only the app's own filled lines that nobody has read yet (a label
 * re-rendered with a new figure, say) sit in a bounded list; read once, they are kept.
 */
export type TextMark = 'raw' | 'made';
const kept = new Map<string, TextMark>();
const UNREAD_KEPT = 20_000;
const unread = new Map<string, TextMark>();

/** A mark that never expires: host text, a translation, a join. */
export function markText(text: string, kind: TextMark): string {
  const key = text.trim();
  unread.delete(key);
  kept.set(key, kind);
  return text;
}

/**
 * A line the app made (`t()`, whole or filled with the app's own values): kept until read, then
 * for good. Marked where it is made, so it stays the app's through any variable it passes,
 * a `hostPart` included: only text that really came from the host is judged as the host's.
 */
export function markFilled(text: string): string {
  const key = text.trim();
  if (kept.has(key)) return text;
  unread.delete(key);
  unread.set(key, 'made');
  if (unread.size > UNREAD_KEPT) unread.delete(unread.keys().next().value!);
  return text;
}

export function textMark(text: string): TextMark | undefined {
  const key = text.trim();
  const kind = kept.get(key);
  if (kind) return kind;
  const fresh = unread.get(key);
  if (fresh) { unread.delete(key); kept.set(key, fresh); }
  return fresh;
}

/**
 * Text from the host, put into a hole of the app's copy. The caller says so: `t()` takes
 * names, amounts and dates as plain values, and the host's text only through this. The
 * filled line is the app's own only when every host part is text the app made.
 */
export class HostPart {
  constructor(readonly text: string) {}
  toString() { return this.text; }
}
export const hostPart = (text: string): HostPart => new HostPart(text);

/**
 * A line of the app's copy with a host part in a hole. It is not a string on purpose: a
 * page cannot render it as it is, only through `softenError` (`SoftLine`, `SoftDetail`,
 * `SoftError`), so the host's words with no Danish never stand on a Danish screen.
 * The call engine, which keeps strings in its views, takes the text through `engineText`;
 * `tests/t-host-values.test.ts` names each such place and where it is shown.
 */
export class HostLine {
  constructor(readonly text: string) {}
  toString() { return this.text; }
}
/** A host line kept as a string by the call engine; shown only where it is softened (see the test). */
export const engineText = (line: HostLine): string => line.text;

/** Marks a line `t()` filled: by its host parts, if any; otherwise the app's own. */
export function markFill(line: string, values: readonly unknown[]): string | HostLine {
  const host = values.filter((v): v is HostPart => v instanceof HostPart);
  if (!host.length) return markFilled(line);
  return new HostLine(markText(line, host.every((part) => textMark(part.text) === 'made') ? 'made' : 'raw'));
}

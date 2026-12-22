/**
 * A mark on a text the person may be shown: made by the app (its own copy filled in,
 * a host line it translated, or a join of such parts) or raw (the host's own words,
 * with no Danish). A string carries no mark of its own, so the marks are kept here by
 * value, for the last few thousand texts; a text whose mark was dropped is judged again,
 * which only ever hides it under Details, never shows it.
 */
export type TextMark = 'raw' | 'made';
const KEPT = 4000;
const marks = new Map<string, TextMark>();

export function markText(text: string, kind: TextMark): string {
  const key = text.trim();
  marks.delete(key);
  marks.set(key, kind);
  if (marks.size > KEPT) marks.delete(marks.keys().next().value!);
  return text;
}

export function textMark(text: string): TextMark | undefined {
  return marks.get(text.trim());
}

/**
 * A value the app's copy may take in a hole and stay the app's own line: text the app
 * made, or a short unmarked value (a name, an amount, a date). A raw host line, or an
 * unmarked sentence of three words or more, makes the filled line raw: a hole never
 * swallows a sentence the app did not write.
 */
export function fitsAHole(value: string | number): boolean {
  if (typeof value === 'number') return true;
  const kind = textMark(value);
  if (kind) return kind === 'made';
  return (value.match(/\p{L}{2,}/gu) ?? []).length < 3;
}

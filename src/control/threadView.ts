/**
 * Who moves the thread's view, and why: one rule for every row that arrives while the person reads.
 *
 * - Reading near the end (or just opened, or just sent here): the view follows the newest.
 * - Reading older messages: nothing that arrives moves the view, with one exception, a message the
 *   person sent from another device of theirs, which takes the view back to the newest (and lets go
 *   of a held "N new" line).
 * - Counted on the "↓ N new" pill: messages from others that are new and below the place being read.
 *   Older history read in, a message that lands above that place, cards, call lines and clock lines
 *   are never counted.
 * - An arrival is a message after the newest message shown before. History read in lands among or above
 *   the messages already shown (it is older than the newest of them): it never moves the view, never
 *   counts, even when it is one the person sent.
 * - A message of the person's own send from this device is never new: its live echo while its card
 *   still shows, and the sent message that takes the card's place, neither move nor count.
 */

/** A row as the thread shows it, in order. `key` is the row's identity (`message:<id>`, `artifact:<id>`). */
export type ThreadRow =
  | { key: string; kind: 'message'; id: string; own: boolean; text: string }
  | { key: string; kind: 'sending'; text: string; echoes: readonly string[] }
  | { key: string; kind: 'other' };

/** What the thread showed at the last look. */
export type ThreadSeen = {
  keys: ReadonlySet<string>;
  /** Cards on their way: their text and the ids of their live echoes. */
  sending: ReadonlyMap<string, { text: string; echoes: readonly string[] }>;
};

export type ThreadReading = {
  /** The view is at the end (it follows the newest). */
  following: boolean;
  /** The row being read (first in view), then the rows after it: the first still shown is the place. */
  place: readonly string[];
};

export type ArrivalVerdict = {
  /** Back to the newest. */
  follow: boolean;
  /** Messages to add to the "↓ N new" pill. */
  count: number;
};

export function seenOf(rows: readonly ThreadRow[]): ThreadSeen {
  const sending = new Map<string, { text: string; echoes: readonly string[] }>();
  for (const row of rows) if (row.kind === 'sending') sending.set(row.key, { text: row.text, echoes: row.echoes });
  return { keys: new Set(rows.map((row) => row.key)), sending };
}

export function judgeArrivals(seen: ThreadSeen, rows: readonly ThreadRow[], reading: ThreadReading): ArrivalVerdict {
  const none = { follow: false, count: 0 };
  if (reading.following) return none;
  const index = new Map(rows.map((row, i) => [row.key, i]));
  // The place read: the row in view, or the next one still shown. Without one, the first row seen before.
  // Older history read in lands above every row seen before: nothing up there is new.
  const firstSeen = rows.findIndex((row) => seen.keys.has(row.key));
  if (firstSeen < 0) return none;
  // The newest message shown before: only what stands after it has arrived since. History merged in
  // between (or above) messages already shown is older than it. Without a message shown before, after
  // the first row seen, as before.
  let newestSeen = firstSeen - 1;
  rows.forEach((row, i) => { if (row.kind === 'message' && seen.keys.has(row.key)) newestSeen = i; });
  let place = -1;
  for (const key of reading.place) { const i = index.get(key); if (i !== undefined) { place = i; break; } }
  if (place < 0) place = firstSeen;
  // This device's own sends: echoes of a card (shown now or before), and a card gone since, by its text.
  const echoes = new Set<string>();
  for (const card of seen.sending.values()) card.echoes.forEach((id) => echoes.add(id));
  for (const row of rows) if (row.kind === 'sending') row.echoes.forEach((id) => echoes.add(id));
  const shown = new Set(rows.map((row) => row.key));
  const settled = [...seen.sending].filter(([key]) => !shown.has(key)).map(([, card]) => card.text);
  let follow = false;
  let count = 0;
  rows.forEach((row, i) => {
    if (row.kind !== 'message' || seen.keys.has(row.key) || i < firstSeen || i < newestSeen) return;
    if (row.own) {
      if (echoes.has(row.id)) return;
      const was = settled.indexOf(row.text);
      if (was >= 0) { settled.splice(was, 1); return; }
      follow = true;
      return;
    }
    if (i > place) count++;
  });
  return follow ? { follow, count: 0 } : { follow, count };
}

import { shortId } from './format';

/**
 * What a sent message cost in all, for messages sent from this device with the fee proven by the box.
 *
 * The box's history gives a message's price but not the fee, so without this the whole sum would be
 * gone after a restart. Only whole, proven sums are kept (price, fee, being let in again); a message
 * whose fee was never told has none here, and nobody guesses one. Shown only: nothing decides by it.
 *
 * Kept in this app's own storage on this device, per box: the message's id and the sum in msat, no text,
 * no name, no person. Forgetting the box deletes that box's ({@link forgetCosts}).
 */
const KEY = 'bitsov.message-costs.v1.';
/** The newest this many are kept for a box. */
export const COSTS_KEPT = 500;

const kept = new Map<string, Map<string, number>>();
function read(box: string): Map<string, number> {
  const id = box.trim().toLowerCase();
  const had = kept.get(id);
  if (had) return had;
  const all = new Map<string, number>();
  kept.set(id, all);
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY + id) ?? '[]');
    if (Array.isArray(stored)) for (const e of stored) if (Array.isArray(e) && typeof e[0] === 'string' && whole(e[1])) all.set(e[0], e[1]);
  } catch { /* nothing kept that can be read */ }
  return all;
}
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** The whole sum, or null while any part of it is not known. */
export function wholeCost(r: { amount_msat?: number | null; fee_paid_msat?: number; readmission_msat?: number }): number | null {
  if (!whole(r.amount_msat) || !whole(r.fee_paid_msat)) return null;
  const sum = r.amount_msat + r.fee_paid_msat + (r.readmission_msat ?? 0);
  return whole(sum) ? sum : null;
}

export function rememberCost(box: string, messageId: string, r: Parameters<typeof wholeCost>[0]): void {
  const cost = wholeCost(r);
  if (cost === null || !box.trim()) return;
  const all = read(box);
  all.delete(messageId);
  all.set(messageId, cost);
  while (all.size > COSTS_KEPT) all.delete(all.keys().next().value!);
  try { localStorage.setItem(KEY + box.trim().toLowerCase(), JSON.stringify([...all])); } catch { /* this run remembers */ }
}
export const keptCost = (box: string, messageId: string): number | null => read(box).get(messageId) ?? null;

/** A box is forgotten on this device: so is every sum kept of it. Named by its id or by the short code the
 *  host shows; when it is not known which box it was, nothing goes, since it could be any box's. */
export function forgetCosts(box?: string | null): void {
  const named = (box ?? '').trim().toLowerCase();
  if (!named) return;
  for (const id of costBoxes()) {
    if (id !== named && shortId(id) !== named) continue;
    kept.delete(id);
    try { localStorage.removeItem(KEY + id); } catch { /* nothing to delete */ }
  }
}

/** The boxes this device keeps sums for. */
export const costBoxes = (): string[] => {
  const ids = new Set(kept.keys());
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(KEY)) ids.add(key.slice(KEY.length)); } catch { /* none can be read */ }
  return [...ids];
};

/** One box is saved here now and no change of box is open: what was kept of any other goes. */
export function keepCostsOf(isThis: (box: string) => boolean): void {
  for (const box of costBoxes()) if (!isThis(box)) forgetCosts(box);
}

/** Test seam: what a new start reads. */
export function reloadCostsForTests(): void { kept.clear(); }

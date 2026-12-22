/**
 * Which way a message to one contact would be paid, and what decides it: the rules Send makes,
 * read by every part of the page that says the same thing.
 */

import { budgetStand } from './state';
import type { BudgetView } from './types';

/**
 * Whether a message to this contact is a first contact, priced by their door quote (admission, message
 * and fee ceiling): while the budget decides, exactly when it has no line for them; else when they were
 * never written to. A re-admission is one; a resumed admission is not (its cap is already set).
 */
export function firstContactWanted(b: BudgetView | null, target: string, room: boolean, readmit: boolean, resume: boolean, neverWritten: boolean): boolean {
  if (room || resume) return false;
  if (readmit) return true;
  const kind = budgetStand(b, target, false, null).kind;
  if (kind === 'first') return true;
  if (kind === 'ok' || kind === 'contact_used' || kind === 'total_used') return false;
  return neverWritten;
}

import { OWN_MAC_OFF_LINES, type OwnMacOff } from './ownMacOff';

/** What the Ring card can know when no grant can carry a call. */
export type CallAsksFacts = {
  /** A phone or another Mac: it asks nobody from here. */
  remote: boolean;
  /** No live link to the box (`live()` false). */
  linkDown: boolean;
  /** Money cannot move now (`moneyBlocked()`): link down, not money-ready, or refused. */
  moneyBlocked: boolean;
  /** The phone's or the channel's own reason Ring waits (`callGate()`), or null. */
  gate: string | null;
  /** The budget read counts (read, confirmed, grant known). */
  budgetRead: boolean;
  paused: boolean;
  roomCanSpend: boolean;
  ownMacOff: OwnMacOff | null;
  weeklyNeeded: boolean;
  spendUnavailable: boolean;
};

/**
 * What a press on Ring leads to, said on the card: `live` when the press asks for an
 * approval, else the true reason and no Ring. Null: the card says what it always said.
 */
export function callAsks(f: CallAsksFacts, tr: (key: string) => string): { words: string; live: boolean } | null {
  if (f.remote) return null;
  // Where a press can do nothing (`ringCall` returns at once): the true reason, and no Ring.
  if (f.moneyBlocked) return { words: tr(f.linkDown ? 'callWaitsForConnection' : 'callWaitsForPayments'), live: false };
  if (f.gate !== null) return { words: f.gate, live: false };
  if (!f.budgetRead) return null;
  if (f.paused) return { words: tr('caPaymentsArePausedResumeThemFirst'), live: false };
  if (f.roomCanSpend) return null;
  if (f.ownMacOff) return { words: OWN_MAC_OFF_LINES[f.ownMacOff].map((k) => tr(k)).join(' '), live: false };
  if (f.weeklyNeeded) return { words: tr('caCallAsksWeekly'), live: true };
  if (f.spendUnavailable) return { words: `${tr('uiThisNodeCannotGrantSpendingToTheApp')}.`.replace('..', '.'), live: false };
  return { words: tr('caCallAsksApproval'), live: true };
}

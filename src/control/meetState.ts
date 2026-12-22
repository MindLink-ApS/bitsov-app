/**
 * What is true after an invite was accepted, as one line and at most one thing to do.
 *
 * "Connected" is the link to the other box, and only while the box lists it. "You can
 * write now" needs more: a secure session, their price for a message, enough money
 * ready to send, and the owner's yes to an amount. It speaks for this side only; the
 * app cannot see whether the other person can write back.
 */

import { t as tr } from '../i18n';

export type MeetFacts = {
  /** The box's contacts list is its current answer. */
  known: boolean;
  /** The invite carries an address a box can dial. */
  usable: boolean;
  /** That address only works on one shared private network. */
  sharedNet: boolean;
  connected: boolean;
  /** The box has had contact with them at some point. */
  reached: boolean;
  /** Time since the accept, ms. */
  waited: number;
  session: boolean;
  /** Most a message costs with its fee, msat; null while their price is not read. */
  cost: number | null;
  /** Most this box can send in one payment now, msat; null when it is not known. */
  funds: number | null;
  /** The owner has said yes to an amount for messages. */
  approved: boolean;
  /** This Mac's own box, which keeps dialing by itself; else reopening the app or asking them is what helps. */
  keepsDialing: boolean;
  remote: boolean;
};

/** How long after an accept the app waits before it says the box has not reached them. */
export const ACCEPT_WAIT_MS = 60_000;

export function meetState(f: MeetFacts, name: string): { line: string; next?: string; canWrite: boolean } {
  const say = (line: string, next?: string) => ({ line, ...(next ? { next } : {}), canWrite: false });
  if (f.known && f.connected) {
    const line = tr('inviteConnectedWith', name);
    if (!f.session) return say(line, tr('meetWaitSession'));
    if (f.cost === null) return say(line, tr('meetWaitPrice'));
    if (f.cost > 0 && (f.funds === null || f.funds < f.cost)) return say(line, tr('meetNoFunds'));
    if (f.cost > 0 && !f.approved) return say(line, tr('meetNoBudget'));
    return { line, next: tr('meetCanWrite'), canWrite: true };
  }
  if (!f.usable) return say(tr('inviteAcceptedBadAddress', name), tr('inviteAskForNewOne'));
  if (!f.known) return say(tr('inviteSaved', name));
  if (f.reached) return say(tr('inviteSavedAway', name));
  if (f.waited < ACCEPT_WAIT_MS) return say(tr('inviteSavedNotConnected', name));
  // Two boxes on different private networks is the usual reason then, and waiting does not help it.
  if (f.sharedNet) return say(tr('contactNotReachedYet', name), tr('meetNotSameNetwork'));
  return say(tr('contactNotReachedYet', name), tr(f.keepsDialing ? 'meetRetries' : f.remote ? 'contactNotReachedAsk' : 'contactNotReachedReopen'));
}

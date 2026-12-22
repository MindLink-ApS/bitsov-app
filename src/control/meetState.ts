/**
 * What is true after an invite was accepted, as one line and at most one thing to do.
 *
 * "Connected" is the link to the other box, and only while the box lists it. "You can
 * write now" needs more: a secure session, their price for a message, enough money
 * ready to send, and the owner's yes to an amount. It speaks for this side only; the
 * app cannot see whether the other person can write back.
 */

import { t as tr } from '../i18n';
import type { AddressKind } from './inviteAddress';

export type MeetFacts = {
  /** The box's contacts list is its current answer. */
  known: boolean;
  /** The invite carries an address a box can dial. */
  usable: boolean;
  /** Where that address works. */
  net: AddressKind;
  /** The box runs on this Mac, so this Mac's own answer about the local network can be in the way. */
  onThisMac: boolean;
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

export function meetState(f: MeetFacts, name: string): { line: string; next?: string; also?: string; needsBudget?: true; canWrite: boolean } {
  const say = (line: string, next?: string) => ({ line, ...(next ? { next } : {}), canWrite: false });
  if (f.known && f.connected) {
    const line = tr('inviteConnectedWith', name);
    if (!f.session) return say(line, tr('meetWaitSession'));
    if (f.cost === null) return say(line, tr('meetWaitPrice'));
    if (f.cost > 0 && (f.funds === null || f.funds < f.cost)) return say(line, tr('meetNoFunds'));
    // The page puts the approval right under this line, whatever was pressed on the home screen.
    if (f.cost > 0 && !f.approved) return { ...say(line, tr('meetNoBudget')), needsBudget: true };
    return { line, next: tr('meetCanWrite'), canWrite: true };
  }
  if (!f.usable) return say(tr('inviteAcceptedBadAddress', name), tr('inviteAskForNewOne'));
  if (!f.known) return say(tr('inviteSaved', name));
  if (f.reached) return say(tr('inviteSavedAway', name));
  if (f.waited < ACCEPT_WAIT_MS) return say(tr('inviteSavedNotConnected', name));
  // The app cannot tell why. Two things to check, the likely one first, each asked and never claimed:
  // Tailscale off on either side, and a "Don't Allow" to the Mac's question about the local network.
  const also = f.onThisMac && (f.net === 'private' || f.net === 'home') ? { also: tr('meetLocalNetworkAsked') } : {};
  if (f.net === 'private') return { ...say(tr('contactNotReachedYet', name), tr('meetCheckTailscale')), ...also };
  // Trying again never helps across two homes: the address exists only inside theirs.
  if (f.net === 'home') return { ...say(tr('contactNotReachedYet', name), tr('meetHomeOnly', name)), ...also };
  return { ...say(tr('contactNotReachedYet', name), tr(f.keepsDialing ? 'meetRetries' : f.remote ? 'contactNotReachedAsk' : 'contactNotReachedReopen')), ...also };
}

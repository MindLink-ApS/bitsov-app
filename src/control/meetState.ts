/**
 * What is true after an invite was accepted, as one line and at most one thing to do.
 *
 * "Connected" is the link to the other box, and only while the box lists it. "You can
 * write now" needs more: a secure session, their price for a message, enough money
 * ready to send, and the owner's yes to an amount. It speaks for this side only; the
 * app cannot see whether the other person can write back.
 */

import { possessive, t as tr } from '../i18n';
import type { AddressKind } from './inviteAddress';
import type { ContactReach, TailscaleState } from './source';
import { costToSend } from './state';
import type { PriceQuote } from './types';

export type MeetFacts = {
  /** The box's contacts list is its current answer. */
  known: boolean;
  /** The invite carries an address a box can dial. */
  usable: boolean;
  /** Where that address works. */
  net: AddressKind;
  /** Tailscale on this Mac, seen by looking; null when it says nothing about the box. */
  tailscale: TailscaleState | null;
  /** What came back from their computer on that network; null while it was not tried. */
  reach: ContactReach | null;
  /** How long their computer has answered, look after look, without the boxes connecting, ms. */
  answering: number;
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
  /** Why no figure can be read for a message (Send's own words, e.g. `doorQuoteProblem`); null while it is read. */
  priceProblem?: string | null;
  /** What is left of that amount for this contact, msat, on the way Send would pay; null or absent when not known. */
  left?: number | null;
  /** This Mac's own box, which keeps dialing by itself; else reopening the app or asking them is what helps. */
  keepsDialing: boolean;
  remote: boolean;
  /** The automatic starter request runs for this box: its waiting line (`starterWaitLine`), else null. */
  starter?: { line: string; state?: string } | null;
};

/**
 * Most one message costs, with its fee, from a price quote: null while there is no price to go by. A stale
 * price (`peer_stale`) is no price: the page keeps asking until a fresh one comes.
 */
export function quoteCost(q: PriceQuote): number | null {
  if (q.send_unavailable || q.peer_stale || q.peer_msat === null || q.max_routing_fee_msat === undefined) return null;
  // Send's own figure for this price (`costToSend`): the message, at least the smallest payment, and its fee ceiling.
  return costToSend({ kind: 'peer', id: '' }, q)?.msat ?? null;
}

/** How long after an accept the app waits before it says the box has not reached them. */
export const ACCEPT_WAIT_MS = 60_000;
/** How long their computer may answer before the app stops saying that the box tries again. */
export const ANSWERS_WAIT_MS = 180_000;

export function meetState(f: MeetFacts, name: string): { line: string; next?: string; also?: string[]; needsBudget?: true; needsTailscale?: true; needsNewInvite?: true; canWrite: boolean } {
  const say = (line: string, next?: string) => ({ line, ...(next ? { next } : {}), canWrite: false });
  if (f.known && f.connected) {
    const line = tr('inviteConnectedWith', name);
    if (!f.session) return say(line, tr('meetWaitSession'));
    // As Send: nothing approved is offered first, whatever the price; then a price that cannot be read is said
    // in Send's words, and only one still being read is waited for.
    if (f.cost === null && !f.approved) return { ...say(line, tr('meetNoBudget')), needsBudget: true };
    if (f.cost === null) return say(line, f.priceProblem ?? tr('meetWaitPrice'));
    if (f.cost > 0 && (f.funds === null || f.funds < f.cost)) {
      // Money that is on its way is said as that, with why it has not come yet.
      if (f.starter) return { ...say(line, f.starter.line), ...(f.starter.state ? { also: [f.starter.state] } : {}) };
      return say(line, tr('meetNoFunds'));
    }
    // The page puts the approval right under this line, whatever was pressed on the home screen.
    if (f.cost > 0 && !f.approved) return { ...say(line, tr('meetNoBudget')), needsBudget: true };
    // A yes that is used up does not cover the message: what is left is compared with the price.
    if (f.cost > 0 && f.left != null && f.left < f.cost) return { ...say(line, tr('meetBudgetUsed')), needsBudget: true };
    return { line, next: tr('meetCanWrite'), canWrite: true };
  }
  if (!f.usable) return say(tr('inviteAcceptedBadAddress', name), tr('inviteAskForNewOne'));
  if (!f.known) return say(tr('inviteSaved', name));
  if (f.reached) return say(tr('inviteSavedAway', name));
  // Without it on, this Mac has no way to an address on that network: said at once, with what to press.
  if (f.net === 'private' && (f.tailscale === 'missing' || f.tailscale === 'off')) return { ...say(tr('inviteSavedNotConnected', name)), needsTailscale: true };
  if (f.waited < ACCEPT_WAIT_MS) return say(tr('inviteSavedNotConnected', name));
  // The app cannot tell why. What to check, the likely one first, each asked and never claimed: two
  // networks that do not know each other (who installs Tailscale alone gets one of their own), Tailscale on
  // their side (on this one it is seen), and a
  // "Don't Allow" to the Mac's question about the local network.
  const local = f.onThisMac && (f.net === 'private' || f.net === 'home') ? [tr('meetLocalNetworkAsked')] : [];
  const also = local.length ? { also: local } : {};
  if (f.net === 'private') {
    // Their computer answers there: the network is right, and nothing about it is worth checking.
    if (f.reach === 'no_box') return say(tr('contactNotReachedYet', name), tr('meetBoxClosed', name));
    // Only a port that listens: another program, a new identity at theirs or an old invitation answers the
    // same way, and then no new try helps.
    if (f.reach === 'answers' && f.answering >= ANSWERS_WAIT_MS) return { ...say(tr('meetNotFinding'), tr('meetAskNewInvite', name)), ...also, needsNewInvite: true };
    if (f.reach === 'answers') return say(tr('contactNotReachedYet', name), tr('meetTryingAgain'));
    // A sign-in that ran out keeps the address, so "on" here does not rule it out.
    const theirs = f.tailscale === 'on' ? tr(f.reach === 'silent' ? 'meetTailscaleSilent' : 'meetTailscaleTheirs', name) : tr('meetCheckTailscale');
    // Nothing comes back from their Mac: most often it sleeps or BitSov is closed there, so that is asked
    // first; the network after it. This Mac's own box keeps dialing, so then it says that it tries again.
    if (f.reach === 'silent') {
      const awake = tr(f.keepsDialing ? 'meetMacAwakeRetries' : 'meetMacAwake', possessive(name));
      return { ...say(tr('meetMacSilent', possessive(name)), awake), also: [tr('meetTailscaleSame'), theirs, ...local] };
    }
    return { ...say(tr('contactNotReachedYet', name), tr('meetTailscaleSame')), also: [theirs, ...local] };
  }
  // Trying again never helps across two homes: the address exists only inside theirs.
  if (f.net === 'home') return { ...say(tr('contactNotReachedYet', name), tr('meetHomeOnly', name)), ...also };
  return { ...say(tr('contactNotReachedYet', name), tr(f.keepsDialing ? 'meetRetries' : f.remote ? 'contactNotReachedAsk' : 'contactNotReachedReopen')), ...also };
}

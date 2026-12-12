/**
 * Where a chat list stays when something new arrives.
 *
 * Reading earlier messages is not interrupted: while the owner is scrolled up, a
 * new incoming message is counted on a "new below" button instead of pulling the
 * list down. Their own actions (a send, a payment card) and a list that is already
 * at the end still follow to the newest item.
 */

/** Within this many pixels of the end counts as "at the latest message". */
export const NEAR_END_PX = 48;

export function nearEnd(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, px = NEAR_END_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= px;
}

export type Growth = {
  /** Items in the list before and after the change. */
  before: number;
  after: number;
  /** The owner was at the end before the change. */
  atEnd: boolean;
  /** The newest item now is an incoming message (not the owner's own message or card). */
  newestIncoming: boolean;
};

/** `follow`: scroll to the newest item. `count`: add this many to the "new below" button. */
export function afterGrowth(g: Growth): { follow: true } | { follow: false; count: number } {
  if (g.after <= g.before || g.atEnd || !g.newestIncoming) return { follow: true };
  return { follow: false, count: g.after - g.before };
}

import { t as tr } from '../i18n';

/**
 * A card dial (Knock, or the first send to a read card) that failed, said in
 * plain words. Opening a front door only connects: nothing is sent and
 * nothing is paid on any of these paths.
 *
 * The host's own sentences (expired card, a local address not yet allowed, a
 * node that cannot open front doors, a node that only connects to peers added
 * by hand) are already plain and say what to do: they are kept. Text that
 * starts with the command path or a node code is the node's or the
 * transport's own reason, which is not for the owner:
 * - the node reached someone else, or dialled an address the card does not
 *   allow: the card did not lead to their box, so a fresh card is the fix;
 * - anything else (the node refused, the request or its answer failed): we
 *   could not reach their box just now, so trying again later may work.
 */
const RAW = /^(\/front-door\/open\b|front_door_[a-z_]+:)/;
const ELSEWHERE = /connected to someone else|dialed an address this front door does not allow/;

export function plainDialFailure(message: string): string {
  if (!RAW.test(message)) return message;
  return ELSEWHERE.test(message) ? tr('dialLedElsewhereNothingPaid') : tr('dialFailedNothingPaid');
}

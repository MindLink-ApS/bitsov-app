import type { NodeStatus } from '../onboarding/pairing';
import { restarting } from './boxEnd';
import { transientNodeError } from './state';
import { softenError } from './userFacing';

/**
 * Which page the box is on, as the app shows it. The app decides its pages from these, and
 * Help reads the same answer, so the two cannot say different things.
 */
export type BoxState = 'koerer' | 'starter' | 'traege' | 'stoppet' | 'svarer_ikke' | 'laast' | 'skal_saettes_op'
  | 'net_afvist' | 'holdt' | 'reparation' | 'link_ulaeseligt' | 'ukendt';
export const BOX_STATES: readonly BoxState[] = ['koerer', 'starter', 'traege', 'stoppet', 'svarer_ikke', 'laast', 'skal_saettes_op',
  'net_afvist', 'holdt', 'reparation', 'link_ulaeseligt', 'ukendt'];

export const boxRefused = (s: NodeStatus) => !!s.network_refusal && s.network_refusal !== 'none';
export const boxRepairing = (s: NodeStatus) => !!s.initialization_repair && s.initialization_repair !== 'none';
/** The offline page: a link cooling down (even while the host still says ready), or a read that could not reach the box. */
export const boxOffline = (s: NodeStatus) => !s.locked && (!!s.retry_after_secs ||
  (!s.ready && !!s.error && !softenError(s.error).money && transientNodeError(s.error)));

export type BoxPageInput = {
  /** The latest status read, or what the app made of a read that threw. */
  status: NodeStatus;
  /** The last status the host did answer: what is known of the box when a read fails. */
  lastRead: NodeStatus | null;
  /** The phone's secure setup could not finish (the app's held page). */
  held: boolean;
  /** The box is elsewhere: its error is a link that does not answer, not a box that ended. */
  remote: boolean;
};

export function boxPage({ status: s, lastRead: last, held, remote }: BoxPageInput): BoxState {
  if (s.locked) return 'laast';
  if (boxRefused(s)) return 'net_afvist';
  if (held) return 'holdt';
  if (boxRepairing(s)) return 'reparation';
  if (boxOffline(s)) return 'svarer_ikke';
  if (last?.link_unreadable) return 'link_ulaeseligt';
  if (s.local_setup_needed) return 'skal_saettes_op';
  // The app is starting it again by itself: the page says so too, and there is nothing to press.
  if (restarting(last?.box_end)) return 'starter';
  if (last?.box_stopped) return 'stoppet';
  if (s.ready) return 'koerer';
  // The host's own error for a box on this computer is a box that ended (the start page and the
  // pill both say stopped); a read that threw, or a box elsewhere, is one that does not answer.
  if (s.error) return s !== last || remote ? 'svarer_ikke' : 'stoppet';
  // Only the host's word: the start page's own 20 s cue is time, not a fact about the box.
  return last?.box_slow ? 'traege' : 'starter';
}

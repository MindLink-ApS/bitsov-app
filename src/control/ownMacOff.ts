import type { DeviceView } from './types';

/**
 * The box runs on this computer and cannot approve with Touch ID. Never a line that
 * sends the person to "whoever set it up" or to "the computer the box runs on": on
 * this Mac that is them, here. Each case has one true reason and one step that works.
 *
 * - `not_started_here`: a box answers on this computer, but this app did not start it
 *   (the host's own `box_started_here`). This app never stops a process it cannot
 *   prove is its own, so the step is a restart of the Mac, after which BitSov starts
 *   the box itself, with this Mac's approvals.
 * - `no_password`: this app started the box, but its recovery phrase has no password
 *   (`seed_not_encrypted`), and this version cannot add one. Receiving still works.
 * - `reopen`: this app started the box without Touch ID approvals; quitting and
 *   opening BitSov starts it again with them.
 */
export type OwnMacOff = 'not_started_here' | 'no_password' | 'reopen';

export function ownMacOff(i: { remote: boolean; startedHere: boolean | undefined; device: DeviceView | null }): OwnMacOff | null {
  if (i.remote || i.device?.state !== 'off') return null;
  // An older host does not say: nothing is guessed.
  if (i.startedHere === undefined) return null;
  if (!i.startedHere) return 'not_started_here';
  return i.device.off_reason === 'seed_not_encrypted' ? 'no_password' : 'reopen';
}

/** The copy keys for each case: the reason, then the one step. */
export const OWN_MAC_OFF_LINES = {
  not_started_here: ['ownMacNotStartedHere', 'ownMacNotStartedHereStep'],
  no_password: ['ownMacNoPassword', 'ownMacNoPasswordStep'],
  reopen: ['ownMacReopen', 'ownMacReopenStep'],
} as const satisfies Record<OwnMacOff, readonly [string, string]>;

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
 * - `touch_not_now`: this Mac cannot use Touch ID at this moment. The host does not say why (a closed
 *   lid, a lock, no fingerprint, or no Touch ID at all), so the card guesses nothing.
 * - `key_gone`: the box counts an owner device, and only this Mac can be that, but this Mac no longer
 *   has the key. Nothing here can make a new one, so the card names no cure: only what is true.
 */
export type OwnMacOff = 'not_started_here' | 'no_password' | 'reopen' | 'touch_not_now' | 'key_gone';

export function ownMacOff(i: { remote: boolean; startedHere: boolean | undefined; device: DeviceView | null; localOwner?: boolean; spending?: boolean }): OwnMacOff | null {
  if (i.remote) return null;
  // Only for a box this Mac approves for, and only where an approval is needed: with a budget open and
  // nothing waiting, nothing is in the way.
  if (i.device?.state === 'unavailable') return i.localOwner === true && !i.spending ? 'touch_not_now' : null;
  if (i.device?.state === 'none' && (i.device.owner_device_count ?? 0) >= 1) return i.localOwner === true && !i.spending ? 'key_gone' : null;
  if (i.device?.state !== 'off') return null;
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
  touch_not_now: ['ownMacTouchNotNow', 'ownMacTouchNotNowStep'],
  key_gone: ['ownMacKeyGone', 'ownMacKeyGoneStep'],
} as const satisfies Record<OwnMacOff, readonly [string, string]>;

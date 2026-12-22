import { t as tr, type CopyKey } from '../i18n';
import { softenError } from './userFacing';

/**
 * Why an invite was not made or accepted, in plain words. The node names these only in its text,
 * so the text picks the line; it never decides anything, and an invite moves no money.
 */
const CAUSES: readonly (readonly [RegExp, CopyKey])[] = [
  [/invite expired at/i, 'caInviteExpired'],
  [/wrong invitee/i, 'caInviteForAnotherBox'],
  [/unsupported invite version/i, 'caInviteNeedsNewerBox'],
  [/invite nonce already accepted/i, 'caInviteAlreadyUsed'],
  [/rate limit exceeded/i, 'caInviteTooManyTries'],
  [/pending invite already exists/i, 'caInviteOneIsOpen'],
  [/must be host:port|addr cannot be empty|addr port|addr too long/i, 'caInviteAddressShape'],
  [/64-character hex node id/i, 'caInviteIdShape'],
  [/invalid invite: |invalid token |does not look like a BitSov invite/i, 'caInviteLinkDamaged'],
];

/** One line for an invite that failed. A lost connection or a refusal that already reads plainly keeps its own. */
export function inviteProblem(raw: string, which: 'create' | 'redeem'): string {
  const cause = CAUSES.find(([re]) => re.test(raw));
  return cause ? tr(cause[1]) : softenError(raw, tr(which === 'create' ? 'caInviteNotMadeNow' : 'caInviteNotAcceptedNow')).summary;
}

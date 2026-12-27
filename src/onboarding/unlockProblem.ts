import { t } from '../i18n';

/**
 * Why an unlock did not finish, as the one thing a person can do about it.
 * The host's sentences for these are for a log: the box's refusal arrives as
 * "remote node refused pairing: …", which reads as a broken pairing. Matched on
 * the host's exact text; anything else is not guessed and returns null.
 */
export type UnlockProblem = {
  /** `starting`: the box took the unlock and is not back yet. Not a failure. */
  kind: 'wrong' | 'nothing-saved' | 'stopped' | 'busy' | 'starting' | 'away' | 'not-approved';
  text: string;
};

const REFUSED = 'remote node refused pairing: ';
const WRONG = 'Unlock failed. No password was retained by the app.';
const NOTHING_SAVED = 'This device has no enrolled unlock password. Use an owner device that already has it.';
const NOT_APPROVED = [
  'This device is not approved to unlock this node.',
  'This device is not approved to unlock this node. Unlock at the box or from another approved owner device first.',
];
const BUSY = [
  'Your node is already unlocking. Wait a few seconds.',
  'A node connection or unlock is already in progress.',
];
const RATE = 'Unlock is rate limited. Wait before trying again.';
const NOT_CONFIRMED = 'The node did not confirm unlock.';
const STOPPED = ['The Keychain unlock request stopped.', 'The biometric password request stopped.'];
const STARTING = [
  'Your node accepted unlock and is still starting. Wait for it to reconnect.',
  'Your home node is not locked.',
  'Your node is already running. Reconnect to it.',
];
const AWAY = 'remote handshake limit or endpoint unavailable';

export function unlockProblem(message: string, o: {
  /** The unlock used the password saved on this device, not a typed one. */
  saved: boolean;
  /** A password can be typed on this device. */
  canType: boolean;
  /** The host holds a typed password the box accepted. */
  accepted: boolean;
  device: string;
  biometric: string;
}): UnlockProblem | null {
  const said = message.trim();
  const m = said.startsWith(REFUSED) ? said.slice(REFUSED.length) : said;
  if (STARTING.includes(m)) return { kind: 'starting', text: t('obUnlockStarting') };
  if (m === AWAY) return o.accepted ? { kind: 'starting', text: t('obUnlockStarting') } : { kind: 'away', text: t('obUnlockBoxAway') };
  if (m === WRONG) return { kind: 'wrong', text: o.saved ? t(o.canType ? 'obUnlockSavedWrong' : 'obUnlockSavedWrongNoTyping') : t('obUnlockWrongPassword') };
  // Without a field to type in, the host's own advice (another owner device) is the way on.
  if (m === NOTHING_SAVED) return o.canType ? { kind: 'nothing-saved', text: t('obUnlockNothingSaved', o.device) } : null;
  if (NOT_APPROVED.includes(m)) return { kind: 'not-approved', text: t('obUnlockNotApproved', o.device) };
  if (BUSY.includes(m)) return { kind: 'busy', text: t('obUnlockAlready') };
  if (m === RATE) return { kind: 'busy', text: t('obUnlockTooMany') };
  if (m === NOT_CONFIRMED) return { kind: 'away', text: t('obUnlockNotConfirmed') };
  if (STOPPED.includes(m)) return { kind: 'stopped', text: t(o.canType ? 'obUnlockStopped' : 'obUnlockStoppedNoTyping', o.biometric) };
  return null;
}

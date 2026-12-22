/**
 * Paying a request from the box's own Mac: one review, one Touch ID, and the
 * box pays (host `payment_pay_once`, box `owner_device_approval_pay_invoice_v1`).
 *
 * On the box this app runs on its own Mac, no spend window can pay an invoice:
 * every grant a device approves is a messaging grant, and the box has no
 * owner console. Such a box pays only through its own one-payment approval.
 * A box without it cannot pay a request at all, and the app says so before
 * anything is pressed, instead of offering an approval that cannot work.
 *
 * Everywhere else (a phone, a remote pairing, another owner device) payments
 * keep today's path.
 */
import { OWNER_DEVICE_APPROVAL } from './ownerApproval';

export const PAY_INVOICE_CAPABILITY = 'owner_device_approval_pay_invoice_v1';

/** `one_approval`: one Touch ID pays. `cannot`: this box cannot pay a request yet. `window`: today's path. */
export type PayPath = 'one_approval' | 'cannot' | 'window';

/**
 * `localOwner`: this app runs the box on this Mac as its owner device (host
 * `local_owner`, a local pairing). That box has no owner console, so only its
 * own one-payment approval can pay a request.
 */
export function payPath(caps: readonly string[] | undefined, localOwner: boolean): PayPath {
  if (!localOwner) return 'window';
  return caps?.includes(OWNER_DEVICE_APPROVAL) && caps.includes(PAY_INVOICE_CAPABILITY) ? 'one_approval' : 'cannot';
}

/**
 * Paying a Lightning node directly (keysend) from the box's own Mac: no
 * approval the box takes can pay one yet, so the app offers none.
 */
export function directPath(localOwner: boolean): 'cannot' | 'window' {
  return localOwner ? 'cannot' : 'window';
}

/** The box's reasons for refusing a payment before it is signed (host `pay_refused`). */
export const PAY_REFUSAL_REASONS = [
  'payment_invoice_invalid', 'payment_no_amount', 'payment_invoice_expired', 'payment_own_invoice',
  'payment_wrong_network', 'local_app_required', 'payment_unresolved', 'payment_already_made', 'payment_invoice_used',
  'payment_limit_per_payment', 'payment_limit_10_minutes', 'payment_limit_daily', 'payment_limit_weekly',
] as const;

/**
 * Codes that end a one-approval payment before Touch ID signed it, and so
 * before anything was journaled or sent (pay_once.rs: the pairing check and
 * the device signature both come before the attempt is saved). On this route
 * they prove this attempt unpaid; on others a device code proves nothing by itself.
 */
const UNSIGNED_ON_ONE_APPROVAL = new Set(['device_cancelled', 'device_unavailable', 'device_biometry', 'device_invalid', 'device_key', 'approval_forbidden']);
export const unsignedOnOneApproval = (code: string): boolean => UNSIGNED_ON_ONE_APPROVAL.has(code);

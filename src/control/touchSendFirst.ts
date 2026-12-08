/**
 * Build flag `VITE_TOUCH_SEND_FIRST` (off by default).
 *
 * When set to the exact value `"1"`, a first-message Touch ID contact approval
 * on a node whose confirmed overview advertises `relation_envelope_id_v1` can
 * bind to the returned envelope id and dispatch the frozen message once that
 * approval is live, without a second Send press. Unset or any other value
 * keeps the plain two-press flow unchanged.
 */
export type TouchSendFirstEnv = { VITE_TOUCH_SEND_FIRST?: string };

export function touchSendFirstEnabled(env: TouchSendFirstEnv = import.meta.env as TouchSendFirstEnv): boolean {
  return env.VITE_TOUCH_SEND_FIRST === '1';
}

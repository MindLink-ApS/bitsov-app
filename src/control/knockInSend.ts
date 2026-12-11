/**
 * Build flag `VITE_KNOCK_IN_SEND` (off by default).
 *
 * When set to the exact value `"1"`, reading a public profile card opens the
 * conversation at once, with no separate Knock: the composer prices the first
 * message from the signed card (entry fee + message + network fee ceiling),
 * and "Approve & send" first dials their node, then approves and sends at that
 * total. Nothing is dialled or paid before that press. Unset or any other
 * value keeps Read card, then Knock.
 */
export type KnockInSendEnv = { VITE_KNOCK_IN_SEND?: string };

export function knockInSendEnabled(env: KnockInSendEnv = import.meta.env as KnockInSendEnv): boolean {
  return env.VITE_KNOCK_IN_SEND === '1';
}

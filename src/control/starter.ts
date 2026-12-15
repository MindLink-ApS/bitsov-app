/** Read-only projection of node #373; no hub identity or routing input. */
export type StarterStatus = {
  state: 'not_requested' | 'requested' | 'opening' | 'ready' | 'refused';
  hub_configured: boolean;
  hub_alias?: string | null;
  request_id?: string | null;
  detail?: string | null;
  /** The hub's refusal code on a refused request; worded only when known. */
  reason?: string | null;
  verified?: boolean;
  push_sats?: number | null;
  retry_allowed?: boolean;
  retry_after_unix?: number | null;
};
/**
 * The node refused a request before sending anything (the host passes only these
 * codes, as `starter_not_ready:<code>`). `money_not_ready` clears by itself; the
 * others need the person who set up the box, so the card offers no retry for them.
 */
export type StarterNotReady = 'starter_disabled' | 'network_not_allowed' | 'hub_not_configured'
  | 'trust_no_reserve_required' | 'hub_unsupported' | 'money_not_ready';
const NOT_READY: readonly StarterNotReady[] = ['starter_disabled', 'network_not_allowed',
  'hub_not_configured', 'trust_no_reserve_required', 'hub_unsupported', 'money_not_ready'];
export function starterNotReady(error: unknown): StarterNotReady | null {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  if (!text.startsWith('starter_not_ready:')) return null;
  const code = text.slice('starter_not_ready:'.length);
  return NOT_READY.find((known) => known === code) ?? null;
}

export type StarterApi = {
  current(): Promise<StarterStatus>;
  request(requestId: string): Promise<StarterStatus>;
};

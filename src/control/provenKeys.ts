import { createSignal } from 'solid-js';
import type { Peer } from './types';

// The Lightning key the box proved for each contact (`Peer.proven_ln_pubkey`):
// their identity signed it and it signed their identity. The only key an
// invoice's payee is named by. A key a contact merely claims (`ln_pubkey`) is
// never read here. Empty until the box's contact list is read.

const [keys, setKeys] = createSignal<ReadonlyMap<string, string>>(new Map());

/** Read from the box's contact list each time it is read. */
export function setProvenKeys(peers: readonly Peer[] | null | undefined) {
  const next = new Map<string, string>();
  for (const p of peers ?? []) {
    if (typeof p.proven_ln_pubkey === 'string') next.set(p.node_id.toLowerCase(), p.proven_ln_pubkey.toLowerCase());
  }
  setKeys(next);
}

/** The proven key for one contact, or null. */
export const provenKeyOf = (peer: string): string | null => keys().get(peer.toLowerCase()) ?? null;

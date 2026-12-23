import { createSignal } from 'solid-js';

/**
 * The starter hub a box this app sets up lists as a contact from its first start (`local_owner.rs`), so a new
 * box has "someone" before its owner has met anyone. It is known only by its node id as configured
 * (`BITSOV_STARTER_HUB_NODE_ID`, which the host writes as the box's `starter.hub_node_id`), passed on in the
 * box's overview (`starter_hub_node_id`). Never by a name: anyone may call themselves that, and a box may
 * list the hub under another. Unknown: nobody is the hub.
 */
const [hubId, setHubId] = createSignal<string | null>(null);
const HEX64 = /^[0-9a-f]{64}$/;

/** What the box's overview says the starter hub is; anything but a node id is none. */
export function setStarterHubId(id: string | null | undefined): void {
  const v = typeof id === 'string' ? id.toLowerCase() : '';
  setHubId(HEX64.test(v) ? v : null);
}
export const starterHubId = (): string | null => hubId();
export const isStarterHub = (peer: { node_id: string } | string): boolean => {
  const hub = hubId();
  const id = (typeof peer === 'string' ? peer : peer.node_id).toLowerCase();
  return hub !== null && id === hub;
};

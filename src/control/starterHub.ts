/**
 * What the host calls the starter hub in the list of a box it sets up (`local_owner.rs`). The box lists the hub
 * as a contact from its first start, so without this a new box has "someone" before its owner has met anyone.
 */
export const STARTER_HUB_LABEL = 'Starter hub';
export const isStarterHub = (peer: { label?: string | null }): boolean => peer.label === STARTER_HUB_LABEL;

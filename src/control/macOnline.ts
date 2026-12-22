import { createSignal } from 'solid-js';

/**
 * Whether this device itself says it is offline (`navigator.onLine === false`, with its
 * `online` / `offline` events). Only that is proof that this device is off the net; `true` says
 * nothing either way, so a line built on it says only what is sure.
 */
const [offline, setOffline] = createSignal(typeof navigator !== 'undefined' && navigator.onLine === false);
if (typeof window !== 'undefined') {
  const read = () => setOffline(navigator.onLine === false);
  window.addEventListener('online', read);
  window.addEventListener('offline', read);
}

export const macSaysOffline = offline;

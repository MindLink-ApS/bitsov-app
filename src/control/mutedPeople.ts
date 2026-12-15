/**
 * People muted on this device: their messages raise no notification. Nothing else changes.
 * They can still write, their calls still ring, and nothing about payment is touched;
 * it is not Block. Kept in this device's storage only, never sent to the node.
 */
import { createRoot, createSignal } from 'solid-js';

const KEY = 'bitsov.mutedPeople';
const norm = (id: string) => id.trim().toLowerCase();
const readSet = (): Set<string> => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string').map(norm) : []);
  } catch { return new Set(); }
};
const store = createRoot(() => createSignal<Set<string>>(readSet()));

export const isPersonMuted = (id: string): boolean => store[0]().has(norm(id));

export function setPersonMuted(id: string, on: boolean) {
  const next = new Set(store[0]());
  if (on) next.add(norm(id)); else next.delete(norm(id));
  store[1](next);
  try { localStorage.setItem(KEY, JSON.stringify([...next])); } catch { /* Session state remains available. */ }
}

/** Tests: reread storage (as after a restart). */
export const reloadMutedPeople = () => store[1](readSet());

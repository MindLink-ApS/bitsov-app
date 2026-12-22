import { createSignal } from 'solid-js';
import { hostText, RECIPIENT_OFFLINE } from './hostCopy';
import { recipientOffline } from './offlineWords';

/**
 * "Send when they are back": a message typed while a contact is offline waits on its Unsent
 * card, in this window's memory only, and is never sent by itself. Once the contact has been
 * connected for `BACK_HOLD_MS`, the card asks for one press, at the price read then; the
 * press runs the ordinary send. Nothing is paid until that press.
 */
export const BACK_HOLD_MS = 20_000;
/** A waiting card offers no Send after this long, as the box keeps a held message (72 h). */
export const BACK_KEEP_MS = 72 * 60 * 60 * 1000;
/** Waiting cards per contact. */
export const BACK_PER_FRIEND = 20;

export type BackState = 'waiting' | 'back' | 'expired';

/** A card's state: expired first, then back once connected long enough, else waiting. */
export function backState(until: number | undefined, since: number | null, now: number): BackState {
  if (until !== undefined && now >= until) return 'expired';
  return since !== null && now - since >= BACK_HOLD_MS ? 'back' : 'waiting';
}

/** A contact's id as the chats key it (`trackKey` lowercases): the one place both sides meet. */
const peerKey = (id: string) => id.toLowerCase();

/**
 * Since when each contact has been connected without a break, from the peer list the shell
 * already polls. A disconnect clears it, so a contact that drops and returns starts again.
 */
export function createBackWatch() {
  const [since, setSince] = createSignal<Record<string, number>>({});
  return {
    observe(peers: readonly { node_id: string; connected?: boolean }[], now: number) {
      setSince((old) => {
        const next: Record<string, number> = {};
        for (const p of peers) if (p.connected === true) next[peerKey(p.node_id)] = old[peerKey(p.node_id)] ?? now;
        const same = Object.keys(next).length === Object.keys(old).length && Object.keys(next).every((k) => old[k] === next[k]);
        return same ? old : next;
      });
    },
    since: (peer: string): number | null => since()[peerKey(peer)] ?? null,
  };
}
export type BackWatch = ReturnType<typeof createBackWatch>;

/** The host's own words for a send refused because they are offline (`act::RECIPIENT_OFFLINE`), in English and as shown in Danish. */
const OFFLINE_WORDS = new Set([RECIPIENT_OFFLINE, hostText(RECIPIENT_OFFLINE, 'da')]);
/** A send refused, unpaid, because the contact is offline. */
export const refusedAsOffline = (error: { message?: string }): boolean => recipientOffline(error) || OFFLINE_WORDS.has(error.message ?? '');

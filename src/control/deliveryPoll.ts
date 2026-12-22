import { clockJump } from './clockJump';
import type { LiveEvent } from './types';

/** Read-only recovery for delivery events missed during a remote WS outage. */
export function deliveryPoller(deps: {
  read: (operationId: string, messageId: string) => Promise<LiveEvent | null>;
  apply: (event: Extract<LiveEvent, { type: 'delivery' }>) => void;
  connected: () => boolean;
  active: () => boolean;
}) {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; until: number; seen: number; reads: number; catchUp: boolean }>();
  const confirm = (id: string) => {
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.timer);
    pending.delete(id);
  };
  return {
    confirm,
    catchUp() { for (const entry of pending.values()) entry.catchUp = true; },
    watch(operationId: string, messageId: string) {
      if (pending.has(messageId)) return;
      // Bound memory and queued work as well as each operation's lifetime.
      if (pending.size >= 32) confirm(pending.keys().next().value!);
      const entry = { timer: undefined as unknown as ReturnType<typeof setTimeout>, until: Date.now() + 60000, seen: Date.now(), reads: 0, catchUp: false };
      /** The computer slept: its delivery may have come and gone meanwhile. One read more, and the watch keeps the awake time it had left. */
      const look = (every: number, atLeast?: number) => {
        const now = Date.now();
        const slept = clockJump(entry.seen, now, every, atLeast);
        if (slept) { entry.until += slept; entry.catchUp = true; }
        else if (now < entry.seen) entry.until += now - entry.seen; // The clock was set back.
        entry.seen = now;
      };
      const current = () => pending.get(messageId) === entry;
      const tick = async () => {
        if (!current()) return;
        look(5000);
        if (Date.now() >= entry.until || entry.reads >= 12) { confirm(messageId); return; }
        // One initial check closes the receipt/subscription race even on an
        // open link. Further checks are only needed while events are unavailable.
        if (deps.active() && (entry.reads === 0 || entry.catchUp || !deps.connected())) {
          entry.reads++;
          entry.catchUp = false;
          try {
            const event = await deps.read(operationId, messageId);
            if (!current()) return;
            if (event?.type === 'delivery' && event.message_id === messageId &&
                (event.status === 'delivered' || event.status === 'rejected')) {
              confirm(messageId);
              deps.apply(event);
              return;
            }
          } catch { /* No evidence: retain sent/queued, never retry a payment. */ }
          // A read that spans a minute was out over a sleep, not slow: the host gives up on one sooner.
          look(0, 60000);
        }
        if (current()) entry.timer = setTimeout(() => void tick(), 5000);
      };
      pending.set(messageId, entry);
      entry.timer = setTimeout(() => void tick(), 1000);
    },
    stop() { for (const id of pending.keys()) confirm(id); },
  };
}

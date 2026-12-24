import type { LiveEvent, OpList } from './types';

/** Only the newest own messages are asked about; older ones are left as they are. */
export const RECALL_NEWEST = 20;
/** The slow tick while the box still has one of them on its way: doubled up to the ceiling. */
export const RECALL_FIRST_MS = 30_000;
export const RECALL_CEILING_MS = 600_000;
/** How long an opened chat waits for its own record read before it reads this chat's records itself. */
export const RECALL_LIST_WAIT_MS = 5_000;
/** The host's fixed answer when the box does not know the operation (HTTP 404): proven unknown. */
export const OPERATION_UNKNOWN = 'message_operation_unknown';

type Delivery = Extract<LiveEvent, { type: 'delivery' }>;

/**
 * Delivery marks on one's own messages live in memory, so after a restart (or once the
 * 60 s watch of a send has ended) old bubbles show only their time, while the box may
 * still deliver later. While one chat is open this asks the box again, read only:
 *
 * - which chat: the one `start` names, and only that one. The page starts it when a chat
 *   opens and stops it when none is open (`stop`); a record read that ends for another
 *   chat is not taken (`offer`);
 * - which own messages: the newest `RECALL_NEWEST` in that chat without a final mark;
 * - how: the host's own record of each paid send (`op_list`, this box only) names the
 *   box's operation for the message id. The record the chat already read is used (`offer`);
 *   only when it is cut short, failed, or never came, this chat's records are read once. The
 *   box's operation read (`GET /messages/operations/:id`, via `message_delivery`) answers
 *   delivered, or refused after payment;
 * - one request at a time; while the box still has one of them on its way, or a read failed
 *   for the moment, again on a slow tick that backs off. Only the box's proven "unknown"
 *   (`OPERATION_UNKNOWN`) ends the asking for a message.
 *
 * A mark comes only from the box's answer. Nothing is stored, and nothing is paid, sent
 * or retried by this.
 */
export function deliveryRecall(deps: {
  ops: (peer: string) => Promise<OpList>;
  read: (operationId: string, messageId: string) => Promise<LiveEvent | null>;
  apply: (event: Delivery) => void;
  /** Own message ids in this chat, newest first. */
  own: (peer: string) => string[];
  /** A final mark is already shown: delivered (or accepted) or refused. */
  final: (messageId: string) => boolean;
  active: () => boolean;
}) {
  let generation = 0;
  let current: string | null = null;
  let opOf = new Map<string, string>();
  let gone = new Set<string>();
  let readList = true;
  let wait = RECALL_FIRST_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listTimer: ReturnType<typeof setTimeout> | undefined;
  // Only the newest pass may set the next tick: a pass started by a late record read and a
  // pass from the tick never run side by side as two ticks.
  let passes = 0;
  // One request at a time, also across a chat opened while an older pass still waits.
  let chain: Promise<void> = Promise.resolve();

  const halt = () => {
    generation += 1;
    clearTimeout(timer); timer = undefined;
    clearTimeout(listTimer); listTimer = undefined;
  };
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const fold = (peer: string, list: OpList) => {
    for (const op of list.operations) {
      if (op.kind === 'message' && op.message_id && same(op.peer, peer)) opOf.set(op.message_id, op.op_id);
    }
  };

  const pass = async (peer: string, gen: number, run: number) => {
    if (gen !== generation || !deps.active()) return;
    const asked = deps.own(peer).slice(0, RECALL_NEWEST).filter((id) => !deps.final(id) && !gone.has(id));
    if (!asked.length) return;
    let open = 0;
    try {
      if (readList && asked.some((id) => !opOf.has(id))) {
        readList = false;
        try { fold(peer, await deps.ops(peer)); } catch { /* the records it has are asked about */ }
        if (gen !== generation) return;
      }
      for (const id of asked) {
        const op = opOf.get(id);
        // No record of this send here (another device, another box, or older than the record): nothing to ask.
        if (!op) continue;
        if (gen !== generation || !deps.active()) return;
        if (deps.final(id)) continue;
        let event: LiveEvent | null;
        try { event = await deps.read(op, id); } catch (e) {
          if (gen !== generation) return;
          // Only the box saying it does not know this operation ends the asking.
          if (String(e) === OPERATION_UNKNOWN) gone.add(id); else open += 1;
          continue;
        }
        if (gen !== generation) return;
        if (event?.type === 'delivery' && event.message_id === id && (event.status === 'delivered' || event.status === 'rejected')) {
          deps.apply(event);
        } else {
          // The box knows the send and it is not final yet: it may still arrive.
          open += 1;
        }
      }
    } finally {
      if (gen === generation && run === passes && open > 0) {
        const after = wait;
        wait = Math.min(wait * 2, RECALL_CEILING_MS);
        clearTimeout(timer);
        timer = setTimeout(() => queue(peer, gen), after);
      }
    }
  };

  const queue = (peer: string, gen: number) => {
    const run = ++passes;
    const go = () => pass(peer, gen, run);
    chain = chain.then(go, go);
  };

  return {
    /** The chat now open: its recall starts, any other ends. It asks once its record read is offered, or after a short wait. */
    start(peer: string) {
      halt();
      current = peer;
      opOf = new Map(); gone = new Set(); readList = true; wait = RECALL_FIRST_MS;
      const gen = generation;
      listTimer = setTimeout(() => { if (gen === generation) queue(peer, gen); }, RECALL_LIST_WAIT_MS);
    },
    /**
     * The chat's history and the host's record were read (`list`; null when that read
     * failed). Taken only for the chat open now; then it asks at once.
     */
    offer(peer: string, list: OpList | null) {
      if (current === null || !same(current, peer)) return;
      clearTimeout(listTimer); listTimer = undefined;
      clearTimeout(timer); timer = undefined;
      if (list) { fold(peer, list); if (!list.has_more) readList = false; }
      queue(peer, generation);
    },
    /** No chat open, or the link stopped. */
    stop() { halt(); current = null; },
  };
}

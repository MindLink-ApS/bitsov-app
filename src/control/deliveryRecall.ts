import type { LiveEvent, OpList } from './types';

/** Only the newest own messages are asked about; older ones are left as they are. */
export const RECALL_NEWEST = 20;
/** The slow tick while the box still has one of them on its way: doubled up to the ceiling. */
export const RECALL_FIRST_MS = 30_000;
export const RECALL_CEILING_MS = 600_000;

type Delivery = Extract<LiveEvent, { type: 'delivery' }>;

/**
 * Delivery marks on one's own messages live in memory, so after a restart (or once the
 * 60 s watch of a send has ended) old bubbles show only their time, while the box may
 * still deliver later. When a chat is opened this asks the box again, read only:
 *
 * - which own messages: the newest `RECALL_NEWEST` in the open chat without a final mark;
 * - how: the host's own record of each paid send (`op_list`, this box only) names the
 *   box's operation for the message id. The record the chat already read is used; only
 *   when it is cut short and a message is missing from it, this chat's records are read
 *   once more. The box's operation read (`GET /messages/operations/:id`, via
 *   `message_delivery`) answers delivered, or refused after payment. The box keeps its
 *   operations; an id it does not know answers nothing;
 * - one request at a time; while the box still has one of them on its way, again on a
 *   slow tick that backs off; nothing once every one is final or unknown.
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One request at a time, also across a chat opened while an older pass still waits.
  let chain: Promise<void> = Promise.resolve();
  const halt = () => { generation += 1; clearTimeout(timer); timer = undefined; };

  const fold = (into: Map<string, string>, peer: string, list: OpList) => {
    for (const op of list.operations) {
      if (op.kind === 'message' && op.message_id && op.peer.toLowerCase() === peer.toLowerCase()) into.set(op.message_id, op.op_id);
    }
  };

  const pass = async (peer: string, gen: number, wait: number, opOf: Map<string, string>, more: { list: boolean }) => {
    if (gen !== generation || !deps.active()) return;
    const asked = deps.own(peer).slice(0, RECALL_NEWEST).filter((id) => !deps.final(id));
    if (!asked.length) return;
    let open = 0;
    try {
      if (more.list && asked.some((id) => !opOf.has(id))) {
        more.list = false;
        try { fold(opOf, peer, await deps.ops(peer)); } catch { /* the records it has are asked about */ }
        if (gen !== generation) return;
      }
      for (const id of asked) {
        const op = opOf.get(id);
        // No record of this send here (another device, another box, or older than the record): nothing to ask.
        if (!op) continue;
        if (gen !== generation || !deps.active()) return;
        if (deps.final(id)) continue;
        let event: LiveEvent | null;
        try { event = await deps.read(op, id); } catch { opOf.delete(id); continue; }
        if (gen !== generation) return;
        if (event?.type === 'delivery' && event.message_id === id && (event.status === 'delivered' || event.status === 'rejected')) {
          deps.apply(event);
        } else if (event === null) {
          // The box knows the send and it is not final yet: it may still arrive.
          open += 1;
        }
      }
    } finally {
      if (gen === generation && open > 0) {
        const next = Math.min(wait * 2, RECALL_CEILING_MS);
        timer = setTimeout(() => queue(peer, gen, next, opOf, more), wait);
      }
    }
  };

  const queue = (peer: string, gen: number, wait: number, opOf: Map<string, string>, more: { list: boolean }) => {
    const run = () => pass(peer, gen, wait, opOf, more);
    chain = chain.then(run, run);
  };

  return {
    /**
     * A chat was opened (or read again): ask once now; the slow tick follows only while
     * needed. `list`: the host's record the chat already read, if it has one.
     */
    open(peer: string, list?: OpList) {
      halt();
      const opOf = new Map<string, string>();
      if (list) fold(opOf, peer, list);
      queue(peer, generation, RECALL_FIRST_MS, opOf, { list: !list || list.has_more });
    },
    stop: halt,
  };
}

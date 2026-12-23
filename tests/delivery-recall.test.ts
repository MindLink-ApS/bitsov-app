import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryRecall, OPERATION_UNKNOWN, RECALL_CEILING_MS, RECALL_FIRST_MS, RECALL_LIST_WAIT_MS, RECALL_NEWEST } from '../src/control/deliveryRecall';
import type { LiveEvent, OpList, OpView } from '../src/control/types';

// UX-RT 498: after a restart (or once a send's 60 s watch has ended) old own bubbles showed
// only a time, while the box still delivered later. The open chat asks the box again.
const PEER = 'b'.repeat(64);
const msg = (n: number) => n.toString(16).padStart(64, '0');
const op = (n: number, extra: Partial<OpView> = {}): OpView => ({
  op_id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`, kind: 'message', peer: PEER, call_id: null,
  state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: msg(n), ...extra,
});
const list = (ops: OpView[]): OpList => ({ operations: ops, skipped: 0, has_more: false });
const delivered = (id: string): LiveEvent => ({ type: 'delivery', message_id: id, status: 'delivered', reason: null } as LiveEvent);
const rejected = (id: string): LiveEvent => ({ type: 'delivery', message_id: id, status: 'rejected', reason: null } as LiveEvent);
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

function setup(opts: { own: string[]; ops: OpView[]; answer: (opId: string, id: string) => Promise<LiveEvent | null> }) {
  const marks: Record<string, string> = {};
  const deps = {
    ops: vi.fn(async (_peer: string) => list(opts.ops)),
    read: vi.fn(opts.answer),
    apply: vi.fn((e: Extract<LiveEvent, { type: 'delivery' }>) => { marks[e.message_id] = e.status; }),
    own: () => [...opts.own],
    final: (id: string) => id in marks,
    active: () => true,
  };
  const recall = deliveryRecall(deps);
  // The page: the chat opens (start), then its own record read ends (offer; null when it failed).
  const open = (peer: string, records: OpList | null = null) => { recall.start(peer); recall.offer(peer, records); };
  return { deps, marks, recall: { ...recall, open } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the delivery mark comes back from the box', () => {
  it('after a restart: delivered and refused-after-payment come back from the box answer', async () => {
    const { deps, marks, recall } = setup({
      own: [msg(3), msg(2), msg(1)], ops: [op(3), op(2), op(1)],
      answer: async (_op, id) => (id === msg(2) ? rejected(id) : delivered(id)),
    });
    recall.open(PEER); await flush();
    expect(marks).toEqual({ [msg(3)]: 'delivered', [msg(2)]: 'rejected', [msg(1)]: 'delivered' });
    expect(deps.ops).toHaveBeenCalledTimes(1);
    expect(deps.read).toHaveBeenCalledTimes(3);
    // Everything is final: no slow tick.
    await vi.advanceTimersByTimeAsync(RECALL_CEILING_MS * 2);
    expect(deps.read).toHaveBeenCalledTimes(3);
  });

  it('delivered while the app was away: still on its way at the first read, the slow tick shows the ✓', async () => {
    let arrived = false;
    const { deps, marks, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async (_op, id) => (arrived ? delivered(id) : null) });
    recall.open(PEER); await flush();
    expect(marks).toEqual({});
    arrived = true;
    await vi.advanceTimersByTimeAsync(RECALL_FIRST_MS); await flush();
    expect(marks).toEqual({ [msg(1)]: 'delivered' });
    const reads = deps.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RECALL_CEILING_MS * 2);
    expect(deps.read.mock.calls.length).toBe(reads);
  });

  it('the slow tick backs off and asks one at a time; the records are read once', async () => {
    let inFlight = 0, most = 0;
    const times: number[] = [];
    const { deps, recall } = setup({
      own: [msg(2), msg(1)], ops: [op(2), op(1)],
      answer: async (_op, id) => {
        if (id === msg(2)) times.push(Date.now());
        inFlight += 1; most = Math.max(most, inFlight); await Promise.resolve(); inFlight -= 1; return null;
      },
    });
    recall.open(PEER); await flush();
    const at = (ms: number) => vi.advanceTimersByTimeAsync(ms).then(flush);
    expect(times).toHaveLength(1);
    await at(RECALL_FIRST_MS - 1); expect(times).toHaveLength(1);
    await at(1); expect(times).toHaveLength(2);
    await at(RECALL_FIRST_MS * 2); expect(times).toHaveLength(3);
    await at(RECALL_CEILING_MS * 6);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.slice(0, 3)).toEqual([RECALL_FIRST_MS, RECALL_FIRST_MS * 2, RECALL_FIRST_MS * 4]);
    gaps.forEach((g, i) => { expect(g).toBeLessThanOrEqual(RECALL_CEILING_MS); if (i) expect(g).toBeGreaterThanOrEqual(gaps[i - 1]); });
    expect(gaps[gaps.length - 1]).toBe(RECALL_CEILING_MS);
    expect(most).toBe(1);
    expect(deps.ops).toHaveBeenCalledTimes(1);
    recall.stop();
  });

  it('the record the chat already read is used: no read of its own unless it was cut short', async () => {
    const { deps, marks, recall } = setup({ own: [msg(2), msg(1)], ops: [op(2), op(1)], answer: async (_op, id) => delivered(id) });
    recall.open(PEER, list([op(2), op(1)])); await flush();
    expect(deps.ops).not.toHaveBeenCalled();
    expect(Object.keys(marks)).toHaveLength(2);
    const cut = setup({ own: [msg(2), msg(1)], ops: [op(2), op(1)], answer: async (_op, id) => delivered(id) });
    cut.recall.open(PEER, { ...list([op(2)]), has_more: true }); await flush();
    expect(cut.deps.ops).toHaveBeenCalledTimes(1);
    expect(cut.deps.ops).toHaveBeenCalledWith(PEER);
    expect(Object.keys(cut.marks)).toHaveLength(2);
  });

  it('an id the box does not know answers nothing: no mark, no guess, not asked again', async () => {
    const { deps, marks, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async () => { throw OPERATION_UNKNOWN; } });
    recall.open(PEER); await flush();
    expect(marks).toEqual({});
    await vi.advanceTimersByTimeAsync(RECALL_CEILING_MS * 2);
    expect(deps.read).toHaveBeenCalledTimes(1);
  });

  it('200 old messages: one list and at most the newest 20 reads', async () => {
    const own = Array.from({ length: 200 }, (_, i) => msg(200 - i));
    const { deps, recall } = setup({ own, ops: own.map((_, i) => op(200 - i)), answer: async (_op, id) => delivered(id) });
    recall.open(PEER); await flush();
    expect(deps.ops).toHaveBeenCalledTimes(1);
    expect(deps.read).toHaveBeenCalledTimes(RECALL_NEWEST);
    expect(deps.read.mock.calls.map((c) => c[1])).toEqual(own.slice(0, RECALL_NEWEST));
    // Opening the chat again: the newest are final now; the older ones are left as they are.
    recall.open(PEER); await flush();
    expect(deps.read).toHaveBeenCalledTimes(RECALL_NEWEST);
  });

  it('another box, another device or another chat: no record here, nothing is asked', async () => {
    const { deps, marks, recall } = setup({
      own: [msg(1), msg(2), msg(3)],
      // The host lists only this box's records; one names another peer, one is a call.
      ops: [op(2, { peer: 'c'.repeat(64) }), op(3, { kind: 'call_offer' })],
      answer: async (_op, id) => delivered(id),
    });
    recall.open(PEER); await flush();
    expect(deps.read).not.toHaveBeenCalled();
    expect(marks).toEqual({});
  });

  it('a final mark already shown is not asked about; nothing to ask, no list read', async () => {
    const { deps, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async (_op, id) => delivered(id) });
    recall.open(PEER); await flush();
    recall.open(PEER); await flush();
    expect(deps.ops).toHaveBeenCalledTimes(1);
    expect(deps.read).toHaveBeenCalledTimes(1);
  });

  it('a chat changed or the link stopped: the old answers are not applied', async () => {
    let release!: (e: LiveEvent | null) => void;
    const { marks, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: () => new Promise((r) => { release = r; }) });
    recall.open(PEER); await flush();
    recall.stop();
    release(delivered(msg(1))); await flush();
    expect(marks).toEqual({});
  });

  it("chat A, then chat B, with A's record read ending last: A's record is not taken and B keeps asking", async () => {
    const A = 'a'.repeat(64);
    const opA = op(9, { peer: A });
    const own: Record<string, string[]> = { [PEER]: [msg(1)], [A]: [msg(9)] };
    let arrived = false;
    const marks: Record<string, string> = {};
    const deps = {
      ops: vi.fn(async (_peer: string) => list([])),
      read: vi.fn(async (_op: string, id: string) => (arrived ? delivered(id) : null)),
      apply: vi.fn((e: Extract<LiveEvent, { type: 'delivery' }>) => { marks[e.message_id] = e.status; }),
      own: (peer: string) => own[peer] ?? [],
      final: (id: string) => id in marks,
      active: () => true,
    };
    const recall = deliveryRecall(deps);
    recall.start(A);
    recall.start(PEER);
    recall.offer(PEER, list([op(1)])); await flush();
    expect(deps.read.mock.calls.map((c) => c[1])).toEqual([msg(1)]);
    recall.offer(A, list([opA])); await flush();
    expect(deps.read.mock.calls.map((c) => c[1])).toEqual([msg(1)]);
    // B's slow tick still runs: A's late record halted nothing.
    arrived = true;
    await vi.advanceTimersByTimeAsync(RECALL_FIRST_MS); await flush();
    expect(marks).toEqual({ [msg(1)]: 'delivered' });
    expect(deps.read.mock.calls.map((c) => c[1])).not.toContain(msg(9));
    expect(deps.ops).not.toHaveBeenCalled();
  });

  it('a read that fails for the moment is asked again on the slow tick: one timeout, then delivered', async () => {
    let calls = 0;
    const { deps, marks, recall } = setup({
      own: [msg(1)], ops: [op(1)],
      answer: async (_op, id) => { calls += 1; if (calls === 1) throw 'request timed out'; return delivered(id); },
    });
    recall.open(PEER, list([op(1)])); await flush();
    expect(marks).toEqual({});
    await vi.advanceTimersByTimeAsync(RECALL_FIRST_MS - 1); await flush();
    expect(deps.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(marks).toEqual({ [msg(1)]: 'delivered' });
    await vi.advanceTimersByTimeAsync(RECALL_CEILING_MS * 2);
    expect(deps.read).toHaveBeenCalledTimes(2);
  });

  it('other failures are not "unknown": only the fixed answer ends the asking', async () => {
    for (const error of ['operation not found', '/messages/operations failed (503): busy', new Error('offline')]) {
      const { deps, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async () => { throw error; } });
      recall.open(PEER, list([op(1)])); await flush();
      await vi.advanceTimersByTimeAsync(RECALL_FIRST_MS); await flush();
      expect(deps.read).toHaveBeenCalledTimes(2);
      recall.stop();
    }
  });

  it("no record read offered for the chat: after a short wait it reads this chat's records itself", async () => {
    const { deps, marks, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async (_op, id) => delivered(id) });
    recall.start(PEER); await flush();
    expect(deps.ops).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECALL_LIST_WAIT_MS); await flush();
    expect(deps.ops).toHaveBeenCalledWith(PEER);
    expect(marks).toEqual({ [msg(1)]: 'delivered' });
  });

  it('stopped (phone back, a room, a lost link): no record is taken and no tick runs', async () => {
    const { deps, recall } = setup({ own: [msg(1)], ops: [op(1)], answer: async () => null });
    recall.open(PEER, list([op(1)])); await flush();
    expect(deps.read).toHaveBeenCalledTimes(1);
    recall.stop();
    recall.offer(PEER, list([op(1)])); await flush();
    await vi.advanceTimersByTimeAsync(RECALL_CEILING_MS * 2);
    expect(deps.read).toHaveBeenCalledTimes(1);
    expect(deps.ops).not.toHaveBeenCalled();
  });

  it('only reads: no send, retry or payment call exists in it', () => {
    const src = readFileSync(join(__dirname, '../src/control/deliveryRecall.ts'), 'utf8');
    expect(src).not.toMatch(/localStorage|sessionStorage|retry\(|send\(|compose|pay\(/);
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    expect(shell).toContain('void source.opList().then((list) => { foldOps(t, list); deliveryRecheck.offer(t.id, list); }, () => deliveryRecheck.offer(t.id, null));');
    expect(shell).toContain("return t?.kind === 'peer' && live() ? `${ownId().toLowerCase()}|${t.id.toLowerCase()}` : null;");
    expect(shell).toContain("if (key) deliveryRecheck.start(key.slice(key.indexOf('|') + 1)); else deliveryRecheck.stop();");
    // One owner: nothing else starts or stops it.
    expect(shell.match(/deliveryRecheck\.(start|stop|open)\(/g)).toEqual(['deliveryRecheck.start(', 'deliveryRecheck.stop(', 'deliveryRecheck.stop(']);
    expect(shell).toContain('ops: (peer) => source.opList(peer),');
    expect(shell).toContain('read: (operationId, messageId) => source.messageDelivery(operationId, messageId),');
  });
});

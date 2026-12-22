import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOCK_LOOK_MS, clockJump, lookAtClock } from '../src/control/clockJump';
import { createCallEngine, RING_MS, type CallDeps } from '../src/control/call';
import { deliveryPoller } from '../src/control/deliveryPoll';
import type { LiveEvent, Message } from '../src/control/types';

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 21, 0, 0).getTime();
/** The lid is closed for `ms`: the wall clock moves, no timer does. */
const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);
const start = () => { vi.useFakeTimers(); vi.setSystemTime(NOW); };
afterEach(() => { vi.useRealTimers(); });

describe('the clock has jumped', () => {
  it.each([
    ['on time', 5_000, 0], ['a timer a little late', 9_000, 0], ['a short sleep', 25_000, 20_000],
    ['two hours', 2 * HOUR + 5_000, 2 * HOUR], ['the clock set back', -HOUR, 0],
  ])('%s', (_name, passed, jumped) => { expect(clockJump(NOW, NOW + passed, 5_000)).toBe(jumped); });
  it('a hidden page woken once a minute has not slept, where that is asked', () => {
    expect(clockJump(NOW, NOW + 60_000, 5_000, 120_000)).toBe(0);
    expect(clockJump(NOW, NOW + HOUR, 5_000, 120_000)).toBe(HOUR - 5_000);
  });
  it('looks every few seconds and at once when the page is shown, until stopped', async () => {
    start();
    const look = vi.fn();
    const stop = lookAtClock(look);
    await vi.advanceTimersByTimeAsync(CLOCK_LOOK_MS);
    expect(look).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(look).toHaveBeenCalledTimes(3);
    stop();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(look).toHaveBeenCalledTimes(3);
  });
});

describe('a call that rang when the lid closed', () => {
  const A = 'a'.repeat(64), B = 'b'.repeat(64), OWN = 'f'.repeat(64);
  const offer = (sender: string, id: string) => ({ id: `m-${id}`, sender, kind: 400, plaintext: JSON.stringify({ v: 1, call_id: id, media: 'audio', sdp: 'o' }) }) as unknown as Message;
  const one = '1'.repeat(32), two = '2'.repeat(32);
  function engine() {
    const missed: { callId: string; at: number }[] = [];
    const signals: number[] = [], mic = vi.fn();
    const calls = createCallEngine({
      quote: async () => ({ ok: true, value: { offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000 } }),
      signal: async (_p: string, kind: number) => { signals.push(kind); return { ok: true, value: { message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 } }; },
      getUserMedia: async () => { mic(); throw new Error('no'); },
      peerConnection: () => { throw new Error('no'); },
      now: () => Date.now(), onView: () => {}, onStreams: () => {}, newCallId: () => one,
      onMissed: (c: { callId: string; at: number }) => { missed.push({ callId: c.callId, at: c.at }); },
    } as unknown as CallDeps);
    return { calls, missed, signals, mic };
  }

  it('is over at the first look after two hours: the ring stops, and it is missed at the time it came', async () => {
    start();
    const e = engine();
    await e.calls.receive(offer(A, one), OWN);
    await vi.advanceTimersByTimeAsync(10_000);
    await e.calls.receive(offer(B, two), OWN);
    sleep(2 * HOUR);
    e.calls.endStaleRings();
    expect(e.calls.view()).toMatchObject({ phase: 'ended', reason: 'timeout' });
    expect(e.missed.sort((a, b) => a.at - b.at)).toEqual([{ callId: one, at: NOW }, { callId: two, at: NOW + 10_000 }]);
    // Its old timer finds nothing more to end.
    await vi.advanceTimersByTimeAsync(RING_MS);
    expect(e.missed).toHaveLength(2);
  });

  it('a short sleep: it rings on to the end of its own minute, by the clock', async () => {
    start();
    const e = engine();
    await e.calls.receive(offer(A, one), OWN);
    sleep(40_000);
    e.calls.endStaleRings();
    expect(e.calls.view().phase).toBe('incoming');
    await vi.advanceTimersByTimeAsync(20_000);
    e.calls.endStaleRings();
    expect(e.calls.view().phase).toBe('ended');
    expect(e.missed).toEqual([{ callId: one, at: NOW }]);
  });

  it('Answer before any look: nothing is asked for, sent or paid; it was missed', async () => {
    start();
    const e = engine();
    await e.calls.receive(offer(A, one), OWN);
    sleep(2 * HOUR);
    await e.calls.accept({ offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000 });
    expect(e.calls.view()).toMatchObject({ phase: 'ended', reason: 'timeout' });
    expect(e.signals).toEqual([]);
    expect(e.mic).not.toHaveBeenCalled();
    expect(e.missed).toEqual([{ callId: one, at: NOW }]);
  });

  it('a clock set back leaves it to its timer', async () => {
    start();
    const e = engine();
    await e.calls.receive(offer(A, one), OWN);
    vi.setSystemTime(NOW - HOUR);
    e.calls.endStaleRings();
    expect(e.calls.view().phase).toBe('incoming');
    await vi.advanceTimersByTimeAsync(RING_MS);
    expect(e.calls.view().phase).toBe('ended');
  });
});

describe('a sent message whose delivery came while the lid was closed', () => {
  const delivered = { type: 'delivery', message_id: 'm', status: 'delivered', reason: null } as unknown as LiveEvent;
  const watch = (read: () => Promise<LiveEvent | null>) => {
    const apply = vi.fn(), reads = vi.fn(read);
    const poll = deliveryPoller({ read: reads, apply, connected: () => true, active: () => true });
    poll.watch('op', 'm');
    return { poll, apply, reads };
  };

  it.each([['twenty seconds', 20_000], ['two hours', 2 * HOUR]])('is read once after %s, and said', async (_name, ms) => {
    start();
    let done = false;
    const w = watch(async () => (done ? delivered : null));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(w.reads).toHaveBeenCalledTimes(1);
    done = true;
    sleep(ms);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.reads).toHaveBeenCalledTimes(2);
    expect(w.apply).toHaveBeenCalledTimes(1);
  });

  it('still open after that one read, it ends as ever, on awake time', async () => {
    start();
    const w = watch(async () => null);
    await vi.advanceTimersByTimeAsync(2_000);
    sleep(2 * HOUR);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(w.reads).toHaveBeenCalledTimes(2);
    expect(w.apply).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a read that was out when the lid closed: its proof counts, and its failure is asked again', async () => {
    start();
    let answer!: (e: LiveEvent | null) => void, fail!: (e: unknown) => void, round = 0;
    const first = watch(() => new Promise((yes) => { answer = yes; }));
    await vi.advanceTimersByTimeAsync(1_000);
    sleep(2 * HOUR);
    answer(delivered); await vi.advanceTimersByTimeAsync(0);
    expect(first.apply).toHaveBeenCalledTimes(1);
    const second = watch(() => (round++ === 0 ? new Promise((_y, no) => { fail = no; }) : Promise.resolve(delivered)));
    await vi.advanceTimersByTimeAsync(1_000);
    sleep(2 * HOUR);
    fail(new Error('the box was asleep')); await vi.advanceTimersByTimeAsync(5_000);
    expect(second.apply).toHaveBeenCalledTimes(1);
  });

  it('a clock set back changes nothing: the reads stay bounded', async () => {
    start();
    const w = watch(async () => null);
    vi.setSystemTime(NOW - HOUR);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(w.reads).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount(), 'over after its minute, not after an hour').toBe(0);
  });
});

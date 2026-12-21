/**
 * On the Mac the window hides instead of closing and the box runs on. One place
 * decides what a close does: this guard. During a call (ringing, connecting,
 * live or reconnecting) the window stays visible and the call question asks;
 * confirming ends the call the way End does, once, and then hides; staying
 * changes nothing. With no call the window hides at once. A page that does not
 * answer never hides anything: the host has already kept the window open.
 */
import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createCallQuitGuard, type ClosableWindow } from '../src/control/quitGuard';

function fakeWindow() {
  let handler: ((event: { preventDefault(): void }) => void | Promise<void>) | null = null;
  const win: ClosableWindow & { destroyed: number; listening: () => boolean; close: () => Promise<boolean> } = {
    destroyed: 0,
    onCloseRequested: async (h) => { handler = h; return () => { handler = null; }; },
    destroy: async () => { win.destroyed += 1; },
    listening: () => handler !== null,
    close: async () => {
      if (!handler) { await win.destroy(); return true; }
      let prevented = false;
      await handler({ preventDefault: () => { prevented = true; } });
      if (!prevented) await win.destroy();
      return !prevented;
    },
  };
  return win;
}

function setup(phase: string | null) {
  const win = fakeWindow();
  const hide = vi.fn(async () => {});
  const endCall = vi.fn(async () => {});
  const [inCall, setInCall] = createSignal<string | null>(phase === null ? null : 'Robin');
  let guard!: ReturnType<typeof createCallQuitGuard>;
  const stop = createRoot((dispose) => {
    guard = createCallQuitGuard(inCall, () => win, () => ({ hide, endCall }));
    return dispose;
  });
  return { win, hide, endCall, guard, setInCall, stop };
}

describe('closing the window while the box keeps running (Mac)', () => {
  it.each(['ringing', 'connecting', 'live', 'reconnecting'])('a %s call keeps the window visible and asks', async (phase) => {
    const s = setup(phase);
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    expect(await s.win.close()).toBe(false);
    expect(s.guard.asking()).toBe('Robin');
    expect(s.hide).not.toHaveBeenCalled();
    expect(s.endCall).not.toHaveBeenCalled();
    expect(s.win.destroyed).toBe(0);
    s.stop();
  });

  it('confirming ends the call once, the way End does, and then hides (never quits)', async () => {
    const s = setup('live');
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    await s.win.close();
    const order: string[] = [];
    s.endCall.mockImplementation(async () => { order.push('end'); });
    s.hide.mockImplementation(async () => { order.push('hide'); });
    s.guard.quit();
    s.guard.quit();
    await vi.waitFor(() => expect(s.hide).toHaveBeenCalledTimes(1));
    expect(s.endCall).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['end', 'hide']);
    expect(s.win.destroyed).toBe(0);
    expect(s.guard.asking()).toBeNull();
    s.stop();
  });

  it('staying leaves the call and the window alone', async () => {
    const s = setup('live');
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    await s.win.close();
    s.guard.stay();
    await Promise.resolve();
    expect(s.guard.asking()).toBeNull();
    expect(s.endCall).not.toHaveBeenCalled();
    expect(s.hide).not.toHaveBeenCalled();
    expect(s.win.destroyed).toBe(0);
    s.stop();
  });

  it('with no call the window hides at once: no question, no End, not destroyed', async () => {
    const s = setup(null);
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    expect(await s.win.close()).toBe(false);
    expect(s.hide).toHaveBeenCalledTimes(1);
    expect(s.guard.asking()).toBeNull();
    expect(s.endCall).not.toHaveBeenCalled();
    expect(s.win.destroyed).toBe(0);
    s.stop();
  });

  it('a call that ends while the question is open: confirming still hides, once', async () => {
    const s = setup('live');
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    await s.win.close();
    s.setInCall(null);
    s.guard.quit();
    await vi.waitFor(() => expect(s.hide).toHaveBeenCalledTimes(1));
    s.stop();
  });
});

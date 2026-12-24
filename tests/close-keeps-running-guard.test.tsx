/**
 * On the Mac the window hides instead of closing and the box runs on. One place
 * decides what a close does: this guard. During a call (ringing, connecting,
 * live or reconnecting) the window stays visible and the call question asks;
 * confirming ends the call the way End does, once, and then hides; staying
 * changes nothing. With no call the window hides without a question. A page that does not
 * answer never hides anything: the host has already kept the window open.
 */
import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { IDLE, type CallView } from '../src/control/call';
import { callToEndOnHide, createCallQuitGuard, missedOnHide, type ClosableWindow } from '../src/control/quitGuard';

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

/** One call per name here: the name is its identity too. */
const named = (who: () => string | null) => () => { const name = who(); return name === null ? null : { key: name, name }; };

function setup(phase: string | null) {
  const win = fakeWindow();
  const hide = vi.fn(async () => {});
  const endCall = vi.fn(async () => {});
  const [inCall, setInCall] = createSignal<string | null>(phase === null ? null : 'Robin');
  let guard!: ReturnType<typeof createCallQuitGuard>;
  const stop = createRoot((dispose) => {
    guard = createCallQuitGuard(named(inCall), () => win, () => ({ hide, endCall }));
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

  it('with no call nothing is asked: what still rings or is being set up ends first, then the window hides', async () => {
    const s = setup(null);
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    const order: string[] = [];
    s.endCall.mockImplementation(async () => { order.push('end'); });
    s.hide.mockImplementation(async () => { order.push('hide'); });
    expect(await s.win.close()).toBe(false);
    await vi.waitFor(() => expect(s.hide).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['end', 'hide']);
    expect(s.guard.asking()).toBeNull();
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

describe('the call the question names ends while another still waits', () => {
  it('the question goes: a press on it never ends the other call, and a new close asks about that one', async () => {
    const s = setup('ringing');
    await vi.waitFor(() => expect(s.win.listening()).toBe(true));
    await s.win.close();
    expect(s.guard.asking()).toBe('Robin');
    s.setInCall('Kim');
    expect(s.guard.asking()).toBeNull();
    // The press that was already on its way.
    s.guard.quit();
    await Promise.resolve();
    expect(s.endCall).not.toHaveBeenCalled();
    expect(s.hide).not.toHaveBeenCalled();
    await s.win.close();
    expect(s.guard.asking()).toBe('Kim');
    s.guard.quit();
    await vi.waitFor(() => expect(s.hide).toHaveBeenCalledTimes(1));
    expect(s.endCall).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('the same person ringing again is another call; the same call with a new name for them is not', async () => {
    const win = fakeWindow();
    const [now, setNow] = createSignal<{ key: string; name: string } | null>({ key: 'robin:1', name: 'Robin' });
    let guard!: ReturnType<typeof createCallQuitGuard>;
    const stop = createRoot((dispose) => { guard = createCallQuitGuard(now, () => win, () => ({ hide: async () => {}, endCall: async () => {} })); return dispose; });
    await vi.waitFor(() => expect(win.listening()).toBe(true));
    await win.close();
    setNow({ key: 'robin:1', name: 'Robin R.' });
    expect(guard.asking()).toBe('Robin R.');
    setNow({ key: 'robin:2', name: 'Robin R.' });
    expect(guard.asking()).toBeNull();
    stop();
  });
});

describe('whose call the close asks about', () => {
  const call = (over: Partial<CallView>): CallView => ({ ...IDLE, ...over });
  const ringing = call({ phase: 'incoming', state: 'ringing', peer: 'robin' });

  it('the call on the card first, else a second one still ringing beside an empty or ended card', () => {
    expect(callToEndOnHide(call({ phase: 'live', state: 'live', peer: 'kim' }), [ringing])?.peer).toBe('kim');
    expect(callToEndOnHide(IDLE, [ringing])?.peer).toBe('robin');
    expect(callToEndOnHide(call({ phase: 'ended', state: 'ended', peer: 'kim' }), [ringing])?.peer).toBe('robin');
  });

  it('the calls beside it are the ones that become missed: never the named one, nor one already turned down', () => {
    const kim = call({ phase: 'incoming', state: 'ringing', peer: 'kim' });
    const live = call({ phase: 'live', state: 'live', peer: 'alex' });
    expect(missedOnHide(live, [ringing, kim])).toEqual([ringing, kim]);
    expect(missedOnHide(IDLE, [ringing, kim])).toEqual([kim]);
    expect(missedOnHide(live, [{ ...ringing, silenced: true }, call({ phase: 'ended', state: 'ended', peer: 'kim' })])).toEqual([]);
    expect(missedOnHide(IDLE, [])).toEqual([]);
  });

  it('nobody when nothing rings or runs', () => {
    expect(callToEndOnHide(IDLE, [])).toBeNull();
    expect(callToEndOnHide(IDLE, [{ ...ringing, silenced: true }])).toBeNull();
    expect(callToEndOnHide(IDLE, [call({ phase: 'ended', state: 'ended', peer: 'robin' })])).toBeNull();
  });
});

describe('one listener for the life of the page', () => {
  /** As the real window: a listener counts only once its promise has resolved, a moment after it was asked for. */
  function slowWindow() {
    const handlers = new Set<(event: { preventDefault(): void }) => void | Promise<void>>();
    const waiting: (() => void)[] = [];
    let asked = 0;
    const win: ClosableWindow = {
      onCloseRequested: (handler) => { asked += 1; return new Promise((resolve) => { waiting.push(() => { handlers.add(handler); resolve(() => { handlers.delete(handler); }); }); }); },
      destroy: vi.fn(async () => {}),
    };
    const close = () => {
      let held = false;
      for (const handler of [...handlers]) void handler({ preventDefault: () => { held = true; } });
      if (!held) void win.destroy();
    };
    return { win, handlers, close, asked: () => asked, attach: async () => { waiting.splice(0).forEach((done) => done()); await Promise.resolve(); await Promise.resolve(); } };
  }
  function start(name: string | null) {
    const w = slowWindow();
    const hide = vi.fn(async () => {});
    const [inCall, setInCall] = createSignal(name);
    let guard!: ReturnType<typeof createCallQuitGuard>;
    const stop = createRoot((dispose) => { guard = createCallQuitGuard(named(inCall), () => w.win, () => ({ hide, endCall: async () => {} })); return dispose; });
    return { ...w, hide, setInCall, guard, stop };
  }

  it('a close right after a call ends, or starts, never destroys the window', async () => {
    const s = start('Robin');
    await s.attach();
    s.setInCall(null);
    s.close();
    expect(s.win.destroy).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(s.hide).toHaveBeenCalledTimes(1));
    s.setInCall('Kim');
    s.close();
    expect(s.win.destroy).not.toHaveBeenCalled();
    expect(s.guard.asking()).toBe('Kim');
    s.stop();
  });

  it('ten calls leave the one listener there was', async () => {
    const s = start(null);
    await s.attach();
    for (let i = 0; i < 10; i++) { s.setInCall('Robin'); s.setInCall(null); await s.attach(); }
    expect(s.asked()).toBe(1);
    expect(s.handlers.size).toBe(1);
    s.stop();
    expect(s.handlers.size).toBe(0);
  });

  it('a page that goes before its listener is there drops it when it comes', async () => {
    const s = start(null);
    s.stop();
    await s.attach();
    expect(s.handlers.size).toBe(0);
  });
});

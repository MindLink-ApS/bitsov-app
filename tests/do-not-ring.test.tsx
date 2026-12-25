// "Ring ikke" (UX-RT 467, proposals 1 and 2): a person can be left in peace from calls on this
// device for an hour, until 7 in the morning, or until they let calls ring again. While on, nothing
// rings, bounces or pops up; the call still shows and still counts as missed. The app's own mute is
// about messages only, and says so. Repeated calls from one person ring quietly, and missed ones fold.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { render } from 'solid-js/web';
import {
  createDoNotRing, createRepeatRings, doNotRingActive, doNotRingUntil, foldMissed,
  DO_NOT_RING_CHECK_MS, DO_NOT_RING_HOUR_MS, DO_NOT_RING_KEY, MISSED_FOLD_MS, REPEAT_RING_QUIET_MS,
} from '../src/control/doNotRing';
import { setLanguagePref, t } from '../src/i18n';

const native = vi.hoisted(() => ({ isFocused: vi.fn(), isPermissionGranted: vi.fn(), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(), registerActionTypes: vi.fn(), show: vi.fn(), unminimize: vi.fn(), setFocus: vi.fn(), setBadgeCount: vi.fn(), requestUserAttention: vi.fn(), onCloseRequested: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => {
  const api = await original<typeof import('@tauri-apps/api/core')>();
  return { ...api, invoke: (command: string, args: { options: unknown }) => command === 'plugin:notification|notify' ? native.sendNotification(args.options) : api.invoke(command, args) };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => native }));
vi.mock('@tauri-apps/plugin-notification', () => native);

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const mac = () => { vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh'); };
const away = () => { vi.spyOn(document, 'hasFocus').mockReturnValue(false); };
/** A local time today on this machine's clock. */
const at = (h: number, m = 0, dayOffset = 0) => { const d = new Date(2026, 11, 22 + dayOffset, h, m, 0, 0); return d.getTime(); };
let cleanups: (() => void)[] = [];
const rooted = <T,>(make: () => T): T => createRoot(dispose => { cleanups.push(dispose); return make(); });

beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear();
  localStorage.setItem('bitsov.notifications.enabled', 'true'); localStorage.setItem('bitsov.notifications.asked', 'true');
  native.isFocused.mockResolvedValue(false); native.isPermissionGranted.mockResolvedValue(true);
  native.onAction.mockResolvedValue({ unregister: vi.fn() }); native.setBadgeCount.mockResolvedValue(undefined); native.requestUserAttention.mockResolvedValue(undefined);
  native.onCloseRequested.mockResolvedValue(() => {});
});
afterEach(() => { for (const c of cleanups) c(); cleanups = []; setLanguagePref('en'); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('when it ends', () => {
  it('one hour is one hour; "until 7" is the next 07:00; "until I let calls ring again" has no end', () => {
    expect(doNotRingUntil('hour', at(22, 10))).toBe(at(23, 10));
    expect(doNotRingUntil('morning', at(22, 10))).toBe(at(7, 0, 1));
    // After midnight, "until 7" is this morning, not the next.
    expect(doNotRingUntil('morning', at(2, 30))).toBe(at(7));
    expect(doNotRingUntil('morning', at(7, 0))).toBe(at(7, 0, 1));
    expect(doNotRingUntil('manual', at(9))).toBeNull();
  });

  it('anything that does not add up rings: a clock set back, an end too far away, a damaged choice', () => {
    const hour = { kind: 'hour' as const, from: at(22), until: at(23) };
    expect(doNotRingActive(hour, at(22, 30))).toBe(true);
    expect(doNotRingActive(hour, at(23))).toBe(false);
    expect(doNotRingActive(hour, at(21, 59))).toBe(false);
    expect(doNotRingActive({ ...hour, until: at(23) + 1 }, at(22, 30))).toBe(false);
    expect(doNotRingActive({ kind: 'morning', from: at(22), until: at(7, 0, 2) }, at(23))).toBe(false);
    expect(doNotRingActive({ kind: 'hour', from: at(22), until: null }, at(22, 1))).toBe(false);
    expect(doNotRingActive({ kind: 'manual', from: at(22), until: null }, at(9, 0, 30))).toBe(true);
    expect(doNotRingActive(null, at(1))).toBe(false);
  });
});

describe('the night the clocks go back', () => {
  const zone = process.env.TZ;
  beforeEach(() => { process.env.TZ = 'Europe/Copenhagen'; });
  afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  // Clocks go back an hour in the night to 25 October 2026: a day later is 25 hours.
  it.each([[7, 0, 25], [7, 30, 24.5], [22, 0, 10]])('"until 7" chosen at %i:%i lasts until 07:00 the next morning', (h, m, hours) => {
    const from = new Date(2026, 9, 24, h, m).getTime();
    const until = doNotRingUntil('morning', from)!;
    expect(until - from).toBe(hours * DO_NOT_RING_HOUR_MS);
    const state = { kind: 'morning' as const, from, until };
    expect(doNotRingActive(state, from)).toBe(true);
    expect(doNotRingActive(state, until - 1)).toBe(true);
    expect(doNotRingActive(state, until)).toBe(false);
    // Still only the next 07:00: a stored end after it is damaged.
    expect(doNotRingActive({ ...state, until: until + 1 }, from)).toBe(false);
  });
  it('the night the clocks go forward: an end after the next 07:00 is damaged, though within 24 hours', () => {
    const from = new Date(2026, 2, 28, 7, 0).getTime();
    const until = doNotRingUntil('morning', from)!;
    expect(until - from).toBe(23 * DO_NOT_RING_HOUR_MS);
    expect(doNotRingActive({ kind: 'morning', from, until }, from + 1)).toBe(true);
    expect(doNotRingActive({ kind: 'morning', from, until: until + DO_NOT_RING_HOUR_MS }, from + 1)).toBe(false);
  });
});

describe('the stored choice', () => {
  it('outlives a restart, and ends at its time with nothing else happening', () => {
    vi.useFakeTimers(); vi.setSystemTime(at(22, 0));
    const first = rooted(() => createDoNotRing());
    first.set('hour');
    expect(first.on()).toBe(true);
    const restarted = rooted(() => createDoNotRing());
    expect(restarted.on()).toBe(true);
    expect(restarted.state()).toMatchObject({ kind: 'hour', until: at(23) });
    vi.advanceTimersByTime(DO_NOT_RING_HOUR_MS - DO_NOT_RING_CHECK_MS);
    expect(restarted.on()).toBe(true);
    vi.advanceTimersByTime(DO_NOT_RING_CHECK_MS);
    expect(restarted.on()).toBe(false);
    expect(localStorage.getItem(DO_NOT_RING_KEY)).toBeNull();
  });

  it('a sleep past its end: it rings at the first look, before any timer runs', () => {
    let clock = at(23, 30);
    const dnd = rooted(() => createDoNotRing({ now: () => clock }));
    dnd.set('morning');
    expect(dnd.on()).toBe(true);
    clock = at(7, 1, 1); // The Mac slept through the night; no timer has fired.
    expect(dnd.on()).toBe(false);
    expect(dnd.state()).toBeNull();
    // A restart after the sleep finds it over too.
    expect(rooted(() => createDoNotRing({ now: () => clock })).on()).toBe(false);
  });

  it('a clock set back to before it was chosen ends it; it never stays quiet for that', () => {
    let clock = at(22);
    const dnd = rooted(() => createDoNotRing({ now: () => clock }));
    dnd.set('hour');
    clock = at(20);
    expect(dnd.on()).toBe(false);
    clock = at(22, 30);
    expect(dnd.on()).toBe(false);
  });

  it('only a choice made in so many words lasts until calls may ring again; a damaged one rings', () => {
    let clock = at(9);
    const dnd = rooted(() => createDoNotRing({ now: () => clock }));
    dnd.set('manual');
    clock = at(9, 0, 40);
    expect(dnd.on()).toBe(true);
    dnd.clear();
    expect(dnd.on()).toBe(false);
    for (const bad of ['{', 'null', '{"kind":"forever","from":1,"until":null}', '{"kind":"hour","from":"x","until":2}', '{"kind":"manual","from":1}']) {
      localStorage.setItem(DO_NOT_RING_KEY, bad);
      expect(rooted(() => createDoNotRing({ now: () => clock })).on(), bad).toBe(false);
    }
  });
});

describe('a limit on this side for repeated calls', () => {
  it('the same person again within 30 seconds rings quietly; a flood stays quiet; others still ring', () => {
    let clock = 1_000_000;
    const r = createRepeatRings(() => clock);
    expect(r.quiet('A', 'c1')).toBe(false);
    clock += 5_000; expect(r.quiet('a', 'c2')).toBe(true);
    expect(r.quiet('b', 'k1')).toBe(false);
    clock += REPEAT_RING_QUIET_MS - 1; expect(r.quiet('a', 'c3')).toBe(true);
    // Asked again later, a call keeps the answer it got when it first rang.
    clock += 10 * REPEAT_RING_QUIET_MS; expect(r.quiet('a', 'c2')).toBe(true);
    expect(r.quiet('a', 'c4')).toBe(false);
  });

  it('missed calls from one person close together fold into one row with how many; none is dropped', () => {
    const row = (callId: string, minute: number, media: 'audio' | 'video' = 'audio') =>
      ({ id: `missed:p:${callId}`, callId, peer: 'p', at: minute * 60_000, media, type: 'missed-call' as const, unread: true });
    const folded = foldMissed([row('a', 0), row('b', 1), row('c', 2), row('d', 2, 'video'), row('e', 2 + MISSED_FOLD_MS / 60_000 + 1)]);
    expect(folded.map(f => [f.count, f.callIds])).toEqual([[3, ['a', 'b', 'c']], [1, ['d']], [1, ['e']]]);
    expect(folded[0].at).toBe(2 * 60_000);
  });
});

describe('what the app does about calls', () => {
  it('the app mute is about messages: its words say so, and a call still rings, bounces and is told missed', async () => {
    mac(); away();
    const { createMessageNotifications } = await import('../src/control/messageNotifications');
    expect(t('notificationMute')).toBe('Mute message notifications');
    setLanguagePref('da');
    expect(t('notificationMute')).toBe('Slå notifikationer om beskeder fra');
    setLanguagePref('en');
    const n = createMessageNotifications();
    n.setMuted(true);
    n.message({ id: 'm', kind: 0, sender: 'peer', recipient: 'me', timestamp: 1, plaintext: 'x', payment_amount_msat: 2000 }, 'me', 'Robin');
    n.call('c1', 'Robin', () => true, vi.fn());
    n.missedCall('peer:c0', 'Robin');
    await flush();
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
    expect(native.sendNotification.mock.calls.map(([o]) => o.body).sort()).toEqual(['Robin is calling\nDeclining is free.', 'You missed a call from Robin']);
    n.dispose();
  });

  it('while calls do not ring: no bounce, no ring banner, no missed banner; messages are not touched; it rings again once over', async () => {
    vi.useFakeTimers();
    mac(); away();
    const { createMessageNotifications, DOCK_BOUNCE_EVERY_MS } = await import('../src/control/messageNotifications');
    let quiet = true;
    const n = createMessageNotifications({ callsQuiet: () => quiet });
    n.call('c1', 'Robin', () => true, vi.fn());
    n.missedCall('peer:c0', 'Robin');
    n.message({ id: 'm', kind: 0, sender: 'peer', recipient: 'me', timestamp: 1, plaintext: 'x', payment_amount_msat: 2000 }, 'me', 'Robin');
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS * 3);
    expect(native.requestUserAttention).not.toHaveBeenCalled();
    expect(native.sendNotification.mock.calls.map(([o]) => o.body)).toEqual(['Robin sent you a message']);
    quiet = false;
    n.call('c2', 'Kim', () => true, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
    n.dispose();
  });
});

// Through the real shell: the ringing card, Settings and the line that says it is on.
async function shell() {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  mac(); vi.stubGlobal('isTauri', true);
  const source = sampleSource({ firstLiveMs: 1e9 });
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  const mount = document.createElement('div'); document.body.append(mount);
  const dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  cleanups.push(() => { dispose(); mount.remove(); });
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  const ring = (sender: string, callId: string, id = `offer-${callId}`) => live({ type: 'message', room_id: null, message: { id, kind: 400, sender, recipient: SAMPLE_OWN_ID, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, media: 'audio', sdp: 'private-sdp' }), payment_amount_msat: 2000 } });
  const $ = <T extends Element = HTMLElement>(s: string) => mount.querySelector<T>(s);
  return { ring, root: mount, $ };
}
const robin = 'a'.repeat(64), kim = 'b'.repeat(64);
const ringtones = (play: { mock: { contexts: unknown[] } }) => play.mock.contexts.filter((a) => a instanceof HTMLAudioElement && a.loop);

describe('through the real shell', () => {
  it.each(['en', 'da'] as const)('Stop the sound on the ringing card quiets it; "Do not ring for an hour" then keeps the next call quiet (%s)', async lang => {
    setLanguagePref(lang);
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    away();
    const { ring, $ } = await shell();
    ring(robin, 'c'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-stop-sound]')).not.toBeNull());
    const stop = $<HTMLButtonElement>('[data-call-stop-sound]')!;
    expect(stop.textContent).toBe(lang === 'en' ? 'Stop the sound' : 'Stop lyden');
    const tone = ringtones(play)[0] as HTMLAudioElement;
    expect(tone).toBeDefined();
    stop.click(); await flush();
    expect(pause.mock.contexts).toContain(tone);
    expect($('[data-call-panel="incoming"]')).not.toBeNull();
    expect($('[data-call-stop-sound]')).toBeNull();
    const hour = $<HTMLButtonElement>('[data-call-do-not-ring-hour]')!;
    expect(hour.textContent).toBe(lang === 'en' ? 'Do not ring for an hour' : 'Ring ikke i en time');
    hour.click(); await flush();
    // On: the app says so, with one press to end it.
    const bar = $('[data-do-not-ring-on]')!;
    expect(bar.textContent).toMatch(lang === 'en' ? /^Calls will not ring until \d/ : /^Opkald ringer ikke før kl\. \d/);
    expect($<HTMLButtonElement>('[data-do-not-ring-end]')!.textContent).toBe(lang === 'en' ? 'Let calls ring again' : 'Lad det ringe igen');
    const before = ringtones(play).length;
    native.requestUserAttention.mockClear();
    ring(kim, 'd'.repeat(32)); await flush();
    await vi.waitFor(() => expect($(`[data-call-panel="incoming"]`)).not.toBeNull());
    await new Promise(r => setTimeout(r, 50)); await flush();
    expect(ringtones(play).length).toBe(before);
    expect(native.requestUserAttention).not.toHaveBeenCalled();
    // One press ends it.
    $<HTMLButtonElement>('[data-do-not-ring-end]')!.click(); await flush();
    expect($('[data-do-not-ring-on]')).toBeNull();
    expect(localStorage.getItem(DO_NOT_RING_KEY)).toBeNull();
  });

  // The question after a typed password holds the focus and answers Escape itself. One Escape does one thing.
  // The Escape stack remembers when a ringtone last stopped: these run on a clock far behind the real one,
  // a minute on for each test, so that nothing an earlier test left counts in them and nothing they leave
  // counts later. It moves only when the test says so (vi.waitFor moves it a little).
  let then = new Date(2026, 0, 1, 12).getTime();
  const fixedClock = () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(then += 60_000); };
  const question = async () => {
    const { RememberUnlock } = await import('../src/onboarding/LockedNode');
    const choices: boolean[] = [];
    const host = document.createElement('div'); document.body.append(host);
    const dispose = render(() => <RememberUnlock onChoose={async choice => { choices.push(choice); }} onDone={() => {}} />, host);
    cleanups.push(() => { dispose(); host.remove(); });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.activeElement).toBe(dialog);
    const escape = async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await flush(); };
    return { choices, host, escape };
  };
  it('Escape in the question after unlocking quiets a ring that sounds, and the question stays; the next Escape means not now', async () => {
    fixedClock();
    const { RING_ESCAPE_MS } = await import('../src/control/escapeStack');
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    away();
    const { ring, $ } = await shell();
    ring(robin, 'f'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-stop-sound]')).not.toBeNull());
    const tone = ringtones(play)[0] as HTMLAudioElement;
    // The offer arrives with a later status read: the call already rings, and the question takes the focus.
    const { choices, host, escape } = await question();
    await escape();
    expect(pause.mock.contexts).toContain(tone);
    expect($('[data-call-stop-sound]')).toBeNull();
    expect($('[data-call-panel="incoming"]')).not.toBeNull();
    expect(choices).toEqual([]);
    expect(host.querySelector('[data-remember-yes]')).not.toBeNull();
    // Pressed again at once, it is still the press that quieted the ring.
    await escape();
    expect(choices).toEqual([]);
    expect(host.querySelector('[data-remember-yes]')).not.toBeNull();
    vi.setSystemTime(Date.now() + RING_ESCAPE_MS);
    await escape();
    expect(choices).toEqual([false]);
    expect($('[data-call-panel="incoming"]')).not.toBeNull();
  });
  it('a call that rings quietly under "Do not ring" leaves Escape to the question', async () => {
    fixedClock();
    localStorage.setItem(DO_NOT_RING_KEY, JSON.stringify({ kind: 'manual', from: Date.now() - 1000, until: null }));
    away();
    const { ring, $ } = await shell();
    ring(robin, 'e'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-ring-quiet]')).not.toBeNull());
    const { choices, escape } = await question();
    await escape();
    expect(choices).toEqual([false]);
    expect($('[data-call-panel="incoming"]')).not.toBeNull();
  });

  it.each(['en', 'da'] as const)('Settings: do not ring for an hour, until 7 in the morning, or until I let calls ring again (%s)', async lang => {
    setLanguagePref(lang);
    const { $, root } = await shell();
    root.querySelector<HTMLButtonElement>('[data-tab="general"]')?.click();
    await vi.waitFor(() => expect($('[data-do-not-ring-settings]')).not.toBeNull());
    const choices = [...root.querySelectorAll<HTMLButtonElement>('[data-do-not-ring-choice]')].map(b => b.textContent);
    expect(choices).toEqual(lang === 'en' ? ['One hour', 'Until 7 in the morning', 'Until I let calls ring again'] : ['En time', 'Til kl. 7 om morgenen', 'Til jeg lader det ringe igen']);
    root.querySelector<HTMLButtonElement>('[data-do-not-ring-choice="manual"]')!.click(); await flush();
    expect($('[data-do-not-ring-on]')!.textContent).toMatch(lang === 'en' ? /^Calls will not ring until you let them ring again\./ : /^Opkald ringer ikke, før du lader dem ringe igen\./);
    expect(JSON.parse(localStorage.getItem(DO_NOT_RING_KEY)!)).toMatchObject({ kind: 'manual', until: null });
    expect($('[data-do-not-ring-settings]')!.textContent).not.toMatch(/caller|den, der ringer/i);
  });

  it('a call while it is on: no ringtone, bounce or banner; both buttons still work', async () => {
    localStorage.setItem(DO_NOT_RING_KEY, JSON.stringify({ kind: 'manual', from: Date.now() - 1000, until: null }));
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    away();
    const { ring, $ } = await shell();
    ring(robin, 'e'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    expect($('[data-call-ring-quiet]')!.textContent).toBe('Do not ring is on: this call rings quietly. You can still answer or decline.');
    expect($('[data-call-stop-sound]')).toBeNull();
    expect(ringtones(play)).toHaveLength(0);
    expect(native.requestUserAttention).not.toHaveBeenCalled();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')!.disabled).toBe(false));
    expect($<HTMLButtonElement>('[data-call-decline]')!.disabled).toBe(false);
    await new Promise(r => setTimeout(r, 2_500)); await flush();
    expect(native.sendNotification).not.toHaveBeenCalled();
    expect(native.requestUserAttention).not.toHaveBeenCalled();
  });

  it('the same person ringing again within 30 seconds rings quietly; a third card waits behind one line', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    away();
    const { ring, $, root } = await shell();
    ring(robin, '1'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    const first = play.mock.contexts.length;
    expect(first).toBe(1);
    for (const id of ['2', '3', '4']) { ring(robin, id.repeat(32)); await flush(); }
    await vi.waitFor(() => expect(root.querySelectorAll('[data-waiting-calls] [data-call-panel]').length).toBe(2));
    await new Promise(r => setTimeout(r, 50)); await flush();
    // The repeats rang quietly: not even the soft waiting tone.
    expect(play.mock.contexts.length).toBe(first);
    expect($('[data-waiting-more]')!.textContent).toMatch(/^1 more call waiting\./);
    $<HTMLButtonElement>('[data-waiting-more] button')!.click(); await flush();
    expect(root.querySelectorAll('[data-waiting-calls] [data-call-panel]').length).toBe(3);
  });

  it('a call that rang when the lid closed is over when the page is shown again, and missed at the time it came', async () => {
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const { ring, $ } = await shell();
    const before = Date.now();
    ring(robin, '5'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    const came = Date.now(), clock = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + 2 * 3_600_000);
    window.dispatchEvent(new Event('focus')); await flush();
    expect($('[data-call-panel="incoming"]')).toBeNull();
    expect(pause).toHaveBeenCalled();
    const missed = JSON.parse(localStorage.getItem(`bitsov.missed-calls.${SAMPLE_OWN_ID.toLowerCase()}`) ?? '[]') as { peer: string; at: number }[];
    expect(missed.map(r => r.peer)).toEqual([robin]);
    expect(missed[0].at).toBeGreaterThanOrEqual(before);
    expect(missed[0].at).toBeLessThanOrEqual(came);
  });

  it('a press on the banner of a call behind the line shows that call\'s card and focuses it', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    away();
    const { ring, $, root } = await shell();
    const third = '7'.repeat(64);
    ring(robin, '1'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    for (const [peer, id] of [[kim, '2'], [robin, '3'], [third, '4']]) { ring(peer, id.repeat(32)); await flush(); }
    await vi.waitFor(() => expect($('[data-waiting-more]')!.textContent).toMatch(/^1 more call waiting\./));
    await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalledTimes(3), { timeout: 4_000 });
    const press = native.onAction.mock.calls[0][0];
    press({ actionId: 'tap', notification: { id: native.sendNotification.mock.calls[2][0].id } });
    await vi.waitFor(() => expect(root.querySelectorAll('[data-waiting-calls] [data-call-panel]').length).toBe(3));
    await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelectorAll('[data-waiting-calls] [data-call-panel]')[2]));
  });

  it.each([
    ['en', 1, 'Another call is ringing. It will show as missed.'], ['da', 1, 'Et opkald mere ringer. Det står som ubesvaret bagefter.'],
    ['en', 2, '2 more calls are ringing. They will show as missed.'], ['da', 2, '2 opkald mere ringer. De står som ubesvarede bagefter.'],
  ] as const)('closing the window with other calls waiting says how many, and each is then a missed call (%s, %i)', async (lang, others, line) => {
    setLanguagePref(lang);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    const { ring, $ } = await shell();
    ring(robin, '1'.repeat(32));
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    const waiting = ([[kim, '2'], ['7'.repeat(64), '3']] as const).slice(0, others);
    for (const [peer, id] of waiting) { ring(peer, id.repeat(32)); await flush(); }
    await native.onCloseRequested.mock.calls[0][0]({ preventDefault: () => {} }); await flush();
    const asked = document.querySelector('[data-quit-confirm]')!;
    expect(asked.querySelector('[data-quit-others]')!.textContent).toBe(line);
    asked.querySelector<HTMLButtonElement>('[data-quit-yes]')!.click(); await flush();
    await vi.waitFor(() => expect($('[data-waiting-calls] [data-call-panel]')).toBeNull());
    const missed = JSON.parse(localStorage.getItem(`bitsov.missed-calls.${SAMPLE_OWN_ID.toLowerCase()}`) ?? '[]') as { peer: string }[];
    expect(missed.map(r => r.peer)).toEqual(waiting.map(([peer]) => peer));
  });

  it.each(['en', 'da'] as const)('missed calls from one person close together show as one row with how many (%s)', async lang => {
    setLanguagePref(lang);
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    const now = Date.now();
    localStorage.setItem(`bitsov.missed-calls.${SAMPLE_OWN_ID.toLowerCase()}`, JSON.stringify(['x1', 'x2', 'x3'].map((callId, i) =>
      ({ id: `missed:${robin}:${callId}`, callId, peer: robin, at: now - 120_000 + i * 20_000, media: 'audio', type: 'missed-call', unread: true }))));
    const { root } = await shell();
    await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${robin}"]`)).not.toBeNull());
    root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click(); await flush();
    await vi.waitFor(() => expect(root.querySelector('[data-missed-call]')).not.toBeNull());
    expect(root.querySelectorAll('[data-missed-call]')).toHaveLength(1);
    expect(root.querySelector('[data-missed-call] .bubble')!.textContent).toBe(lang === 'en' ? 'Missed voice call ×3' : 'Ubesvaret lydopkald ×3');
  });
});

describe('the menu-bar item', () => {
  it('tells the host whether calls ring, and its press turns "Ring ikke" on for an hour or ends it', async () => {
    const { linkDoNotRingToMenuBar, DO_NOT_RING_EVENT } = await import('../src/control/DoNotRingPanel');
    let clock = at(22);
    const sent: boolean[] = [];
    let press: ((p: { payload: unknown }) => void) | null = null;
    const dnd = rooted(() => {
      const d = createDoNotRing({ now: () => clock });
      linkDoNotRingToMenuBar(d, {
        invoke: async (cmd: string, args: { on: boolean }) => { expect(cmd).toBe('tray_ring_state'); sent.push(args.on); },
        listen: async (event: string, handler: (p: { payload: unknown }) => void) => { expect(event).toBe(DO_NOT_RING_EVENT); press = handler; return () => {}; },
      });
      return d;
    });
    await flush();
    expect(sent).toEqual([false]);
    press!({ payload: 'hour' }); await flush();
    expect(dnd.state()).toMatchObject({ kind: 'hour', until: at(23) });
    expect(sent).toEqual([false, true]);
    press!({ payload: 'off' }); await flush();
    expect(dnd.on()).toBe(false);
    expect(sent).toEqual([false, true, false]);
    // Anything else from the host does nothing.
    press!({ payload: 'forever' }); await flush();
    expect(dnd.on()).toBe(false);
    void clock;
  });
});

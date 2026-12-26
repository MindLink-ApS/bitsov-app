// A Mac with the window hidden or in the background behaves like a desktop messenger:
// it asks for notifications once at first run, keeps a Dock badge, does not mark the open
// chat read while nobody looks, groups banners per contact, and rings a call with sound,
// a Dock bounce and what answering costs at most.
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { resetMicOfferForTests } from '../src/control/MicOffer';
import { render } from 'solid-js/web';
import { CALL_PRICE_WAIT_MS, createMessageNotifications, DOCK_BOUNCE_EVERY_MS, PHONE_NOTIFY_COOLDOWN_MS } from '../src/control/messageNotifications';
import { setLanguagePref } from '../src/i18n';
const native = vi.hoisted(() => ({ isFocused: vi.fn(), isPermissionGranted: vi.fn(), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(), registerActionTypes: vi.fn(), show: vi.fn(), unminimize: vi.fn(), setFocus: vi.fn(), setBadgeCount: vi.fn(), requestUserAttention: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => {
  const api = await original<typeof import('@tauri-apps/api/core')>();
  return { ...api, invoke: (command: string, args: { options: unknown }) => command === 'plugin:notification|notify' ? native.sendNotification(args.options) : api.invoke(command, args) };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => native }));
vi.mock('@tauri-apps/plugin-notification', () => native);
let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
const mac = () => { vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh'); };
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); resetMicOfferForTests();
  localStorage.setItem('bitsov.notifications.enabled', 'true'); localStorage.setItem('bitsov.notifications.asked', 'true');
  native.isFocused.mockResolvedValue(false); native.isPermissionGranted.mockResolvedValue(true); native.requestPermission.mockResolvedValue('granted');
  native.onAction.mockResolvedValue({ unregister: vi.fn() }); native.setBadgeCount.mockResolvedValue(undefined); native.requestUserAttention.mockResolvedValue(undefined);
});
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); mount = undefined; setLanguagePref('en'); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const message = { id: 'm', kind: 0, sender: 'peer', recipient: 'me', timestamp: 1, plaintext: 'SECRET content', payment_amount_msat: 2000 };
const bodies = () => native.sendNotification.mock.calls.map(([o]) => o.body as string);

async function shell(tune?: (source: ReturnType<typeof import('../src/control/sample').sampleSource>) => void) {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  mac(); vi.stubGlobal('isTauri', true);
  const source = sampleSource({ firstLiveMs: 1e9 });
  tune?.(source);
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  return { live: (m: Partial<typeof message>) => live({ type: 'message', room_id: null, message: { ...message, recipient: SAMPLE_OWN_ID, timestamp: Date.now(), ...m } }), root: mount! };
}

// 1 · Permission at first run
it.each(['en', 'da'] as const)('a Mac offers notifications once at first run (%s), asks the OS only on a tap, and can be skipped', async lang => {
  setLanguagePref(lang); localStorage.clear(); native.isFocused.mockResolvedValue(true);
  const { root } = await shell();
  await vi.waitFor(() => expect(root.querySelector('[data-notification-enable]')).not.toBeNull());
  expect(native.requestPermission).not.toHaveBeenCalled();
  const skip = [...root.querySelectorAll<HTMLButtonElement>('[data-notification-settings] button')].find(b => b.textContent === (lang === 'en' ? 'Not now' : 'Ikke nu'))!;
  skip.click(); await flush();
  expect(root.querySelector('[data-notification-enable]')).toBeNull();
  expect(native.requestPermission).not.toHaveBeenCalled();
  // Skipped stays skipped on the next start.
  const again = createMessageNotifications(); await again.checkPermission();
  expect(again.offerOnMac()).toBe(false); again.dispose();
});
it('the first-run offer is for the Mac only, and gone once answered', async () => {
  localStorage.clear(); native.isPermissionGranted.mockResolvedValue(false);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  const win = createMessageNotifications(); await win.checkPermission();
  expect(win.offerOnMac()).toBe(false); win.dispose();
  mac();
  const n = createMessageNotifications(); await n.checkPermission();
  expect(n.offerOnMac()).toBe(true);
  await n.request(); expect(native.requestPermission).toHaveBeenCalledOnce();
  expect(n.offerOnMac()).toBe(false); n.dispose();
});

// 2 · Dock badge
it('a Mac Dock badge shows the unread total and clears when it is all read; never on other systems', async () => {
  mac();
  const n = createMessageNotifications();
  // The first call always reaches the system: a badge left from before is cleared.
  n.badge(0); n.badge(3); n.badge(3); n.badge(5); n.badge(0); await flush();
  expect(native.setBadgeCount.mock.calls).toEqual([[undefined], [3], [5], [undefined]]);
  n.dispose();
  native.setBadgeCount.mockClear();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
  const linux = createMessageNotifications(); linux.badge(2); await flush();
  expect(native.setBadgeCount).not.toHaveBeenCalled(); linux.dispose();
  const phone = createMessageNotifications({ mobile: true }); phone.badge(2); await flush();
  expect(native.setBadgeCount).not.toHaveBeenCalled(); phone.dispose();
});

it('a Mac Dock badge is cleared when the shell goes away (the box locks), and a new shell starts from the system', async () => {
  mac();
  const before = createMessageNotifications();
  before.badge(4); await flush();
  before.dispose(); await flush();
  expect(native.setBadgeCount).toHaveBeenLastCalledWith(undefined);
  native.setBadgeCount.mockClear();
  before.badge(2); await flush();
  expect(native.setBadgeCount).not.toHaveBeenCalled();
  const after = createMessageNotifications();
  after.badge(0); await flush();
  expect(native.setBadgeCount.mock.calls).toEqual([[undefined]]);
  after.dispose();
});

// The "N new" line holds the reading place: history that loads after it, new arrivals and the
// bottom scroll do not pull the chat away, until the person scrolls or sends.
async function heldPlace(tune?: Parameters<typeof shell>[0]) {
  const robin = 'a'.repeat(64), kim = 'b'.repeat(64);
  const scrolls: number[] = [];
  const intoView = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, o?: ScrollToOptions | number) { if (this.matches('[data-stream]') && typeof o === 'object') scrolls.push(o.top ?? -1); });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: intoView });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(9999);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.matches('[data-unread-divider]') ? 500 : this.matches('[data-stream]') ? 100 : 0;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
  const { live, root } = await shell(tune);
  await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${kim}"]`)).not.toBeNull());
  root.querySelector<HTMLButtonElement>(`[data-track="peer:${kim}"]`)!.click(); await flush();
  live({ id: 'u-1', sender: robin, timestamp: Date.now() + 1 }); live({ id: 'u-2', sender: robin, timestamp: Date.now() + 2 }); await flush();
  // Opening the chat reads its history after the line is drawn.
  const opened = scrolls.length;
  root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click();
  await vi.waitFor(() => expect(root.querySelector('[data-unread-divider]')).not.toBeNull());
  await flush(); await new Promise(r => setTimeout(r, 50)); await flush();
  return { live, root, robin, scrolls, intoView, opened };
}
it('the "N new" line holds its place while history loads and new messages arrive, with the thread\'s own scroll', async () => {
  const { live, robin, scrolls, intoView, opened } = await heldPlace();
  expect(scrolls[scrolls.length - 1]).toBe(400);
  live({ id: 'u-3', sender: robin, timestamp: Date.now() + 3 }); await flush(); await new Promise(r => setTimeout(r, 0)); await flush();
  expect(scrolls[scrolls.length - 1]).toBe(400);
  expect(scrolls.slice(opened)).toContain(400);
  expect(scrolls.slice(opened)).not.toContain(9999);
  expect(intoView).not.toHaveBeenCalled();
});
it('once the person scrolls, new messages go back to following the bottom', async () => {
  const { live, root, robin, scrolls } = await heldPlace();
  root.querySelector('[data-stream]')!.dispatchEvent(new Event('wheel', { bubbles: true }));
  live({ id: 'u-4', sender: robin, timestamp: Date.now() + 4 }); await flush(); await new Promise(r => setTimeout(r, 0)); await flush();
  expect(scrolls[scrolls.length - 1]).toBe(9999);
});

// 2 + 3 · The open chat while the window is away, through the real shell
it.each(['en', 'da'] as const)('the open chat counts what arrives while the window is away, then shows "N new" (%s)', async lang => {
  setLanguagePref(lang);
  const robin = 'a'.repeat(64);
  const { live, root } = await shell();
  await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${robin}"]`)).not.toBeNull());
  root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click(); await flush();
  expect(root.querySelector(`[data-track="peer:${robin}"]`)!.getAttribute('aria-current')).toBe('true');
  // Window in front: an arrival in the open chat is read at once.
  live({ id: 'seen-1', sender: robin }); await flush();
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)).toBeNull();
  // Window hidden: two arrive and stay unread, with the Dock badge counting them.
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  window.dispatchEvent(new Event('blur')); await flush();
  live({ id: 'away-1', sender: robin, timestamp: Date.now() + 1 }); live({ id: 'away-2', sender: robin, timestamp: Date.now() + 2 }); await flush();
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)?.textContent).toBe('2');
  await vi.waitFor(() => expect(native.setBadgeCount).toHaveBeenLastCalledWith(2));
  expect(root.querySelector('[data-unread-divider]')).toBeNull();
  // Shown again: the divider sits right before the first one that came while away, and all is read.
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus')); await flush();
  const divider = root.querySelector<HTMLElement>('[data-unread-divider]');
  expect(divider?.textContent).toBe(lang === 'en' ? '2 new' : '2 nye');
  expect(divider?.getAttribute('data-unread-divider')).toBe('away-1');
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)).toBeNull();
  await vi.waitFor(() => expect(native.setBadgeCount).toHaveBeenLastCalledWith(undefined));
});

// 4 · Grouped message banners
it.each(['en', 'da'] as const)('a Mac groups message banners per contact (%s): one, then one that says how many', async lang => {
  setLanguagePref(lang); mac();
  let clock = 1_000_000;
  const n = createMessageNotifications({ now: () => clock });
  for (let i = 0; i < 20; i++) { n.message({ ...message, id: `r-${i}` }, 'me', 'Robin'); clock += 100; await flush(); }
  // A repeat of one already counted is not counted again.
  n.message({ ...message, id: 'r-3' }, 'me', 'Robin'); await flush();
  n.message({ ...message, id: 'k-1', sender: 'other' }, 'me', 'Kim'); await flush();
  expect(bodies()).toEqual(lang === 'en' ? ['Robin sent you a message', 'Kim sent you a message'] : ['Robin har sendt dig en besked', 'Kim har sendt dig en besked']);
  clock += PHONE_NOTIFY_COOLDOWN_MS; n.message({ ...message, id: 'r-late' }, 'me', 'Robin'); await flush();
  expect(bodies()[2]).toBe(lang === 'en' ? 'Robin sent you 20 new messages' : 'Robin har sendt dig 20 nye beskeder');
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toMatch(/SECRET|2000|sat/);
  n.dispose();
});
it('a grouped banner that was not shown (window in front) does not hold back the next one', async () => {
  mac(); let clock = 1_000_000;
  const n = createMessageNotifications({ now: () => clock });
  native.isFocused.mockResolvedValue(true); n.message({ ...message, id: 'a' }, 'me', 'Robin'); await flush();
  native.isFocused.mockResolvedValue(false); clock += 1_000; n.message({ ...message, id: 'b' }, 'me', 'Robin'); await flush();
  expect(bodies()).toEqual(['Robin sent you a message']);
  n.dispose();
});

// 5 · Call banner
it.each([
  ['en', 3000, 'Robin is calling\nAt most 3 sats to answer. Declining is free.'],
  ['da', 3000, 'Robin ringer\nHøjst 3 sats for at tage den. Afvis er gratis.'],
  ['en', null, 'Robin is calling\nDeclining is free.'],
  ['da', null, 'Robin ringer\nAfvis er gratis.'],
] as const)('a Mac call banner (%s, ceiling %s) has a sound and says what answering costs at most', async (lang, ceiling, body) => {
  setLanguagePref(lang); mac();
  const { amount } = await import('../src/control/format');
  const n = createMessageNotifications();
  // No figure at all (a free reply, or none read): no ceiling to wait for.
  n.call('c1', 'Robin', () => true, vi.fn(), ceiling === null ? undefined : () => amount(ceiling, 'up')); await flush();
  const payload = native.sendNotification.mock.calls[0][0];
  expect(payload.body).toBe(body);
  expect(payload.sound).toBe('NSUserNotificationDefaultSoundName');
  for (const line of body.split('\n')) expect(line.split(/\s+/).length).toBeLessThanOrEqual(12);
  n.dispose();
});
// The window is away: hidden or not in front (the page's own focus, read at once, no system round trip).
const away = () => vi.spyOn(document, 'hasFocus').mockReturnValue(false);
const INFORMATIONAL = 2; // UserAttentionType.Informational: one bounce. Critical bounces on, and null cannot stop it on macOS.
it('a ringing call bounces the Dock at once, once per few seconds while it rings, never with a bounce that cannot be stopped', async () => {
  vi.useFakeTimers();
  try {
    mac(); away(); let ringing = true;
    const n = createMessageNotifications();
    n.call('c1', 'Robin', () => ringing, vi.fn());
    // At once: before any await, so before the banner or its price.
    expect(native.requestUserAttention.mock.calls).toEqual([[INFORMATIONAL]]);
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS);
    expect(native.requestUserAttention.mock.calls).toEqual([[INFORMATIONAL], [INFORMATIONAL]]);
    // Two ring: it goes on until neither does.
    let second = true; n.call('c1b', 'Kim', () => second, vi.fn());
    ringing = false; n.callSettled();
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS);
    const during = native.requestUserAttention.mock.calls.length;
    second = false; n.callSettled();
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS * 5);
    expect(native.requestUserAttention.mock.calls.length).toBe(during);
    // Nothing that would bounce until focus, and no null request (it is a no-op on macOS).
    expect(native.requestUserAttention.mock.calls.every(([t]) => t === INFORMATIONAL)).toBe(true);
    n.dispose();
  } finally { vi.useRealTimers(); }
});
it('a call that ends without anyone settling it stops bouncing on its own, and dispose stops every bounce', async () => {
  vi.useFakeTimers();
  try {
    mac(); away(); let ringing = true;
    const n = createMessageNotifications();
    n.call('c1', 'Robin', () => ringing, vi.fn());
    ringing = false;
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS * 5);
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
    native.requestUserAttention.mockClear();
    n.call('c2', 'Robin', () => true, vi.fn());
    n.dispose();
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS * 5);
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it('no bounce in front, with "Ring ikke" on, or for a call already over; none after it is back in front', async () => {
  vi.useFakeTimers();
  try {
    mac();
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    let quiet = false;
    const n = createMessageNotifications({ callsQuiet: () => quiet });
    n.call('c1', 'Robin', () => true, vi.fn());
    focus.mockReturnValue(false);
    n.call('c2', 'Robin', () => false, vi.fn());
    quiet = true; n.call('c3', 'Robin', () => true, vi.fn()); quiet = false;
    expect(native.requestUserAttention).not.toHaveBeenCalled();
    n.call('c4', 'Robin', () => true, vi.fn());
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
    focus.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(DOCK_BOUNCE_EVERY_MS * 3);
    expect(native.requestUserAttention).toHaveBeenCalledOnce();
    n.dispose();
  } finally { vi.useRealTimers(); }
});
it('a Dock bounce works without notification permission, and its failure is not a notification error', async () => {
  mac(); away(); native.isPermissionGranted.mockResolvedValue(false); native.requestUserAttention.mockRejectedValue(new Error('no'));
  const n = createMessageNotifications(); await n.checkPermission();
  n.call('c1', 'Robin', () => true, vi.fn()); await flush();
  expect(native.requestUserAttention).toHaveBeenCalledOnce();
  expect(native.sendNotification).not.toHaveBeenCalled();
  expect(n.permission()).toBe('denied');
  n.dispose();
});
it('the call banner waits a short while for the figure the card shows, then says it', async () => {
  vi.useFakeTimers();
  try {
    mac(); let figure: string | undefined;
    const n = createMessageNotifications();
    n.call('c1', 'Robin', () => true, vi.fn(), () => figure);
    await vi.advanceTimersByTimeAsync(400);
    expect(native.sendNotification).not.toHaveBeenCalled();
    figure = '3 sats';
    await vi.advanceTimersByTimeAsync(300);
    expect(native.sendNotification).toHaveBeenCalledOnce();
    expect(native.sendNotification.mock.calls[0][0].body).toBe('Robin is calling\nAt most 3 sats to answer. Declining is free.');
    n.dispose();
  } finally { vi.useRealTimers(); }
});
it('a call the card knows has no figure sends its banner at once, without one', async () => {
  vi.useFakeTimers();
  try {
    mac();
    const n = createMessageNotifications();
    n.call('c1', 'Robin', () => true, vi.fn(), () => null);
    await vi.advanceTimersByTimeAsync(0);
    expect(native.sendNotification.mock.calls.map(([o]) => o.body)).toEqual(['Robin is calling\nDeclining is free.']);
    n.dispose();
  } finally { vi.useRealTimers(); }
});
it('with no figure within the wait, the banner goes without it; a call that ends meanwhile gets none', async () => {
  vi.useFakeTimers();
  try {
    mac(); let ringing = true;
    const n = createMessageNotifications();
    n.call('c1', 'Robin', () => true, vi.fn(), () => undefined);
    await vi.advanceTimersByTimeAsync(CALL_PRICE_WAIT_MS - 200);
    expect(native.sendNotification).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(native.sendNotification.mock.calls.map(([o]) => o.body)).toEqual(['Robin is calling\nDeclining is free.']);
    n.call('c2', 'Robin', () => ringing, vi.fn(), () => undefined);
    // A second ring of the same call does not wait twice or send twice.
    n.call('c2', 'Robin', () => ringing, vi.fn(), () => undefined);
    await vi.advanceTimersByTimeAsync(500);
    ringing = false;
    await vi.advanceTimersByTimeAsync(CALL_PRICE_WAIT_MS);
    expect(native.sendNotification).toHaveBeenCalledOnce();
    n.dispose();
  } finally { vi.useRealTimers(); }
});

// 6 · Banner click opens that chat
it('a click on a Mac message banner shows the window and opens that chat', async () => {
  mac(); const open = vi.fn();
  const n = createMessageNotifications();
  n.message(message, 'me', 'Robin', open); await flush();
  const payload = native.sendNotification.mock.calls[0][0];
  expect(payload.id).toBeTypeOf('number'); expect(payload.actionTypeId).toBeUndefined();
  native.onAction.mock.calls[0][0]({ actionId: 'tap', notification: { id: payload.id } }); await flush();
  expect(native.show).toHaveBeenCalledOnce(); expect(native.setFocus).toHaveBeenCalledOnce(); expect(open).toHaveBeenCalledOnce();
  // Only a click on the banner: an action of another banner type does nothing here.
  native.onAction.mock.calls[0][0]({ actionId: 'open-call', notification: { id: payload.id } }); await flush();
  expect(open).toHaveBeenCalledOnce();
  n.dispose();
});
it('through the real shell, a message banner click opens the chat it is about', async () => {
  const robin = 'a'.repeat(64);
  const { live, root } = await shell();
  const kim = `[data-track="peer:${'b'.repeat(64)}"]`;
  await vi.waitFor(() => expect(root.querySelector(kim)).not.toBeNull());
  root.querySelector<HTMLButtonElement>(kim)!.click(); await flush();
  live({ id: 'tap-me', sender: robin }); await flush();
  const payload = native.sendNotification.mock.calls.find(([o]) => o.body === 'Robin sent you a message')?.[0];
  expect(payload?.id).toBeTypeOf('number');
  expect(root.querySelector(`[data-track="peer:${robin}"]`)?.getAttribute('aria-current')).not.toBe('true');
  native.onAction.mock.calls[0][0]({ actionId: 'tap', notification: { id: payload.id } }); await flush();
  await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${robin}"]`)?.getAttribute('aria-current')).toBe('true'));
});
it('through the real shell, a call banner says the most answering costs once the card has read it, a little after the ring', async () => {
  // Their price takes a moment, as a real quote does; nothing about the banner is held here.
  const { live, root } = await shell(source => {
    const quote = source.callQuote.bind(source);
    source.callQuote = async (...args: Parameters<typeof source.callQuote>) => { await new Promise(r => setTimeout(r, 300)); return quote(...args); };
  });
  away();
  live({ id: 'offer', kind: 400, sender: 'a'.repeat(64), plaintext: JSON.stringify({ v: 1, call_id: 'b'.repeat(32), media: 'audio', sdp: 'private-sdp' }) });
  // Sound and bounce start at once; the banner waits for the figure.
  expect(native.requestUserAttention).toHaveBeenCalledWith(2);
  await new Promise(r => setTimeout(r, 100)); await flush();
  expect(native.sendNotification).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalled(), { timeout: 3000 });
  const cost = root.querySelector('[data-call-answer-cost]')!.textContent!;
  const [callLine, moneyLine] = (native.sendNotification.mock.calls[0][0].body as string).split('\n');
  expect(callLine).toMatch(/ is calling$/);
  const figure = /^At most (.+) to answer\. Declining is free\.$/.exec(moneyLine)?.[1];
  expect(figure).toBeTruthy();
  expect(cost).toContain(`at most ${figure} each time`);
  expect(root.querySelector('[data-call-answer-says]')!.textContent).toMatch(/at most .+ in all\.$/);
  expect(JSON.stringify(native.sendNotification.mock.calls)).not.toContain('private-sdp');
});
it('once the person sends, new messages go back to following the bottom', async () => {
  const sent = vi.fn();
  const { live, root, robin, scrolls } = await heldPlace(source => {
    source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
    const send = source.send.bind(source);
    source.send = async (...args: Parameters<typeof source.send>) => { sent(); return send(...args); };
  });
  const input = root.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  input.value = 'hello'; input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
  root.querySelector<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(sent).toHaveBeenCalled());
  live({ id: 'u-5', sender: robin, timestamp: Date.now() + 5 }); await flush(); await new Promise(r => setTimeout(r, 0)); await flush();
  expect(scrolls[scrolls.length - 1]).toBe(9999);
});

// The card knows a call has no figure to say: the banner then goes at once, without one.
const ring = (live: (m: Partial<typeof message>) => void) => live({ id: 'offer', kind: 400, sender: 'a'.repeat(64), plaintext: JSON.stringify({ v: 1, call_id: 'b'.repeat(32), media: 'audio', sdp: 'private-sdp' }) });
it('through the real shell, a free reply rings with a banner at once and no figure, as its card shows none', async () => {
  const { FREE_REPLY_CAPABILITY } = await import('../src/control/callCapabilities');
  const { live, root } = await shell(source => {
    const overview = source.nodeOverview.bind(source);
    source.nodeOverview = async () => { const o = await overview(); return { ...o, capabilities: [...(o.capabilities ?? []), FREE_REPLY_CAPABILITY] }; };
    const peers = source.peers.bind(source);
    source.peers = async () => (await peers()).map(p => p.node_id === 'a'.repeat(64) ? { ...p, connected: true, free_replies: true } : p);
    const quote = source.callQuote.bind(source);
    source.callQuote = async (...args: Parameters<typeof source.callQuote>) => { await new Promise(r => setTimeout(r, 1500)); return quote(...args); };
  });
  await flush(); await new Promise(r => setTimeout(r, 50));
  const rang = Date.now(); ring(live);
  await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalled(), { timeout: 3000 });
  expect(Date.now() - rang).toBeLessThan(1000);
  expect(native.sendNotification.mock.calls[0][0].body).toBe('Robin is calling\nDeclining is free.');
  expect(root.querySelector('[data-call-answer-cost]')).toBeNull();
});
it('through the real shell, a price that cannot be read stops the wait: the banner goes without a figure', async () => {
  const { live, root } = await shell(source => {
    source.callQuote = async () => { await new Promise(r => setTimeout(r, 200)); throw new Error('unreachable'); };
  });
  const rang = Date.now(); ring(live);
  await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalled(), { timeout: 3000 });
  expect(Date.now() - rang).toBeLessThan(1000);
  expect(native.sendNotification.mock.calls[0][0].body).toBe('Robin is calling\nDeclining is free.');
  expect(root.querySelector('[data-call-answer-cost]')).toBeNull();
});

// A start in the background: a live message can arrive before the first chat is picked.
it('a chat picked at a background start does not count as read until someone looks', async () => {
  const robin = 'a'.repeat(64);
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  let release!: () => void;
  const { live, root } = await shell(source => {
    const peers = source.peers.bind(source);
    source.peers = async () => { await new Promise<void>(r => { release = r; }); return peers(); };
  });
  live({ id: 'early', sender: robin }); await flush();
  release();
  await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${robin}"]`)?.getAttribute('aria-current')).toBe('true'));
  await flush();
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)?.textContent).toBe('1');
  expect(native.setBadgeCount).toHaveBeenLastCalledWith(1);
  focus.mockReturnValue(true); window.dispatchEvent(new Event('focus')); await flush();
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)).toBeNull();
  await vi.waitFor(() => expect(native.setBadgeCount).toHaveBeenLastCalledWith(undefined));
  expect(root.querySelector('[data-unread-divider]')?.getAttribute('data-unread-divider')).toBe('early');
});

// Two calls may share a call id: each banner says its own caller's figure, whichever quote lands first.
it('two ringing calls with the same id each get their own caller’s figure in the banner', async () => {
  const robin = 'a'.repeat(64), kim = 'b'.repeat(64);
  const callId = 'c'.repeat(32);
  const { live, root } = await shell(source => {
    const quote = source.callQuote.bind(source);
    source.callQuote = async (peer: string) => {
      const q = await quote(peer);
      // Robin's (the higher price) lands late; Kim's (lower) lands first.
      await new Promise(r => setTimeout(r, peer.toLowerCase() === robin ? 600 : 100));
      if (peer.toLowerCase() === kim) return { ...q, signal_msat: 1000, signal_max_routing_fee_msat: 0 };
      return { ...q, signal_msat: 9000, signal_max_routing_fee_msat: 0 };
    };
  });
  const offer = (sender: string, id: string) => live({ id, kind: 400, sender, plaintext: JSON.stringify({ v: 1, call_id: callId, media: 'audio', sdp: 'private-sdp' }) });
  offer(robin, 'offer-r'); await flush(); offer(kim, 'offer-k'); await flush();
  await vi.waitFor(() => expect(native.sendNotification).toHaveBeenCalledTimes(2), { timeout: 4000 });
  const bodies = native.sendNotification.mock.calls.map(([o]) => o.body as string);
  const robinBody = bodies.find(b => b.startsWith('Robin'))!, kimBody = bodies.find(b => b.startsWith('Kim'))!;
  expect(robinBody).toBe('Robin is calling\nAt most 9 sats to answer. Declining is free.');
  expect(kimBody).toBe('Kim is calling\nAt most 1 sat to answer. Declining is free.');
  expect(root).toBeTruthy();
});

// 5 · Missed calls: the Dock badge counts them until seen; the row says voice or video, and its Call back stays open
it.each(['en', 'da'] as const)('a missed call counts in the Dock badge until it is seen, and its Call back confirm stays open (%s)', async lang => {
  setLanguagePref(lang);
  const robin = 'a'.repeat(64);
  const { SAMPLE_OWN_ID } = await import('../src/control/sample');
  localStorage.setItem(`bitsov.missed-calls.${SAMPLE_OWN_ID.toLowerCase()}`, JSON.stringify([
    { id: `missed:${robin}:c1`, callId: 'c1', peer: robin, at: Date.now() - 60_000, media: 'video', type: 'missed-call', unread: true },
  ]));
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const { root } = await shell();
  const railTotal = () => [...root.querySelectorAll('[data-track] .badge')].reduce((sum, b) => sum + Number(b.textContent), 0);
  const badge = () => { const calls = native.setBadgeCount.mock.calls; return calls.length ? (calls[calls.length - 1][0] ?? 0) : null; };
  await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)).not.toBeNull());
  // Away: the missed call is counted on its contact and in the Dock, like an unread message.
  await vi.waitFor(() => expect(badge()).toBe(railTotal()));
  expect(railTotal()).toBeGreaterThan(0);
  root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click(); await flush();
  await vi.waitFor(() => expect(root.querySelector('[data-missed-call]')).not.toBeNull());
  expect(root.querySelector('[data-missed-call] .bubble')!.textContent).toBe(lang === 'en' ? 'Missed video call' : 'Ubesvaret videoopkald');
  // Still away: not seen yet, still counted.
  expect(badge()).toBe(railTotal());
  const robinBefore = Number(root.querySelector(`[data-track="peer:${robin}"] .badge`)?.textContent ?? 0);
  expect(robinBefore).toBeGreaterThan(0);
  // Back at the Mac, the first press is on Call back: that same return marks the call seen, and the confirm stays open.
  const back = root.querySelector<HTMLButtonElement>('[data-call-back]')!;
  await vi.waitFor(() => expect(back.disabled).toBe(false));
  expect(back.getAttribute('aria-label')).toMatch(lang === 'en' ? /^Call back, at most / : /^Ring tilbage, højst /);
  back.click(); await flush();
  expect(root.querySelector('[data-missed-call] [data-call-confirm-box]')).not.toBeNull();
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus')); await flush();
  expect(root.querySelector('[data-missed-call] [data-call-confirm-box]')).not.toBeNull();
  expect(back.getAttribute('aria-expanded')).toBe('true');
  // Seen: the count leaves the contact and the Dock.
  await vi.waitFor(() => expect(badge()).toBe(railTotal()));
  expect(root.querySelector(`[data-track="peer:${robin}"] .badge`)).toBeNull();
});

// 6 · The microphone, once, at a calm moment, before the first call needs it
it.each(['en', 'da'] as const)('a Mac offers the microphone once, with one line before the system asks (%s); refused, it opens the Microphone pane', async lang => {
  setLanguagePref(lang);
  const ask = vi.fn(async (_c: MediaStreamConstraints): Promise<MediaStream> => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: ask } });
  onTestFinished(() => { delete (navigator as { mediaDevices?: unknown }).mediaDevices; });
  // Not asked yet on this Mac (the test DOM says every permission is granted).
  vi.spyOn(navigator.permissions, 'query').mockResolvedValue({ state: 'prompt' } as PermissionStatus);
  const { root } = await shell();
  const host = vi.fn(async () => undefined);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: host, transformCallback: () => 1 });
  await vi.waitFor(() => expect(root.querySelector('[data-mic-offer="ask"]')).not.toBeNull());
  // Nothing is asked of the system until the line was read and Continue pressed.
  expect(ask).not.toHaveBeenCalled();
  expect(root.querySelector('[data-mic-offer-line]')!.textContent).toBe(lang === 'en'
    ? 'Your Mac will now ask if BitSov may use the microphone. Say yes, so you can talk with your friends.'
    : "Mac'en spørger nu, om BitSov må bruge mikrofonen. Sig ja, så du kan tale med dine venner.");
  root.querySelector<HTMLButtonElement>('[data-mic-offer-go]')!.click();
  await vi.waitFor(() => expect(root.querySelector('[data-mic-offer="denied"]')).not.toBeNull());
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith({ audio: true });
  const open = root.querySelector<HTMLButtonElement>('[data-mic-offer] [data-call-permission-open]')!;
  expect(open.textContent).toBe(lang === 'en' ? 'Open System Settings' : 'Åbn Systemindstillinger');
  open.click(); await flush();
  expect(host).toHaveBeenCalledWith('open_privacy_settings', { pane: 'microphone' }, undefined);
  root.querySelector<HTMLButtonElement>('[data-mic-offer-close]')!.click(); await flush();
  expect(root.querySelector('[data-mic-offer]')).toBeNull();
  // Asked once: the next start offers nothing.
  expect(localStorage.getItem('bitsov.mic.offered')).toBe('1');
  dispose?.(); dispose = undefined; mount?.remove();
  const again = await shell();
  await flush();
  expect(again.root.querySelector('[data-mic-offer]')).toBeNull();
  expect(ask).toHaveBeenCalledTimes(1);
});

it('the microphone offer waits for a contact and a calm moment, and an allowed microphone needs none', async () => {
  const { createRoot } = await import('solid-js');
  const { createMicOffer } = await import('../src/control/MicOffer');
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  await createRoot(async (done) => {
    const offer = createMicOffer({ enabled: true, getUserMedia: async () => stream, query: async () => 'prompt' });
    await flush();
    expect(offer.due(0, true)).toBe(false); // no contact yet
    expect(offer.due(1, false)).toBe(false); // a call rings, or another offer is up
    expect(offer.due(1, true)).toBe(true);
    expect(await offer.ask()).toBe('granted');
    expect(stream.getTracks()[0].stop).toHaveBeenCalled(); // the microphone is not kept on
    expect(offer.due(1, true)).toBe(false);
    localStorage.clear();
    const allowed = createMicOffer({ enabled: true, getUserMedia: async () => stream, query: async () => 'granted' });
    await flush();
    expect(allowed.due(1, true)).toBe(false);
    expect(createMicOffer({ enabled: false, getUserMedia: async () => stream }).due(1, true)).toBe(false); // not a Mac app
    done();
  });
});

it('a call that asked for the microphone settles the offer at once, whatever the system answered', async () => {
  const { createRoot } = await import('solid-js');
  const { askedMicrophone, createMicOffer } = await import('../src/control/MicOffer');
  const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
  await createRoot(async (done) => {
    for (const answer of ['granted', 'denied', 'pending'] as const) {
      localStorage.clear(); resetMicOfferForTests();
      // Mounted before the call: the system said "not asked yet".
      const offer = createMicOffer({ enabled: true, getUserMedia: async () => stream, query: async () => 'prompt' });
      await flush();
      expect(offer.due(1, true), answer).toBe(true);
      // The call path asks (Answer or Ring), through the same door.
      const got = askedMicrophone((c) => answer === 'granted' ? Promise.resolve(stream)
        : answer === 'denied' ? Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) : new Promise<MediaStream>(() => {}), { audio: true });
      void got.catch(() => {});
      await flush();
      expect(offer.due(1, true), answer).toBe(false);
      expect(localStorage.getItem('bitsov.micAsked'), answer).toBe('1');
    }
    done();
  });
});

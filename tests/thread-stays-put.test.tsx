// Day three of a thread: reading older messages, the view stays exactly where it is. New messages
// from the friend are counted on one "↓ N new messages" pill above the composer; a press, or reaching
// the end, takes it away. Near the end, after opening the thread or after sending, it follows the newest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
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
  vi.resetAllMocks(); localStorage.clear();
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


const robin = 'a'.repeat(64);
const STREAM_TOP = 100;
/** The stream's geometry: content height, view height and each row's place in the content. */
const geo = { height: 5000, view: 500, rows: new Map<Element, number>() };
let scrolls: number[] = [];
function geometry() {
  geo.height = 5000; geo.view = 500; geo.rows = new Map(); scrolls = [];
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, o?: ScrollToOptions | number) {
    if (this.matches('[data-stream]') && typeof o === 'object') { scrolls.push(o.top ?? -1); this.scrollTop = Math.min(o.top ?? 0, geo.height - geo.view); }
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('[data-stream]') ? geo.height : 0; });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.matches('[data-stream]') ? geo.view : 0; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const stream = document.querySelector<HTMLElement>('[data-stream]');
    const at = geo.rows.get(this);
    const top = this.matches('[data-stream]') ? STREAM_TOP : at !== undefined && stream ? STREAM_TOP + at - stream.scrollTop : 0;
    const height = at !== undefined ? 100 : 0;
    return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
}
const stream = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-stream]')!;
/** What the thread draws, top to bottom: notices, then each row's day line and its message or card. */
const laidOut = (root: HTMLElement) => [...root.querySelector('[data-stream] .chat-column')!.children]
  .flatMap((el) => el.matches('[data-row-key]') ? [...el.children] : [el]);
/** The person scrolls the thread to this place: the stream's own scroll event. */
const scrollTo = async (root: HTMLElement, top: number) => { stream(root).scrollTop = top; stream(root).dispatchEvent(new Event('scroll')); await flush(); };
const settled = async () => { await flush(); await new Promise(r => setTimeout(r, 0)); await flush(); };
const pill = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-thread-newer]');

async function thread(tune?: Parameters<typeof shell>[0]) {
  geometry();
  const s = await shell(tune);
  await vi.waitFor(() => expect(s.root.querySelector(`[data-track="peer:${robin}"]`)).not.toBeNull());
  s.root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click();
  await vi.waitFor(() => expect(s.root.querySelector('[data-stream]')).not.toBeNull());
  await settled();
  return s;
}

it.each(['en', 'da'] as const)('reading older messages, a new one does not move the view by a pixel; one pill counts them (%s)', async lang => {
  setLanguagePref(lang);
  const { live, root } = await thread();
  await scrollTo(root, 1000);
  scrolls = [];
  live({ id: 'new-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
  expect(scrolls).toEqual([]);
  expect(stream(root).scrollTop).toBe(1000);
  expect(pill(root)!.textContent).toBe(lang === 'en' ? '↓ 1 new message' : '↓ 1 ny besked');
  live({ id: 'new-2', sender: robin, timestamp: Date.now() + 2 }); await settled();
  expect(pill(root)!.textContent).toBe(lang === 'en' ? '↓ 2 new messages' : '↓ 2 nye beskeder');
  expect(scrolls).toEqual([]);
  // The arrow is not read out; the words are the button's name.
  expect(pill(root)!.querySelector('[aria-hidden="true"]')!.textContent).toBe('↓');
  expect(pill(root)!.hasAttribute('aria-label')).toBe(false);
  // Its own row between the thread and the composer: never over a card's button or the composer.
  const row = root.querySelector('[data-thread-newer-row]')!;
  expect(row.closest('[data-stream]')).toBeNull();
  expect(row.nextElementSibling?.matches('[data-composer]') || !!row.nextElementSibling?.querySelector('[data-composer]')).toBe(true);
});

it('a press on the pill goes to the newest and the pill goes; it takes no focus from the message box', async () => {
  const { live, root } = await thread();
  await scrollTo(root, 1000);
  live({ id: 'new-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
  const box = root.querySelector<HTMLTextAreaElement>('[data-message-draft]')!;
  box.focus();
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  pill(root)!.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  pill(root)!.click(); await settled();
  expect(scrolls[scrolls.length - 1]).toBe(5000);
  expect(pill(root)).toBeNull();
  expect(document.activeElement).toBe(box);
});

it('reaching the end by scrolling takes the pill away, and from there new messages are followed', async () => {
  const { live, root } = await thread();
  await scrollTo(root, 1000);
  live({ id: 'new-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
  expect(pill(root)).not.toBeNull();
  // Within the last 120 px counts as there.
  await scrollTo(root, 5000 - 500 - 100);
  expect(pill(root)).toBeNull();
  scrolls = [];
  live({ id: 'new-2', sender: robin, timestamp: Date.now() + 2 }); await settled();
  expect(scrolls).toEqual([5000]);
  expect(pill(root)).toBeNull();
});

it('opened, a thread follows its newest message', async () => {
  const { live, root } = await thread();
  scrolls = [];
  live({ id: 'new-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
  expect(scrolls).toEqual([5000]);
  expect(pill(root)).toBeNull();
});

it.each(['en', 'da'] as const)('far up with nothing new below, the pill is only an arrow with a name for screen readers (%s)', async lang => {
  setLanguagePref(lang);
  const { root } = await thread();
  // Less than a screen up: nothing.
  await scrollTo(root, 5000 - 500 - 300);
  expect(pill(root)).toBeNull();
  await scrollTo(root, 0);
  expect(pill(root)!.textContent).toBe('↓');
  expect(pill(root)!.getAttribute('aria-label')).toBe(lang === 'en' ? 'Go to the newest message' : 'Gå til den nyeste besked');
});

it('a message I sent goes back to the newest, and is not counted', async () => {
  const { live, root } = await thread();
  const { SAMPLE_OWN_ID } = await import('../src/control/sample');
  await scrollTo(root, 1000);
  live({ id: 'new-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
  expect(pill(root)!.getAttribute('data-thread-newer')).toBe('1');
  scrolls = [];
  const rows = root.querySelector('[data-stream] .chat-column')!.children.length;
  live({ id: 'mine-1', sender: SAMPLE_OWN_ID, recipient: robin, timestamp: Date.now() + 2 }); await settled();
  expect(root.querySelector('[data-stream] .chat-column')!.children.length).toBeGreaterThan(rows);
  expect(scrolls).toEqual([5000]);
  expect(pill(root)).toBeNull();
});

it('a row above that grows while I read leaves the row I read where it was', async () => {
  let resized: (() => void) | undefined;
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
  const { root } = await thread();
  const rows = laidOut(root);
  expect(rows.length).toBeGreaterThan(1);
  rows.forEach((el, i) => geo.rows.set(el, i * 100));
  // Row 1 is the first in view, 50 px above the stream's top edge.
  await scrollTo(root, 150);
  scrolls = [];
  // Row 0 (a card, a clock line) grows by 40 px: everything below it moves down.
  rows.forEach((el, i) => { if (i > 0) geo.rows.set(el, i * 100 + 40); });
  geo.height += 40;
  resized!(); await settled();
  expect(stream(root).scrollTop).toBe(190);
  expect(scrolls).toEqual([]);
});

function paste(box: HTMLElement, files: File[], text = '') {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { files, getData: () => text, types: text ? ['text/plain'] : ['Files'] } });
  box.dispatchEvent(e);
  return e;
}
it.each(['en', 'da'] as const)('a picture pasted into the message box says how to send it; text pastes as before (%s)', async lang => {
  setLanguagePref(lang);
  const { root } = await thread();
  const box = root.querySelector<HTMLTextAreaElement>('[data-message-draft]')!;
  const text = paste(box, [], 'hello'); await flush();
  expect(text.defaultPrevented).toBe(false);
  expect(root.querySelector('[data-paste-not-yet]')).toBeNull();
  const picture = paste(box, [new File(['x'], 'photo.jpg', { type: 'image/jpeg' })]); await flush();
  expect(picture.defaultPrevented).toBe(false);
  expect(root.querySelector('[data-paste-not-yet]')!.textContent).toBe(lang === 'en'
    ? 'Pictures and files cannot be pasted yet. Press + and choose the picture or file.'
    : 'Billeder og filer kan ikke sættes ind endnu. Tryk + og vælg billedet eller filen.');
  // Typing again takes the line away.
  box.value = 'hi'; box.dispatchEvent(new Event('input', { bubbles: true })); await flush();
  expect(root.querySelector('[data-paste-not-yet]')).toBeNull();
});

describe('with a paid send still on its way at the end of the thread', () => {
  const quote = { kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 };
  const pending: { settle: (value: unknown) => void }[] = [];
  const tune = (source: Parameters<NonNullable<Parameters<typeof shell>[0]>>[0]) => {
    pending.length = 0;
    source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 }) as never;
    source.priceQuote = async () => quote as never;
    source.send = vi.fn(() => new Promise((settle) => pending.push({ settle }))) as never;
  };
  /** Sends "on its way", leaves the card last in the thread, then reads older messages. */
  async function sendingThenReading() {
    const s = await thread(tune);
    const area = s.root.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
    area.value = 'on its way'; area.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(s.root.querySelector('[data-send-price]')?.textContent).toMatch(/^up to/));
    s.root.querySelector<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await settled();
    const column = s.root.querySelector('[data-stream] .chat-column')!;
    expect(column.lastElementChild?.querySelector('[data-sending]') ?? column.lastElementChild?.matches('[data-sending]')).toBeTruthy();
    await scrollTo(s.root, 1000);
    scrolls = [];
    return s;
  }

  it('a message from the friend that lands above the card is counted, and nothing moves', async () => {
    const { live, root } = await sendingThenReading();
    live({ id: 'friend-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('1');
    expect(scrolls).toEqual([]);
    live({ id: 'friend-2', sender: robin, timestamp: Date.now() + 2 }); await settled();
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('2');
    expect(scrolls).toEqual([]);
  });

  it('a message of mine from another device goes back to the newest', async () => {
    const { live, root } = await sendingThenReading();
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    live({ id: 'other-device', sender: SAMPLE_OWN_ID, recipient: robin, plaintext: 'from my phone', timestamp: Date.now() + 1 }); await settled();
    expect(scrolls).toEqual([5000]);
    expect(pill(root)).toBeNull();
  });

  it('the card turning into the sent message is not new and does not move the view', async () => {
    const { live, root } = await sendingThenReading();
    live({ id: 'friend-1', sender: robin, timestamp: Date.now() + 1 }); await settled();
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('1');
    pending[0].settle({ message_id: 'sent-1', recipient: robin, is_room: false, delivered: true, amount_msat: 2250, fee_paid_msat: 0, max_routing_fee_msat: 7500, total_msat: 9750, sent_at_ms: Date.now() });
    await vi.waitFor(() => expect(root.querySelector('[data-sending]')).toBeNull());
    await settled();
    expect([...root.querySelectorAll('.msg.out')].some((m) => m.textContent?.includes('on its way'))).toBe(true);
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('1');
    expect(scrolls).toEqual([]);
    expect(stream(root).scrollTop).toBe(1000);
  });
});

describe('who moves the view, in the real thread', () => {
  const quote = { kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 };
  const kim = 'b'.repeat(64);
  const pending: { text: string; to: string; settle: (value: unknown) => void }[] = [];
  const tune = (source: Parameters<NonNullable<Parameters<typeof shell>[0]>>[0]) => {
    pending.length = 0;
    source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 }) as never;
    source.priceQuote = async () => quote as never;
    source.send = vi.fn((to: string, _room: boolean, text: string) => new Promise((settle) => pending.push({ text, to, settle }))) as never;
  };
  const receipt = (id: string, to: string) => ({ message_id: id, recipient: to, is_room: false, delivered: true, amount_msat: 2250, fee_paid_msat: 0, max_routing_fee_msat: 7500, total_msat: 9750, sent_at_ms: Date.now() });
  async function press(root: HTMLElement, text: string) {
    const area = root.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
    area.value = text; area.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelector('[data-send-price]')?.textContent).toMatch(/^up to/));
    root.querySelector<HTMLButtonElement>('[data-send]')!.click();
    await settled();
  }

  it('the live echo of my send, while its card still shows, neither moves the view nor counts; nor does its receipt', async () => {
    const { live, root } = await thread(tune);
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    await press(root, 'on its way');
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await scrollTo(root, 1000);
    scrolls = [];
    live({ id: 'echo-1', sender: SAMPLE_OWN_ID, recipient: robin, plaintext: 'on its way', timestamp: Date.now() + 1 }); await settled();
    expect(root.querySelector('[data-sending]')).not.toBeNull();
    expect(scrolls).toEqual([]);
    // Far up, the pill is the arrow alone: nothing counted.
    expect(pill(root)?.getAttribute('data-thread-newer') ?? '0').toBe('0');
    pending[0].settle(receipt('echo-1', robin));
    await vi.waitFor(() => expect(root.querySelector('[data-sending]')).toBeNull());
    await settled();
    expect(scrolls).toEqual([]);
    expect(stream(root).scrollTop).toBe(1000);
  });

  it('a send waiting in line for another chat moves nothing in the chat shown, and keeps its count', async () => {
    const { live, root } = await thread(tune);
    await press(root, 'first');
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await press(root, 'second, in line');
    // Over to Kim, reading older messages there with one new one counted.
    root.querySelector<HTMLButtonElement>(`[data-track="peer:${kim}"]`)!.click();
    await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${kim}"]`)!.getAttribute('aria-current')).toBe('true'));
    await settled();
    await scrollTo(root, 1000);
    live({ id: 'kim-1', sender: kim, timestamp: Date.now() + 1 }); await settled();
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('1');
    scrolls = [];
    // Robin's first send settles; the one in line now goes to Robin.
    pending[0].settle(receipt('first-1', robin));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    await settled();
    expect(pending[1].to).toBe(robin);
    expect(scrolls).toEqual([]);
    expect(pill(root)?.getAttribute('data-thread-newer')).toBe('1');
  });

  it('my message from another device lets go of the "N new" line and goes to the newest', async () => {
    const { live, root } = await shell();
    const { SAMPLE_OWN_ID } = await import('../src/control/sample');
    geometry();
    await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${kim}"]`)).not.toBeNull());
    root.querySelector<HTMLButtonElement>(`[data-track="peer:${kim}"]`)!.click(); await flush();
    live({ id: 'u-1', sender: robin, timestamp: Date.now() + 1 }); live({ id: 'u-2', sender: robin, timestamp: Date.now() + 2 }); await flush();
    root.querySelector<HTMLButtonElement>(`[data-track="peer:${robin}"]`)!.click();
    await vi.waitFor(() => expect(root.querySelector('[data-unread-divider]')).not.toBeNull());
    await settled();
    // The view sits at the "N new" line, far from the end.
    await scrollTo(root, 1000);
    scrolls = [];
    live({ id: 'mine-elsewhere', sender: SAMPLE_OWN_ID, recipient: robin, timestamp: Date.now() + 3 }); await settled();
    expect(scrolls[scrolls.length - 1]).toBe(5000);
    // Held no more: the next one from Robin is followed too.
    live({ id: 'u-3', sender: robin, timestamp: Date.now() + 4 }); await settled();
    expect(scrolls[scrolls.length - 1]).toBe(5000);
  });

  it('the row size watch starts afresh for each chat opened', async () => {
    const observed: Element[] = [];
    const dropped: number[] = [];
    vi.stubGlobal('ResizeObserver', class { observe(el: Element) { observed.push(el); } disconnect() { dropped.push(1); } });
    const { root } = await thread();
    const before = observed.length;
    expect(before).toBeGreaterThan(0);
    root.querySelector<HTMLButtonElement>(`[data-track="peer:${kim}"]`)!.click();
    await vi.waitFor(() => expect(root.querySelector(`[data-track="peer:${kim}"]`)!.getAttribute('aria-current')).toBe('true'));
    await settled();
    expect(observed.length).toBeGreaterThan(before);
    expect(observed[observed.length - 1].isConnected).toBe(true);
    expect(dropped.length).toBeGreaterThan(0);
  });

  it('the row read keeps its place when the day line above it is taken away', async () => {
    let resized: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
    const { root } = await thread();
    const holders = [...root.querySelectorAll('[data-row-key]')];
    expect(holders.length).toBeGreaterThan(1);
    const drawn = laidOut(root);
    drawn.forEach((el, i) => geo.rows.set(el, i * 100));
    // The first thing in view is a day line, or the row's own element: either way the place is a row.
    const read = holders.find((h) => (geo.rows.get(h.lastElementChild!) ?? -1) >= 100)!;
    const at = geo.rows.get(read.lastElementChild!)!;
    await scrollTo(root, at - 50);
    scrolls = [];
    // Everything above the row read moves up by 100 (a day line goes); the row read must stay put.
    drawn.forEach((el) => { const y = geo.rows.get(el)!; if (y < at) geo.rows.delete(el); else geo.rows.set(el, y - 100); });
    resized!(); await settled();
    expect(stream(root).scrollTop).toBe(at - 150);
  });
});

describe('the paste line belongs to the chat it was pasted in', () => {
  // The sample's listed room.
  const ROOM = '7d2c9e10-4b6a-4f3e-9c21-5e8f0a1b2c3d';
  // A room this conversation (and its composer) is reused for: the node's own room list.
  beforeEach(async () => { (await import('../src/control/Shell')).setShowLegacyRoomsUi(true); });
  afterEach(async () => { (await import('../src/control/Shell')).setShowLegacyRoomsUi(false); });
  const other = 'b'.repeat(64);
  const picture = () => [new File(['x'], 'photo.jpg', { type: 'image/jpeg' })];
  const open = async (root: HTMLElement, key: string) => {
    await vi.waitFor(() => expect(root.querySelector(`[data-track="${key}"]`)).not.toBeNull());
    root.querySelector<HTMLButtonElement>(`[data-track="${key}"]`)!.click();
    await vi.waitFor(() => expect(root.querySelector(`[data-track="${key}"]`)!.getAttribute('aria-current')).toBe('true'));
    await settled();
  };
  const box = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>('[data-message-draft]')!;
  const line = (root: HTMLElement) => root.querySelector('[data-paste-not-yet]');

  it('person to room: the line goes, and a room (where + sends no file) never shows it', async () => {
    const { root } = await thread();
    paste(box(root), picture()); await flush();
    expect(line(root)).not.toBeNull();
    await open(root, `room:${ROOM}`);
    expect(line(root)).toBeNull();
    paste(box(root), picture()); await flush();
    expect(line(root)).toBeNull();
  });

  it('room to person: nothing follows from the room, and the person\'s own paste says it there', async () => {
    const { root } = await thread();
    await open(root, `room:${ROOM}`);
    paste(box(root), picture()); await flush();
    expect(line(root)).toBeNull();
    await open(root, `peer:${robin}`);
    expect(line(root)).toBeNull();
    paste(box(root), picture()); await flush();
    expect(line(root)).not.toBeNull();
  });

  it('person to person: the line stays with the first, and is gone on coming back', async () => {
    const { root } = await thread();
    paste(box(root), picture()); await flush();
    expect(line(root)).not.toBeNull();
    await open(root, `peer:${other}`);
    expect(line(root)).toBeNull();
    await open(root, `peer:${robin}`);
    expect(line(root)).toBeNull();
  });
});

it('a picture pasted where WebKit lists it only under items still says how to send it', async () => {
  const { root } = await thread();
  const box = root.querySelector<HTMLTextAreaElement>('[data-message-draft]')!;
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { files: [], items: [{ kind: 'file', type: 'image/png' }], getData: () => '', types: ['Files'] } });
  box.dispatchEvent(e); await flush();
  expect(root.querySelector('[data-paste-not-yet]')).not.toBeNull();
});


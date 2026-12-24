import { afterEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { OfflineNode } from '../src/control/OfflineNode';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { visibleBackDestination } from '../src/ios/edgeBack';
import type { LiveEvent } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
let dispose: (() => void) | undefined;
const tick = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const click = async (selector: string) => {
  const button = document.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull(); button!.click(); await tick();
};
const visible = (selector: string) => [...document.querySelectorAll(selector)].filter(el => !el.closest('[hidden], [inert], [aria-hidden="true"]'));
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); });
async function mount({ platform = 'iPhone', narrow = true, history = false, oldHistory = false, live = true, offline = false, repair = false, peersError = false } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: narrow, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource();
  let emit: (event: LiveEvent) => void = () => {};
  source.onLive = async handler => { emit = handler; return () => {}; };
  const overview = source.nodeOverview;
  source.nodeOverview = async () => { const value = await overview(); return { ...value, capabilities: [...(value.capabilities ?? []), 'room_binding_v1', 'starter_channel_request_v1'], network: 'signet' }; };
  const [connected, setConnected] = createSignal(live);
  const reconnect = vi.fn();
  if (peersError) source.peers = async () => { throw new Error('Contacts unavailable'); };
  if (repair) source.opList = async () => ({ operations: [], skipped: 0, has_more: false, unresolved_calls: [{ index_id: 'c'.repeat(64), acknowledged: false, hangup_cap_msat: 5000 }] });
  const messages = source.messages;
  source.messages = vi.fn(async (id, before) => (history || (oldHistory && before !== undefined)) ? [{ id: 'past-call', sender: id, recipient: SAMPLE_OWN_ID, kind: 400, plaintext: '{}', timestamp: 1000, payment_amount_msat: 1000 }, ...await messages(id, before)] : (await messages(id, before)).filter(m => m.kind < 400 || m.kind > 403));
  dispose = render(() => <ControlCenter source={source} active ready live={connected()} offline={offline ? <OfflineNode remote onRetry={reconnect} /> : undefined} onReconnect={reconnect} error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await tick();
  return { emit, setConnected, source, reconnect };
}
it.each(['iPhone', 'Android'])('starts %s on Chats, pushes a conversation and returns through the existing edge Back destination', async platform => {
  await mount({ platform });
  expect(visible('[data-phone-tabs] button').map(el => el.textContent)).toEqual(['Chats', 'Wallet', 'You']);
  expect(visible('[data-composer]')).toHaveLength(0);
  expect(visibleBackDestination()).toBeNull();
  await click('[data-phone-list] [data-track^="peer:"]');
  expect(visible('[data-composer]')).toHaveLength(1);
  expect(visibleBackDestination()?.route).toBe('thread');
  visibleBackDestination()!.back(); await tick();
  expect(visible('[data-phone-list]')).toHaveLength(1);
  expect(visible('[data-composer]')).toHaveLength(0);
});
it('routes Wallet and You, retaining funding, sharing, settings, devices and every rail destination', async () => {
  await mount();
  for (const selector of ['[data-room-new]', '[data-track="new"]']) expect(visible(selector).length, selector).toBeGreaterThan(0);
  await click('[data-phone-tab="wallet"]');
  expect(visible('[data-wallet-page]')).toHaveLength(1);
  expect(visible('[data-phone-status]')).toHaveLength(1);
  await click('[data-wallet-go="receive"]');
  expect(visible('[data-wallet-receive]')).toHaveLength(1);
  expect(visible('.phone-bar h1')[0]?.textContent).toBe('Get money');
  await click('[data-ios-back="wallet"]');
  expect(visible('[data-wallet-receive]')).toHaveLength(0);
  await click('[data-phone-tab="you"]');
  expect(visible('[data-phone-you]')).toHaveLength(1);
  // Helpers and public pages are for later: under You, not between the chats.
  for (const selector of ['[data-track="porch"]', '[data-assistants]']) expect(visible(`[data-phone-you] ${selector}`).length, selector).toBeGreaterThan(0);
  expect(visible('[data-wallet-page]')).toHaveLength(0);
  // Every page the settings had is one or two rows away, with its own name and its own way back.
  const title = () => visible('.phone-bar h1')[0]?.textContent;
  for (const [row, name] of [['code', 'Your code'], ['limits', 'Spending limits'], ['sound', 'Messages and sound'], ['privacy', 'Privacy'], ['language', 'Language'], ['look', 'Appearance'], ['help', 'Help']]) {
    await click(`[data-you-row="${row}"]`);
    expect(title(), row).toBe(name);
    await click('[data-settings-close]');
    expect(visible('[data-settings]')).toHaveLength(0);
  }
  for (const [row, name, up] of [['devices', 'Add a device'], ['change', 'Change to another box'], ['technical', 'Technical details'], ['body', 'Status', 'technical'], ['wallet', 'Wallet', 'technical']]) {
    await click('[data-you-row="box"]');
    if (up) await click(`[data-you-row="${up}"]`);
    await click(`[data-you-row="${row}"]`);
    expect(title(), row).toBe(name);
    await click('[data-ios-back="settings-page"]');
    expect(title()).toBe(up ? 'Technical details' : 'Your box');
    if (up) await click('[data-ios-back="settings-page"]');
    await click('[data-settings-close]');
  }
});
it('only adds Calls when read history contains a call and opens its conversation without calling', async () => {
  await mount({ history: true });
  expect(visible('[data-phone-tabs] button').map(el => el.textContent)).toEqual(['Chats', 'Calls', 'Wallet', 'You']);
  await click('[data-phone-tab="calls"]');
  expect(visible('[data-phone-calls]')).toHaveLength(1);
  await click('[data-phone-calls] button');
  expect(visible('[data-composer]')).toHaveLength(1);
});
it('says once, beside the title of every phone tab, that the box is away', async () => {
  await mount({ live: false });
  for (const tab of ['chats', 'wallet', 'you']) {
    await click(`[data-phone-tab="${tab}"]`);
    expect(visible('.phone-title [data-phone-link-state="connecting"]').map(el => el.textContent)).toEqual(['Connecting…']);
    expect(visible('[data-money-notice], [data-node-offline], .node-pill')).toHaveLength(0);
  }
});
it.each([{ platform: 'Macintosh', narrow: true }, { platform: 'iPad', narrow: false }])('preserves the existing shell for $platform at narrow=$narrow', async options => {
  await mount(options);
  expect(document.querySelector('[data-phone-tabs]')).toBeNull();
  expect(visible('[data-composer]')).toHaveLength(1);
});
it('uses Danish copy for phone navigation', async () => {
  setLanguagePref('da'); await mount();
  expect(visible('[data-phone-tabs] button').map(el => el.textContent)).toEqual(['Chats', 'Tegnebog', 'Dig']);
});
it('returns from Wallet on Escape without leaving a blank Wallet tab', async () => {
  await mount(); await click('[data-phone-tab="wallet"]');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick();
  expect(visible('[data-phone-list]')).toHaveLength(1);
  expect(document.querySelector('[data-phone-tab="chats"]')?.getAttribute('aria-current')).toBe('page');
});
it('keeps a phone money panel above navigation until it closes', async () => {
  await mount(); await click('[data-phone-list] [data-track^="peer:"]');
  const panel = document.createElement('div'); panel.setAttribute('data-composer-panel', 'pay');
  document.querySelector('[data-composer]')!.append(panel);
  await tick();
  await click('[data-phone-tab="you"]');
  expect(visible('[data-composer-panel="pay"]')).toHaveLength(1);
  expect(visible('[data-phone-you]')).toHaveLength(0);
  panel.remove(); await tick(); await click('[data-phone-tab="you"]');
  expect(visible('[data-phone-you]')).toHaveLength(1);
});

it('counts incoming messages as unread while their conversation is behind another tab', async () => {
  const { emit } = await mount();
  const button = document.querySelector<HTMLButtonElement>('[data-phone-list] [data-track^="peer:"]')!;
  const peer = button.dataset.track!.slice(5);
  button.click(); await tick(); await click('[data-phone-tab="you"]');
  emit({ type: 'message', room_id: null, message: { id: 'background-message', sender: peer, recipient: SAMPLE_OWN_ID, kind: 0, plaintext: 'New while on You', timestamp: Date.now(), payment_amount_msat: 1000 } });
  await tick();
  expect(button.querySelector('.badge')?.textContent).toBe('1');
  await click('[data-phone-tab="chats"]');
  expect(button.querySelector('.badge')).toBeNull();
});

it('discovers call history older than the newest message page', async () => {
  await mount({ oldHistory: true });
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(1);
});
it.each(['data-first-spend-scrim', 'data-owner-approval-sheet', 'data-starter-balance'])('keeps edge Back and the tabs behind %s', async attribute => {
  await mount(); await click('[data-phone-list] [data-track^="peer:"]');
  const sheet = document.createElement('div'); sheet.setAttribute(attribute, ''); document.body.append(sheet); await tick();
  expect(visibleBackDestination()).toBeNull();
  await click('[data-phone-tab="you"]');
  expect(visible('[data-phone-you]')).toHaveLength(0);
  sheet.remove(); await tick();
  expect(visibleBackDestination()?.route).toBe('thread');
});

it('offers Retry behind the line once the box has been silent for 30 s, and closes it when the box answers', async () => {
  vi.useFakeTimers();
  try {
    const { reconnect, setConnected } = await mount({ offline: true, live: false });
    expect(visible('[data-phone-list]')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(visible('[data-phone-link]'), 'nothing to press yet').toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(visible('[data-phone-link]')[0]?.textContent).toBe('Box not answering');
    await click('[data-phone-list] [data-phone-link]');
    // One action, Retry; Help comes after it and only explains.
    expect([...document.querySelectorAll('[data-sheet] [data-node-offline] button')].map(b => b.hasAttribute('data-offline-retry') ? 'retry' : b.hasAttribute('data-help-open') ? 'help' : 'other')).toEqual(['retry', 'help']);
    await click('[data-sheet] [data-offline-retry]');
    expect(reconnect).toHaveBeenCalledOnce();
    setConnected(true); await tick();
    expect(document.querySelector('[data-sheet]')).toBeNull();
    expect(visible('[data-phone-link]')).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});
it('shows unresolved call repair rows on the phone landing list', async () => {
  await mount({ repair: true });
  expect(visible('[data-call-repairs]')).toHaveLength(1);
  expect(visible('[data-call-repairs]')[0].textContent).toContain('Repair and end');
});
it('shows contacts failure and Reconnect instead of an empty contacts list', async () => {
  const { reconnect } = await mount({ peersError: true });
  expect(visible('[data-phone-list] [data-soft-summary]')[0]?.textContent).toBe('We could not load your contacts.');
  expect(document.querySelector('[data-phone-list]')?.textContent).not.toContain('No contacts yet');
  await click('[data-phone-list] [data-soft-reconnect]');
  expect(reconnect).toHaveBeenCalledOnce();
});
it('tapping the current Chats tab returns to the list', async () => {
  await mount(); await click('[data-phone-list] [data-track^="peer:"]');
  await click('[data-phone-tab="chats"]');
  expect(visible('[data-phone-list]')).toHaveLength(1);
  expect(visible('[data-composer]')).toHaveLength(0);
});
it.each([[744, true], [767, true], [768, false], [1024, false]])('an iPad window %ipx wide uses the phone tabs: %s', async (width, tabs) => {
  // The real query, answered for this window width: tablets split from 768 px on.
  const answer = (query: string) => { const m = /max-width:\s*(\d+)px/.exec(query); return m ? width <= Number(m[1]) : false; };
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPad');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: answer(query), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  const { createRoot } = await import('solid-js');
  const { createPhoneLayout } = await import('../src/control/PhoneShell');
  createRoot((done) => { expect(createPhoneLayout()()).toBe(tabs); done(); });
});
it('keeps the phone shell on a landscape iPhone wider than 680px', async () => {
  await mount({ platform: 'iPhone', narrow: false });
  expect(visible('[data-phone-tabs]')).toHaveLength(1);
  expect(document.querySelector('.rail')).toBeNull();
});
it.each([
  ['data-approval', 'pending'], ['data-phone-onboarding', 'words'], ['data-phone-onboarding', 'fingerprint'],
  ['data-ai-card', 'disclosure'], ['role', 'dialog'],
])('blocks tabs and edge Back for %s=%s', async (attribute, value) => {
  await mount(); await click('[data-phone-list] [data-track^="peer:"]');
  const sheet = document.createElement('div'); sheet.setAttribute(attribute, value);
  sheet.setAttribute('data-state', 'preview'); document.body.append(sheet); await tick();
  expect(visibleBackDestination()).toBeNull();
  await click('[data-phone-tab="you"]');
  expect(visible('[data-phone-you]')).toHaveLength(0);
  sheet.remove(); await tick();
  expect(visibleBackDestination()?.route).toBe('thread');
});
it('stops the startup has-call check at the first match and reuses it after reconnect', async () => {
  const { source, setConnected } = await mount({ history: true });
  expect(source.messages).toHaveBeenCalledTimes(1);
  setConnected(false); await tick(); setConnected(true); await tick();
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(1);
  expect(source.messages).toHaveBeenCalledTimes(1);
});
it('caches a no-call result across reconnects and updates it on a new call event', async () => {
  const { source, setConnected, emit } = await mount();
  const reads = vi.mocked(source.messages).mock.calls.length;
  setConnected(false); await tick(); setConnected(true); await tick();
  expect(source.messages).toHaveBeenCalledTimes(reads);
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(0);
  emit({ type: 'message', room_id: null, message: { id: 'call-event', sender: 'a'.repeat(66), recipient: SAMPLE_OWN_ID, kind: 403, plaintext: '{}', timestamp: Date.now(), payment_amount_msat: 1000 } }); await tick();
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(1);
  expect(source.messages).toHaveBeenCalledTimes(reads);
});

it('finds a call missed during a link gap without rescanning old negative history', async () => {
  const { source, emit } = await mount();
  const messages = source.messages;
  const peer = (await source.peers())[0].node_id;
  emit({ type: 'link', state: 'closed', detail: null }); await tick();
  source.messages = vi.fn(async (id, before) => id === peer && before === undefined
    ? [{ id: 'missed-call', sender: peer, recipient: SAMPLE_OWN_ID, kind: 403, plaintext: '{}', timestamp: Date.now(), payment_amount_msat: 1000 }]
    : messages(id, before));
  emit({ type: 'link', state: 'open', detail: null }); await tick();
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(1);
  expect(source.messages).toHaveBeenCalledTimes(1);
});
it('only checks the newest page of unchanged negative history after a link gap', async () => {
  const { source, emit } = await mount();
  vi.mocked(source.messages).mockClear();
  emit({ type: 'link', state: 'closed', detail: null }); await tick();
  emit({ type: 'link', state: 'open', detail: null }); await tick();
  expect(visible('[data-phone-tab="calls"]')).toHaveLength(0);
  expect(vi.mocked(source.messages).mock.calls.length).toBe((await source.peers()).length);
  expect(vi.mocked(source.messages).mock.calls.every(([, before]) => before === undefined)).toBe(true);
});
it('shows a stored balance only with the time it was read while the box is away, never as money to spend now', async () => {
  const { source, setConnected } = await mount();
  const wallet = source.wallet;
  source.wallet = async () => ({ ...await wallet(), lightning_spendable_sats: 12_345 });
  await click('[data-phone-tab="wallet"]');
  await vi.waitFor(() => expect(document.querySelector('[data-wallet-spend-now="12345"]')).not.toBeNull());
  setConnected(false); await tick();
  expect(document.querySelector('[data-wallet-spend-now]')).toBeNull();
  const stored = document.querySelector('[data-wallet-spend-stored]')!;
  expect(stored.textContent!.replace(/\s/g, ' ')).toMatch(/^12,345satsLast seen today at \d\d:\d\d$/);
  expect(stored.textContent).not.toMatch(/now|can spend/i);
  setConnected(true); await tick();
  await vi.waitFor(() => expect(document.querySelector('[data-wallet-spend-stored]')).toBeNull());
});
it('says at the message box, once something is written, that nothing is sent while the box is away', async () => {
  const { source, setConnected } = await mount();
  const send = vi.spyOn(source, 'send');
  await click('[data-phone-list] [data-track^="peer:"]');
  setConnected(false); await tick();
  const reason = () => document.querySelector('[data-composer] [data-send-disabled-reason]')!;
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = 'hi'; box.dispatchEvent(new Event('input', { bubbles: true })); await tick();
  expect(reason().textContent).toBe('Can’t send now: your box is not answering.');
  expect(reason().classList.contains('sr-only')).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('[data-composer] [data-send]')!.disabled).toBe(true);
  // Nor does the contact look online over a box that does not answer.
  expect(document.querySelector('[data-head-status]')).toBeNull();
  expect(document.querySelector('.track-head [data-phone-link-state]')?.getAttribute('data-phone-link-state')).toBe('connecting');
  expect(send).not.toHaveBeenCalled();
});
it('puts the chat’s own heading in focus, not Back', async () => {
  await mount(); await click('[data-phone-list] [data-track^="peer:"]');
  expect(document.activeElement?.matches('.track-head h1')).toBe(true);
});
it('Escape closes Help on top of the sheet first, then the sheet', async () => {
  vi.useFakeTimers();
  try {
    await mount({ live: false });
    await vi.advanceTimersByTimeAsync(31_000);
    await click('[data-phone-list] [data-phone-link]');
    await click('[data-sheet] [data-help-open]');
    const escape = async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await tick(); };
    await escape();
    expect(document.querySelector('[data-help-overlay]')).toBeNull();
    expect(document.querySelector('[data-sheet]')).not.toBeNull();
    await escape();
    expect(document.querySelector('[data-sheet]')).toBeNull();
  } finally { vi.useRealTimers(); }
});

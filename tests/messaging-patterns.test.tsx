import { waitFor } from './helpers/fake-clock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { badgeCount, day, dayLabel } from '../src/control/format';
import { byRecent } from '../src/control/state';
import { afterGrowth, nearEnd } from '../src/control/streamScroll';
import { PhoneTabs } from '../src/control/PhoneShell';

// Messaging patterns that people already know from mature messengers:
// "Today"/"Yesterday" date lines, capped unread badges, newest chats first,
// an empty contact list that says what to do, a "new below" button instead of
// a list that jumps while you read, unread on the phone Chats tab, labelled
// status dots, and unsent words that wait in their own chat.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('date lines', () => {
  afterEach(() => setLanguagePref('en'));
  const now = new Date(2026, 11, 3, 9, 30).getTime();

  it('say Today and Yesterday by calendar day, then the date', () => {
    setLanguagePref('en');
    expect(dayLabel(new Date(2026, 11, 3, 0, 5).getTime(), now)).toBe('Today');
    // 23:50 last night is under 24 hours ago, but it is Yesterday.
    expect(dayLabel(new Date(2026, 11, 2, 23, 50).getTime(), now)).toBe('Yesterday');
    const older = new Date(2026, 11, 1, 12, 0).getTime();
    expect(dayLabel(older, now)).toBe(day(older));
  });

  it('are Danish in the Danish app', () => {
    setLanguagePref('da');
    expect(dayLabel(now, now)).toBe('I dag');
    expect(dayLabel(now - 86_400_000, now)).toBe('I går');
  });
});

describe('unread badges', () => {
  it('cap at 99+', () => {
    expect(badgeCount(1)).toBe('1');
    expect(badgeCount(99)).toBe('99');
    expect(badgeCount(100)).toBe('99+');
    expect(badgeCount(4321)).toBe('99+');
  });

  it('the phone Chats tab shows new messages, with the full count in its name', () => {
    setLanguagePref('en');
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const dispose = render(() => <PhoneTabs selected="wallet" calls={false} onSelect={() => {}} behind={false} chatsUnread={120} />, mount);
    const chats = mount.querySelector<HTMLButtonElement>('[data-phone-tab="chats"]')!;
    expect(chats.querySelector('[data-tab-badge]')!.textContent).toBe('99+');
    expect(chats.getAttribute('aria-label')).toBe('Chats, 120 new');
    expect(mount.querySelector('[data-phone-tab="wallet"] [data-tab-badge]')).toBeNull();
    dispose();
    const quiet = render(() => <PhoneTabs selected="chats" calls={false} onSelect={() => {}} behind={false} chatsUnread={0} />, mount);
    expect(mount.querySelector('[data-tab-badge]')).toBeNull();
    expect(mount.querySelector('[data-phone-tab="chats"]')!.hasAttribute('aria-label')).toBe(false);
    quiet();
    mount.remove();
  });
});

describe('contact order', () => {
  const p = (id: string) => ({ node_id: id });
  it('puts the latest live chat first and keeps the node order for the rest', () => {
    const peers = [p('a'), p('b'), p('c'), p('d')];
    expect(byRecent(peers, {}).map((x) => x.node_id)).toEqual(['a', 'b', 'c', 'd']);
    expect(byRecent(peers, { 'peer:c': 10, 'peer:d': 20 }).map((x) => x.node_id)).toEqual(['d', 'c', 'a', 'b']);
    expect(peers.map((x) => x.node_id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('matches ids in any case', () => {
    expect(byRecent([p('AA'), p('BB')], { 'peer:bb': 1 }).map((x) => x.node_id)).toEqual(['BB', 'AA']);
  });
});

describe('where the chat list stays', () => {
  it('knows when the list is at the latest message', () => {
    expect(nearEnd({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(nearEnd({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true);
    expect(nearEnd({ scrollHeight: 1000, scrollTop: 100, clientHeight: 400 })).toBe(false);
  });
  it('counts new incoming messages while reading earlier ones, and follows everything else', () => {
    expect(afterGrowth({ before: 3, after: 5, atEnd: false, newestIncoming: true })).toEqual({ follow: false, count: 2 });
    expect(afterGrowth({ before: 3, after: 4, atEnd: true, newestIncoming: true })).toEqual({ follow: true });
    // The owner's own send always goes to the latest.
    expect(afterGrowth({ before: 3, after: 4, atEnd: false, newestIncoming: false })).toEqual({ follow: true });
    expect(afterGrowth({ before: 4, after: 4, atEnd: false, newestIncoming: true })).toEqual({ follow: true });
  });
});

// ---- the shell, against a stubbed host (no node, no network) ---------------

const paired: PairingView = {
  state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null,
};
type Call = { cmd: string; args: Record<string, unknown> | undefined };

function stubHost(overrides: Record<string, (args?: Record<string, unknown>) => unknown> = {}) {
  resetContactsForTests();
  setPetname(A, 'Robin');
  setPetname(B, 'Sam');
  const calls: Call[] = [];
  let trustedNode: string | null = null;
  const callbacks = new Map<number, (e: unknown) => void>();
  const REPLIES: Record<string, (args?: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: (args) => { trustedNode = args!.node_id as string; return true; },
    pairing_status: () => ({ ...paired, trust_acknowledged_node_id: trustedNode }),
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 2, pending_deliveries: 0,
      lightning_available: true, block_height: 860123, uptime_secs: 60, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
    }),
    peers_list: () => [
      { node_id: A, addr: '127.0.0.1:9735', label: 'Robin', connected: true, fingerprint: 'aaaaaaaa' },
      { node_id: B, addr: '127.0.0.1:9736', label: 'Sam', connected: false, fingerprint: 'bbbbbbbb' },
    ],
    rooms_list: () => [],
    room_members: () => [],
    messages_list: (args) => args?.peer === A
      ? [{ id: 'm1', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: 'hello from Robin', payment_amount_msat: 2000 }]
      : [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 60, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 52_500_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    spend_status: () => ({ state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }),
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      return reply ? Promise.resolve(reply(args)) : Promise.reject(new Error(`unexpected ${cmd}`));
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const emitLive = (payload: unknown) => {
    const listen = calls.find((c) => c.cmd === 'plugin:event|listen');
    callbacks.get(listen!.args!.handler as number)!({ event: 'node-live', id: 1, payload });
  };
  return { calls, emitLive };
}

describe('messaging patterns in the shell', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  const $ = <T extends Element = HTMLElement>(s: string) => mount.querySelector<T>(s);

  beforeEach(() => {
    vi.useFakeTimers();
    setLanguagePref('en');
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    setLanguagePref('en');
  });

  async function trustAndWait(ready: () => void) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await waitFor(ready);
  }
  const openChat = () => trustAndWait(() => expect($('[data-message="m1"]')).not.toBeNull());
  const railOrder = () => [...mount.querySelectorAll('.rail [data-track^="peer:"]')].map((el) => el.getAttribute('data-track'));

  it('an empty contact list says what to do and offers Add a contact', async () => {
    stubHost({ peers_list: () => [] });
    await trustAndWait(() => expect($('[data-contacts-empty]')).not.toBeNull());
    const empty = $('[data-contacts-empty]')!;
    expect(empty.textContent).toContain('No contacts yet');
    expect(empty.textContent).toContain('Add someone you know to start a chat.');
    $<HTMLButtonElement>('[data-contacts-empty-add]')!.click();
    await waitFor(() => expect($('[data-track="new"]')!.getAttribute('aria-current')).toBe('true'));
  });

  it('labels the online dot for screen readers and dates today as Today', async () => {
    stubHost();
    await openChat();
    expect($(`[data-track="peer:${A}"] .dot`)!.getAttribute('aria-label')).toBe('Connected');
    expect($(`[data-track="peer:${B}"] .dot`)!.getAttribute('aria-label')).toBe('Offline');
    expect([...mount.querySelectorAll('[data-stream] .day')].some((d) => d.textContent === 'Today')).toBe(true);
  });

  it('a live message moves its contact to the top, with a capped badge', async () => {
    const { emitLive } = stubHost();
    await openChat();
    expect(railOrder()).toEqual([`peer:${A}`, `peer:${B}`]);
    for (let i = 0; i < 101; i++) {
      emitLive({ type: 'message', room_id: null, message: { id: `b${i}`, kind: 0, sender: B, recipient: OWN, timestamp: Date.now() + i, plaintext: `hi ${i}`, payment_amount_msat: 1000 } });
    }
    await waitFor(() => expect(railOrder()).toEqual([`peer:${B}`, `peer:${A}`]));
    const badge = $(`[data-track="peer:${B}"] .badge`)!;
    expect(badge.textContent).toBe('99+');
    expect(badge.getAttribute('aria-label')).toBe('101 new');
    // Opening a chat reads its history but does not reorder the list.
    $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
    await waitFor(() => expect($(`[data-track="peer:${A}"]`)!.getAttribute('aria-current')).toBe('true'));
    expect(railOrder()).toEqual([`peer:${B}`, `peer:${A}`]);
  });

  it('keeps unsent words in their own chat when switching chats', async () => {
    stubHost();
    await openChat();
    const box = () => $<HTMLTextAreaElement>('[data-composer] textarea')!;
    box().value = 'see you at noon';
    box().dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLButtonElement>(`[data-track="peer:${B}"]`)!.click();
    await waitFor(() => expect($(`[data-track="peer:${B}"]`)!.getAttribute('aria-current')).toBe('true'));
    await waitFor(() => expect(box().value).toBe(''));
    $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
    await waitFor(() => expect(box().value).toBe('see you at noon'));
  });

  it('does not pull the list down while reading earlier messages: it counts them on "new below"', async () => {
    const { emitLive } = stubHost();
    await openChat();
    const stream = $<HTMLDivElement>('[data-stream]')!;
    const scrollTo = vi.fn();
    Object.assign(stream, { scrollTo });
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 400 });
    stream.scrollTop = 100;
    stream.dispatchEvent(new Event('scroll'));
    emitLive({ type: 'message', room_id: null, message: { id: 'n1', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: 'are you there?', payment_amount_msat: 2000 } });
    await waitFor(() => expect($('[data-message="n1"]')).not.toBeNull());
    await waitFor(() => expect($('[data-new-below]')).not.toBeNull());
    expect(scrollTo).not.toHaveBeenCalled();
    expect($('[data-new-below]')!.textContent).toContain('1 new below');
    expect($('[data-new-below]')!.getAttribute('aria-label')).toBe('New messages below: 1. Go to the latest message');
    $<HTMLButtonElement>('[data-new-below]')!.click();
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000 });
    await waitFor(() => expect($('[data-new-below]')).toBeNull());
    // At the latest message, a new one follows as before.
    emitLive({ type: 'message', room_id: null, message: { id: 'n2', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: 'hello?', payment_amount_msat: 2000 } });
    await waitFor(() => expect($('[data-message="n2"]')).not.toBeNull());
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(2));
    expect($('[data-new-below]')).toBeNull();
  });
});

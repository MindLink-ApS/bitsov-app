// The whole phone app as main.tsx starts it, over a host answered from memory: no box, no key, no network.
// `window.box` is the box as the host sees it; a test changes it while the app runs.
import { render } from 'solid-js/web';
import App from '../../src/App';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { hostSource, type Source } from '../../src/control/source';
import type { Message, Peer } from '../../src/control/types';
import { setLanguagePref } from '../../src/i18n';
import { applyResolvedTheme } from '../../src/control/prefs';
import { logActivity } from '../../src/control/wallet';
import { rememberCost } from '../../src/control/messageCosts';
import { setPetname } from '../../src/control/petnames';
import '../../src/styles.css';
import '../../src/assistant/endpoint.css';

const query = new URLSearchParams(location.search);
const box = { open: false, away: query.get('away') === '1', retry: 18, test: query.get('test') !== '0' };
Object.assign(window, { box });

/** A key as keys look, the same each time, beginning with its letter. */
const id = (c: string) => { let h = c.charCodeAt(0); return c + Array.from({ length: 63 }, () => { h = (h * 1103515245 + 12345) >>> 0; return ((h >>> 16) % 16).toString(16); }).join(''); };
const HOUR = 3_600_000;
/** Who, the name they gave themselves, the owner's name for them, the newest line and its age, unread. */
const people: { id: string; self: string | null; saved?: string; line?: string; ago?: number; on?: boolean }[] = query.get('people') === '0' ? [] : [
  { id: id('1'), self: 'maja', saved: 'Maja', line: 'Vi ses kl. 19. Jeg tager kage med, og Jonas henter de andre på stationen', ago: 0.2, on: true },
  { id: id('2'), self: 'gbox2', saved: 'gbox2', line: 'Test', ago: 1.5, on: true },
  { id: id('3'), self: 'box4', line: 'Hej, det er mig fra i går', ago: 3 },
  { id: id('4'), self: 'far', saved: 'Far', line: 'Tak for hjælpen!', ago: 26 },
  { id: id('5'), self: 'Oliver', saved: 'Oliver', line: 'Jeg kigger på det i morgen', ago: 75, on: true },
  { id: id('6'), self: 'Daniel', saved: 'Daniel fra det gamle kontor på havnen', line: 'Ok', ago: 200 },
  { id: id('7'), self: 'box3' },
  { id: id('8'), self: null },
];
const peers: Peer[] = people.map(p => ({ node_id: p.id, addr: '34.90.12.8:9735', label: p.self, connected: !!p.on, fingerprint: p.id.slice(0, 8) }));
/** One longer chat: who wrote (`me` pays), what, and when: minutes past midnight today, or yesterday. */
const thread: [me: boolean, text: string, at: number, yesterday?: boolean][] = [
  [false, 'Hej Karen. Kom I godt hjem?', 1135, true], [true, 'Ja tak, turen gik fint', 1138, true],
  [false, 'Børnene glæder sig til at vise jer haven og det nye drivhus', 1144, true], [true, 'Og vi glæder os til at se det', 1160, true], [false, 'Sov godt!', 1307, true],
  [false, 'Kommer I stadig på lørdag?', 952], [true, 'Ja da. Vi glæder os meget', 958], [false, 'Dejligt. Jonas henter jer', 962], [false, 'Toget er der 18.40', 962],
  [true, 'Perfekt. Så står vi klar', 970], [false, 'Skal vi spise kl. 19?', 981], [true, 'Ja, det passer fint', 983],
];
const at = (minutes: number, yesterday?: boolean) => new Date().setHours(0, minutes, 0, 0) - (yesterday ? 24 * HOUR : 0);
const maja = id('1');
const own = () => thread.map((m, i) => [m, `t-${i}`] as const).filter(([m]) => m[0]).map(([, message]) => message);
const messages = (peer: string): Message[] => {
  const p = people.find(x => x.id === peer);
  if (peer === maja && query.get('thread') === '1') return thread.map(([me, text, minutes, y], i) => ({ id: `t-${i}`, kind: 0,
    sender: me ? SAMPLE_OWN_ID : maja, recipient: me ? maja : SAMPLE_OWN_ID, timestamp: at(minutes, y), plaintext: text, payment_amount_msat: me ? 2000 : 1000 }));
  return p?.line ? [{ id: `m-${p.id.slice(0, 4)}`, kind: 0, sender: p.id, recipient: SAMPLE_OWN_ID, timestamp: Date.now() - p.ago! * HOUR, plaintext: p.line, payment_amount_msat: 1000 }] : [];
};

localStorage.setItem('bitsov.sample_device', 'registered');
const base = sampleSource({ noPeers: true, firstLiveMs: 1e9, liveEveryMs: 1e9 });
const status = () => box.away
  ? { ready: false, node_id: SAMPLE_OWN_ID, error: 'Remote node unavailable: timed out', retry_after_secs: box.retry, regtest_test_build: box.test, phone_setup: false }
  : { ready: true, node_id: SAMPLE_OWN_ID, error: null, regtest_test_build: box.test, phone_setup: false };
const pairing = { remote: true, state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: null, code_from_node: true, reason: null, bootstrap: null, hosted_by: 'Karens boks', trust_acknowledged_node_id: SAMPLE_OWN_ID };
const away = () => Promise.reject({ code: 'node_unavailable', message: 'Remote node unavailable: timed out' });
// Money that moved outside the chats: a bill paid with its fee, and with ?open=1 one not known yet and a request still open.
if (query.get('moves') === '1') logActivity([
  { id: 'p:paid', at: Date.now() - 3 * 24 * HOUR, kind: 'payment' as const, direction: 'out' as const, msat: 503_000, who: null, label: 'Paid an invoice', status: 'settled' },
  ...(query.get('open') === '1' ? [
    { id: 'p:open', at: Date.now() - 4 * 60_000, kind: 'payment' as const, direction: 'out' as const, msat: 500_000, who: null, label: 'Paid an invoice', status: 'pending', pendingId: 'open' },
    { id: 'i:open', at: Date.now() - 5 * 60_000, kind: 'invoice' as const, direction: 'in' as const, msat: 2_000_000, who: null, label: 'Invoice', status: 'waiting', bolt11: 'lnbcrt20u1open', expiresAt: Date.now() + HOUR },
  ] : []),
], SAMPLE_OWN_ID);
let events = 0;
let live: ((event: unknown) => void) | null = null;
const emit = (payload: unknown) => live?.({ event: 'live', id: ++events, payload });
const link = () => emit({ type: 'link', state: box.away ? 'closed' : 'open', detail: null });
Object.assign(window, { emit, people, setAway: (gone: boolean) => { box.away = gone; link(); }, setOpen: () => { box.open = true; } });

// The commands of the real host source, by name, answered by the sample box.
const byCommand = new Map<string, keyof Source>();
for (const [key, fn] of Object.entries(hostSource)) {
  const command = typeof fn === 'function' ? /invoke\(\s*["'](\w+)["']/.exec(String(fn))?.[1] : undefined;
  if (command && !byCommand.has(command)) byCommand.set(command, key as keyof Source);
}
const answer = async (command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
  if (command === 'node_status') return status();
  if (command === 'pairing_status' || command === 'pairing_retry') return pairing;
  if (command === 'trust_acknowledge') return true;
  if (command === 'live_link') return box.away ? 'closed' : 'open';
  if (command === 'plugin:event|listen') { if (String(args.event).includes('live')) { live = callbacks.get(args.handler as number)!; queueMicrotask(link); } return ++events; }
  if (command.startsWith('plugin:')) return null;
  if (box.away) return away();
  if (command === 'peers_list') return peers;
  if (command === 'messages_list') return messages(String(args.peer));
  if (command === 'payments_overview') return { ...await base.wallet(), lightning_spendable_sats: 12_345, onchain_spendable_sats: 0 };
  if (command === 'price_quote' && query.get('price') === '0') throw { code: 'node', message: 'GET /messages/price failed (500): internal' };
  if (command === 'price_quote') return { own_msat: 1000, own_table: null, peer_msat: 2000, peer_stale: false, max_routing_fee_msat: 5000, ...(args.peer ? { peer: args.peer } : {}) };
  if (command === 'spend_status') return { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 };
  if (command === 'budget_status') return { ...await base.budgetStatus(), ceiling_msat: 2_500_000, ...(box.open ? { unsettled_msat: 505_000, open_record: 'ab'.repeat(16) } : {}), box_budget: { daily_msat: 2_500_000, day_left_msat: 1_900_000, weekly_msat: 12_500_000, week_left_msat: 9_000_000 }, rows: [{ target: maja, room: false, limit_msat: 100_000, spent_msat: 12_000 }], node_grant: {
    expires_at_ms: Date.now() + 3_600_000, budget_msat: 2_000_000, remaining_msat: 1_900_000, per_call_max_msat: 700_000, message_per_payment_max_msat: 700_000 } };
  if (command === 'invoice_amount') return { bolt11: String(args.bolt11), amount_msat: 500_000, payee: '02' + 'ab'.repeat(32), description: 'Kaffe og kage', expires_at_ms: Date.now() + 3_600_000, network: 'regtest' };
  if (command === 'payment_pay') { box.open = true; throw { code: 'payment_unknown', message: 'The result of this payment is not known.' }; }
  if (command === 'invoice_create') return { bolt11: 'lnbcrt20u1p5k' + 'q8x3m7v2'.repeat(28), amount_msat: args.amount_msat, payment_hash: 'ab'.repeat(32), expires_at_ms: Date.now() + 3_600_000 };
  if (command === 'invoice_status') return { state: 'waiting', amount_msat: null };
  if (command === 'funding_address') return { address: 'bcrt1q' + 'w508d6qejxtdg4y5r3zarvary0c5xw7k'.slice(0, 32) + 'qqqqqq', network: 'regtest' };
  if (command === 'call_quote') return { ...await base.callQuote(maja), block_msat: 2000, block_max_routing_fee_msat: 1000, reservation_max_msat: 30_000 };
  if (command === 'paired_devices') return [{ name: 'iPhone', added_at: 1_796_000_000, this_device: true }, { name: 'Karens Mac', added_at: 1_795_000_000, this_device: false }];
  if (command === 'op_list') return {
    ...(query.get('repair') === '1' ? { unresolved_calls: [{ index_id: 'c'.repeat(64), acknowledged: false, hangup_cap_msat: 5000 }] } : {}), operations: own().map((message) => ({ op_id: `op-${message}`, kind: 'message', peer: maja, call_id: null, state: 'delivered', cap_msat: 7000, paid_msat: 2000, message_id: message })), skipped: 0, has_more: false };
  if (command === 'message_delivery') return { type: 'delivery', message_id: args.message_id, status: 'delivered', reason: null };
  if (command === 'front_door_mine') { const mine = await base.frontDoorMine(); return { ...mine, profile: { ...mine.profile, display_name: 'Karen' } }; }
  if (command === 'node_overview') return { ...await base.nodeOverview(), network: 'regtest', money_ready: true };
  const key = byCommand.get(command);
  if (!key) return null;
  return (base[key] as (...a: unknown[]) => unknown)(...Object.values(args));
};
const callbacks = new Map<number, (event: unknown) => void>();
Object.assign(window, { __TAURI_INTERNALS__: {
  invoke: answer,
  transformCallback: (fn: (event: unknown) => void) => { callbacks.set(callbacks.size + 1, fn); return callbacks.size; },
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
}, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} } });

// Sent from this phone, with the fee proven by the box.
if (query.get('fees') !== '0') for (const message of own()) rememberCost(SAMPLE_OWN_ID, message, { amount_msat: 2000, fee_paid_msat: 0 });
setLanguagePref(query.get('lang') === 'en' ? 'en' : 'da');
document.documentElement.dataset.platform = 'ios';
applyResolvedTheme(query.get('theme') === 'light' ? 'light' : 'dark');
for (const p of people) if (p.saved) setPetname(p.id, p.saved);
render(() => <App />, document.getElementById('root')!);

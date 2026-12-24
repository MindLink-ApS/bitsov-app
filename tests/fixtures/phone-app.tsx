// The whole phone app as main.tsx starts it, over a host answered from memory: no box, no key, no network.
// `window.box` is the box as the host sees it; a test changes it while the app runs.
import { render } from 'solid-js/web';
import App from '../../src/App';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { hostSource, type Source } from '../../src/control/source';
import type { Message, Peer } from '../../src/control/types';
import { setLanguagePref } from '../../src/i18n';
import { applyResolvedTheme } from '../../src/control/prefs';
import { setPetname } from '../../src/control/petnames';
import '../../src/styles.css';
import '../../src/assistant/endpoint.css';

const query = new URLSearchParams(location.search);
const box = { away: query.get('away') === '1', retry: 18, test: query.get('test') !== '0' };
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
const messages = (peer: string): Message[] => {
  const p = people.find(x => x.id === peer);
  return p?.line ? [{ id: `m-${p.id.slice(0, 4)}`, kind: 0, sender: p.id, recipient: SAMPLE_OWN_ID, timestamp: Date.now() - p.ago! * HOUR, plaintext: p.line, payment_amount_msat: 1000 }] : [];
};

const base = sampleSource({ noPeers: true, firstLiveMs: 1e9, liveEveryMs: 1e9 });
const status = () => box.away
  ? { ready: false, node_id: SAMPLE_OWN_ID, error: 'Remote node unavailable: timed out', retry_after_secs: box.retry, regtest_test_build: box.test, phone_setup: false }
  : { ready: true, node_id: SAMPLE_OWN_ID, error: null, regtest_test_build: box.test, phone_setup: false };
const pairing = { remote: true, state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: null, code_from_node: true, reason: null, bootstrap: null, trust_acknowledged_node_id: SAMPLE_OWN_ID };
const away = () => Promise.reject({ code: 'node_unavailable', message: 'Remote node unavailable: timed out' });
let events = 0;
let live: ((event: unknown) => void) | null = null;
const emit = (payload: unknown) => live?.({ event: 'live', id: ++events, payload });
const link = () => emit({ type: 'link', state: box.away ? 'closed' : 'open', detail: null });
Object.assign(window, { emit, people, setAway: (gone: boolean) => { box.away = gone; link(); } });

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

setLanguagePref(query.get('lang') === 'en' ? 'en' : 'da');
document.documentElement.dataset.platform = 'ios';
applyResolvedTheme(query.get('theme') === 'light' ? 'light' : 'dark');
for (const p of people) if (p.saved) setPetname(p.id, p.saved);
render(() => <App />, document.getElementById('root')!);

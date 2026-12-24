import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { HelpPage, HELP_CARD_KEYS } from '../src/control/HelpPage';
import { approvalWord, currentHelpReport, followHelpBox, friendsWord, helpBoxFacts, helpOverview, helpReport, helpStatusLine, HELP_REPORT_SHAPES, micWord, noteHelpBoxFacts, noteHelpOverview, paymentWord, refreshHelpMic, shownVersion } from '../src/control/helpFacts';
import { noteStarterWait } from '../src/control/starterWait';
import { micSeen, openCapture } from '../src/capture';
import type { BudgetView } from '../src/control/types';
import { vi } from 'vitest';
import { createRoot, createSignal } from 'solid-js';
import { boxPage, type BoxPageInput } from '../src/control/boxPage';
import { OfflineNode } from '../src/control/OfflineNode';
import type { NodeOverview } from '../src/control/types';
import type { NodeStatus } from '../src/onboarding/pairing';
import { appDa, appEn } from '../src/appCopy';
import { setLanguagePref } from '../src/i18n';
import { appReleased, bundledBoxTag } from '../vite.config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Made-up values that look private, put together here so that no scan of the source mistakes them for real ones.
const IP = [100, 101, 102, 103].join('.');
const HOME = ['', 'Users', 'kanarie', 'Library'].join('/');
const WORDS = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract', 'absurd', 'abuse', 'access', 'accident'].join(' ');

// Made-up values that must never reach the text for a helper.
const NODE = 'ab'.repeat(32);
const CANARIES = [NODE, 'c0ffee'.repeat(5) + 'aa', 'Anna Kanarie', 'KANARIE-BESKED', 'lnbc1kanarie0pp5qqqsyqcyq5', 'bc1qkanarie0xyz',
  IP, 'anna-mac.tailnet.ts.net', HOME, WORDS, '98765'];
const loud = CANARIES.join(' ');

const overview = (over: Partial<NodeOverview> = {}): NodeOverview => ({
  node_id: NODE, status: loud, version: 'Anna Kanarie', connected_peers: 98765, e2ee_sessions: 7, pending_deliveries: 3,
  lightning_available: true, block_height: 123456, uptime_secs: 99999, lightning_backend: loud, chain_backend: loud,
  network: loud, node_version: loud, stun_url: `stun:${IP}:3478`, read_at: 1, ...over,
});
const status = (over: Partial<NodeStatus> = {}): NodeStatus => ({ ready: false, node_id: NODE, error: loud, ...over });

const page = (s: NodeStatus, over: Partial<BoxPageInput> = {}) => boxPage({ status: s, lastRead: s, held: false, remote: false, ...over });

describe('the text for whoever helps', () => {
  afterEach(() => { setLanguagePref('en'); });

  it('carries none of the canaries, however they are put in', () => {
    const text = helpReport({ box: 'koerer', ownBox: true, bundled: loud, overview: overview(), released: true, version: '0.1.4', commit: loud, lang: loud,
      approval: loud as never, payment: loud as never, friends: loud, mic: loud as never });
    for (const c of CANARIES) expect(text, c).not.toContain(c);
    for (const key of ['venner', 'godkendelse', 'betaling', 'mikrofon']) expect(text).toContain(`${key}: ukendt\n`);
    expect(text).not.toMatch(/[0-9a-f]{8}/i);
    // No run of six digits outside the time, no path or address signs, nothing outside ASCII.
    const body = text.split('\n').filter((l) => !l.startsWith('tid: ')).join('\n');
    expect(body).not.toMatch(/\d{6}|[/@]/);
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });

  it('is the fixed lines only, each in its own shape, and unknown for anything else', () => {
    const odd = ['', ' ', '9.9', '1.2.3.4', 'Anna', 'x'.repeat(40), '-1', '1e3', 'NaN', 'mainnet2', '<script>', '0.1.4 ', 'v', '1000'];
    for (const value of odd) {
      const text = helpReport({ box: 'koerer', ownBox: true, bundled: value, overview: overview({ version: value, node_version: value, network: value, connected_peers: Number(value) }), commit: value, lang: value, released: true, version: value });
      const lines = text.split('\n');
      expect(lines[0]).toBe('BitSov hjaelp-oplysninger');
      expect(lines.slice(1).map((l) => l.split(': ')[0])).toEqual(HELP_REPORT_SHAPES.map(([k]) => k));
      lines.slice(1).forEach((line, i) => expect(line.slice(HELP_REPORT_SHAPES[i][0].length + 2), line).toMatch(HELP_REPORT_SHAPES[i][1]));
    }
    const good = helpReport({ box: 'koerer', ownBox: true, bundled: 'v0.3.0-rc25', overview: overview({ version: 'api v2', network: 'signet', connected_peers: 3 }),
      released: true, version: '0.1.4', commit: '0123456789ab', lang: 'da', now: new Date('2026-12-22T10:00:00Z') });
    expect(good).toContain('app_version: 0.1.4\napp_build: 0123456789ab\napp_sprog: da\nbox_version: v0.3.0-rc25 medfoelgende\nbox_net: signet\nbox_tilstand: koerer\nkontakter_forbundet: 3');
    expect(good).toContain('kontakter_forbundet: 3\nvenner: ukendt\ngodkendelse: ukendt\nbetaling: ukendt\nmikrofon: ukendt\nstartpenge: ukendt\ntid: ');
    expect(good.endsWith('tid: 2026-12-22T10:00:00.000Z')).toBe(true);
  });

  it('takes the box version from a true source only, never the API label', () => {
    // What the host hands the page for a real node's owner /status (control.rs node_overview):
    // the node's `version` is its protocol number, which the host writes as "api v2".
    const host: NodeOverview = JSON.parse(`{"node_id":"${NODE}","status":"ok","version":"api v2","connected_peers":2,"e2ee_sessions":1,
      "pending_deliveries":0,"lightning_available":true,"block_height":230000,"uptime_secs":61,"lightning_backend":"ldk","chain_backend":"esplora",
      "capabilities":["energy_v1"],"network":"signet","read_at":1}`);
    const lines = (over: Partial<Parameters<typeof helpReport>[0]>) => helpReport({ box: 'koerer', overview: host, released: true, version: '0.1.4', bundled: 'v0.3.0-rc25', ...over });
    // A release's own box on this computer is the build it bundles, and says so.
    expect(lines({ ownBox: true })).toContain('box_version: v0.3.0-rc25 medfoelgende\nbox_net: signet\nbox_tilstand: koerer\nkontakter_forbundet: 2');
    // A box elsewhere, a box not yet known to be this one, or a development build: no true version.
    expect(lines({ ownBox: false })).toContain('box_version: ukendt');
    expect(lines({})).toContain('box_version: ukendt');
    expect(lines({ ownBox: true, released: false })).toContain('box_version: ukendt');
    expect(lines({ ownBox: true })).not.toContain('api');
  });

  it('says the running box\'s own release when its status gives one, before any bundled pin', () => {
    // The host's overview for a real node's owner /status at rc25: `version` is the protocol
    // number (the host writes "api v2"), `node_version` the release (control.rs node_release).
    const host: NodeOverview = JSON.parse(`{"node_id":"${NODE}","status":"ok","version":"api v2","node_version":"0.3.0-rc25","connected_peers":2,
      "e2ee_sessions":1,"pending_deliveries":0,"lightning_available":true,"block_height":230000,"uptime_secs":61,"lightning_backend":"ldk",
      "chain_backend":"esplora","capabilities":["energy_v1"],"network":"signet","read_at":1}`);
    const lines = (over: Partial<Parameters<typeof helpReport>[0]>) => helpReport({ box: 'koerer', overview: host, released: true, version: '0.1.4', bundled: 'v0.3.0-rc27', ...over });
    // The box's own word wins over the pin, for its own box, a box elsewhere and a development build alike.
    expect(lines({ ownBox: true })).toContain('box_version: 0.3.0-rc25\nbox_net: signet');
    expect(lines({ ownBox: false })).toContain('box_version: 0.3.0-rc25\n');
    expect(lines({ released: false })).toContain('box_version: 0.3.0-rc25\n');
    // Out of shape is not a release: the pin for its own box, else unknown.
    for (const bad of ['api v2', 'v0.3.0', '0.3.0-RC25', '0.3.0 ', '0.3', `0.3.0-${'a'.repeat(17)}`, loud]) {
      const o = { ...host, node_version: bad };
      expect(lines({ overview: o, ownBox: true }), bad).toContain('box_version: v0.3.0-rc27 medfoelgende\n');
      expect(lines({ overview: o, ownBox: false }), bad).toContain('box_version: ukendt\n');
    }
    expect(lines({ overview: { ...host, node_version: null }, ownBox: false })).toContain('box_version: ukendt\n');
  });

  it('after one box is replaced by another, says nothing of the old one until the new one\'s own overview lands', () => {
    const A = 'aa'.repeat(32);
    const B = 'bb'.repeat(32);
    const a = overview({ node_id: A, network: 'mainnet', node_version: '0.3.0-rc25', connected_peers: 7 });
    const b = overview({ node_id: B.toUpperCase(), network: 'signet', node_version: '0.3.0-rc27', connected_peers: 2 });
    const [connected, setConnected] = createSignal<string | null>(A);
    createRoot((done) => {
      followHelpBox(() => 'koerer', () => false, connected);
      noteHelpOverview(a);
      expect(helpOverview()).toBe(a);
      expect(currentHelpReport()).toContain('box_version: 0.3.0-rc25\nbox_net: mainnet\nbox_tilstand: koerer\nkontakter_forbundet: 7');
      // B is connected and ready, its overview not read yet: A's network, count and version are not B's.
      setConnected(B);
      expect(helpOverview()).toBeNull();
      expect(currentHelpReport()).toContain('box_version: ukendt\nbox_net: ukendt\nbox_tilstand: koerer\nkontakter_forbundet: ukendt');
      // A late answer from A never lands as B's.
      noteHelpOverview(a);
      expect(helpOverview()).toBeNull();
      // B's own overview (an id in another case is the same id).
      noteHelpOverview(b);
      expect(currentHelpReport()).toContain('box_version: 0.3.0-rc27\nbox_net: signet\nbox_tilstand: koerer\nkontakter_forbundet: 2');
      // ...and A's late answer after it does not overwrite it.
      noteHelpOverview(a);
      expect(helpOverview()).toBe(b);
      // Nothing connected: no overview is anyone's.
      setConnected(null);
      expect(helpOverview()).toBeNull();
      // An overview with no id names no box.
      setConnected(A);
      noteHelpOverview({ ...a, node_id: '' });
      expect(helpOverview()).toBeNull();
      followHelpBox(null);
      noteHelpOverview(null);
      done();
    });
  });

  it('the bundled version is the pin the fetch script verifies', () => {
    const script = readFileSync(resolve(__dirname, '../scripts/fetch-node-sidecar.sh'), 'utf8');
    const pin = /^TAG="([^"]+)"$/m.exec(script)![1];
    expect(bundledBoxTag()).toBe(pin);
    expect(helpReport({ box: 'koerer', overview: null, released: true, version: '0.1.4', ownBox: true, bundled: bundledBoxTag() })).toContain(`box_version: ${pin} medfoelgende`);
    expect(bundledBoxTag('TAG="v1.2.3"; rm -rf /')).toBe('unknown');
    expect(bundledBoxTag('# no pin')).toBe('unknown');
  });

  it('a development build may say it has changes', () => {
    expect(helpReport({ box: 'ukendt', overview: null, commit: '0123456789ab-dirty' })).toContain('app_build: 0123456789ab-dirty');
  });

  it('says a development build is one, and works with no box at all', () => {
    expect(helpReport({ box: 'ukendt', overview: null, released: false, version: '0.1.4' })).toContain('app_version: udvikling');
    expect(helpReport({ box: 'ukendt', overview: null })).toContain('box_tilstand: ukendt\nkontakter_forbundet: ukendt');
  });

  it('names the box by one known word', () => {
    expect(page(status({ box_stopped: true }))).toBe('stoppet');
    expect(page(status({ box_slow: true, error: null }))).toBe('traege');
    expect(page(status({ locked: true }))).toBe('laast');
    expect(page(status({ network_refusal: 'mainnet' }))).toBe('net_afvist');
    expect(page(status({ ready: true, error: null }))).toBe('koerer');
    expect(page(status({ error: null }))).toBe('starter');
    // The cases a copy of the status got wrong: a cooldown while the host still says ready, and a read that threw.
    expect(page(status({ ready: true, error: null, retry_after_secs: 20 }))).toBe('svarer_ikke');
    expect(page({ ready: false, node_id: null, error: 'Error: no answer' }, { lastRead: status({ ready: true, error: null }) })).toBe('svarer_ikke');
    expect(page(status({ error: 'the box ended' }))).toBe('stoppet');
    expect(page(status({ error: 'the box ended' }), { remote: true })).toBe('svarer_ikke');
    expect(page(status({ error: 'not finished' }), { held: true })).toBe('holdt');
    // In the text, the held page is said as what it is: the phone's setup did not finish (not a payment held).
    expect(helpReport({ box: 'holdt', overview: null })).toContain('box_tilstand: telefon_ikke_faerdig\n');
    expect(helpReport({ box: 'holdt', overview: null })).not.toMatch(/: holdt\b/);
    // A count of contacts is said only while the box runs.
    expect(helpReport({ box: 'svarer_ikke', overview: overview({ connected_peers: 3 }) })).toContain('kontakter_forbundet: ukendt');
  });
});

describe('the lines that tell the likely failures apart', () => {
  const NOW = 1_800_000_000_000;
  const grant = (remaining: number, endsIn = 86_400_000) => ({ expires_at_ms: NOW + endsIn, budget_msat: 25_000_000, remaining_msat: remaining, per_call_max_msat: 1 });
  const view = (over: Partial<BudgetView> = {}): BudgetView => ({
    paused: false, waiting_for_owner: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
    preset: 'everyday', ceiling_msat: 1, spent_msat: 0, unsettled_msat: 0, rows: [], presets: [], window_ms: 1, max_daily_msat: 1,
    node_grant: null, ...over,
  } as unknown as BudgetView);
  const approval = (over: Partial<Parameters<typeof approvalWord>[0]> = {}) =>
    approvalWord({ budget: view(), stale: false, deviceApprovals: 'enabled', deviceRefused: false, nowMs: NOW, ...over });

  it('godkendelse: the week\'s approval, in four words, else ukendt', () => {
    expect(approval({ budget: view({ node_grant: grant(12_000_000) as never }) })).toBe('ok');
    expect(approval({ budget: view({ node_grant: grant(0) as never }) })).toBe('brugt_op');
    expect(approval({ budget: view() })).toBe('mangler');
    // A grant that has ended is no approval.
    expect(approval({ budget: view({ node_grant: grant(12_000_000, -1) as never }) })).toBe('mangler');
    // Approvals off on the box, refused for this device, or spending paused: switched off.
    expect(approval({ deviceApprovals: 'disabled' })).toBe('slaaet_fra');
    expect(approval({ deviceApprovals: 'unavailable', budget: view({ node_grant: grant(5) as never }) })).toBe('slaaet_fra');
    expect(approval({ deviceRefused: true })).toBe('slaaet_fra');
    expect(approval({ budget: view({ paused: true }) })).toBe('slaaet_fra');
    // Nothing read, or a read that proves nothing: unknown, never a guess.
    expect(approval({ budget: null })).toBe('ukendt');
    expect(approval({ stale: true, budget: view({ node_grant: grant(5) as never }) })).toBe('ukendt');
    expect(approval({ deviceApprovals: null, budget: view({ node_grant: grant(5) as never }) })).toBe('ok');
  });

  it('betaling: a payment whose outcome is open, else none; unknown without a read', () => {
    expect(paymentWord(view(), false)).toBe('ingen_aaben');
    expect(paymentWord(view({ unsettled_msat: 3_000 }), false)).toBe('en_venter');
    expect(paymentWord(null, false)).toBe('ukendt');
    expect(paymentWord(view({ unsettled_msat: 3_000 }), true)).toBe('ukendt');
  });

  it('venner: how many contacts are connected out of how many, so "nobody" is told from "one asleep"', () => {
    expect(friendsWord([{ connected: false }, { connected: false }, { connected: false }, { connected: false }])).toBe('0_af_4');
    expect(friendsWord([{ connected: true }, { connected: true }, { connected: true }, { connected: false }])).toBe('3_af_4');
    expect(friendsWord([])).toBe('0_af_0');
    expect(friendsWord(null)).toBe('ukendt');
  });

  it('mikrofon: this run\'s own answer first, then the system\'s, else ukendt', () => {
    expect(micWord(null, null)).toBe('ukendt');
    expect(micWord(null, 'granted')).toBe('ok');
    expect(micWord(null, 'denied')).toBe('naegtet');
    expect(micWord(null, 'prompt')).toBe('ikke_spurgt');
    expect(micWord('naegtet', 'prompt')).toBe('naegtet');
    expect(micWord('ok', null)).toBe('ok');
  });

  it('the microphone\'s answer is noted where it is asked for, and the system is read when the text is copied', async () => {
    const deny = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: async () => { throw deny; } } });
    await expect(openCapture({ audio: true })).rejects.toBe(deny);
    expect(micSeen()).toBe('naegtet');
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    await openCapture({ audio: true });
    expect(micSeen()).toBe('ok');
    // A camera alone says nothing of the microphone.
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: async () => { throw deny; } } });
    await expect(openCapture({ video: true, audio: false })).rejects.toBe(deny);
    expect(micSeen()).toBe('ok');
    vi.stubGlobal('navigator', { ...navigator, permissions: { query: async () => ({ state: loud }) } });
    await refreshHelpMic();
    vi.unstubAllGlobals();
  });

  it('each fact carries the box whose read gave it, never the box connected now', () => {
    const A = 'aa'.repeat(32);
    const B = 'BB'.repeat(32);
    const base = { budget: view({ node_grant: grant(5) as never }), budgetFrom: A, stale: false, deviceApprovals: 'enabled', keysFrom: A,
      deviceRefused: false, contacts: [{ connected: true }], contactsFrom: A, nowMs: NOW };
    expect(helpBoxFacts(base)).toEqual({ approval: { from: A, word: 'ok' }, payment: { from: A, word: 'ingen_aaben' }, friends: { from: A, word: '1_af_1' } });
    // After a switch to B, a contact list B gave and a budget still from A: each keeps its own box.
    const mixed = helpBoxFacts({ ...base, contactsFrom: B });
    expect(mixed.friends.from).toBe(B.toLowerCase());
    expect(mixed.payment.from).toBe(A);
    // Budget from one box, device keys from another: the approval is neither box's.
    expect(helpBoxFacts({ ...base, keysFrom: B }).approval.from).toBe('');
    // Keys not read: the budget's box alone; no budget read: the keys' box alone.
    expect(helpBoxFacts({ ...base, deviceApprovals: undefined, keysFrom: B }).approval.from).toBe(A);
    expect(helpBoxFacts({ ...base, budget: null, deviceApprovals: 'disabled', keysFrom: B }).approval).toEqual({ from: B.toLowerCase(), word: 'slaaet_fra' });
    // Nothing read: no box at all.
    const none = helpBoxFacts({ ...base, budget: null, deviceApprovals: undefined, contacts: null });
    expect([none.approval.from, none.payment.from, none.friends.from]).toEqual(['', '', '']);
  });

  it('a refusal for microphone and camera together is not the microphone\'s answer; the system\'s permission is', async () => {
    const deny = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const [connected] = createSignal<string | null>(null);
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    await openCapture({ audio: true });
    expect(micSeen()).toBe('ok');
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: async () => { throw deny; } } });
    await expect(openCapture({ audio: true, video: true })).rejects.toBe(deny);
    // Perhaps only the camera was refused: the microphone's own answer stands.
    expect(micSeen()).toBe('ok');
    // The microphone alone refused: that is its answer.
    await expect(openCapture({ audio: true })).rejects.toBe(deny);
    expect(micSeen()).toBe('naegtet');
    vi.unstubAllGlobals();
    // With no answer of its own in this run, the system's permission decides.
    createRoot((done) => { followHelpBox(() => 'koerer', () => false, connected); done(); });
    expect(micWord(null, 'denied')).toBe('naegtet');
    expect(micWord(null, 'granted')).toBe('ok');
    followHelpBox(null);
  });

  it('every new line takes only its closed words; anything else is ukendt', () => {
    const line = (k: string, over: Partial<Parameters<typeof helpReport>[0]>) => new RegExp(`${k}: (\\S+)`).exec(helpReport({ box: 'koerer', overview: null, ...over }))![1];
    for (const w of ['ok', 'mangler', 'brugt_op', 'slaaet_fra']) expect(line('godkendelse', { approval: w as never })).toBe(w);
    for (const w of ['ingen_aaben', 'en_venter']) expect(line('betaling', { payment: w as never })).toBe(w);
    for (const w of ['ok', 'naegtet', 'ikke_spurgt']) expect(line('mikrofon', { mic: w as never })).toBe(w);
    expect(line('venner', { friends: '2_af_5' })).toBe('2_af_5');
    for (const bad of ['', 'OK', 'ok ', 'Anna', NODE, '1000_af_4', '2_af_', 'a_af_b', '-1_af_2', loud]) {
      expect(line('godkendelse', { approval: bad as never }), bad).toBe('ukendt');
      expect(line('betaling', { payment: bad as never }), bad).toBe('ukendt');
      expect(line('mikrofon', { mic: bad as never }), bad).toBe('ukendt');
      expect(line('venner', { friends: bad }), bad).toBe('ukendt');
    }
  });

  it('the box\'s own lines, the starter word included, are said only for the box connected now', () => {
    const A = 'aa'.repeat(32);
    const B = 'bb'.repeat(32);
    const [connected, setConnected] = createSignal<string | null>(A);
    createRoot((done) => {
      followHelpBox(() => 'koerer', () => false, connected);
      noteHelpBoxFacts({ approval: { from: A.toUpperCase(), word: 'brugt_op' }, payment: { from: A, word: 'en_venter' }, friends: { from: A, word: '0_af_4' } });
      noteStarterWait({ nodeId: A, word: 'venter', late: true });
      expect(currentHelpReport()).toContain('venner: 0_af_4\ngodkendelse: brugt_op\nbetaling: en_venter\nmikrofon: ');
      expect(currentHelpReport()).toContain('startpenge: venter efter_30_min\n');
      // Box B is connected now: A's lines are not B's.
      setConnected(B);
      expect(currentHelpReport()).toContain('venner: ukendt\ngodkendelse: ukendt\nbetaling: ukendt\nmikrofon: ');
      expect(currentHelpReport()).toContain('startpenge: ukendt\n');
      // Each fact is said for its own box only: B's fresh contact list, A's budget still held.
      noteHelpBoxFacts({ approval: { from: A, word: 'ok' }, payment: { from: A, word: 'ingen_aaben' }, friends: { from: B, word: '2_af_3' } });
      expect(currentHelpReport()).toContain('venner: 2_af_3\ngodkendelse: ukendt\nbetaling: ukendt\n');
      // A fact no box gave says nothing.
      noteHelpBoxFacts({ approval: { from: '', word: 'ok' }, payment: { from: '', word: 'ingen_aaben' }, friends: { from: '', word: '1_af_1' } });
      expect(currentHelpReport()).toContain('venner: ukendt\ngodkendelse: ukendt\nbetaling: ukendt\n');
      setConnected(null);
      expect(currentHelpReport()).toContain('startpenge: ukendt\n');
      noteHelpBoxFacts(null);
      noteStarterWait(null);
      followHelpBox(null);
      done();
    });
  });
});

describe('the line a photo carries', () => {
  afterEach(() => { setLanguagePref('en'); followHelpBox(null); noteHelpOverview(null); document.body.innerHTML = ''; });

  it('reads version, day and the box, and "udvikling" outside a release', () => {
    setLanguagePref('da');
    expect(shownVersion(true, '0.1.4')).toBe('0.1.4');
    expect(shownVersion(false, '0.1.4')).toBe('udvikling');
    expect(helpStatusLine('koerer', new Date(2026, 11, 22))).toBe('BitSov udvikling · 22. dec. · boksen kører');
    expect(helpStatusLine('stoppet', new Date(2026, 11, 22))).toBe('BitSov udvikling · 22. dec. · boksen er stoppet');
  });

  it('only a release build is a release', () => {
    expect(appReleased({ BITSOV_RELEASE: '1', BITSOV_APP_VERSION: '0.1.4' })).toBe(true);
    expect(appReleased({ BITSOV_APP_VERSION: '0.1.4' })).toBe(false);
    expect(appReleased({ BITSOV_RELEASE: '1', BITSOV_APP_VERSION: 'v1' })).toBe(false);
  });

  it('the Help page shows the line and copies the text, and so does the page of a box that cannot be reached', async () => {
    followHelpBox(() => 'stoppet');
    noteHelpOverview(overview());
    let copied = '';
    const dispose = render(() => <HelpPage copy={async (text) => { copied = text; }} />, document.body);
    expect(document.querySelector('[data-help-status-line]')?.textContent).toContain('your box has stopped');
    (document.querySelector('[data-help-copy]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied).toContain('box_tilstand: stoppet');
    for (const c of CANARIES) expect(copied, c).not.toContain(c);
    expect(document.querySelector('[data-help-copy-said]')?.textContent).toBe(appEn.helpCopied);
    dispose();
    const off = render(() => <OfflineNode remote={false} level={2} onRetry={async () => {}} />, document.body);
    expect(document.querySelector('[data-node-offline] [data-help-open]')).not.toBeNull();
    expect(document.querySelector('[data-node-offline] [data-help-status-line]')).not.toBeNull();
    off();
  });

  it('a failed copy says to take a photo', async () => {
    const dispose = render(() => <HelpPage copy={async () => { throw new Error('denied'); }} />, document.body);
    (document.querySelector('[data-help-copy]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('[data-help-copy-said]')?.textContent).toBe(appEn.helpCopyFailed);
    dispose();
  });

  it('the card says what it holds, in both languages', () => {
    expect(appDa.helpCopyDetails).toBe('Kopiér oplysninger til den, der hjælper mig');
    expect(appDa.helpCopyDetailsHint).toBe('Indeholder ingen beskeder, navne, nøgler, adresser eller beløb.');
    for (const k of HELP_CARD_KEYS) { expect((appEn as Record<string, string>)[k]).toBeTruthy(); expect((appDa as Record<string, string>)[k]).toBeTruthy(); }
  });
});

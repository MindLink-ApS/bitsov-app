import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { HelpPage, HELP_CARD_KEYS } from '../src/control/HelpPage';
import { currentHelpReport, followHelpBox, helpOverview, helpReport, helpStatusLine, HELP_REPORT_SHAPES, noteHelpOverview, shownVersion } from '../src/control/helpFacts';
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
    const text = helpReport({ box: 'koerer', ownBox: true, bundled: loud, overview: overview(), released: true, version: '0.1.4', commit: loud, lang: loud });
    for (const c of CANARIES) expect(text, c).not.toContain(c);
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
    expect(good).toContain('kontakter_forbundet: 3\nstartpenge: ukendt\ntid: ');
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
    // A count of contacts is said only while the box runs.
    expect(helpReport({ box: 'svarer_ikke', overview: overview({ connected_peers: 3 }) })).toContain('kontakter_forbundet: ukendt');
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

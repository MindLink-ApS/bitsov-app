import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { HelpPage, HELP_CARD_KEYS } from '../src/control/HelpPage';
import { followHelpBox, helpReport, helpStatusLine, HELP_REPORT_SHAPES, noteHelpOverview, shownVersion } from '../src/control/helpFacts';
import { boxPage, type BoxPageInput } from '../src/control/boxPage';
import { OfflineNode } from '../src/control/OfflineNode';
import type { NodeOverview } from '../src/control/types';
import type { NodeStatus } from '../src/onboarding/pairing';
import { appDa, appEn } from '../src/appCopy';
import { setLanguagePref } from '../src/i18n';
import { appReleased } from '../vite.config';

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
  network: loud, stun_url: `stun:${IP}:3478`, read_at: 1, ...over,
});
const status = (over: Partial<NodeStatus> = {}): NodeStatus => ({ ready: false, node_id: NODE, error: loud, ...over });

const page = (s: NodeStatus, over: Partial<BoxPageInput> = {}) => boxPage({ status: s, lastRead: s, held: false, remote: false, ...over });

describe('the text for whoever helps', () => {
  afterEach(() => { setLanguagePref('en'); });

  it('carries none of the canaries, however they are put in', () => {
    const text = helpReport({ box: 'koerer', overview: overview(), released: true, version: '0.1.4', commit: loud, lang: loud });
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
      const text = helpReport({ box: 'koerer', overview: overview({ version: value, network: value, connected_peers: Number(value) }), commit: value, lang: value, released: true, version: value });
      const lines = text.split('\n');
      expect(lines[0]).toBe('BitSov hjaelp-oplysninger');
      expect(lines.slice(1).map((l) => l.split(': ')[0])).toEqual(HELP_REPORT_SHAPES.map(([k]) => k));
      lines.slice(1).forEach((line, i) => expect(line.slice(HELP_REPORT_SHAPES[i][0].length + 2), line).toMatch(HELP_REPORT_SHAPES[i][1]));
    }
    const good = helpReport({ box: 'koerer', overview: overview({ version: '0.3.0-rc26', network: 'signet', connected_peers: 3 }),
      released: true, version: '0.1.4', commit: '0123456789ab', lang: 'da', now: new Date('2026-12-22T10:00:00Z') });
    expect(good).toContain('app_version: 0.1.4\napp_build: 0123456789ab\napp_sprog: da\nbox_version: 0.3.0-rc26\nbox_net: signet\nbox_tilstand: koerer\nkontakter_forbundet: 3');
    expect(good).toContain('tailscale: ukendt\nmikrofon: ukendt');
    expect(good.endsWith('tid: 2026-12-22T10:00:00.000Z')).toBe(true);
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

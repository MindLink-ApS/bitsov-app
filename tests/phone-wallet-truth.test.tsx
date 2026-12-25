import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { resetContactsForTests } from '../src/control/petnames';
import { logActivity, resetActivityLog, type LoggedActivity } from '../src/control/wallet';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';

type Wallet = Awaited<ReturnType<Source['wallet']>>;
let dispose: (() => void) | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
const HOUR = 3_600_000;
beforeEach(() => { localStorage.clear(); resetContactsForTests(); resetActivityLog(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function wallet(change: (w: Wallet) => Wallet = (w) => w, edit: (s: Source) => void = () => {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network: 'signet', node_id: SAMPLE_OWN_ID });
  source.wallet = async () => change({ ...base, lightning_spendable_sats: 12_345 });
  source.messages = async () => [];
  edit(source);
  dispose = render(() => <ControlCenter source={source} active ready live phone remote localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
}
const again = () => { dispose!(); dispose = undefined; document.body.innerHTML = ''; };

const request = (id: string, more: Partial<LoggedActivity>): LoggedActivity => ({ id, at: Date.now() - 3 * HOUR, kind: 'invoice', direction: 'in', msat: 2_000_000, who: null, label: 'Invoice', status: 'waiting', expiresAt: Date.now() - 2 * HOUR, readLate: Date.now() - HOUR, ...more });

it('a request nobody paid has no plus and is not drawn as money that came; one that was paid has both', async () => {
  logActivity([request('unpaid', {}), request('paid', { status: 'paid', at: Date.now() - 4 * HOUR })], SAMPLE_OWN_ID);
  await wallet();
  const sum = (id: string) => $(`[data-wallet-recent] [data-activity-id="${id}"] .phone-recent-money > strong`)!;
  expect(sum('unpaid').textContent).toBe('2,000 sats');
  expect(sum('unpaid').classList.contains('not-moved')).toBe(true);
  expect(sum('paid').textContent).toBe('+2,000 sats');
  expect(sum('paid').classList.contains('not-moved')).toBe(false);
  expect(readFileSync('src/styles.css', 'utf8')).toMatch(/\.phone-recent-money > strong\.not-moved\s*\{[^}]*font-weight:\s*400/);
});

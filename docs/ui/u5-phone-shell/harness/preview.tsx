// Read-only native preview. Production components, sample data, no node or signing.
import { render } from 'solid-js/web';
import { ControlCenter } from '../../../../src/control/Shell';
import { OfflineNode } from '../../../../src/control/OfflineNode';
import { FirstSpendSheet } from '../../../../src/control/FirstSpendSheet';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS } from '../../../../src/control/sample';
import { setLanguagePref, t } from '../../../../src/i18n';
import { applyResolvedTheme } from '../../../../src/control/prefs';
import { installKeyboardViewport } from '../../../../src/ios/keyboard';
import { installEdgeBack } from '../../../../src/ios/edgeBack';
import '../../../../src/styles.css';
import { geometry } from './geometry';
import { Show } from 'solid-js';
import { RegtestTestBuildNote } from '../../../../src/onboarding/RegtestTestBuildNote';
import { PhoneOnboarding } from '../../../../src/onboarding/PhoneOnboarding';
import { INITIAL_PAIRING } from '../../../../src/onboarding/pairing';
import '../../../../src/onboarding/phoneOnboarding.css';
const query = new URLSearchParams(location.search);
const lang = query.get('lang') === 'da' ? 'da' : 'en';
const scene = query.get('scene') || 'list';
setLanguagePref(lang);
document.documentElement.dataset.platform = query.get('platform') || 'ios';
(globalThis as any).__TAURI_INTERNALS__ = {};
applyResolvedTheme('dark'); installKeyboardViewport(); installEdgeBack();
const forbid = () => { throw new Error('U5 preview forbids transactions, approvals and calls'); };
const base = sampleSource({ rooms: true });
const reads = new Set(['nodeOverview', 'peers', 'rooms', 'wallet', 'spendStatus', 'deviceStatus', 'budget', 'budgetPresets', 'messages', 'price', 'filePrice', 'opList', 'roomMembers', 'roomQuote', 'doorPrice', 'energy', 'membrane', 'frontDoor', 'starterCurrent', 'fundingAddress', 'invoiceStatus']);
// The sample source has no host access. In addition, reject all writes by name.
const source = new Proxy(base, { get(target, key: keyof typeof base) {
  if (key === 'peers' && scene === 'contacts-error') return async () => { throw new Error('Contacts unavailable'); };
  if (key === 'opList' && scene === 'repair') return async () => ({ operations: [], skipped: 0, has_more: false, unresolved_calls: [{ index_id: 'c'.repeat(64), acknowledged: false, hangup_cap_msat: 5000 }] });
  if (key === 'onLive') return async (handler: any) => { handler({ type: 'link', state: scene === 'offline' ? 'closed' : 'open', detail: null }); return () => {}; };
  if (key === 'budgetStatus' && scene === 'budget-open') return async () => { const value = await base.budgetStatus(); return { ...value, autopay: { state: 'open', open_until_ms: Date.now() + 3_600_000, ceiling_msat: value.ceiling_msat, basis: null }, rows: [] }; };
  if (key === 'spendStatus' && scene === 'spend-open') return async () => ({ state: 'open', basis: null, open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  if (key === 'starterCurrent') return async () => ({ state: 'not_requested', hub_configured: true });
  if (key === 'nodeOverview') return async () => { const value = await base.nodeOverview(); return { ...value, network: 'signet', capabilities: [...(value.capabilities ?? []), 'starter_channel_request_v1'] }; };
  if (typeof target[key] === 'function' && /send|approve|request|signal|pay|keysend|invoice$|accept|join|grant|resume|endCall/i.test(key) && !reads.has(key)) return forbid;
  return target[key];
} });
// `regtest=1`: the debug regtest-test build's note above the screen, as App renders it.
const regtest = query.get('regtest') === '1';
const never = () => new Promise<never>(() => {});
render(() => <>
  <Show when={regtest}><RegtestTestBuildNote /></Show>
  <Show when={scene === 'phone-onboarding'} fallback={
    <ControlCenter source={source} active ready={scene !== 'offline'} live={scene !== 'offline'} offline={scene === 'offline' ? <OfflineNode remote onRetry={() => {}} /> : undefined} error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />}>
    <div class="phone-flow-host">
      <PhoneOnboarding status={() => ({ ready: false, node_id: null, error: null, phone_setup: false })} pairing={() => INITIAL_PAIRING}
        device={() => null} platform="ios" preview={never} connect={never} retry={never} forget={never}
        beginJoin={never} join={never} openSettings={never} openTailscale={never} onDone={() => {}} />
    </div>
  </Show>
</>, document.getElementById('root')!);
const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)?.click();
setTimeout(() => {
  if (['chat', 'first-spend', 'pay', 'keyboard'].includes(scene)) click('[data-phone-list] [data-track^="peer:"]');
  if (scene === 'wallet' || scene === 'starter') click('[data-phone-tab="wallet"]');
  if (scene === 'you') click('[data-phone-tab="you"]');
  if (scene === 'first-spend') {
    // Mount the actual top-layer sheet over the actual shell without pressing Send.
    const mount = document.createElement('div'); document.body.append(mount);
    render(() => <FirstSpendSheet presets={SAMPLE_PRESETS} initialPreset="careful" maxDailyMsat={100_000_000}
      costLine={t('firstSpendCost', '1 sat', '2 sats', '5 sats', '8 sats')} blockedReason={null}
      onAllow={forbid} onCancel={() => {}} onPreset={() => {}} />, mount);
  }
  // Evidence shows the reachable recovery action after scrolling, without pressing it.
  if (scene === 'offline' || scene === 'repair') {
    const pane = document.querySelector<HTMLElement>('[data-phone-status]');
    const button = document.querySelector<HTMLElement>(scene === 'offline' ? '[data-node-offline] button' : '[data-call-repairs] button');
    if (pane && button) pane.scrollTop += Math.max(0, button.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 12);
  }
  if (scene === 'starter') setTimeout(() => click('[data-starter-entry]'), 400);
}, 500);
(window as any).phoneGeometry = () => geometry(scene, lang);

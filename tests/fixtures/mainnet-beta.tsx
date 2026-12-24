import { render } from 'solid-js/web';
import App, { Fund } from '../../src/App';
import { ControlCenter } from '../../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { setMainnetBuild } from '../../src/control/testMoney';
import { setLanguagePref } from '../../src/i18n';
import { MainnetBetaNote } from '../../src/onboarding/RegtestTestBuildNote';
import '../../src/styles.css';

// The mainnet beta on made-up data: nothing here reaches a box, and no words or address are real.
// scene=shell: the real shell on the sample box, as a box on another computer that reports ?net=.
// scene=setup | trust: the real app up to the point where a person sets up or connects such a box.
const params = new URLSearchParams(location.search);
const lang = params.get('lang') === 'da' ? 'da' : 'en';
const scene = params.get('scene') ?? 'shell';
const net = params.get('net');
setLanguagePref(lang);
document.documentElement.lang = lang;
document.documentElement.dataset.platform = 'desktop';
document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
const root = document.getElementById('root')!;

if (scene === 'shell') {
  setMainnetBuild(true);
  const source = sampleSource({ firstLiveMs: 1e9 });
  (source as { mode: string }).mode = 'node';
  const overview = source.nodeOverview;
  source.nodeOverview = async () => {
    const { network: _drop, ...rest } = await overview();
    return net ? { ...rest, network: net } : rest;
  };
  // The day and the week as the host gives them in this profile (src-tauri/src/mainnet_limits.rs).
  const budget = source.budgetStatus;
  source.budgetStatus = async () => {
    const b = await budget();
    return { ...b, max_daily_msat: 2_500_000, ceiling_msat: Math.min(b.ceiling_msat, 2_500_000), presets: b.presets.filter((p) => p.ceiling_msat <= 2_500_000) };
  };
  source.fundingAddress = async () => ({ address: 'made-up-address-for-this-picture', network: 'bitcoin', note: null });
  render(() => <>
    <MainnetBetaNote />
    <ControlCenter source={source} remote active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />}
      fund={(s, blocked, gate) => <Fund source={s} ready={() => true} moneyBlocked={blocked} gate={gate} />} />
  </>, root);
} else {
  const node = 'ab'.repeat(32);
  const pairing = { state: 'paired', scopes: ['read'], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: scene === 'setup' ? 'bootstrap' : null, trust_acknowledged_node_id: null };
  const refused = scene === 'refused';
  const answer = (cmd: string, args?: Record<string, unknown>): unknown => {
    if (cmd === 'node_status') return { ready: !refused, node_id: refused ? null : node, error: null, mainnet_beta: true, network_refusal: refused ? 'not_mainnet' : 'none' };
    if (cmd === 'pairing_status') return refused ? { ...pairing, state: 'unpaired' } : pairing;
    if (cmd === 'remote_owner_setup') {
      const action = ((args?.input ?? args) as { action?: string }).action;
      const expires_at = Date.now() / 1000 + 600;
      if (action === 'create') return { state: 'compare', words: ['noodle', 'gallery', 'demand', 'science'], expires_at };
      return { state: 'backup', mnemonic: Array.from({ length: 24 }, (_, i) => `example${i + 1}`).join(' '), backup_check: [0, 4, 9], expires_at };
    }
    throw new Error('unavailable');
  };
  (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
    transformCallback: () => 1, invoke: async (cmd: string, args?: Record<string, unknown>) => answer(cmd, args),
  };
  render(() => <App />, root);
}

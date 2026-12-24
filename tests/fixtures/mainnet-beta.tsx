import { render } from 'solid-js/web';
import App, { Fund } from '../../src/App';
import { ControlCenter } from '../../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../../src/control/sample';
import { setMainnetBuild } from '../../src/control/testMoney';
import type { LiveEvent } from '../../src/control/types';
import { setLanguagePref } from '../../src/i18n';
import { MainnetBetaNote } from '../../src/onboarding/RegtestTestBuildNote';
import '../../src/styles.css';

// The mainnet beta on made-up data: nothing here reaches a box, and no words or address are real.
// scene=shell: the real shell on the sample box, as a box on another computer that reports ?net=.
// ?call=short: that box holds 60 minutes for a call and has 80 sats left for each contact; =needs: an open
// budget approval that knows no contact; =long: the box holds 90 minutes;
// =week: a weekly budget signed with 700 sats a payment. ?ring=paid | free: the first contact calls this Mac.
// scene=setup | trust: the real app up to the point where a person sets up or connects such a box.
const params = new URLSearchParams(location.search);
const lang = params.get('lang') === 'da' ? 'da' : 'en';
const scene = params.get('scene') ?? 'shell';
const net = params.get('net');
const call = params.get('call');
const ring = params.get('ring');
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
    const box = call ? { ...rest, capabilities: [...(rest.capabilities ?? []), 'call_hold_renew_v1', 'call_continuity_v1', ...(call === 'week' ? ['owner_device_approval_v1', 'owner_device_approval_weekly_budget_v1', 'owner_device_approval_weekly_budget_self_v1'] : [])], max_call_minutes: call === 'long' ? 90 : 60, max_renewed_call_minutes: 60 } : rest;
    const known = ring === 'free' ? { ...box, capabilities: [...(box.capabilities ?? []), 'call_reply_free_v1'] } : box;
    return net ? { ...known, network: net } : known;
  };
  // The day and the week as the host gives them in this profile (src-tauri/src/mainnet_limits.rs).
  const budget = source.budgetStatus;
  source.budgetStatus = async () => {
    const b = await budget();
    const held = { ...b, max_daily_msat: 2_500_000, ceiling_msat: Math.min(b.ceiling_msat, 2_500_000), presets: b.presets.filter((p) => p.ceiling_msat <= 2_500_000) };
    if (!call) return held;
    const left = Object.fromEntries((await source.peers()).map((p) => [p.node_id.toLowerCase(), call === 'short' ? 80_000 : 2_500_000]));
    return { ...held, ceiling_msat: 2_500_000, rows: call === 'needs' ? [] : (await source.peers()).map((p) => ({ target: p.node_id.toLowerCase(), room: false, limit_msat: 100_000, spent_msat: 20_000, unsettled_msat: 0, spent_7d_msat: 20_000 })),
      ...(call === 'week' ? { box_budget: { daily_msat: 2_500_000, day_left_msat: 0, weekly_msat: 17_500_000, week_left_msat: 15_000_000, per_call_max_msat: 700_000 } } : {}),
      autopay: { ...held.autopay, state: call === 'needs' ? 'open' as const : 'off' as const },
      node_grant: { expires_at_ms: Date.now() + 86_000_000, budget_msat: 2_500_000, remaining_msat: 2_400_000, per_call_max_msat: call === 'week' ? 700_000 : 2_500_000, recipient_left_msat_by_recipient: left } };
  };
  if (call) source.callQuote = async () => ({ offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
    block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 906_000, minutes_payable: true });
  if (call === 'week') {
    source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
    source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null,
      device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  }
  if (ring) {
    const peers = source.peers;
    source.peers = async () => (await peers()).map((p) => ({ ...p, connected: true, free_replies: ring === 'free' }));
    source.onLive = async (live) => {
      const [from] = await peers();
      setTimeout(() => live({ type: 'message', room_id: null, message: { id: 'offer', kind: 400, sender: from.node_id, recipient: SAMPLE_OWN_ID, timestamp: Date.now(),
        plaintext: JSON.stringify({ v: 1, call_id: 'b'.repeat(32), media: 'audio', sdp: 'made up' }) } } as unknown as LiveEvent), 500);
      return () => {};
    };
  }
  source.fundingAddress = async () => ({ address: 'made-up-address-for-this-picture', network: 'bitcoin', note: null });
  render(() => <>
    <MainnetBetaNote />
    <ControlCenter source={source} remote remoteOnly active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />}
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

import { waitFor } from './helpers/fake-clock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import config, { firstSpendDefaultFlag } from '../vite.config';
import { firstSpendDefault } from '../src/control/firstSpendFlag';
import { budgetAmount, firstSpendReason, withinFirstSpendGrant } from '../src/control/FirstSpendSheet';
import {
  OWNER_DEVICE_APPROVAL,
  OWNER_DEVICE_WEEKLY_BUDGET,
  OWNER_DEVICE_WEEKLY_BUDGET_SELF,
  type DeviceKeysView,
} from '../src/control/ownerApproval';
import { setLanguagePref, t } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { saveSpendPreset } from '../src/control/prefs';
import { SAMPLE_PRESETS } from '../src/control/sample';
import { setShowLegacyRoomsUi } from '../src/control/Shell';
import type { BudgetView, SpendView } from '../src/control/types';

const OWN = '1'.repeat(64);
const ROBIN = 'a'.repeat(64);
const ROOM = '0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const DAY = 86_400_000;

const WEEKLY = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_WEEKLY_BUDGET];
const SELF = [...WEEKLY, OWNER_DEVICE_WEEKLY_BUDGET_SELF];

const paired: PairingView = {
  state: 'paired',
  scopes: ['read', 'receive'],
  short_code: 'ABCD-EFGH',
  code_from_node: true,
  reason: null,
  remote: true,
  bootstrap: null,
};

const locked: SpendView = {
  state: 'locked',
  basis: null,
  open_until_ms: null,
  pending: null,
  window_ms: 600_000,
  granted_op: null,
  armed_by_request: null,
};

const pendingSpend = (): SpendView => ({
  state: 'pending',
  basis: null,
  open_until_ms: null,
  pending: {
    op_id: 'ab12',
    expires_at_ms: Date.now() + 900_000,
    owner_action: 'konsensus grant --op ab12',
    owner_can_grant: true,
  },
  window_ms: 600_000,
  granted_op: null,
  armed_by_request: null,
});

function budgetView(extra: Partial<BudgetView> = {}): BudgetView {
  return {
    paused: false,
    autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
    waiting_for_owner: false,
    preset: 'careful',
    ceiling_msat: 500_000,
    spent_msat: 0,
    unsettled_msat: 0,
    rows: [],
    presets: SAMPLE_PRESETS,
    window_ms: DAY,
    max_daily_msat: 100_000_000,
    node_grant: null,
    armed_by_request: null,
    ...extra,
  };
}

function keysView(count: number, cooldownUntil: number | null = null, deviceApprovals = 'enabled'): DeviceKeysView {
  return {
    device_approvals: deviceApprovals,
    owner_device_count: count,
    device_keys: Array.from({ length: count }, (_, i) => ({
      key_id: `k${i + 1}`,
      fingerprint: `fp${i + 1}`,
      name: `Device ${i + 1}`,
      registered_at: 1_700_000_000,
    })),
    owner_key_cooldown_until: cooldownUntil,
  };
}

type Call = { cmd: string; args: Record<string, unknown> | undefined };
type Reply = (args?: Record<string, unknown>) => unknown;

type HostOptions = {
  budget?: BudgetView;
  spend?: SpendView;
  capabilities?: readonly string[];
  ownerDevices?: number;
  deviceApprovals?: string;
  cooldownUntil?: number | null;
  registered?: boolean;
  overrides?: Record<string, Reply>;
};

function stubHost(options: HostOptions = {}) {
  resetContactsForTests();
  setPetname(ROBIN, 'Robin');
  const calls: Call[] = [];
  let trustedNode: string | null = null;
  const callbacks = new Map<number, (e: unknown) => void>();
  const state = {
    budget: options.budget ?? budgetView(),
    spend: options.spend ?? locked,
  };
  const capabilities = options.capabilities ?? SELF;
  const registered = options.registered ?? true;
  const ownerDevices = options.ownerDevices ?? 1;
  const deviceApprovals = options.deviceApprovals ?? 'enabled';
  const cooldownUntil = options.cooldownUntil ?? null;

  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: (args) => { trustedNode = args!.node_id as string; return true; },
    pairing_status: () => ({ ...paired, trust_acknowledged_node_id: trustedNode }),
    node_overview: () => ({
      node_id: OWN,
      status: 'ok',
      version: 'api v2',
      connected_peers: 1,
      e2ee_sessions: 1,
      pending_deliveries: 0,
      lightning_available: true,
      block_height: 1,
      uptime_secs: 1,
      lightning_backend: 'ldk',
      chain_backend: 'esplora',
      read_at: Date.now(),
      capabilities,
    }),
    peers_list: () => [{ node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [{ id: ROOM, name: 'Mexico build', created_by: OWN, created_at: null }],
    room_members: () => [OWN, ROBIN],
    room_quote: () => ({
      room_id: ROOM,
      members: [{ node_id: ROBIN, msat: 2000, advertised: true, connected: true }],
      total_msat: 2000,
      unreachable: [],
      estimate: false,
    }),
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    device_key_status: () => ({
      available: true,
      state: registered ? 'registered' : 'none',
      fingerprint: registered ? 'AB' : null,
      owner_action: null,
      expires_at_ms: null,
    }),
    owner_device_keys: () => keysView(ownerDevices, cooldownUntil, deviceApprovals),
    owner_approvals_pending: () => [],
    spend_status: () => state.spend,
    budget_status: () => state.budget,
    first_contact_quote: (args) => ({
      recipient: args!.peer,
      admission_msat: 1000,
      message_msat: 1000,
      max_routing_fee_msat: 0,
      total_msat: 2000,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }),
    first_contact_request: () => null,
    budget_approve: (args) => {
      state.spend = pendingSpend();
      state.budget = {
        ...state.budget,
        waiting_for_owner: true,
        ceiling_msat: args!.ceiling_msat as number,
        preset: args!.preset as BudgetView['preset'],
      };
      return { ...state.budget, request_id: 'ab12', granted_op: null };
    },
    message_send: (args) => ({
      message_id: `sent-${calls.length}`,
      recipient: args!.recipient,
      is_room: args!.is_room,
      delivered: true,
      amount_msat: 2000,
      sent_at_ms: Date.now(),
    }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...options.overrides,
  };

  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = callbacks.size + 1;
      callbacks.set(id, cb);
      return id;
    },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });

  return { calls, state, used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

describe('VITE_FIRST_SPEND_DEFAULT build gate', () => {
  it.each([undefined, '', '0', 'true', 'yes', '1'])('enables default first-spend skip only for process VITE_FIRST_SPEND_DEFAULT=1 (%s)', (value) => {
    expect(firstSpendDefaultFlag({ VITE_FIRST_SPEND_DEFAULT: value })).toBe(value === '1' ? '1' : '0');
    expect(firstSpendDefault({ VITE_FIRST_SPEND_DEFAULT: value })).toBe(value === '1');
  });

  it('overrides Vite dotenv loading with the shared build-process flag', () => {
    expect(config.define?.['import.meta.env.VITE_FIRST_SPEND_DEFAULT']).toBe(JSON.stringify(firstSpendDefaultFlag(process.env)));
  });
});

describe('firstSpendReason pure check (sheet parity)', () => {
  afterEach(() => { setLanguagePref('en'); });

  it.each(['en', 'da'] as const)('matches every existing FirstSpendSheet refusal and acceptance case (%s)', (lang) => {
    setLanguagePref(lang);
    const careful = SAMPLE_PRESETS[0];

    // Valid default preset.
    expect(firstSpendReason({ preset: careful, maxDailyMsat: 100_000_000, blockedReason: null })).toBeNull();

    // Blocked reason takes precedence.
    expect(firstSpendReason({ preset: careful, maxDailyMsat: 100_000_000, blockedReason: 'Connect first' })).toBe('Connect first');

    // No presets supplied.
    expect(firstSpendReason({ preset: null, maxDailyMsat: 100_000_000, blockedReason: null })).toBe(t('firstSpendNoPresets'));
    expect(firstSpendReason({ preset: undefined, maxDailyMsat: 100_000_000, blockedReason: null })).toBe(t('firstSpendNoPresets'));

    // Node grant remaining or total below 1 sat refuses; >= 1000 msat allows.
    for (const [budget, remaining] of [[300_500, 0], [300_500, 500], [300_500, 999], [500, 500]] as const) {
      expect(firstSpendReason({
        preset: careful,
        maxDailyMsat: 100_000_000,
        grant: { budget_msat: budget, remaining_msat: remaining },
        blockedReason: null,
      })).toBe(t('firstSpendGrantTooLow'));
    }
    expect(firstSpendReason({
      preset: careful,
      maxDailyMsat: 100_000_000,
      grant: { budget_msat: 300_500, remaining_msat: 1000 },
      blockedReason: null,
    })).toBeNull();

    // Preset ceiling above maxDailyMsat refuses.
    expect(firstSpendReason({ preset: SAMPLE_PRESETS[2], maxDailyMsat: 2_000_000, blockedReason: null }))
      .toBe(t('firstSpendAmountReason', budgetAmount(2_000_000)));

    // Preset ceiling below 1 sat refuses.
    expect(firstSpendReason({ preset: { id: 'careful', ceiling_msat: 500 }, maxDailyMsat: 100_000_000, blockedReason: null }))
      .toBe(t('firstSpendAmountReason', budgetAmount(100_000_000)));

    // Custom amounts: invalid, empty, zero, negative, sub-sat, over-max, unsafe integer refuse.
    for (const bad of ['', '0', '-1', '0.5', '2 001', '9007199254740992']) {
      expect(firstSpendReason({
        preset: careful,
        maxDailyMsat: 2_000_000,
        blockedReason: null,
        custom: true,
        amount: bad,
      })).toBe(t('firstSpendAmountReason', budgetAmount(2_000_000)));
    }

    // Valid custom amounts accept.
    for (const good of ['1250', '1 250.5']) {
      expect(firstSpendReason({
        preset: careful,
        maxDailyMsat: 100_000_000,
        blockedReason: null,
        custom: true,
        amount: good,
      })).toBeNull();
    }

    // Danish ambiguous thousands separator refuses.
    if (lang === 'da') {
      expect(firstSpendReason({
        preset: careful,
        maxDailyMsat: 100_000_000,
        blockedReason: null,
        custom: true,
        amount: '1.000',
      })).toBe(t('amountUseSpaces'));
    }

    // Grant clamp helper.
    expect(withinFirstSpendGrant(500_000, undefined)).toBe(500_000);
    expect(withinFirstSpendGrant(500_000, { budget_msat: 300_500 })).toBe(300_500);
    expect(withinFirstSpendGrant(500_000, { budget_msat: 2_000_000 })).toBe(500_000);
  });
});

describe('first spend default preset skip (VITE_FIRST_SPEND_DEFAULT)', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    setShowLegacyRoomsUi(true);
  });

  afterEach(() => {
    setLanguagePref('en');
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setShowLegacyRoomsUi(false);
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent?.replace(/\s+/g, ' ') ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const sendOnly = () => $<HTMLButtonElement>('[data-send]')!.click();

  async function openComposer(host: ReturnType<typeof stubHost>, options: { expectDeviceKeys?: boolean; track?: 'room' | 'peer' } = {}) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await waitFor(() => expect(
      mount.querySelector('[data-composer]') || [...mount.querySelectorAll('button')].find((b) => b.hasAttribute('data-trust-continue')),
    ).toBeTruthy());
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))?.click();
    await waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)?.getAttribute('aria-current')).toBe('true'));
    if ((options.track ?? 'room') === 'room') {
      $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
      await waitFor(() => expect($(`[data-track="room:${ROOM}"]`)?.getAttribute('aria-current')).toBe('true'));
    }
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    await waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(0));
    await waitFor(() => expect(host.used('device_key_status').length).toBeGreaterThan(0));
    if (options.expectDeviceKeys ?? true) {
      await waitFor(() => expect(host.used('owner_device_keys').length).toBeGreaterThan(0));
    }
  }

  it.each([undefined, '', '0', 'true'] as const)('a. flag off (%s): Send opens the first-spend sheet as today', async (flag) => {
    if (flag !== undefined) vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', flag);
    const host = stubHost();
    await openComposer(host);
    type('[data-composer] textarea', 'gm team');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).not.toBeNull();
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
    expect($('[data-composer-note]')).toBeNull();
  });

  it.each(['en', 'da'] as const)('b. flag on + weekly self offer, no pause, preset present: skips sheet, approves default preset, shows note, sends nothing before approval (%s)', async (lang) => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    const host = stubHost();
    await openComposer(host);
    setLanguagePref(lang);
    type('[data-composer] textarea', 'gm team');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).toBeNull();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 500_000, preset: 'careful' });
    expect(host.used('message_send')).toHaveLength(0);
    expect(text('[data-composer-note]')).toBe(lang === 'en'
      ? 'This app will use your daily limit of up to 500 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.'
      : 'Denne app vil bruge din daglige grænse på op til 500 sats. Godkend derefter dit ugebudget med Touch ID. Du kan ændre den daglige grænse i Indstillinger.');
    // The weekly Touch ID approval card stays visible and unchanged.
    await waitFor(() => expect($('[data-weekly-budget]')).not.toBeNull());
    expect(text('[data-weekly-ask]')).toBe(lang === 'en' ? 'Approve with Touch ID' : 'Godkend med Touch ID');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('b (plain flow without armed_by_request): keeps the new note instead of overwriting it while waiting', async () => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    const plainBudget = budgetView();
    delete plainBudget.armed_by_request;
    const host = stubHost({ budget: plainBudget });
    await openComposer(host);
    type('[data-composer] textarea', 'gm plain');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).toBeNull();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 500_000, preset: 'careful' });
    expect(text('[data-composer-note]')).toBe(
      'This app will use your daily limit of up to 500 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.',
    );
    await waitFor(() => expect($('[data-weekly-budget]')).not.toBeNull());
    expect(host.used('message_send')).toHaveLength(0);
  });

  it.each([
    ['weekly offer null (no weekly capability)', { capabilities: [OWNER_DEVICE_APPROVAL] }],
    ['weekly offer null (device approvals off)', { deviceApprovals: 'seed_password_not_typed' }],
    ['weekly offer self=false (two owner devices)', { ownerDevices: 2 }],
    ['weekly offer paused (key-change cooldown)', { cooldownUntil: Math.floor(Date.now() / 1000) + 3 * 86_400 }],
  ] as const)('c. flag on but %s: opens the sheet', async (_label, opts) => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    const host = stubHost(opts);
    await openComposer(host);
    type('[data-composer] textarea', 'gm team');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).not.toBeNull();
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it.each([
    ['no presets', budgetView({ presets: [] })],
    ['grant clamp changes the preset amount', budgetView({
      node_grant: {
        budget_msat: 300_500,
        remaining_msat: 200_000,
        per_call_max_msat: 50_000,
        expires_at_ms: Date.now() + DAY,
        envelopes: null,
      },
    })],
    ['grant remaining below 1000 msat', budgetView({
      node_grant: {
        budget_msat: 2_000_000,
        remaining_msat: 500,
        per_call_max_msat: 50_000,
        expires_at_ms: Date.now() + DAY,
        envelopes: null,
      },
    })],
    ['grant total below 1000 msat', budgetView({
      node_grant: {
        budget_msat: 500,
        remaining_msat: 500,
        per_call_max_msat: 50_000,
        expires_at_ms: Date.now() + DAY,
        envelopes: null,
      },
    })],
    ['preset above max_daily_msat', budgetView({ max_daily_msat: 100_000 })],
  ] as const)('d. flag on, preset check refuses (%s): opens the sheet', async (_label, budget) => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    const host = stubHost({ budget });
    await openComposer(host);
    type('[data-composer] textarea', 'gm team');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).not.toBeNull();
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('e. flag on, saved user-picked preset (presetPick): uses that preset and formats its amount', async () => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    saveSpendPreset(OWN, 'everyday');
    const host = stubHost();
    await openComposer(host);
    type('[data-composer] textarea', 'gm everyday');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).toBeNull();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 2_000_000, preset: 'everyday' });
    expect(text('[data-composer-note]')).toBe(
      'This app will use your daily limit of up to 2 000 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.',
    );
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('shows the note immediately before budget_approve finishes and works on a peer chat when needsFirstSpend holds', async () => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    let release!: () => void;
    let hostRef!: ReturnType<typeof stubHost>;
    const host = stubHost({
      spend: pendingSpend(),
      overrides: {
        budget_approve: (args) => new Promise((resolve) => {
          release = () => {
            hostRef.state.budget = {
              ...hostRef.state.budget,
              waiting_for_owner: true,
              ceiling_msat: args!.ceiling_msat as number,
              preset: args!.preset as BudgetView['preset'],
            };
            resolve({ ...hostRef.state.budget, request_id: 'ab12', granted_op: null });
          };
        }),
      },
    });
    hostRef = host;
    await openComposer(host, { track: 'peer' });
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).toBeNull();
    expect(text('[data-composer-note]')).toBe(
      'This app will use your daily limit of up to 500 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.',
    );
    await waitFor(() => expect(release).toBeDefined());
    expect(host.used('budget_approve')).toHaveLength(1);
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 500_000, preset: 'careful' });
    expect(host.used('message_send')).toHaveLength(0);
    release();
    await waitFor(() => expect($('[data-weekly-budget]')).not.toBeNull());
    expect(text('[data-composer-note]')).toBe(
      'This app will use your daily limit of up to 500 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.',
    );
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('f. after the skip, a pending owner request renders the weekly budget card with Approve with Touch ID', async () => {
    vi.stubEnv('VITE_FIRST_SPEND_DEFAULT', '1');
    let release!: () => void;
    let hostRef!: ReturnType<typeof stubHost>;
    const host = stubHost({
      overrides: {
        budget_approve: (args) => new Promise((resolve) => {
          release = () => {
            hostRef.state.spend = pendingSpend();
            hostRef.state.budget = {
              ...hostRef.state.budget,
              waiting_for_owner: true,
              ceiling_msat: args!.ceiling_msat as number,
              preset: args!.preset as BudgetView['preset'],
            };
            resolve({ ...hostRef.state.budget, request_id: 'ab12', granted_op: null });
          };
        }),
      },
    });
    hostRef = host;
    await openComposer(host);
    expect($('[data-weekly-budget]')).toBeNull();
    type('[data-composer] textarea', 'gm weekly');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).toBeNull();
    await waitFor(() => expect(release).toBeDefined());
    expect(host.used('budget_approve')).toHaveLength(1);
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 500_000, preset: 'careful' });
    expect($('[data-weekly-budget]')).toBeNull();

    release();
    await waitFor(() => expect($('[data-weekly-budget]')).not.toBeNull());
    expect($('[data-budget="waiting"]')).not.toBeNull();
    expect($('[data-approval="pending"]')).toBeNull();
    expect(text('[data-weekly-budget]')).toContain('Ask for a weekly budget.');
    expect(text('[data-weekly-budget]')).toContain('Up to 2 500 sats a day, at most 700 sats per payment, for 7 days.');
    const approveButton = $<HTMLButtonElement>('[data-weekly-ask]');
    expect(approveButton).not.toBeNull();
    expect(approveButton!.disabled).toBe(false);
    expect(text('[data-weekly-ask]')).toBe('Approve with Touch ID');
    expect(text('[data-composer-note]')).toBe(
      'This app will use your daily limit of up to 500 sats. Next, approve your weekly budget with Touch ID. You can change the daily limit in Settings.',
    );
    expect(host.used('message_send')).toHaveLength(0);
  });
});

import { waitFor } from './helpers/fake-clock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setShowLegacyRoomsUi } from '../src/control/Shell';
import type { ActionError, BudgetView, SpendView } from '../src/control/types';
import { SAMPLE_PRESETS } from '../src/control/sample';
import {
  approvalReason, refusalText, RELATION_ENVELOPE_ID_CAPABILITY, termLines, weeklyOffer, WEEKLY_BUDGET_TERMS,
  type ApprovalView, type DeviceKeysView,
} from '../src/control/ownerApproval';
import NODE_STATUS_OVERVIEW from './fixtures/node-status-overview.json';
import { asksForOurTerms, WeeklyBudgetCard, WEEKLY_POLL_MS, type WeeklyActions } from '../src/control/WeeklyBudget';

// Node #696: where spending waits on the box, the app asks for a weekly
// budget an owner device approves once, instead of the console card.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const WEEKLY = ['owner_device_approval_v1', 'owner_device_approval_weekly_budget_v1'];
const SELF = [...WEEKLY, 'owner_device_approval_weekly_budget_self_v1'];
const CLI = /konsensus\s|--op\b|--config\b|Terminal|terminal|command|kommando|ssh|seed/;

const weeklyView = (self: boolean, extra: Partial<ApprovalView> = {}): ApprovalView => ({
  op_id: '12345678-1234-1234-1234-123456789abc', node: 'fp', client_id: 'this-mac', client_pubkey: 'ab'.repeat(32), epoch: 2, grant_op: null,
  request: { kind: 'weekly_budget', terms: { ...WEEKLY_BUDGET_TERMS } },
  nonce: '11'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300,
  approval_message: `bitsov-owner-approval-v1\nkind:weekly_budget\ndaily_msat:2500000${self ? '\nself_approval:true' : ''}`,
  status: 'pending', owner_action: null, ...(self ? { self_approval: true } : {}), ...extra,
});
const keys = (count: number, cooldown: number | null = null): DeviceKeysView => ({
  device_approvals: 'enabled', owner_device_count: count, owner_device_root: true, owner_key_cooldown_until: cooldown,
  device_keys: count ? [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] : [],
});

describe('weekly budget contract (renderer side)', () => {
  it('lists the node terms exactly as the host prompt does', () => {
    const v = weeklyView(false);
    expect(termLines(v)).toEqual([
      'Let this app spend from a weekly budget',
      'Each day: up to 2 500 sats',
      'In all: up to 17 500 sats',
      'Each payment: up to 1\u202f000 sats',
      'Messages: up to 6 sats each',
      'For: 7 days',
    ]);
    expect(approvalReason(v)).toBe(`${termLines(v).join(' · ')} · Requested by app ababab…ababab`);
    expect(approvalReason(weeklyView(true))).toBe(`${termLines(v).join(' · ')} · On this Mac, the box’s only owner device`);
    // What this app asks for: the owner's daily ceiling for a week, the node's per-payment default.
    expect(WEEKLY_BUDGET_TERMS).toEqual({ weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 1_000_000, days: 7 });
  });

  it('offers it only where the node takes it and an owner device can approve', () => {
    const now = 1_790_000_000_000;
    expect(weeklyOffer(['owner_device_approval_v1'], keys(1), true, now)).toBeNull();
    expect(weeklyOffer(undefined, keys(1), true, now)).toBeNull();
    expect(weeklyOffer(WEEKLY, null, true, now)).toBeNull();
    expect(weeklyOffer(WEEKLY, { ...keys(1), device_approvals: 'seed_password_not_typed' }, true, now)).toBeNull();
    expect(weeklyOffer(WEEKLY, keys(0), true, now)).toBeNull();
    // This Mac is the only owner device, and the node lets it approve its own.
    expect(weeklyOffer(SELF, keys(1), true, now)).toEqual({ self: true, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    // This Mac is the only owner device but the node cannot take its own approval: no other device exists, so today's card.
    expect(weeklyOffer(WEEKLY, keys(1), true, now)).toBeNull();
    // With a second device, or when the one owner device is not this one: the other device approves.
    expect(weeklyOffer(SELF, keys(2), true, now)).toEqual({ self: false, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    expect(weeklyOffer(SELF, keys(1), false, now)).toEqual({ self: false, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    // A key-change pause, until a future time only.
    expect(weeklyOffer(SELF, keys(1, now / 1000 + 3600), true, now)).toEqual({ self: true, pausedUntilMs: now + 3_600_000, asked: WEEKLY_BUDGET_TERMS, boxNowMs: now });
    expect(weeklyOffer(SELF, keys(1, now / 1000 - 1), true, now)?.pausedUntilMs).toBeNull();
  });

  it('a node whose status lists the weekly budget: the overview the host projects keeps it, so the card is offered', () => {
    // `overview` is what the host's projection of `status` gives (control.rs checks it against this same file).
    const now = 1_790_000_000_000;
    const caps = NODE_STATUS_OVERVIEW.overview.capabilities;
    expect(weeklyOffer(caps, keys(1), true, now)).toEqual({ self: true, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    expect(weeklyOffer(caps, keys(2), true, now)).toEqual({ self: false, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
  });

  it('words the pause refusal plainly in both languages', () => {
    setLanguagePref('en');
    expect(refusalText('approval_key_cooldown')).toContain('paused');
    setLanguagePref('da');
    expect(refusalText('approval_key_cooldown')).toContain('pause');
    setLanguagePref('en');
  });
});

describe('the weekly budget card', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    dispose?.(); dispose = undefined; mount?.remove();
    setLanguagePref('en');
    vi.useRealTimers();
  });

  const open = { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 86_400_000, pending: null, window_ms: 600_000 } as SpendView;
  function show(self: boolean, actions: Partial<WeeklyActions>, pausedUntilMs: number | null = null, onThisMac = false) {
    const calls: string[] = [];
    const all: WeeklyActions = {
      weeklyAsk: async () => { calls.push('ask'); return { ok: true, value: weeklyView(self) }; },
      weeklySelfApprove: async (opId, message) => { calls.push(`self:${opId}:${message}`); return { ok: true, value: { ...weeklyView(true), status: 'consumed' } }; },
      weeklyOpen: async () => { calls.push('open'); return { ok: true, value: open }; },
      approvalStatus: async () => { calls.push('status'); return { ok: true, value: weeklyView(false) }; },
      ...actions,
    };
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <WeeklyBudgetCard offer={{ self, pausedUntilMs, onThisMac }} actions={all} now={Date.now()}
      other={<p data-old-card>konsensus grant --op ab12</p>} />, mount);
    return calls;
  }
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const visible = () => {
    const copy = mount.cloneNode(true) as Element;
    copy.querySelectorAll('details:not([open])').forEach((d) => [...d.childNodes].forEach((n) => { if (!(n instanceof Element && n.tagName === 'SUMMARY')) n.remove(); }));
    return copy.textContent ?? '';
  };

  it.each([
    // Nobody is asked where this Mac approves it itself: the heading names the budget.
    ['en', 'Weekly budget for messages and calls', 'Approve with Touch ID'],
    ['da', 'Ugebudget til beskeder og opkald', 'Godkend med Touch ID'],
  ] as const)('on the only owner device, one Touch ID approves its own request with the node bytes (%s)', async (lang, title, button) => {
    setLanguagePref(lang);
    const calls = show(true, {});
    expect(visible()).toContain(title);
    expect(visible()).toContain('2 500 sats');
    expect(visible()).toContain('1\u202f000 sats');
    expect(visible()).not.toMatch(CLI);
    expect($('[data-weekly-ask]')!.textContent).toBe(button);
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect(calls).toContain('open'));
    const v = weeklyView(true);
    expect(calls).toEqual(['ask', `self:${v.op_id}:${v.approval_message}`, 'open']);
  });

  it.each([['en', 'Ask for a weekly budget'], ['da', 'Bed om et ugebudget']] as const)('where another device approves it, the card asks for it (%s)', (lang, title) => {
    setLanguagePref(lang);
    show(false, {});
    expect($('[data-weekly-title]')!.textContent).toBe(title);
  });

  it('never prompts Touch ID for numbers other than the ones the card asked for, and keeps its own numbers', async () => {
    const other = weeklyView(true, { request: { kind: 'weekly_budget', terms: { ...WEEKLY_BUDGET_TERMS, daily_msat: 5_000_000, per_call_max_msat: 2_000_000 } } });
    expect(asksForOurTerms(other)).toBe(false);
    expect(asksForOurTerms(weeklyView(true))).toBe(true);
    const calls = show(true, { weeklyAsk: async () => { calls.push('ask'); return { ok: true, value: other }; } });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-error]')).not.toBeNull());
    expect(calls).toEqual(['ask']);
    expect($('[data-weekly-error]')!.textContent).toBe('Your box asked for different numbers than this card shows. Nothing was approved.');
    // Idle again, the card states its own offer: never the numbers of a request it did not take up.
    expect(visible()).not.toContain("5\u202f000 sats");
    expect(visible()).toContain("2\u202f500 sats");
    expect($<HTMLButtonElement>('[data-weekly-ask]')!.disabled).toBe(false);
  });

  it('when the node has not opened payments yet, the card is usable again and says it still waits', async () => {
    const pending = { state: 'pending', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 } as unknown as SpendView;
    const calls = show(true, { weeklyOpen: async () => { calls.push('open'); return { ok: true, value: pending }; } });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-still-opening]')).not.toBeNull());
    expect($('[data-weekly-opening]')).toBeNull();
    expect($('[data-weekly-still-opening]')!.textContent).toBe('Approved. Your box has not opened payments yet; this card updates when it does.');
    expect($<HTMLButtonElement>('[data-weekly-ask]')!.disabled).toBe(false);
    expect(mount.querySelector('[data-weekly-budget]')!.getAttribute('data-weekly-budget')).toBe('idle');
  });

  it('a refused or cancelled Touch ID opens nothing and says why', async () => {
    const calls = show(true, { weeklySelfApprove: async () => ({ ok: false, error: { code: 'approval_key_cooldown', message: 'paused' } }) });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-error]')).not.toBeNull());
    expect(calls).toEqual(['ask']);
    expect($('[data-weekly-error]')!.textContent).toBe(refusalText('approval_key_cooldown'));
    expect($<HTMLButtonElement>('[data-weekly-ask]')!.disabled).toBe(false);
  });

  it('a request the node did not mark for self approval waits for the other device, then opens', async () => {
    let status: ApprovalView['status'] = 'pending';
    const calls = show(true, {
      weeklyAsk: async () => { calls.push('ask'); return { ok: true, value: weeklyView(false) }; },
      approvalStatus: async () => { calls.push('status'); return { ok: true, value: { ...weeklyView(false), status } }; },
    });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    expect($('[data-weekly-waiting]')!.textContent).toContain('other device');
    expect(calls.some((c) => c.startsWith('self:'))).toBe(false);
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(calls).toContain('status');
    expect(calls).not.toContain('open');
    status = 'consumed';
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    await waitFor(() => expect(calls).toContain('open'));
  });

  it('a request that runs out on the other device asks again', async () => {
    show(false, { approvalStatus: async () => ({ ok: true, value: { ...weeklyView(false), status: 'expired' } }) });
    expect($('[data-weekly-ask]')!.textContent).toBe('Ask my other device');
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    await waitFor(() => expect($('[data-weekly-error]')?.textContent).toContain('ran out'));
    expect($('[data-weekly-ask]')).not.toBeNull();
  });

  it('a rate limit or node error while waiting is read again, slower, and a later approval still opens', async () => {
    const answers: Array<{ ok: false; error: ActionError } | { ok: true; value: ApprovalView }> = [
      { ok: false, error: { code: 'approval_rate_limited', message: 'Your node refused the approval request (429).' } },
      { ok: false, error: { code: 'approval_unsaved', message: 'Your node refused the approval request (500).' } },
      { ok: true, value: { ...weeklyView(false), status: 'consumed' } },
    ];
    let reads = 0;
    const calls = show(false, {
      approvalStatus: async () => { reads++; return answers.shift() ?? { ok: true, value: weeklyView(false) }; },
    });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(reads).toBe(1);
    // Not taken as the request running out: still waiting, no error.
    expect($('[data-weekly-waiting]')).not.toBeNull();
    expect($('[data-weekly-error]')).toBeNull();
    // Backing off: the next read waits longer than the ordinary pace.
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(reads).toBe(2);
    expect($('[data-weekly-error]')).toBeNull();
    await vi.advanceTimersByTimeAsync(4 * WEEKLY_POLL_MS);
    expect(reads).toBe(3);
    await waitFor(() => expect(calls).toContain('open'));
    expect($('[data-weekly-error]')).toBeNull();
  });

  it('a refusal that says the request is gone still ends the wait', async () => {
    show(false, { approvalStatus: async () => ({ ok: false, error: { code: 'approval_expired', message: 'expired' } }) });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    await waitFor(() => expect($('[data-weekly-error]')?.textContent).toContain('ran out'));
    expect($('[data-weekly-ask]')).not.toBeNull();
  });

  /** A promise the test settles by hand. */
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it('a request the node answers after the card is gone is never signed', async () => {
    const asked = deferred<{ ok: true; value: ApprovalView }>();
    const calls = show(true, { weeklyAsk: () => asked.promise });
    $('[data-weekly-ask]')!.click();
    dispose!(); dispose = undefined;
    asked.resolve({ ok: true, value: weeklyView(true) });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((c) => c.startsWith('self:') || c === 'open')).toEqual([]);
  });

  it('a Touch ID approval that lands after the card is gone opens nothing', async () => {
    const signed = deferred<{ ok: true; value: ApprovalView }>();
    const calls = show(true, { weeklySelfApprove: (opId, message) => { calls.push(`self:${opId}:${message}`); return signed.promise; } });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect(calls.some((c) => c.startsWith('self:'))).toBe(true));
    dispose!(); dispose = undefined;
    signed.resolve({ ok: true, value: { ...weeklyView(true), status: 'consumed' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).not.toContain('open');
  });

  it('a read of the other device’s answer that lands after the card is gone opens nothing', async () => {
    const read = deferred<{ ok: true; value: ApprovalView }>();
    let reads = 0;
    const calls = show(true, {
      weeklyAsk: async () => { calls.push('ask'); return { ok: true, value: weeklyView(false) }; },
      approvalStatus: () => { reads++; return read.promise; },
    });
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(reads).toBe(1);
    dispose!(); dispose = undefined;
    read.resolve({ ok: true, value: { ...weeklyView(false), status: 'consumed' } });
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    expect(calls).not.toContain('open');
  });

  it.each(['en', 'da'] as const)('during a key-change pause it says so in one plain line and asks nothing (%s)', async (lang) => {
    setLanguagePref(lang);
    const until = Date.now() + 3 * 86_400_000;
    const calls = show(true, {}, until);
    const line = $('[data-weekly-paused]')!.textContent!.trim();
    // Counted only while the box runs and the Mac is awake: hours, never a date.
    expect(line).toBe(lang === 'da'
      ? 'Godkendelser fra dine enheder er sat på pause, fordi en enhed blev tilføjet eller fjernet. Din boks skal køre i omkring 72 timer endnu, før de virker igen.'
      : 'Approvals from your devices are paused because a device was added or removed. Your box must run for about another 72 hours before they work again.');
    dispose!(); dispose = undefined; mount.remove();
    // Only when the box runs on this Mac: it must stay awake too.
    show(true, {}, until, true);
    expect($('[data-weekly-paused]')!.textContent!.trim()).toBe(lang === 'da'
      ? 'Godkendelser fra dine enheder er sat på pause, fordi en enhed blev tilføjet eller fjernet. Din boks skal køre i omkring 72 timer endnu, før de virker igen. Mac’en skal være tændt og vågen imens.'
      : 'Approvals from your devices are paused because a device was added or removed. Your box must run for about another 72 hours before they work again. Your Mac must be on and awake meanwhile.');
    expect($('[data-weekly-ask]')).toBeNull();
    expect(calls).toEqual([]);
    // The box's own console stays the last resort, under Other ways.
    expect($<HTMLDetailsElement>('[data-other-ways]')!.contains($('[data-old-card]'))).toBe(true);
  });

  it('the hours left follow the ticking clock: they never stand still', async () => {
    const start = Date.now();
    const [clock, setClock] = createSignal(start);
    const until = start + 3 * 3_600_000;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    const none = async () => ({ ok: false as const, error: { code: 'node', message: 'unused' } as ActionError });
    dispose = render(() => <WeeklyBudgetCard offer={{ self: true, pausedUntilMs: until }} now={clock()}
      actions={{ weeklyAsk: none, weeklySelfApprove: none, weeklyOpen: none, approvalStatus: none } as WeeklyActions} />, mount);
    expect($('[data-weekly-paused]')!.textContent).toContain('about another 3 hours before');
    setClock(start + 2 * 3_600_000 + 1);
    expect($('[data-weekly-paused]')!.textContent).toContain('about another 1 hour before');
  });
});

// ---- in the app: from Send to a paid message --------------------------------

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: true, bootstrap: null };
const view = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state, basis: null, open_until_ms: null, pending: null, window_ms: 600_000, granted_op: null, armed_by_request: null, ...extra,
});

const DAY = 86_400_000;
function stubHost(capabilities: string[], ownerDevices: number, o: { registered?: boolean; pendingAtStart?: boolean; cooldownUntil?: number; openGate?: Promise<void>; withBudget?: boolean } = {}) {
  resetContactsForTests();
  setPetname(A, 'Robin');
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const consolePending = () => view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
  const spend = { v: o.pendingAtStart ? consolePending() : view('locked') };
  const budget: { v: BudgetView } = {
    v: {
      paused: false,
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      waiting_for_owner: false,
      armed_by_request: null,
      preset: 'careful',
      ceiling_msat: 500_000,
      spent_msat: 0,
      unsettled_msat: 0,
      rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
      presets: SAMPLE_PRESETS,
      window_ms: DAY,
      max_daily_msat: 100_000_000,
      node_grant: null,
    },
  };
  let approved = false;
  const REPLIES: Record<string, (args?: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', network: 'signet', read_at: Date.now(), capabilities,
    }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    device_key_status: () => ({ available: true, state: o.registered ? 'registered' : 'none', fingerprint: o.registered ? 'AB' : null, owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => keys(ownerDevices, o.cooldownUntil ?? null),
    owner_approvals_pending: () => [],
    spend_status: () => spend.v,
    spend_request: () => {
      spend.v = consolePending();
      return { ...spend.v, request_id: 'ab12' };
    },
    ...(o.withBudget ? {
      budget_status: () => budget.v,
      first_contact_quote: (args) => ({ recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000, expires_at: Math.floor(Date.now() / 1000) + 60 }),
      budget_approve: (args) => {
        spend.v = consolePending();
        budget.v = {
          ...budget.v,
          paused: false,
          waiting_for_owner: true,
          autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
          armed_by_request: null,
          ceiling_msat: (args?.ceiling_msat as number) ?? budget.v.ceiling_msat,
        };
        return { ...budget.v, request_id: 'ab12', granted_op: null };
      },
      relation_approve: (args) => {
        const peer = (args!.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        spend.v = view('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', armed_by_request: null, envelope_id: 'env-1' });
        budget.v = {
          ...budget.v,
          node_grant: {
            budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 200_000, expires_at_ms: until,
            envelopes: { [peer]: until }, envelope_id_by_recipient: { [peer]: 'env-1' },
          },
        };
        return spend.v;
      },
    } : {}),
    owner_approval_request: (args) => weeklyView(ownerDevices === 1 && !!o.registered && capabilities.includes(SELF[2]), {
      request: (args!.request as ApprovalView['request']),
    }),
    // The other device approves on its own screen; this one reads it back.
    owner_approval_status: () => ({ ...weeklyView(false), status: approved ? 'consumed' : 'pending' }),
    weekly_budget_self_approve: () => ({ ...weeklyView(true), status: 'consumed' }),
    weekly_budget_open: () => {
      const opened = () => {
        spend.v = view('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', armed_by_request: 'ef56' });
        if (o.withBudget) {
          budget.v = {
            ...budget.v,
            waiting_for_owner: false,
            autopay: { state: 'open', open_until_ms: Date.now() + DAY, ceiling_msat: budget.v.ceiling_msat, basis: 'node_grant' },
            armed_by_request: 'ef56',
          };
        }
        return { ...spend.v, request_id: 'ef56' };
      };
      if (!o.openGate) return opened();
      // A slow answer: the node already shows the replacement request waiting before the call returns.
      spend.v = view('pending', { pending: { op_id: 'ef56', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ef56', owner_can_grant: true } });
      return o.openGate.then(opened);
    },
    message_send: (args) => ({ message_id: 'sent-1', recipient: args!.recipient, is_room: args!.is_room, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { calls, used: (cmd: string) => calls.filter((c) => c.cmd === cmd), approve: () => { approved = true; } };
}

describe('weekly budget in the app', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => { vi.useFakeTimers(); setShowLegacyRoomsUi(true); });
  afterEach(() => {
    setShowLegacyRoomsUi(false);
    setLanguagePref('en');
    dispose?.(); dispose = undefined; mount?.remove();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const visible = (sel: string) => {
    const el = $(sel);
    if (!el) return '';
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('details:not([open])').forEach((d) => [...d.childNodes].forEach((n) => { if (!(n instanceof Element && n.tagName === 'SUMMARY')) n.remove(); }));
    return copy.textContent ?? '';
  };
  async function openApp() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
    await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
    await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }
  async function sendFirstMessage() {
    await openApp();
    const box = $('[data-composer] textarea') as HTMLTextAreaElement;
    box.value = 'gm Robin';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => expect($('[data-send]')!.textContent).toMatch(/^(Approve & send|Godkend og send)$/));
    $('[data-send]')!.click();
  }

  it.each(['en', 'da'] as const)('this Mac is the only owner device: one Touch ID replaces the console card (%s)', async (lang) => {
    setLanguagePref(lang);
    const host = stubHost(SELF, 1, { registered: true, pendingAtStart: true });
    await openApp();
    await waitFor(() => expect($('[data-weekly-budget]')).not.toBeNull());
    expect($('[data-approval="pending"]')).toBeNull();
    const shown = visible('[data-weekly-budget]');
    expect(shown).toContain(lang === 'da' ? 'Ugebudget til beskeder og opkald' : 'Weekly budget for messages and calls');
    expect(shown).not.toMatch(/Bed om|Ask for/);
    expect(shown).not.toMatch(CLI);
    expect(shown).not.toContain('ab12');
    expect($('[data-weekly-ask]')!.textContent).toBe(lang === 'da' ? 'Godkend med Touch ID' : 'Approve with Touch ID');
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect(host.used('weekly_budget_open')).toHaveLength(1));
    expect(host.used('owner_approval_request')[0].args).toEqual({ request: { kind: 'weekly_budget', terms: WEEKLY_BUDGET_TERMS } });
    expect(host.used('weekly_budget_self_approve')[0].args).toEqual({ opId: weeklyView(true).op_id, approvalMessage: weeklyView(true).approval_message });
    await waitFor(() => expect($('[data-weekly-budget]')).toBeNull());
  });

  it.each(['en', 'da'] as const)('another owner device approves once, and the waiting message goes (%s)', async (lang) => {
    setLanguagePref(lang);
    const host = stubHost(SELF, 2);
    await sendFirstMessage();
    await waitFor(() => expect($('[data-weekly-ask]')?.textContent).toBe(lang === 'da' ? 'Spørg min anden enhed' : 'Ask my other device'));
    expect($('[data-approval="pending"]')).toBeNull();
    expect(visible('[data-weekly-budget]')).not.toMatch(CLI);
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    expect(host.used('weekly_budget_self_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
    host.approve();
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    await waitFor(() => expect(host.used('weekly_budget_open')).toHaveLength(1));
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
  });

  // What actually happens today on a 1:1 peer chat when this Mac is the box's
  // only owner device (`device_key_status.state === 'registered'`, required by
  // `weeklyOffer` for `self: true`):
  // 1. `needsTouch()` in `src/control/Shell.tsx` is true before the first send
  //    (because `touchable()` is true and `liveGrantRemaining()` is null), which
  //    makes `needsFirstSpend()` false and labels `[data-send]` "Approve with
  //    Touch ID" / "Godkend med Touch ID".
  // 2. Pressing Send never opens `FirstSpendSheet`, never calls `budget_approve`,
  //    never shows `[data-weekly-budget]`, and never calls
  //    `weekly_budget_self_approve` or `weekly_budget_open`. Instead `submit()`
  //    calls `relation_approve` (per-contact Touch ID).
  // 3. Because `budget().node_grant` is null before the first approval,
  //    `touchBindable()` is false, so `canContinue('touch')` is false: even after
  //    `relation_approve` succeeds, `approvedPlain(true)` sets
  //    `[data-composer-note]` to "Approved. Press Send to send it." /
  //    "Godkendt. Tryk Send for at sende.", leaves `'gm Robin'` in the composer,
  //    and never calls `message_send` without a second Send press.
  it.each(['en', 'da'] as const)('flag off: this Mac is the only owner device, and the waiting message needs a second press (%s)', async (lang) => {
    setLanguagePref(lang);
    const host = stubHost(SELF, 1, { registered: true, withBudget: true });
    await openApp();
    const box = $('[data-composer] textarea') as HTMLTextAreaElement;
    box.value = 'gm Robin';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => {
      const send = $<HTMLButtonElement>('[data-send]')!;
      expect(send.disabled).toBe(false);
      expect(send.textContent).toBe(lang === 'da' ? 'Godkend med Touch ID' : 'Approve with Touch ID');
    });
    // First press: per-contact Touch ID only. No first-spend sheet, no weekly budget.
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($('[data-composer-note]')?.textContent ?? '').toMatch(lang === 'da' ? /Tryk Send for at sende/ : /Press Send to send it/));
    expect($('[data-first-spend-sheet]')).toBeNull();
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('weekly_budget_self_approve')).toHaveLength(0);
    expect(host.used('weekly_budget_open')).toHaveLength(0);
    expect((($('[data-composer] textarea') as HTMLTextAreaElement)).value).toBe('gm Robin');
    // Nothing goes on its own, however long it waits.
    await vi.advanceTimersByTimeAsync(3_500);
    expect(host.used('message_send')).toHaveLength(0);
    // Second press: exactly one send, of the waiting text.
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'gm Robin' });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.used('relation_approve')).toHaveLength(1);
  });

  it.each(['en', 'da'] as const)('flag on: this Mac is the only owner device, one Touch ID, and the waiting message goes (%s)', async (lang) => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    setLanguagePref(lang);
    const host = stubHost([...SELF, RELATION_ENVELOPE_ID_CAPABILITY], 1, { registered: true, withBudget: true });
    await openApp();
    const notes: string[] = [];
    const seenNote = () => { const n = $('[data-composer-note]')?.textContent; if (n) notes.push(n); };
    const observer = new MutationObserver(seenNote);
    observer.observe(mount, { childList: true, subtree: true, characterData: true });
    try {
      const box = $('[data-composer] textarea') as HTMLTextAreaElement;
      box.value = 'gm Robin';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(() => {
        const send = $<HTMLButtonElement>('[data-send]')!;
        expect(send.disabled).toBe(false);
        expect(send.textContent).toBe(lang === 'da' ? 'Godkend & send' : 'Approve & send');
      });
      let sendPresses = 0;
      const pressSend = () => { sendPresses += 1; $('[data-send]')!.click(); };
      pressSend();
      await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      const approveIndex = host.calls.findIndex((c) => c.cmd === 'relation_approve');
      const sendIndex = host.calls.findIndex((c) => c.cmd === 'message_send');
      expect(sendIndex).toBeGreaterThan(approveIndex);
      expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'gm Robin' });
      expect(sendPresses).toBe(1);
      await vi.advanceTimersByTimeAsync(3_500);
      expect(host.used('message_send')).toHaveLength(1);
      seenNote();
      expect(notes.join('\n')).not.toMatch(/Press Send to send it|Tryk Send for at sende/);
    } finally {
      observer.disconnect();
    }
  });

  it('a spending read that shows the replacement before the weekly open answers keeps the waiting message', async () => {
    let release!: () => void;
    const openGate = new Promise<void>((r) => { release = r; });
    const host = stubHost(SELF, 2, { openGate });
    await sendFirstMessage();
    await waitFor(() => expect($('[data-weekly-ask]')).not.toBeNull());
    $('[data-weekly-ask]')!.click();
    await waitFor(() => expect($('[data-weekly-waiting]')).not.toBeNull());
    host.approve();
    await vi.advanceTimersByTimeAsync(WEEKLY_POLL_MS);
    await waitFor(() => expect(host.used('weekly_budget_open')).toHaveLength(1));
    // While the open is still out, the spending poll reads the replacement request waiting.
    const polled = host.used('spend_status').length;
    await vi.advanceTimersByTimeAsync(3_000 * 2);
    expect(host.used('spend_status').length).toBeGreaterThan(polled);
    expect(host.used('message_send')).toHaveLength(0);
    release();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
  });

  it('the card counts the pause from the box’s now, not the page’s clock', () => {
    const boxNow = Date.now() + 5 * 3_600_000;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <WeeklyBudgetCard offer={{ self: true, pausedUntilMs: boxNow + 10 * 3_600_000, boxNowMs: boxNow }}
      actions={{} as WeeklyActions} now={Date.now()} other={<p />} />, mount);
    expect($('[data-weekly-paused]')!.textContent).toContain('for about another 10 hours before they work again');
  });

  it('during a key-change pause the card says until when, in one line, and asks nothing', async () => {
    const host = stubHost(SELF, 1, { registered: true, pendingAtStart: true, cooldownUntil: Math.floor(Date.now() / 1000) + 3 * 86_400 });
    await openApp();
    await waitFor(() => expect($('[data-weekly-paused]')).not.toBeNull());
    expect($('[data-weekly-paused]')!.textContent).toMatch(/paused because a device was added or removed\. Your box must run for about another 72 hours before they work again\./);
    expect($('[data-weekly-ask]')).toBeNull();
    expect(host.used('owner_approval_request')).toHaveLength(0);
  });

  it('a node without the weekly budget keeps today’s card', async () => {
    stubHost(['owner_device_approval_v1'], 1);
    await sendFirstMessage();
    await waitFor(() => expect($('[data-approval="pending"]')).not.toBeNull());
    expect($('[data-weekly-budget]')).toBeNull();
  });

  it('a box with no owner device yet keeps today’s card', async () => {
    stubHost(SELF, 0);
    await sendFirstMessage();
    await waitFor(() => expect($('[data-approval="pending"]')).not.toBeNull());
    expect($('[data-weekly-budget]')).toBeNull();
  });
});

describe('the weekly card shows what it asks, and asks what it shows', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setLanguagePref('en'); });
  const SMALL = { daily_msat: 1_000_000, weekly_msat: 7_000_000, per_call_max_msat: 700_000, days: 7 };
  const line = () => (mount.querySelector('[data-weekly-terms-line]')?.textContent ?? '').replace(/\u202f/g, ' ');
  async function card(offer: () => import('../src/control/ownerApproval').WeeklyOffer, actions: Partial<WeeklyActions>) {
    const asked: unknown[] = [];
    const all: WeeklyActions = {
      weeklyAsk: async (terms) => { asked.push(terms); return { ok: true, value: weeklyView(true) }; },
      weeklySelfApprove: async () => ({ ok: false, error: { code: 'device_cancelled', message: 'Cancelled.' } }),
      weeklyOpen: async () => ({ ok: false, error: { code: 'node', message: 'x' } }),
      approvalStatus: async () => ({ ok: true, value: weeklyView(false) }),
      ...actions,
    };
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <WeeklyBudgetCard offer={offer()} actions={all} now={Date.now()} />, mount);
    return asked;
  }

  it('after a cancelled approval the current offer is shown, and the next press asks exactly that', async () => {
    const { createSignal } = await import('solid-js');
    const [offer, setOffer] = createSignal<import('../src/control/ownerApproval').WeeklyOffer>({ self: true, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    const asked = await card(offer, {});
    expect(line()).toContain('2 500 sats a day');
    (mount.querySelector('[data-weekly-ask]') as HTMLButtonElement).click();
    await waitFor(() => expect(mount.querySelector('[data-weekly-error]')).not.toBeNull());
    expect(asked).toEqual([WEEKLY_BUDGET_TERMS]);
    // The box now allows less: the idle card says so, not the cancelled request's numbers.
    setOffer({ self: true, pausedUntilMs: null, asked: SMALL });
    await waitFor(() => expect(line()).toContain('1 000 sats a day'));
    (mount.querySelector('[data-weekly-ask]') as HTMLButtonElement).click();
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toEqual(SMALL);
  });

  it('a request with other numbers than the card shows is refused, and the idle line keeps the card’s own numbers', async () => {
    const { createSignal } = await import('solid-js');
    const [offer] = createSignal<import('../src/control/ownerApproval').WeeklyOffer>({ self: false, pausedUntilMs: null, asked: SMALL });
    let approved = 0;
    await card(offer, {
      weeklyAsk: async () => ({ ok: true, value: weeklyView(false) }),
      weeklySelfApprove: async () => { approved++; return { ok: false, error: { code: 'node', message: 'x' } }; },
    });
    (mount.querySelector('[data-weekly-ask]') as HTMLButtonElement).click();
    await waitFor(() => expect(mount.querySelector('[data-weekly-error]')).not.toBeNull());
    expect(mount.querySelector('[data-weekly-waiting]')).toBeNull();
    expect(line()).toContain('1 000 sats a day');
    expect(line()).not.toContain('2 500');
    expect(approved).toBe(0);
  });

  it('a box that is quiet does not hide a request that waits on another device: both are said', async () => {
    const { createSignal } = await import('solid-js');
    const [offer, setOffer] = createSignal<import('../src/control/ownerApproval').WeeklyOffer>({ self: false, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    await card(offer, { weeklyAsk: async () => ({ ok: true, value: weeklyView(false) }) });
    (mount.querySelector('[data-weekly-ask]') as HTMLButtonElement).click();
    await waitFor(() => expect(mount.querySelector('[data-weekly-waiting]')).not.toBeNull());
    setOffer({ self: false, pausedUntilMs: null, quiet: true });
    await waitFor(() => expect(mount.querySelector('[data-weekly-quiet]')).not.toBeNull());
    expect(mount.querySelector('[data-weekly-waiting]')).not.toBeNull();
    // Nothing new is offered on an old report.
    expect(mount.querySelector('[data-weekly-ask]')).toBeNull();
  });

  it('one value for the press: after a cancel and a changed offer, every state until the answer shows what is asked', async () => {
    const { createSignal } = await import('solid-js');
    const [offer, setOffer] = createSignal<import('../src/control/ownerApproval').WeeklyOffer>({ self: true, pausedUntilMs: null, asked: WEEKLY_BUDGET_TERMS });
    let release: ((v: { ok: true; value: ApprovalView }) => void) | null = null;
    let releaseSign: ((v: { ok: false; error: ActionError }) => void) | null = null;
    const asked: unknown[] = [];
    const states: string[] = [];
    const look = () => states.push(`${mount.querySelector('[data-weekly-budget]')!.getAttribute('data-weekly-budget')}:${line()}`);
    await card(offer, {
      weeklyAsk: (terms) => { asked.push(terms); return new Promise((r) => { release = r as never; }); },
      weeklySelfApprove: () => new Promise((r) => { releaseSign = r as never; }),
    });
    const press = () => (mount.querySelector('[data-weekly-ask]') as HTMLButtonElement).click();
    // First press, cancelled at Touch ID.
    press();
    await waitFor(() => expect(release).not.toBeNull());
    release!({ ok: true, value: weeklyView(true) });
    await waitFor(() => expect(releaseSign).not.toBeNull());
    releaseSign!({ ok: false, error: { code: 'device_cancelled', message: 'Cancelled.' } });
    await waitFor(() => expect(mount.querySelector('[data-weekly-error]')).not.toBeNull());
    // The box now allows less; the second press asks it and shows it in every state until the answer.
    setOffer({ self: true, pausedUntilMs: null, asked: SMALL });
    await waitFor(() => expect(line()).toContain('1 000 sats a day'));
    release = null; releaseSign = null;
    look();
    press();
    look();
    await waitFor(() => expect(release).not.toBeNull());
    look();
    release!({ ok: true, value: weeklyView(true, { request: { kind: 'weekly_budget', terms: { ...SMALL } } }) });
    await waitFor(() => expect(releaseSign).not.toBeNull());
    look();
    releaseSign!({ ok: false, error: { code: 'device_cancelled', message: 'Cancelled.' } });
    await waitFor(() => expect(mount.querySelector('[data-weekly-budget]')!.getAttribute('data-weekly-budget')).toBe('idle'));
    look();
    expect(asked[1]).toEqual(SMALL);
    for (const st of states) expect(st, st).toContain('1 000 sats a day');
  });
});


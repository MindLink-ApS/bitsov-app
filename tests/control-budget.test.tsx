import { readFileSync } from 'node:fs';
import { waitFor } from './helpers/fake-clock';
import { setLanguagePref } from '../src/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';
import { sampleSource, SAMPLE_PEERS, SAMPLE_PRESETS } from '../src/control/sample';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setShowLegacyIntroductionUi, setShowLegacyRoomsUi } from '../src/control/Shell';
import { appRoomLeft, budgetStand, firstBudgetDefault, firstContactSend, messagesWorth } from '../src/control/state';
import type { BudgetRow, BudgetView, NodeGrantSummary, SpendView } from '../src/control/types';

// B2, invisible payments: inside the owner's budget a message just goes. The
// host decides (src-tauri/src/budget.rs); these tests drive the renderer against
// a stubbed host whose budget is stateful, plus the dev sample source.

const OWN = '1'.repeat(64);
const ROBIN = 'a'.repeat(64);
const NEW = 'e'.repeat(64);
const ROOM = '0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const DAY = 86_400_000;
/** Captured before any test fakes timers. */
const realSetTimeout = globalThis.setTimeout;

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
// A #227 host: closed views name no grant and no arming request.
const locked: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, granted_op: null, armed_by_request: null };
/** The window an immediate preset/resume armed over the live grant (cd34). */
const armed: SpendView = { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 86_400_000, pending: null, window_ms: 600_000, granted_op: 'cd34', armed_by_request: null };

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
    ...extra,
  };
}
const open = (rows: BudgetRow[], extra: Partial<BudgetView> = {}) =>
  budgetView({
    autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 500_000, basis: 'node_grant' },
    rows,
    spent_msat: rows.reduce((n, r) => n + r.spent_msat, 0),
    ...extra,
  });

type Call = { cmd: string; args: Record<string, unknown> | undefined };
type Reply = (args?: Record<string, unknown>) => unknown;

function stubHost(start: BudgetView, overrides: Record<string, Reply> = {}) {
  resetContactsForTests();
  setPetname(ROBIN, 'Robin');
  setPetname(NEW, 'Nadia');
  const calls: Call[] = [];
  let trustedNode: string | null = null;
  const callbacks = new Map<number, (e: unknown) => void>();
  const state = { budget: start, spend: locked };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: (args) => { trustedNode = args!.node_id as string; return true; },
    pairing_status: () => ({ ...paired, trust_acknowledged_node_id: trustedNode }),
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
    }),
    peers_list: () => [
      { node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null },
      { node_id: NEW, addr: null, label: 'Nadia', connected: true, fingerprint: null },
    ],
    rooms_list: () => [{ id: ROOM, name: 'Mexico build', created_by: OWN, created_at: null }],
    room_members: () => [OWN, ROBIN],
    room_quote: () => ({ room_id: ROOM, members: [{ node_id: ROBIN, msat: 2000, advertised: true, connected: true }], total_msat: 2000, unreachable: [], estimate: false }),
    messages_list: (args) => (args!.peer === ROBIN ? [{ id: 'm0', kind: 0, sender: ROBIN, recipient: OWN, timestamp: Date.now() - 60_000, plaintext: 'hi', payment_amount_msat: 2000 }] : []),
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => state.spend,
    budget_status: () => state.budget,
    first_contact_quote: (args) => ({ recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000, expires_at: Math.floor(Date.now() / 1000) + 60 }),
    first_contact_request: () => null, // Pre-owner-handoff node fixture unless overridden.
    budget_approve: (args) => (state.budget = open(state.budget.rows, { ceiling_msat: args!.ceiling_msat as number })),
    budget_set: (args) => {
      const rows = state.budget.rows.map((r) => (r.target === args!.target ? { ...r, limit_msat: args!.limit_msat as number } : r));
      return (state.budget = { ...state.budget, rows });
    },
    budget_pause: () => (state.budget = { ...state.budget, paused: true, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null } }),
    budget_resume: () => (state.budget = open(state.budget.rows)),
    message_send: (args) => {
      const target = args!.recipient as string;
      const rows = state.budget.rows.some((r) => r.target === target)
        ? state.budget.rows.map((r) => (r.target === target ? { ...r, spent_msat: r.spent_msat + 2000 } : r))
        : [...state.budget.rows, { target, room: false, limit_msat: args!.first_contact_msat as number, spent_msat: 2000 }];
      state.budget = { ...state.budget, rows, spent_msat: state.budget.spent_msat + 2000 };
      return { message_id: `sent-${calls.length}`, recipient: target, is_room: args!.is_room, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
    },
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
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
      try {
        return Promise.resolve(reply(args));
      } catch (e) {
        return Promise.reject(e);
      }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const used = (cmd: string) => calls.filter((c) => c.cmd === cmd);
  const emit = (state: string) => {
    const listener = calls.find(c => c.cmd === 'plugin:event|listen' && c.args?.event === 'node-live');
    callbacks.get(listener?.args?.handler as number)?.({ event: 'node-live', id: 1, payload: { type: 'link', state, detail: null } });
  };
  return { calls, state, used, emit };
}

describe('invisible payments in the composer and the context panel', () => {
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
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setShowLegacyIntroductionUi(false);
    setShowLegacyRoomsUi(false);
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const sendOnly = () => $<HTMLButtonElement>('[data-send]')!.click();
  // Existing approval regressions exercise the complete user decision, now Send → Allow.
  const submit = async () => {
    sendOnly();
    if ($('[data-first-spend-sheet]')) {
      if ($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled) {
        await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')?.disabled).toBe(false));
      }
      $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
    }
  };

  async function openShell(costMsat: string | null = '2000', first = ROBIN) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await waitFor(() => expect(mount.querySelector('[data-composer]') || [...mount.querySelectorAll('button')].find((b) => b.hasAttribute('data-trust-continue'))).toBeTruthy());
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))?.click();
    await waitFor(() => expect($(`[data-track="peer:${first}"]`)?.getAttribute('aria-current')).toBe('true'));
    // null: no price is known yet.
    if (costMsat !== null) await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe(costMsat));
  }

  it.each(['en', 'da'] as const)('U4: first Send opens one sheet; Not now preserves the draft and grants nothing (%s)', async (lang) => {
    const host = stubHost(budgetView());
    await openShell();
    setLanguagePref(lang);
    expect($('[data-budget-setup]')).toBeNull();
    expect($('[data-first-spend-sheet]')).toBeNull();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect($('[data-first-spend-sheet]')).not.toBeNull();
    expect(text('[data-first-spend-sheet] h2')).toBe(lang === 'en'
      ? 'Let messages spend up to 500 sats in total, for up to 24 hours?' : 'Må beskeder bruge op til 500 sats i alt, i højst 24 timer?');
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
    expect($('[data-first-spend-cost]')?.closest('details')).toBeNull();
    await waitFor(() => expect(text('[data-first-spend-cost]')).toContain(lang === 'en' ? 'Entry fee:' : 'Adgangsgebyr:'));
    $<HTMLButtonElement>('[data-first-spend-cancel]')!.click();
    expect($('[data-first-spend-sheet]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    expect(host.used('budget_approve')).toHaveLength(0);
    sendOnly();
    $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 500_000, preset: 'careful' });
    expect(host.used('message_send')).toHaveLength(0);
  });

  describe.each(['en', 'da'] as const)('U4 round 1 (%s)', lang => {
    it.each(['owner', 'grant', 'local', 'legacy', 'grant-ended'] as const)('shows the real approval path and submits its effective custom amount: %s', async path => {
      const host = stubHost(budgetView({ node_grant: path === 'grant' ? {
        budget_msat: 300_500, remaining_msat: 200_000, per_call_max_msat: 50_000,
        expires_at_ms: new Date(2030, 0, 2, 14, 30).getTime(), envelopes: null,
      } : null }), { pairing_status: () => ({ ...paired, state: path === 'local' ? 'fallback' : 'paired', scopes: ['grant', 'legacy', 'grant-ended'].includes(path) ? ['read', 'receive', 'spend'] : paired.scopes }),
        ...(path === 'grant-ended' ? { node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 1, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [] }) } : {}),
      });
      await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'custom budget'); sendOnly();
      await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false));
      const owner = lang === 'en' ? 'Approve at your box' : 'Godkend på din boks';
      const disclaimer = lang === 'en' ? 'It grants no permission by itself.' : 'Det giver ikke i sig selv nogen tilladelse.';
      if (path === 'owner') {
        expect(text('[data-first-spend-sheet]')).toContain(owner);
        expect(text('[data-first-spend-sheet]')).toContain(disclaimer);
      } else {
        expect(text('[data-first-spend-sheet]')).not.toContain(owner);
        expect(text('[data-first-spend-sheet]')).not.toContain(disclaimer);
        expect(text('[data-first-spend-sheet]')).toContain(['legacy', 'grant-ended'].includes(path)
          ? (lang === 'en' ? 'Allow may start payments immediately' : 'Tillad kan starte betalinger med det samme')
          : (lang === 'en' ? 'Starts now, up to' : 'Starter nu, op til'));
      }
      $<HTMLElement>('[data-first-spend-sheet] summary')!.click();
      expect(text('[data-first-spend-sheet]')).not.toContain(lang === 'en' ? 'These presets come from your node' : 'Disse forudindstillinger kommer fra din node');
      if (path === 'grant') {
        expect(mount.querySelectorAll('[data-first-spend-sheet] [data-preset]')).toHaveLength(1);
        expect(text('[data-preset="careful"]').replace(/\s/g, ' ')).toContain('300 500 msat');
        expect(text('[data-first-spend-grant]')).toContain('200 sats');
        expect(text('[data-first-spend-grant]')).toContain(lang === 'en' ? '14:30' : '14.30');
        expect(text('[data-first-spend-allow]').replace(/\s/g, ' ')).toContain('300 500 msat');
      }
      $<HTMLButtonElement>('[data-first-spend-custom]')!.click();
      if (lang === 'da') {
        type('[data-first-spend-amount]', '1.000');
        expect(text('[data-first-spend-reason]')).toBe('Brug mellemrum: 1 000');
        expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(true);
        expect(host.used('budget_approve')).toHaveLength(0);
      }
      type('[data-first-spend-amount]', '1 250.5');
      expect(text('[data-first-spend-allow]').replace(/\s/g, ' ')).toContain(path === 'grant' ? '300 500 msat' : '1 250 500 msat');
      $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
      await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
      expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: path === 'grant' ? 300_500 : 1_250_500, preset: 'careful' });
      expect(host.used('message_send')).toHaveLength(0);
    });

    it('explains a live grant below one sat and prevents approval', async () => {
      const host = stubHost(budgetView({ node_grant: {
        budget_msat: 300_500, remaining_msat: 500, per_call_max_msat: 50_000,
        expires_at_ms: Date.now() + 60_000, envelopes: null,
      } }), { pairing_status: () => ({ ...paired, scopes: ['read', 'receive', 'spend'] }) });
      await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'kept draft'); sendOnly();
      await waitFor(() => expect(text('[data-first-spend-reason]')).toContain(lang === 'en' ? 'less than 1 sat' : 'mindre end 1 sat'));
      expect(text('[data-first-spend-grant]')).toContain('500 msat');
      const primary = $<HTMLButtonElement>('[data-first-spend-allow]')!;
      expect(primary.disabled).toBe(true);
      expect($(`#${primary.getAttribute('aria-describedby')}`)).toBe($('[data-first-spend-reason]'));
      primary.click();
      expect(host.used('budget_approve')).toHaveLength(0);
      expect(host.used('message_send')).toHaveLength(0);
    });

    it.each(['lost', 'expired'] as const)('restores daily expiry and request lapse: %s', async lapse => {
      stubHost(budgetView({ autopay: { state: 'expired', open_until_ms: null, ceiling_msat: null, basis: null } }), {
        spend_status: () => ({ ...locked, state: 'expired', lapse }),
      });
      await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'hello'); sendOnly();
      expect(text('[data-first-spend-sheet]')).toContain(lang === 'en' ? 'Your 24-hour approval ended.' : 'Din godkendelse på 24 timer er udløbet.');
      expect(text('[data-budget-lapse]')).toContain(lang === 'en'
        ? (lapse === 'lost' ? 'Your node can no longer approve' : 'Your last request lapsed')
        : (lapse === 'lost' ? 'Din node kan ikke længere godkende' : 'Din sidste anmodning udløb'));
    });

    it('an expired quote shows no expired line in the sheet and is read again when Allow is pressed', async () => {
      let attempts = 0;
      const host = stubHost(budgetView(), { first_contact_quote: args => {
        attempts++;
        return { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000,
          expires_at: Math.floor(Date.now() / 1000) + (attempts === 1 ? -1 : 60) };
      } });
      await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'hello'); sendOnly();
      await waitFor(() => expect(text('[data-first-spend-cost]')).toContain(lang === 'en' ? 'Entry fee:' : 'Adgangsgebyr:'));
      expect($('[data-first-spend-retry]')).toBeNull();
      expect(mount.textContent).not.toMatch(/quote expired|udløbet ·|tilbud til første kontakt udløbet/);
      expect(attempts).toBe(1);
      $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
      await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
      expect(attempts).toBe(2);
    });

    it.each(['failed'] as const)('retries a %s quote inside the sheet without approving', async problem => {
      let attempts = 0;
      const host = stubHost(budgetView(), { first_contact_quote: args => {
        attempts++;
        if (attempts === 1 && problem === 'failed') throw new Error('offline');
        return { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000,
          expires_at: Math.floor(Date.now() / 1000) + (attempts === 1 ? -1 : 60) };
      } });
      await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'hello'); sendOnly();
      await waitFor(() => expect($('[data-first-spend-retry]')).not.toBeNull());
      expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(true);
      expect($('[data-first-spend-reason]')).toBeNull(); // Cost line already explains the disabled action.
      const primary = $<HTMLButtonElement>('[data-first-spend-allow]')!;
      expect($(`#${primary.getAttribute('aria-describedby')}`)).toBe($('[data-first-spend-cost]'));
      $<HTMLButtonElement>('[data-first-spend-retry]')!.click();
      await waitFor(() => expect(primary.disabled).toBe(false));
      expect(attempts).toBe(2);
      expect(text('[data-first-spend-cost]')).toContain(lang === 'en' ? 'Entry fee:' : 'Adgangsgebyr:');
      expect(host.used('budget_approve')).toHaveLength(0);
      expect(host.used('message_send')).toHaveLength(0);
    });

    it('swipe closes the sheet, keeps the draft and restores Send focus without approving', async () => {
      const host = stubHost(budgetView()); await openShell(); setLanguagePref(lang);
      type('[data-composer] textarea', 'keep this draft');
      const send = $<HTMLButtonElement>('[data-send]')!; send.focus(); sendOnly();
      const sheet = $('[data-first-spend-sheet]')!;
      await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false));
      sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      expect(document.activeElement).toBe($('[data-first-spend-cancel]'));
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      expect(sheet.contains(document.activeElement)).toBe(true);
      const grabber = $('.first-spend-grabber')!;
      grabber.dispatchEvent(new PointerEvent('pointerdown', { clientY: 100, pointerId: 1, bubbles: true }));
      grabber.dispatchEvent(new PointerEvent('pointerup', { clientY: 180, pointerId: 1, bubbles: true }));
      expect($('[data-first-spend-sheet]')).toBeNull();
      await Promise.resolve(); expect(document.activeElement).toBe(send);
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('keep this draft');
      expect(host.used('budget_approve')).toHaveLength(0); expect(host.used('message_send')).toHaveLength(0);
    });

    it('does not show an entry-fee loading line before a fetch starts', async () => {
      const host = stubHost(budgetView()); await openShell(); setLanguagePref(lang);
      $<HTMLElement>(`[data-track="peer:${NEW}"]`)!.click();
      expect(host.used('first_contact_quote')).toHaveLength(0);
      expect($('[data-first-contact-cost]')).toBeNull();
      $<HTMLElement>(`[data-track="peer:${ROBIN}"]`)!.click();
      type('[data-composer] textarea', 'hello');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false));
      $<HTMLButtonElement>('[data-first-spend-cancel]')!.click();
      $<HTMLElement>(`[data-track="peer:${NEW}"]`)!.click();
      expect(host.used('first_contact_quote')).toHaveLength(1);
      expect($('[data-first-contact-cost]')).toBeNull();
    });
  });

  it('U4: disabled Send explains an empty draft, and a stale node disables an open sheet', async () => {
    let unavailable = false;
    const host = stubHost(budgetView(), { budget_status: () => {
      if (unavailable) throw { code: 'grant_unknown', message: 'Node grant unavailable' };
      return host.state.budget;
    } });
    await openShell();
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect(text('[data-send-disabled-reason]')).toBe('Type a message first.');
    type('[data-composer] textarea', 'gm Robin');
    sendOnly();
    expect($('[data-first-spend-sheet]')).not.toBeNull();
    unavailable = true; host.emit('closed'); host.emit('open');
    await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(true));
    expect(text('[data-first-spend-reason]')).toContain('Checking your node');
    $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
    expect(host.used('budget_approve')).toHaveLength(0);
  });

  it.each([false, true])('U4: the file sheet shows the file principal, routing and total (known contact: %s)', async (known) => {
    const host = stubHost(budgetView({ rows: known ? [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }] : [] }));
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    expect(text('[data-first-spend-cost]')).toBe('File: 3 sats · routing fee at most: 5 sats · total at most: 8 sats');
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('file_send')).toHaveLength(0);
  });

  it('queues incoming pairing while the budget awaits its owner even before spend refresh', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let incoming: string | null = null;
    stubHost(budgetView({ waiting_for_owner: true }), {
      pairing_link_take: () => { const link = incoming; incoming = null; return link; },
    });
    await openShell();
    await waitFor(() => expect($('[data-budget="waiting"]')).not.toBeNull());
    incoming = 'bitsov://pair/hostile';
    await waitFor(() => expect($('[data-pairing-link-banner]')).not.toBeNull(), { timeout: 2000 });
    expect($<HTMLButtonElement>('[data-review-pairing]')!.disabled).toBe(true);
    expect($('[data-pairing-link-screen]')).toBeNull();
  });

  it('relaunch displays node-confirmed auto-pay and rechecks immediately after feed recovery', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { budget_msat: 5_000_000, remaining_msat: 4_995_000, per_call_max_msat: 50_000, expires_at_ms: Date.now() + DAY, envelopes: null },
    }));
    await openShell();
    type('[data-composer] textarea', 'hello');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    expect($('[data-composer]')?.textContent).not.toContain('Approval needed');
    expect(host.used('budget_approve')).toHaveLength(0);
    host.emit('closed');
    await waitFor(() => expect(mount.textContent).toContain('Connected · reconnecting'));
    host.state.budget = budgetView(); // Node revoked the grant during its restart.
    host.emit('open');
    await waitFor(() => expect($('[data-budget="off"]')).not.toBeNull(), { timeout: 500 });
    expect(mount.textContent).not.toContain('Connected · reconnecting');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('shows stale grant state while a reconnect read is unavailable, then recovers', async () => {
    let unavailable = false;
    const live = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]);
    const host = stubHost(live, { budget_status: () => {
      if (unavailable) throw { code: 'grant_unknown', message: 'Node grant unavailable' };
      return live;
    } });
    await openShell();
    type('[data-composer] textarea', 'hello');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    unavailable = true;
    host.emit('closed'); host.emit('open');
    await waitFor(() => expect($('[data-budget-stale]')).not.toBeNull(), { timeout: 500 });
    expect($('[data-budget="ok"]')).toBeNull();
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    $<HTMLTextAreaElement>('[data-composer] textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.used('message_send')).toHaveLength(0);
    unavailable = false;
    host.emit('closed'); host.emit('open');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull(), { timeout: 500 });
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('ignores a grant read from before a newer reconnect', async () => {
    const live = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]);
    let held: ((value: BudgetView) => void) | undefined;
    let holdNext = false;
    let current = live;
    const host = stubHost(live, { budget_status: () => {
      if (holdNext) { holdNext = false; return new Promise<BudgetView>(resolve => { held = resolve; }); }
      return current;
    } });
    await openShell();
    type('[data-composer] textarea', 'hello');
    holdNext = true;
    host.emit('closed'); host.emit('open');
    await waitFor(() => expect(held).toBeDefined());
    current = budgetView();
    host.emit('closed'); host.emit('open');
    await waitFor(() => expect($('[data-budget="off"]')).not.toBeNull());
    held!(live);
    await vi.advanceTimersByTimeAsync(0);
    expect($('[data-budget="off"]')).not.toBeNull();
    expect($('[data-budget="ok"]')).toBeNull();
  });

  it.each([
    ['en', 'device_remote_unsupported', "Your box can't take device approvals over remote access yet. Nothing was approved. Update your box, or approve at the box."],
    ['en', 'device_unsupported', 'This box version does not take device approvals. Approve on your box instead.'],
    ['da', 'device_remote_unsupported', 'Din boks kan endnu ikke modtage enhedsgodkendelser via fjernadgang. Intet blev godkendt. Opdater din boks, eller godkend direkte på boksen.'],
    ['en', 'device_cancelled', 'Touch ID was cancelled.'],
    ['en', 'node', 'The node could not be reached.'],
  ] as const)('shows a %s %s approval failure in budget mode and keeps the draft', async (lang, code, expected) => {
    const host = stubHost(budgetView({
      node_grant: { budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 200_000, expires_at_ms: Date.now() + DAY, envelopes: {} },
    }), {
      pairing_status: () => ({ ...paired, remote: true, trust_acknowledged_node_id: OWN }),
      device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'fixture', owner_action: null, expires_at_ms: null }),
      relation_approve: () => { throw { code, message: code === 'device_remote_unsupported' ? 'Host fallback' : expected }; },
    });
    await openShell();
    setLanguagePref(lang);
    type('[data-composer] textarea', 'hello Robin');
    await waitFor(() => expect(text('[data-send]')).toBe(lang === 'da' ? 'Godkend med Touch ID' : 'Approve with Touch ID'));
    expect($('[data-budget]')).not.toBeNull();
    sendOnly();
    await waitFor(() => expect(text('[data-budget-error][role="alert"]')).toBe(expected));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('hello Robin');
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.used('relation_approve')).toHaveLength(1);
  });

  it.each(['chat', 'budget', 'late-chat', 'late-budget', 'poll'] as const)('isolates contact approval errors from %s changes', async (kind) => {
    let rejectApproval: ((error: unknown) => void) | undefined;
    const host = stubHost(budgetView({
      node_grant: { budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 200_000, expires_at_ms: Date.now() + DAY, envelopes: {} },
    }), {
      device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'fixture', owner_action: null, expires_at_ms: null }),
      relation_approve: () => new Promise((_resolve, reject) => { rejectApproval = reject; }),
      budget_pause: () => { throw { code: 'node', message: 'Newer budget failure' }; },
      ...(kind === 'poll' ? { spend_status: () => { throw { code: 'node', message: 'Spend poll failure' }; } } : {}),
    });
    await openShell();
    type('[data-composer] textarea', 'hello Robin');
    if (kind === 'poll') {
      await waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(0);
      expect(text('[data-budget-error]')).toBe('');
      return;
    }
    await waitFor(() => expect(text('[data-send]')).toBe('Approve with Touch ID'));
    sendOnly();
    await waitFor(() => expect(rejectApproval).toBeDefined());
    if (!kind.startsWith('late-')) {
      rejectApproval!({ code: 'node', message: 'Contact approval failure' });
      await waitFor(() => expect(text('[data-budget-error]')).toBe('Contact approval failure'));
    }
    if (kind.endsWith('chat')) {
      $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
      type('[data-composer] textarea', 'hello Nadia');
      await vi.advanceTimersByTimeAsync(0);
      expect(text('[data-budget-error]')).toBe('');
      $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
      await vi.advanceTimersByTimeAsync(0);
    } else {
      $<HTMLButtonElement>('[data-tab="budget"]')!.click();
      $<HTMLButtonElement>('[data-pause-all]')!.click();
      await waitFor(() => expect(text('[data-budget-error]')).toBe('Newer budget failure'));
    }
    if (kind.startsWith('late-')) {
      rejectApproval!({ code: 'node', message: 'Contact approval failure' });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(text('[data-budget-error]')).toBe(kind.endsWith('chat') ? '' : 'Newer budget failure');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('uses restored auto-pay for a registered device without opening manual payments', async () => {
    const INVOICE = 'lntb20n1budgetsampleinvoice';
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { budget_msat: 5_000_000, remaining_msat: 4_995_000, per_call_max_msat: 50_000, expires_at_ms: Date.now() + DAY, envelopes: { [ROBIN]: Date.now() + DAY } },
    }), {
      device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'fixture', owner_action: null, expires_at_ms: null }),
      invoice_amount: (args) => ({ amount_msat: 2000, network: 'testnet', payee: '02' + 'ab'.repeat(32), expires_at_ms: Date.now() + 3_600_000,
        bolt11: String(args!.bolt11), payment_hash: '07'.repeat(32), description: null }),
      spend_request: () => ({ state: 'pending', basis: null, open_until_ms: null, pending: { op_id: 'ab12', expires_at_ms: Date.now() + 600_000, owner_action: 'konsensus grant --op ab12' }, window_ms: 600_000 }),
    });
    await openShell();
    type('[data-composer] textarea', 'hello');
    expect($('[data-send]')?.textContent).not.toContain('Touch ID');
    expect($('[data-budget="ok"]')).not.toBeNull();
    // Pay: a messaging approval (the contact card, Touch ID on Send) never pays a request.
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    expect($('[data-send]')?.textContent).toBe('Send');
    expect($('[data-touch-approval], .touch-approval, [data-relation-approval]')).toBeNull();
    expect($('[data-pay-cannot]')).toBeNull();
    // The way to pay here: the ten-minute spending approval, asked for on Send.
    expect($('[data-composer]')?.textContent).toContain('One approval covers the next ten minutes');
    type('[data-pay-invoice]', INVOICE);
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    await waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    for (const cmd of ['payment_pay', 'payment_pay_once', 'relation_approve', 'message_send']) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  it.each([[0, 50_000], [1000, 50_000], [5_000_000, 1000]])('shows node grant limits: remaining %s msat, per-call %s msat', async (remaining, perCall) => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { budget_msat: 5_000_000, remaining_msat: remaining, per_call_max_msat: perCall, expires_at_ms: Date.now() + DAY, envelopes: null },
    }));
    await openShell();
    type('[data-composer] textarea', 'hello');
    expect($('[data-budget="grant_limited"]')).not.toBeNull();
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    $<HTMLTextAreaElement>('[data-composer] textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('keeps the selected Everyday preset after remount without requesting a grant', async () => {
    const host = stubHost(budgetView());
    await openShell();
    type('[data-composer] textarea', 'hello');
    sendOnly();
    $<HTMLElement>('[data-first-spend-sheet] summary')!.click();
    $<HTMLButtonElement>('[data-preset="everyday"]')!.click();
    dispose?.(); mount.remove();
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await waitFor(() => expect($('[data-composer] textarea')).not.toBeNull());
    type('[data-composer] textarea', 'hello');
    sendOnly();
    $<HTMLElement>('[data-first-spend-sheet] summary')!.click();
    await waitFor(() => expect($('[data-preset="everyday"]')?.getAttribute('aria-checked')).toBe('true'));
    expect(host.used('budget_approve')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('clears a failed pause after the user retries successfully', async () => {
    let failed = true;
    stubHost(budgetView(), { budget_pause: () => {
      if (failed) throw { code: 'node', message: 'Pause could not be saved' };
      return budgetView({ paused: true });
    } });
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    $<HTMLButtonElement>('[data-pause-all]')!.click();
    await waitFor(() => expect(mount.textContent).toContain('Pause could not be saved'));
    failed = false;
    $<HTMLButtonElement>('[data-pause-all]')!.click();
    await waitFor(() => expect(mount.textContent).not.toContain('Pause could not be saved'));
  });

  it('shows the daily scope and exclusions together, and warns at direct spending', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-scope]')).not.toBeNull());
    expect(text('[data-budget-scope]').replace(/\s+/g, ' ').trim()).toMatchInlineSnapshot(`"App all-in · rolling 24 h Counts everything the app pays, network fees included. Not counted: channels, on-chain moves, or anything outside this app, so it isn’t a limit on your whole wallet. Your box’s own approval is separate and doesn’t refill daily.How the tally is countedPaid totals use reported principal and fees. In-flight ceilings are reserved separately; unreported fees remain unknown."`);
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    expect(text('[data-budget-payment]')).toContain('reserve principal plus the network fee ceiling');
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    expect(text('[data-budget-file]')).toContain('reserve principal plus the network fee ceiling');
    $<HTMLButtonElement>('[data-tab="wallet"]')!.click();
    expect(text('[data-budget-wallet-warning]')).toContain('Channel and on-chain actions');
    expect(text('[data-budget-wallet-warning]')).toContain('outside');
  });

  // UX-RT 82, D7's marks: on the budget panel every sentence that holds an amount,
  // a spend without asking, an approval's scope or duration, or why Pay/Send is
  // off stays in view, never inside a fold, in both languages. Only how-it-works
  // text folds, and it folds rather than disappears.
  describe.each(['en', 'da'] as const)('budget panel must-see sentences are never folded (%s)', (lang) => {
    const KEEP = {
      en: [
        'Going above the limit you approved asks you first.',
        'Letting a contact with a budget back in is paid from their budget without asking.',
        'Your approval lasts at most 24 hours.',
        'Files, invoices and direct payments ask you every time, and count here too.',
        'Counts everything the app pays, network fees included.',
        'Not counted: channels, on-chain moves, or anything outside this app, so it isn’t a limit on your whole wallet.',
        'Your box’s own approval is separate and doesn’t refill daily.',
      ],
      da: [
        'Over den grænse, du godkendte, bliver du spurgt først.',
        'Lukkes en kontakt med et budget ind igen, betales det af deres budget uden at spørge.',
        'Din godkendelse gælder højst 24 timer.',
        'Filer, fakturaer og direkte betalinger spørger dig hver gang og tæller også med her.',
        'Tæller alt, appen betaler, også netværksgebyrer.',
        'Tæller ikke: kanaler, overførsler på kæden eller noget uden for appen, så det er ikke en grænse for hele din tegnebog.',
        'Din boks’ egen godkendelse er separat og fyldes ikke op hver dag.',
      ],
    }[lang];
    const OLDER = {
      en: 'On an older box without spending limits, approve again after this app restarts.',
      da: 'På en ældre boks uden beløbsgrænser skal du godkende igen, når appen genstarter.',
    }[lang];
    const FOLD = {
      en: ['Budgets and this tally are saved on this device.', 'it survives a restart of the box or this app', 'A spending limit set on the box itself also applies.',
        'Paid totals use reported principal and fees.', 'In-flight ceilings are reserved separately; unreported fees remain unknown.'],
      da: ['Budgetter og denne opgørelse gemmes på enheden.', 'den overlever en genstart af boksen eller appen', 'En beløbsgrænse sat på selve boksen gælder også.',
        'Betalte totaler bruger rapporterede beløb og gebyrer.', 'Beløbsgrænser for igangværende betalinger reserveres separat; urapporterede gebyrer er stadig ukendte.'],
    }[lang];
    const ZERO = { en: '0 forgets a contact, so they are asked again.', da: '0 glemmer en kontakt, så du bliver spurgt igen.' }[lang];
    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ');
    /** The innermost elements of the panel whose text holds the sentence. */
    const holders = (sentence: string) => {
      const all = [...mount.querySelectorAll<HTMLElement>('[data-panel="budget"] *')].filter((el) => norm(el.textContent).includes(sentence));
      return all.filter((el) => ![...el.children].some((c) => norm(c.textContent).includes(sentence)));
    };
    async function panel(basis: 'node_grant' | 'app_lock') {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
        autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 500_000, basis },
      }));
      await openShell();
      setLanguagePref(lang);
      $<HTMLButtonElement>('[data-tab="budget"]')!.click();
      await waitFor(() => expect($('[data-budget-lead]')).not.toBeNull());
    }

    it('each must-see sentence shows once, with no details around it', async () => {
      await panel('node_grant');
      for (const sentence of KEEP) {
        const at = holders(sentence);
        expect(at, sentence).toHaveLength(1);
        expect(at[0].closest('details'), sentence).toBeNull();
      }
    });

    it('the older-node line shows only when the host reports an app-only lock, and then in view', async () => {
      await panel('node_grant');
      expect(holders(OLDER)).toHaveLength(0);
      dispose?.(); dispose = undefined; mount.remove(); vi.unstubAllGlobals();
      await panel('app_lock');
      const at = holders(OLDER);
      expect(at).toHaveLength(1);
      expect(at[0].closest('details')).toBeNull();
    });

    it('how-it-works text folds under a named summary, and is not lost', async () => {
      await panel('node_grant');
      for (const sentence of FOLD) {
        const at = holders(sentence);
        expect(at, sentence).toHaveLength(1);
        const fold = at[0].closest('details');
        expect(fold, sentence).not.toBeNull();
        expect(norm(fold!.querySelector('summary')?.textContent).trim()).not.toMatch(/^(More|Details|Mere|Detaljer)$/i);
      }
    });

    it('"0 forgets a contact" sits by the amount field while editing', async () => {
      await panel('node_grant');
      expect(holders(ZERO)).toHaveLength(0);
      await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
      $<HTMLButtonElement>('[data-budget-edit]')!.click();
      await waitFor(() => expect($('[data-budget-input]')).not.toBeNull());
      const at = holders(ZERO);
      expect(at).toHaveLength(1);
      expect(at[0].closest('form')).toBe($('[data-budget-input]')!.closest('form'));
      expect(at[0].closest('details')).toBeNull();
    });
  });

  it.each([['preset', 'budget_approve'], ['resume', 'budget_resume']] as const)('%s waiting for the owner at the node says so; "Approved. Press Send" only once it completes', async (kind, cmd) => {
    let hostRef!: ReturnType<typeof stubHost>;
    const rows = [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }];
    const start = kind === 'preset' ? budgetView({ rows }) : { ...open(rows), paused: true, autopay: { state: 'off' as const, open_until_ms: null, ceiling_msat: null, basis: null } };
    const host = stubHost(start, {
      [cmd]: () => {
        hostRef.state.budget = { ...hostRef.state.budget, paused: false, waiting_for_owner: true };
        return { ...hostRef.state.budget, request_id: 'op-A', granted_op: null };
      },
    });
    hostRef = host;
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe(kind === 'preset' ? 'Send' : 'Resume payments'));
    await submit();
    await waitFor(() => expect(host.used(cmd)).toHaveLength(1));
    await waitFor(() => expect(text('[data-composer-note]')).toBe('Waiting for you: approve at your box.'));
    expect(mount.textContent).not.toContain('Approved. Press Send');
    // The owner approves at the node: the budget opens.
    hostRef.state.budget = open(rows);
    await waitFor(() => expect(text('[data-composer-note]')).toBe('Approved. Press Send to send it.'), { timeout: 8000 });
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  it.each([['off', 'Send'], ['paused', 'Resume payments']] as const)('#229: with payments %s and a file selected, the file button says what the press does ("%s"), as text, title and accessible name', async (state, words) => {
    const rows = [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }];
    const startView = state === 'off' ? budgetView({ rows }) : { ...open(rows), paused: true, autopay: { state: 'off' as const, open_until_ms: null, ceiling_msat: null, basis: null } };
    const host = stubHost(startView);
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(text('[data-send]')).toBe(words));
    expect($('[data-send]')!.getAttribute('title')).toBe(words);
    expect($('[data-send]')!.getAttribute('aria-label')).toBe(words);
    expect(host.used('file_send')).toHaveLength(0);
  });

  it('#229: a pending approval that completes into a used-up contact budget ends the waiting note; the budget line explains the limit', async () => {
    let hostRef!: ReturnType<typeof stubHost>;
    const rows = [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }];
    const host = stubHost(budgetView({ rows }), {
      budget_approve: () => {
        hostRef.state.budget = { ...hostRef.state.budget, waiting_for_owner: true };
        return { ...hostRef.state.budget, request_id: 'op-A', granted_op: null };
      },
    });
    hostRef = host;
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
    await submit();
    await waitFor(() => expect(text('[data-composer-note]')).toBe('Waiting for you: approve at your box.'));
    // Approved at the node, but Robin's contact budget is already used up.
    hostRef.state.budget = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 50_000 }]);
    await waitFor(() => expect($('[data-budget="contact_used"]')).not.toBeNull(), { timeout: 8000 });
    await waitFor(() => expect($('[data-composer-note]')).toBeNull());
    expect(mount.textContent).not.toContain('Waiting for you');
    expect(mount.textContent).not.toContain('Approved. Press Send');
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  it('approves a daily total once, then messages go with no prompt and the price still shown', async () => {
    // The approval is deferred: nothing may be sent until it clears.
    let release!: () => void;
    let hostRef!: ReturnType<typeof stubHost>;
    const host = stubHost(budgetView({ rows: [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }] }), {
      budget_approve: (args) => new Promise((resolve) => {
        release = () => {
          hostRef.state.spend = { ...armed, open_until_ms: Date.now() + 86_400_000 };
          hostRef.state.budget = open(hostRef.state.budget.rows, { ceiling_msat: args!.ceiling_msat as number });
          resolve({ ...hostRef.state.budget, request_id: null, granted_op: 'cd34' });
        };
      }),
    });
    hostRef = host;
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    // A budget grant arms autopay, not a spend window bound to this message: the press only approves, and says so.
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
    expect($('[data-send]')!.getAttribute('title')).toBe('Send');
    expect($('[data-send]')!.getAttribute('aria-label')).toBe('Send');
    expect($('[data-first-spend-sheet]')).toBeNull();

    // The owner picks a preset; the tap is the approval. Nothing is sent by it, and the words stay.
    sendOnly();
    $<HTMLElement>('[data-first-spend-sheet] summary')!.click();
    $<HTMLButtonElement>('[data-preset="everyday"]')!.click();
    await submit();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 2_000_000, preset: 'everyday' });
    expect($('[data-sending]')).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
    release();

    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    expect(text('[data-budget-line]')).toContain('Pays automatically · 0 sats of 50 sats to Robin in 24 h');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    expect(host.used('message_send')).toHaveLength(0);
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: ROBIN, max_msat: 2000, first_contact_msat: null });
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe(''));
    // A second message: no approval, no question.
    type('[data-composer] textarea', 'and again');
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    expect(host.used('spend_request')).toHaveLength(0);
    await waitFor(() => expect(text('[data-budget-line]')).toContain('4 sats of 50 sats'));
  });

  // A box writing its first message to a stranger whose price table it never got (no
  // session yet), with the app budget not approved this session: the stranger's door
  // quote is the price. It was read only once a sheet, a window or a grant was open, and
  // the sheet only opened from a Send the missing price disabled: a dead end. A typed
  // draft now reads the quote (reading pays nothing), so Send can open the sheet.
  it('a stranger with no shared price, budget off: a typed draft reads the door quote, Send opens the sheet, nothing is paid', async () => {
    const PAY = ['message_send', 'budget_approve', 'budget_set', 'first_contact_request', 'payment_pay', 'payment_keysend', 'spend_open', 'spend_reconcile'];
    const host = stubHost(budgetView(), {
      price_quote: (args) => (args!.peer === NEW
        ? { kind: 0, own_msat: 1000, peer_msat: null, peer_age_secs: null, max_routing_fee_msat: 0, peer_stale: false }
        : { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    // Opening the stranger alone reads no quote (pinned elsewhere): only a draft does.
    expect(host.used('first_contact_quote')).toHaveLength(0);
    type('[data-composer] textarea', 'hello stranger');
    await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
    expect(host.used('first_contact_quote')[0].args).toMatchObject({ peer: NEW });
    // The door total is the price: no "peer has not shared a price", and Send can go.
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    expect(text('[data-composer]')).not.toContain('peer has not shared a price');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    sendOnly();
    await waitFor(() => expect($('[data-first-spend-sheet]')).not.toBeNull());
    await waitFor(() => expect(text('[data-first-spend-cost]')).toContain('Entry fee:'));
    // Reading the quote and opening the sheet approved, dialled and paid nothing.
    for (const cmd of PAY) expect(host.used(cmd), cmd).toHaveLength(0);
    expect(host.state.budget.rows).toEqual([]);
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('hello stranger');
  });

  describe('a stranger\'s price refused for asking too often (429)', () => {
    const PAY = ['message_send', 'budget_approve', 'budget_set', 'first_contact_request', 'payment_pay', 'payment_keysend', 'spend_open', 'spend_reconcile'];
    const RATE = '/messages/first-contact/quote failed (429): the target rate-limits admission quotes; retry in 10 s';
    const stranger = (fcq: (n: number) => unknown) => {
      let n = 0;
      return stubHost(budgetView(), {
        price_quote: (args) => (args!.peer === NEW
          ? { kind: 0, own_msat: 1000, peer_msat: null, peer_age_secs: null, max_routing_fee_msat: 0, peer_stale: false }
          : { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
        first_contact_quote: (args) => fcq(++n) ?? ({ recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000, expires_at: Math.floor(Date.now() / 1000) + 600 }),
      });
    };
    const open = async () => {
      await openShell();
      $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
      type('[data-composer] textarea', 'hello stranger');
    };

    it('waits the time it names, asks once more, and the price arrives; nothing is paid', async () => {
      const host = stranger(n => { if (n === 1) throw RATE; return undefined; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(host.used('first_contact_quote')).toHaveLength(1);
      expect(text('[data-composer]')).not.toContain('first-contact quote unavailable');
      await vi.advanceTimersByTimeAsync(1_500);
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(2));
      await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
      for (const cmd of PAY) expect(host.used(cmd), cmd).toHaveLength(0);
      expect(host.state.budget.rows).toEqual([]);
    });

    it('asks again at most once: a second 429 shows unavailable, and Retry asks anew', async () => {
      const host = stranger(n => { if (n <= 2) throw RATE; return undefined; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.used('first_contact_quote')).toHaveLength(2);
      await waitFor(() => expect(text('[data-composer]')).toContain('first-contact quote unavailable'));
      $<HTMLButtonElement>('[data-price-retry]')!.click();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(3));
      for (const cmd of PAY) expect(host.used(cmd), cmd).toHaveLength(0);
    });

    it('the chat going away during the wait asks nothing more', async () => {
      const host = stranger(n => { if (n === 1) throw RATE; return undefined; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      dispose?.(); dispose = undefined;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(host.used('first_contact_quote')).toHaveLength(1);
    });

    it('any other refusal is not retried', async () => {
      const host = stranger(() => { throw '/messages/first-contact/quote failed (503): target refused admission quote'; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.used('first_contact_quote')).toHaveLength(1);
    });

    it('a longer named wait is capped at 30 s', async () => {
      const host = stranger(n => { if (n === 1) throw RATE.replace('10 s', '300 s'); return undefined; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(host.used('first_contact_quote')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_500);
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(2));
    });

    it('leaving the stranger before the wait ends asks nothing more', async () => {
      const host = stranger(n => { if (n === 1) throw RATE; return undefined; });
      await open();
      await waitFor(() => expect(host.used('first_contact_quote')).toHaveLength(1));
      $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
      await waitFor(() => expect($('[data-track="peer:' + ROBIN + '"][aria-current]') ?? $('[data-track="peer:' + ROBIN + '"]')).not.toBeNull());
      await vi.advanceTimersByTimeAsync(15_000);
      expect(host.used('first_contact_quote').filter(c => (c.args as { peer?: string })?.peer === NEW)).toHaveLength(1);
    });
  });

  it('a contact with a known price reads no door quote while typing (the sheet reads it)', async () => {
    const host = stubHost(budgetView());
    await openShell();
    type('[data-composer] textarea', 'hello Robin');
    await vi.advanceTimersByTimeAsync(500);
    expect(host.used('first_contact_quote')).toHaveLength(0);
  });

  it('a stranger whose price read fails, budget off: no door read, Send stays disabled, Retry reads the price again', async () => {
    let reads = 0;
    const host = stubHost(budgetView(), {
      price_quote: (args) => {
        if (args!.peer === NEW) { reads += 1; throw { code: 'unavailable', message: 'price read failed' }; }
        return { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
      },
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    type('[data-composer] textarea', 'hello stranger');
    await waitFor(() => expect($('[data-price-retry]')).not.toBeNull());
    expect(host.used('first_contact_quote')).toHaveLength(0);
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    const before = reads;
    $<HTMLButtonElement>('[data-price-retry]')!.click();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a stranger, budget off, empty composer: no door quote is read', async () => {
    const host = stubHost(budgetView(), {
      price_quote: (args) => ({ kind: 0, own_msat: 1000, peer_msat: args!.peer === NEW ? null : 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    type('[data-composer] textarea', '   ');
    await vi.advanceTimersByTimeAsync(500);
    expect(host.used('first_contact_quote')).toHaveLength(0);
  });

  // The door quote prices a chat message: a file to a stranger keeps its own path
  // (unchanged here; its pricing is #742's), and choosing one reads no door quote.
  it('a stranger, budget off, a chosen file: no door quote is read', async () => {
    const host = stubHost(budgetView(), {
      price_quote: (args) => ({ kind: 0, own_msat: 1000, peer_msat: args!.peer === NEW ? null : 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-composer] input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(500);
    expect(host.used('first_contact_quote')).toHaveLength(0);
    expect(host.used('file_send')).toHaveLength(0);
  });

  it('sends the quoted all-in first-contact cap to the owner grant and paid request', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      first_contact_quote: () => ({ recipient: NEW, admission_msat: 2000, message_msat: 2000,
        max_routing_fee_msat: 13500, total_msat: 17500, expires_at: Math.floor(Date.now() / 1000) + 60 }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    await waitFor(() => expect($('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('17500'));
    expect(text('[data-door-quote]')).toContain('up to about 14 sats network fee');
    // What "door" means, said once on the card, without "once" (re-admission exists).
    expect(text('[data-door-explained="theirs"]')).toMatch(/^Their door: what .+ charges a new contact to reach them the first time\.$/);
    expect(mount.querySelectorAll('[data-door-explained="theirs"]')).toHaveLength(1);
    expect(text('[data-first-default]')).toBe('After that: up to 100 sats a day to Nadia · You can change it under Budget after the first message');
    type('[data-composer] textarea', 'hello including fees');
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('first_contact_request')[0].args).toMatchObject({ recipient: NEW, max_msat: 17500 });
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, max_msat: 17500 });
  });

  it('a first message that costs more than the app may pay a day: both numbers by the field, no Send, and the wider limit offered', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 10_000, spent_msat: 0 }], { ceiling_msat: 10_000, autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 10_000, basis: 'node_grant' } }), {
      first_contact_quote: () => ({ recipient: NEW, admission_msat: 2000, message_msat: 2000,
        max_routing_fee_msat: 13500, total_msat: 17500, expires_at: Math.floor(Date.now() / 1000) + 60 }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    type('[data-composer] textarea', 'hello including fees');
    await waitFor(() => expect($('[data-first-short]')).not.toBeNull());
    expect($('[data-first-short]')!.getAttribute('data-first-short')).toBe('17500');
    expect(text('[data-budget-used="first"] p')).toBe('This first message may cost up to about 18 sats, but your app pays at most 10 sats a day in all. Nothing is sent.');
    expect($('[data-first-default]')).toBeNull();
    expect($<HTMLButtonElement>('[data-composer] button[type="submit"]')!.disabled).toBe(true);
    expect(text('[data-budget-used="first"] [data-budget-raise-total]')).toContain('20 sats');
    await submit();
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.used('first_contact_request')).toHaveLength(0);
  });

  /**
   * A day's cap of 10 sats, read only once the new contact's price is known: the stand is then
   * at once a first message its budget cannot hold, before any door quote was read.
   */
  const heldCap = (peerMsat: number, door: Reply) => {
    const view = open([{ target: ROBIN, room: false, limit_msat: 10_000, spent_msat: 0 }], { ceiling_msat: 10_000, autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 10_000, basis: 'node_grant' } });
    let release: () => void = () => {};
    const held = new Promise<void>((go) => { release = go; });
    const host = stubHost(view, {
      // Robin keeps the ordinary price; Nadia, the new contact, asks this one.
      price_quote: (args) => ({ kind: 0, own_msat: 1000, peer_msat: Object.values(args ?? {}).includes(NEW) ? peerMsat : 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
      budget_status: () => held.then(() => view),
      // Robin's door, if it is asked while the budget is not read yet: the ordinary 2 sats.
      first_contact_quote: (args) => args?.peer === NEW ? door(args)
        : { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000, expires_at: Math.floor(Date.now() / 1000) + 60 },
    });
    return { host, release };
  };
  const writeToNew = async (host: ReturnType<typeof stubHost>, release: () => void) => {
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    type('[data-composer] textarea', 'hello including the door');
    // Their price is asked before the budget is read: the stand is a short first message from its first read on.
    await waitFor(() => expect(host.used('price_quote').some((c) => Object.values(c.args ?? {}).includes(NEW))).toBe(true));
    release();
  };

  it.each([
    ['the message price alone is over the day\'s cap', 12_000, 15_000],
    ['only the door puts it over', 2_000, 17_500],
  ] as const)('a first message its budget cannot hold reads their door quote too (%s): the line says the price with the door', async (_case, peerMsat, total) => {
    const { host, release } = heldCap(peerMsat, () => ({ recipient: NEW, admission_msat: 2000, message_msat: peerMsat, max_routing_fee_msat: total - 2000 - peerMsat, total_msat: total, expires_at: Math.floor(Date.now() / 1000) + 60 }));
    await writeToNew(host, release);
    await waitFor(() => expect(host.used('first_contact_quote').some((c) => c.args?.peer === NEW)).toBe(true));
    // The line stands the whole first message, door included, against the cap: never the bare price.
    await waitFor(() => expect($('[data-first-short]')?.getAttribute('data-first-short')).toBe(String(total)));
    expect($<HTMLButtonElement>('[data-composer] [data-send]')!.disabled).toBe(true);
    sendOnly();
    await vi.advanceTimersByTimeAsync(30);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.used('first_contact_request')).toHaveLength(0);
  });

  it('a first message over the cap whose door quote cannot be read: the quote is asked, the bare price is not given as its cost, and nothing is sent', async () => {
    const { host, release } = heldCap(12_000, () => { throw { code: 'peer_offline', message: 'The contact is not connected.' }; });
    await writeToNew(host, release);
    await waitFor(() => expect(host.used('first_contact_quote').some((c) => c.args?.peer === NEW)).toBe(true));
    await vi.advanceTimersByTimeAsync(30);
    expect($('[data-first-short]')?.getAttribute('data-first-short') ?? null).not.toBe('12000');
    sendOnly();
    await vi.advanceTimersByTimeAsync(30);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.used('first_contact_request')).toHaveLength(0);
  });

  it.each([
    ['no Touch ID ahead', false, 10_000, true],
    ['Touch ID ahead', true, 10_000, true],
    ['Touch ID ahead, and the budget holds it', true, 100_000, false],
  ] as const)('one decision for the press (%s): label, title, disabled and submit agree', async (_state, touch, ceiling, stops) => {
    const quote = () => ({ recipient: NEW, admission_msat: 2000, message_msat: 2000, max_routing_fee_msat: 13500, total_msat: 17500, expires_at: Math.floor(Date.now() / 1000) + 60 });
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: ceiling, spent_msat: 0 }], {
      ceiling_msat: ceiling,
      autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: ceiling, basis: 'node_grant' },
      ...(touch ? { node_grant: { budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 200_000, expires_at_ms: Date.now() + DAY, envelopes: {} } } : {}),
    }), {
      first_contact_quote: quote,
      ...(touch ? { device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'fixture', owner_action: null, expires_at_ms: null }) } : {}),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    type('[data-composer] textarea', 'hello including fees');
    await waitFor(() => expect($('[data-first-short]') !== null).toBe(stops));
    const button = $<HTMLButtonElement>('[data-composer] [data-send]')!;
    const said = [button.textContent?.trim(), button.title, button.getAttribute('aria-label')];
    if (stops) {
      expect(said).toEqual(['Budget too small', 'Budget too small', 'Budget too small']);
      expect(button.disabled).toBe(true);
      sendOnly();
      await vi.advanceTimersByTimeAsync(0);
      expect(host.used('relation_approve')).toHaveLength(0);
      expect(host.used('first_contact_request')).toHaveLength(0);
      expect(host.used('message_send')).toHaveLength(0);
    } else {
      // Not stopped: the press asks for Touch ID, and every place says so.
      expect(said).toEqual(['Approve with Touch ID', 'Approve with Touch ID', 'Approve with Touch ID']);
      await waitFor(() => expect(button.disabled).toBe(false));
    }
  });

  it('pays someone new on the first Send at the default budget, with no picker', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    await waitFor(() => expect($('[data-first-contact]')).not.toBeNull());
    expect(text('[data-first-default]')).toBe('After that: up to 100 sats a day to Nadia · You can change it under Budget after the first message');
    type('[data-composer] textarea', 'hello Nadia');
    await waitFor(() => expect(text('[data-send-price]')).toBe('up to 2 sats · includes max routing fee'));
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, first_contact_msat: 100_000 });
    // Asked once: the next message goes on its own.
    await waitFor(() => expect($('[data-first-contact]')).toBeNull());
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe(''));
    type('[data-composer] textarea', 'second');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
  });

  it('with no name of your own for them, the door line says "they", never "New contact" or a claimed name', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      first_contact_quote: (args) => ({ recipient: args!.peer, admission_msat: 3000, message_msat: 2000, total_msat: 5000,
        expires_at: Math.floor(Date.now() / 1000) + 60 }),
    });
    await openShell();
    setPetname(NEW, null);
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    await waitFor(() => expect($('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('5000'));
    expect(text('[data-door-explained="theirs"]')).toBe('Their door: what they charge a new contact to reach them the first time.');
  });

  it('a room shows no door quote and no door line: a room has no door', async () => {
    stubHost(open([{ target: ROOM, room: true, limit_msat: 50_000, spent_msat: 0 }]), {
      room_quote: () => ({ room_id: ROOM, members: [{ node_id: ROBIN, msat: 2000, max_routing_fee_msat: 0, advertised: true, connected: true }],
        total_msat: 2000, max_routing_fee_msat: 0, unreachable: [], estimate: false }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    expect($('[data-door-quote]')).toBeNull();
    expect($('[data-door-explained="theirs"]')).toBeNull();
  });

  it('shows a stranger’s own signed quote on the door card and confirms exactly that total', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      first_contact_quote: (args) => ({
        recipient: args!.peer, admission_msat: 3000, message_msat: 2000, total_msat: 5000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    await waitFor(() => expect($('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('5000'));
    expect(text('[data-door-quote]')).toContain('3 sats the first time to reach them');
    expect(text('[data-door-quote]')).toContain('2 sats a message');
    expect(text('[data-door-explained="theirs"]')).toBe('Their door: what Nadia charges a new contact to reach them the first time.');
    expect(text('[data-cost]')).toContain('Nadia’s own quote');
    type('[data-composer] textarea', 'hello Nadia');
    await waitFor(() => expect(text('[data-send-price]')).toBe('up to 5 sats · includes max routing fee'));
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    // The confirmed cap is the quoted total: admission + this message.
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, max_msat: 5000, first_contact_msat: 100_000 });
    expect(host.used('first_contact_quote')).toHaveLength(1);
    expect(host.used('first_contact_quote')[0].args).toEqual({ peer: NEW });
  });

  // Default product path hides bitsov://introduce (M3 honesty). Money-safety
  // door/consent tests enable setShowLegacyIntroductionUi to exercise the
  // still-shipped component; sponsor include stays on Start without that flag.
  const STRANGER = 'd'.repeat(64);
  const INTRO = 'bitsov://introduce#AQdyZWd0ZXN0' + 'Q'.repeat(240);
  const card = (node_id: string, reach: 'public' | 'local', msat: number) => ({
    node_id, network: 'regtest', endpoint: reach === 'local' ? '192.168.1.20:9735' : 'node.example.org:9735', reach,
    admission_msat: msat, message_msat: msat, issued_at: Math.floor(Date.now() / 1000), expires_at: Math.floor(Date.now() / 1000) + 600,
    link: node_id === OWN ? INTRO.replace('Q', 'M') : INTRO,
  });

  it('hides the legacy introduction path; Browse is where profile cards open', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-new-track]')).not.toBeNull());
    expect($('[data-intro-mine]')).toBeNull();
    expect($('[data-intro-open]')).toBeNull();
    // This box takes no signed invites: one line, and the older way whole.
    expect(text('[data-old-box]')).toBe('The new way does not work with your box yet. Here is the old one.');
    expect($('[data-meet-choice]')).toBeNull();
    expect(text('.send-next')).toContain('Advanced');
    $<HTMLButtonElement>('[data-track="add"]')!.click(); $<HTMLButtonElement>('[data-open-cards]')!.click();
    await waitFor(() => expect($('[data-panel="discover"]')).not.toBeNull());
    expect(text('[data-panel="discover"]')).toMatch(/profile/i);
    expect(text('[data-browse-porch-hint]')).toContain('Porch');
  });

  it('shows your signed introduction, and a pasted one opens a door card that Continue hands to the first-contact door', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
      introduction_read: () => card(STRANGER, 'local', 3000),
      introduction_open: () => card(STRANGER, 'local', 3000),
      first_contact_quote: (args) => ({
        recipient: args!.peer, admission_msat: 3000, message_msat: 3000, total_msat: 6000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-intro-mine]')).not.toBeNull());
    expect(text('[data-intro-prices]')).toBe('Admission: 15 sats including up to 5 sats network fee. Each message: 15 sats including up to 5 sats network fee (estimated ceilings).');
    expect($('[data-intro-mine] svg.qr')?.getAttribute('aria-label')).toBe('Your introduction as a QR code');
    expect(text('[data-intro-link]')).toBe(INTRO.replace('Q', 'M'));
    expect(text('[data-intro-mine]')).toContain('It is not admission');

    type('[data-intro-text]', INTRO);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($(`[data-door-card="${STRANGER}"]`)).not.toBeNull());
    expect(text('[data-door-prices]')).toBe('Admission: 8 sats including up to 5 sats network fee. Each message: 8 sats including up to 5 sats network fee (estimated ceilings).');
    expect(text('[data-door-local]')).toContain('192.168.1.20:9735');
    expect(host.used('introduction_read')[0].args).toEqual({ text: INTRO });
    // Reading is local: nothing dialed, quoted, granted or sent.
    for (const cmd of ['introduction_open', 'first_contact_quote', 'message_send']) expect(host.used(cmd)).toHaveLength(0);
    expect(text('[data-door-card]') + text('[data-intro-mine]')).not.toMatch(/free|trusted|unlocked/i);

    // A local address needs the owner's own OK; the card cannot grant it.
    expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-door-continue]')!.click();
    expect(host.used('introduction_open')).toHaveLength(0);
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    await waitFor(() => expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-door-continue]')!.click();
    await waitFor(() => expect(host.used('introduction_open')).toHaveLength(1));
    expect(host.used('introduction_open')[0].args).toEqual({ text: INTRO, allow_local: true });
    // The conversation opens with the card beside the stranger's own fresh quote.
    await waitFor(() => expect($(`[data-introduced="${STRANGER}"]`)).not.toBeNull());
    expect(text('[data-introduced]')).toContain('admission 8 sats including up to 5 sats network fee, each message 8 sats');
    await waitFor(() => expect($('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('6000'));
    expect(host.used('first_contact_quote')[0].args).toEqual({ peer: STRANGER });
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('#49 review: a late introduction completion never leaves the current conversation or its draft', async () => {
    let finish!: (value: ReturnType<typeof card>) => void;
    const pending = new Promise<ReturnType<typeof card>>((resolve) => { finish = resolve; });
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
      introduction_read: () => card(STRANGER, 'local', 3000),
      introduction_open: () => pending,
      first_contact_quote: (args) => ({
        recipient: args!.peer, admission_msat: 3000, message_msat: 3000, total_msat: 6000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', INTRO);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-door-continue]')).not.toBeNull());
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    await waitFor(() => expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-door-continue]')!.click();
    await waitFor(() => expect(host.used('introduction_open')).toHaveLength(1));
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)?.getAttribute('aria-current')).toBe('true'));
    type('[data-composer] textarea', 'Keep this draft for Robin');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('Keep this draft for Robin');
    finish(card(STRANGER, 'local', 3000));
    await vi.advanceTimersByTimeAsync(50);
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('Keep this draft for Robin');
    expect($(`[data-track="peer:${ROBIN}"]`)?.getAttribute('aria-current')).toBe('true');
    expect(host.used('message_send')).toHaveLength(0);
    // It finished in the background: a notice, and the peer one tap away.
    await waitFor(() => expect($(`[data-intro-notice="${STRANGER}"]`)).not.toBeNull());
    // Never their raw key on the notice: "Connected to Someone new from their introduction."
    expect($('[data-intro-notice-name]')!.textContent).toBe('Someone new');
    expect($('[data-intro-notice]')!.textContent).not.toContain(STRANGER.slice(0, 8));
    expect($('[data-intro-notice]')!.textContent).not.toContain(STRANGER.slice(-8));
    $<HTMLButtonElement>('[data-intro-notice] [data-intro-notice-open]')!.click();
    await waitFor(() => expect($(`[data-introduced="${STRANGER}"]`)).not.toBeNull());
    expect($('[data-intro-notice]')).toBeNull();
  });

  it.each(['reopened Start', 'reopened untouched Start', 'edited introduction', 'edited invite', 'edited then restored input'])(
    'a late introduction preserves the %s form instead of navigating', async (scenario) => {
      let finish!: (value: ReturnType<typeof card>) => void;
      const pending = new Promise<ReturnType<typeof card>>((resolve) => { finish = resolve; });
      const host = stubHost(open([]), {
        introduction_mine: () => card(OWN, 'public', 10_000),
        introduction_read: () => card(STRANGER, 'public', 3000),
        introduction_open: () => pending,
      });
      setShowLegacyIntroductionUi(true);
      await openShell();
      $<HTMLButtonElement>('[data-track="new"]')!.click();
      type('[data-intro-text]', INTRO);
      $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
      await waitFor(() => expect($('[data-door-continue]')).not.toBeNull());
      $<HTMLButtonElement>('[data-door-continue]')!.click();
      await waitFor(() => expect(host.used('introduction_open')).toHaveLength(1));

      if (scenario.startsWith('reopened')) {
        $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
        $<HTMLButtonElement>('[data-track="new"]')!.click();
      }
      if (scenario === 'edited introduction') {
        type('[data-intro-text]', 'bitsov://introduce#another-card');
      } else if (scenario === 'edited then restored input') {
        type('[data-intro-text]', 'another card');
        type('[data-intro-text]', INTRO);
      } else if (scenario !== 'reopened untouched Start') {
        type('[data-invitee]', NEW);
        type('[data-addr]', 'my.example.org:9735');
      }

      finish(card(STRANGER, 'public', 3000));
      await waitFor(() => expect($('[data-intro-notice]') || $('[data-introduced]')).not.toBeNull());
      expect($('[data-track="new"]')?.getAttribute('aria-current')).toBe('true');
      if (scenario === 'edited introduction' || scenario === 'edited then restored input') {
        expect($<HTMLTextAreaElement>('[data-intro-text]')!.value).toBe(
          scenario === 'edited introduction' ? 'bitsov://introduce#another-card' : INTRO,
        );
      } else {
        // The pasted id was read: the form keeps the person it found.
        if (scenario === 'reopened untouched Start') expect($<HTMLTextAreaElement>('[data-invitee]')!.value).toBe('');
        else expect($('[data-invitee-read]')).not.toBeNull();
        expect($<HTMLInputElement>('[data-addr]')!.value).toBe(scenario === 'reopened untouched Start' ? '' : 'my.example.org:9735');
      }
      expect($(`[data-intro-notice="${STRANGER}"]`)).not.toBeNull();
      expect(host.used('message_send')).toHaveLength(0);
      $<HTMLButtonElement>('[data-intro-notice-open]')!.click();
      await waitFor(() => expect($(`[data-introduced="${STRANGER}"]`)).not.toBeNull());
    },
  );

  it('a stale card read cannot inherit consent after the input changes back', async () => {
    let finishA!: (value: ReturnType<typeof card>) => void;
    const pendingA = new Promise<ReturnType<typeof card>>(resolve => { finishA = resolve; });
    const a = { ...card(STRANGER, 'local', 3000), endpoint: '192.168.1.21:9735', link: INTRO };
    const b = { ...card(NEW, 'local', 3000), endpoint: '192.168.1.22:9735', link: INTRO + 'B' };
    const host = stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10000),
      introduction_read: args => args!.text === a.link ? pendingA : b,
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', a.link);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    type('[data-intro-text]', b.link);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($(`[data-door-card="${NEW}"]`)).not.toBeNull());
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    expect($<HTMLInputElement>('[data-door-allow-local]')!.checked).toBe(true);
    type('[data-intro-text]', a.link);
    finishA(a);
    await vi.advanceTimersByTimeAsync(0);
    expect($('[data-door-card]')).toBeNull();
    expect(host.used('introduction_open')).toHaveLength(0);
  });

  it.each(['success', 'failure'])('a stale read %s revokes consent without replacing the current card', async outcome => {
    let resolveA!: (value: ReturnType<typeof card>) => void;
    let rejectA!: (error: Error) => void;
    const pendingA = new Promise<ReturnType<typeof card>>((resolve, reject) => { resolveA = resolve; rejectA = reject; });
    const a = card(STRANGER, 'local', 3000);
    const b = { ...card(NEW, 'local', 3000), endpoint: '192.168.1.22:9735', link: INTRO + 'B' };
    stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10000),
      introduction_read: args => args!.text === INTRO ? pendingA : b,
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', INTRO);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    type('[data-intro-text]', b.link);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($(`[data-door-card="${NEW}"]`)).not.toBeNull());
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(false);
    if (outcome === 'success') resolveA(a);
    else rejectA(new Error('Old card error'));
    await vi.advanceTimersByTimeAsync(0);
    expect($(`[data-door-card="${NEW}"]`)).not.toBeNull();
    expect($<HTMLInputElement>('[data-door-allow-local]')!.checked).toBe(false);
    expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(true);
    expect(text('[data-door-error]')).not.toContain('Old card error');
  });

  it.each(['node id', 'endpoint', 'signature'])('changing the card %s needs fresh local consent', async changed => {
    const original = card(STRANGER, 'local', 3000);
    // The canonical host-verified link includes the entire card and signature.
    const replacement = {
      ...original,
      node_id: changed === 'node id' ? NEW : original.node_id,
      endpoint: changed === 'endpoint' ? '192.168.1.99:9735' : original.endpoint,
      link: INTRO + '-new-signature',
    };
    let next = original;
    const host = stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10000),
      introduction_read: () => next,
      introduction_open: () => replacement,
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', INTRO);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-door-card]')).not.toBeNull());
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    expect($<HTMLButtonElement>('[data-door-continue]')!.disabled).toBe(false);
    next = replacement;
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-door-card]')).not.toBeNull());
    expect($<HTMLInputElement>('[data-door-allow-local]')!.checked).toBe(false);
    $<HTMLButtonElement>('[data-door-continue]')!.click();
    expect(host.used('introduction_open')).toHaveLength(0);
    $<HTMLInputElement>('[data-door-allow-local]')!.click();
    $<HTMLButtonElement>('[data-door-continue]')!.click();
    await waitFor(() => expect(host.used('introduction_open')[0]?.args).toEqual({ text: replacement.link, allow_local: true }));
  });

  it('a card the host refuses never reaches Continue', async () => {
    const host = stubHost(open([]), {
      introduction_mine: () => { throw 'Your node cannot sign an introduction yet. Share your node id instead.'; },
      introduction_read: () => { throw 'The signature does not match this node’s key. Do not use this introduction.'; },
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    // Without a card the node id is still shareable.
    await waitFor(() => expect(text('[data-intro-unavailable]')).toContain('cannot sign an introduction'));
    expect(text('[data-new-track] code.address')).toBe(OWN);
    expect(text('[data-old-own-id]')).toContain('Send it to the person who will invite you.');
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    $<HTMLButtonElement>('[data-own-id-copy]')!.click();
    await waitFor(() => expect(text('[data-own-id-copied]')).toBe('Copied.'));
    expect(writeText).toHaveBeenCalledWith(OWN);
    writeText.mockRejectedValueOnce(new Error('denied'));
    $<HTMLButtonElement>('[data-own-id-copy]')!.click();
    await waitFor(() => expect(text('[data-own-id-copied]')).toBe('Could not copy. Select the id and copy it.'));
    // No clipboard API at all (and no copy fallback in this webview): still says so, never throws silently.
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    $<HTMLButtonElement>('[data-own-id-copy]')!.click();
    await waitFor(() => expect(text('[data-own-id-copied]')).toBe('Could not copy. Select the id and copy it.'));
    type('[data-intro-text]', 'bitsov://introduce#tampered');
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect(text('[data-door-error]')).toContain('signature does not match'));
    expect($('[data-door-card]')).toBeNull();
    expect(host.used('introduction_open')).toHaveLength(0);
  });

  // K1 slice 2: starter bitcoin. The node holds every cap; these check what
  // the owner and the newcomer see, and that nothing moves without the code.
  const openSpend = { state: 'open' as const, basis: 'node_grant' as const, open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 };
  const sponsorOn = () => ({ enabled: true, gift_msat: 20_000_000, fee_msat: 100_000, purse_msat: 100_000_000, purse_used_msat: 0, kits_per_day: 2, kits_today: 0 });
  const OFFER_LINK = `${INTRO}.OFFER`;
  const candidate = { intro_id: 'ab'.repeat(16), newcomer: STRANGER, payment_hash: 'cd'.repeat(32), gift_msat: 20_000_000, fee_max_msat: 100_000, code: '482913', expires_at: Math.floor(Date.now() / 1000) + 500 };

  it('the sponsor prepares an owner command with the frozen tuple and waits for funding without approving', async () => {
    let funded = false;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: funded ? [kit('funded')] : [] }),
      sponsor_owner_approval: () => ({ owner_command: 'owner command for the frozen gift' }),
      sponsor_offer: () => ({ ...card(OWN, 'public', 10_000), starter: { gift_msat: 20_000_000, expires_at: Math.floor(Date.now() / 1000) + 600 }, offer_link: OFFER_LINK }),
      sponsor_candidate: () => candidate,
      sponsor_approve: (args) => ({ intro_id: args!.intro_id, state: 'funded', paid_msat: 20_000_000, fee_paid_msat: 0, payment_hash: 'cd'.repeat(32) }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-include]')).not.toBeNull());
    expect(text('[data-starter-purse]')).toContain('0 sats of 100\u202f000 sats');
    $<HTMLButtonElement>('[data-starter-include]')!.click();
    await waitFor(() => expect($('[data-starter-offered]')).not.toBeNull());
    expect(text('[data-starter-offered]')).toContain('up to 20\u202f000 sats');
    expect(text('[data-intro-link]')).toBe(OFFER_LINK);
    expect(host.used('sponsor_approve')).toHaveLength(0);

    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($(`[data-starter-candidate="${STRANGER}"]`)).not.toBeNull());
    expect(host.used('sponsor_candidate')[0].args).toEqual({ request: 'bitsov://sponsor-request#REQ' });
    expect(text('[data-starter-candidate]')).toContain('Lightning gift: 20\u202f000 sats. Network fee: at most 100 sats.');
    // The code is typed from their screen, not taken from ours.
    expect(text('[data-starter-candidate]')).not.toContain('482913');
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    type('[data-starter-their-code]', '48-29 13');
    await waitFor(() => expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(false));
    expect(text('[data-starter-approve]')).toBe('Sponsor up to 20\u202f100 sats');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect($('[data-starter-owner-command]')).not.toBeNull());
    expect($<HTMLTextAreaElement>('[data-starter-owner-command]')!.value).toBe('owner command for the frozen gift');
    expect(host.used('sponsor_owner_approval')[0].args).toEqual({ candidate, code: '482913' });
    expect(host.used('sponsor_approve')).toHaveLength(0);
    expect($('[data-starter-gift="funded"]')).toBeNull();
    funded = true;
    await waitFor(() => expect($('[data-starter-gift="funded"]')).not.toBeNull(), { timeout: 4500 });
    expect($('[data-starter-owner-command]')).toBeNull();
    expect(text('[data-starter-gift]')).toContain('It is theirs now');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('with the spend window closed, including starter bitcoin asks for approval first', async () => {
    const host = stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: sponsorOn,
      spend_request: () => ({ state: 'pending', basis: null, open_until_ms: null, pending: { op_id: 'ab12', expires_at_ms: Date.now() + 600_000, owner_action: 'konsensus grant --op ab12' }, window_ms: 600_000 }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-include]')).not.toBeNull());
    $<HTMLButtonElement>('[data-starter-include]')!.click();
    await waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('sponsor_offer')).toHaveLength(0);
  });

  const kit = (state: string) => ({ intro_id: candidate.intro_id, gift_msat: candidate.gift_msat, fee_msat: candidate.fee_max_msat,
    candidate: { newcomer: candidate.newcomer, payment_hash: candidate.payment_hash, code: candidate.code }, state, paid_msat: state === 'funded' ? candidate.gift_msat : 0, fee_paid_msat: 0 });

  it('an unknown outcome stays pending until read-authorized reconciliation reports funded', async () => {
    let reconciled = false;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => ({ owner_command: 'owner command' }),
      sponsor_status: () => ({ ...sponsorOn(), kits: [kit(reconciled ? 'funded' : 'unknown')] }),
      sponsor_reconcile: () => { reconciled = true; },
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    await waitFor(() => expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect(text('[data-starter-gift="unknown"]')).toContain('do not send again'));
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    await waitFor(() => expect($('[data-starter-gift="funded"]')).not.toBeNull(), { timeout: 4500 });
    expect(host.used('sponsor_reconcile')[0].args).toEqual({ intro_id: candidate.intro_id });
    expect(host.used('sponsor_approve')).toHaveLength(0);
  });


  it('409 owner approval required renders the owner step without requesting a spend window', async () => {
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: sponsorOn,
      sponsor_candidate: () => { throw { code: 'sponsor_owner_approval_required', message: 'sponsor_owner_approval_required' }; },
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect(text('[data-starter-owner-approval]')).toContain('Approve this gift at your node'));
    expect(host.used('sponsor_approve')).toHaveLength(0);
    expect(host.used('spend_request')).toHaveLength(0);
  });

  it.each(['late funded response', 'mismatched status'])('confirmed cancellation clears the review despite a %s', async (response) => {
    let resolveStatus!: (value: unknown) => void;
    let confirmCancel!: () => void;
    let waiting = false;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => waiting ? new Promise((resolve) => { resolveStatus = resolve; }) : sponsorOn(),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => { waiting = true; return { owner_command: 'owner command' }; },
      sponsor_cancel: () => new Promise<void>((resolve) => { confirmCancel = resolve; }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect(resolveStatus).toBeTypeOf('function'));
    $<HTMLButtonElement>('[data-starter-cancel]')!.click();
    await waitFor(() => expect(host.used('sponsor_cancel')).toHaveLength(1));
    expect.soft($('[data-starter-candidate]')).not.toBeNull();
    expect.soft($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    if (response === 'mismatched status') {
      resolveStatus({ ...sponsorOn(), kits: [{ ...kit('funded'), candidate: { ...kit('funded').candidate, payment_hash: 'ef'.repeat(32) } }] });
      await waitFor(() => expect(text('[data-starter-review-error]')).toContain('differs from the reviewed gift'));
    }
    confirmCancel();
    await waitFor(() => expect($('[data-starter-candidate]')).toBeNull());
    expect($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(false);
    resolveStatus({ ...sponsorOn(), kits: [kit('funded')] });
    await vi.advanceTimersByTimeAsync(30);
    expect($('[data-starter-owner-command]')).toBeNull();
    expect($('[data-starter-gift]')).toBeNull();
    expect(host.used('sponsor_approve')).toHaveLength(0);
  });

  it.each(['paying', 'unknown'])('review #50 adapted regression: disabled cancel preserves unresolved tracking while %s', async (state) => {
    let funded = false;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: [kit(funded ? 'funded' : state)] }),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => ({ owner_command: 'owner command' }),
      sponsor_reconcile: () => undefined,
      sponsor_cancel: () => { throw { code: 'node', message: 'sponsor_kit_dispatched: only an undispatched kit can be cancelled' }; },
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect(text(`[data-starter-gift="${state}"]`)).toContain('do not send again'));
    const cancelButton = $<HTMLButtonElement>('[data-starter-cancel]')!;
    expect(cancelButton.disabled).toBe(true);
    // An unresolved payment cannot be cancelled, so clicking must not request a
    // withdrawal or depend on a sponsor_kit_dispatched refusal from the host.
    cancelButton.click();
    expect(host.used('sponsor_cancel')).toHaveLength(0);
    expect(text('[data-starter-review-error]')).toBe('');
    expect(text(`[data-starter-gift="${state}"]`)).toContain('do not send again');
    expect($('[data-starter-candidate]')?.getAttribute('data-starter-candidate')).toBe(candidate.newcomer);
    expect($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    expect($<HTMLTextAreaElement>('[data-starter-request-text]')!.value).toBe('bitsov://sponsor-request#REQ');
    expect($<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.disabled).toBe(true);
    expect($<HTMLInputElement>('[data-starter-their-code]')!.disabled).toBe(true);
    expect($<HTMLInputElement>('[data-starter-their-code]')!.value).toBe('482913');
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    funded = true;
    await waitFor(() => expect($('[data-starter-gift="funded"]')).not.toBeNull(), { timeout: 4500 });
    expect(text('[data-starter-gift="funded"]')).toContain('It is theirs now');
    expect(host.used('sponsor_cancel')).toHaveLength(0);
    expect(host.used('sponsor_approve')).toHaveLength(0);
  });

  it.each(['sponsor_kit_dispatched', 'connection lost'])('keeps the review locked and resumes polling after cancel fails: %s', async (message) => {
    let state = 'candidate';
    let rejectCancel!: (error: unknown) => void;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: [kit(state)] }),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => ({ owner_command: 'owner command' }),
      sponsor_reconcile: () => undefined,
      sponsor_cancel: () => new Promise((_, reject) => { rejectCancel = reject; }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect($('[data-starter-owner-command]')).not.toBeNull());
    $<HTMLButtonElement>('[data-starter-cancel]')!.click();
    await waitFor(() => expect(rejectCancel).toBeTypeOf('function'));
    expect.soft($('[data-starter-candidate]')).not.toBeNull();
    expect.soft($('[data-starter-owner-command]')).not.toBeNull();
    expect.soft($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    expect.soft($<HTMLButtonElement>('[data-starter-cancel]')?.disabled).toBe(true);
    // The owner dispatches before the node processes cancellation.
    state = 'unknown';
    await waitFor(() => expect(text('[data-starter-gift="unknown"]')).toContain('do not send again'), { timeout: 4500 });
    rejectCancel({ code: 'node', message });
    await waitFor(() => expect(text('[data-starter-review-error]')).toContain(message));
    await waitFor(() => expect(text('[data-starter-gift="unknown"]')).toContain('do not send again'), { timeout: 4500 });
    expect($('[data-starter-candidate]')).not.toBeNull();
    expect($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    state = 'funded';
    await waitFor(() => expect($('[data-starter-gift="funded"]')).not.toBeNull(), { timeout: 4500 });
    expect(host.used('sponsor_cancel')).toHaveLength(1);
    expect(host.used('sponsor_approve')).toHaveLength(0);
  }, 12_000);

  it('starts tracking after cancellation fails before preparing the owner command', async () => {
    let state = 'candidate';
    let rejectCancel!: (error: unknown) => void;
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: [kit(state)] }),
      sponsor_candidate: () => candidate,
      sponsor_reconcile: () => undefined,
      sponsor_cancel: () => new Promise((_, reject) => { rejectCancel = reject; }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-cancel]')!.click();
    await waitFor(() => expect(rejectCancel).toBeTypeOf('function'));
    expect.soft($('[data-starter-candidate]')).not.toBeNull();
    expect.soft($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    expect.soft($<HTMLButtonElement>('[data-starter-cancel]')?.disabled).toBe(true);
    const message = 'connection lost';
    state = 'unknown';
    rejectCancel({ code: 'node', message });
    await waitFor(() => expect(text('[data-starter-review-error]')).toContain(message));
    await waitFor(() => expect(text('[data-starter-gift="unknown"]')).toContain('do not send again'), { timeout: 4500 });
    expect($('[data-starter-candidate]')).not.toBeNull();
    expect($<HTMLTextAreaElement>('[data-starter-request-text]')!.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    state = 'funded';
    await waitFor(() => expect($('[data-starter-gift="funded"]')).not.toBeNull(), { timeout: 4500 });
    expect(host.used('sponsor_cancel')).toHaveLength(1);
    expect(host.used('sponsor_approve')).toHaveLength(0);
  }, 12_000);

  it.each(['failed', 'cancelled', 'expired'])('shows the terminal %s kit outcome without offering another payment', async (state) => {
    const host = stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: [kit(state)] }),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => ({ owner_command: 'owner command' }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect(text(`[data-starter-gift="${state}"]`)).toContain('This kit is closed'));
    expect($('[data-starter-owner-command]')).toBeNull();
    expect($<HTMLButtonElement>('[data-starter-approve]')!.disabled).toBe(true);
    expect(host.used('sponsor_approve')).toHaveLength(0);
  });

  it('refuses a funded status for a different frozen payment hash', async () => {
    stubHost(open([]), {
      spend_status: () => openSpend,
      introduction_mine: () => card(OWN, 'public', 10_000),
      sponsor_status: () => ({ ...sponsorOn(), kits: [{ ...kit('funded'), candidate: { ...kit('funded').candidate, payment_hash: 'ef'.repeat(32) } }] }),
      sponsor_candidate: () => candidate,
      sponsor_owner_approval: () => ({ owner_command: 'owner command' }),
    });
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-starter-review]')).not.toBeNull());
    type('[data-starter-request-text]', 'bitsov://sponsor-request#REQ');
    $<HTMLButtonElement>('[data-starter-review] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-starter-their-code]')).not.toBeNull());
    type('[data-starter-their-code]', '482913');
    $<HTMLButtonElement>('[data-starter-approve]')!.click();
    await waitFor(() => expect(text('[data-starter-review-error]')).toContain('differs from the reviewed gift'));
    expect($('[data-starter-gift]')).toBeNull();
    expect($('[data-starter-owner-command]')).toBeNull();
  });

  it('the newcomer requests the starter bitcoin and sees it arrive; nothing else is paid', async () => {
    const host = stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
      introduction_read: () => ({ ...card(STRANGER, 'public', 3000), starter: { gift_msat: 20_000_000, expires_at: Math.floor(Date.now() / 1000) + 600 }, offer_link: OFFER_LINK }),
      sponsor_status: () => { throw 'Your node cannot run starter-bitcoin kits yet.'; },
      sponsor_request: () => ({ request: 'bitsov://sponsor-request#' + 'R'.repeat(200), code: '482913', sponsor: STRANGER, amount_msat: 20_000_000, payment_hash: 'ef'.repeat(32), expires_at: Math.floor(Date.now() / 1000) + 500 }),
      sponsor_request_status: (args) => ({ payment_hash: args!.payment_hash, state: 'received', amount_msat: 20_000_000 }),
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', OFFER_LINK);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-door-starter]')).not.toBeNull());
    expect(text('[data-door-starter]')).toContain('Starter bitcoin available after they approve: 20\u202f000 sats');
    expect(text('[data-door-starter]')).toContain('not a pass');
    expect(host.used('sponsor_request')).toHaveLength(0);
    // Not a sponsor: no review panel on this node.
    expect($('[data-starter-review]')).toBeNull();
    $<HTMLButtonElement>('[data-door-request-starter]')!.click();
    await waitFor(() => expect($('[data-starter-code]')).not.toBeNull());
    expect(host.used('sponsor_request')[0].args).toEqual({ text: OFFER_LINK });
    expect(text('[data-starter-code]')).toContain('482 913');
    expect($('[data-door-starter] svg.qr')?.getAttribute('aria-label')).toBe('Your starter-bitcoin request as a QR code');
    await waitFor(() => expect(text('[data-starter-status="received"]')).toContain('Received 20\u202f000 sats in your own node'));
    expect(host.used('sponsor_request_status')[0].args).toEqual({ payment_hash: 'ef'.repeat(32) });
    for (const cmd of ['message_send', 'introduction_open', 'sponsor_approve']) expect(host.used(cmd)).toHaveLength(0);
  });

  it('an expired card cannot continue', async () => {
    const host = stubHost(open([]), {
      introduction_mine: () => card(OWN, 'public', 10_000),
      introduction_read: () => ({ ...card(STRANGER, 'public', 3000), expires_at: Math.floor(Date.now() / 1000) - 1 }),
    });
    setShowLegacyIntroductionUi(true);
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    type('[data-intro-text]', INTRO);
    $<HTMLButtonElement>('[data-intro-open] button[type="submit"]')!.click();
    await waitFor(() => expect($('[data-door-expired]')).not.toBeNull());
    expect($('[data-door-continue]')).toBeNull();
    expect(host.used('introduction_open')).toHaveLength(0);
  });

  it('explains an exhausted budget and raises it in one tap, within the daily total', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 3000, spent_msat: 2000 }]));
    await openShell();
    type('[data-composer] textarea', 'one more');
    await waitFor(() => expect($('[data-budget-used="contact"]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect(text('[data-budget-used="contact"]')).toContain('2 sats of 3 sats in the last 24 hours');
    $<HTMLButtonElement>('[data-budget-raise]')!.click();
    await waitFor(() => expect(host.used('budget_set')).toHaveLength(1));
    expect(host.used('budget_set')[0].args).toEqual({ target: ROBIN, room: false, limit_msat: 6000 });
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a used-up daily total is a new approval, not a silent raise', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { spent_msat: 499_000 }));
    await openShell();
    type('[data-composer] textarea', 'hi');
    await waitFor(() => expect($('[data-budget-used="total"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-used="total"] [data-budget-raise-total]')!.click();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    expect(host.used('budget_approve')[0].args).toEqual({ ceiling_msat: 1_000_000, preset: 'careful' });
  });

  it.each(['en', 'da'] as const)('the used-up total offers an approval for a total and a window, not a daily amount (%s)', async (lang) => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { spent_msat: 499_000 }));
    await openShell(); setLanguagePref(lang);
    type('[data-composer] textarea', 'hi');
    await waitFor(() => expect($('[data-budget-used="total"] [data-budget-raise-total]')).not.toBeNull());
    const label = text('[data-budget-used="total"] [data-budget-raise-total]').replace(/\s+/g, ' ');
    expect(label).toBe(lang === 'en' ? 'Approve 1 000 sats in total, for up to 24 hours' : 'Godkend 1 000 sats i alt, i højst 24 timer');
    expect(label).not.toMatch(/a day|pr\. døgn|om dagen/);
  });

  it('a spending-limit row never carries a name the contact chose for themselves', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 4000 }, { target: ROOM, room: true, limit_msat: 100_000, spent_msat: 3000 }]));
    setPetname(ROBIN, null);
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($(`[data-budget-row="${ROBIN}"]`)).not.toBeNull());
    const row = text(`[data-budget-row="${ROBIN}"]`);
    expect(row).toContain('New contact');
    for (const word of ['Robin', 'named by themselves']) expect(row, word).not.toContain(word);
    // A room keeps its own name: it is the owner's.
    expect(text(`[data-budget-row="${ROOM}"]`)).toContain('Mexico build');
  });

  it('shows the running tally in the context panel and pauses everything in one tap', async () => {
    // Resume is deferred: nothing may be sent until it clears.
    let release!: () => void;
    let hostRef!: ReturnType<typeof stubHost>;
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 4000 }, { target: ROOM, room: true, limit_msat: 100_000, spent_msat: 3000 }], { armed_by_request: null }), {
      budget_resume: () => new Promise((resolve) => {
        release = () => {
          hostRef.state.spend = { ...armed, open_until_ms: Date.now() + 86_400_000 };
          hostRef.state.budget = open(hostRef.state.budget.rows, { armed_by_request: null });
          resolve({ ...hostRef.state.budget, request_id: null, granted_op: 'cd34' });
        };
      }),
    });
    hostRef = host;
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect(text('[data-tally-total]')).toBe('7 sats / 500 sats'));
    expect(text(`[data-budget-row="${ROBIN}"]`)).toContain('Robin');
    expect(text(`[data-budget-row="${ROBIN}"] [data-row-tally]`)).toBe('4 sats/ 50 sats');
    expect(text(`[data-budget-row="${ROOM}"]`)).toContain('Mexico build');
    expect(text('[data-autopay]')).toContain('Autopay open');

    $<HTMLButtonElement>('[data-panel="budget"] [data-pause-all]')!.click();
    await waitFor(() => expect(host.used('budget_pause')).toHaveLength(1));
    await waitFor(() => expect(text('[data-autopay]')).toContain('Paused'));
    type('[data-composer] textarea', 'while paused');
    await waitFor(() => expect($('[data-budget-paused]')).not.toBeNull());
    expect(text('[data-budget-paused]')).toContain('New app payments are blocked');
    // Resume is the plain flow: it resumes; the message waits in the box for Send.
    await waitFor(() => expect(text('[data-send]')).toBe('Resume payments'));
    expect($('[data-send]')!.getAttribute('title')).toBe('Resume payments');
    expect($('[data-send]')!.getAttribute('aria-label')).toBe('Resume payments');
    await submit();
    await waitFor(() => expect(host.used('budget_resume')).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
    release();
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    expect($('[data-sending]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('while paused');
    // Nor at any later read.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('lowers one contact’s budget from the panel', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    type('[data-budget-input]', '10');
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    await waitFor(() => expect(host.used('budget_set')[0]?.args).toEqual({ target: ROBIN, room: false, limit_msat: 10_000 }));
  });

  it('clears a rejected Danish budget draft before English can reinterpret it', async () => {
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 5000000, spent_msat: 0 }]));
    await openShell();
    setLanguagePref('da');
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    type('[data-budget-input]', '1.000');
    setLanguagePref('en');
    expect($<HTMLInputElement>('[data-budget-input]')!.value).toBe('');
    expect($('[data-panel="budget"] [data-amount-cleared]')).not.toBeNull();
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    expect(host.used('budget_set')).toHaveLength(0);
  });

  it.each(['en', 'da'] as const)('parses grouped budget edits exactly and explains invalid input in %s', async locale => {
    setLanguagePref(locale);
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 5000000, spent_msat: 0 }]));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    for (const invalid of ['', '1e3', '0x10', '1.2345', ...(locale === 'da' ? ['1.000', '1.250'] : [])]) {
      type('[data-budget-input]', invalid);
      $<HTMLButtonElement>('[data-budget-save]')!.click();
      expect(host.used('budget_set')).toHaveLength(0);
      expect(text('[data-panel="budget"]')).toContain(locale === 'da'
        ? (invalid === '1.000' || invalid === '1.250' ? 'Brug mellemrum: 1 000' : 'Indtast et beløb i sats eller 0 for at glemme.')
        : 'Enter a number of sats, or 0 to forget.');
    }
    type('[data-budget-input]', '1 000');
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    await waitFor(() => expect(host.used('budget_set')[0]?.args).toEqual({ target: ROBIN, room: false, limit_msat: 1000000 }));
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    type('[data-budget-input]', '0');
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    await waitFor(() => expect(host.used('budget_set')[1]?.args).toEqual({ target: ROBIN, room: false, limit_msat: 0 }));
  });

  it('refreshes a higher room fee quote and waits for another tap at the displayed all-in price', async () => {
    let fee = 5000;
    let sends = 0;
    const host = stubHost(open([{ target: ROOM, room: true, limit_msat: 50_000, spent_msat: 0 }]), {
      room_quote: () => ({ room_id: ROOM, members: [{ node_id: ROBIN, msat: 2000 + fee,
        max_routing_fee_msat: fee, advertised: true, connected: true }],
        total_msat: 2000 + fee, max_routing_fee_msat: fee, unreachable: [], estimate: false }),
      message_send: (args) => {
        sends += 1;
        if (sends === 1) {
          fee = 7500;
          throw { code: 'price_cap_exceeded', message: 'The all-in price changed. Review the new quote.' };
        }
        return { message_id: 'room-sent', recipient: ROOM, is_room: true, delivered: true,
          amount_msat: 2000, max_routing_fee_msat: 7500, total_msat: 9500, sent_at_ms: Date.now() };
      },
    });
    await openShell();
    $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('7000'));
    type('[data-composer] textarea', 'room draft');
    await submit();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('9500'));
    expect(text('[data-cost]')).toContain('about 8 sats');
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 7000, max_recipient_msat: { [ROBIN]: 7000 } });
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('room draft');
    expect(text('[data-send-price]')).toContain('about 10 sats');
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    expect(host.used('message_send')[1].args).toMatchObject({ max_msat: 9500, max_recipient_msat: { [ROBIN]: 9500 } });
  });

  it('a known contact the node will not re-admit from the budget brings the door card back once', async () => {
    let sends = 0;
    const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      first_contact_quote: (args) => ({
        recipient: args!.peer, admission_msat: 2000, message_msat: 2000, total_msat: 4000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
      message_send: (args) => {
        sends += 1;
        if (sends === 1) {
          throw { code: 'grant_readmission', message: 'This contact reconnected and asks to be admitted again. Your node’s budget does not cover them yet, so it needs your OK once. Nothing was sent.' };
        }
        return { message_id: 'sent-2', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
    });
    await openShell();
    type('[data-composer] textarea', 'back again');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    await submit();
    await waitFor(() => expect(text('[data-composer-note]')).toContain('admitted again'));
    // Robin's own quote, on the door card, with her budget as it stands.
    await waitFor(() => expect($('[data-readmit]')?.getAttribute('data-door-quote')).toBe('4000'));
    expect(text('[data-readmit]')).toContain('reconnected and asks to be admitted again');
    expect(text('[data-first-contact]')).toContain('Admit Robin again');
    // Admitted again at the budget they already have; no picker.
    expect($('[data-first-default]')?.getAttribute('data-first-default')).toBe('50000');
    expect($('[data-first-budget]')).toBeNull();
    // Robin has a budget row already: Change opens the Budget tab at Robin's own row.
    $<HTMLButtonElement>('[data-first-budget-change]')!.click();
    await waitFor(() => expect($(`[data-budget-row="${ROBIN}"] [data-budget-edit]`)).not.toBeNull());
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('back again');
    await submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    expect(host.used('message_send')[1].args).toMatchObject({ recipient: ROBIN, max_msat: 4000, first_contact_msat: 50_000 });
    // Once admitted, the card goes: the next reconnect is paid from her budget.
    await waitFor(() => expect($('[data-first-contact]')).toBeNull());
  });

  it('a budget refusal from the host is explained in the composer, not recorded as a failed send', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
      message_send: () => Promise.reject({ code: 'budget_exhausted', message: 'You have used 50 of 50 sats for this contact in the last 24 hours.' }),
    });
    await openShell();
    type('[data-composer] textarea', 'race');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    await submit();
    await waitFor(() => expect(text('[data-composer-note]')).toContain('used 50 of 50 sats'));
    expect($('[data-artifact="failed"]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('race');
  });

  it('a node grant refusal (G1) is a composer note, and an ended grant re-reads the approval', async () => {
    for (const [code, message] of [
      ['grant_exhausted', 'Your node’s spend budget has 1 sats left, less than this costs. Nothing was sent.'],
      ['grant_ended', 'Your node’s spend budget has ended (expired or revoked). Nothing was sent.'],
    ]) {
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
        message_send: () => Promise.reject({ code, message }),
      });
      await openShell();
      type('[data-composer] textarea', 'race');
      await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
      const spendReads = host.used('spend_status').length;
      await submit();
      await waitFor(() => expect(text('[data-composer-note]')).toContain('Nothing was sent'));
      expect($('[data-artifact="failed"]')).toBeNull();
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('race');
      if (code === 'grant_ended') await waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(spendReads));
      dispose?.();
      dispose = undefined;
      mount.remove();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('shows what the node grant still allows in the budget panel', async () => {
    const until = Date.now() + 30 * 60_000;
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { expires_at_ms: until, budget_msat: 400_000, remaining_msat: 396_000, per_call_max_msat: 50_000 },
    }));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-node-grant]')).not.toBeNull());
    expect(text('[data-node-grant]')).toBe('Your finite node grant allows 396 sats of 400 sats more, at most 50 sats per payment, for 30 min.');
  });

  it.each([
    ['en', 'Your finite node grant allows 500 sats of 500 sats more, at most 6 sats per message payment, 50 sats per call payment, for 30 min.'],
    ['da', 'pr. beskedbetaling, 50 sats pr. opkaldsbetaling, i'],
  ] as const)('shows the message cap and the call limit when the message cap is lower (%s)', async (lang, line) => {
    const until = Date.now() + 30 * 60_000;
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { expires_at_ms: until, budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 50_000, message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 50_000 },
    }));
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-node-grant]')).not.toBeNull());
    expect(text('[data-node-grant]')).toContain(line);
    setLanguagePref('en');
  });

  it('keeps the plain line for a relation grant, whose envelopes bound each contact', async () => {
    const until = Date.now() + 30 * 60_000;
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { expires_at_ms: until, budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 50_000, message_per_payment_max_msat: 6_000, call_per_payment_max_msat: null, envelopes: { [ROBIN]: until } },
    }));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-node-grant]')).not.toBeNull());
    expect(text('[data-node-grant]')).toBe('Your finite node grant allows 500 sats of 500 sats more, at most 50 sats per payment, for 30 min.');
  });

  it('keeps the plain per-payment line when the message cap equals the call limit', async () => {
    const until = Date.now() + 30 * 60_000;
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
      node_grant: { expires_at_ms: until, budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 6_000, message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 6_000 },
    }));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-node-grant]')).not.toBeNull());
    expect(text('[data-node-grant]')).toBe('Your finite node grant allows 500 sats of 500 sats more, at most 6 sats per payment, for 30 min.');
  });

  it('labels invoice/keysend tally rows without offering contact-budget edits', async () => {
    stubHost(open([
      { target: 'app:invoice-payments', room: false, limit_msat: null, spent_msat: 1000 },
      { target: 'app:keysend-payments', room: false, limit_msat: null, spent_msat: 2000 },
    ], { spent_msat: 3000 }));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    expect(text('[data-budget-row="app:invoice-payments"]')).toContain('Invoice payments');
    expect(text('[data-budget-row="app:keysend-payments"]')).toContain('Keysend payments');
    expect($('[data-panel="budget"] [data-budget-edit]')).toBeNull();
  });

  it('explains a manual message refusal while automatic approval is off', async () => {
    const host = stubHost(budgetView(), {
      message_send: () => Promise.reject({ code: 'ceiling_exhausted', message: 'Your app daily limit is used up. Nothing was sent.' }),
    });
    host.state.spend = { state: 'open', basis: 'app_lock', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 };
    await openShell();
    type('[data-composer] textarea', 'keep this manual draft');
    await submit();
    await waitFor(() => expect(text('[data-composer-note]')).toContain('Your app daily limit is used up.'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('keep this manual draft');
    expect($('[data-artifact="failed"]')).toBeNull();
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('files and payments still use the ten-minute window', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
    expect($('[data-budget]')).toBeNull();
  });
  describe('the app can still pay X of Y today', () => {
    const NOW = Date.now();
    const grant = (extra: Partial<NonNullable<BudgetView['node_grant']>> = {}): BudgetView['node_grant'] =>
      ({ budget_msat: 50_000, remaining_msat: 20_000, per_call_max_msat: 50_000, expires_at_ms: NOW + DAY, envelopes: null, ...extra });
    const breakers = (extra: Record<string, unknown> = {}) => ({
      limits: { max_payments_per_minute: 10, max_payments_per_hour: 100, max_consecutive_failures: 3, max_msat_per_10_minutes: 100_000 },
      payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: 0, consecutive_failures: 0, unresolved_payments: 0, paused: false, ...extra,
    });

    it('counts what the host counts: the ceiling minus accounted, reservations and unknown fees included', () => {
      // 1 sat proven, 6 sats reserved: the host counts 7 (spent_total), so 493 are left, not 499.
      expect(appRoomLeft(open([], { spent_msat: 1000, unsettled_msat: 6000, accounted_msat: 7000 }), NOW)).toEqual({ kind: 'left', leftMsat: 493_000, ceilingMsat: 500_000, asks: false });
      // An open window with a lower ceiling narrows it, as the host's plan does.
      const narrow = open([], { accounted_msat: 7000, autopay: { state: 'open', open_until_ms: NOW + DAY, ceiling_msat: 100_000, basis: 'node_grant' } });
      expect(appRoomLeft(narrow, NOW)).toMatchObject({ leftMsat: 93_000, ceilingMsat: 100_000 });
      // A live node grant with less left caps it again.
      expect(appRoomLeft(open([], { accounted_msat: 0, node_grant: grant() }), NOW)).toMatchObject({ kind: 'left', leftMsat: 20_000 });
      // Used up, or over after a fee: 0, never negative.
      expect(appRoomLeft(open([], { accounted_msat: 600_000 }), NOW)).toMatchObject({ leftMsat: 0 });
      expect(appRoomLeft(null, NOW)).toBeNull();
    });

    it('gives no figure when every send would be refused, and says why', () => {
      expect(appRoomLeft(budgetView({ paused: true }), NOW)).toEqual({ kind: 'blocked', why: 'paused' });
      // The host's plan refuses with budget_ledger_full.
      expect(appRoomLeft(open([], { ledger_full: true }), NOW)).toEqual({ kind: 'blocked', why: 'ledger_full' });
      // The grant's 20 sats left do not count once it has ended: expiry is absolute.
      expect(appRoomLeft(open([], { node_grant: grant({ expires_at_ms: NOW }) }), NOW)).toEqual({ kind: 'blocked', why: 'grant_ended' });
      // Each tripped breaker the node refuses on.
      for (const tripped of [{ paused: true }, { consecutive_failures: 3 }, { payments_last_minute: 10 }, { payments_last_hour: 100 }, { reserved_msat_last_10_minutes: 100_000 }]) {
        expect(appRoomLeft(open([], { node_grant: grant({ breakers: breakers(tripped) } as never) }), NOW), JSON.stringify(tripped)).toEqual({ kind: 'blocked', why: 'breaker' });
      }
      // As the node counts it: unknown outcomes use a failure slot (3 failures + 2 unresolved of 5).
      expect(appRoomLeft(open([], { node_grant: grant({ breakers: { ...breakers({ consecutive_failures: 2, unresolved_payments: 1 }), limits: { ...breakers().limits, max_consecutive_failures: 3 } } } as never) }), NOW)).toEqual({ kind: 'blocked', why: 'breaker' });
      expect(appRoomLeft(open([], { node_grant: grant({ breakers: { ...breakers({ consecutive_failures: 3, unresolved_payments: 2 }), limits: { ...breakers().limits, max_consecutive_failures: 5 } } } as never) }), NOW)).toEqual({ kind: 'blocked', why: 'breaker' });
      // The node rejects any limit of 0 (BreakerLimits::valid): never unlimited.
      for (const zero of ['max_payments_per_minute', 'max_payments_per_hour', 'max_consecutive_failures', 'max_msat_per_10_minutes']) {
        expect(appRoomLeft(open([], { node_grant: grant({ breakers: { ...breakers(), limits: { ...breakers().limits, [zero]: 0 } } } as never) }), NOW), zero).toEqual({ kind: 'blocked', why: 'breaker' });
      }
      // Ten-minute room below the smallest payment (1 sat): no payment fits.
      expect(appRoomLeft(open([], { node_grant: grant({ breakers: breakers({ reserved_msat_last_10_minutes: 99_001 }) } as never) }), NOW)).toEqual({ kind: 'blocked', why: 'breaker' });
      expect(appRoomLeft(open([], { node_grant: grant({ breakers: breakers({ reserved_msat_last_10_minutes: 99_000 }) } as never) }), NOW)).toMatchObject({ kind: 'left' });
      // Breakers below their limits leave the figure.
      expect(appRoomLeft(open([], { node_grant: grant({ breakers: breakers({ payments_last_minute: 9, consecutive_failures: 1, unresolved_payments: 1 }) } as never) }), NOW)).toMatchObject({ kind: 'left', leftMsat: 20_000 });
    });

    it('without an open approval, the figure says each payment asks for your OK', () => {
      expect(appRoomLeft(budgetView(), NOW)).toEqual({ kind: 'left', leftMsat: 500_000, ceilingMsat: 500_000, asks: true });
    });

    it('is the first line of the budget panel, a total, rounded down', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 1000, unsettled_msat: 6500, accounted_msat: 7500, fee_unknown: false }],
        { spent_msat: 1000, unsettled_msat: 6500, accounted_msat: 7500 }));
      await openShell();
      $<HTMLButtonElement>('[data-tab="budget"]')!.click();
      // 492.5 sats left shows as about 492, rounded down: never more room than the host allows.
      await waitFor(() => expect(text('[data-left-today]')).toBe('The app can still pay up to about 492 sats in total today, of its 500 sats limit (rolling 24 hours).'));
      expect($('[data-left-today]')!.getAttribute('data-left-today')).toBe('492500');
    });

    it('a node grant that ends while the panel is open drops the figure on the panel clock, with no new budget read', async () => {
      const ends = Date.now() + 30_000;
      const view = open([], { accounted_msat: 0, node_grant: { budget_msat: 50_000, remaining_msat: 20_000, per_call_max_msat: 50_000, expires_at_ms: ends, envelopes: null } });
      let frozen = false;
      // Once the figure shows, the host never answers another budget read: only the clock can change it.
      stubHost(view, { budget_status: () => (frozen ? new Promise(() => {}) : view) });
      await openShell();
      $<HTMLButtonElement>('[data-tab="budget"]')!.click();
      await waitFor(() => expect($('[data-left-today]')!.getAttribute('data-left-today')).toBe('20000'));
      frozen = true;
      await vi.advanceTimersByTimeAsync(40_000);
      expect($('[data-left-today]')!.getAttribute('data-left-today')).toBe('grant_ended');
      expect(text('[data-left-today]')).not.toMatch(/\d/);
    });

    it.each([
      ['paused', budgetView({ paused: true }), 'The app pays nothing now: payments are paused.'],
      ['ledger_full', open([], { ledger_full: true }), 'The app pays nothing now: too many sends have no result yet. Check the pending results first.'],
    ] as const)('%s: words, no figure', async (why, view, words) => {
      stubHost(view as BudgetView);
      await openShell();
      $<HTMLButtonElement>('[data-tab="budget"]')!.click();
      await waitFor(() => expect(text('[data-left-today]')).toBe(words));
      expect($('[data-left-today]')!.getAttribute('data-left-today')).toBe(why);
      expect(text('[data-left-today]')).not.toMatch(/\d/);
    });
  });

  it('shows paid amounts and reservations separately without freeing reserved budget', async () => {
    const row = { target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 1000,
      unsettled_msat: 6000, accounted_msat: 7000, fee_unknown: false };
    const budget = open([row], { spent_msat: 1000, unsettled_msat: 6000, accounted_msat: 7000 });
    stubHost(budget);
    await openShell();
    type('[data-composer] textarea', 'next');
    await waitFor(() => expect(text('[data-budget-line]')).toContain('1 sat of 50 sats'));
    expect(text('[data-budget-line]')).toContain('6 sats reserved');
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    expect(text('[data-tally-total]')).toBe('1 sat / 500 sats');
    expect(text('[data-unsettled]')).toContain('6 sats reserved');
    expect(text(`[data-budget-row="${ROBIN}"]`)).toContain('6 sats reserved');
    expect(budgetStand(budget, ROBIN, false, 44_000).kind).toBe('contact_used');
  });
  it('labels a settled legacy network fee not reported while counting only proven principal', async () => {
    stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 1000,
      accounted_msat: 6000, fee_unknown: true }], { spent_msat: 1000, accounted_msat: 6000, fee_unknown: true }));
    await openShell();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    expect(text('[data-tally-total]')).toBe('1 sat / 500 sats');
    expect(text('[data-fee-unknown]')).toContain('network fee amount unknown');
    expect(text(`[data-budget-row="${ROBIN}"]`)).toContain('network fee amount unknown');
  });

  // ---- "Allow payments" / "Resume payments" as approve & send, bound to armed_by_request ----
  const ROWS = [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }];
  const OFF = { state: 'off' as const, open_until_ms: null, ceiling_msat: null, basis: null };
  /** Autopay armed by node request `by` (a host with the armed_by_request field). */
  const armedBy = (by: string | null, extra: Partial<BudgetView> = {}) => ({ ...open(ROWS), armed_by_request: by, ...extra });
  /** A host naming armed_by_request whose preset/resume press makes node request op-R, waiting for the owner. */
  function allowHost(kind: 'preset' | 'resume', overrides: Record<string, Reply> = {}, start?: BudgetView) {
    let hostRef!: ReturnType<typeof stubHost>;
    const begin = start ?? (kind === 'preset' ? budgetView({ rows: ROWS, armed_by_request: null }) : { ...open(ROWS), paused: true, autopay: OFF, armed_by_request: null });
    const cmd = kind === 'preset' ? 'budget_approve' : 'budget_resume';
    const host = stubHost(begin, {
      [cmd]: () => {
        hostRef.state.budget = { ...hostRef.state.budget, paused: false, waiting_for_owner: true, autopay: OFF, armed_by_request: null };
        return { ...hostRef.state.budget, request_id: 'op-R', granted_op: null };
      },
      ...overrides,
    });
    hostRef = host;
    return host;
  }
  async function pressAllow(kind: 'preset' | 'resume', words = 'gm Robin') {
    type('[data-composer] textarea', words);
    await waitFor(() => expect(text('[data-send]')).toBe(kind === 'preset' ? 'Send' : 'Resume payments'), { timeout: 8000 });
    await submit();
    await waitFor(() => expect($('[data-sending="waiting"]')).not.toBeNull());
    expect(text('[data-sending="waiting"] [data-sending-cap]')).toMatch(/^Sends when allowed/);
  }
  const reads = (host: ReturnType<typeof stubHost>) => host.used('budget_status').length;
  /** Wait for at least one budget read after this point. */
  const nextRead = async (host: ReturnType<typeof stubHost>) => {
    const n = reads(host);
    await waitFor(() => expect(reads(host)).toBeGreaterThan(n), { timeout: 6000 });
    await vi.advanceTimersByTimeAsync(100);
  };
  const sentTexts = (host: ReturnType<typeof stubHost>) => host.used('message_send').map((c) => c.args!.plaintext);
  const unsentReason = () => text('[data-unsent] [data-unsent-reason]');

  it.each(['preset', 'resume'] as const)('budget approve & send (%s): the message goes once, when its own request arms payments', async (kind) => {
    const host = allowHost(kind);
    await openShell();
    await pressAllow(kind);
    await waitFor(() => expect(host.used(kind === 'preset' ? 'budget_approve' : 'budget_resume')).toHaveLength(1));
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
    host.state.budget = armedBy('op-R');
    await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 8000 });
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['gm Robin']);
    expect($('[data-unsent]')).toBeNull();
  }, 25_000);

  it('budget approve & send: a narrowing after its request was seen keeps armed_by_request, and it still sends exactly once', async () => {
    const host = allowHost('preset');
    await openShell();
    await pressAllow('preset');
    // Seen armed by op-R while the owner still has a request out: the stand waits.
    host.state.budget = armedBy('op-R', { waiting_for_owner: true });
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
    // Narrowed (a lower ceiling): the same approval stays, armed by op-R.
    host.state.budget = armedBy('op-R', { ceiling_msat: 400_000, autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 400_000, basis: 'node_grant' } });
    await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 8000 });
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['gm Robin']);
  }, 25_000);

  /** The box already holds a grant: the approval opens the budget in its own answer, with no node request. */
  const immediate = (answer: () => BudgetView, start?: BudgetView) => {
    let hostRef!: ReturnType<typeof stubHost>;
    const host = allowHost('preset', { budget_approve: () => { hostRef.state.budget = answer(); return { ...hostRef.state.budget, request_id: null, granted_op: 'cd34' }; } }, start);
    hostRef = host;
    return host;
  };
  const pressWords = async () => {
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    await submit();
  };

  it('budget approve & send: an approval that opens the budget in its own answer sends that message once, with no second press', async () => {
    const view = armedBy(null);
    const host = immediate(() => view);
    await openShell();
    await pressWords();
    await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 8000 });
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['gm Robin']);
    expect($('[data-unsent]')).toBeNull();
  }, 20_000);

  it.each([
    ['another budget was armed since (a later end)', () => ({ ...armedBy(null), autopay: { ...armedBy(null).autopay, open_until_ms: Date.now() + 2 * DAY } })],
    ['another budget was armed since (an earlier end)', () => ({ ...armedBy(null), autopay: { ...armedBy(null).autopay, open_until_ms: Date.now() + DAY / 2 } })],
    ['a node request armed it since', () => armedBy('op-Z')],
    ['payments were paused since', () => ({ ...armedBy(null), paused: true, autopay: OFF })],
  ])('budget approve & send: opened in its own answer, but %s before a fresh read → nothing sent', async (_name, later) => {
    let approved = false;
    const host = immediate(() => { approved = true; return armedBy(null); });
    const status = host.state;
    await openShell();
    let view = status.budget;
    // The first read after the approval already shows something else.
    let shown = false;
    Object.defineProperty(status, 'budget', { configurable: true, get: () => (approved && shown ? later() : view), set: (v) => { view = v; if (approved) queueMicrotask(() => { shown = true; }); } });
    await pressWords();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    await nextRead(host); await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  // Its own answer opened the budget: no request is waited for, so the first fresh read that does not show it ends it.
  it.each([
    ['closed', () => budgetView({ rows: ROWS, armed_by_request: null }), 'The approval was cancelled or lapsed before it went through.'],
    ['closed, and the box waits for its owner about something else', () => budgetView({ rows: ROWS, armed_by_request: null, waiting_for_owner: true }), 'The approval was cancelled or lapsed before it went through.'],
  ])('budget approve & send: opened in its own answer, then %s on the next read: ended at once, and the same budget back later sends nothing', async (_name, gone, why) => {
    const opened = armedBy(null);
    let approved = false;
    let back = false;
    const host = immediate(() => { approved = true; return opened; });
    const later = () => (back ? opened : gone());
    let kept = host.state.budget;
    Object.defineProperty(host.state, 'budget', { configurable: true, get: () => kept, set: (v) => { kept = v; if (approved) queueMicrotask(() => Object.defineProperty(host.state, 'budget', { configurable: true, get: later, set: () => {} })); } });
    await openShell();
    await pressWords();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    await waitFor(() => expect(unsentReason()).toContain(why), { timeout: 8000 });
    back = true;
    await nextRead(host); await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  it('budget approve & send: opened in its own answer, but no fresh read for over a minute → ended, and it never goes later by itself', async () => {
    const opened = armedBy(null);
    let blind = false;
    const host = immediate(() => { blind = true; return opened; });
    const invoke = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const real = invoke.invoke;
    invoke.invoke = (cmd, args) => (cmd === 'budget_status' && blind ? Promise.reject(new Error('no answer')) : real(cmd, args));
    await openShell();
    await pressWords();
    await waitFor(() => expect(host.used('budget_approve')).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(65_000);
    expect(unsentReason()).toContain('It could not be sent after the approval.');
    blind = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.used('message_send')).toHaveLength(0);
  }, 25_000);

  it('budget approve & send: an approval whose answer names no request and opens nothing is the plain flow', async () => {
    const host = immediate(() => budgetView({ rows: ROWS, armed_by_request: null }));
    await openShell();
    await pressWords();
    await waitFor(() => expect(text('[data-composer-note]')).toBe('Approved. Press Send to send it.'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    expect($('[data-sending]')).toBeNull();
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  it.each([
    ['another request replaces it at the node', (host: ReturnType<typeof stubHost>) => { host.state.spend = { ...locked, state: 'pending', pending: { op_id: 'op-X', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op op-X', owner_can_grant: true } }; }],
    ['payments are armed some other way (another request)', (host: ReturnType<typeof stubHost>) => { host.state.budget = armedBy('op-Z'); }],
    ['payments are armed some other way (an immediate or local arm)', (host: ReturnType<typeof stubHost>) => { host.state.budget = armedBy(null); }],
    ['payments are paused while it waits', (host: ReturnType<typeof stubHost>) => { host.state.budget = { ...host.state.budget, paused: true, waiting_for_owner: false }; }],
  ])('budget approve & send: %s → lapsed, nothing sent', async (_name, change) => {
    const host = allowHost('preset');
    await openShell();
    await pressAllow('preset');
    await nextRead(host);
    change(host);
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'), { timeout: 8000 });
    host.state.budget = armedBy('op-R');
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 25_000);

  it('budget approve & send: its request cancelled after it was seen waiting → lapsed, and a later arm by it never sends', async () => {
    const host = allowHost('preset');
    await openShell();
    await pressAllow('preset');
    await nextRead(host);
    host.state.budget = { ...host.state.budget, waiting_for_owner: false, autopay: OFF };
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'), { timeout: 8000 });
    host.state.budget = armedBy('op-R');
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 25_000);

  it('budget approve & send: allowed, but no budget for this contact yet → nothing is sent, and the words are kept with the reason', async () => {
    const host = allowHost('preset', {}, budgetView({ rows: [], armed_by_request: null }));
    await openShell();
    await pressAllow('preset');
    host.state.budget = { ...armedBy('op-R'), rows: [] };
    // The invariant, not the order of two safe outcomes: the wait ends, nothing goes, and the words are
    // kept either back in the box with the first-contact note, or in an Unsent card saying why nothing was sent.
    const box = () => $<HTMLTextAreaElement>('[data-composer] textarea')!.value;
    const backInBox = () => box() === 'gm Robin' && text('[data-composer-note]') === 'This first contact needs its own approval. Press Send to ask for it.';
    const keptUnsent = () => [...mount.querySelectorAll('[data-unsent]')].some((card) =>
      card.textContent!.includes('gm Robin') &&
      /The amount changed while it waited for approval\.|This first contact needs its own approval/.test(card.querySelector('[data-unsent-reason]')?.textContent ?? ''));
    await waitFor(() => expect(backInBox() || keptUnsent()).toBe(true), { timeout: 8000 });
    expect($('[data-sending]')).toBeNull();
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
    expect($('[data-sending]')).toBeNull();
    expect(backInBox() || keptUnsent()).toBe(true);
  }, 25_000);

  // ---- a contact this box already holds a session with, on an app whose budget book is new ----
  // Real figures: 1 sat for the message and at most 5 sats of routing, under the box's 6 sats per message.
  // Their door quote (entry fee, message, two routing ceilings) says 12.
  describe('a contact the box already knows, with no line in this app yet', () => {
    const GRANT = { budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 700_000, message_per_payment_max_msat: 6000, expires_at_ms: Date.now() + DAY } as NodeGrantSummary;
    const knownPeers = (session: boolean) => () => [
      { node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null, session },
      { node_id: NEW, addr: null, label: 'Nadia', connected: true, fingerprint: null, session: false },
    ];
    const price = (peer_msat: number | null = 1000) => ({ kind: 0, own_msat: 1000, peer_msat, peer_age_secs: peer_msat === null ? null : 30, max_routing_fee_msat: 5000, peer_stale: false });
    const wrote = () => [{ id: 'm1', kind: 0, sender: OWN, recipient: ROBIN, timestamp: Date.now() - 60_000, plaintext: 'hi', payment_amount_msat: 1000 }];
    const knownHost = (overrides: Record<string, Reply> = {}, start = budgetView({ rows: [], armed_by_request: null })) => allowHost('preset', {
      peers_list: knownPeers(true),
      price_quote: () => price(),
      first_contact_quote: (args) => ({ recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 10_000, total_msat: 12_000, expires_at: Math.floor(Date.now() / 1000) + 600 }),
      ...overrides,
    }, start);
    const allowed = () => ({ ...armedBy('op-R'), rows: [], node_grant: GRANT });
    const cost = () => $('[data-cost-msat]')?.getAttribute('data-cost-msat');
    const DROPPED = 'The amount changed while it waited for approval.';

    it.each([
      ['written to before, from another device', wrote],
      ['an accepted invite, never written to', () => []],
    ])('%s: the plain price in the sheet, over Send and in the cap; one press, one send; they get their line', async (_name, messages) => {
      const host = knownHost({ messages_list: messages });
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      expect(cost()).toBe('6000');
      sendOnly();
      await waitFor(() => expect($('[data-first-spend-sheet]')).not.toBeNull());
      expect(text('[data-first-spend-cost]')).toContain('6 sats');
      expect(text('[data-first-spend-cost]')).not.toContain('12');
      $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
      await waitFor(() => expect($('[data-sending="waiting"]')).not.toBeNull());
      await nextRead(host);
      host.state.budget = allowed();
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 8000 });
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
      expect(host.used('message_send')[0].args!.first_contact_msat).toBeGreaterThanOrEqual(6000);
      expect(host.state.budget.rows.map((r) => r.target)).toEqual([ROBIN]);
      await nextRead(host);
      expect(cost()).toBe('6000');
      expect(sentTexts(host)).toEqual(['gm Robin']);
      // No door is priced and no contact approval is asked for: the box admitted them long ago.
      expect(host.used('first_contact_quote')).toHaveLength(0);
      expect(host.used('first_contact_request')).toHaveLength(0);
      expect($('[data-unsent]')).toBeNull();
    }, 25_000);

    it('the budget already open (this Mac with its own box, once the week is approved): one press, one send at the plain price', async () => {
      const host = knownHost({ messages_list: () => [] }, allowed());
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']));
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
      expect(host.used('first_contact_quote')).toHaveLength(0);
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 25_000);

    it('no session: a stranger is still priced by their door, and a press asks for the contact approval and sends nothing', async () => {
      const host = knownHost({ peers_list: knownPeers(false), messages_list: () => [], first_contact_request: () => { throw { code: 'owner_only', message: 'Approve this contact at your node first. Nothing was sent.' }; } }, { ...allowed(), node_grant: { ...GRANT, message_per_payment_max_msat: 6000 } });
      await openShell('12000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('first_contact_request')).toHaveLength(1));
      await nextRead(host);
      expect(host.used('message_send')).toHaveLength(0);
    }, 25_000);

    it.each([['none shared', null, false], ['stale', 1000, true]] as const)('their plain price is not in yet (%s): waited for in words, never their door, asked again by itself, then one press sends', async (_name, msat, stale) => {
      let works = false;
      const host = knownHost({ price_quote: () => (works ? price() : { ...price(msat), peer_stale: stale }), messages_list: () => [] }, allowed());
      await openShell(null);
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect(text('[data-composer]') + text('.track-head')).toContain('Their price for a message has not arrived yet.'));
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect(cost()).toBeUndefined();
      expect(mount.textContent).not.toContain('Node grant limit');
      works = true;
      await waitFor(() => expect(cost()).toBe('6000'), { timeout: 30_000 });
      expect(host.used('first_contact_quote')).toHaveLength(0);
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']));
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
    }, 40_000);

    it('a price read that failed is asked again by itself while the chat is open, and what is shown stays until it answers', async () => {
      let works = false;
      const host = knownHost({ price_quote: () => { if (!works) throw new Error('no answer'); return price(); } }, allowed());
      /** Reads of their price (the box's own is read on its own schedule). */
      const theirs = () => host.used('price_quote').filter((c) => c.args!.peer === ROBIN);
      await openShell(null);
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($('[data-send]')).not.toBeNull());
      const before = theirs().length;
      await waitFor(() => expect(theirs().length).toBeGreaterThan(before), { timeout: 30_000 });
      expect(cost()).toBeUndefined();
      works = true;
      await waitFor(() => expect(cost()).toBe('6000'), { timeout: 30_000 });
      const answered = theirs().length;
      await vi.advanceTimersByTimeAsync(40_000);
      expect(theirs()).toHaveLength(answered);
    }, 40_000);

    it('a price over the box\'s limit for one message to them (2 sats and 5 of routing): Send is off, and nothing is asked', async () => {
      const host = knownHost({ price_quote: () => price(2000) }, allowed());
      await openShell('7000');
      type('[data-composer] textarea', 'gm Robin');
      await nextRead(host);
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect($('[data-budget="grant_limited"]')).not.toBeNull();
      expect(host.used('first_contact_request')).toHaveLength(0);
      expect(host.used('message_send')).toHaveLength(0);
    }, 25_000);

    it('a door total their box refused before says nothing about the plain price, once there is a session', async () => {
      let session = false;
      let refused = false;
      const host = knownHost({
        peers_list: () => knownPeers(session)(), messages_list: () => [],
        first_contact_request: () => null,
        message_send: (args) => {
          if (!session) { refused = true; throw { code: 'price_changed', message: 'Their price changed. Nothing was paid.' }; }
          return { message_id: 'm-paid', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 1000, sent_at_ms: Date.now() };
        },
      }, { ...allowed(), node_grant: null });
      await openShell('12000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(refused).toBe(true));
      session = true;
      await waitFor(() => expect(cost()).toBe('6000'), { timeout: 60_000 });
      type('[data-composer] textarea', 'gm again');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 8000 });
      expect(host.used('message_send')[1].args).toMatchObject({ plaintext: 'gm again', max_msat: 6000 });
    }, 80_000);

    it('someone the box holds a session with who is no contact (they wrote first): the plain price, one press, no approval', async () => {
      const host = knownHost({
        peers_list: () => knownPeers(false)().filter((p) => p.node_id !== ROBIN),
        price_quote: (args) => ({ ...price(), session: args!.peer === ROBIN }),
        node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0, lightning_available: true,
          block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: ['membrane_v1'] }),
        membrane_read: () => ({ capacity: 50, totals: { admitted: 1, first_contacts: 1, refused: 0, outbound_refused: 0 }, read_at: Date.now(),
          events: [{ seq: 1, at: Date.now() - 60_000, direction: 'inbound', verdict: 'admitted', code: 'admitted', kind: 0, counterparty: ROBIN, first_contact: true, required_msat: 2000, paid_msat: 2000, cap_msat: null }] }),
      }, allowed());
      await openShell(null, NEW);
      await waitFor(() => expect($(`[data-door-track="peer:${ROBIN}"]`)).not.toBeNull());
      $<HTMLButtonElement>(`[data-door-track="peer:${ROBIN}"]`)!.click();
      await waitFor(() => expect(cost()).toBe('6000'));
      type('[data-composer] textarea', 'an answer');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toEqual(['an answer']));
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 25_000);

    it('the box could not say at the press whether it knows them: the words are back, nothing is held, and a second press sends', async () => {
      // The host's own words and code, so that what it answers is what this page is shown to handle.
      const app = readFileSync('src-tauri/src/app.rs', 'utf8');
      const said = /const SESSIONS_UNREAD: &str = "([^"]+)"/.exec(app)![1];
      const code = /ActionError::new\("(\w+)", SESSIONS_UNREAD\)/.exec(app)![1];
      let works = false;
      const host = knownHost({ messages_list: () => [], message_send: (args) => {
        if (!works) throw { code, message: said };
        return { message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 1000, sent_at_ms: Date.now() };
      } }, allowed());
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin'));
      expect(text('[data-composer]')).toContain(said);
      expect(mount.textContent).not.toContain('Not sure this message was sent');
      expect(mount.textContent).not.toContain('Check pending result');
      works = true;
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin', 'gm Robin']));
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 25_000);

    /** The contacts as the box lists them, with this answer to "a session with Robin?"; null: the session list could not be read. */
    const listed = (session: boolean | null) => knownPeers(false)().map((p) => (session === null || p.node_id === ROBIN ? { ...p, session } : p));

    it.each([
      ['never read, the price read knows', () => null, true],
      ['read before, the price read does not say', (n: number) => (n === 0 ? true : null), null],
    ] as const)('a contacts read without the session list never prices a known friend by their door (%s)', async (_name, says, quoted) => {
      let n = 0;
      const host = knownHost({ peers_list: () => listed(says(n++)), price_quote: (args) => ({ ...price(), session: args!.peer === ROBIN ? quoted : null }), messages_list: () => [] }, allowed());
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      const before = n;
      await waitFor(() => expect(n).toBeGreaterThan(before + 1), { timeout: 60_000 });
      expect(cost()).toBe('6000');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']));
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
      expect(host.used('first_contact_quote')).toHaveLength(0);
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 80_000);

    it('neither read could say: no price and no door, asked again by itself until one of them does', async () => {
      let says: boolean | null = null;
      const host = knownHost({ peers_list: () => listed(null), price_quote: () => ({ ...price(), session: says }), messages_list: () => [] }, allowed());
      await openShell(null);
      type('[data-composer] textarea', 'gm Robin');
      await nextRead(host);
      expect(cost()).toBeUndefined();
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect(host.used('first_contact_quote')).toHaveLength(0);
      says = true;
      await waitFor(() => expect(cost()).toBe('6000'), { timeout: 30_000 });
      expect(host.used('first_contact_quote')).toHaveLength(0);
    }, 40_000);

    it.each([['only the price read knew', null], ['the contacts list showed it', true]] as const)('their session ended while the chat stood open (%s): the refusal reads the price again, and the next press asks for the approval it needs', async (_name, list) => {
      let held = true;
      const host = knownHost({
        peers_list: () => listed(held ? list : null), price_quote: () => ({ ...price(), session: held }), messages_list: () => [],
        message_send: () => { held = false; throw { code: 'owner_only', message: 'Approve this contact at your node first. Nothing was sent.' }; },
        first_contact_request: () => { throw { code: 'owner_only', message: 'Approve this contact at your node first. Nothing was sent.' }; },
      }, { ...allowed(), node_grant: { ...GRANT, message_per_payment_max_msat: 6000 } });
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      await waitFor(() => expect(cost()).toBe('12000'));
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('first_contact_request')).toHaveLength(1));
      expect(host.used('message_send')).toHaveLength(1);
    }, 25_000);

    const openOther = async (id: string) => {
      $<HTMLButtonElement>(`[data-track="peer:${id}"]`)!.click();
      await waitFor(() => expect($(`[data-track="peer:${id}"]`)?.getAttribute('aria-current')).toBe('true'));
    };

    it('the chat before knew its friend: the next person is never priced as known by that, and gets their own answer', async () => {
      let says: boolean | null = null;
      const host = knownHost({
        peers_list: () => listed(null), price_quote: (args) => ({ ...price(), session: args!.peer === ROBIN ? true : says }), messages_list: () => [],
        first_contact_request: () => { throw { code: 'owner_only', message: 'Approve this contact at your node first. Nothing was sent.' }; },
      }, allowed());
      await openShell('6000');
      await openOther(NEW);
      type('[data-composer] textarea', 'gm Nadia');
      await nextRead(host);
      expect(cost()).toBeUndefined();
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect(host.used('first_contact_quote')).toHaveLength(0);
      says = false;
      await waitFor(() => expect(cost()).toBe('12000'), { timeout: 30_000 });
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('first_contact_request')).toHaveLength(1));
      expect(host.used('message_send')).toHaveLength(0);
    }, 50_000);

    it('a session the list showed before counts in a chat opened after the list became unreadable; a press the box cannot vouch for gives the words back', async () => {
      let n = 0;
      let works = false;
      const host = knownHost({
        peers_list: () => listed(n++ === 0 ? true : null), price_quote: () => ({ ...price(), session: null }), messages_list: () => [],
        message_send: (args) => {
          if (!works) throw { code: 'price_quote_unavailable', message: 'Your box could not say whether it already knows this person. Nothing was sent. Try again.' };
          return { message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 1000, sent_at_ms: Date.now() };
        },
      }, allowed());
      await openShell('6000');
      await openOther(NEW);
      const before = n;
      await waitFor(() => expect(n).toBeGreaterThan(before + 1), { timeout: 60_000 });
      await openOther(ROBIN);
      await waitFor(() => expect(cost()).toBe('6000'));
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin'));
      works = true;
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sentTexts(host)).toHaveLength(2));
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 90_000);

    it('a file waits too while neither read could say: no approval is asked, and Send says why', async () => {
      let says: boolean | null = null;
      const host = knownHost({ peers_list: () => listed(null), price_quote: () => ({ ...price(), session: says }), messages_list: () => [], first_contact_request: () => { throw { code: 'owner_only', message: 'Approve this contact at your node first. Nothing was sent.' }; } }, { ...allowed(), node_grant: { ...GRANT, message_per_payment_max_msat: 10_000 } });
      await openShell(null);
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      const input = $<HTMLInputElement>('[data-file-input]')!;
      Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await nextRead(host);
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect(text('[data-composer]')).toContain('The price can’t be read right now.');
      sendOnly();
      await nextRead(host);
      expect(host.used('first_contact_request')).toHaveLength(0);
      says = true;
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false), { timeout: 30_000 });
    }, 50_000);

    it('a message allowed while the box could not say whether it knows them keeps waiting, and goes once it can', async () => {
      let says: boolean | null = null;
      const host = knownHost({ peers_list: () => listed(null), price_quote: () => ({ ...price(), session: says }), messages_list: wrote });
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect($('[data-first-spend-sheet]')).not.toBeNull());
      $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
      await waitFor(() => expect($('[data-sending="waiting"]')).not.toBeNull());
      await nextRead(host);
      host.state.budget = allowed();
      await nextRead(host);
      await nextRead(host);
      expect($('[data-sending="waiting"]')).not.toBeNull();
      expect(sentTexts(host)).toEqual([]);
      says = true;
      await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 30_000 });
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 6000 });
      expect(host.used('first_contact_request')).toHaveLength(0);
    }, 60_000);

    it('a stale price of a friend who is offline is not asked for on the clock, and is once they are back', async () => {
      let online = false;
      const host = knownHost({ peers_list: () => knownPeers(true)().map((p) => ({ ...p, connected: online })), price_quote: () => ({ ...price(), peer_stale: !online, session: true }) }, allowed());
      const theirs = () => host.used('price_quote').filter((c) => c.args!.peer === ROBIN).length;
      await openShell(null);
      type('[data-composer] textarea', 'gm Robin');
      await vi.advanceTimersByTimeAsync(1000);
      const before = theirs();
      await vi.advanceTimersByTimeAsync(40_000);
      expect(theirs()).toBe(before);
      online = true;
      await waitFor(() => expect(cost()).toBe('6000'), { timeout: 40_000 });
    }, 60_000);

    it('a price read slower than the clock that asks again still counts, and the failure stays said meanwhile', async () => {
      let works = false;
      knownHost({ price_quote: (args) => {
        if (args!.peer !== ROBIN) return price();
        if (!works) throw new Error('no answer');
        return new Promise((ok) => { setTimeout(() => ok(price()), 20_000); });
      } }, allowed());
      await openShell(null);
      type('[data-composer] textarea', 'gm Robin');
      await vi.advanceTimersByTimeAsync(1000);
      const said = text('[data-composer]');
      works = true;
      await vi.advanceTimersByTimeAsync(14_000);
      expect(text('[data-composer]')).toBe(said);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(cost()).toBe('6000');
    }, 60_000);

    /**
     * 'one' is under way when payments close; 'two' waits for its approval. 'one' is then refused for its price
     * (unpaid), which reads the price again: the answer is held until the test gives it.
     */
    const rereadWhileWaiting = async () => {
      let refuse!: () => void;
      const refused = new Promise<void>((r) => { refuse = r; });
      let settle: { ok: (q: unknown) => void; fail: (e: unknown) => void } | null = null;
      let held = false;
      const sent: string[] = [];
      const host = knownHost({
        messages_list: wrote,
        price_quote: () => (held ? new Promise((ok, fail) => { settle = { ok, fail }; }) : price()),
        message_send: async (args) => {
          sent.push(args!.plaintext as string);
          if (sent.length === 1) { await refused; throw { code: 'price_changed', message: 'Their price changed. Nothing was paid.' }; }
          return { message_id: `sent-${sent.length}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 1000, sent_at_ms: Date.now() };
        },
      }, { ...armedBy('op-Q'), node_grant: GRANT });
      await openShell('6000');
      type('[data-composer] textarea', 'one');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(sent).toEqual(['one']));
      host.state.budget = budgetView({ rows: ROWS, armed_by_request: null });
      await nextRead(host);
      await pressAllow('preset', 'two');
      await nextRead(host);
      held = true;
      refuse();
      await waitFor(() => expect(settle).not.toBeNull(), { timeout: 8000 });
      await nextRead(host);
      const waiting = () => [...mount.querySelectorAll('[data-sending="waiting"]')].some((e) => e.textContent!.includes('two'));
      const reasonOfTwo = () => [...mount.querySelectorAll('[data-unsent]')].find((e) => e.textContent!.includes('two'))?.querySelector('[data-unsent-reason]')?.textContent ?? '';
      return { host, sent, waiting, reasonOfTwo, approve: () => { host.state.budget = { ...armedBy('op-R'), node_grant: GRANT }; }, settle: () => settle! };
    };

    it('a price only being read again while it waits is not a change: the message waits and goes once', async () => {
      const t = await rereadWhileWaiting();
      expect(t.waiting()).toBe(true);
      t.approve();
      await nextRead(t.host);
      // Approved, but nothing goes at a price not confirmed, and nothing is given up.
      expect(t.sent).toEqual(['one']);
      expect(t.waiting()).toBe(true);
      t.settle().ok(price());
      await waitFor(() => expect(t.sent).toEqual(['one', 'two']), { timeout: 8000 });
      expect(t.host.used('message_send')[1].args).toMatchObject({ max_msat: 6000 });
      await nextRead(t.host);
      expect(t.sent).toEqual(['one', 'two']);
    }, 25_000);

    it('a higher price while it waits is a change: nothing is sent, and the reason is said', async () => {
      const t = await rereadWhileWaiting();
      t.settle().ok(price(2000));
      await waitFor(() => expect(t.reasonOfTwo()).toContain(DROPPED), { timeout: 8000 });
      t.approve();
      await nextRead(t.host);
      expect(t.sent).toEqual(['one']);
    }, 25_000);

    it('a price that cannot be read when the approval lands: nothing is sent, and it is never called a change', async () => {
      const t = await rereadWhileWaiting();
      t.settle().fail('/prices/quote failed (500)');
      await nextRead(t.host);
      expect(t.waiting()).toBe(true);
      t.approve();
      await waitFor(() => expect(t.reasonOfTwo()).not.toBe(''), { timeout: 8000 });
      expect(t.reasonOfTwo()).not.toContain(DROPPED);
      expect(t.sent).toEqual(['one']);
    }, 25_000);

    it('their box asks for the entry fee again: nothing is paid, the cost is said, and only a new press sends at it', async () => {
      let asked = false;
      const admission = { admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 2000, total_msat: 4000, quoted: true, total_only: false };
      const host = knownHost({
        message_send: (args) => {
          if (!asked) { asked = true; throw { code: 'readmission_quoted', message: 'host words', admission }; }
          return { message_id: 'm-paid', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        },
      }, allowed());
      await openShell('6000');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(cost()).toBe('4000'), { timeout: 8000 });
      await nextRead(host);
      expect(host.used('message_send')).toHaveLength(1);
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
      expect(text('[data-composer]')).toContain('4 sats');
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args).toMatchObject({ max_msat: 4000 });
    }, 25_000);

    it.each(['en', 'da'] as const)('an entry fee over the limit per message is said with its cost, and nothing is offered that the box would refuse (%s)', async (lang) => {
      const admission = { admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 10_000, total_msat: 12_000, quoted: true, total_only: false };
      const host = knownHost({
        message_send: () => { throw { code: 'reply_not_admitted', message: 'This person has not opened for your answer yet. Ask them to send you an invitation. Nothing was sent.', admission }; },
      }, allowed());
      await openShell('6000');
      setLanguagePref(lang);
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect($('[data-reply-not-admitted]')).not.toBeNull());
      expect(text('[data-reply-not-admitted]')).toContain('12 sats');
      expect(text('[data-reply-not-admitted]')).toContain(lang === 'en' ? 'Nothing was sent.' : 'Intet blev sendt.');
      expect(host.used('message_send')).toHaveLength(1);
      expect(cost()).toBe('6000');
    }, 25_000);
  });

  it('a budget edit response showing it armed is not a fresh read: it waits for a real read, then sends once', async () => {
    // Real reads keep showing op-R waiting for the owner; only the edit's own response shows it armed.
    const host = allowHost('preset', { budget_set: () => armedBy('op-R') });
    await openShell();
    await pressAllow('preset');
    await nextRead(host);
    expect($('[data-sending="waiting"]')).not.toBeNull();
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    type('[data-budget-input]', '60');
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    await waitFor(() => expect(host.used('budget_set')).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.used('message_send')).toHaveLength(0);
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
    expect($('[data-sending="waiting"]')).not.toBeNull();
    // A real read shows it armed by op-R: exactly one send.
    host.state.budget = armedBy('op-R');
    await waitFor(() => expect(sentTexts(host)).toEqual(['gm Robin']), { timeout: 8000 });
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['gm Robin']);
  }, 30_000);

  /**
   * 'one' goes under payments already on (armed with no request) and stays in
   * flight; payments are paused; 'two' is a Resume approve & send whose op-R
   * the owner grants, handed to the queue behind 'one'.
   */
  const ROOM_ROWS = [{ target: ROOM, room: true, limit_msat: 50_000, spent_msat: 0 }];
  /** Budget reads the test holds: while `next` is set, every read waits until `land` is called. */
  type HeldRead = { next: boolean; land: (() => void) | null };
  async function budgetTwoBehindOne(armed?: () => BudgetView, stale: () => boolean = () => false, room = false, extra: Record<string, Reply> = {}, held?: HeldRead) {
    const rows = room ? ROOM_ROWS : ROWS;
    const armedNow = armed ?? (() => armedBy('op-R', { rows }));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const host = allowHost('resume', {
      message_send: async (args) => {
        const n = host.used('message_send').length;
        if (n === 1) await gate;
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
      budget_status: () => {
        if (stale()) throw { code: 'grant_unknown', message: 'The node grant could not be read.' };
        if (held?.next) {
          return new Promise((r) => {
            const before = held.land;
            held.land = () => { held.next = false; before?.(); r(host.state.budget); };
          });
        }
        return host.state.budget;
      },
      ...extra,
    }, armedBy(null, { rows }));
    await openShell();
    if (room) {
      $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
      await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    }
    type('[data-composer] textarea', 'one');
    await waitFor(() => expect($('[data-budget="ok"]')).not.toBeNull());
    await submit();
    await waitFor(() => expect(sentTexts(host)).toEqual(['one']));
    host.state.budget = { ...armedBy(null, { rows }), paused: true, autopay: OFF };
    await pressAllow('resume', 'two');
    host.state.budget = armedNow();
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(2), { timeout: 8000 });
    return { host, release };
  }

  it('budget approve & send queued: payments running out before its turn → never sent', async () => {
    const { host, release } = await budgetTwoBehindOne(() => armedBy('op-R', { autopay: { state: 'open', open_until_ms: Date.now() + 1500, ceiling_msat: 500_000, basis: 'node_grant' } }));
    await vi.advanceTimersByTimeAsync(2500);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'));
  }, 30_000);

  it('budget approve & send queued: a stale budget read at its turn → never sent', async () => {
    let unknown = false;
    const { host, release } = await budgetTwoBehindOne(undefined, () => unknown);
    unknown = true;
    await nextRead(host);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('Payments need approving again. Press Send to ask.'));
  }, 30_000);

  it('budget approve & send queued: payments off for a read, then armed by the same request again → stays cancelled', async () => {
    const { host, release } = await budgetTwoBehindOne();
    host.state.budget = { ...armedBy(null), autopay: OFF, armed_by_request: null };
    await nextRead(host);
    host.state.budget = armedBy('op-R');
    await nextRead(host);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'));
  }, 30_000);

  it('budget approve & send queued: leaving the chat before its turn → never sent', async () => {
    const { host, release } = await budgetTwoBehindOne();
    $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect(unsentReason()).toContain('You left this chat before it was sent.'));
  }, 30_000);

  it.each([
    ['the contact budget is used up, then recovers', (h: ReturnType<typeof stubHost>) => armedBy('op-R', { rows: [{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 50_000 }] }), true],
    ['the owner has another budget request out', (h: ReturnType<typeof stubHost>) => armedBy('op-R', { waiting_for_owner: true }), false],
  ])('queued, %s → never sent, even if the budget recovers', async (_name, limited, recovers) => {
    const { host, release } = await budgetTwoBehindOne();
    host.state.budget = limited(host);
    await nextRead(host);
    if (recovers) {
      host.state.budget = armedBy('op-R');
      await nextRead(host);
    }
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('Allowed, but your budget does not cover this message. Nothing was sent.'));
  }, 30_000);

  it('a fresh read after the press shows its request neither waiting nor live → lapsed, and a later arm by it never sends', async () => {
    let hostRef!: ReturnType<typeof stubHost>;
    // The press is taken (op-R, waiting), but the node drops it before any read sees it pending.
    const host = allowHost('preset', { budget_approve: () => ({ ...hostRef.state.budget, waiting_for_owner: true, request_id: 'op-R', granted_op: null }) });
    hostRef = host;
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await submit();
    // The node drops the request immediately; assert the durable outcome,
    // rather than racing a waiting bubble that may end before the next frame.
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'), { timeout: 8000 });
    host.state.budget = armedBy('op-R');
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
  }, 25_000);

  it('in a room, queued and nothing revoked → it goes once after the send ahead', async () => {
    const { host, release } = await budgetTwoBehindOne(undefined, undefined, true);
    release();
    await waitFor(() => expect(sentTexts(host)).toEqual(['one', 'two']));
    expect(host.used('message_send').map((c) => c.args!.is_room)).toEqual([true, true]);
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['one', 'two']);
  }, 30_000);

  it('in a room, queued while the room budget is used up → never sent', async () => {
    const { host, release } = await budgetTwoBehindOne(undefined, undefined, true);
    host.state.budget = armedBy('op-R', { rows: [{ target: ROOM, room: true, limit_msat: 50_000, spent_msat: 50_000 }] });
    await nextRead(host);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('Allowed, but your budget does not cover this message. Nothing was sent.'));
  }, 30_000);

  /** The owner cancels the pending node request op-R from the spending bar on the wallet's Send tab (the chat stays open behind it). */
  async function cancelRequest(host: ReturnType<typeof stubHost>) {
    host.state.spend = { ...locked, state: 'pending', pending: { op_id: 'op-R', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op op-R', owner_can_grant: true } };
    $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect($('[data-avatar-menu]')).not.toBeNull());
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await waitFor(() => expect($('[data-wallet-page]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-tab="send"]')!.click();
    await waitFor(() => expect($('[data-wallet-send] [data-spend-cancel]')).not.toBeNull(), { timeout: 6000 });
    $<HTMLButtonElement>('[data-wallet-send] [data-spend-cancel]')!.click();
    await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
  }
  const cancelOk = { spend_cancel: () => locked };

  it('the owner cancels its request while it waits; a read that later shows it armed never sends it', async () => {
    const host = allowHost('preset', cancelOk);
    await openShell();
    await pressAllow('preset');
    await nextRead(host);
    await cancelRequest(host);
    // Overlapping and later reads show payments armed by op-R anyway.
    host.state.budget = armedBy('op-R');
    await nextRead(host);
    await nextRead(host);
    expect(host.used('message_send')).toHaveLength(0);
    await waitFor(() => expect(unsentReason()).toContain('You cancelled the request. Nothing was sent.'));
  }, 30_000);

  it('the owner cancels its request while it is queued behind a send: never sent', async () => {
    const { host, release } = await budgetTwoBehindOne(undefined, undefined, false, cancelOk);
    await cancelRequest(host);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sentTexts(host)).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('You cancelled the request. Nothing was sent.'));
  }, 30_000);

  it('its turn comes right after a budget edit response, while that edit\'s own read is out: it waits for the read, then goes once', async () => {
    const held: HeldRead = { next: false, land: null };
    // A row edit: its own response replaces the budget, and the read it starts right after is held.
    const { host, release } = await budgetTwoBehindOne(undefined, undefined, false, { budget_set: () => { held.next = true; return armedBy('op-R'); } }, held);
    $<HTMLButtonElement>('[data-tab="budget"]')!.click();
    await waitFor(() => expect($('[data-budget-edit]')).not.toBeNull());
    $<HTMLButtonElement>('[data-budget-edit]')!.click();
    type('[data-budget-input]', '60');
    $<HTMLButtonElement>('[data-budget-save]')!.click();
    await waitFor(() => expect(held.land).not.toBeNull());
    // 'two''s turn comes while that read is out: held, not withdrawn.
    release();
    await vi.advanceTimersByTimeAsync(300);
    expect(sentTexts(host)).toEqual(['one']);
    expect($('[data-unsent]')).toBeNull();
    held.land!();
    await waitFor(() => expect(sentTexts(host)).toEqual(['one', 'two']));
    expect($('[data-unsent]')).toBeNull();
  }, 30_000);

  it('budget approve & send queued: nothing revoked → it goes once after the send ahead', async () => {
    const { host, release } = await budgetTwoBehindOne();
    release();
    await waitFor(() => expect(sentTexts(host)).toEqual(['one', 'two']));
    await nextRead(host);
    expect(sentTexts(host)).toEqual(['one', 'two']);
  }, 30_000);

  // Owner decision: one approval, at pairing; on the owner's device pressing Send
  // is the consent; no per-contact budget picker on the send path.
  describe('the first Send to a new contact: no picker', () => {
    const chooseNew = async () => {
      $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
      await waitFor(() => expect($('[data-first-contact]')).not.toBeNull());
    };

    it('applies the default contact budget (100 sats a day) and sends on the first press', async () => {
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
      await openShell();
      await chooseNew();
      expect($('[data-first-budget]')).toBeNull();
      expect(mount.querySelector('[role="radiogroup"]')).toBeNull();
      expect(text('[data-first-contact]')).not.toContain('First paid message to');
      expect(text('[data-first-default]')).toContain('100 sats');
      expect($('[data-first-budget-change]')).toBeNull();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, first_contact_msat: 100_000 });
      expect(host.used('budget_approve')).toHaveLength(0);
      expect($('[data-first-spend-sheet]')).toBeNull();
    });

    it('the door price sits behind Details, still in the composer', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
      await openShell();
      await chooseNew();
      await waitFor(() => expect($('[data-door-quote]')).not.toBeNull());
      const fold = $('[data-door-quote]')!.closest('details');
      expect(fold).not.toBeNull();
      expect(fold!.open).toBe(false);
      expect(fold!.querySelector('summary')?.textContent).toBe('Details');
    });

    it('before the first message there is no row to change: plain words, no dead-end link', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
      await openShell();
      await chooseNew();
      expect($('[data-first-budget-change]')).toBeNull();
      expect(text('[data-first-default]')).toBe('After that: up to 100 sats a day to Nadia · You can change it under Budget after the first message');
    });

    it('a contact who costs more than 100 sats gets exactly this message\'s all-in cost, not twice it', async () => {
      const ceiling = 5_000_000;
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
        ceiling_msat: ceiling, autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: ceiling, basis: 'node_grant' },
      }), {
        first_contact_quote: (args) => ({ recipient: args!.peer, admission_msat: 400_000, message_msat: 300_000, max_routing_fee_msat: 0, total_msat: 700_000,
          expires_at: Math.floor(Date.now() / 1000) + 60 }),
      });
      await openShell();
      await chooseNew();
      await waitFor(() => expect($('[data-first-default]')?.getAttribute('data-first-default')).toBe('700000'));
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 700_000, first_contact_msat: 700_000 });
    });

    it('never goes above the app all-in limit', async () => {
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
        ceiling_msat: 80_000, autopay: { state: 'open', open_until_ms: Date.now() + DAY - 60_000, ceiling_msat: 80_000, basis: 'node_grant' },
      }));
      await openShell();
      await chooseNew();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ first_contact_msat: 80_000 });
    });

    it('never goes above the node grant', async () => {
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
        node_grant: { budget_msat: 70_000, remaining_msat: 70_000, per_call_max_msat: 6000, message_per_payment_max_msat: 6000, expires_at_ms: Date.now() + DAY, envelopes: null },
      }));
      await openShell();
      await chooseNew();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ first_contact_msat: 70_000 });
    });

    it('a first message above the grant\'s per-payment limit is not sent', async () => {
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], {
        node_grant: { budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 1000, message_per_payment_max_msat: 1000, expires_at_ms: Date.now() + DAY, envelopes: null },
      }));
      await openShell();
      $<HTMLButtonElement>(`[data-track="peer:${NEW}"]`)!.click();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($('[data-budget="grant_limited"]')).not.toBeNull());
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      sendOnly();
      await vi.advanceTimersByTimeAsync(300);
      expect(host.used('message_send')).toHaveLength(0);
    });

    it('an expired first-contact quote is read again on Send, with no expired line, and sends at that price', async () => {
      let reads = 0;
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
        first_contact_quote: (args) => {
          reads++;
          return { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000,
            expires_at: Math.floor(Date.now() / 1000) + (reads === 1 ? -5 : 60) };
        },
      });
      await openShell();
      await chooseNew();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      expect(mount.textContent).not.toMatch(/quote expired|udløbet/);
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(reads).toBe(2);
      expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, max_msat: 2000 });
    });

    it('a refreshed quote above the price shown needs a fresh press', async () => {
      let reads = 0;
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
        first_contact_quote: (args) => {
          reads++;
          return reads === 1
            ? { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000, expires_at: Math.floor(Date.now() / 1000) - 5 }
            : { recipient: args!.peer, admission_msat: 2000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 3000, expires_at: Math.floor(Date.now() / 1000) + 60 };
        },
      });
      await openShell();
      await chooseNew();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(text('[data-send-price]')).toContain('price went up to 3 sats'));
      await vi.advanceTimersByTimeAsync(300);
      expect(host.used('message_send')).toHaveLength(0);
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('hello Nadia');
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, max_msat: 3000 });
    });

    it('a refreshed quote below the price shown is not sent at another ceiling either: it waits for a fresh press', async () => {
      let reads = 0;
      const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
        first_contact_quote: (args) => {
          reads++;
          return { recipient: args!.peer, admission_msat: 1000, message_msat: reads === 1 ? 2000 : 1000, max_routing_fee_msat: 0, total_msat: reads === 1 ? 3000 : 2000,
            expires_at: Math.floor(Date.now() / 1000) + (reads === 1 ? -5 : 60) };
        },
      });
      await openShell();
      await chooseNew();
      type('[data-composer] textarea', 'hello Nadia');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      sendOnly();
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(text('[data-send-price]')).toBe('up to 2 sats · includes max routing fee'));
      await vi.advanceTimersByTimeAsync(300);
      expect(host.used('message_send')).toHaveLength(0);
      sendOnly();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, max_msat: 2000 });
    });

    // The re-read is awaited between the press and the send. Whatever the owner
    // does meanwhile, only the very operation they pressed Send on may go, at the
    // ceiling shown at that press; anything else stops the press quietly.
    describe('while the re-read is out', () => {
      async function pressOnExpired() {
        let reads = 0;
        const pending: (() => void)[] = [];
        const host = stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]), {
          first_contact_quote: (args) => {
            reads++;
            const q = { recipient: args!.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 2000,
              expires_at: Math.floor(Date.now() / 1000) + (reads === 1 ? -5 : 600) };
            return reads === 1 ? q : new Promise((resolve) => { pending.push(() => resolve(q)); });
          },
        });
        await openShell();
        await chooseNew();
        type('[data-composer] textarea', 'hello Nadia');
        await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
        sendOnly();
        await waitFor(() => expect(pending.length).toBe(1));
        // Every read still out lands (a mode switch may start one of its own).
        const settle = async () => { pending.splice(0).forEach((f) => f()); await vi.advanceTimersByTimeAsync(500); };
        return { host, settle, sends: () => host.used('message_send').length + host.used('file_send').length };
      }

      it('nothing changed: it sends exactly the pressed message at the pressed ceiling', async () => {
        const { host, settle } = await pressOnExpired();
        expect(host.used('message_send')).toHaveLength(0);
        await settle();
        await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
        expect(host.used('message_send')[0].args).toMatchObject({ recipient: NEW, plaintext: 'hello Nadia', max_msat: 2000 });
      });

      it('the text was edited: nothing is sent, and the edit stays', async () => {
        const { settle, sends } = await pressOnExpired();
        type('[data-composer] textarea', 'something else');
        await settle();
        expect(sends()).toBe(0);
        expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('something else');
      });

      it('switched to Attach and picked a file: nothing is sent', async () => {
        const { settle, sends } = await pressOnExpired();
        $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
        const input = $<HTMLInputElement>('[data-composer] input[type="file"]')!;
        Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        // Reading a file takes a few real turns: give a wrongly continued press time to send it.
        // (Happy DOM's FileReader runs on real time.)
        for (let i = 0; i < 10; i++) { await new Promise((r) => realSetTimeout(r, 30)); await vi.advanceTimersByTimeAsync(50); }
        expect(sends()).toBe(0);
      });

      it('switched to another contact: nothing is sent', async () => {
        const { settle, sends } = await pressOnExpired();
        $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
        await waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)?.getAttribute('aria-current')).toBe('true'));
        type('[data-composer] textarea', 'hello Nadia');
        await settle();
        expect(sends()).toBe(0);
      });

      it('the view went away: nothing is sent and nothing throws', async () => {
        const { settle, sends } = await pressOnExpired();
        dispose!();
        dispose = undefined;
        await settle();
        expect(sends()).toBe(0);
      });
    });
  });


  // The thread header and the line under the composer, state by state: what a sighted owner
  // reads must be true, and must say why Send is off. Kept to one short line, only when Send is off.
  describe('header truth', () => {
    const chip = () => text('.track-head [data-head-chip]').trim();
    const statusOf = () => $<HTMLElement>('.track-head [data-head-status]');
    const shownReason = () => {
      const r = $('[data-send-disabled-reason]');
      return r && !r.classList.contains('sr-only') ? r.textContent : null;
    };

    it('Send off because the contact budget is used up: the reason is in sight', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 50_000 }]));
      await openShell();
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true));
      expect(shownReason()).toBe('Budget used up');
    });

    it('Send off while the budget waits for approval at the box: the reason is in sight', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { waiting_for_owner: true, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null } }));
      await openShell();
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true));
      expect(shownReason()).toBe('Waiting for approval');
    });

    it('nothing is said under the input when Send is on, or before anything is typed', async () => {
      stubHost(open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }]));
      await openShell();
      expect(shownReason()).toBeNull();
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      expect(shownReason()).toBeNull();
    });

    it('a room never claims online: it shows its members, not a reachability it does not know', async () => {
      stubHost(open([{ target: ROOM, room: true, limit_msat: 50_000, spent_msat: 0 }]), {
        room_quote: () => ({ room_id: ROOM, members: [{ node_id: ROBIN, msat: 2000, max_routing_fee_msat: 0, advertised: true, connected: false }],
          total_msat: 2000, max_routing_fee_msat: 0, unreachable: [ROBIN], estimate: false }),
      });
      await openShell();
      $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
      await waitFor(() => expect(chip()).toBe('2 sats · 1 member'));
      expect(statusOf()?.dataset.headStatus).not.toBe('online');
      expect(text('.track-head [data-composer-info] > summary')).not.toMatch(/online/);
    });
  });

});

describe('budget rules', () => {
  const T = Date.now();
  it('stands a track against its budget and the daily total', () => {
    const view = open([{ target: ROBIN, room: false, limit_msat: 5000, spent_msat: 4000 }], { spent_msat: 4000 });
    expect(budgetStand(null, ROBIN, false, 2000).kind).toBe('unknown');
    expect(budgetStand(budgetView(), ROBIN, false, 2000).kind).toBe('off');
    expect(budgetStand({ ...view, paused: true }, ROBIN, false, 2000).kind).toBe('paused');
    expect(budgetStand({ ...view, waiting_for_owner: true }, ROBIN, false, 2000).kind).toBe('waiting');
    expect(budgetStand(view, ROBIN, false, 1000)).toMatchObject({ kind: 'ok', spent: 4000, limit: 5000 });
    expect(budgetStand(view, ROBIN, false, 2000)).toEqual({ kind: 'contact_used', limit: 5000, spent: 4000, raiseTo: 10_000 });
    expect(budgetStand(view, NEW, false, 2000)).toEqual({ kind: 'first', suggest: 50_000, ceiling: 500_000 });
    // The node asked the owner's OK to admit a known contact again: the door
    // card, with their budget as it stands.
    expect(budgetStand(view, ROBIN, false, 1000, true)).toEqual({ kind: 'first', suggest: 5000, ceiling: 500_000, again: true });
    expect(budgetStand(view, ROOM, true, 2000, true)).toEqual({ kind: 'first', suggest: 100_000, ceiling: 500_000 });
    expect(budgetStand(view, ROOM, true, 2000)).toEqual({ kind: 'first', suggest: 100_000, ceiling: 500_000 });
    const full = open([{ target: ROBIN, room: false, limit_msat: 500_000, spent_msat: 499_000 }], { spent_msat: 499_000 });
    expect(budgetStand(full, ROBIN, false, 2000)).toEqual({ kind: 'contact_used', limit: 500_000, spent: 499_000, raiseTo: null });
    const total = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { spent_msat: 499_000 });
    expect(budgetStand(total, ROBIN, false, 2000)).toEqual({ kind: 'total_used', ceiling: 500_000, spent: 499_000, raiseTo: 1_000_000 });
    expect(messagesWorth(50_000, 2000)).toBe('25 messages');
    expect(messagesWorth(1000, 2000)).toBe('0 messages');
    expect(T).toBeGreaterThan(0);
  });

  it('caps a first contact as the node does: its approved total, at most 100 sats and the signed per-payment limit', () => {
    // The in-app weekly grant: 700 sats per payment, a 6-sat message cap.
    const weekly = (per_call_max_msat: number): BudgetView['node_grant'] => ({
      expires_at_ms: T + DAY, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat,
      message_per_payment_max_msat: 6_000, call_per_payment_max_msat: per_call_max_msat,
    });
    const view = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { node_grant: weekly(700_000) });
    // Admission, the first message and up to 10 sats of routing: 12 sats.
    expect(budgetStand(view, NEW, false, 12_000)).toEqual({ kind: 'first', suggest: 50_000, ceiling: 500_000 });
    expect(budgetStand(view, ROBIN, false, 12_000, true)).toEqual({ kind: 'first', suggest: 50_000, ceiling: 500_000, again: true });
    expect(budgetStand(view, NEW, false, 100_000).kind).toBe('first');
    expect(budgetStand(view, NEW, false, 100_001).kind).toBe('grant_limited');
    // An ordinary message keeps the 6-sat cap.
    expect(budgetStand(view, ROBIN, false, 12_000).kind).toBe('grant_limited');
    expect(budgetStand(view, ROBIN, false, 6_000).kind).toBe('ok');
    // A room never pays a first contact.
    expect(budgetStand(view, ROOM, true, 12_000).kind).toBe('grant_limited');
    // A signed limit below 12 sats refuses the 12-sat first contact.
    const six = open([], { node_grant: weekly(6_000) });
    expect(budgetStand(six, NEW, false, 12_000).kind).toBe('grant_limited');
    expect(budgetStand(open([], { node_grant: weekly(11_999) }), NEW, false, 12_000).kind).toBe('grant_limited');
    // A relation grant's envelope maximum is not reported here: the message cap stands.
    const relation = open([], { node_grant: { ...weekly(700_000)!, envelopes: { [NEW]: T + DAY } } });
    expect(budgetStand(relation, NEW, false, 12_000).kind).toBe('grant_limited');
    // The per-payment line names the cap that refused it: 100 sats for a first contact, 6 for a message.
    expect(budgetStand(view, NEW, false, 100_001)).toEqual({ kind: 'grant_limited', perPaymentMsat: 100_000 });
    expect(budgetStand(view, ROBIN, false, 12_000)).toEqual({ kind: 'grant_limited', perPaymentMsat: 6_000 });
  });

  it('keeps the message cap for a file to a new contact: only a message goes out under the one-time OK', () => {
    const grant: BudgetView['node_grant'] = {
      expires_at_ms: T + DAY, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000,
      message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 700_000,
    };
    const view = open([{ target: ROBIN, room: false, limit_msat: 50_000, spent_msat: 0 }], { node_grant: grant });
    // A 12-sat file to someone new, or to a contact the node asks to admit again: the host keeps 6 sats.
    expect(budgetStand(view, NEW, false, 12_000, false, false).kind).toBe('grant_limited');
    expect(budgetStand(view, ROBIN, false, 12_000, true, false).kind).toBe('grant_limited');
    expect(budgetStand(view, NEW, false, 6_001, false, false).kind).toBe('grant_limited');
    expect(budgetStand(view, NEW, false, 6_000, false, false).kind).toBe('first');
    // The same 12 sats as a message still fits.
    expect(budgetStand(view, NEW, false, 12_000, false, true).kind).toBe('first');
    // The composer's own grant check reads the same rule.
    expect(firstContactSend(view, NEW, false, false, true)).toBe(true);
    expect(firstContactSend(view, NEW, false, false, false)).toBe(false);
    expect(firstContactSend(view, ROBIN, false, true, false)).toBe(false);
    expect(firstContactSend(view, ROBIN, false, true, true)).toBe(true);
    expect(firstContactSend(view, ROBIN, false, false, true)).toBe(false);
    expect(firstContactSend(view, ROOM, true, false, true)).toBe(false);
  });

  it('the first contact budget default: 100 sats or this message\'s cost, inside the all-in limit and the grant', () => {
    type First = Extract<ReturnType<typeof budgetStand>, { kind: 'first' }>;
    const at = (v: BudgetView, cost: number) => firstBudgetDefault(budgetStand(v, NEW, false, cost) as First, v, cost);
    const view = open([]);
    // A cheap contact: 100 sats a day, whatever the preset.
    expect(at(view, 2000)).toBe(100_000);
    expect(at(open([], { preset: 'generous' }), 2000)).toBe(100_000);
    // A 700-sat contact: exactly this first message's all-in cost, never twice it.
    const wide = open([], { ceiling_msat: 5_000_000, autopay: { state: 'open', open_until_ms: T + DAY, ceiling_msat: 5_000_000, basis: 'node_grant' } });
    expect(at(wide, 700_000)).toBe(700_000);
    // Both are clamped by the app all-in limit…
    const tight = open([], { ceiling_msat: 80_000 });
    expect(at(tight, 2000)).toBe(80_000);
    // A first message that costs more than the all-in limit: no budget could pay it, so it is
    // said before Send (both numbers), with the wider limit that would hold it.
    expect(budgetStand(open([]), NEW, false, 700_000)).toEqual({ kind: 'first_short', needMsat: 700_000, mostMsat: 500_000, raiseTo: 1_000_000 });
    // …and by the node grant's total.
    const grant = (budget: number) => ({ budget_msat: budget, remaining_msat: budget, per_call_max_msat: budget, message_per_payment_max_msat: budget, expires_at_ms: T + DAY, envelopes: null });
    expect(at(open([], { node_grant: grant(70_000) }), 2000)).toBe(70_000);
    // A grant that can pay this message at all holds at least its cost: the clamp lands on it.
    // (A first contact the node caps at 100 sats, so this one costs 90.)
    expect(at({ ...wide, node_grant: grant(90_000) }, 90_000)).toBe(90_000);
    // A grant that cannot pay it stops the send before any default (grant_limited).
    expect(budgetStand({ ...wide, node_grant: grant(80_000) }, NEW, false, 90_000).kind).toBe('grant_limited');
    // Admitting a known contact again keeps the budget they already have.
    const known = open([{ target: ROBIN, room: false, limit_msat: 5000, spent_msat: 0 }]);
    expect(firstBudgetDefault(budgetStand(known, ROBIN, false, 1000, true) as First, known, 1000)).toBe(5000);
    // …unless that budget cannot pay this message: said before Send; a wider all-in limit would not help.
    expect(budgetStand(known, ROBIN, false, 6000, true)).toEqual({ kind: 'first_short', needMsat: 6000, mostMsat: 5000, raiseTo: null, again: true });
    // The default never lands below the cost of the message it is for.
    for (const [v, cost] of [[open([]), 2000], [wide, 700_000], [tight, 80_000], [{ ...wide, node_grant: grant(90_000) }, 90_000]] as const) {
      const st = budgetStand(v, NEW, false, cost);
      expect(st.kind).toBe('first');
      expect(firstBudgetDefault(st as First, v, cost)).toBeGreaterThanOrEqual(cost);
    }
    expect(budgetStand(tight, NEW, false, 80_001).kind).toBe('first_short');
  });

});

describe('sample source budgets', () => {
  const robin = SAMPLE_PEERS[0].node_id;
  const gamma = SAMPLE_PEERS[3].node_id;

  it('grants a budget without opening the window, then pays known contacts and asks for strangers', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await expect(s.send(robin, false, 'x', 2000)).rejects.toMatchObject({ code: 'spend_locked' });
    expect((await s.budgetApprove(500_000, 'careful')).waiting_for_owner).toBe(true);
    await s.spendStatus();
    expect((await s.spendStatus()).state).toBe('locked');
    expect((await s.budgetStatus()).autopay.state).toBe('open');
    expect((await s.send(robin, false, 'gm', 7000)).amount_msat).toBe(2000);
    await expect(s.send(gamma, false, 'gm', 7000)).rejects.toMatchObject({ code: 'first_contact' });
    await s.send(gamma, false, 'gm', 7000, undefined, 20_000);
    const v = await s.budgetStatus();
    expect(v.rows.find((r) => r.target === gamma)?.limit_msat).toBe(20_000);
    await expect(s.pay('lntbs10n1samplenotpayable0donotpay', 1000, 6000)).rejects.toMatchObject({ code: 'spend_locked' });
  });

  it('sample files pay through the open budget without the ten-minute window', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await s.budgetApprove(500_000, 'careful');
    await s.spendStatus();
    await s.spendStatus();
    expect((await s.budgetStatus()).autopay.state).toBe('open');
    expect((await s.spendStatus()).state).toBe('locked');
    const receipt = await s.fileSend(robin, 'note.txt', 'text/plain', 'aGk=', 8000);
    expect(receipt.filename).toBe('note.txt');
    expect(receipt.accepted).toBe(true);
    expect(receipt.state).toBe('acked');
    // Sample book starts with 8 sats already spent; this file adds another 8.
    expect((await s.budgetStatus()).spent_msat).toBe(16000);
  });

  it('sample files and manual messages share the daily tally and refusal', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await s.budgetApprove(16000, 'careful');
    // Cancel the pending automatic approval, then open only the manual window.
    await s.spendLock();
    await s.spendRequest();
    await s.spendStatus();
    await s.spendStatus();
    expect((await s.budgetStatus()).autopay.state).toBe('off');
    await s.budgetSet(robin, false, 0);
    // Fixture starts with 8 sats. A 8-sat all-in file fills the shared 16-sat limit.
    await s.fileSend(robin, 'a.txt', 'text/plain', 'aGk=', 8000);
    expect((await s.budgetStatus()).spent_msat).toBe(16000);
    await expect(s.send(robin, false, 'hi', 7000)).rejects.toMatchObject({ code: 'ceiling_exhausted' });
    await expect(s.fileSend(robin, 'b.txt', 'text/plain', 'aGk=', 8000)).rejects.toMatchObject({ code: 'ceiling_exhausted' });
  });

  it('sample invoice and keysend count and refuse against the same app limit', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await s.budgetApprove(20000, 'careful');
    await s.spendLock();
    await s.spendRequest();
    await s.spendStatus();
    await s.spendStatus();
    await s.pay('lntbs10n1samplenotpayable0donotpay', 1000, 6000);
    await s.keysend('02' + 'ab'.repeat(32), 1000, null, 6000);
    expect((await s.budgetStatus()).spent_msat).toBe(20000);
    await expect(s.pay('lntbs10n1samplenotpayable0donotpay', 1000, 6000)).rejects.toMatchObject({ code: 'ceiling_exhausted' });
    await expect(s.keysend('02' + 'ab'.repeat(32), 1000, null, 6000)).rejects.toMatchObject({ code: 'ceiling_exhausted' });
  });

  it('refuses over budget, and pause stops everything until resumed', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await s.budgetApprove(500_000, 'careful');
    await s.spendStatus();
    await s.spendStatus();
    // The sample already paid Robin 4 sats today.
    await s.budgetSet(robin, false, 12000);
    await s.send(robin, false, 'gm', 7000);
    await expect(s.send(robin, false, 'gm', 7000)).rejects.toMatchObject({ code: 'budget_exhausted' });
    await s.budgetPause();
    await expect(s.send(robin, false, 'gm', 1)).rejects.toMatchObject({ code: 'budget_paused' });
    await expect(s.spendRequest()).rejects.toMatchObject({ code: 'budget_paused' });
    await expect(s.budgetSet(robin, false, 600_000)).rejects.toMatchObject({ code: 'invalid' });
    expect((await s.budgetResume()).paused).toBe(false);
  });


});

describe('a first message its budget cannot hold stops Send on every path, rooms included', () => {
  it('the stand stops Send with or without Touch ID; a room skips the member as for no budget at all', async () => {
    const { sendStopsAt, roomSkipFor } = await import('../src/control/state');
    const T = Date.now();
    const DAY = 86_400_000;
    const view = (over: Partial<BudgetView> = {}): BudgetView => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 2_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [...SAMPLE_PRESETS], rows: [],
      autopay: { state: 'open', open_until_ms: T + DAY, ceiling_msat: 500_000, basis: 'node_grant' }, window_ms: 600_000, ...over,
    } as BudgetView);
    const short = budgetStand(view(), 'ab'.repeat(33), false, 700_000);
    expect(short.kind).toBe('first_short');
    // Touch ID approves a contact; it never makes the day's limit hold this message.
    expect(sendStopsAt(short, true)).toBe(true);
    expect(sendStopsAt(short, false)).toBe(true);
    const first = budgetStand(view(), 'ab'.repeat(33), false, 2000);
    expect(first.kind).toBe('first');
    expect(sendStopsAt(first, true)).toBe(false);
    expect(sendStopsAt({ kind: 'contact_used' } as never, false)).toBe(true);
    expect(sendStopsAt({ kind: 'contact_used' } as never, true)).toBe(false);
    // A room member: skipped (never charged) for no budget yet, too small a budget, or a used one.
    expect(roomSkipFor(first)).toBe('first');
    expect(roomSkipFor(short)).toBe('first_short');
    expect(roomSkipFor({ kind: 'contact_used' } as never)).toBe('contact_used');
    expect(roomSkipFor({ kind: 'ok' } as never)).toBeNull();
  });
});

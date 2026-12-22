// N4: an independent count of the owner's APP decisions from a fresh first
// start on this Mac to the first paid message. The count is kept only by this
// file: every press of the simulated person goes through `person.step`, which
// names the rule it was counted under; nothing is read from an app counter,
// flag or state.
//
// App decisions only: installing (download, drag, OS prompts) and getting
// things from outside the app (the contact's card, money paid in from another
// wallet) are listed as OUTSIDE with 0 and counted in the kit's other column.
//
// The one counting rule (N4 kit §4, applied to every press, every run):
//   CHOICE   1  the person picks between options on the screen
//   TASK     1  the screen gives a task (write the words down)
//   TYPED    1  typing and the press that submits it, together
//   NEW      1  the press confirms something shown for the first time
//               (a recipient, an amount or a permission)
//   PAYS     1  the press makes money leave
//   ONLY     0  the only way forward and nothing new (opening the next
//               step, a Back after a finished task, a Touch ID sheet showing
//               exactly what the screen already showed)
//   WAIT     0  nothing to do but wait
//   OUTSIDE  0  done outside the app (other column)
//
// Every run names its flag set. C is the shipped build: every flag off.
// Every run prints its steps and the Revision it counted, so a log names the
// code it measured.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { resetContactsForTests } from '../src/control/petnames';
import { RELATION_ENVELOPE_ID_CAPABILITY } from '../src/control/ownerApproval';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import type { BudgetView, Channel, FrontDoor, SpendView } from '../src/control/types';
import type { StarterStatus as StarterStatusLike } from '../src/control/starter';
import { waitFor } from './helpers/fake-clock';

const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const OWN = 'a1b2c3d4'.repeat(8);
const ROBIN = 'c'.repeat(64);
const DAY = 86_400_000;
const CARD_LINK = 'bitsov://front-door#robin-card';

/** The commit this count was taken at, and whether the app or this test had changes on top. */
const REVISION = (() => {
  try {
    const root = join(__dirname, '..');
    const sha = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain -- src src-tauri tests', { cwd: root, encoding: 'utf8' }).trim();
    return dirty ? `${sha} (with uncommitted changes)` : sha;
  } catch {
    return process.env.GITHUB_SHA ? `${process.env.GITHUB_SHA} (from CI)` : 'unknown';
  }
})();

/** What the macOS Touch ID sheet says when the backup is confirmed, read from the host. */
const BACKUP_SHEET = (() => {
  const src = readFileSync(join(__dirname, '../src-tauri/src/local_owner.rs'), 'utf8');
  const m = src.match(/device::registration_message\([\s\S]*?\),\s*"([^"]+)"/);
  if (!m) throw new Error('the backup Touch ID reason was not found in local_owner.rs');
  return m[1];
})();

/**
 * What the macOS Touch ID dialog says for a contact's approval, built here from
 * the host's own format string (device.rs intent_reason, contact_key; format.rs
 * grouped_amount), independently of the app's code.
 */
const SEND_SHEET = (() => {
  const src = readFileSync(join(__dirname, '../src-tauri/src/device.rs'), 'utf8');
  const template = src.match(/pub fn intent_reason[\s\S]*?format!\(\s*"([^"]+)"/)?.[1];
  if (!template) throw new Error('intent_reason was not found in device.rs');
  const grouped = (msat: number) => {
    const text = msat === 1000 ? '1 sat' : msat % 1000 === 0 ? `${msat / 1000} sats` : `${msat} msat`;
    const [digits, unit] = text.split(' ');
    return `${[...digits].map((c, i) => (i > 0 && (digits.length - i) % 3 === 0 ? '\u202f' : '') + c).join('')} ${unit}`;
  };
  // A null budget or per-message limit is filled by the host: DEFAULT_BUDGET_MSAT and default_per_act.
  const dflt = Number(src.match(/pub const DEFAULT_BUDGET_MSAT: u64 = ([\d_]+);/)?.[1].replace(/_/g, ''));
  if (!dflt) throw new Error('DEFAULT_BUDGET_MSAT was not found in device.rs');
  return (peer: string, budgetArg: unknown, perActArg: unknown) => {
    const budgetMsat = typeof budgetArg === 'number' ? budgetArg : dflt;
    const perActMsat = Math.min(Math.max(typeof perActArg === 'number' ? perActArg : 10_000, 1_000), Math.max(budgetMsat, 1_000));
    const p = peer.toLowerCase();
    const amounts = [grouped(budgetMsat), grouped(perActMsat)];
    return template.replace(/\{\}/g, () => amounts.shift()!).replace('{contact}', `node ${p.slice(0, 8)}…${p.slice(-8)}`);
  };
})();

const RULES = { CHOICE: 1, TASK: 1, TYPED: 1, NEW: 1, PAYS: 1, ONLY: 0, WAIT: 0, OUTSIDE: 0 } as const;
type Rule = keyof typeof RULES;
type Step = { label: string; rule: Rule };

/** The independent counter: the only way the test acts as the person. */
function makePerson() {
  const steps: Step[] = [];
  return {
    steps,
    async step(rule: Rule, label: string, fn: () => void | Promise<void> = () => {}) {
      steps.push({ label, rule });
      await fn();
    },
    total: () => steps.reduce((n, s) => n + RULES[s.rule], 0),
    list: () => steps.map((s) => `${RULES[s.rule]} ${s.rule} ${s.label}`),
  };
}
type Person = ReturnType<typeof makePerson>;

const FLAGS = {
  // All six flags are named in every set, so none is left to a default.
  A: { VITE_TRUST_IN_SETUP: '1', VITE_TOUCH_SEND_FIRST: '1', VITE_STARTER_BALANCE: '1', VITE_STARTER_AUTO: '1', VITE_KNOCK_IN_SEND: '0', VITE_PASTE_ON_WELCOME: '0' },
  B: { VITE_TRUST_IN_SETUP: '1', VITE_TOUCH_SEND_FIRST: '1', VITE_STARTER_BALANCE: '1', VITE_STARTER_AUTO: '0', VITE_KNOCK_IN_SEND: '0', VITE_PASTE_ON_WELCOME: '0' },
  C: { VITE_TRUST_IN_SETUP: '0', VITE_TOUCH_SEND_FIRST: '0', VITE_STARTER_BALANCE: '0', VITE_STARTER_AUTO: '0', VITE_KNOCK_IN_SEND: '0', VITE_PASTE_ON_WELCOME: '0' },
  AK: { VITE_TRUST_IN_SETUP: '1', VITE_TOUCH_SEND_FIRST: '1', VITE_STARTER_BALANCE: '1', VITE_STARTER_AUTO: '1', VITE_KNOCK_IN_SEND: '1', VITE_PASTE_ON_WELCOME: '0' },
  AK5: { VITE_TRUST_IN_SETUP: '1', VITE_TOUCH_SEND_FIRST: '1', VITE_STARTER_BALANCE: '1', VITE_STARTER_AUTO: '1', VITE_KNOCK_IN_SEND: '1', VITE_PASTE_ON_WELCOME: '1' },
} as const;

const spendView = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state,
  basis: null,
  open_until_ms: null,
  pending: null,
  window_ms: 600_000,
  granted_op: null,
  armed_by_request: null,
  ...extra,
});

const frontDoor = (): FrontDoor => ({
  node_id: ROBIN,
  network: 'signet',
  endpoint: 'robin.example:9735',
  reach: 'public',
  seq: 1,
  issued_at: Math.floor(Date.now() / 1000) - 60,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  prices: { admission_msat: 3000, message_msat: 2000, page_msat: 1000, price_epoch: 1 },
  profile: { kind: 'person', display_name: 'Robin', tagline: '', about: '' },
  media: [],
  links: [],
  link: CARD_LINK,
  verified: true,
  fresh: true,
});

/** One host for the whole first run: fresh Mac → setup → shell → contact → money → send. */
function freshMacHost(opts: { hub: boolean } = { hub: true }) {
  resetContactsForTests();
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const s = {
    phase: 'fresh' as 'fresh' | 'bootstrap' | 'settled',
    trusted: null as string | null,
    starter: { state: 'not_requested', hub_configured: opts.hub } as StarterStatusLike,
    balance_msat: 0,
    /** A fresh box has none, and nobody can pay its Lightning invoice until it has one. */
    channels: [] as Channel[],
    contact: false,
    paid: [] as number[],
    refused: [] as number[],
    spend: spendView('locked'),
    budget: {
      paused: false,
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      waiting_for_owner: false,
      armed_by_request: null,
      preset: 'careful',
      ceiling_msat: 500_000,
      spent_msat: 0,
      unsettled_msat: 0,
      rows: [],
      presets: [],
      window_ms: DAY,
      max_daily_msat: 100_000_000,
      node_grant: null,
    } as unknown as BudgetView,
  };
  const replies: Record<string, (a?: Record<string, unknown>) => unknown> = {
    node_status: () => s.phase === 'fresh'
      ? { ready: false, node_id: null, error: null, local_setup_needed: true }
      : s.phase === 'bootstrap'
        ? { ready: false, node_id: null, error: null, local_owner: true, owner_warning: null, owner_no_touch_id: false }
        : { ready: true, node_id: OWN, error: null, local_owner: false, owner_warning: null, owner_no_touch_id: false },
    pairing_status: () => s.phase === 'fresh'
      ? INITIAL_PAIRING
      : s.phase === 'bootstrap'
        ? { ...INITIAL_PAIRING, state: 'paired', remote: false, scopes: ['identity'], bootstrap: 'bootstrap' }
        : { ...INITIAL_PAIRING, state: 'paired', remote: false, scopes: ['read', 'receive', 'spend'], bootstrap: null, trust_acknowledged_node_id: s.trusted },
    node_setup_local: () => { s.phase = 'bootstrap'; },
    local_owner_create: () => ({ ceremony_id: 'd'.repeat(32), node_id: OWN, mnemonic: phrase, backup_check: [0, 4, 9], expires_at: 9999999999 }),
    local_owner_finalize: () => { s.phase = 'settled'; },
    local_owner_reconcile: () => undefined,
    trust_acknowledge: (a) => { s.trusted = a?.node_id as string; return true; },
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: s.contact ? 1 : 0, e2ee_sessions: s.contact ? 1 : 0,
      pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk',
      chain_backend: 'esplora', network: 'signet', read_at: Date.now(),
      capabilities: [RELATION_ENVELOPE_ID_CAPABILITY, 'front_door_v1', 'starter_channel_request_v1'],
    }),
    peers_list: () => (s.contact ? [{ node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null }] : []),
    rooms_list: () => [],
    messages_list: () => [],
    front_door_read: () => frontDoor(),
    front_door_open: () => { s.contact = true; return frontDoor(); },
    front_door_mine: () => null,
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    first_contact_quote: (a) => ({
      recipient: a!.peer as string, admission_msat: 3000, message_msat: 2000, max_routing_fee_msat: 0, total_msat: 5000,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }),
    payments_overview: () => ({ balance_msat: s.balance_msat, lightning_outbound_msat: s.balance_msat, channels: s.channels }),
    fund_state: () => null,
    invoice_create: (a) => ({ bolt11: 'lntbs1outsidepayment', amount_msat: a!.amount_msat as number, note: null, expires_at_ms: Date.now() + 3_600_000 }),
    invoice_status: () => ({ state: s.balance_msat > 0 ? 'paid' : 'waiting', amount_msat: s.balance_msat > 0 ? s.balance_msat : null }),
    starter_current: () => s.starter,
    starter_request: (a) => {
      if (!opts.hub) throw { code: 'starter_unavailable', message: 'No starter hub is configured.' };
      s.starter = { state: 'requested', hub_configured: true, request_id: a!.request_id as string, verified: false };
      return s.starter;
    },
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => ({ device_keys: [{ fingerprint: 'AB', active: true }], cooldown_until: null }),
    owner_approvals_pending: () => [],
    spend_status: () => s.spend,
    budget_status: () => s.budget,
    relation_approve: (a) => {
      const peer = (a!.peer as string).toLowerCase();
      const perAct = (a!.per_act_max_msat as number | null) ?? 200_000;
      const until = Date.now() + DAY;
      s.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
      s.budget = {
        ...s.budget,
        node_grant: {
          budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: perAct, message_per_payment_max_msat: perAct,
          expires_at_ms: until, envelopes: { [peer]: until }, envelope_id_by_recipient: { [peer]: 'env-1' },
        },
      } as BudgetView;
      return s.spend;
    },
    message_send: (a) => {
      // As the node: a first message to a stranger pays admission + message,
      // and nothing is paid if that is over the cap the app sent.
      if ((a!.max_msat as number) < 5000) {
        s.refused.push(a!.max_msat as number);
        throw { code: 'price_cap_exceeded', message: 'The all-in price changed. Review the new quote.' };
      }
      s.paid.push(3000, 2000);
      return {
        message_id: 'first-paid', recipient: a!.recipient as string, is_room: false, delivered: true,
        amount_msat: 2000, readmission_msat: 3000, fee_paid_msat: 0, sent_at_ms: Date.now(),
      };
    },
    live_link: () => null,
    'plugin:event|listen': (a) => a!.handler as number,
    'plugin:event|unlisten': () => null,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = replies[cmd];
      if (!reply) return Promise.reject(new Error(`unavailable: ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  /** The starter hub opens the channel: money arrives with no action by the person. */
  const starterArrives = () => {
    s.starter = { ...s.starter, state: 'ready', verified: true, push_sats: 20_000 };
    s.balance_msat = 20_000_000;
  };
  /** Someone outside the app opens a channel to this box, with room to receive. */
  const outsideOpensChannel = () => {
    s.channels = [{ channel_id: 'outside', peer_pubkey: `02${'e'.repeat(64)}`, capacity_msat: 100_000_000, local_balance_msat: 0, remote_balance_msat: 100_000_000, active: true }];
  };
  /** Someone outside the app pays the invoice: money arrives with no action in the app. */
  const outsidePays = (msat: number) => {
    const room = s.channels.reduce((sum, c) => sum + c.remote_balance_msat, 0);
    if (room < msat) throw new Error('nobody can pay this invoice: the box has no channel with room to receive');
    s.channels = s.channels.map((c) => ({ ...c, local_balance_msat: c.local_balance_msat + msat, remote_balance_msat: c.remote_balance_msat - msat }));
    s.balance_msat = msat;
  };
  return { calls, s, used: (cmd: string) => calls.filter((c) => c.cmd === cmd), starterArrives, outsideOpensChannel, outsidePays };
}


describe('N4: app decisions from a fresh first start to the first paid message', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  let counted: Person | undefined;

  beforeAll(() => { console.info(`N4 decision counter · Revision: ${REVISION}`); });

  beforeEach(() => {
    vi.useFakeTimers();
    setLanguagePref('en');
    localStorage.clear();
    resetLocalSetupCompletedForTests();
  });
  afterEach(() => {
    if (counted) {
      console.info([`${expect.getState().currentTestName} · Revision: ${REVISION} · total ${counted.total()}`, ...counted.list()].join('\n  '));
      counted = undefined;
    }
    dispose?.();
    dispose = undefined;
    mount?.remove();
    document.body.innerHTML = '';
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
    resetLocalSetupCompletedForTests();
  });

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const button = (text: string | RegExp, within: ParentNode = mount) =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? ''));
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const noTerminal = () => expect(mount.textContent ?? '').not.toMatch(/\bTerminal\b|run this command|\$ [a-z]/i);

  async function setup(flags: Record<string, string>, opts: { hub: boolean } = { hub: true }) {
    for (const [k, v] of Object.entries(flags)) vi.stubEnv(k, v);
    const host = freshMacHost(opts);
    const person = makePerson();
    counted = person;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);

    await waitFor(() => expect($('[data-local-setup-confirm]')).not.toBeNull());
    noTerminal();
    await person.step('CHOICE', 'Create my box on this Mac (or a box at home)', () => {
      $<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    });
    // A task of its own: stop the sharing, then say so. Nothing of the words is there before it.
    await waitFor(() => expect($('[data-words-show]')).not.toBeNull());
    expect(mount.textContent).not.toContain('abandon');
    await person.step('TASK', 'Stop screen sharing, "Nobody can see my screen"', () => {
      $<HTMLButtonElement>('[data-words-show]')!.click();
    });
    await waitFor(() => expect(mount.textContent).toContain('abandon'));
    await person.step('TASK', 'Write the 12 words down, "I wrote it down"', () => {
      $<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    });
    await waitFor(() => expect(mount.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    expect($('[data-gate="g6-local-trust-in-setup"]') !== null).toBe(flags.VITE_TRUST_IN_SETUP === '1');
    const beforeBackup = (mount.textContent ?? '').toLowerCase();
    await person.step('TYPED', 'Type 3 of the words, "Confirm with Touch ID"', () => {
      const inputs = [...mount.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
      ['abandon', 'above', 'abuse'].forEach((w, i) => type(inputs[i], w));
      $<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    });
    // §4: the backup's Touch ID sheet is its own moment. It counts 0 only if it
    // shows exactly what the screen showed; its text is read from the host.
    await person.step(beforeBackup.includes(BACKUP_SHEET.toLowerCase()) ? 'ONLY' : 'NEW',
      `Touch ID sheet for the backup ("${BACKUP_SHEET}")`);
    if (flags.VITE_TRUST_IN_SETUP !== '1') {
      await waitFor(() => expect($('[data-trust-continue]')).not.toBeNull(), { timeout: 5_000 });
      await person.step('NEW', '"I understand — continue" (what this Mac holds, shown for the first time)', () => {
        $<HTMLButtonElement>('[data-trust-continue]')!.click();
      });
    }
    await waitFor(() => expect($('[data-welcome]')).not.toBeNull(), { timeout: 10_000 });
    expect($('[data-trust-continue]')).toBeNull();
    expect(host.used('trust_acknowledge')).toHaveLength(1);
    noTerminal();
    return { host, person };
  }

  const welcome = (label: string) => [...mount.querySelectorAll<HTMLButtonElement>('[data-welcome] button')].find((b) => b.textContent === label)!;

  async function backToWelcome(person: Person, label: string) {
    await person.step('ONLY', label, async () => {
      while (!$('[data-welcome]')) {
        $<HTMLButtonElement>('[data-wallet-close]')!.click();
        await vi.advanceTimersByTimeAsync(50);
      }
    });
  }

  /** A fresh box offers no invoice nobody could pay. The channel has to come from outside the app. */
  async function noInvoiceWithoutChannel(host: ReturnType<typeof freshMacHost>, person: Person) {
    const amount = () => $<HTMLInputElement>('[data-receive-amount] input, input[data-receive-amount]')!;
    await waitFor(() => expect($('[data-receive-no-channel]')).not.toBeNull());
    type(amount(), '20000');
    expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(true);
    expect(host.used('invoice_create')).toHaveLength(0);
    await person.step('OUTSIDE', 'Someone opens a channel to this box', () => host.outsideOpensChannel());
    await waitFor(() => expect($('[data-receive-no-channel]')).toBeNull(), { timeout: 30_000 });
  }

  async function addContact(host: ReturnType<typeof freshMacHost>, person: Person) {
    await person.step('CHOICE', 'Start screen: "Paste a contact\'s card" (of three)', async () => {
      welcome('Paste a contact’s card').click();
      await waitFor(() => expect($('[data-discover-paste]')).not.toBeNull());
    });
    await person.step('OUTSIDE', 'Get Robin\'s card link (from a note or message)');
    await person.step('TYPED', 'Paste the card, "Read card"', () => {
      type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-discover-read]')!.click();
    });
    await waitFor(() => expect($('[data-discover-knock]')).not.toBeNull());
    await person.step('NEW', 'Knock (the card shows the name and prices for the first time)', () => {
      $<HTMLButtonElement>('[data-discover-knock]')!.click();
    });
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1));
  }

  /** Typing the message plus the first money press; then a second Send press where the build needs one. */
  async function sendFirstMessage(host: ReturnType<typeof freshMacHost>, person: Person, oneTouch: boolean) {
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
    type(box, 'Hello Robin');
    const first = oneTouch ? 'Approve & send' : 'Approve with Touch ID';
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe(first);
    }, { timeout: 5_000 });
    const before = mount.textContent ?? '';
    await person.step(oneTouch ? 'PAYS' : 'NEW', `Type the message, "${first}"`, () => {
      $<HTMLButtonElement>('[data-send]')!.click();
    });
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1), { timeout: 5_000 });
    // §4: the Touch ID sheet counts 0 only if it shows exactly what the screen showed:
    // its whole sentence (both amounts, the 24 hours, the contact's first and last 8).
    const approve = host.used('relation_approve')[0].args!;
    const sheet = SEND_SHEET(approve.peer as string, approve.budget_msat, approve.per_act_max_msat);
    await person.step(before.includes(sheet) ? 'ONLY' : 'NEW', 'Touch ID sheet for that approval');
    if (!oneTouch) {
      expect(host.used('message_send')).toHaveLength(0);
      await waitFor(() => expect($('[data-send]')!.textContent).toBe('Send'), { timeout: 5_000 });
      await person.step('PAYS', '"Send"', () => { $<HTMLButtonElement>('[data-send]')!.click(); });
    }
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    return approve;
  }

  /** What must hold for any run, independent of the count. */
  function paidOnce(host: ReturnType<typeof freshMacHost>, approve: Record<string, unknown>) {
    const sends = host.used('message_send');
    expect(sends).toHaveLength(1);
    expect(sends[0].args).toMatchObject({ recipient: ROBIN, plaintext: 'Hello Robin' });
    const cap = sends[0].args!.max_msat as number;
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThanOrEqual(approve.per_act_max_msat as number);
    expect(host.s.paid.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(cap);
    expect(host.used('relation_approve')).toHaveLength(1);
    expect(host.used('owner_approval_request')).toHaveLength(0);
    noTerminal();
  }

  it('A (trust in setup, Touch ID first send, starter balance, automatic starter on; Knock fold and start-screen paste off) = 8', async () => {
    const { host, person } = await setup(FLAGS.A);
    await addContact(host, person);
    expect(host.s.paid).toEqual([]);
    await waitFor(() => expect(host.used('starter_request')).toHaveLength(1), { timeout: 5_000 });
    await person.step('WAIT', 'Starter balance arrives (the app asked for it at setup)', () => host.starterArrives());
    paidOnce(host, await sendFirstMessage(host, person, true));
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '1 CHOICE Start screen: "Paste a contact\'s card" (of three)',
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card, "Read card"',
      '1 NEW Knock (the card shows the name and prices for the first time)',
      '0 WAIT Starter balance arrives (the app asked for it at setup)',
      '1 PAYS Type the message, "Approve & send"',
      '0 ONLY Touch ID sheet for that approval',
    ]);
    expect(person.total()).toBe(8);
  });

  it('B (as A, automatic starter off) = 10', async () => {
    const { host, person } = await setup(FLAGS.B);
    await person.step('CHOICE', 'Start screen: "Add money" (of three)', async () => {
      welcome('Add money').click();
      await waitFor(() => expect($('[data-starter-entry]')).not.toBeNull());
    });
    await person.step('ONLY', '"Get your starter balance" (opens the next step)', async () => {
      $<HTMLButtonElement>('[data-starter-entry]')!.click();
      await waitFor(() => expect(button('Get starter balance')).toBeDefined());
    });
    await person.step('CHOICE', '"Get starter balance" (or "Not now")', () => { button('Get starter balance')!.click(); });
    await waitFor(() => expect(host.used('starter_request')).toHaveLength(1));
    await person.step('WAIT', 'Starter balance arrives', () => host.starterArrives());
    await backToWelcome(person, 'Back, Back to the start screen (task done)');
    await addContact(host, person);
    expect(host.s.paid).toEqual([]);
    paidOnce(host, await sendFirstMessage(host, person, true));
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '1 CHOICE Start screen: "Add money" (of three)',
      '0 ONLY "Get your starter balance" (opens the next step)',
      '1 CHOICE "Get starter balance" (or "Not now")',
      '0 WAIT Starter balance arrives',
      '0 ONLY Back, Back to the start screen (task done)',
      '1 CHOICE Start screen: "Paste a contact\'s card" (of three)',
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card, "Read card"',
      '1 NEW Knock (the card shows the name and prices for the first time)',
      '1 PAYS Type the message, "Approve & send"',
      '0 ONLY Touch ID sheet for that approval',
    ]);
    expect(person.total()).toBe(10);
  });

  it('C (shipped build: all six flags off, with the door-total fix) = 12', async () => {
    const { host, person } = await setup(FLAGS.C);
    await person.step('CHOICE', 'Start screen: "Add money" (of three)', async () => {
      welcome('Add money').click();
      await waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    });
    expect($('[data-starter-entry]')).toBeNull();
    await noInvoiceWithoutChannel(host, person);
    await person.step('TYPED', 'Type an amount, "Create invoice"', async () => {
      type($<HTMLInputElement>('[data-receive-amount] input, input[data-receive-amount]')!, '20000');
      await waitFor(() => expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(false));
      $<HTMLButtonElement>('[data-receive-create]')!.click();
      await waitFor(() => expect($('[data-bolt11]')).not.toBeNull());
    });
    await person.step('OUTSIDE', 'Pay the invoice from another wallet', () => host.outsidePays(20_000_000));
    await person.step('WAIT', 'The payment arrives');
    await backToWelcome(person, 'Back to the start screen (task done)');
    await addContact(host, person);
    expect(host.s.paid).toEqual([]);
    // With the door-total fix (#770) Touch ID signs the stranger's whole door
    // total and Send goes out at it: one paid message, nothing paid before.
    paidOnce(host, await sendFirstMessage(host, person, false));
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '1 NEW "I understand — continue" (what this Mac holds, shown for the first time)',
      '1 CHOICE Start screen: "Add money" (of three)',
      '0 OUTSIDE Someone opens a channel to this box',
      '1 TYPED Type an amount, "Create invoice"',
      '0 OUTSIDE Pay the invoice from another wallet',
      '0 WAIT The payment arrives',
      '0 ONLY Back to the start screen (task done)',
      '1 CHOICE Start screen: "Paste a contact\'s card" (of three)',
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card, "Read card"',
      '1 NEW Knock (the card shows the name and prices for the first time)',
      '1 NEW Type the message, "Approve with Touch ID"',
      '0 ONLY Touch ID sheet for that approval',
      '1 PAYS "Send"',
    ]);
    expect(person.total()).toBe(12);
  });

  it('AK (as A, plus Knock folded into Approve & send) = 7', async () => {
    const { host, person } = await setup(FLAGS.AK);
    await person.step('CHOICE', 'Start screen: "Paste a contact\'s card" (of three)', async () => {
      welcome('Paste a contact’s card').click();
      await waitFor(() => expect($('[data-discover-paste]')).not.toBeNull());
    });
    await person.step('OUTSIDE', 'Get Robin\'s card link (from a note or message)');
    await person.step('TYPED', 'Paste the card, "Read card" (opens the conversation)', () => {
      type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-discover-read]')!.click();
    });
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    expect(host.used('front_door_open')).toHaveLength(0);
    await waitFor(() => expect(host.used('starter_request')).toHaveLength(1), { timeout: 5_000 });
    await person.step('WAIT', 'Starter balance arrives (the app asked for it at setup)', () => host.starterArrives());
    const approve = await sendFirstMessage(host, person, true);
    expect(host.used('front_door_open')).toHaveLength(1);
    paidOnce(host, approve);
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '1 CHOICE Start screen: "Paste a contact\'s card" (of three)',
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card, "Read card" (opens the conversation)',
      '0 WAIT Starter balance arrives (the app asked for it at setup)',
      '1 PAYS Type the message, "Approve & send"',
      '0 ONLY Touch ID sheet for that approval',
    ]);
    expect(person.total()).toBe(7);
  });

  it('AK5 without a starter hub (the person adds money from another wallet) = 8', async () => {
    const { host, person } = await setup(FLAGS.AK5, { hub: false });
    expect(host.used('starter_request')).toHaveLength(0);
    await person.step('CHOICE', 'Start screen: "Add money"', async () => {
      welcome('Add money').click();
      await waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    });
    expect($('[data-starter-entry]')).toBeNull();
    await noInvoiceWithoutChannel(host, person);
    await person.step('TYPED', 'Type an amount, "Create invoice"', async () => {
      type($<HTMLInputElement>('[data-receive-amount] input, input[data-receive-amount]')!, '20000');
      await waitFor(() => expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(false));
      $<HTMLButtonElement>('[data-receive-create]')!.click();
      await waitFor(() => expect($('[data-bolt11]')).not.toBeNull());
    });
    await person.step('OUTSIDE', 'Pay the invoice from another wallet', () => host.outsidePays(20_000_000));
    await person.step('WAIT', 'The payment arrives');
    await backToWelcome(person, 'Back to the start screen (task done)');
    await person.step('OUTSIDE', 'Get Robin\'s card link (from a note or message)');
    await person.step('TYPED', 'Paste the card on the start screen, "Read card" (opens the conversation)', () => {
      type($<HTMLTextAreaElement>('[data-welcome-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-welcome-read]')!.click();
    });
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    const approve = await sendFirstMessage(host, person, true);
    expect(host.used('starter_request')).toHaveLength(0);
    paidOnce(host, approve);
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '1 CHOICE Start screen: "Add money"',
      '0 OUTSIDE Someone opens a channel to this box',
      '1 TYPED Type an amount, "Create invoice"',
      '0 OUTSIDE Pay the invoice from another wallet',
      '0 WAIT The payment arrives',
      '0 ONLY Back to the start screen (task done)',
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card on the start screen, "Read card" (opens the conversation)',
      '1 PAYS Type the message, "Approve & send"',
      '0 ONLY Touch ID sheet for that approval',
    ]);
    expect(person.total()).toBe(8);
  });

  it('AK5 (as AK, plus the card pasted on the start screen; a starter hub is configured) = 6', async () => {
    const { host, person } = await setup(FLAGS.AK5);
    // No "Paste a contact's card" button: the start screen holds the box itself.
    expect(welcome('Paste a contact’s card')).toBeUndefined();
    await person.step('OUTSIDE', 'Get Robin\'s card link (from a note or message)');
    await person.step('TYPED', 'Paste the card on the start screen, "Read card" (opens the conversation)', () => {
      type($<HTMLTextAreaElement>('[data-welcome-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-welcome-read]')!.click();
    });
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    expect(host.used('front_door_open')).toHaveLength(0);
    await waitFor(() => expect(host.used('starter_request')).toHaveLength(1), { timeout: 5_000 });
    await person.step('WAIT', 'Starter balance arrives (the app asked for it at setup)', () => host.starterArrives());
    const approve = await sendFirstMessage(host, person, true);
    expect(host.used('front_door_open')).toHaveLength(1);
    paidOnce(host, approve);
    expect(person.list()).toEqual([
      '1 CHOICE Create my box on this Mac (or a box at home)',
      '1 TASK Stop screen sharing, "Nobody can see my screen"',
      '1 TASK Write the 12 words down, "I wrote it down"',
      '1 TYPED Type 3 of the words, "Confirm with Touch ID"',
      `0 ONLY Touch ID sheet for the backup ("${BACKUP_SHEET}")`,
      '0 OUTSIDE Get Robin\'s card link (from a note or message)',
      '1 TYPED Paste the card on the start screen, "Read card" (opens the conversation)',
      '0 WAIT Starter balance arrives (the app asked for it at setup)',
      '1 PAYS Type the message, "Approve & send"',
      '0 ONLY Touch ID sheet for that approval',
    ]);
    expect(person.total()).toBe(6);
  });
});

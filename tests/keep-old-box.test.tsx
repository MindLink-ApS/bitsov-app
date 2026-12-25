import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { keptCost, reloadCostsForTests, rememberCost } from '../src/control/messageCosts';
import { setLanguagePref } from '../src/i18n';
import { PairAnotherNode } from '../src/onboarding/PairAnotherNode';
import { INITIAL_PAIRING, type ConnectionError } from '../src/onboarding/pairing';

// The host keeps the old pairing until the new box is confirmed. The page goes back to it whenever
// a switch cannot be finished, and says in one sentence which box is in use.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const scanner = vi.hoisted(() => ({ scan: vi.fn(), cancel: vi.fn(async () => {}), checkPermissions: vi.fn(async () => 'granted'), requestPermissions: vi.fn(async () => 'granted') }));
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' }, ...scanner }));

const OLD = 'aa'.repeat(32), NEW = 'bb'.repeat(32);
const STILL = 'Telefonen bruger stadig din gamle boks.';
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.(); dispose = undefined; document.body.innerHTML = '';
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); setLanguagePref('system'); scanner.scan.mockReset();
});
const tick = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await tick(); };
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text && !b.closest('[inert]'));
const screen = () => document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding');
const h1 = () => document.querySelector('[data-phone-face] h1')?.textContent;
const still = () => document.querySelector('[data-phone-still-old]')?.textContent;

/** The host's side of a switch: the old box is what it keeps until the four words are approved. */
async function host(agent: string, box_switch: 'pending' | 'compare' | 'refused' | 'undone' | null = null, scanned = 'bbbbbbbb…bbbbbbbb') {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  setLanguagePref('da');
  const box = { settled: false, agreed: false, instant: false, words: null as string | null, openPayment: false, firstCompare: false, noWords: false, down: false, saved: { code: 'aaaaaaaa…aaaaaaaa', name: 'Stuen' } as { code: string; name: string | null } | null, noDeviceKey: false, keepFails: false, registered: false, id: box_switch === 'pending' ? NEW : OLD, box_switch, approved: false, ready: true, refuse: null as ConnectionError | null, error: null as ConnectionError | null, refused: false, lockNew: false, hold: null as Promise<void> | null, inbox: null as string | null };
  const calls: [string, any][] = [];
  const settle = () => { box.settled = true; box.box_switch = null; box.saved = { code: 'bbbbbbbb…bbbbbbbb', name: 'Kontoret' }; };
  const invoke = async (cmd: string, args?: any) => {
    calls.push([cmd, args]);
    if (cmd === 'node_status') { const locked = box.lockNew && box.id === NEW; return { phone_setup: false, ready: box.ready && !locked && !box.down && box.box_switch !== 'compare', locked, typed_unlock_supported: false, unlock_state: 'no-password', node_id: box.down ? null : box.id, saved_box: box.saved, box_compare: box.firstCompare || box.box_switch === 'compare' ? 'bbbbbbbb…bbbbbbbb' : null, box_switch_words: box.words, open_payment: box.openPayment, error: null, returning: true, box_switch: box.box_switch, connection_error: box.error }; }
    if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, remote: true, state: box.refused ? 'failed' : 'paired', reason: box.refused ? 'no' : null, refused: box.refused, scopes: ['read'], hosted_by: 'Stuen', trust_acknowledged_node_id: OLD };
    if (cmd === 'pairing_link_take') { const link = box.inbox; box.inbox = null; return link; }
    if (cmd === 'remote_access_preview') return { first_run: false, second_device: true, endpoint: 'new-box:443', node_id_fingerprint: scanned, hosted_by: 'Kontoret' };
    if (cmd === 'remote_access_connect') { if (box.refuse) throw box.refuse; if (box.hold) await box.hold; box.id = NEW; box.agreed = !!args.compared; if (!box.saved) { box.firstCompare = box.instant; box.id = NEW; return { restart_required: false, endpoint: 'x', node_id_fingerprint: 'y' }; } box.box_switch = box.instant && !box.agreed ? 'compare' : box.instant ? null : 'pending'; if (box.instant && box.agreed) settle(); return { restart_required: false, endpoint: 'x', node_id_fingerprint: 'y' }; }
    if (cmd === 'remote_access_confirm_box') {
      if (!['en to tre fire', 'bbbbbbbb…bbbbbbbb'].includes(args.seen)) throw 'not compared';
      box.agreed = true; box.words = null; if (box.firstCompare) { box.firstCompare = false; box.noWords = true; settle(); return; } if (box.box_switch === 'compare' || box.approved) settle(); return;
    }
    if (cmd === 'remote_access_forget') { box.saved = null; box.firstCompare = false; return; }
    if (cmd === 'remote_access_keep_old') {
      if (box.keepFails) throw 'no answer';
      if (box.settled) return { kept: false };
      box.id = OLD; box.box_switch = box.box_switch ? 'undone' : null; box.error = null; box.refused = false; box.ready = true; return { kept: true };
    }
    if (cmd === 'device_key_status') return { available: !box.noDeviceKey, delegation_supported: true, second_device: true, state: 'none' };
    if (cmd === 'join_device') {
      if (box.noWords) return { state: 'idle', second_device: false };
      if (box.approved && box.agreed) { settle(); return { state: 'done', second_device: true }; }
      return args.input.action === 'status' || args.input.action === 'cancel' ? { state: 'idle', second_device: true } : { state: 'waiting', second_device: true, words: ['en', 'to', 'tre', 'fire'], expires_at: Date.now() / 1000 + 300, approved: box.approved };
    }
    throw new Error('unavailable');
  };
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const root = document.createElement('div'); document.body.append(root);
  dispose = render(() => <App />, root);
  await tick(); await wait(1500);
  const count = (cmd: string) => calls.filter(([c]) => c === cmd).length;
  return { box, calls, count };
}
/** The page where another box is chosen: behind You on a phone, in the settings elsewhere. */
async function openBoxPage() {
  if (!document.querySelector('[data-phone-tab="you"]')) { document.querySelector<HTMLButtonElement>('[data-tab="node"]')!.click(); return tick(); }
  for (const at of ['[data-phone-tab="you"]', '[data-you-row="box"]', '[data-you-row="change"]']) { document.querySelector<HTMLButtonElement>(at)!.click(); await tick(); }
}
async function scanAndSay() {
  scanner.scan.mockResolvedValue({ content: 'bitsov://pair/new' });
  await openBoxPage();
  document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
  button('Scan koden med kameraet')!.click(); await tick();
  button('Skift boks')!.click(); await tick();
}

describe('a phone in the middle of a switch', () => {
  it.each([['no box is named', null], ['another box is still named', 'cc'.repeat(32)]])('a no to a first box leaves what other boxes’ messages cost, while %s', async (_when, named) => {
    localStorage.clear(); reloadCostsForTests();
    const OTHER = 'cc'.repeat(32);
    const { box, count } = await host(MAC);
    box.saved = null; box.firstCompare = true; box.id = named as string; await wait(1500);
    for (const id of [OTHER, NEW]) rememberCost(id, 'm', { amount_msat: 1000, fee_paid_msat: 5 });
    document.querySelector<HTMLButtonElement>('[data-box-switch-back]')!.click(); await tick(); await wait(1500);
    expect(count('remote_access_forget')).toBe(1);
    reloadCostsForTests();
    expect([keptCost(OTHER, 'm'), keptCost(NEW, 'm')]).toEqual([1005, null]);
  });

  it('what messages cost at the old box is kept until the new one is confirmed, and through a no', async () => {
    localStorage.clear(); reloadCostsForTests();
    const { box } = await host(IPHONE);
    rememberCost(OLD, 'm', { amount_msat: 1000, fee_paid_msat: 5 });
    rememberCost(NEW, 'n', { amount_msat: 2000, fee_paid_msat: 0 });
    const kept = () => { reloadCostsForTests(); return [keptCost(OLD, 'm'), keptCost(NEW, 'n')]; };
    await scanAndSay(); await wait(3000);
    expect(screen()).toBe('words');
    expect(kept()).toEqual([1005, 2000]);
    button('De er ikke ens')!.click(); await tick(); await wait(3000);
    expect(kept()[0]).toBe(1005);
    button('Annuller')!.click(); await tick(); await wait(1500);
    // Another try, and this time both say yes.
    rememberCost(NEW, 'n', { amount_msat: 2000, fee_paid_msat: 0 });
    await scanAndSay(); await wait(3000);
    box.approved = true;
    button('De er ens')!.click(); await tick(); await wait(3000);
    expect(box.settled).toBe(true);
    expect(kept()).toEqual([null, 2000]);
  });

  it('words that differ go back to the old box and say so', async () => {
    const { count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    expect(screen()).toBe('words');
    expect(document.querySelector('[data-phone-forget]')).toBeNull();
    button('De er ikke ens')!.click(); await tick(); await wait(1500);
    expect(h1()).toBe('Stoppet. Telefonen bruger stadig din gamle boks.');
    expect(count('remote_access_keep_old')).toBe(1);
    button('Annuller')!.click(); await tick();
    // The old box's page again, with one sentence that can be closed.
    expect(document.querySelector('[data-phone-onboarding]')).toBeNull();
    expect(document.querySelector('[data-box-switch="undone"] p')?.textContent).toBe('Skiftet blev ikke færdigt. Du bruger stadig din gamle boks.');
    document.querySelector<HTMLButtonElement>('[data-box-switch-read]')!.click(); await wait(3000);
    expect(document.querySelector('[data-box-switch]')).toBeNull();
    expect(count('remote_access_forget')).toBe(0);
  });

  it('Cancel on the words goes back too, with no question about forgetting', async () => {
    const { count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    button('Annuller')!.click(); await tick(); await wait(1500);
    expect(screen()).toBe('start');
    expect(document.querySelector('.phone-toast')?.textContent).toBe('Stoppet. Telefonen bruger stadig din gamle boks.');
    expect([count('remote_access_keep_old'), count('remote_access_forget')]).toEqual([1, 0]);
  });

  it('a new box that is off or says no is told apart, and the old box is named as the one in use', async () => {
    for (const [kind, title] of [['unreachable', 'Kan ikke nå din boks'], ['used', 'Linket virker ikke længere']] as const) {
      const { box, count } = await host(IPHONE);
      box.refuse = { kind, detail: '' };
      await scanAndSay();
      expect(h1()).toBe(title);
      expect(still()).toBe(STILL);
      expect(count('remote_access_keep_old'), 'the host never left it').toBe(0);
      dispose?.(); document.body.innerHTML = '';
    }
  });

  it('a refusal after the switch began ends it; a connection that drops does not', async () => {
    const { box, count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    box.error = { kind: 'unreachable', detail: '' }; await wait(1500);
    expect(h1()).toBe('Kan ikke nå din boks');
    expect(still()).toBeUndefined();
    expect(button('Prøv igen')).toBeTruthy();
    expect(count('remote_access_keep_old')).toBe(0);
    box.error = { kind: 'used', detail: '' }; await wait(1500);
    expect(h1()).toBe('Linket virker ikke længere');
    expect(still()).toBe(STILL);
    expect(count('remote_access_keep_old')).toBe(1);
  });

  it('a confirmed switch says nothing about the old box', async () => {
    const { box, count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    // Approved on the computer first: the words stay until the person here has said that they match.
    box.approved = true; await wait(3000);
    expect(screen()).toBe('words');
    button('De er ens')!.click(); await tick(); await wait(1500);
    expect(screen()).toBe('done');
    button('Åbn BitSov')!.click(); await tick();
    expect(document.querySelector('[data-box-switch]')).toBeNull();
    expect(count('remote_access_keep_old')).toBe(0);
  });
});

describe('the answers of outside reviewers', () => {
  it('the question names the box in use and the new one, by label and short code, with no address', async () => {
    await host(IPHONE);
    scanner.scan.mockResolvedValue({ content: 'bitsov://pair/new' });
    await openBoxPage();
    document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
    button('Scan koden med kameraet')!.click(); await tick();
    const boxes = document.querySelector('[data-switch-boxes]')!;
    expect([...boxes.children].map(e => e.textContent)).toEqual(['Nu', 'Stuen' + 'aaaaaaaa…aaaaaaaa', 'Ny', 'Kontoret' + 'bbbbbbbb…bbbbbbbb']);
    expect(document.querySelector('[data-phone-face]')!.textContent).not.toContain('new-box');
  });

  it('the box in use, scanned again, is not called a switch', async () => {
    const { count } = await host(IPHONE, null, 'aaaaaaaa…aaaaaaaa');
    scanner.scan.mockResolvedValue({ content: 'bitsov://pair/same' });
    await openBoxPage();
    document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
    button('Scan koden med kameraet')!.click(); await tick();
    expect(h1()).toBe('Par denne boks igen?');
    expect(document.querySelector('[data-phone-face]')!.textContent).not.toContain('gamle boks');
    button('Par igen')!.click(); await tick();
    expect(count('remote_access_connect')).toBe(1);
  });

  it.each(['the time limit', 'Cancel'])('a late answer after %s gives the old box back', async how => {
    const { box, count } = await host(IPHONE);
    let answer!: () => void;
    box.hold = new Promise<void>(resolve => { answer = resolve; });
    await scanAndSay();
    expect(screen()).toBe('connecting');
    await wait(30_000);
    expect(h1()).toBe('Det tager for lang tid');
    expect(still()).toBe(STILL);
    expect(count('remote_access_keep_old'), 'the host is told at once').toBe(1);
    if (how === 'Cancel') { button('Annuller')!.click(); await tick(); }
    answer(); await tick(); await wait(1500);
    expect(box.id).toBe(OLD);
    expect(document.querySelector('[data-phone-onboarding="words"]')).toBeNull();
    expect(document.querySelector('[data-switch-box]') === null).toBe(how === 'Cancel');
    if (how !== 'Cancel') expect(still()).toBe(STILL);
  });

  it('a locked new box is not a box that does not answer: the time spent unlocking does not count', async () => {
    const { box } = await host(IPHONE);
    box.lockNew = true;
    await scanAndSay(); await wait(1500);
    expect(document.querySelector('[data-node-locked]')).not.toBeNull();
    // From here too the old box is one tap away.
    expect(button('Tilbage til den gamle boks')).toBeTruthy();
    await wait(60_000);
    // That way leads to the old box's own page, not back into a flow that connects to nothing.
    button('Tilbage til den gamle boks')!.click(); await tick(); await wait(1500);
    expect(document.querySelector('[data-switch-box]')).toBeNull();
    expect(document.querySelector('[data-box-switch="undone"]')).not.toBeNull();
  });

  it('a link opened with the camera of the phone asks the same one question', async () => {
    const { box, count } = await host(IPHONE);
    box.inbox = 'bitsov://pair/from-camera'; await wait(1500);
    document.querySelector<HTMLButtonElement>('[data-review-pairing]')!.click(); await tick();
    expect(h1()).toBe('Skift til denne boks?');
    expect(document.querySelector('[data-pairing-link-screen]')).toBeNull();
    expect(count('remote_access_connect')).toBe(0);
    button('Fortryd')!.click(); await tick();
    expect(document.querySelector('[data-switch-box], [data-pairing-link-banner]:not([data-box-switch])')).toBeNull();
    expect(count('remote_access_connect')).toBe(0);
  });
});

describe('the person on this phone decides, and the page says only what the host answered', () => {
  const plain = async (box: { instant: boolean }) => { box.instant = true; await scanAndSay(); };

  it('a box that gives access at once is compared by its code; no is honoured, yes switches', async () => {
    for (const yes of [false, true]) {
      const { box, count, calls } = await host(IPHONE);
      await plain(box); await wait(1500);
      expect(screen()).toBe('fingerprint');
      expect(document.querySelector('.phone-fingerprint')?.textContent).toBe('bbbbbbbb…bbbbbbbb');
      button(yes ? 'De er ens' : 'De er ikke ens')!.click(); await tick(); await wait(1500);
      expect(screen()).toBe(yes ? 'done' : 'start');
      expect(count('remote_access_keep_old')).toBe(yes ? 0 : 1);
      expect(calls.filter(([c]) => c === 'remote_access_confirm_box').map(([, a]) => a)).toEqual(yes ? [{ seen: 'bbbbbbbb…bbbbbbbb' }] : []);
      dispose?.(); document.body.innerHTML = '';
    }
  });

  it('four words need a yes here and an approval there', async () => {
    const { box, calls } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    button('De er ens')!.click(); await tick(); await wait(1500);
    expect(calls.filter(([c]) => c === 'remote_access_confirm_box').map(([, a]) => a)).toEqual([{ seen: 'en to tre fire' }]);
    expect(h1()).toBe('Godkend nu på computeren');
    expect(button('De er ens')).toBeUndefined();
    expect(button('De er ikke ens')).toBeTruthy();
    box.approved = true; await wait(3000);
    expect(screen()).toBe('done');
  });

  it.each(['De er ikke ens', 'Annuller'])('%s after the host has settled says so, and offers to leave the new box', async no => {
    const { box, count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    // Settled a moment ago; the page has not read it yet.
    box.settled = true;
    button(no)!.click(); await tick(); await wait(1500);
    expect(h1()).toBe('Telefonen har allerede skiftet');
    expect(document.body.textContent).not.toContain('bruger stadig din gamle boks');
    document.querySelector<HTMLButtonElement>('[data-phone-already-forget]')!.click(); await tick();
    expect(document.querySelector('[data-phone-forget-confirm]')).not.toBeNull();
    expect(count('remote_access_forget')).toBe(0);
    button('Ja, glem den')!.click(); await tick(); await wait(1500);
    expect(count('remote_access_forget')).toBe(1);
    // No box is saved now: a first pairing, with nothing said about an old box.
    expect(h1()).toBe('Forbind til din boks');
  });

  it('an unanswered no claims nothing', async () => {
    const { box } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    box.keepFails = true;
    button('Annuller')!.click(); await tick(); await wait(1500);
    expect(document.querySelector('.phone-toast')?.textContent).toBe('BitSov kunne ikke finde ud af, hvilken boks der er i brug. Prøv igen.');
    expect(document.body.textContent).not.toContain('bruger stadig din gamle boks');
  });

  it('an error page gives way when the host confirms the new box behind it, also without Face ID', async () => {
    const { box, count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    button('De er ens')!.click(); await tick();
    box.error = { kind: 'busy', detail: '' }; await wait(1500);
    expect(h1()).toBe('Din boks er optaget');
    box.noDeviceKey = true; box.error = null; box.settled = true; box.box_switch = null; await wait(1500);
    expect(screen()).toBe('done');
    expect(count('remote_access_keep_old')).toBe(0);
  });

  it('a link opened by a page or another app waits for a tap and ends nothing', async () => {
    const { box, count, calls } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    box.error = { kind: 'unreachable', detail: '' }; await wait(1500);
    const previews = count('remote_access_preview');
    box.inbox = 'bitsov://pair/from-a-page'; await wait(3000);
    expect(h1()).toBe('Kan ikke nå din boks');
    expect([count('remote_access_keep_old'), count('remote_access_preview')]).toEqual([0, previews]);
    button('Annuller')!.click(); await tick(); await wait(1500);
    expect(screen()).toBe('start');
    expect(count('remote_access_preview')).toBe(previews);
    expect(document.querySelectorAll('[data-phone-incoming]').length).toBe(1);
    button('Brug det link')!.click(); await tick();
    expect(screen()).toBe('replace');
    expect(calls.filter(([c]) => c === 'remote_access_preview').pop()![1]).toEqual({ link: 'bitsov://pair/from-a-page' });
  });

  it.each([['another box', 'bbbbbbbb…bbbbbbbb', 'Skift til denne boks?'], ['the same box', 'aaaaaaaa…aaaaaaaa', 'Par denne boks igen?']])('with the old box silent since the start, %s is told apart', async (_what, scanned, title) => {
    const { box } = await host(IPHONE, null, scanned);
    box.down = true; await wait(1500);
    box.inbox = 'bitsov://pair/new'; await wait(1500);
    document.querySelector<HTMLButtonElement>('[data-review-pairing]')!.click(); await tick();
    expect(h1()).toBe(title);
    if (scanned.startsWith('b')) expect(document.querySelector('[data-switch-boxes]')!.children[1].textContent).toBe('Stuenaaaaaaaa…aaaaaaaa');
  });

  it('a page loaded again in the middle of a switch finds its words', async () => {
    await host(IPHONE, 'pending'); await wait(3000);
    expect(screen()).toBe('words');
    expect([...document.querySelectorAll('[data-pair-word]')].map(e => e.textContent)).toEqual(['en', 'to', 'tre', 'fire']);
  });

  it('a box that refused this phone leads to the same flow, with no form', async () => {
    const { box } = await host(IPHONE);
    box.refused = true; box.ready = false; await wait(1500);
    expect(document.querySelector('form[data-remote-access]')).toBeNull();
    document.querySelector<HTMLButtonElement>('[data-pair-again]')!.click(); await tick();
    expect(document.querySelector('[data-switch-box] [data-phone-onboarding="start"]')).not.toBeNull();
  });
});

describe('the second round', () => {
  const openFlow = async () => {
    await openBoxPage();
    document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
  };

  it('a payment without an answer is named before the switch, on the phone and on a computer', async () => {
    const line = 'En betaling på den gamle boks har ikke noget endeligt svar endnu. Den bliver hos den boks og sendes aldrig igen herfra.';
    for (const open of [true, false]) {
      const { box } = await host(IPHONE);
      box.openPayment = open; await wait(1500);
      scanner.scan.mockResolvedValue({ content: 'bitsov://pair/new' });
      await openFlow(); button('Scan koden med kameraet')!.click(); await tick();
      expect(screen()).toBe('replace');
      expect(document.querySelector('[data-switch-open-payment]')?.textContent).toBe(open ? line : undefined);
      dispose?.(); document.body.innerHTML = '';
      const root = document.createElement('div'); document.body.append(root);
      dispose = render(() => <PairAnotherNode currentNodeId={() => OLD} onPreview={async () => ({ endpoint: 'x:1', node_id_fingerprint: 'y' }) as never} onReplace={async () => ({}) as never} openPayment={() => open} />, root);
      document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
      const field = root.querySelector<HTMLInputElement>('#pair-another-link')!;
      field.value = 'bitsov://pair/new'; field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      const form = root.querySelector<HTMLFormElement>('form[data-remote-access]')!;
      form.requestSubmit(); await tick(); form.requestSubmit(); await tick();
      expect(root.querySelector('[data-pair-another-confirm]')).not.toBeNull();
      expect(document.querySelector('[data-switch-open-payment]')?.textContent).toBe(open ? line : undefined);
      dispose?.(); document.body.innerHTML = '';
    }
  });

  it('with no box saved, a four-word code answered with access is compared here', async () => {
    for (const yes of [true, false]) {
      const { box, calls, count } = await host(IPHONE);
      box.saved = null; box.instant = true; await wait(1500);
      scanner.scan.mockResolvedValue({ content: 'bitsov://pair/new' });
      await openFlow(); button('Scan koden med kameraet')!.click(); await tick(); await wait(1500);
      expect(screen()).toBe('fingerprint');
      expect(h1()).toBe('Er det boksens kode på computeren?');
      expect(document.querySelector('.phone-fingerprint')?.textContent).toBe('bbbbbbbb…bbbbbbbb');
      button(yes ? 'De er ens' : 'De er ikke ens')!.click(); await tick(); await wait(1500);
      expect(calls.filter(([c]) => c === 'remote_access_confirm_box').map(([, a]) => a)).toEqual(yes ? [{ seen: 'bbbbbbbb…bbbbbbbb' }] : []);
      expect(count('remote_access_forget')).toBe(yes ? 0 : 1);
      expect(screen()).toBe(yes ? 'done' : 'start');
      dispose?.(); document.body.innerHTML = '';
    }
  });

  it('a first pairing that waits for its comparison is found again after a start', async () => {
    const { box } = await host(IPHONE);
    box.saved = null; box.firstCompare = true; box.id = NEW; await wait(1500);
    expect(screen()).toBe('fingerprint');
    button('De er ens')!.click(); await tick(); await wait(1500);
    expect(screen()).toBe('done');
  });

  it('a flow opened as a first pairing turns into a switch when the host says it is one', async () => {
    const { box } = await host(IPHONE);
    box.saved = null; await wait(1500);
    await openFlow();
    box.box_switch = 'compare'; await wait(1500);
    expect(document.querySelector('[data-switch-box]')).not.toBeNull();
    // Both ways out now belong to a switch: nothing is forgotten.
    expect(document.querySelector('[data-phone-forget]')).toBeNull();
  });

  it('a link opened while a box does not answer is there to tap, and the tap starts it', async () => {
    const { box, calls, count } = await host(IPHONE);
    box.refuse = { kind: 'unreachable', detail: '' };
    await scanAndSay();
    expect(h1()).toBe('Kan ikke nå din boks');
    box.inbox = 'bitsov://pair/from-camera'; await wait(1500);
    expect(h1(), 'nothing ends without a tap').toBe('Kan ikke nå din boks');
    button('Brug det link')!.click(); await tick();
    expect(screen()).toBe('replace');
    expect(calls.filter(([c]) => c === 'remote_access_preview').pop()![1]).toEqual({ link: 'bitsov://pair/from-camera' });
    expect(document.querySelector('[data-phone-incoming]')).toBeNull();
    expect(count('remote_access_forget')).toBe(0);
  });

  it('Cancel works while the new box is being reached', async () => {
    const { box, count } = await host(IPHONE);
    let answer!: () => void;
    box.hold = new Promise<void>(resolve => { answer = resolve; });
    await scanAndSay(); await wait(2000);
    expect(screen()).toBe('connecting');
    button('Annuller')!.click(); await tick();
    expect(count('remote_access_keep_old')).toBeGreaterThan(0);
    answer(); await tick(); await wait(1500);
    expect([box.id, document.querySelector('[data-switch-box]')]).toEqual([OLD, null]);
  });

  it('an approval that came first is said on the words, and does not run out', async () => {
    const { box } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    expect(h1()).not.toBe('Godkendt på computeren');
    box.approved = true; await wait(3000);
    expect(h1()).toBe('Godkendt på computeren');
    await wait(6 * 60_000);
    expect(screen()).toBe('words');
    button('De er ens')!.click(); await tick(); await wait(1500);
    expect(screen()).toBe('done');
  });
});

describe('after a start, and on a Mac', () => {
  it.each([['words', 'en to tre fire', 'pending'], ['code', 'bbbbbbbb…bbbbbbbb', 'compare']] as const)('a Mac asks for a yes to the %s before the old box is replaced', async (what, seen, step) => {
    for (const yes of [true, false]) {
      const { box, calls, count } = await host(MAC, step);
      if (what === 'words') box.words = seen;
      await wait(1500);
      expect(document.querySelector('[data-box-switch-seen]')?.textContent).toBe(seen);
      button(yes ? 'De er ens' : 'De er ikke ens')!.click(); await tick(); await wait(1500);
      expect(calls.filter(([c]) => c === 'remote_access_confirm_box').map(([, a]) => a)).toEqual(yes ? [{ seen }] : []);
      expect(count('remote_access_keep_old')).toBe(yes ? 0 : 1);
      if (!yes) expect(document.querySelector('[data-box-switch="undone"]')).not.toBeNull();
      dispose?.(); document.body.innerHTML = '';
    }
  });

  it('a no said in the join itself brings the old box back on a Mac', async () => {
    const { box, count } = await host(MAC, 'pending');
    box.box_switch = 'refused'; await wait(1500); await tick();
    expect(count('remote_access_keep_old')).toBe(1);
  });

  it('on a Mac with no box before, a no to the code leaves the new one', async () => {
    const { box, count } = await host(MAC);
    box.saved = null; box.firstCompare = true; await wait(1500);
    expect(document.querySelector('[data-box-switch-seen]')?.textContent).toBe('bbbbbbbb…bbbbbbbb');
    button('De er ikke ens')!.click(); await tick(); await wait(1500);
    expect([count('remote_access_forget'), count('remote_access_keep_old')]).toEqual([1, 0]);
    expect(document.querySelector('[data-box-switch-seen]')).toBeNull();
  });

  it('a Mac whose way back came too late is told so', async () => {
    const { box } = await host(MAC, 'pending');
    box.settled = true;
    button('Tilbage til den gamle boks')!.click(); await tick();
    box.box_switch = null; await wait(1500);
    expect(document.querySelector('[data-box-switch="settled"] p')?.textContent).toBe('Den nye boks var allerede bekræftet. Vil du tilbage, skal du have en ny kode fra den gamle.');
  });
  it.each([IPHONE, MAC])('an app that was stopped in a switch says once that the old box is in use', async agent => {
    await host(agent, 'undone');
    expect(document.querySelector('[data-box-switch="undone"] p')?.textContent).toBe('Skiftet blev ikke færdigt. Du bruger stadig din gamle boks.');
  });
  it('a Mac on a box that is not confirmed offers the way back', async () => {
    const { box, count } = await host(MAC, 'pending');
    expect(document.querySelector('[data-box-switch="pending"] p')?.textContent).toBe('Den nye boks er ikke bekræftet endnu. Din gamle boks er gemt så længe.');
    button('Tilbage til den gamle boks')!.click(); await tick(); await wait(1500);
    expect(count('remote_access_keep_old')).toBe(1);
    expect(box.id).toBe(OLD);
    expect(document.querySelector('[data-box-switch="undone"]')).not.toBeNull();
  });
  it('the form says which box is in use when the new one could not be reached', async () => {
    setLanguagePref('da');
    const root = document.createElement('div'); document.body.append(root);
    dispose = render(() => <PairAnotherNode currentNodeId={() => OLD} onPreview={async () => ({ endpoint: 'x:1', node_id_fingerprint: 'y' }) as never}
      onReplace={async () => { throw { kind: 'unreachable', detail: 'remote_unreachable' }; }} />, root);
    root.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click();
    const input = root.querySelector<HTMLInputElement>('#pair-another-link')!;
    input.value = 'bitsov://pair/new'; input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const form = root.querySelector<HTMLFormElement>('form[data-remote-access]')!;
    form.requestSubmit(); await tick(); form.requestSubmit(); await tick();
    root.querySelector<HTMLButtonElement>('[data-pair-another-confirm-yes]')!.click(); await tick();
    expect(root.querySelector('[data-pair-another-still-old]')?.textContent).toBe('Denne app bruger stadig din gamle boks.');
  });
});

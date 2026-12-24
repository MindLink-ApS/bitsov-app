import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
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
async function host(agent: string, box_switch: 'pending' | 'undone' | null = null, scanned = 'bbbbbbbb…bbbbbbbb') {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  setLanguagePref('da');
  const box = { id: box_switch === 'pending' ? NEW : OLD, box_switch, approved: false, ready: true, refuse: null as ConnectionError | null, error: null as ConnectionError | null, refused: false, lockNew: false, hold: null as Promise<void> | null, inbox: null as string | null };
  const calls: [string, any][] = [];
  const invoke = async (cmd: string, args?: any) => {
    calls.push([cmd, args]);
    if (cmd === 'node_status') { const locked = box.lockNew && box.id === NEW; return { phone_setup: false, ready: box.ready && !locked, locked, typed_unlock_supported: false, unlock_state: 'no-password', node_id: box.id, error: null, returning: true, box_switch: box.box_switch, connection_error: box.error }; }
    if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, remote: true, state: box.refused ? 'failed' : 'paired', reason: box.refused ? 'no' : null, refused: box.refused, scopes: ['read'], hosted_by: 'Stuen', trust_acknowledged_node_id: OLD };
    if (cmd === 'pairing_link_take') { const link = box.inbox; box.inbox = null; return link; }
    if (cmd === 'remote_access_preview') return { first_run: false, second_device: true, endpoint: 'new-box:443', node_id_fingerprint: scanned, hosted_by: 'Kontoret' };
    if (cmd === 'remote_access_connect') { if (box.refuse) throw box.refuse; if (box.hold) await box.hold; box.id = NEW; box.box_switch = 'pending'; return { restart_required: false, endpoint: 'x', node_id_fingerprint: 'y' }; }
    if (cmd === 'remote_access_keep_old') { box.id = OLD; box.box_switch = 'undone'; box.error = null; box.refused = false; box.ready = true; return; }
    if (cmd === 'device_key_status') return { available: true, delegation_supported: true, second_device: true, state: 'none' };
    if (cmd === 'join_device') {
      if (box.approved) { box.box_switch = null; return { state: 'done', second_device: true }; }
      return args.input.action === 'status' || args.input.action === 'cancel' ? { state: 'idle', second_device: true } : { state: 'waiting', second_device: true, words: ['en', 'to', 'tre', 'fire'], expires_at: Date.now() / 1000 + 300 };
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
async function scanAndSay() {
  scanner.scan.mockResolvedValue({ content: 'bitsov://pair/new' });
  document.querySelector<HTMLButtonElement>('[data-tab="node"]')!.click(); await tick();
  document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
  button('Scan koden med kameraet')!.click(); await tick();
  button('Skift boks')!.click(); await tick();
}

describe('a phone in the middle of a switch', () => {
  it('words that differ go back to the old box and say so', async () => {
    const { count } = await host(IPHONE);
    await scanAndSay(); await wait(3000);
    expect(screen()).toBe('words');
    expect(document.querySelector('[data-phone-forget]')).toBeNull();
    button('De er ikke ens')!.click(); await tick(); await wait(1500);
    expect(h1()).toBe('Stoppet. Intet blev tilføjet.');
    expect(still()).toBe(STILL);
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
    box.approved = true; await wait(3000);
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
    document.querySelector<HTMLButtonElement>('[data-tab="node"]')!.click(); await tick();
    document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
    button('Scan koden med kameraet')!.click(); await tick();
    const boxes = document.querySelector('[data-switch-boxes]')!;
    expect([...boxes.children].map(e => e.textContent)).toEqual(['Nu', 'Stuen' + 'aaaaaaaa…aaaaaaaa', 'Ny', 'Kontoret' + 'bbbbbbbb…bbbbbbbb']);
    expect(document.querySelector('[data-phone-face]')!.textContent).not.toContain('new-box');
  });

  it('the box in use, scanned again, is not called a switch', async () => {
    const { count } = await host(IPHONE, null, 'aaaaaaaa…aaaaaaaa');
    scanner.scan.mockResolvedValue({ content: 'bitsov://pair/same' });
    document.querySelector<HTMLButtonElement>('[data-tab="node"]')!.click(); await tick();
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
    box.lockNew = false; await wait(3000);
    expect(screen()).toBe('words');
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

describe('after a start, and on a Mac', () => {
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

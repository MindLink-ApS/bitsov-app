import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { Onboarding } from '../src/onboarding/Onboarding';
import { PhoneOnboarding, type PhoneOnboardingProps } from '../src/onboarding/PhoneOnboarding';
import { INITIAL_PAIRING, PairingLinkFormatError, type ConnectionError } from '../src/onboarding/pairing';

// A phone that already has a box scans a new code: the scan goes on by itself, one question comes
// before the switch, and until the answer (or a refused new link) the old box is not touched.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const scanner = vi.hoisted(() => ({ scan: vi.fn(), cancel: vi.fn(async () => {}), checkPermissions: vi.fn(async () => 'granted'), requestPermissions: vi.fn(async () => 'granted') }));
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' }, ...scanner }));

const LINK = 'bitsov://pair/new-box-secret';
const OLD = 'aa'.repeat(32), NEW = 'bb'.repeat(32);
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.(); dispose = undefined; document.body.innerHTML = '';
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); setLanguagePref('system');
  scanner.scan.mockReset(); scanner.checkPermissions.mockResolvedValue('granted'); scanner.requestPermissions.mockResolvedValue('granted');
});
const tick = async () => { for (let i = 0; i < 90; i++) await Promise.resolve(); };
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text && !b.closest('[inert]'));
const screen = () => document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding');
const h1 = () => document.querySelector('[data-phone-face] h1')?.textContent;

type Opts = { second?: boolean; refuse?: ConnectionError; preview?: ConnectionError; sameBox?: boolean; pending?: boolean };
/** The app on a phone that is paired and trusted, with the pairing form's page open. */
/** The page where another box is chosen: behind You on a phone, in the settings elsewhere. */
async function openBoxPage() {
  if (!document.querySelector('[data-phone-tab="you"]')) { document.querySelector<HTMLButtonElement>('[data-tab="node"]')!.click(); return tick(); }
  for (const at of ['[data-phone-tab="you"]', '[data-you-row="box"]', '[data-you-row="change"]']) { document.querySelector<HTMLButtonElement>(at)!.click(); await tick(); }
}
async function pairedPhone(opts: Opts = {}) {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
  setLanguagePref('da');
  const box = { pending: false, id: OLD, ready: true, approved: false, trusted: [OLD] as string[] };
  const calls: [string, any][] = [];
  const invoke = vi.fn(async (cmd: string, args?: any) => {
    calls.push([cmd, args]);
    if (cmd === 'node_status') return { phone_setup: false, ready: box.ready, node_id: box.id, error: null, box_switch: box.pending ? 'pending' : null };
    if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, remote: true, state: 'paired', scopes: ['read'], trust_acknowledged_node_id: box.trusted.includes(box.id) ? box.id : null };
    if (cmd === 'pairing_link_take') return null;
    if (cmd === 'remote_access_preview') { if (opts.preview) throw opts.preview; return { first_run: false, second_device: opts.second === true, endpoint: 'new-box:443', node_id_fingerprint: 'bbbb…bbbb' }; }
    if (cmd === 'remote_access_connect') { if (opts.refuse) throw opts.refuse; if (!opts.sameBox) box.id = NEW; box.pending = opts.second === true; return { restart_required: false, endpoint: 'new-box:443', node_id_fingerprint: 'bbbb…bbbb' }; }
    if (cmd === 'device_key_status') return { available: true, delegation_supported: opts.second === true, second_device: opts.second === true, state: box.id === OLD && opts.pending ? 'pending' : 'none' };
    if (cmd === 'join_device') {
      if (box.approved) { box.pending = false; return { state: 'done', second_device: true }; }
      return args.input.action === 'status' ? { state: 'idle', second_device: true } : { state: 'waiting', second_device: true, words: ['en', 'to', 'tre', 'fire'], expires_at: Date.now() / 1000 + 300 };
    }
    if (cmd === 'trust_acknowledge') { box.trusted.push(args.node_id); return true; }
    throw new Error('unavailable');
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const root = document.createElement('div'); document.body.append(root);
  dispose = render(() => <App />, root);
  await tick(); await vi.advanceTimersByTimeAsync(1500); await tick();
  await openBoxPage();
  const named = (cmd: string) => calls.filter(([c]) => c === cmd);
  return { box, calls, named };
}
async function openAndScan(code = LINK) {
  scanner.scan.mockResolvedValueOnce({ content: code });
  document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
  button('Scan koden med kameraet')!.click(); await tick();
}

describe('"Par en anden boks" on a phone that has a box', () => {
  it('goes from the scan straight to the one question, with nothing sent and the link never shown', async () => {
    const { named } = await pairedPhone();
    await openAndScan();
    expect(screen()).toBe('replace');
    expect(h1()).toBe('Skift til denne boks?');
    const line = document.querySelector('[data-phone-face] .phone-line')!.textContent!;
    for (const said of ['gamle boks', 'beskeder og penge bliver', 'ny kode']) expect(line).toContain(said);
    expect([...document.querySelectorAll('[data-phone-face] button')].map(b => b.textContent)).toEqual(['Skift boks', 'Fortryd']);
    expect(named('remote_access_connect')).toHaveLength(0);
    expect(document.querySelector('[data-switch-box] input')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain('new-box-secret');
    // The shell is kept, but out of reach, under the question.
    expect(document.querySelector('[data-app-screen]')!.hasAttribute('inert')).toBe(true);
    await vi.advanceTimersByTimeAsync(6000); await tick();
    expect(screen()).toBe('replace');
    expect(named('remote_access_connect')).toHaveLength(0);
  });

  it('two taps after the scan: Skift boks, De er ens. The old box is in use until the codes are compared', async () => {
    const { box, named } = await pairedPhone();
    await openAndScan();
    button('Skift boks')!.click(); await tick();
    expect(screen()).toBe('fingerprint');
    expect(document.querySelector('.phone-fingerprint')?.textContent).toBe('bbbb…bbbb');
    expect(named('remote_access_connect')).toHaveLength(0);
    button('De er ens')!.click(); await tick();
    expect(named('remote_access_connect').map(([, a]) => a)).toEqual([{ link: LINK, compared: 'bbbb…bbbb' }]);
    await vi.advanceTimersByTimeAsync(3000); await tick();
    expect(screen()).toBe('done');
    button('Åbn BitSov')!.click(); await tick();
    // The new box is a new trust boundary: its own question still comes.
    expect(document.querySelector('[data-switch-box]')).toBeNull();
    expect(document.querySelector('[data-phone-trust]')).not.toBeNull();
    expect(box.trusted).toEqual([OLD]);
    expect(named('remote_access_forget')).toHaveLength(0);
  });

  it.each([false, true])('a second-device link shows the four words after the switch and waits for the computer (same box: %s)', async sameBox => {
    const { box, named } = await pairedPhone({ second: true, sameBox });
    await openAndScan();
    expect(named('join_device').filter(([, a]) => a.input.action !== 'status')).toHaveLength(0);
    button('Skift boks')!.click(); await tick();
    await vi.advanceTimersByTimeAsync(3000); await tick();
    expect(screen()).toBe('words');
    expect([...document.querySelectorAll('[data-pair-word]')].map(e => e.textContent)).toEqual(['en', 'to', 'tre', 'fire']);
    box.approved = true;
    await vi.advanceTimersByTimeAsync(3000); await tick();
    expect(screen()).toBe('done');
  });

  it('Fortryd goes back to the page it came from and changes nothing', async () => {
    const { named } = await pairedPhone({ pending: true });
    await openAndScan();
    button('Fortryd')!.click(); await tick();
    expect(document.querySelector('[data-switch-box]')).toBeNull();
    expect(document.querySelector('[data-app-screen]')!.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('[data-pair-another-open]'));
    for (const cmd of ['remote_access_connect', 'remote_access_forget', 'pairing_retry']) expect(named(cmd), cmd).toHaveLength(0);
    expect(named('join_device').filter(([, a]) => a.input.action === 'cancel')).toHaveLength(0);
  });

  it('codes that differ stop the switch, keep the old box and say so', async () => {
    const { named } = await pairedPhone();
    await openAndScan();
    button('Skift boks')!.click(); await tick();
    button('De er ikke ens')!.click(); await tick();
    expect(screen()).toBe('start');
    expect(document.querySelector('.phone-toast')?.textContent).toBe('Stoppet. Telefonen bruger stadig din gamle boks.');
    for (const cmd of ['remote_access_connect', 'remote_access_forget']) expect(named(cmd), cmd).toHaveLength(0);
  });

  it('a switch the host refuses keeps the old box: the way on is the same link again, never a retry of the old box', async () => {
    const { named } = await pairedPhone({ second: true, refuse: { kind: 'busy', detail: '' } });
    await openAndScan();
    button('Skift boks')!.click(); await tick();
    await vi.advanceTimersByTimeAsync(3000); await tick();
    expect(h1()).toBe('Din boks er optaget');
    // Its code was never used, so no new scan is asked for.
    button('Prøv igen')!.click(); await tick();
    expect(named('remote_access_connect').map(([, a]) => a.link)).toEqual([LINK, LINK]);
    expect(scanner.scan).toHaveBeenCalledTimes(1);
    for (const cmd of ['pairing_retry', 'remote_access_forget']) expect(named(cmd), cmd).toHaveLength(0);
  });

  it('a code that has run out says so, and can be left', async () => {
    const { named } = await pairedPhone({ preview: { kind: 'expired', detail: '' } });
    await openAndScan();
    expect(h1()).toBe('Linket virker ikke længere');
    button('Annuller')!.click(); await tick();
    expect(document.querySelector('[data-switch-box]')).toBeNull();
    expect(named('remote_access_forget')).toHaveLength(0);
  });

  it('a code from something else says it is not a BitSov code, without showing it', async () => {
    await pairedPhone();
    await openAndScan('https://example.org/private-thing');
    expect(h1()).toBe('Det er ikke en BitSov-kode');
    expect(document.documentElement.outerHTML).not.toContain('private-thing');
  });

  it('a camera that is not allowed says where to allow it', async () => {
    await pairedPhone();
    scanner.checkPermissions.mockResolvedValue('denied'); scanner.requestPermissions.mockResolvedValue('denied');
    document.querySelector<HTMLButtonElement>('[data-pair-another-open]')!.click(); await tick();
    button('Scan koden med kameraet')!.click(); await tick();
    expect(h1()).toBe('BitSov kan ikke bruge kameraet');
    expect(button('Åbn Indstillinger')).toBeTruthy();
    expect(button('Annuller')).toBeTruthy();
  });
});

describe('the phone flow itself', () => {
  const mount = (extra: Partial<PhoneOnboardingProps> = {}) => {
    const props: PhoneOnboardingProps = {
      status: () => ({ ready: true, node_id: OLD, error: null }), pairing: () => ({ ...INITIAL_PAIRING, remote: true, state: 'paired' }),
      device: () => ({ available: true, delegation_supported: true, state: 'pending', fingerprint: null, owner_action: null, expires_at_ms: null }) as never,
      locale: 'da', scan: vi.fn().mockResolvedValue(LINK), preview: vi.fn().mockResolvedValue({ second_device: true, endpoint: 'new:443', node_id_fingerprint: 'BBBB' }),
      connect: vi.fn().mockResolvedValue({}), retry: vi.fn().mockResolvedValue(undefined), forget: vi.fn().mockResolvedValue(undefined),
      beginJoin: vi.fn(), join: vi.fn().mockResolvedValue({ state: 'waiting', words: ['a', 'b', 'c', 'd'], expires_at: Date.now() / 1000 + 300 }),
      openSettings: vi.fn(), openTailscale: vi.fn(), onDone: vi.fn(), replacing: () => true, onKeepBox: vi.fn(), ...extra,
    };
    dispose = render(() => <PhoneOnboarding {...props} />, document.body);
    return props;
  };
  it('never takes the box still in use for the new one, nor its errors, nor offers to forget it', async () => {
    const [error, setError] = createSignal<ConnectionError | null>(null);
    const props = mount({ status: () => ({ ready: true, node_id: OLD, error: null, connection_error: error() }) });
    await tick();
    expect(screen()).toBe('start');
    expect(h1()).toBe('Par en anden boks');
    setError({ kind: 'unreachable', detail: '' }); await tick();
    expect(screen()).toBe('start');
    expect(document.querySelector('[data-phone-forget]')).toBeNull();
    expect(document.body.textContent).not.toContain(OLD);
    expect(props.join).not.toHaveBeenCalled();
    button('Annuller')!.click(); await tick();
    expect(props.onKeepBox).toHaveBeenCalledOnce();
    expect(props.join).not.toHaveBeenCalled();
  });
  it('a phone without a box is not asked: its scan goes on as before', async () => {
    const props = mount({ replacing: undefined, status: () => ({ ready: false, node_id: null, error: null }), pairing: () => INITIAL_PAIRING, device: () => null });
    button('Scan koden med kameraet')!.click(); await tick();
    expect(props.connect).toHaveBeenCalledExactlyOnceWith(LINK);
  });
  it.each([
    ['cancelled', 'Scanningen blev afbrudt. Intet er ændret.'],
    [{ message: 'cancelled' }, 'Scanningen blev afbrudt. Intet er ændret.'],
    [new Error('camera broke: private'), 'Koden kunne ikke læses. Prøv igen, eller indsæt linket i stedet.'],
  ])('says in words why a scan gave nothing: %s', async (error, said) => {
    mount({ scan: vi.fn().mockRejectedValue(error) });
    button('Scan koden med kameraet')!.click(); await tick();
    expect(screen()).toBe('start');
    expect(document.querySelector('.phone-toast')?.textContent).toBe(said);
  });
  it('says so when the scan is stopped with its own Cancel', async () => {
    mount({ scan: () => new Promise(() => {}), cancelScan: vi.fn().mockResolvedValue(undefined) });
    button('Scan koden med kameraet')!.click(); await tick();
    button('Annuller')!.click(); await tick();
    expect(document.querySelector('.phone-toast')?.textContent).toBe('Scanningen blev afbrudt. Intet er ændret.');
  });
});

describe('the form on a computer names each cause too', () => {
  it.each([
    [Object.assign(new Error('x'), { kind: 'cancelled' }), 'Scanningen blev afbrudt. Intet er gemt.'],
    [Object.assign(new Error('x'), { kind: 'camera' }), 'BitSov må ikke bruge kameraet. Tillad det i Systemindstillinger → Anonymitet og sikkerhed → Kamera, eller indsæt linket.'],
    [new PairingLinkFormatError('x'), 'Det er ikke en BitSov-kode. Scan koden, som din boks viser.'],
    [new Error('private'), 'Koden kunne ikke læses. Prøv igen, eller indsæt linket i stedet.'],
  ])('%s', async (error, said) => {
    setLanguagePref('da');
    dispose = render(() => <Onboarding formOnly selectedTarget="network" status={() => ({ ready: false, node_id: null, error: null })} pairing={() => INITIAL_PAIRING}
      trustAck={() => false} onRetry={() => {}} mobile={false} phone={false} onScanRemote={vi.fn().mockRejectedValue(error)} />, document.body);
    document.querySelector<HTMLButtonElement>('[data-scan-pairing-qr]')!.click(); await tick();
    expect(document.querySelector('[data-soft-summary]')?.textContent).toBe(said);
  });
});

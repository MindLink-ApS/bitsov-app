import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneOnboarding, type PhoneOnboardingProps } from '../src/onboarding/PhoneOnboarding';
import { INITIAL_PAIRING, type ConnectionError, type NodeStatus } from '../src/onboarding/pairing';

// The new code is on the computer next to the person. A stale, expired or used code is answered
// with a new scan first, the box is never dropped without being asked, Cancel is in plain view,
// and every stale screen says once that a wrong phone clock can cause it.

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); });
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name);
const primaries = () => [...document.querySelectorAll('button.primary')].map(b => b.textContent);
const screen = () => document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding');
const CLOCK = {
  en: 'Is the phone’s date and time right? A wrong time can make the code expire.',
  da: 'Passer telefonens dato og tid? En forkert tid kan få koden til at udløbe.',
};
function mount(extra: Partial<PhoneOnboardingProps> = {}) {
  const props: PhoneOnboardingProps = {
    status: () => ({ ready: false, node_id: null, error: null }), pairing: () => INITIAL_PAIRING,
    device: () => null, locale: 'en', scan: vi.fn().mockResolvedValue('bitsov://pair/synthetic'),
    preview: vi.fn().mockResolvedValue({ second_device: true, endpoint: 'box:443', node_id_fingerprint: 'ABCD' }),
    connect: vi.fn().mockResolvedValue({ endpoint: 'box:443', node_id_fingerprint: 'ABCD', restart_required: false }),
    retry: vi.fn().mockResolvedValue(undefined), forget: vi.fn().mockResolvedValue(undefined),
    beginJoin: vi.fn().mockResolvedValue({ state: 'waiting', words: ['alpha', 'beta', 'gamma', 'delta'], expires_at: Date.now()/1000 + 300 }),
    join: vi.fn().mockResolvedValue({ state: 'idle', second_device: true }), openSettings: vi.fn().mockResolvedValue(undefined),
    openTailscale: vi.fn().mockResolvedValue(undefined), onDone: vi.fn(), ...extra,
  };
  dispose = render(() => <PhoneOnboarding {...props} />, document.body);
  return props;
}
const failedWith = (kind: ConnectionError['kind'], locale = 'en') => mount({
  locale, pairing: () => ({ ...INITIAL_PAIRING, remote: true }),
  status: () => ({ ready: false, node_id: null, error: null, connection_error: { kind, detail: '' } as ConnectionError }),
});

it.each([
  ['expired', 'en', 'Scan again', 'Paste new link'],
  ['used', 'en', 'Scan again', 'Paste new link'],
  ['expired', 'da', 'Scan igen', 'Indsæt nyt link'],
] as const)('an %s code (%s) offers Scan again first, and it opens the scanner', async (kind, locale, again, paste) => {
  const props = failedWith(kind, locale); await tick();
  expect(primaries()).toEqual([again]);
  // Paste stays, as the quiet second way.
  expect(button(paste)).toBeTruthy();
  expect(button(paste)!.classList.contains('primary')).toBe(false);
  button(again)!.click(); await tick();
  expect(props.scan).toHaveBeenCalledOnce();
  expect(props.preview).toHaveBeenCalledWith('bitsov://pair/synthetic');
});

it('a code the box refuses, or that expired on preview, also offers Scan again first', async () => {
  const [pairing, setPairing] = createSignal(INITIAL_PAIRING);
  const props = mount({ pairing });
  button('Scan the code with the camera')!.click(); await tick();
  setPairing({ ...INITIAL_PAIRING, remote: true, state: 'failed', refused: true, reason: 'x' }); await tick();
  expect(primaries()).toEqual(['Scan again']);
  dispose?.(); document.body.innerHTML = '';
  const next = mount({ preview: vi.fn().mockRejectedValueOnce('This pairing link expired 5 minutes ago.').mockResolvedValue({ second_device: true, endpoint: 'box:443', node_id_fingerprint: 'ABCD' }) });
  button('Scan the code with the camera')!.click(); await tick();
  expect(primaries()).toEqual(['Scan again']);
  button('Scan again')!.click(); await tick();
  expect(next.scan).toHaveBeenCalledTimes(2);
  expect(props.forget).not.toHaveBeenCalled();
});

it.each(['expired', 'used', 'clock'] as const)('scanning again after an %s code never forgets the saved box', async kind => {
  const props = failedWith(kind); await tick();
  button('Scan again')!.click(); await tick();
  expect(props.scan).toHaveBeenCalledOnce();
  expect(props.forget).not.toHaveBeenCalled();
});

it('a timed-out comparison scans the new code without forgetting the box', async () => {
  const join = vi.fn().mockRejectedValueOnce({ code: 'enrollment_restart', message: 'x' }).mockResolvedValue({ state: 'idle', second_device: true });
  const props = mount({
    status: () => ({ ready: true, node_id: 'box', error: null }),
    pairing: () => ({ ...INITIAL_PAIRING, remote: true, state: 'paired' }),
    device: () => ({ available: true, delegation_supported: true, state: 'pending', fingerprint: null, owner_action: null, expires_at_ms: null }), join,
  });
  await tick();
  expect(primaries()).toEqual(['Scan the new code']);
  button('Scan the new code')!.click(); await tick();
  expect(join).toHaveBeenCalledWith({ action: 'cancel' });
  expect(props.scan).toHaveBeenCalledOnce();
  expect(props.forget).not.toHaveBeenCalled();
});

it('a timed-out comparison the box still holds as pending: Paste new link ends it before the link is read', async () => {
  const order: string[] = [];
  const join = vi.fn(async (input: { action: string }) => {
    order.push(input.action);
    if (order.length === 1) throw { code: 'enrollment_restart', message: 'x' };
    return { state: 'idle' as const, second_device: true };
  });
  vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: vi.fn().mockResolvedValue('bitsov://pair/pasted') } });
  const props = mount({
    status: () => ({ ready: true, node_id: 'box', error: null }),
    pairing: () => ({ ...INITIAL_PAIRING, remote: true, state: 'paired' }),
    device: () => ({ available: true, delegation_supported: true, state: 'pending', fingerprint: null, owner_action: null, expires_at_ms: null }), join,
  });
  vi.mocked(props.preview).mockImplementation(async () => { order.push('preview'); return new Promise(() => {}); });
  await tick();
  expect(primaries()).toEqual(['Scan the new code']);
  button('Paste new link')!.click(); await tick(); await tick();
  expect(order.slice(1)).toEqual(['cancel', 'preview']);
  expect(props.forget).not.toHaveBeenCalled();
});

it.each([['en', 'Cancel'], ['da', 'Annuller']] as const)('Cancel is in plain view on the scanner, while connecting, on the words and on a stale screen (%s)', async (locale, cancel) => {
  const visibleCancel = () => [...document.querySelectorAll('button')].filter(b => b.textContent === cancel && !b.closest('details'));
  // Scanner.
  let props = mount({ locale, scan: () => new Promise(() => {}), cancelScan: vi.fn().mockResolvedValue(undefined) });
  button(locale === 'en' ? 'Scan the code with the camera' : 'Scan koden med kameraet')!.click(); await tick();
  expect(screen()).toBe('scanner');
  expect(visibleCancel()).toHaveLength(1);
  visibleCancel()[0].click(); await tick();
  expect(props.cancelScan).toHaveBeenCalledOnce();
  expect(screen()).toBe('start');
  dispose?.(); document.body.innerHTML = '';
  // Connecting, then the four words.
  const [status, setStatus] = createSignal<NodeStatus>({ ready: false, node_id: null, error: null });
  const [pairing, setPairing] = createSignal(INITIAL_PAIRING);
  props = mount({ locale, status, pairing, connect: vi.fn(() => new Promise<never>(() => {})),
    device: () => ({ available: true, delegation_supported: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }) });
  button(locale === 'en' ? 'Scan the code with the camera' : 'Scan koden med kameraet')!.click(); await tick();
  expect(screen()).toBe('connecting');
  expect(visibleCancel()).toHaveLength(1);
  dispose?.(); document.body.innerHTML = '';
  props = mount({ locale, status, pairing,
    device: () => ({ available: true, delegation_supported: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }) });
  button(locale === 'en' ? 'Scan the code with the camera' : 'Scan koden med kameraet')!.click(); await tick();
  setPairing({ ...INITIAL_PAIRING, remote: true, state: 'paired' });
  setStatus({ ready: true, node_id: 'box', error: null }); await tick();
  expect(screen()).toBe('words');
  expect(visibleCancel()).toHaveLength(1);
  dispose?.(); document.body.innerHTML = '';
  // A stale screen: Cancel leaves it and keeps the box.
  props = failedWith('used', locale); await tick();
  expect(visibleCancel()).toHaveLength(1);
  visibleCancel()[0].click(); await tick();
  expect(screen()).toBe('start');
  expect(props.forget).not.toHaveBeenCalled();
});

it.each(['en', 'da'] as const)('the clock line is said on stale screens only (%s)', async locale => {
  const line = () => document.querySelector('[data-phone-clock-hint]')?.textContent;
  for (const kind of ['expired', 'used'] as const) {
    failedWith(kind, locale); await tick();
    expect(line(), kind).toBe(CLOCK[locale]);
    // One plain line, said once.
    expect(document.body.textContent!.split(CLOCK[locale])).toHaveLength(2);
    dispose?.(); document.body.innerHTML = '';
  }
  for (const kind of ['unreachable', 'busy', 'tailscale', 'other'] as const) {
    failedWith(kind, locale); await tick();
    expect(line(), kind).toBeUndefined();
    dispose?.(); document.body.innerHTML = '';
  }
  // The start screen and the wait say nothing about the clock either.
  mount({ locale, connect: vi.fn(() => new Promise<never>(() => {})) }); await tick();
  expect(line()).toBeUndefined();
  button(locale === 'en' ? 'Scan the code with the camera' : 'Scan koden med kameraet')!.click(); await tick();
  expect(screen()).toBe('connecting');
  expect(line()).toBeUndefined();
  expect(document.body.textContent).not.toContain(CLOCK[locale]);
});

/** The four words were shown and their time ran out: the phone still holds that started enrolment. */
async function timedOutComparison(join: PhoneOnboardingProps['join'] = vi.fn().mockResolvedValue({ state: 'idle', second_device: true })) {
  vi.useFakeTimers();
  const props = mount({
    status: () => ({ ready: true, node_id: 'box', error: null }),
    pairing: () => ({ ...INITIAL_PAIRING, remote: true, state: 'paired' }),
    device: () => ({ available: true, delegation_supported: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }), join,
    beginJoin: vi.fn().mockResolvedValue({ state: 'waiting', words: ['alpha', 'beta', 'gamma', 'delta'], expires_at: Date.now()/1000 - 1 }),
  });
  await tick();
  expect(screen()).toBe('words');
  await vi.advanceTimersByTimeAsync(1600);
  expect(primaries()).toEqual(['Scan the new code']);
  return props;
}

it('after a timed-out comparison, Paste new link ends that attempt and reads the new link', async () => {
  const readText = vi.fn().mockResolvedValue('bitsov://pair/pasted');
  vi.stubGlobal('navigator', { ...navigator, clipboard: { readText } });
  const props = await timedOutComparison();
  button('Paste new link')!.click(); await tick();
  // The clipboard is read in the tap itself.
  expect(readText).toHaveBeenCalledOnce();
  expect(props.join).toHaveBeenCalledWith({ action: 'cancel' });
  await tick();
  expect(props.preview).toHaveBeenCalledWith('bitsov://pair/pasted');
  expect(props.forget).not.toHaveBeenCalled();
});

it('Cancel pressed while Scan again is still ending the old attempt does not open the scanner', async () => {
  let release!: () => void;
  const join = vi.fn((input: { action: string }) => input.action === 'cancel'
    ? new Promise<{ state: 'idle' }>(r => { release = () => r({ state: 'idle' }); })
    : Promise.resolve({ state: 'idle' as const, second_device: true }));
  const props = await timedOutComparison(join);
  button('Scan the new code')!.click(); await tick();
  expect(join).toHaveBeenCalledWith({ action: 'cancel' });
  // The old attempt is still ending; Cancel leaves for the start.
  const cancel = [...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel' && !b.closest('details'))!;
  cancel.click(); await tick();
  expect(screen()).toBe('start');
  release(); await tick();
  expect(props.scan).not.toHaveBeenCalled();
  expect(screen()).toBe('start');
});

describe('Cancel while Paste new link is still waiting', () => {
  // The old attempt is still ending (its cancel at the box is out) when Cancel is pressed.
  async function pasteThenCancel(clipboardFirst: boolean) {
    let releaseRetire!: () => void;
    const join = vi.fn((input: { action: string }) => input.action === 'cancel'
      ? new Promise<{ state: 'idle' }>(r => { releaseRetire = () => r({ state: 'idle' }); })
      : Promise.resolve({ state: 'idle' as const, second_device: true }));
    let releaseClipboard!: () => void;
    const clip = new Promise<string>(r => { releaseClipboard = () => r('bitsov://pair/pasted'); });
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: vi.fn(() => clip) } });
    const props = await timedOutComparison(join);
    button('Paste new link')!.click(); await tick();
    expect(join).toHaveBeenCalledWith({ action: 'cancel' });
    // (a) the clipboard has not answered yet, or (b) it has, and the link waits for the old attempt.
    if (!clipboardFirst) { releaseClipboard(); await tick(); }
    const cancel = [...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel' && !b.closest('details'))!;
    cancel.click(); await tick();
    expect(screen()).toBe('start');
    releaseClipboard(); releaseRetire(); await tick(); await vi.advanceTimersByTimeAsync(2000); await tick();
    return props;
  }

  it.each([['the clipboard', true], ['the old attempt ending', false]] as const)('while waiting on %s: no link is read and the start screen stays', async (_what, clipboardFirst) => {
    const props = await pasteThenCancel(clipboardFirst);
    expect(props.preview).not.toHaveBeenCalled();
    expect(props.connect).not.toHaveBeenCalled();
    expect(screen()).toBe('start');
  });
});

it('Cancel on the scanner: a link the camera returns afterwards is not read', async () => {
  let give!: (link: string) => void;
  const props = mount({ scan: () => new Promise<string>(r => { give = r; }), cancelScan: vi.fn().mockResolvedValue(undefined) });
  button('Scan the code with the camera')!.click(); await tick();
  expect(screen()).toBe('scanner');
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel' && !b.closest('details'))!.click(); await tick();
  expect(screen()).toBe('start');
  give('bitsov://pair/late'); await tick();
  expect(props.preview).not.toHaveBeenCalled();
  expect(screen()).toBe('start');
});

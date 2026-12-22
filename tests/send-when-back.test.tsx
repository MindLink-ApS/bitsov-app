import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { createTypedText } from '../src/control/typedText';
import { BACK_HOLD_MS, BACK_KEEP_MS, BACK_PER_FRIEND, backState, createBackWatch, refusedAsOffline } from '../src/control/sendWhenBack';

// A message typed while a contact is offline waits on its card, unpaid, and is never sent by
// itself. When they have been back for 20 s the card asks for one press at the price read now.
const A = 'a'.repeat(64);
const OFFLINE = '/messages/first-contact/quote failed (400): Recipient is offline. A first-contact quote needs a connected node.';
const quote = { kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 };
let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const area = () => $<HTMLTextAreaElement>('[data-composer] textarea')!;
const type = (text: string) => { area().value = text; area().dispatchEvent(new Event('input', { bubbles: true })); };
const cards = () => [...mount.querySelectorAll<HTMLElement>('[data-unsent="back"]')];

function offlineSource() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const state = { online: false };
  const peers = source.peers.bind(source);
  source.peers = async () => (await peers()).map((p) => (p.node_id === A ? { ...p, connected: state.online } : p));
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => (state.online ? quote : { ...quote, send_unavailable: `Quote unavailable: ${OFFLINE}` });
  source.send = vi.fn(async () => { throw new Error('unused'); }) as never;
  return { source, state };
}
async function open(source: ReturnType<typeof offlineSource>['source']) {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
  $<HTMLElement>(`[data-track="peer:${A}"]`)!.click();
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
}
async function keep(text: string) {
  type(text);
  await vi.waitFor(() => expect($('[data-send-when-back]')).not.toBeNull());
  $<HTMLButtonElement>('[data-send-when-back]')!.click();
}
/** They come back: the next peer poll sees them, then they stay for the hold. */
async function comeBack(state: { online: boolean }) {
  state.online = true;
  await vi.advanceTimersByTimeAsync(16_000);
  await vi.advanceTimersByTimeAsync(BACK_HOLD_MS + 6_000);
}

describe('send when back (pure)', () => {
  it('waits, is back only after the hold, and ends at its deadline', () => {
    expect(backState(1_000_000, null, 0)).toBe('waiting');
    expect(backState(1_000_000, 100, 100 + BACK_HOLD_MS - 1)).toBe('waiting');
    expect(backState(1_000_000, 100, 100 + BACK_HOLD_MS)).toBe('back');
    expect(backState(1_000_000, 100, 1_000_000)).toBe('expired');
    expect(BACK_KEEP_MS).toBe(72 * 60 * 60 * 1000);
  });
  it('counts a return from the first connected read, and starts again after a drop', () => {
    createRoot((done) => {
      const w = createBackWatch();
      w.observe([{ node_id: 'x', connected: true }], 10);
      w.observe([{ node_id: 'x', connected: true }], 20);
      expect(w.since('x')).toBe(10);
      w.observe([{ node_id: 'x', connected: false }], 30);
      expect(w.since('x')).toBeNull();
      w.observe([{ node_id: 'x', connected: true }], 40);
      expect(w.since('x')).toBe(40);
      done();
    });
  });
  it('reads a contact the same whatever case its id comes in', () => {
    createRoot((done) => {
      const w = createBackWatch();
      w.observe([{ node_id: 'ABCDEF', connected: true }], 10);
      expect(w.since('abcdef')).toBe(10);
      expect(w.since('ABCDEF')).toBe(10);
      done();
    });
  });
  it('knows the offline refusal in the node’s and the host’s words, nothing else', () => {
    expect(refusedAsOffline({ message: OFFLINE })).toBe(true);
    expect(refusedAsOffline({ message: 'They’re offline. Nothing was sent or paid.' })).toBe(true);
    expect(refusedAsOffline({ message: 'De er offline. Intet blev sendt eller betalt.' })).toBe(true);
    expect(refusedAsOffline({ message: 'The price changed. Nothing was sent.' })).toBe(false);
  });
});

describe('send when back', () => {
  it('keeps the message unpaid, and once they are back asks for one press at the price read now', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { source, state } = offlineSource();
    await open(source);
    await keep('see you soon');
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].dataset.back).toBe('waiting');
    expect(cards()[0].textContent).toContain('see you soon');
    expect(cards()[0].textContent).toContain('Waiting for Robin to be back · nothing paid');
    expect(area().value).toBe('');
    expect($('[data-back-send]')).toBeNull();
    // Connected for less than the hold: still waiting, and nothing goes by itself.
    state.online = true;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(cards()[0].dataset.back).toBe('waiting');
    await vi.advanceTimersByTimeAsync(BACK_HOLD_MS + 6_000);
    await vi.waitFor(() => expect($('[data-back-send]')).not.toBeNull());
    expect(cards()[0].dataset.back).toBe('back');
    expect(cards()[0].textContent).toContain('Robin is back.');
    expect(source.send).not.toHaveBeenCalled();
    // The price on the card is the one Send caps at now; the press sends at exactly that.
    const msat = Number($('[data-back-send]')!.dataset.backSend);
    expect(msat).toBeGreaterThan(0);
    expect($('[data-back-send]')!.textContent).toMatch(/^Send now · at most /);
    $<HTMLButtonElement>('[data-back-send]')!.click();
    await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
    const args = (source.send as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
    expect(args[0]).toBe(A);
    expect(args[2]).toBe('see you soon');
    expect(args[3]).toBe(msat);
  });

  it('gone again at the press: refused unpaid, the card waits for them again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { source, state } = offlineSource();
    await open(source);
    await keep('later then');
    await comeBack(state);
    await vi.waitFor(() => expect($('[data-back-send]')).not.toBeNull());
    source.send = vi.fn(async () => { throw { code: 'not_dispatched', message: 'They’re offline. Nothing was sent or paid.' }; }) as never;
    $<HTMLButtonElement>('[data-back-send]')!.click();
    await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('later then');
    expect(mount.querySelector('[data-unsent="refused"]')).toBeNull();
    expect(area().value).toBe('');
  });

  it(`keeps at most ${BACK_PER_FRIEND} for one contact, and says so`, async () => {
    const { source } = offlineSource();
    await open(source);
    for (let i = 0; i <= BACK_PER_FRIEND; i++) await keep(`note ${i}`);
    expect(cards()).toHaveLength(BACK_PER_FRIEND);
    expect(area().value).toBe(`note ${BACK_PER_FRIEND}`);
    await vi.waitFor(() => expect($('[data-composer]')!.textContent).toContain(`${BACK_PER_FRIEND} messages already wait for Robin. Send or discard some first.`));
    expect(source.send).not.toHaveBeenCalled();
  });

  it('after three days offers no Send, only edit or discard', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { source, state } = offlineSource();
    await open(source);
    await keep('too late');
    vi.setSystemTime(Date.now() + BACK_KEEP_MS + 1_000);
    await comeBack(state);
    await vi.waitFor(() => expect(cards()[0].dataset.back).toBe('expired'));
    expect(cards()[0].textContent).toContain('Not sent: Robin was not back within 3 days · nothing paid');
    expect($('[data-back-send]')).toBeNull();
    expect(cards()[0].querySelector('[data-unsent-restore]')).not.toBeNull();
    expect(cards()[0].querySelector('[data-unsent-discard]')).not.toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  });

  it('in an empty chat, the line under Send speaks instead of the sentence about both Macs once words are typed', async () => {
    const C = 'c'.repeat(64);
    const { source } = offlineSource();
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($(`[data-track="peer:${C}"]`)).not.toBeNull());
    $<HTMLElement>(`[data-track="peer:${C}"]`)!.click();
    await vi.waitFor(() => expect($('[data-both-awake]')).not.toBeNull());
    type('hello there');
    await vi.waitFor(() => expect($('[data-send-when-back-line]')).not.toBeNull());
    expect($('[data-both-awake]')).toBeNull();
    type('');
    await vi.waitFor(() => expect($('[data-both-awake]')).not.toBeNull());
  });

  // Every way to send asks the same question at the moment of the press: offline means kept, unpaid.
  const ways: [string, () => void][] = [
    ['Enter in the field', () => area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))],
    ['the form being submitted', () => $<HTMLFormElement>('[data-composer]')!.closest('form')!.requestSubmit()],
    ['the button, as VoiceOver presses it', () => $<HTMLButtonElement>('[data-send-when-back]')!.click()],
  ];
  it.each(ways)('offline, %s keeps the message and pays nothing', async (_way, go) => {
    const { source } = offlineSource();
    await open(source);
    type('kept either way');
    await vi.waitFor(() => expect($('[data-send-when-back]')).not.toBeNull());
    go();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('kept either way');
    expect(area().value).toBe('');
    expect(source.send).not.toHaveBeenCalled();
  });

  it('a price read while they were online does not pay once the list says they are gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { source, state } = offlineSource();
    state.online = true;
    await open(source);
    type('cached price');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
    // They go; the price stays the one read while they were here.
    state.online = false;
    source.priceQuote = async () => quote;
    await vi.advanceTimersByTimeAsync(16_000);
    $<HTMLFormElement>('[data-composer]')!.closest('form')!.requestSubmit();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(source.send).not.toHaveBeenCalled();
  });

  it('two waiting cards with the same words, both pressed before either answer: both wait again when refused offline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { source, state } = offlineSource();
    await open(source);
    await keep('same words');
    await keep('same words');
    await comeBack(state);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-back-send]')).toHaveLength(2));
    const fails: ((e: unknown) => void)[] = [];
    source.send = vi.fn(() => new Promise((_ok, fail) => fails.push(fail))) as never;
    mount.querySelectorAll<HTMLButtonElement>('[data-back-send]')[0].click();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    await vi.waitFor(() => expect($('[data-back-send]')).not.toBeNull());
    $<HTMLButtonElement>('[data-back-send]')!.click();
    await vi.waitFor(() => expect(cards()).toHaveLength(0));
    await vi.waitFor(() => expect(fails).toHaveLength(1));
    const offline = { code: 'not_dispatched', message: 'They’re offline. Nothing was sent or paid.' };
    fails[0](offline);
    await vi.waitFor(() => expect(fails).toHaveLength(2));
    fails[1](offline);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(mount.querySelector('[data-unsent="refused"]')).toBeNull();
    expect(area().value).toBe('');
  });

  it('a card belongs to its box: refused offline after the app moved to another box, it waits on its own box, not the new one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const OTHER_BOX = 'e'.repeat(64);
    const { source, state } = offlineSource();
    const typed = createTypedText();
    const [own, setOwn] = createSignal<string | null>(SAMPLE_OWN_ID);
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} typed={typed} active ready error={null} ownId={own()} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
    $<HTMLElement>(`[data-track="peer:${A}"]`)!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    await keep('for this box only');
    await comeBack(state);
    await vi.waitFor(() => expect($('[data-back-send]')).not.toBeNull());
    const fails: ((e: unknown) => void)[] = [];
    source.send = vi.fn(() => new Promise((_ok, fail) => fails.push(fail))) as never;
    $<HTMLButtonElement>('[data-back-send]')!.click();
    await vi.waitFor(() => expect(fails).toHaveLength(1));
    setOwn(OTHER_BOX);
    fails[0]({ code: 'not_dispatched', message: 'They’re offline. Nothing was sent or paid.' });
    await vi.advanceTimersByTimeAsync(100);
    const chat = `peer:${A}`;
    expect(typed.cards(OTHER_BOX, chat)).toHaveLength(0);
    await vi.waitFor(() => expect(typed.cards(SAMPLE_OWN_ID.toLowerCase(), chat).filter((c) => c.why === 'back').map((c) => c.text)).toEqual(['for this box only']));
  });
});

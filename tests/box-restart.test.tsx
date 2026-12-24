import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { boxCause } from '../src/control/boxCause';
import { boxEndLine, type BoxEnd } from '../src/control/boxEnd';
import { callEndLine } from '../src/control/callEnd';
import { createCallEngine, IDLE, type CallDeps, type CallView } from '../src/control/call';
import { ControlCenter } from '../src/control/Shell';
import { nodePill } from '../src/control/state';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { CallQuote } from '../src/control/types';
import { appDa } from '../src/appCopy';
import { keepsThroughPolls } from './keepsThroughPolls';
import { setLanguagePref, t } from '../src/i18n';
import { START_STUCK_MS } from '../src/onboarding/BoxStarting';

// A box that ended: said only as far as it is known, one thing to press at most, and a press
// is one call to the host, which makes the one start.
const START: BoxEnd[] = ['tries', 'closed', 'not_started', 'disk', 'port', 'other_box'];
const QUIT: BoxEnd[] = ['busy', 'newer', 'updated', 'password', 'key_missing', 'moved', 'data', 'config'];

let dispose: (() => void) | undefined;
let mount: HTMLElement;
let status: Record<string, unknown>;
let calls: string[];
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
const poll = () => vi.advanceTimersByTimeAsync(1600);

beforeEach(() => { vi.useFakeTimers(); setLanguagePref('da'); mount = document.createElement('div'); document.body.appendChild(mount); });
afterEach(() => { dispose?.(); dispose = undefined; mount.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); setLanguagePref('en'); });

async function open(end: BoxEnd | null, more: object = {}) {
  calls = [];
  status = { ready: false, node_id: null, error: null, local_setup_needed: false, returning: true, box_slow: false, box_stopped: true, box_end: end, ...more };
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: async (cmd: string) => {
    calls.push(cmd);
    if (cmd === 'node_status') return structuredClone(status);
    if (cmd === 'pairing_status') return { state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: false, bootstrap: null };
    if (cmd === 'app_quit') return null;
    if (cmd === 'box_start_again') { status = { ...status, box_end: 'starting' }; return null; }
    throw new Error(`unexpected ${cmd}`);
  } });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  dispose = render(() => <App />, mount);
  await vi.advanceTimersByTimeAsync(10);
}
const page = () => $('[data-box-starting]')!;
const said = () => page().querySelector('[role="status"]')!.textContent;

describe('the start page', () => {
  it('says only that the box is starting at first, then that it stopped, with nothing to press', async () => {
    await open('starting');
    expect(page().dataset.boxStarting).toBe('starting');
    expect(page().textContent).not.toMatch(/stop/i);
    expect(page().querySelector('button')).toBeNull();
    status = { ...status, box_end: 'again' };
    await poll();
    expect(said()).toBe('Din boks stoppede. BitSov starter den igen.');
    expect(page().querySelector('button')).toBeNull();
    await vi.advanceTimersByTimeAsync(START_STUCK_MS);
    expect(said()).toBe('Din boks stoppede. BitSov starter den igen.');
    expect($('[data-app-quit]')).not.toBeNull();
  });

  it('its title is the line\'s own: one that ended is not running, one that never came up did not start', async () => {
    const title = async (end: BoxEnd) => { await open(end); const said = $('[data-box-starting] h1')!.textContent; dispose?.(); dispose = undefined; return said; };
    for (const end of ['closed', 'tries'] as const) expect(await title(end), end).toBe('Din boks kører ikke');
    for (const end of ['not_started', 'not_opened', 'data', 'disk'] as const) expect(await title(end), end).toBe('Din boks startede ikke');
  });

  it.each(START)('%s: one button, which asks the host once', async (end) => {
    await open(end);
    expect(said()).toBe(boxEndLine(end));
    const buttons = page().querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe('Start boksen igen');
    buttons[0].click();
    buttons[0].click();
    await poll();
    expect(calls.filter((c) => c === 'box_start_again')).toHaveLength(1);
    expect(page().dataset.boxStarting).toBe('starting');
  });

  it.each(QUIT)('%s: starting again is not offered', async (end) => {
    await open(end);
    expect(said()).toBe(boxEndLine(end));
    expect($('[data-box-start-again]')).toBeNull();
    expect(page().querySelectorAll('button')).toHaveLength(1);
    expect($('[data-app-quit]')).not.toBeNull();
  });

  it('a box whose key was not opened: another try, then the truth, and the details to copy; never quit, never delete', async () => {
    const write = vi.fn(async (_: string) => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write }, permissions: undefined });
    // As a launch leaves it: no process was ever there.
    await open('not_opened', { box_stopped: false, error: 'Keychain access was cancelled or unavailable (-6).' });
    expect(said()).toBe(appDa.boxEndNotOpened);
    const at = (words: string) => said()!.indexOf(words);
    expect(at('Åbn låget')).toBeGreaterThan(0);
    expect(at('start boksen igen')).toBeLessThan(at('åbner nøglen ikke længere'));
    expect(at('Intet er slettet. Slet ikke BitSov, og begynd ikke forfra.')).toBeGreaterThan(0);
    expect(said()).not.toMatch(/afslut/i);
    expect($('[data-app-quit]')).toBeNull();
    $('[data-help-copy]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledTimes(1);
    $('[data-box-start-again]')!.click();
    await poll();
    expect(calls.filter((c) => c === 'box_start_again')).toHaveLength(1);
    expect(page().dataset.boxStarting).toBe('starting');
  });
});

describe('a poll', () => {
  it('leaves the page of a box that could not be started as the person left it', async () => {
    await open('not_started', { error: 'node start failed' });
    $<HTMLDetailsElement>('[data-start-detail]')!.open = true;
    $('[data-box-start-again]')!.focus();
    await keepsThroughPolls(mount, poll);
  });
});

describe('while the app is open', () => {
  it('every end has words of its own', () => {
    for (const lang of ['da', 'en'] as const) {
      setLanguagePref(lang);
      expect(new Set([...START, ...QUIT, 'again' as const, 'not_opened' as const].map(boxEndLine)).size).toBe(16);
    }
  });

  it('a taken port is named once, and another BitSov only when it answers at the box\'s address', () => {
    expect(appDa.boxEndOtherBox.startsWith('En anden BitSov kører allerede på denne computer.')).toBe(true);
    expect(appDa.boxEndPort).not.toContain('BitSov');
    setLanguagePref('en');
    expect(boxEndLine('port')).not.toContain('BitSov');
  });

  it('a box that came from another Mac is never offered a second start, and somebody to call is named', () => {
    setLanguagePref('da');
    for (const end of ['moved', 'key_missing'] as const) expect(boxEndLine(end)).toMatch(/to steder\. Ring til den, der inviterede dig\.$/);
    expect(boxEndLine('busy')).toContain('Genstart computeren');
  });

  it('a crash is a box that is starting, then one that is started again, and a stopped one only when it stays so', () => {
    const at = { stopped: true, live: false, ready: false, overview: null };
    expect(boxCause({ ...at, end: 'starting' })).toBe('starting');
    expect(boxCause({ ...at, stopped: false, end: 'again' })).toBe('again');
    expect(boxCause({ ...at, end: 'tries' })).toBe('stopped');
    const pill = { ready: false, error: null, overview: null, link: null, nowMs: 0 } as const;
    expect(nodePill({ ...pill, stopped: true, restarting: true })).toEqual({ tone: 'idle', text: appDa.uiStartingNode, live: false });
    expect(nodePill({ ...pill, stopped: true }).tone).toBe('err');
  });

  it('the notice over the messages has the reason and the one button', async () => {
    const start = vi.fn(async () => {});
    dispose = render(() => <ControlCenter source={sampleSource()} active ready={false} live={false} boxStopped boxEnd="disk" onStartBox={start}
      error={null} ownId={SAMPLE_OWN_ID} firstRun={null} fund={() => null} />, mount);
    await vi.advanceTimersByTimeAsync(50);
    const notice = $('[data-money-notice]')!;
    expect(notice.textContent).toContain(appDa.boxEndDisk);
    notice.querySelector<HTMLButtonElement>('[data-box-start-again]')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('a box that has ended', () => {
  it('is not asked for its overview, also not by "Try again"', async () => {
    const base = sampleSource();
    const nodeOverview = vi.fn(base.nodeOverview);
    dispose = render(() => <ControlCenter source={{ ...base, nodeOverview }} active ready={false} live={false} boxStopped boxEnd="tries" onStartBox={async () => {}}
      error={null} ownId={SAMPLE_OWN_ID} firstRun={null} fund={() => null} />, mount);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(nodeOverview).not.toHaveBeenCalled();
  });
});

describe('a call when the box ends', () => {
  it('one still waiting for its approval opens nothing when a late yes comes', async () => {
    let yes!: (v: boolean) => void;
    const signal = vi.fn();
    const getUserMedia = vi.fn();
    const views: CallView[] = [];
    const setups: (string | null)[] = [];
    const quote: CallQuote = { offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
      block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 3_600_000, minutes_payable: true };
    const engine = createCallEngine({ nameOf: () => 'Maya', quote: async () => ({ ok: true, value: quote }), signal, getUserMedia, peerConnection: vi.fn(),
      authorize: () => new Promise<boolean>((resolve) => { yes = resolve; }), onView: (v: CallView) => { views.push(v); }, onSetup: (s: { peer: string } | null) => { setups.push(s?.peer ?? null); }, onStreams: () => {}, now: () => Date.now(),
    } as unknown as CallDeps);
    const placed = engine.place('a'.repeat(64), 'audio', quote);
    await vi.advanceTimersByTimeAsync(5);
    expect(setups).toEqual(['a'.repeat(64)]);
    engine.boxStopped();
    // The engine's one set-up is over: the page's "Calling…" goes, and the next Ring is free.
    expect(setups).toEqual(['a'.repeat(64), null]);
    expect(engine.ringSetup()).toBeNull();
    yes(true);
    await placed;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(signal).not.toHaveBeenCalled();
    expect(views.some((v) => v.phase === 'calling')).toBe(false);
    void engine.place('b'.repeat(64), 'audio', quote);
    await vi.advanceTimersByTimeAsync(5);
    expect(engine.ringSetup()?.peer).toBe('b'.repeat(64));
    engine.boxStopped();
  });

  it('ends at once, says why, and neither pays nor asks for anything', async () => {
    let view: CallView = IDLE;
    const A = 'a'.repeat(64);
    const quote: CallQuote = { offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
      block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 3_600_000, minutes_payable: true };
    const signal = vi.fn(async (_peer: string, kind: number) => ({ ok: true as const, value: { operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1,
      total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 } }));
    const endCall = vi.fn();
    const closeAdmission = vi.fn(async () => ({}));
    const onMissed = vi.fn();
    let waitingCards: CallView[] = [];
    const pay = vi.fn();
    const track = { kind: 'audio', enabled: true, stop: vi.fn() };
    const engine = createCallEngine({
      routed: true, callLimitMinutes: () => 60, nameOf: () => 'Maya', quote: async () => ({ ok: true, value: quote }), signal, endCall, closeAdmission, onMissed,
      onWaiting: (views: CallView[]) => { waitingCards = views; },
      minutes: { status: vi.fn(async () => ({ ok: true, value: null })), hold: vi.fn(() => new Promise(() => {})), pay },
      getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }),
      peerConnection: () => {
        const conn = { connectionState: 'new', localDescription: null as unknown };
        return Object.assign(conn, { iceGatheringState: 'complete', iceConnectionState: 'new', addTrack: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'x' }),
          setLocalDescription: async (d: unknown) => { conn.localDescription = d; }, getStats: async () => new Map(), close: () => {},
          addEventListener: () => {}, removeEventListener: () => {} });
      },
      onView: (v: CallView) => { view = v; }, onStreams: () => {}, now: () => Date.now(), newCallId: () => '0123456789abcdef0123456789abcdef',
    } as unknown as CallDeps);
    await engine.place(A, 'audio', quote);
    expect(view.phase).toBe('ringing');
    // A second person rings meanwhile and waits.
    await engine.receive({ sender: 'b'.repeat(64), kind: 400, message_id: 'w', plaintext: JSON.stringify({ v: 1, call_id: 'f'.repeat(32), sdp: 'x', media: 'audio' }) } as never, '1'.repeat(64));
    expect(waitingCards.map((v) => v.phase)).toEqual(['incoming']);
    const sent = signal.mock.calls.length;
    expect(sent).toBe(1);
    engine.boxStopped();
    expect(view.phase).toBe('ended');
    expect(callEndLine(view, 'Maya').text).toBe(t('caCallEndBoxStopped'));
    expect(waitingCards.map((v) => [v.phase, callEndLine(v, 'Bo').text])).toEqual([['ended', t('caCallEndBoxStopped')]]);
    // Whatever a minute met in the same moment says less than the box being gone.
    expect(callEndLine({ ...view, minutes: { stop: { code: 'unpaid' } } } as unknown as CallView, 'Maya').text).toBe(t('caCallEndBoxStopped'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal.mock.calls).toHaveLength(sent);
    expect(endCall).not.toHaveBeenCalled();
    expect(closeAdmission).not.toHaveBeenCalled();
    expect(onMissed).not.toHaveBeenCalled();
    expect(pay).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    engine.boxStopped();
    expect(view.phase).toBe('ended');
  });
});

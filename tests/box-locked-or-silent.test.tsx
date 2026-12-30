/**
 * A locked box watches nothing and an off box answers nothing: neither can warn its owner. The
 * app counts itself, from what the box says in its lock status and from the box's own last
 * answer, and after a day it says so in plain words, with the one thing to press. The box is
 * blamed only for what is the box's: not for this device being off the net, not for the days
 * the app was closed, and never on the host's word "ready" alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { copy, setLanguagePref } from '../src/i18n';
import { resetTestMoneyForTests } from '../src/control/testMoney';
import {
  aDayOrMore, ASK_STEP_MS, ASKED_IN_VAIN_MS, askedInVain, BOX_DAY_MS, boxLastAnswered, boxLockedSince, boxSilentSince, noteBoxAnswered, noteBoxLocked, noteBoxUnlocked, resetBoxWatchForTests,
} from '../src/control/boxWatch';
import { OfflineNode } from '../src/control/OfflineNode';
import { thisDeviceWord } from '../src/control/boxCause';
import { clock, day } from '../src/control/format';
import { LockedNode } from '../src/onboarding/LockedNode';
import { waitFor } from './helpers/fake-clock';

const NODE = 'ab'.repeat(32);
const HOUR = 60 * 60 * 1000;
const LOCKED = {
  en: ['Your box is locked. Nobody is watching the money meanwhile. Unlock it today.', 'Unlock'],
  da: ['Din boks er låst. Imens holder ingen øje med pengene. Lås den op i dag.', 'Lås op'],
} as const;
const SILENT = {
  en: (time: string) => `Your box has not answered since ${time}. Is it on? Never pull its plug.`,
  da: (time: string) => `Din boks har ikke svaret siden ${time}. Er den tændt? Træk aldrig stikket ud på den.`,
} as const;
const TRY = { en: 'Try again', da: 'Prøv igen' } as const;

let dispose: (() => void) | undefined;
let host: HTMLElement;
beforeEach(() => { resetTestMoneyForTests(); resetBoxWatchForTests(); setLanguagePref('en'); localStorage.clear(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => {
  dispose?.(); dispose = undefined; host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); resetTestMoneyForTests(); resetBoxWatchForTests(); setLanguagePref('en'); localStorage.clear();
  online(true);
});
/** What this device itself says about being on the net, with the event a browser sends when it changes. */
function online(on: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => on });
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
}
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

type Reply = (args?: Record<string, unknown>) => unknown;
/** The app for real bitcoin, with the status its host reports for the box on another computer. */
function app(status: Record<string, unknown>, over: Record<string, Reply> = {}) {
  const calls: string[] = [];
  const replies: Record<string, Reply> = {
    node_status: () => ({ ready: false, node_id: NODE, error: null, mainnet_beta: true, ...status }),
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive'], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: NODE }),
    'plugin:event|listen': () => 1, 'plugin:event|unlisten': () => null,
    ...over,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: () => 1,
    invoke: async (cmd: string, args?: Record<string, unknown>) => { calls.push(cmd); const r = replies[cmd]; if (!r) throw new Error('unavailable'); return r(args); },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  dispose = render(() => <App />, host);
  return { calls };
}
const lockedBox = (sinceMs: number | null, extra: Record<string, unknown> = {}) => ({
  locked: true, unlock_state: 'ready', typed_unlock_supported: true, attempts_left: 20,
  ...(sinceMs === null ? {} : { locked_since: Math.floor(sinceMs / 1000) }), ...extra,
});

describe('a locked box', () => {
  it.each(['en', 'da'] as const)('locked for 25 hours: one line says so, with the one thing to press (%s)', async (lang) => {
    setLanguagePref(lang);
    app(lockedBox(Date.now() - 25 * HOUR));
    await vi.waitFor(() => expect($('[data-node-locked]')).not.toBeNull());
    expect($('[data-box-locked-day] p')?.textContent).toBe(LOCKED[lang][0]);
    expect($('[data-box-locked-day]')!.getAttribute('role')).toBe('alert');
    expect($('[data-box-locked-unlock]')?.textContent).toBe(LOCKED[lang][1]);
    // The same fact is not said a second time below, and nothing here names a channel or test money.
    expect($('[data-locked-unwatched]')).toBeNull();
    expect($('[data-box-locked-day]')!.textContent).not.toMatch(/kanal|channel|test money|testpenge/i);
  });

  it('locked for an hour: no warning yet, and the page says "today", the one rule everywhere', async () => {
    app(lockedBox(Date.now() - HOUR));
    await vi.waitFor(() => expect($('[data-node-locked]')).not.toBeNull());
    expect($('[data-box-locked-day]')).toBeNull();
    expect($('[data-locked-unwatched]')?.textContent).toBe('While locked, payments to you fail and open channels are not watched. Unlock today.');
    setLanguagePref('da');
    expect($('[data-locked-unwatched]')?.textContent).toBe('Mens boksen er låst, mislykkes betalinger til dig, og åbne kanaler bliver ikke overvåget. Lås op i dag.');
    for (const lang of ['en', 'da'] as const) expect(copy[lang].obLockedPaymentsFail).not.toMatch(/within a day|inden for et døgn/);
  });

  it('the warning’s button is this page’s own unlock: the password field where one is typed', async () => {
    app(lockedBox(Date.now() - 25 * HOUR));
    await vi.waitFor(() => expect($('[data-box-locked-unlock]')).not.toBeNull());
    $<HTMLButtonElement>('[data-box-locked-unlock]')!.click();
    await vi.waitFor(() => expect(document.activeElement).toBe($('#node-unlock-password')));
  });

  it('…and the device’s own check where the password is remembered', async () => {
    const onUnlock = vi.fn(async () => {});
    dispose = render(() => <LockedNode onUnlock={onUnlock} typedUnlockSupported={false} lockedADay />, host);
    $<HTMLButtonElement>('[data-box-locked-unlock]')!.click();
    await vi.waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  });

  it('where no password can be typed and none is saved, every press on the warning’s button asks the device again', async () => {
    const onUnlock = vi.fn(async () => { throw 'No password is saved on this device.'; });
    // The host said "no password": the page then opens its typing form, which this device does not have.
    dispose = render(() => <LockedNode onUnlock={onUnlock} typedUnlockSupported={false} state="no-password" lockedADay />, host);
    expect($('#node-unlock-password')).toBeNull();
    $<HTMLButtonElement>('[data-box-locked-unlock]')!.click();
    await vi.waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect($('[data-node-locked] [role="alert"]')?.textContent).toBe('No password is saved on this device.'));
    $<HTMLButtonElement>('[data-box-locked-unlock]')!.click();
    await vi.waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(2));
  });

  it('a device that cannot unlock gets the line and no button', () => {
    dispose = render(() => <LockedNode onUnlock={async () => {}} state="not-enrolled" lockedADay />, host);
    expect($('[data-box-locked-day] p')?.textContent).toBe(LOCKED.en[0]);
    expect($('[data-box-locked-unlock]')).toBeNull();
  });

  it('a box that does not say since when is counted from the app’s own first sight of it locked', async () => {
    noteBoxLocked(NODE, Date.now() - 25 * HOUR);
    app(lockedBox(null));
    await vi.waitFor(() => expect($('[data-box-locked-day] p')?.textContent).toBe(LOCKED.en[0]));
  });

  it('first seen locked now, and the box says nothing: no warning before a day has passed', async () => {
    app(lockedBox(null));
    await vi.waitFor(() => expect($('[data-node-locked]')).not.toBeNull());
    await vi.waitFor(() => expect(boxLockedSince(NODE, null)).not.toBeNull());
    expect($('[data-box-locked-day]')).toBeNull();
  });
});

describe('a box that does not answer', () => {
  const silentBox = { ready: false, node_id: null, paired_box: NODE, error: null, retry_after_secs: 30 };
  /** The app has asked in vain for a little longer than it must before it says anything about a day. */
  const askInVain = () => vi.advanceTimersByTimeAsync(ASKED_IN_VAIN_MS + 10_000);

  it.each(['en', 'da'] as const)('silent for 25 hours, and the app has itself asked in vain: since when, and the one thing to press (%s)', async (lang) => {
    vi.useFakeTimers();
    setLanguagePref(lang);
    const last = Date.now() - 25 * HOUR;
    noteBoxAnswered(NODE, last);
    app(silentBox);
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    await askInVain();
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT[lang](`${day(last)} ${clock(last)}`));
    expect($('[data-box-silent-day]')!.getAttribute('role')).toBe('alert');
    expect($('[data-offline-retry]')?.textContent).toBe(TRY[lang]);
    expect($('[data-node-offline]')!.textContent).not.toMatch(/Last seen|Sidst set/);
    expect($('[data-device-offline]')).toBeNull();
  });

  it('the first dial that fails after days with the app closed is no alarm: the box was not asked for a day', async () => {
    vi.useFakeTimers();
    const last = Date.now() - 50 * HOUR;
    noteBoxAnswered(NODE, last);
    let status: Record<string, unknown> = silentBox;
    app({}, { node_status: () => ({ mainnet_beta: true, ...status }) });
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(10_000);
    // The page as it always was: when it was last seen, and the usual button.
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline] time')?.getAttribute('datetime')).toBe(new Date(last).toISOString());
    expect($('[data-offline-retry]')?.textContent).toBe('Retry now');
    // The box answers a few seconds later: nothing was ever said about a day.
    status = { ready: true, node_id: NODE, error: null, box_answered_at: Math.floor(Date.now() / 1000) };
    await waitFor(() => expect($('[data-node-offline]')).toBeNull(), { timeout: 10_000 });
    // A later break starts its own wait: the minute already asked does not count twice.
    status = silentBox;
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull(), { timeout: 10_000 });
    await askInVain();
    expect($('[data-box-silent-day]')).toBeNull();
  });

  it.each(['en', 'da'] as const)('this device says it is off the net: the box is not blamed, and one line says to check this device (%s)', async (lang) => {
    vi.useFakeTimers();
    setLanguagePref(lang);
    const last = Date.now() - 25 * HOUR;
    noteBoxAnswered(NODE, last);
    online(false);
    app(silentBox);
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    await askInVain();
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-device-offline]')?.textContent).toBe(copy[lang].causeThisDeviceOffline.replace('{0}', thisDeviceWord()));
    expect($('[data-device-offline]')!.getAttribute('role')).toBe('status');
    // One fact, said once: the list below does not repeat it.
    expect($('[data-node-offline] ul')!.textContent).not.toContain(copy[lang].caCheckThisDeviceSNetworkConnection);
    expect($('[data-offline-retry]')?.textContent).toBe(lang === 'en' ? 'Retry now' : copy.da.caRetryNow);
    // Back on the net: the box is first asked for a minute, since nothing asked in vain so far was its doing.
    online(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect($('[data-device-offline]')).toBeNull();
    expect($('[data-box-silent-day]')).toBeNull();
    // It still does not answer: now it is the box.
    await askInVain();
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT[lang](`${day(last)} ${clock(last)}`));
  });

  it('a computer that slept was not asking: after it wakes, the box is asked for a minute before anything is said about a day', async () => {
    vi.useFakeTimers();
    const last = Date.now() - 2 * HOUR;
    noteBoxAnswered(NODE, last);
    app(silentBox);
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    // A short break before the lid is closed: asked in vain for half a minute.
    await vi.advanceTimersByTimeAsync(30_000);
    expect($('[data-box-silent-day]')).toBeNull();
    // Two days asleep: the clock moves on, and nothing was asked meanwhile.
    vi.setSystemTime(Date.now() + 48 * HOUR);
    await vi.advanceTimersByTimeAsync(10_000);
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline] time')?.getAttribute('datetime')).toBe(new Date(last).toISOString());
    // Awake and still no answer after the rest of the minute: it is said, with the time of the box's own last answer.
    await vi.advanceTimersByTimeAsync(40_000);
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT.en(`${day(last)} ${clock(last)}`));
  });

  it('"ready" from the host is no answer from the box: nothing is written down until the host says the box itself answered', async () => {
    vi.useFakeTimers();
    // Friday evening: the last answer. The computer then slept, and its host still says ready.
    const friday = Date.now() - 62 * HOUR;
    noteBoxAnswered(NODE, friday);
    let status: Record<string, unknown> = { ready: true, node_id: NODE, error: null };
    app({}, { node_status: () => ({ mainnet_beta: true, ...status }) });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(boxLastAnswered(NODE)).toBe(friday);
    // The host then finds that the box does not answer: the day is counted from Friday, and Friday is the time named.
    status = silentBox;
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull(), { timeout: 10_000 });
    await askInVain();
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT.en(`${day(friday)} ${clock(friday)}`));
    // An answer the host saw is written down, at the time the host gives for it.
    const answered = Math.floor(Date.now() / 1000) - 7;
    status = { ready: true, node_id: NODE, error: null, box_answered_at: answered };
    await waitFor(() => expect(boxLastAnswered(NODE)).toBe(answered * 1000), { timeout: 10_000 });
    expect($('[data-node-offline]')).toBeNull();
  });

  it('a locked box that says so has answered: its lock status counts', async () => {
    vi.useFakeTimers();
    const answered = Math.floor(Date.now() / 1000);
    app({ ...lockedBox(Date.now() - HOUR), node_id: null, paired_box: NODE, box_answered_at: answered });
    await waitFor(() => expect($('[data-node-locked]')).not.toBeNull());
    expect(boxLastAnswered(NODE)).toBe(answered * 1000);
  });

  it('silent for an hour: the page as before, with when it was last seen', async () => {
    vi.useFakeTimers();
    noteBoxAnswered(NODE, Date.now() - HOUR);
    app(silentBox);
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    await askInVain();
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline]')!.textContent).toMatch(/Last seen:/);
    expect($('[data-node-offline] time')).not.toBeNull();
    expect($('[data-offline-retry]')?.textContent).toBe('Retry now');
  });

  it('a box that never answered here, or another box’s last answer, starts no count', async () => {
    vi.useFakeTimers();
    noteBoxAnswered('cd'.repeat(32), Date.now() - 25 * HOUR);
    app(silentBox);
    await waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    await askInVain();
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline]')!.textContent).toMatch(/Last seen: unknown/);
  });

  it('the page says a silent day only when it is handed one, and never while this device is off the net', () => {
    const last = 1_800_000_000_000;
    dispose = render(() => <OfflineNode remote lastSeen={last} onRetry={() => {}} />, host);
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline] time')).not.toBeNull();
    dispose(); host.replaceChildren();
    dispose = render(() => <OfflineNode remote lastSeen={last} silentSince={last} onRetry={() => {}} />, host);
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT.en(`${day(last)} ${clock(last)}`));
    dispose(); host.replaceChildren();
    dispose = render(() => <OfflineNode remote lastSeen={last} silentSince={last} deviceOffline onRetry={() => {}} />, host);
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-device-offline]')).not.toBeNull();
    expect($('[data-node-offline] time')).not.toBeNull();
  });
});

describe('the count', () => {
  it('an answer is written down for the box that gave it, at most once a minute, and survives the app', () => {
    const t0 = 1_800_000_000_000;
    expect(boxLastAnswered(NODE)).toBeNull();
    noteBoxAnswered(NODE.toUpperCase(), t0);
    expect(boxLastAnswered(NODE)).toBe(t0);
    noteBoxAnswered(NODE, t0 + 30_000);
    expect(boxLastAnswered(NODE)).toBe(t0);
    noteBoxAnswered(NODE, t0 + 60_000);
    expect(boxLastAnswered(NODE)).toBe(t0 + 60_000);
    expect(boxLastAnswered('cd'.repeat(32))).toBeNull();
    noteBoxAnswered(null, t0);
    resetBoxWatchForTests();
    expect(boxLastAnswered(NODE)).toBe(t0 + 60_000);
    expect(localStorage.getItem(`bitsov.box-answered.${NODE}`)).toBe(String(t0 + 60_000));
  });

  it('locked since: the earlier of what the box says and the app’s first sight; unlocking starts it over', () => {
    const t0 = 1_800_000_000_000;
    expect(boxLockedSince(NODE, null)).toBeNull();
    expect(boxLockedSince(NODE, t0 / 1000)).toBe(t0);
    noteBoxLocked(NODE, t0 + 5_000);
    noteBoxLocked(NODE, t0 + 90_000);
    expect(boxLockedSince(NODE, null)).toBe(t0 + 5_000);
    expect(boxLockedSince(NODE, t0 / 1000)).toBe(t0);
    // A box that started again while locked says the later start: the first sight stands.
    expect(boxLockedSince(NODE, (t0 + HOUR) / 1000)).toBe(t0 + 5_000);
    for (const junk of [0, -1, 1.5, Number.NaN]) expect(boxLockedSince(NODE, junk)).toBe(t0 + 5_000);
    noteBoxUnlocked(NODE);
    expect(boxLockedSince(NODE, null)).toBeNull();
  });

  it('a first sight of the lock that lies ahead of now (a wrong clock) is written again, so a day can be reached', () => {
    const t0 = 1_800_000_000_000;
    noteBoxLocked(NODE, t0 + 10 * BOX_DAY_MS);
    noteBoxLocked(NODE, t0);
    expect(boxLockedSince(NODE, null)).toBe(t0);
    // A sight that lies behind stands, as before.
    noteBoxLocked(NODE, t0 + HOUR);
    expect(boxLockedSince(NODE, null)).toBe(t0);
    expect(aDayOrMore(boxLockedSince(NODE, null), t0 + BOX_DAY_MS)).toBe(true);
  });

  it('a silent day is said only of the box: a day since its own answer, this device on the net, and a minute asked in vain', () => {
    const now = 1_800_000_000_000;
    const answered = now - BOX_DAY_MS;
    const asked = ASKED_IN_VAIN_MS;
    expect(boxSilentSince(answered, asked, false, now)).toBe(answered);
    // The day is reached while the page is open.
    expect(boxSilentSince(answered + 1, asked, false, now)).toBeNull();
    expect(boxSilentSince(answered + 1, asked, false, now + 1)).toBe(answered + 1);
    // Not asked yet, or not for long enough: a failed first dial is not a day.
    expect(boxSilentSince(answered, null, false, now)).toBeNull();
    expect(boxSilentSince(answered, asked - 1, false, now)).toBeNull();
    // This device is off the net: it could not ask.
    expect(boxSilentSince(answered, asked, true, now)).toBeNull();
    // Never answered here: no count.
    expect(boxSilentSince(null, asked, false, now)).toBeNull();
    expect(ASKED_IN_VAIN_MS).toBe(60_000);
  });

  it('asked in vain counts only the time the app was awake, on the net and asking', () => {
    // The first read that finds the box not answering starts at nothing, however long ago the last read was.
    expect(askedInVain(null, true, false, 48 * HOUR)).toBe(0);
    expect(askedInVain(0, true, false, 1_500)).toBe(1_500);
    // A gap between two reads (the computer slept, or a read hung) adds one step at most.
    expect(askedInVain(30_000, true, false, 48 * HOUR)).toBe(30_000 + ASK_STEP_MS);
    expect(askedInVain(30_000, true, false, -5)).toBe(30_000);
    // This device off the net: nothing asked so far counts against the box.
    expect(askedInVain(59_000, true, true, 1_500)).toBe(0);
    // The box answered, or is locked: no wait.
    expect(askedInVain(59_000, false, false, 1_500)).toBeNull();
    expect(ASK_STEP_MS).toBe(5_000);
  });

  it('a day is 24 hours, and unknown is never a day', () => {
    const now = 1_800_000_000_000;
    expect(aDayOrMore(now - BOX_DAY_MS, now)).toBe(true);
    expect(aDayOrMore(now - BOX_DAY_MS + 1, now)).toBe(false);
    expect(aDayOrMore(now + HOUR, now)).toBe(false);
    expect(aDayOrMore(null, now)).toBe(false);
    expect(aDayOrMore(undefined, now)).toBe(false);
    expect(aDayOrMore(0, now)).toBe(false);
    expect(BOX_DAY_MS).toBe(86_400_000);
  });
});

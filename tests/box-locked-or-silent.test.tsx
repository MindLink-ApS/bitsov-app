/**
 * A locked box watches nothing and an off box answers nothing: neither can warn its owner. The
 * app counts itself, from what the box says in its lock status and from its own last sight of
 * the box, and after a day it says so in plain words, with the one thing to press.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { copy, setLanguagePref } from '../src/i18n';
import { resetTestMoneyForTests } from '../src/control/testMoney';
import {
  aDayOrMore, BOX_DAY_MS, boxLastAnswered, boxLockedSince, noteBoxAnswered, noteBoxLocked, noteBoxUnlocked, resetBoxWatchForTests,
} from '../src/control/boxWatch';
import { OfflineNode } from '../src/control/OfflineNode';
import { clock, day } from '../src/control/format';
import { LockedNode } from '../src/onboarding/LockedNode';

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
afterEach(() => { dispose?.(); dispose = undefined; host.remove(); vi.unstubAllGlobals(); resetTestMoneyForTests(); resetBoxWatchForTests(); setLanguagePref('en'); localStorage.clear(); });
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

  it.each(['en', 'da'] as const)('silent for 25 hours: since when, and the one thing to press (%s)', async (lang) => {
    setLanguagePref(lang);
    const last = Date.now() - 25 * HOUR;
    noteBoxAnswered(NODE, last);
    app(silentBox);
    await vi.waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    expect($('[data-box-silent-day]')?.textContent).toBe(SILENT[lang](`${day(last)} ${clock(last)}`));
    expect($('[data-box-silent-day]')!.getAttribute('role')).toBe('alert');
    expect($('[data-offline-retry]')?.textContent).toBe(TRY[lang]);
    expect($('[data-node-offline]')!.textContent).not.toMatch(/Last seen|Sidst set/);
  });

  it('silent for an hour: the page as before, with when it was last seen', async () => {
    noteBoxAnswered(NODE, Date.now() - HOUR);
    app(silentBox);
    await vi.waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline]')!.textContent).toMatch(/Last seen:/);
    expect($('[data-node-offline] time')).not.toBeNull();
    expect($('[data-offline-retry]')?.textContent).toBe('Retry now');
  });

  it('a box that never answered here, or another box’s last answer, starts no count', async () => {
    noteBoxAnswered('cd'.repeat(32), Date.now() - 25 * HOUR);
    app(silentBox);
    await vi.waitFor(() => expect($('[data-node-offline]')).not.toBeNull());
    expect($('[data-box-silent-day]')).toBeNull();
    expect($('[data-node-offline]')!.textContent).toMatch(/Last seen: unknown/);
  });

  it('the count is the page’s own: a day is reached while the page is open', () => {
    const last = 1_800_000_000_000;
    dispose = render(() => <OfflineNode remote lastSeen={last} now={last + BOX_DAY_MS - 1} onRetry={() => {}} />, host);
    expect($('[data-box-silent-day]')).toBeNull();
    dispose(); host.replaceChildren();
    dispose = render(() => <OfflineNode remote lastSeen={last} now={last + BOX_DAY_MS} onRetry={() => {}} />, host);
    expect($('[data-box-silent-day]')).not.toBeNull();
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

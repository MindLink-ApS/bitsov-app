import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { StarterAutoRequest, StarterBalance } from '../src/control/StarterBalance';
import type { StarterStatus } from '../src/control/starter';
import { starterWait, starterWaitLine, STARTER_LATE_MS, type StarterWaitWord } from '../src/control/starterWait';
import { meetState, type MeetFacts } from '../src/control/meetState';
import { helpReport } from '../src/control/helpFacts';
import { setLanguagePref } from '../src/i18n';
import { setDenom } from '../src/control/prefs';

/*
 * The first evening: a friend's box asks the starter box for its first money by itself, and keeps
 * asking for reasons that pass by themselves. Every box answer below is the host's starter status
 * JSON as the app receives it (`starter_current` / `starter_request`, src-tauri starter.rs Status,
 * from the node's own starter-channel answer), and every refused send is the host's own error text.
 */
const NODE = 'node-a';
const KEY = `bitsov.starter-request.${NODE}`;
const MARKER = `bitsov.starter-auto.${NODE}`;
const DECLINED = `bitsov.starter-declined.${NODE}`;
const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

const host = (fields: Record<string, unknown>): StarterStatus => JSON.parse(JSON.stringify({
  state: 'not_requested', hub_configured: true, hub_alias: null, request_id: null, detail: null, reason: null,
  verified: false, push_sats: null, retry_allowed: false, retry_after_unix: null, ...fields,
}));
const NOTHING = host({});
const requested = (id: string, detail: string | null = null) => host({ state: 'requested', request_id: id, detail });
/** The box stored the hub's refusal (node starter_newcomer.rs `handle`): terminal unless the reason is retryable. */
const refused = (id: string, reason: string, over: Record<string, unknown> = {}) => host({ state: 'refused', request_id: id, reason, ...over });
const NOT_READY_MONEY = 'starter_not_ready:money_not_ready';
const NO_ANSWER = 'Could not confirm the starter balance request.';

/** One box: the test says what it answers; the app's asks are recorded with the id they carry. */
function box(first: StarterStatus = NOTHING) {
  let now = first;
  const asks: { id: string; at: number }[] = [];
  let open = 0;
  let most = 0;
  let onAsk: (id: string) => Promise<StarterStatus> = async (id) => { now = requested(id); return now; };
  const api = {
    current: vi.fn(async () => now),
    request: vi.fn(async (id: string) => {
      asks.push({ id, at: Date.now() });
      open += 1; most = Math.max(most, open);
      try { return await onAsk(id); } finally { open -= 1; }
    }),
  };
  return {
    api, asks,
    set: (s: StarterStatus) => { now = s; },
    answer: (f: (id: string) => Promise<StarterStatus>) => { onAsk = f; },
    most: () => most,
  };
}

let dispose: (() => void) | undefined;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function mount(b: ReturnType<typeof box>, over: { setupDone?: boolean; hasChannel?: boolean | null } = {}) {
  const el = document.createElement('div');
  document.body.append(el);
  const off = render(() => (
    <StarterAutoRequest auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE}
      setupDone={over.setupDone ?? true} hasChannel={over.hasChannel ?? null} api={b.api} />
  ), el);
  dispose = () => { off(); el.remove(); };
}
const minutes = async (m: number) => { await vi.advanceTimersByTimeAsync(m * 60_000); await flush(); };
const word = () => starterWait()?.word ?? null;
const help = () => /startpenge: (.*)/.exec(helpReport({ box: 'koerer', overview: null, starter: starterWait() }))?.[1];

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-23T18:00:00Z')); setLanguagePref('da'); setDenom('sats'); });
afterEach(() => {
  dispose?.(); dispose = undefined;
  document.body.innerHTML = '';
  localStorage.clear();
  vi.useRealTimers(); vi.restoreAllMocks(); setLanguagePref('en');
});

describe('the automatic starter request keeps trying for reasons that pass by themselves', () => {
  it('not_invited ends a request at the box: asks again with a new id after 1, 2, 5, then 10 minutes, and says why', async () => {
    const b = box();
    mount(b);
    await flush();
    expect(b.asks).toHaveLength(1);
    const first = b.asks[0].id;
    expect(first).toMatch(UUID);
    // The hub refuses: it does not know this box yet. That refusal is terminal at the box.
    b.set(refused(first, 'not_invited'));
    b.answer(async (id) => refused(id, 'not_invited'));
    await minutes(0.5);
    expect(b.asks).toHaveLength(1);
    expect(word()).toBe('not_invited');
    expect(starterWaitLine(NODE)).toEqual({
      line: 'Dine startpenge er på vej (testpenge). Det tager som regel 5 til 15 minutter.',
      state: 'Startboksen kender ikke din boks endnu. Appen prøver igen af sig selv.',
    });
    expect(help()).toBe('not_invited');

    await minutes(1);
    expect(b.asks).toHaveLength(2);
    // Each ask after a terminal refusal is a new request: the box would answer the old id with its refusal.
    const ids = () => b.asks.map((a) => a.id);
    await minutes(2); expect(b.asks).toHaveLength(3);
    await minutes(5); expect(b.asks).toHaveLength(4);
    await minutes(10); expect(b.asks).toHaveLength(5);
    await minutes(10); expect(b.asks).toHaveLength(6);
    expect(new Set(ids()).size).toBe(6);
    ids().forEach((id) => expect(id).toMatch(UUID));
    const gaps = b.asks.slice(1).map((a, i) => (a.at - b.asks[i].at) / 60_000);
    expect(gaps[0]).toBeGreaterThanOrEqual(1);
    expect(gaps[1]).toBeGreaterThanOrEqual(1);
    expect(gaps.slice(1).every((g, i) => g >= [1, 2, 5, 10, 10][i])).toBe(true);
    expect(b.most()).toBe(1);
  });

  it('half an hour without money from the first ask: one honest line, and the reason as a fixed word in Help', async () => {
    const b = box();
    mount(b);
    await flush();
    b.set(refused(b.asks[0].id, 'not_invited'));
    b.answer(async (id) => refused(id, 'not_invited'));
    await minutes(29);
    expect(starterWait()?.late).toBe(false);
    await minutes(1.5);
    expect(starterWait()?.late).toBe(true);
    expect(starterWaitLine(NODE)).toEqual({ line: 'Startpengene er ikke kommet. Skriv til den, der inviterede dig.' });
    expect(help()).toBe('not_invited efter_30_min');
    // It keeps asking all the same.
    const n = b.asks.length;
    await minutes(10);
    expect(b.asks.length).toBe(n + 1);
  });

  it('money_not_ready sends nothing: asks again after a minute, then two', async () => {
    const b = box();
    let refusals = 2;
    b.answer(async (id) => { if (refusals-- > 0) throw NOT_READY_MONEY; b.set(requested(id)); return requested(id); });
    mount(b);
    await flush();
    expect(b.asks).toHaveLength(1);
    expect(word()).toBe('boks_ikke_klar');
    expect(localStorage.getItem(KEY)).toBeNull();
    await minutes(0.9); expect(b.asks).toHaveLength(1);
    await minutes(0.2); expect(b.asks).toHaveLength(2);
    await minutes(2); expect(b.asks).toHaveLength(3);
    expect(word()).toBe('venter');
    await minutes(30);
    // Stored at the box and waiting for the hub: no further ask.
    expect(b.asks).toHaveLength(3);
  });

  it('no answer to a send: asks again with the same id, which the box answers the same', async () => {
    const b = box();
    let lost = 2;
    b.answer(async (id) => { if (lost-- > 0) throw NO_ANSWER; b.set(requested(id)); return requested(id); });
    mount(b);
    await flush();
    expect(word()).toBe('intet_svar');
    expect(help()).toBe('intet_svar');
    await minutes(1.1);
    await minutes(2);
    expect(b.asks).toHaveLength(3);
    expect(new Set(b.asks.map((a) => a.id)).size).toBe(1);
    expect(localStorage.getItem(KEY)).toBe(b.asks[0].id);
  });

  it('a request the hub never answered (delivery exhausted, silent a day) is asked again with its own id', async () => {
    const ID = '12345678-1234-4234-8234-123456789abc';
    localStorage.setItem(KEY, ID);
    localStorage.setItem(MARKER, String(Date.now()));
    const b = box(requested(ID, 'delivery_retry_exhausted'));
    // The box re-arms its sending and answers with the same row, its note unchanged.
    b.answer(async (id) => requested(id, 'delivery_retry_exhausted'));
    mount(b);
    await flush();
    expect(b.asks.map((a) => a.id)).toEqual([ID]);
    expect(word()).toBe('intet_svar');
    b.set(requested(ID, 'hub_silent_24h'));
    await minutes(1.1);
    expect(b.asks.map((a) => a.id)).toEqual([ID, ID]);
  });

  it('a refusal the box retries itself (hub_busy) is left to the box until it gives up, then asked anew, not before the hub\'s time', async () => {
    const b = box();
    mount(b);
    await flush();
    const first = b.asks[0].id;
    const at = Math.floor(Date.now() / 1000);
    b.set(refused(first, 'hub_busy', { retry_allowed: true, retry_after_unix: at + 600 }));
    await minutes(25);
    expect(b.asks).toHaveLength(1);
    expect(word()).toBe('hub_busy');
    // The box made its last successor and stopped: the hub's own time still holds.
    const hubAt = Math.floor(Date.now() / 1000) + 15 * 60;
    b.set(refused(first, 'hub_busy', { retry_allowed: true, retry_after_unix: hubAt, detail: 'auto_retry_exhausted' }));
    await minutes(10);
    expect(b.asks).toHaveLength(1);
    await minutes(6);
    expect(b.asks).toHaveLength(2);
    expect(b.asks[1].id).not.toBe(first);
    expect(b.asks[1].at).toBeGreaterThanOrEqual(hubAt * 1000);
  });

  it.each([
    ['ln_peer_not_connected', 'Din boks har ikke fået fat i startboksen endnu.'],
    ['hub_capacity', 'Startboksen kan ikke give flere startpenge lige nu.'],
  ])('%s: says it, and asks again by itself', async (reason, sentence) => {
    const b = box();
    mount(b);
    await flush();
    b.set(refused(b.asks[0].id, reason));
    b.answer(async (id) => refused(id, reason));
    await minutes(1.1);
    expect(b.asks).toHaveLength(2);
    expect(starterWaitLine(NODE)?.state).toBe(`${sentence} Appen prøver igen af sig selv.`);
  });

  it('never two at once: a send that hangs holds every later ask', async () => {
    const b = box();
    let release!: () => void;
    b.answer((id) => new Promise((resolve) => { release = () => resolve(requested(id)); }));
    mount(b);
    await flush();
    await minutes(20);
    expect(b.asks).toHaveLength(1);
    release();
    await flush();
    expect(b.most()).toBe(1);
  });
});

describe('it never asks when the person said no, or once the money came', () => {
  it('declined: never asks and says nothing', async () => {
    localStorage.setItem(DECLINED, '1');
    const b = box();
    mount(b);
    await minutes(30);
    expect(b.asks).toHaveLength(0);
    expect(starterWait()).toBeNull();
    expect(starterWaitLine(NODE)).toBeNull();
  });

  it('declined while it waits: the next ask never comes', async () => {
    const b = box();
    mount(b);
    await flush();
    b.set(refused(b.asks[0].id, 'not_invited'));
    await minutes(0.5);
    localStorage.setItem(DECLINED, '1');
    await minutes(30);
    expect(b.asks).toHaveLength(1);
    expect(starterWaitLine(NODE)).toBeNull();
  });

  it('served (ready and verified, or already_served): stops and says no waiting line', async () => {
    const ID = '12345678-1234-4234-8234-123456789abc';
    localStorage.setItem(MARKER, String(Date.now() - 2 * STARTER_LATE_MS));
    const b = box(host({ state: 'ready', request_id: ID, verified: true, push_sats: 10000 }));
    mount(b, { setupDone: false });
    await minutes(30);
    expect(b.asks).toHaveLength(0);
    expect(word()).toBe('klar');
    expect(starterWaitLine(NODE)).toBeNull();
    dispose!();

    const c = box(refused(ID, 'already_served'));
    mount(c, { setupDone: false });
    await minutes(30);
    expect(c.asks).toHaveLength(0);
    expect(starterWaitLine(NODE)).toBeNull();
  });

  it('the box has a channel: no ask', async () => {
    const b = box();
    mount(b, { hasChannel: true });
    await minutes(30);
    expect(b.asks).toHaveLength(0);
    expect(starterWaitLine(NODE)).toBeNull();
  });
});

describe('a restart and a sleep do not end it', () => {
  it('after a restart (setup flag gone) it goes on, keeping the first ask\'s half hour', async () => {
    const ID = '12345678-1234-4234-8234-123456789abc';
    // An app from before this change marked the one ask it made with "1".
    localStorage.setItem(MARKER, '1');
    const b = box(refused(ID, 'not_invited'));
    b.answer(async (id) => refused(id, 'not_invited'));
    mount(b, { setupDone: false });
    await flush();
    expect(b.asks).toHaveLength(1);
    expect(b.asks[0].id).not.toBe(ID);
    const begun = Number(localStorage.getItem(MARKER));
    expect(begun).toBe(Date.now());
    dispose!();

    vi.setSystemTime(Date.now() + 31 * 60_000);
    const c = box(refused(b.asks[0].id, 'not_invited'));
    mount(c, { setupDone: false });
    await flush();
    expect(c.asks).toHaveLength(1);
    expect(Number(localStorage.getItem(MARKER))).toBe(begun);
    expect(starterWait()?.late).toBe(true);
  });

  it('after a sleep, waking reads and asks at once', async () => {
    const b = box();
    mount(b);
    await flush();
    b.set(refused(b.asks[0].id, 'not_invited'));
    b.answer(async (id) => refused(id, 'not_invited'));
    await minutes(0.2);
    // Asleep: the clock moves, no timer fires.
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(b.asks).toHaveLength(2);
  });
});

describe('the lines where the person waits', () => {
  const facts = (starter: MeetFacts['starter']): MeetFacts => ({
    known: true, usable: true, net: 'public', tailscale: null, reach: null, onThisMac: true, connected: true, reached: true,
    waited: 120_000, session: true, cost: 21_000, funds: 0, approved: true, keepsDialing: true, remote: false, starter,
  });

  it('the meeting page says the money is on its way with why, in place of "cannot pay yet"', () => {
    const on = meetState(facts({ line: 'Dine startpenge er på vej (testpenge). Det tager som regel 5 til 15 minutter.', state: 'Startboksen har travlt lige nu. Appen prøver igen af sig selv.' }), 'Maja');
    expect(on.next).toBe('Dine startpenge er på vej (testpenge). Det tager som regel 5 til 15 minutter.');
    expect(on.also).toEqual(['Startboksen har travlt lige nu. Appen prøver igen af sig selv.']);
    expect(on.canWrite).toBe(false);
    expect(meetState(facts(null), 'Maja').next).toBe('Din boks kan ikke betale for en besked endnu.');
  });

  it('the card words each reason and what happens next, in Danish and English', async () => {
    const ID = '12345678-1234-4234-8234-123456789abc';
    const card = async (s: StarterStatus, lang: 'da' | 'en') => {
      setLanguagePref(lang);
      const el = document.createElement('div');
      document.body.append(el);
      const off = render(() => <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE}
        api={{ current: async () => s, request: async () => s }} />, el);
      await flush();
      const text = el.querySelector('[role="status"]')?.textContent;
      off(); el.remove();
      return text;
    };
    expect(await card(refused(ID, 'not_invited'), 'da')).toBe('Anmodning afvist. Startboksen kender ikke din boks endnu.');
    expect(await card(refused(ID, 'hub_capacity'), 'en')).toBe('Request refused. The starter box cannot give out more starter money right now.');
    const at = Math.floor(Date.now() / 1000) + 600;
    expect(await card(refused(ID, 'hub_busy', { retry_allowed: true, retry_after_unix: at }), 'da')).toBe('Startboksen har travlt lige nu. Prøver igen om 10 min');
    expect(await card(refused(ID, 'ln_peer_not_connected', { retry_allowed: true, retry_after_unix: at }), 'en')).toBe('Your box has not reached the starter box yet. Retrying in 10 min');
    expect(await card(requested(ID, 'delivery_retry_exhausted'), 'da')).toBe('Startboksen har ikke svaret endnu.');
    // With the automatic request running for this box, the card also says the app asks again.
    const b = box();
    mount(b);
    await flush();
    b.set(refused(b.asks[0].id, 'not_invited'));
    await minutes(0.2);
    expect(await card(refused(ID, 'not_invited'), 'da')).toBe('Anmodning afvist. Startboksen kender ikke din boks endnu. Appen prøver igen af sig selv.');
  });

  it('Help copies only a fixed word, never free text', () => {
    for (const odd of ['Anna', 'not invited', 'hub_busy; rm', '__proto__', '']) {
      const text = helpReport({ box: 'koerer', overview: null, starter: { nodeId: NODE, word: odd as StarterWaitWord, late: false } });
      expect(/startpenge: (.*)/.exec(text)?.[1], odd).toBe('ukendt');
    }
    expect(/startpenge: (.*)/.exec(helpReport({ box: 'koerer', overview: null }))?.[1]).toBe('ukendt');
  });
});

describe('wiring in the shell', () => {
  it('the meeting page, the chat and the automatic step read the same wait', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const shell = readFileSync(resolve(__dirname, '../src/control/Shell.tsx'), 'utf8');
    // The meeting page: in place of "cannot pay yet".
    expect(shell).toContain('starter: starterWaitLine(props.ownId),');
    // The chat: only while the box has no channel.
    expect(shell).toMatch(/<Show when=\{props\.noChannel \? starterWaitLine\(props\.ownId\) : null\}>[\s\S]{0,200}data-starter-wait/);
    // The automatic step stops once the box has a channel.
    expect(shell).toMatch(/<StarterAutoRequest[\s\S]{0,300}hasChannel=\{walletKnown\(\) && !errors\.wallet && wallet\(\) \? wallet\(\)!\.channels\.length > 0 : null\}/);
  });
});

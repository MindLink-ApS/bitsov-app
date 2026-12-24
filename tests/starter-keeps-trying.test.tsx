import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { StarterAutoRequest, StarterBalance } from '../src/control/StarterBalance';
import type { StarterStatus } from '../src/control/starter';
import { starterChannels, starterWait, starterWaitLine, STARTER_LATE_MS, type StarterChannels, type StarterWaitWord } from '../src/control/starterWait';
import { createSignal } from 'solid-js';
import type { WalletOverview } from '../src/control/types';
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
function mount(b: ReturnType<typeof box>, over: { setupDone?: boolean; channels?: () => StarterChannels | null } = {}) {
  const el = document.createElement('div');
  document.body.append(el);
  const off = render(() => (
    <StarterAutoRequest auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE}
      setupDone={over.setupDone ?? true} channels={over.channels?.() ?? null} api={b.api} />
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

  it('a closed lid neither stops the asking nor counts as half an hour of no answer', async () => {
    const b = box(host({ state: 'refused', request_id: 'r', reason: 'hub_busy' }));
    b.answer(async (id) => host({ state: 'refused', request_id: id, reason: 'hub_busy' }));
    mount(b);
    await minutes(10);
    const asked = b.asks.length;
    expect(starterWait()?.late).toBe(false);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    await minutes(1);
    expect(b.asks.length).toBeGreaterThan(asked);
    expect(starterWait()?.late, 'eleven minutes awake').toBe(false);
    await minutes(20);
    expect(starterWait()?.late, 'half an hour awake').toBe(true);
  });

  describe('a lid closed while the box is being asked', () => {
    const TWO_HOURS = 2 * 3_600_000;
    const lid = (ms = TWO_HOURS) => vi.setSystemTime(Date.now() + ms);
    /** Ten minutes awake with nothing yet; from then on each read waits for the test when `hold` is set. */
    async function tenMinutesIn() {
      const b = box(host({ state: 'refused', request_id: 'r', reason: 'hub_busy' }));
      b.answer(async (id) => host({ state: 'refused', request_id: id, reason: 'hub_busy' }));
      mount(b);
      await minutes(10);
      const answer = b.api.current.getMockImplementation()!;
      const held: { ok: () => void; fail: () => void }[] = [];
      const state = { hold: false };
      b.api.current.mockImplementation(() => (state.hold
        ? new Promise((yes, no) => { held.push({ ok: () => { void answer().then(yes); }, fail: () => no(new Error('the box slept')) }); })
        : answer()));
      return { b, held, hold: async () => { state.hold = true; while (!held.length) await minutes(0.1); state.hold = false; } };
    }
    /** Awake for about eleven minutes so far: not late now, and late once half an hour awake has passed. */
    async function countsAwakeTimeOnly() {
      expect(starterWait()?.late, 'right after the lid opened').toBe(false);
      await minutes(15);
      expect(starterWait()?.late, 'about 26 minutes awake').toBe(false);
      await minutes(6);
      expect(starterWait()?.late, 'over half an hour awake').toBe(true);
    }

    it('a read that then fails', async () => {
      const t = await tenMinutesIn();
      await t.hold(); lid();
      t.held[0].fail(); await flush();
      expect(starterWait()?.late).toBe(false);
      await minutes(1); // The box answers again: only now is its own silence taken off, and not the sleep twice.
      await countsAwakeTimeOnly();
    });

    it('a read that then succeeds', async () => {
      const t = await tenMinutesIn();
      await t.hold(); lid();
      t.held[0].ok(); await flush();
      await countsAwakeTimeOnly();
    });

    it('a timer that fires before the read is back counts the sleep once', async () => {
      const t = await tenMinutesIn();
      await t.hold(); lid();
      await vi.advanceTimersByTimeAsync(6_000);
      t.held[0].ok(); await flush();
      await countsAwakeTimeOnly();
    });

    it('two sleeps in a row, one of them inside a read', async () => {
      const t = await tenMinutesIn();
      lid(); await vi.advanceTimersByTimeAsync(5_000);
      await t.hold(); lid();
      t.held[0].fail(); await flush();
      expect(starterWait()?.late).toBe(false);
      await minutes(0.6);
      await countsAwakeTimeOnly();
    });

    it('between two reads', async () => {
      await tenMinutesIn();
      lid(); await minutes(0.6);
      await countsAwakeTimeOnly();
    });

    it('while the box had already stopped answering: its silence and the sleep are one stretch', async () => {
      const t = await tenMinutesIn();
      t.b.api.current.mockImplementationOnce(async () => { throw new Error('gone'); });
      await minutes(0.6); lid(); await minutes(0.6);
      await countsAwakeTimeOnly();
    });

    it('during the ask itself', async () => {
      const t = await tenMinutesIn();
      let done!: () => void;
      const asked = t.b.asks.length;
      t.b.answer((id) => new Promise((yes) => { done = () => yes(host({ state: 'refused', request_id: id, reason: 'hub_busy' })); }));
      while (t.b.asks.length === asked) await minutes(0.1);
      t.b.answer(async (id) => host({ state: 'refused', request_id: id, reason: 'hub_busy' }));
      const awake = 30 - (Date.now() - Number(localStorage.getItem(MARKER))) / 60_000;
      lid(); done(); await flush();
      expect(starterWait()?.late).toBe(false);
      await minutes(Math.max(0, awake - 1));
      expect(starterWait()?.late).toBe(false);
      await minutes(2);
      expect(starterWait()?.late).toBe(true);
    });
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
    // Given once already, and no channel seen: no waiting, only what is true and whom to ask.
    expect(word()).toBe('afvist');
    expect(starterWaitLine(NODE)?.line).toMatch(/^(The starter box already gave|Startboksen har allerede givet)/);
  });

  it('money to send: no ask', async () => {
    const b = box();
    mount(b, { channels: () => 'funded' });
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
    waited: 120_000, answering: 0, session: true, cost: 21_000, funds: 0, approved: true, keepsDialing: true, remote: false, starter,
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

describe('the reason after a failed send, and a box that is not ready', () => {
  it('keeps the last reason (no answer, box not ready) until the next ask or a new answer from the box', async () => {
    const b = box();
    let lost = 1;
    b.answer(async (id) => { if (lost-- > 0) throw NO_ANSWER; b.set(requested(id)); return requested(id); });
    mount(b);
    await flush();
    expect(word()).toBe('intet_svar');
    // Reads in between say nothing new (still nothing stored): the reason stays.
    await minutes(0.5);
    expect(b.api.current.mock.calls.length).toBeGreaterThan(3);
    expect(word()).toBe('intet_svar');
    expect(help()).toBe('intet_svar');
    // The next ask goes through: the box's own answer replaces it.
    await minutes(0.6);
    expect(b.asks).toHaveLength(2);
    expect(word()).toBe('venter');
  });

  it('a new answer from the box replaces a kept reason', async () => {
    const b = box();
    b.answer(async () => { throw NOT_READY_MONEY; });
    mount(b);
    await flush();
    expect(word()).toBe('boks_ikke_klar');
    await minutes(0.3);
    expect(word()).toBe('boks_ikke_klar');
    // The person pressed the card's button meanwhile and the box took it.
    b.set(requested('12345678-1234-4234-8234-123456789abc'));
    await minutes(0.1);
    expect(word()).toBe('venter');
  });

  it('money_not_ready: says the box is getting ready and asks nobody yet; after half an hour, what it waits for', async () => {
    const b = box();
    b.answer(async () => { throw NOT_READY_MONEY; });
    mount(b);
    await flush();
    expect(starterWaitLine(NODE)).toEqual({ line: 'Din boks er ved at gøre pungen klar. Så spørger den efter startpenge.' });
    setLanguagePref('en');
    expect(starterWaitLine(NODE)).toEqual({ line: 'Your box is getting its wallet ready. Then it asks for starter money.' });
    setLanguagePref('da');
    await minutes(31);
    expect(word()).toBe('boks_ikke_klar');
    expect(starterWaitLine(NODE)).toEqual({ line: 'Din boks er stadig ved at gøre pungen klar. Den spørger efter startpenge, så snart den er klar.' });
    expect(starterWaitLine(NODE)!.line).not.toContain('inviterede');
    expect(help()).toBe('boks_ikke_klar efter_30_min');
  });
});

/** The person's own box not answering a read is not the starter box not answering. */
describe('a read of the own box that fails is its own case', () => {
  /** The box from `box()`, whose reads fail while `down` is set; asking is untouched. */
  const flaky = (first: StarterStatus) => {
    const b = box(first);
    const read = b.api.current.getMockImplementation()!;
    const state = { down: false };
    b.api.current.mockImplementation(async () => { if (state.down) throw 'connection refused'; return read(); });
    return { ...b, state };
  };
  const OWN_DA = 'Din boks svarede ikke lige nu. Appen bliver ved med at spørge den.';
  const OWN_EN = 'Your box did not answer just now. The app keeps asking it.';

  /** The app asks from nothing; the box takes the request; the starter box then answers or not. */
  const asked = async (hubSilent: boolean) => {
    const b = flaky(NOTHING);
    mount(b);
    await flush();
    expect(b.asks).toHaveLength(1);
    b.set(requested(b.asks[0].id, hubSilent ? 'hub_unreachable' : null));
    await minutes(0.2);
    return b;
  };

  it('the own box does not answer, then answers again: its own line, the reads go on, then the wait as before', async () => {
    const b = await asked(false);
    expect(word()).toBe('venter');
    b.state.down = true;
    await minutes(2);
    expect(word()).toBe('boks_svarer_ikke');
    expect(starterWaitLine(NODE)).toEqual({ line: OWN_DA });
    setLanguagePref('en');
    expect(starterWaitLine(NODE)).toEqual({ line: OWN_EN });
    setLanguagePref('da');
    expect(help()).toBe('boks_svarer_ikke');
    const reads = b.api.current.mock.calls.length;
    await minutes(40);
    // Still its own line after half an hour: never late, never "write to the person who invited you".
    expect(b.api.current.mock.calls.length).toBeGreaterThan(reads);
    expect(word()).toBe('boks_svarer_ikke');
    expect(help()).toBe('boks_svarer_ikke');
    expect(starterWaitLine(NODE)!.line).not.toContain('inviterede');
    b.state.down = false;
    await minutes(1);
    expect(word()).toBe('venter');
    expect(starterWaitLine(NODE)!.line).not.toBe(OWN_DA);
  });

  it('the starter box is silent: no answer, and after half an hour the person is told whom to ask', async () => {
    await asked(true);
    await minutes(1);
    expect(word()).toBe('intet_svar');
    expect(help()).toBe('intet_svar');
    await minutes(31);
    expect(help()).toBe('intet_svar efter_30_min');
    expect(starterWaitLine(NODE)).toEqual({ line: 'Startpengene er ikke kommet. Skriv til den, der inviterede dig.' });
  });

  it('one after the other: the time the own box did not answer does not count towards the starter box\'s half hour', async () => {
    const b = await asked(true);
    await minutes(1);
    expect(word()).toBe('intet_svar');
    b.state.down = true;
    await minutes(25);
    expect(word()).toBe('boks_svarer_ikke');
    b.state.down = false;
    await minutes(1);
    expect(word()).toBe('intet_svar');
    // 27 minutes have gone, 25 of them with the own box silent: the starter box has had 2.
    await minutes(10);
    expect(help()).toBe('intet_svar');
    expect(starterWaitLine(NODE)!.line).not.toContain('inviterede');
    await minutes(20);
    expect(help()).toBe('intet_svar efter_30_min');
    expect(starterWaitLine(NODE)!.line).toContain('inviterede');
    // And the other way: a silent own box after the half hour is still its own line.
    b.state.down = true;
    await minutes(2);
    expect(help()).toBe('boks_svarer_ikke');
    expect(starterWaitLine(NODE)).toEqual({ line: OWN_DA });
  });
});

describe('the channel list: only money to send ends it, and only while it is there', () => {
  const ch = (active: boolean, local: number) => ({ channel_id: 'c'.repeat(64), peer_pubkey: '02' + 'a'.repeat(64), capacity_msat: 100_000_000, local_balance_msat: local, remote_balance_msat: 0, active });
  const wallet = (channels: ReturnType<typeof ch>[], spendable: number | null): WalletOverview => ({
    balance_msat: 0, lightning_outbound_msat: 0, lightning_spendable_sats: spendable, channels,
  });
  it('reads the list the way Send does', () => {
    expect(starterChannels(null)).toBeNull();
    expect(starterChannels(wallet([], 0))).toBe('none');
    expect(starterChannels(wallet([ch(false, 0)], 0))).toBe('not_active');
    expect(starterChannels(wallet([ch(false, 10_000_000)], 0))).toBe('not_active');
    expect(starterChannels(wallet([ch(true, 0)], 0))).toBe('active_empty');
    expect(starterChannels(wallet([ch(true, 10_000_000)], null))).toBe('active_empty');
    expect(starterChannels(wallet([ch(true, 10_000_000)], 10_000))).toBe('funded');
  });

  it('an opening channel is part of the wait; when it goes, the asking goes on', async () => {
    const [channels, setChannels] = createSignal<StarterChannels | null>('none');
    const b = box();
    mount(b, { channels });
    await flush();
    const first = b.asks[0].id;
    b.set(host({ state: 'opening', request_id: first }));
    setChannels('not_active');
    await minutes(10);
    expect(starterWaitLine(NODE)).toEqual({ line: 'Dine startpenge er på vej (testpenge). Det tager som regel 5 til 15 minutter.', state: 'Startpengene bliver gjort klar i din boks.' });
    expect(b.asks).toHaveLength(1);
    // The open failed: the channel is gone and the hub ended the request.
    setChannels('none');
    b.set(refused(first, 'open_failed', { detail: 'auto_retry_exhausted' }));
    b.answer(async (id) => requested(id));
    await minutes(1.1);
    expect(b.asks).toHaveLength(2);
    expect(b.asks[1].id).not.toBe(first);
  });

  it('money to send ends it only while it is there', async () => {
    const [channels, setChannels] = createSignal<StarterChannels | null>('funded');
    const b = box(refused('12345678-1234-4234-8234-123456789abc', 'not_invited'));
    b.answer(async (id) => refused(id, 'not_invited'));
    mount(b, { channels });
    await minutes(15);
    expect(b.asks).toHaveLength(0);
    expect(starterWaitLine(NODE)).toBeNull();
    setChannels('none');
    await minutes(0.1);
    expect(b.asks).toHaveLength(1);
  });

  // The box's states × the channel list × time. Every box state stays as it is through the run;
  // the marker says the first automatic ask was at mount.
  const ID = '12345678-1234-4234-8234-123456789abc';
  type Box = { name: string; first: StarterStatus; answer: (id: string) => Promise<StarterStatus>; asks: boolean; word: StarterWaitWord | null };
  const BOXES: Box[] = [
    { name: 'nothing, sends: box not ready', first: NOTHING, answer: async () => { throw NOT_READY_MONEY; }, asks: true, word: 'boks_ikke_klar' },
    { name: 'nothing, sends: no answer', first: NOTHING, answer: async () => { throw NO_ANSWER; }, asks: true, word: 'intet_svar' },
    { name: 'requested', first: requested(ID), answer: async (id) => requested(id), asks: false, word: 'venter' },
    { name: 'opening', first: host({ state: 'opening', request_id: ID }), answer: async (id) => requested(id), asks: false, word: 'aabner' },
    { name: 'ready, not verified', first: host({ state: 'ready', request_id: ID }), answer: async (id) => requested(id), asks: false, word: 'aabner' },
    { name: 'refused not_invited', first: refused(ID, 'not_invited'), answer: async (id) => refused(id, 'not_invited'), asks: true, word: 'not_invited' },
    { name: 'hub_busy, the box retries', first: refused(ID, 'hub_busy', { retry_allowed: true, retry_after_unix: 4_102_444_800 }), answer: async (id) => requested(id), asks: false, word: 'hub_busy' },
    { name: 'served', first: host({ state: 'ready', request_id: ID, verified: true, push_sats: 10000 }), answer: async (id) => requested(id), asks: false, word: 'klar' },
  ];
  const LISTS: StarterChannels[] = ['none', 'not_active', 'active_empty', 'funded'];
  const rows = BOXES.flatMap((bx) => LISTS.flatMap((list) => [5, 31].map((at) => ({ bx, list, at }))));
  it.each(rows.map((r) => [r.bx.name, r.list, r.at, r] as const))('%s · %s · %i min', async (_n, _l, _a, { bx, list, at }) => {
    localStorage.setItem(MARKER, String(Date.now()));
    const b = box(bx.first);
    b.answer(bx.answer);
    mount(b, { channels: () => list });
    await minutes(at);
    const funded = list === 'funded';
    // Asks: only for a reason that passes, and never with money to send.
    expect(b.asks.length > 0).toBe(bx.asks && !funded);
    if (b.asks.length > 1) expect(b.most()).toBe(1);
    // The word: a channel not active yet turns a wait into "being made ready".
    const waits = ['venter', 'aabner', 'hub_busy'].includes(bx.word ?? '');
    const want = funded ? null : list === 'not_active' && waits ? 'aabner' : bx.word;
    expect(word()).toBe(want);
    const line = starterWaitLine(NODE);
    if (want === null || want === 'klar') { expect(line).toBeNull(); return; }
    const late = at >= 30;
    if (want === 'boks_ikke_klar') {
      expect(line!.line).toBe(late ? 'Din boks er stadig ved at gøre pungen klar. Den spørger efter startpenge, så snart den er klar.' : 'Din boks er ved at gøre pungen klar. Så spørger den efter startpenge.');
    } else if (late) {
      expect(line).toEqual({ line: 'Startpengene er ikke kommet. Skriv til den, der inviterede dig.' });
    } else {
      expect(line!.line).toBe('Dine startpenge er på vej (testpenge). Det tager som regel 5 til 15 minutter.');
      if (want === 'aabner') expect(line!.state).toBe('Startpengene bliver gjort klar i din boks.');
    }
    expect(help()).toBe(`${want}${late ? ' efter_30_min' : ''}`);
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
    expect(shell).toMatch(/<StarterAutoRequest[\s\S]{0,300}channels=\{starterChannels\(walletKnown\(\) && !errors\.wallet \? wallet\(\) : null\)\}/);
  });
});

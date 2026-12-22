import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { autoNext, StarterAutoRequest, StarterBalance } from '../src/control/StarterBalance';
import { helpReport } from '../src/control/helpFacts';
import { setLanguagePref } from '../src/i18n';
import { STARTER_FINAL_REASONS, starterWait, starterWaitLine, type StarterChannels } from '../src/control/starterWait';
import type { StarterStatus } from '../src/control/starter';

/**
 * Every answer the box can give about the starter request, as the node writes it: its states, the
 * hub's refusal reasons (onboarding/starter_hub.rs `refusal(…)`, konsensus-storage starter.rs) and
 * the request's details (onboarding/starter_newcomer.rs, konsensus-storage starter_request.rs), on
 * the node's main and its open-hub branch. One function decides from each, a POST's answer and a
 * read alike: go on asking, wait, or stop, and the line. No answer it does not know promises money.
 */
const REASONS = [
  // Passing: the node retries these itself (`retryable`), or the app asks again.
  'daily_cap_reached', 'hub_busy', 'rate_limited', 'ln_peer_not_connected', 'hub_insufficient_funds', 'fee_too_high', 'open_failed',
  'hub_capacity', 'not_invited',
  // Final: asking again changes nothing.
  'already_served', 'network_mismatch', 'invalid_request', 'ln_signature_invalid', 'operation_mismatch', 'starter_disabled',
  'budget_exhausted', 'expired', 'revoked', 'aborted', 'subsidy_zero_amount', 'missing_lightning_addr', 'price_open',
] as const;
const DETAILS = [null, 'channel_pending', 'adopted', 'verify_mismatch', 'hub_silent_24h', 'delivery_retry_exhausted', 'hub_unreachable', 'auto_retry_exhausted'] as const;
const FINAL = new Set(['already_served', 'network_mismatch', 'invalid_request', 'ln_signature_invalid', 'operation_mismatch', 'starter_disabled',
  'budget_exhausted', 'expired', 'revoked', 'aborted', 'subsidy_zero_amount', 'missing_lightning_addr', 'price_open']);
/** Words that say the money is coming: only where a request stands or a grant exists. */
const PROMISES = new Set(['venter', 'aabner', 'klar']);

const status = (over: Partial<StarterStatus>): StarterStatus => ({ state: 'requested', hub_configured: true, request_id: '12345678-1234-4234-8234-123456789abc', ...over });

describe('one decision for every answer', () => {
  it.each(REASONS.flatMap((reason) => [null, 'auto_retry_exhausted', 'adopt:aaaaaaaa-1234-4234-8234-123456789abc'].map((detail) => [reason, detail] as const)))(
    'refused %s (%s)', (reason, detail) => {
      for (const scheduledByNode of [false, true]) {
        const next = autoNext(status({ state: 'refused', reason, detail, retry_allowed: scheduledByNode, retry_after_unix: scheduledByNode ? 2_000_000_000 : null }));
        if (detail?.startsWith('adopt:')) { expect(next).toEqual({ act: 'wait', word: 'venter' }); continue; }
        if (FINAL.has(reason)) {
          // Nothing more will come of this request: no asking, no line that money is on its way or that it tries again.
          if (!(scheduledByNode && detail !== 'auto_retry_exhausted')) expect(next, `${reason}`).toEqual({ act: 'stop', word: 'afvist' });
          continue;
        }
        expect(next.act, `${reason} ${detail}`).not.toBe('stop');
        expect(PROMISES.has(next.word ?? ''), `${reason} ${detail}: ${next.word}`).toBe(false);
      }
    });
  it.each(DETAILS)('requested (%s): asks only when the box gave up sending, and never stops', (detail) => {
    const next = autoNext(status({ state: 'requested', detail }));
    expect(next.act).not.toBe('stop');
    if (detail === 'hub_silent_24h' || detail === 'delivery_retry_exhausted') expect(next).toMatchObject({ act: 'ask', word: 'intet_svar', id: 'same' });
    else if (detail === 'hub_unreachable') expect(next).toEqual({ act: 'wait', word: 'intet_svar' });
    else expect(next).toEqual({ act: 'wait', word: 'venter' });
  });
  it.each(['opening', 'ready'] as const)('%s: being made ready', (state) => {
    for (const detail of DETAILS) expect(autoNext(status({ state, detail }))).toEqual({ act: 'wait', word: 'aabner' });
    expect(autoNext(status({ state, verified: true }))).toEqual(state === 'ready' ? { act: 'stop', word: 'klar' } : { act: 'wait', word: 'aabner' });
  });
  it('not requested: asks when a hub is set; with none, waits and says nothing', () => {
    expect(autoNext(status({ state: 'not_requested', request_id: null }))).toMatchObject({ act: 'ask', word: 'venter', id: 'saved' });
    expect(autoNext(status({ state: 'not_requested', hub_configured: false, request_id: null }))).toEqual({ act: 'wait', word: null });
  });
  it('a state the app does not know promises nothing', () => {
    expect(autoNext(status({ state: 'paused' as StarterStatus['state'] }))).toEqual({ act: 'wait', word: null });
  });
});

describe('a POST answered with a final refusal stops at once', () => {
  const NODE = '02' + 'ab'.repeat(32);
  let dispose: (() => void) | undefined;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-23T18:00:00Z')); setLanguagePref('da'); localStorage.clear(); });
  afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.useRealTimers(); setLanguagePref('en'); });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

  it('the final set is the one Help knows', () => { expect(new Set(STARTER_FINAL_REASONS)).toEqual(FINAL); });

  it.each([...FINAL])('%s: no more reads, no asks; one line that stays, and Help names the reason', async (reason) => {
    const id = '12345678-1234-4234-8234-123456789abc';
    const api = {
      current: vi.fn(async (): Promise<StarterStatus> => status({ state: 'not_requested', request_id: null })),
      request: vi.fn(async (): Promise<StarterStatus> => status({ state: 'refused', request_id: id, reason })),
    };
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <StarterAutoRequest auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE} setupDone channels={null} api={api as never} />, mount);
    await flush();
    await vi.advanceTimersByTimeAsync(0); await flush();
    expect(api.request).toHaveBeenCalledTimes(1);
    const line = reason === 'already_served'
      ? 'Startboksen har allerede givet denne boks startpenge én gang og giver ikke flere. Skriv til den, der inviterede dig.'
      : 'Startboksen gav ingen startpenge til denne boks. Skriv til den, der inviterede dig.';
    expect(starterWait()).toMatchObject({ nodeId: NODE, word: 'afvist', reason });
    expect(starterWaitLine(NODE)).toEqual({ line });
    expect(helpReport({ box: 'ukendt', overview: null, starter: starterWait() })).toContain(`startpenge: afvist ${reason}\n`);
    const reads = api.current.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000); await flush();
    expect(api.current.mock.calls.length).toBe(reads);
    expect(api.request).toHaveBeenCalledTimes(1);
    // Still said after the asking ended.
    expect(starterWaitLine(NODE)).toEqual({ line });
  });

  const finalWith = async (reason: string, channels: () => StarterChannels | null) => {
    const api = {
      current: vi.fn(async (): Promise<StarterStatus> => status({ state: 'not_requested', request_id: null })),
      request: vi.fn(async (): Promise<StarterStatus> => status({ state: 'refused', request_id: '12345678-1234-4234-8234-123456789abc', reason })),
    };
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <StarterAutoRequest auto enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE} setupDone channels={channels()} api={api as never} />, mount);
    await flush();
    await vi.advanceTimersByTimeAsync(0); await flush();
  };

  it('already_served with a channel says nothing: that channel is the money', async () => {
    const [c, setC] = createSignal<StarterChannels | null>('none');
    await finalWith('already_served', c);
    expect(starterWaitLine(NODE)?.line).toContain('allerede givet');
    setC('not_active'); await flush();
    expect(starterWaitLine(NODE)).toBeNull();
    setC('none'); await flush();
    expect(starterWaitLine(NODE)?.line).toContain('allerede givet');
  });

  it('any final reason with money to send says nothing', async () => {
    const [c, setC] = createSignal<StarterChannels | null>('active_empty');
    await finalWith('budget_exhausted', c);
    expect(starterWaitLine(NODE)?.line).toBe('Startboksen gav ingen startpenge til denne boks. Skriv til den, der inviterede dig.');
    setC('funded'); await flush();
    expect(starterWaitLine(NODE)).toBeNull();
  });

  it('a reason Help does not know reads "afvist ukendt", never the raw text', () => {
    expect(helpReport({ box: 'ukendt', overview: null, starter: { nodeId: NODE, word: 'afvist', late: false, reason: null } })).toContain('startpenge: afvist ukendt\n');
  });

  it('English', async () => {
    setLanguagePref('en');
    await finalWith('revoked', () => null);
    expect(starterWaitLine(NODE)?.line).toBe('The starter box gave this box no starter money. Write to the person who invited you.');
  });
});

describe('the starter card says the same after a final refusal', () => {
  const NODE = '02' + 'ab'.repeat(32);
  let dispose: (() => void) | undefined;
  afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); });
  it.each([...FINAL].filter((r) => r !== 'already_served'))('%s', async (reason) => {
    setLanguagePref('da');
    const api = { current: vi.fn(async () => status({ state: 'refused', reason })), request: vi.fn() };
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE} api={api as never} />, mount);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mount.querySelector('[role="status"]')?.textContent).toContain('Startboksen gav ingen startpenge til denne boks. Skriv til den, der inviterede dig.');
  });
  it('already_served says its own reason', async () => {
    const api = { current: vi.fn(async () => status({ state: 'refused', reason: 'already_served' })), request: vi.fn() };
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <StarterBalance enabled network="signet" capabilities={['starter_channel_request_v1']} nodeId={NODE} api={api as never} />, mount);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mount.querySelector('[role="status"]')?.textContent).toBe('Request refused. This box has already had its starter balance.');
  });
});

/**
 * An outgoing call that waits looks alive: the avatar moves (a soft fade in place
 * under reduced motion), a line says so after 20 seconds, and while it rings the
 * red button is Cancel with one plain line on what is already paid.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { IDLE, type CallView } from '../src/control/call';
import type { MinutesView } from '../src/control/callMinutes';
import { CallSheetHead } from '../src/control/CallSheetHead';
import { CallRingingCost, LONG_WAIT_MS, callEndButtonKey } from '../src/control/callWait';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const view = (over: Partial<CallView>): CallView => ({ ...IDLE, peer: A, callId: ID, ...over });
const MINUTES: MinutesView = {
  agreedBlockMsat: 10_000, reservationMaxMsat: 15_000, reservation: null, confirmed: true, confirming: false, holdError: null,
  paidUntilMs: null, paidUntilBlocks: 0, blocks: 0, receiptsMsat: 0, paying: false,
  lostMinute: false, undeliveredMinute: false, undeliveredPendingId: null, stop: null, settled: false, final: false,
};

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
beforeEach(() => { root = document.createElement('div'); document.body.appendChild(root); });
afterEach(() => { dispose?.(); dispose = undefined; root.remove(); setLanguagePref('en'); vi.useRealTimers(); });

const head = (v: () => CallView) => {
  dispose = render(() => <CallSheetHead view={v()} name="Robin" known={true} nameId="n" statusId="s" now={0} />, root);
};

describe('a waiting call shows a sign of life', () => {
  it.each([
    ['calling', { phase: 'calling', outgoing: true }, true],
    ['ringing', { phase: 'ringing', outgoing: true }, true],
    ['connecting', { phase: 'connecting', outgoing: true }, true],
    ['incoming', { phase: 'incoming' }, false],
    ['live', { phase: 'live', liveAt: 1 }, false],
    ['ended', { phase: 'ended', reason: 'hangup' }, false],
  ] as const)('%s: the avatar is marked as waiting only while the call waits', (_label, over, waiting) => {
    head(() => view(over as Partial<CallView>));
    expect(root.querySelector('[data-call-avatar]')!.hasAttribute('data-call-waiting')).toBe(waiting);
  });

  const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const keyframes = (name: string) => {
    const at = css.indexOf(`@keyframes ${name}`);
    expect(at, name).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let i = css.indexOf('{', at);
    const start = i;
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) break;
    }
    return css.slice(start, i + 1);
  };

  it('the waiting avatar has a looping animation', () => {
    const rule = css.match(/\.call-avatar\[data-call-waiting\]\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/animation:\s*call-wait-ring\b[^;]*\binfinite\b/);
    keyframes('call-wait-ring');
  });

  it('under reduced motion it keeps a fade in place (opacity only), never a still or moving avatar', () => {
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{/g)].map((m) => {
      let depth = 0;
      let i = m.index! + m[0].length - 1;
      const start = i;
      for (; i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}' && --depth === 0) break;
      }
      return css.slice(start, i);
    }).join('\n');
    const rule = reduced.match(/\.call-avatar\[data-call-waiting\]\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    // Beats the global zero-duration, run-once rule for this one element.
    expect(rule![1]).toMatch(/animation-name:\s*call-wait-fade\s*!important/);
    expect(rule![1]).toMatch(/animation-duration:\s*[1-9][\d.]*s\s*!important/);
    expect(rule![1]).toMatch(/animation-iteration-count:\s*infinite\s*!important/);
    const fade = keyframes('call-wait-fade');
    expect(fade).toMatch(/opacity/);
    expect(fade).not.toMatch(/transform|translate|scale|box-shadow|margin|top|left/);
  });
});

describe('a long wait is said after 20 seconds', () => {
  it.each([
    ['en', 'This is taking longer than usual.'],
    ['da', 'Det tager længere tid end normalt.'],
  ] as const)('%s: ringing, then connecting, each count from their own start', (lang, words) => {
    vi.useFakeTimers();
    setLanguagePref(lang);
    const [v, setV] = createSignal(view({ phase: 'ringing', outgoing: true }));
    head(v);
    const line = () => root.querySelector('[data-call-long-wait]')?.textContent ?? null;
    vi.advanceTimersByTime(LONG_WAIT_MS - 100);
    expect(LONG_WAIT_MS).toBe(20_000);
    expect(line()).toBeNull();
    vi.advanceTimersByTime(100);
    expect(line()).toBe(words);
    setV(view({ phase: 'connecting', outgoing: true }));
    expect(line()).toBeNull();
    vi.advanceTimersByTime(LONG_WAIT_MS);
    expect(line()).toBe(words);
    setV(view({ phase: 'live', outgoing: true, liveAt: 1 }));
    expect(line()).toBeNull();
  });

  it('never on a live, incoming or ended card', () => {
    vi.useFakeTimers();
    const [v, setV] = createSignal(view({ phase: 'incoming' }));
    head(v);
    vi.advanceTimersByTime(LONG_WAIT_MS * 2);
    expect(root.querySelector('[data-call-long-wait]')).toBeNull();
    setV(view({ phase: 'ended', reason: 'timeout' }));
    vi.advanceTimersByTime(LONG_WAIT_MS * 2);
    expect(root.querySelector('[data-call-long-wait]')).toBeNull();
  });
});

describe('the red button while ringing', () => {
  it.each([
    [{ phase: 'calling', outgoing: true }, 'uiCancel'],
    [{ phase: 'ringing', outgoing: true }, 'uiCancel'],
    [{ phase: 'connecting', outgoing: true }, 'uiHangUp'],
    [{ phase: 'live', outgoing: true, liveAt: 1 }, 'uiHangUp'],
    [{ phase: 'reconnecting', outgoing: true, liveAt: 1 }, 'uiHangUp'],
  ] as const)('%o: %s', (over, key) => {
    expect(callEndButtonKey(view(over as Partial<CallView>))).toBe(key);
  });

  const cost = (v: CallView, routed = true) => {
    dispose = render(() => <CallRingingCost view={v} routed={routed} />, root);
    return root.querySelector('[data-call-ringing-cost]')?.textContent ?? null;
  };

  const max = () => root.querySelector('[data-call-ringing-max]')?.textContent ?? null;

  it.each([
    ['en', 'You have paid to ring. Minutes cost nothing until they answer.', 'If you cancel now, it costs at most 6 sats.'],
    ['da', 'Du har betalt for at ringe. Minutterne koster først, når de svarer.', 'Lægger du på nu, koster det højst 6 sats.'],
  ] as const)('%s: short lines on what is paid, and the most Cancel costs, for a paid-minutes call that rings', (lang, words, most) => {
    setLanguagePref(lang);
    expect(cost(view({ phase: 'ringing', outgoing: true, minutes: MINUTES, hangupMaxMsat: 6_000 }))).toBe(words);
    expect(max()).toBe(most);
  });

  it('the Cancel figure is the hangup ceiling rounded up, never down', () => {
    cost(view({ phase: 'ringing', outgoing: true, minutes: MINUTES, hangupMaxMsat: 5_001 }));
    expect(max()).toMatch(/at most .*6 sats\.$/);
  });

  it.each([
    ['unknown', null],
    ['missing', undefined],
    ['zero', 0],
    ['not a safe integer', Number.MAX_SAFE_INTEGER + 2],
  ] as const)('no Cancel figure when the ceiling is %s: the line is left out, never guessed', (_label, ceiling) => {
    expect(cost(view({ phase: 'ringing', outgoing: true, minutes: MINUTES, hangupMaxMsat: ceiling }))).not.toBeNull();
    expect(max()).toBeNull();
  });

  it('the old words are gone: no "a little", no "only if they answer"', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      const text = cost(view({ phase: 'ringing', outgoing: true, minutes: MINUTES, hangupMaxMsat: 6_000 }))!;
      expect(text).not.toMatch(/a little|only if|lidt|kun, hvis|tager den/);
      dispose?.(); dispose = undefined; root.innerHTML = '';
    }
  });

  it.each([
    ['calling (the offer is not paid yet)', { phase: 'calling', outgoing: true, minutes: MINUTES }, true],
    ['connecting (they answered)', { phase: 'connecting', outgoing: true, minutes: MINUTES }, true],
    ['live', { phase: 'live', outgoing: true, liveAt: 1, minutes: MINUTES }, true],
    ['ringing without paid minutes', { phase: 'ringing', outgoing: true, minutes: null }, true],
    ['ringing, not node-routed', { phase: 'ringing', outgoing: true, minutes: MINUTES }, false],
  ] as const)('no line when %s', (_label, over, routed) => {
    expect(cost(view(over as Partial<CallView>), routed)).toBeNull();
  });
});

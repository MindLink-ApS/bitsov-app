import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import type { JSX } from 'solid-js';
import { appDa, appEn } from '../src/appCopy';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { setLanguagePref } from '../src/i18n';
import { Onboarding } from '../src/onboarding/Onboarding';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { LocalTrustDisclosure } from '../src/onboarding/LocalTrustDisclosure';
import { AddDevice } from '../src/onboarding/AddDevice';
import { DANISH_LONGER, OVER_BUDGET, SCREENS_OVER } from './copy-word-budget.allowlist';

// Word budgets for what people read: an error line ≤8 words, a card line or
// hint ≤12, a screen ≤25 visible words (Details excluded); Danish may run 30 %
// longer than English. A ratchet: today's offenders are listed with their
// current counts, may only get shorter, and leave the list once they fit.

const ERROR_MAX = 8;
const CARD_MAX = 12;
const SCREEN_MAX = 25;
const DA_RATIO = 1.3;
const ERROR_KEY = /(Unknown|Refused|NotSent|Failed|CouldNot|Rejected)/;
const CARD_KEY = /(Hint|Note|Short)$/;

/** Words as a reader counts them: a placeholder {0} is one word. */
const words = (text: string) => text.replace(/\{\d+\}/g, 'X').split(/\s+/).filter(Boolean).length;
const BLOCKS = 'address,article,aside,blockquote,br,button,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,label,legend,li,main,nav,ol,p,pre,section,summary,table,td,th,tr,ul';
/** The text as read: block elements are separated, so "Title" + "Body" never join into one word; inline markup (Bit<b>Sov</b>) stays one word. */
export function visibleText(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(BLOCKS).forEach((el) => { el.before(' '); el.after(' '); });
  return copy.textContent ?? '';
}
const budgetFor = (key: string) => (ERROR_KEY.test(key) ? ERROR_MAX : CARD_KEY.test(key) ? CARD_MAX : null);

const en: Record<string, string> = { ...appEn, ...onboardingEn };
const da: Record<string, string> = { ...appDa, ...onboardingDa };

/** One rule for every list: within budget, or listed and no longer than listed; a listed entry still over budget. */
function ratchet(name: string, count: number, budget: number, listed: Record<string, number>, problems: string[]) {
  const allowed = listed[name];
  if (count > budget && allowed === undefined) problems.push(`${name}: ${count} words, budget ${budget} (new line over budget)`);
  if (allowed !== undefined && count > allowed) problems.push(`${name}: ${count} words, listed at ${allowed} (grew)`);
  if (allowed !== undefined && count <= budget) problems.push(`${name}: now fits (${count} ≤ ${budget}); remove it from the allowlist`);
}

describe('visibleText', () => {
  it('separates neighbouring blocks and keeps inline markup inside a word', () => {
    const root = document.createElement('div');
    root.innerHTML = '<h2>Title</h2><p>Body text</p><div><span>Bit</span><b>Sov</b> works</div><button>Next</button>';
    expect(words(root.textContent ?? '')).toBe(3);
    expect(words(visibleText(root))).toBe(6);
  });
  it('Danish may be 30 % longer, rounded down', () => {
    expect(Math.floor(10 * DA_RATIO)).toBe(13);
    expect(Math.floor(5 * DA_RATIO)).toBe(6);
  });
});

describe('copy word budget', () => {
  it('error lines ≤8 words and card lines ≤12 (English)', () => {
    const problems: string[] = [];
    for (const [key, text] of Object.entries(en)) {
      const budget = budgetFor(key);
      if (budget !== null) ratchet(key, words(text), budget, OVER_BUDGET, problems);
    }
    for (const key of Object.keys(OVER_BUDGET)) if (!(key in en)) problems.push(`${key}: listed but gone; remove it`);
    expect(problems).toEqual([]);
  });

  it('Danish runs at most 30 % longer than English', () => {
    const problems: string[] = [];
    for (const [key, text] of Object.entries(en)) {
      const n = words(text);
      if (n < 4) continue; // one- to three-word labels vary too much to compare
      // Rounded down: 30 % longer means at most that, never one word more.
      ratchet(key, words(da[key] ?? ''), Math.floor(n * DA_RATIO), DANISH_LONGER, problems);
    }
    for (const key of Object.keys(DANISH_LONGER)) if (!(key in en)) problems.push(`${key}: listed but gone; remove it`);
    expect(problems).toEqual([]);
  });

  describe('screens ≤25 visible words outside Details', () => {
    let dispose: (() => void) | undefined;
    afterEach(() => { dispose?.(); document.body.replaceChildren(); setLanguagePref('system'); });
    const visibleWords = async (view: () => JSX.Element, settle?: (root: HTMLElement) => Promise<void>) => {
      setLanguagePref('en');
      const root = document.createElement('div');
      document.body.append(root);
      dispose = render(view, root);
      await settle?.(root);
      const copy = root.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('details, .sr-only, svg, textarea').forEach((n) => n.remove());
      return words(visibleText(copy));
    };
    const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
    const screens: Record<string, () => Promise<number>> = {
      firstScreen: () => visibleWords(() => <Onboarding status={() => ({ ready: false, node_id: null, error: null })}
        pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}} />),
      trustPage: () => visibleWords(() => <LocalTrustDisclosure data-gate="g6" />),
      addDeviceTicket: () => visibleWords(() => <AddDevice api={async (input) => input.action === 'status'
        ? { state: 'ready', owner: true }
        : { state: 'ticket', uri: 'bitsov://pair/test', expires_at: Date.now() / 1000 + 300, pending: [] }} />,
      async (root) => { await flush(); [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('Add a device'))!.click(); await flush(); }),
    };
    it.each(Object.keys(screens))('%s', async (name) => {
      const problems: string[] = [];
      ratchet(name, await screens[name](), SCREEN_MAX, SCREENS_OVER, problems);
      expect(problems).toEqual([]);
    });
  });
});

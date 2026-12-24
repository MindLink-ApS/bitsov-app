import { createContext, createEffect, createSignal, Show, useContext } from 'solid-js';
import { t } from '../i18n';

/**
 * Test money or real money, from the box's own answer only. The network is the one the box
 * reports for itself (its overview, read for this box: a reading from another box is no answer).
 * Unknown, not read yet, or a name we do not know: neither claim. Never defaults to test, and the
 * build's own label plays no part.
 */
export type MoneyKind = 'test' | 'real' | null;
const TEST_MONEY_NETWORKS = new Set(['signet', 'testnet', 'testnet4', 'regtest']);
const REAL_MONEY_NETWORKS = new Set(['bitcoin', 'mainnet']);

export function moneyKindOf(network: string | null | undefined): MoneyKind {
  if (typeof network !== 'string') return null;
  const n = network.trim().toLowerCase();
  return TEST_MONEY_NETWORKS.has(n) ? 'test' : REAL_MONEY_NETWORKS.has(n) ? 'real' : null;
}

const [reading, setReading] = createSignal<{ box: string; network: string | null } | null>(null);

/** The box this app talks to now, and the network that box reported (null: not read or not for this box). */
export function setMoneyNetwork(box: string | null | undefined, network: string | null | undefined): void {
  const id = (box ?? '').trim().toLowerCase();
  const next = id ? { box: id, network: typeof network === 'string' ? network : null } : null;
  const now = reading();
  if (now?.box !== next?.box || now?.network !== next?.network) setReading(next);
}

export const moneyKind = (): MoneyKind => moneyKindOf(reading()?.network);
export const isTestMoney = (): boolean => moneyKind() === 'test';

const [strip, setStrip] = createSignal(false);
/** Whether the line that says test money stands over every page (a build that always shows it). */
export const testStripShown = strip;
export const setTestStripShown = setStrip;
/** Set around a page where that line is the mark: the same word is not said twice. A box with real money never had a mark to leave out. */
export const StripIsMark = createContext<() => boolean>(() => false);

/** One quiet mark where money is shown as money: the balance, the amount being paid or asked for, payment cards, Receive. */
export function TestMoneyMark() {
  const said = useContext(StripIsMark);
  return (
    <Show when={isTestMoney() && !said()}>
      <span class="test-money-mark" data-test-money>{t('testMoneyMark')}</span>
    </Show>
  );
}

const seenKey = (box: string) => `bitsov.test-money-seen.${box}`;
const seenNow = new Set<string>();
function seen(box: string): boolean {
  if (seenNow.has(box)) return true;
  try { return localStorage.getItem(seenKey(box)) === '1'; } catch { return false; }
}

/**
 * The first time the wallet shows test money for a box: one sentence, once per box. It follows the
 * box's answer while the wallet is open (the network may arrive later, or another box be chosen),
 * and a box counts as seen only once the sentence has been on the screen for it.
 */
export function TestMoneyFirst() {
  const said = useContext(StripIsMark);
  const [shownFor, setShownFor] = createSignal<string | null>(null);
  const box = () => (isTestMoney() && !said() ? reading()?.box ?? '' : '');
  const show = () => {
    const b = box();
    return !!b && (shownFor() === b || !seen(b));
  };
  createEffect(() => {
    const b = box();
    // Left for another box, or no longer test money: this visit's showing is over, so coming back does not show it again.
    if (shownFor() !== null && shownFor() !== b) { setShownFor(null); return; }
    if (!b || !show() || shownFor() === b) return;
    // Rendered for this box now: from here it counts as seen.
    seenNow.add(b);
    try { localStorage.setItem(seenKey(b), '1'); } catch { /* this session remembers */ }
    setShownFor(b);
  });
  return (
    <Show when={show()}>
      <p class="hint test-money-first" role="note" data-test-money-first>{t('testMoneyFirst')}</p>
    </Show>
  );
}

/** Test seam. */
export function resetTestMoneyForTests(): void {
  setReading(null);
  seenNow.clear();
  setStrip(false);
}

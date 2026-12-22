import { createSignal, onMount, Show } from 'solid-js';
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

/** One quiet mark where money is shown as money: the balance, the amount being paid or asked for, payment cards, Receive. */
export function TestMoneyMark() {
  return (
    <Show when={isTestMoney()}>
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
 * The first time the wallet is opened on a box with test money: one sentence, once per box.
 * It stays for that visit and is not shown again.
 */
export function TestMoneyFirst() {
  const box = reading()?.box ?? '';
  const first = isTestMoney() && !!box && !seen(box);
  onMount(() => {
    if (!first) return;
    seenNow.add(box);
    try { localStorage.setItem(seenKey(box), '1'); } catch { /* this session remembers */ }
  });
  return (
    <Show when={first && isTestMoney() && reading()?.box === box}>
      <p class="hint test-money-first" role="note" data-test-money-first>{t('testMoneyFirst')}</p>
    </Show>
  );
}

/** Test seam. */
export function resetTestMoneyForTests(): void {
  setReading(null);
  seenNow.clear();
}

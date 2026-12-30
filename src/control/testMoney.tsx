import { createEffect, createSignal, Match, Show, Switch } from 'solid-js';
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

const [hostMainnet, setHostMainnet] = createSignal(false);
/** The host says it is the mainnet beta (`node_status`); App keeps it for as long as it runs. */
export const setMainnetBuild = (on: boolean): void => { setHostMainnet(on); };
/**
 * This app is the mainnet beta. It never says which money is on the screen: that is the box's own
 * answer (`moneyKind`). Here it only means that a missing answer is said, and never left out.
 */
export const mainnetBuild = (): boolean => hostMainnet() || import.meta.env.VITE_MAINNET_BETA === '1';
/** Money here is real, or this app cannot rule it out. */
export const mayBeRealMoney = (): boolean => moneyKind() === 'real' || mainnetBuild();

/**
 * One mark where money is shown as money: the balance, the amount being paid or asked for, payment
 * cards, Receive. It says what the box says: test money, or real bitcoin with the network's name.
 * In the mainnet beta a box that has not said its network is marked as unknown; elsewhere an
 * unknown network has no mark. The mainnet beta never says "test money": a box that names a test
 * network is another network there, and is marked as that.
 */
export function TestMoneyMark() {
  return (
    <Switch>
      <Match when={isTestMoney() && mainnetBuild()}><span class="test-money-mark unknown-money-mark" data-money-other>{t('otherNetworkMark')}</span></Match>
      <Match when={isTestMoney()}><span class="test-money-mark" data-test-money>{t('testMoneyMark')}</span></Match>
      <Match when={moneyKind() === 'real'}><span class="test-money-mark real-money-mark" data-real-money>{t('realMoneyMark')}</span></Match>
      <Match when={mainnetBuild()}><span class="test-money-mark unknown-money-mark" data-money-unknown>{t('unknownMoneyMark')}</span></Match>
    </Switch>
  );
}

/**
 * The mainnet beta's line at the top of every screen, by the same answer from the box. `refused`:
 * the host read another network from the box and stopped before connecting.
 */
export const mainnetSays = (refused = false): 'real' | 'other' | 'unknown' =>
  (refused || isTestMoney() ? 'other' : moneyKind() === 'real' ? 'real' : 'unknown');
export const mainnetBanner = (refused = false): string =>
  t(({ real: 'obMainnetBeta', other: 'obMainnetBetaOtherBox', unknown: 'obMainnetBetaNoAnswer' } as const)[mainnetSays(refused)]);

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
  const [shownFor, setShownFor] = createSignal<string | null>(null);
  // Never in the mainnet beta: it has no word about test money.
  const box = () => (isTestMoney() && !mainnetBuild() ? reading()?.box ?? '' : '');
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
  setHostMainnet(false);
  seenNow.clear();
}

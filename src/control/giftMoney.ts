import { t } from '../i18n';

/**
 * Networks whose coins are worth nothing. Not `TEST_NETWORKS`: that list decides which
 * onboarding steps run, and this one only what money is called.
 */
const TEST_MONEY_NETWORKS = new Set(['signet', 'testnet', 'testnet4', 'regtest']);

/**
 * What a friend's gift is called. The host and the box let it run on every
 * Bitcoin network, real money included, so it is "test money" only when this
 * box says it is on a test network. Real, unknown or not read yet: "starter money".
 */
export function giftMoney(network: string | null | undefined): string {
  const test = typeof network === 'string' && TEST_MONEY_NETWORKS.has(network.trim().toLowerCase());
  return t(test ? 'caGiftTestMoney' : 'caGiftStarterMoney');
}

/** A line that names the gift: its `{0}` is that word, wherever it stands, and the line starts with a capital. */
export function giftLine(network: string | null | undefined, key: Parameters<typeof t>[0], ...rest: string[]): string {
  const line = t(key, giftMoney(network), ...rest);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

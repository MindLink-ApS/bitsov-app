import { t } from '../i18n';
import { denom } from './prefs';
import { estimatedSats, satUnit, sats, satsWhole, wholeSats } from './format';

/** The contact's state as the thread header says it. */
export type HeadStatus = 'online' | 'offline' | 'connecting';

/**
 * The header's rate chip: what one message costs here at most, in whole sats
 * rounded up (still a true ceiling, so no "about"), "≈" for an estimate, and
 * the member count for a room. A dash while the price is not known.
 */
export function headChip(msat: number | null, estimate: boolean, members?: number): string {
  if (msat === null || !Number.isSafeInteger(msat) || msat < 0) return '–';
  let figure: string;
  if (estimate) figure = `${estimatedSats(msat, true, 'up', true)} ${satUnit(msat, 'up')}`;
  else if (denom() === 'btc') figure = `${sats(msat, 'up', true)} ${satUnit(msat, 'up')}`;
  else figure = `${satsWhole(wholeSats(msat, 'up').sats, true)} ${satUnit(msat, 'up')}`;
  if (members === undefined) return figure;
  return `${figure} · ${members === 1 ? t('headMember') : t('headMembers', members)}`;
}

/**
 * Connecting while our own box is unreachable, or while nothing is known yet
 * and the price is still being read; offline when the node says so or the
 * recipient's node refused as offline; online otherwise.
 */
export function headStatus(s: { linkDown: boolean; connected: boolean | undefined; offline: boolean; loading?: boolean }): HeadStatus {
  if (s.linkDown) return 'connecting';
  if (s.offline || s.connected === false) return 'offline';
  if (s.connected === true) return 'online';
  return s.loading ? 'connecting' : 'offline';
}

export const headStatusWord = (s: HeadStatus): string =>
  t(s === 'online' ? 'headStatusOnline' : s === 'offline' ? 'headStatusOffline' : 'headStatusConnecting');

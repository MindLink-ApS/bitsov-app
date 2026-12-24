import { t } from '../i18n';
import { denom } from './prefs';
import { estimatedSats, satUnit, sats, satsWhole, wholeSats } from './format';

/** The contact's state as the thread header says it. */
export type HeadStatus = 'online' | 'offline' | 'connecting' | 'unknown';

/** How long the refresh may spin before it stops and offers a retry instead. */
export const HEAD_SPIN_TIMEOUT_MS = 15_000;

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
 * Connecting only while our own box is unreachable, and the words say that it is the box:
 * a price still being read says nothing of the person (the refresh beside it spins). Offline when the node says so or the
 * recipient's node refused as offline; online when the node says so; unknown
 * when nothing says either way (never guessed as offline).
 */
export function headStatus(s: { linkDown: boolean; connected: boolean | undefined; offline: boolean }): HeadStatus {
  if (s.linkDown) return 'connecting';
  if (s.offline || s.connected === false) return 'offline';
  if (s.connected === true) return 'online';
  return 'unknown';
}

/** The status in words, as a screen reader says it. */
export const headStatusWord = (s: HeadStatus): string =>
  t(s === 'online' ? 'headStatusOnline' : s === 'offline' ? 'headStatusOffline' : s === 'unknown' ? 'headStatusUnknown' : 'headStatusConnecting');

/** The status as the header shows it: a neutral dash when it is not known. */
export const headStatusShown = (s: HeadStatus): string => (s === 'unknown' ? '–' : headStatusWord(s));

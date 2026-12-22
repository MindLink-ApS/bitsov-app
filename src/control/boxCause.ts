import { displayDeviceWord, t } from '../i18n';
import { appPlatform, isMacOS } from '../platform';
import { boxEndLine, restarting, type BoxEnd } from './boxEnd';
import type { NodeOverview } from './types';

/**
 * Why the box cannot send money right now: one line per cause, and only what is true of it.
 * Display only: what is held back is decided elsewhere.
 */
export type BoxCause = 'stopped' | 'again' | 'starting' | 'link' | 'catching-up' | 'offline' | 'held' | 'not-ready';

export function boxCause(s: { stopped?: boolean; end?: BoxEnd | null; live: boolean; remote?: boolean; ready: boolean; retryAfterSecs?: number | null; overview: NodeOverview | null }): BoxCause {
  // A crash is over in a few seconds most times: until then it is only starting.
  if (restarting(s.end)) return s.end === 'again' ? 'again' : 'starting';
  if (s.stopped) return 'stopped';
  // A link to a box elsewhere is tried again and again.
  if (!s.live) return s.remote || s.retryAfterSecs || s.ready ? 'link' : 'starting';
  switch (s.overview?.money_ready === false ? s.overview.readiness?.state : undefined) {
    case 'synchronizing': return 'catching-up';
    // The box could not get Bitcoin data: its own network, or the public chain source limiting
    // it ("too many requests") look the same here. It waits up to a minute and tries again.
    case 'offline': case 'retrying': return 'offline';
    // Its payment part ended for good: the box says no more retries.
    case 'failed': case 'stopped': return 'held';
    default: return 'not-ready';
  }
}

/** Ends only when the box is started again: by a press where the host says so, else by BitSov itself. */
export const causeNeedsReopen = (cause: BoxCause, remote?: boolean) => !remote && (cause === 'stopped' || cause === 'held');

/** This device as the rest of the app names it: Mac, computer (another desktop), iPad, or phone. */
export const thisDeviceWord = () => appPlatform() === 'desktop' && isMacOS() ? 'Mac' : displayDeviceWord();

/**
 * `macOffline`: this device itself says it is offline (`macSaysOffline`). Only then is "check
 * that this {device} is online" added: the box's own state never tells whose network is at fault.
 */
export function boxCauseLine(cause: BoxCause, remote?: boolean, end?: BoxEnd | null, macOffline?: boolean): string {
  switch (cause) {
    case 'stopped': return boxEndLine(end);
    case 'again': return boxEndLine('again');
    case 'starting': return t('causeStarting');
    case 'link': return t('causeLink');
    case 'catching-up': return t('causeCatchingUp');
    case 'offline': return macOffline ? `${t('causeOffline')} ${t('causeThisDeviceOffline', thisDeviceWord())}` : t('causeOffline');
    case 'held': return t(remote ? 'causeHeldRemote' : 'causeHeld');
    case 'not-ready': return t('causeNotReady');
  }
}

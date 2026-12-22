import { t } from '../i18n';
import type { NodeOverview } from './types';

/**
 * Why the box cannot send money right now: one line per cause, and only what is true of it.
 * `again` marks a cause that ends by quitting BitSov and opening it again (nothing in the app
 * or the box starts it again by itself). Display only: what is held back is decided elsewhere.
 */
export type BoxCause = 'stopped' | 'starting' | 'link' | 'catching-up' | 'offline' | 'held' | 'not-ready';

export function boxCause(s: { stopped?: boolean; live: boolean; remote?: boolean; ready: boolean; retryAfterSecs?: number | null; overview: NodeOverview | null }): BoxCause {
  if (s.stopped) return 'stopped';
  // The box on this computer comes up once; a link to a box elsewhere is tried again and again.
  if (!s.live) return s.remote || s.retryAfterSecs || s.ready ? 'link' : 'starting';
  switch (s.overview?.money_ready === false ? s.overview.readiness?.state : undefined) {
    case 'synchronizing': return 'catching-up';
    // The box could not reach the Bitcoin network; it waits up to a minute and tries again.
    case 'offline': case 'retrying': return 'offline';
    // Its payment part ended for good: the box says no more retries.
    case 'failed': case 'stopped': return 'held';
    default: return 'not-ready';
  }
}

/** Ends only when the box is started again, which on this computer is BitSov itself. */
export const causeNeedsReopen = (cause: BoxCause, remote?: boolean) => !remote && (cause === 'stopped' || cause === 'held');

export function boxCauseLine(cause: BoxCause, remote?: boolean): string {
  switch (cause) {
    case 'stopped': return t('causeStopped');
    case 'starting': return t('causeStarting');
    case 'link': return t('causeLink');
    case 'catching-up': return t('causeCatchingUp');
    case 'offline': return t(remote ? 'causeOfflineRemote' : 'causeOffline');
    case 'held': return t(remote ? 'causeHeldRemote' : 'causeHeld');
    case 'not-ready': return t('causeNotReady');
  }
}

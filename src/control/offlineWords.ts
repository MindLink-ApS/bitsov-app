/**
 * The one place that words "their box did not answer because it is not connected".
 *
 * What stands on screen may be older than what is known now, so callers keep the
 * refusal as it came and ask here each time it is shown. `tests/offline-words.test.ts`
 * lists every combination.
 */

import { t } from '../i18n';
import { hostText, RECIPIENT_OFFLINE } from './hostCopy';

/**
 * What was refused: a price that could not be read; a send the host proved unpaid and
 * unsent; or a send without that proof, which is never called unpaid here.
 */
export type OfflineReason = 'price' | 'unsent' | 'unproven';
/** What is known now. `connected`: the box listed them as connected after the refusal. */
export type Reach = { connected: boolean; reached: boolean };

export function offlineLine(reason: OfflineReason, now: Reach, name: string): string {
  if (now.connected) return t(reason === 'price' ? 'offlineBackPrice' : reason === 'unsent' ? 'offlineBackUnsent' : 'offlineBackUnproven', name);
  if (!now.reached) return t(reason === 'unsent' ? 'contactNotReachedUnsent' : 'contactNotReachedYet', name);
  if (reason === 'unsent') return hostText(RECIPIENT_OFFLINE);
  return t(reason === 'price' ? 'caContactOfflineTryWhenOnline' : 'offlineStill', name);
}

/**
 * The recipient's node is offline. The host passes the node's refusal on as
 * `<path> failed (<status>): Recipient is offline. ...` (a quote read may add
 * a `Quote unavailable: ` prefix); the node's own text starts with
 * "Recipient is offline", the same text the host's send path matches on.
 * A send the host proved unpaid carries `recipient_offline` instead.
 */
export function recipientOffline(error: unknown): boolean {
  if (error && typeof error === 'object' && 'recipient_offline' in error && error.recipient_offline === true) return true;
  const text = typeof error === 'string' ? error
    : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : '';
  return /(?:^|\bfailed \(\d{3}\): )Recipient is offline\b/.test(text);
}

/** A refused send in words. Any other refusal keeps its own. */
export function refusalLine(error: { message: string; recipient_offline?: true }, now: Reach, name: string): string {
  if (!recipientOffline(error)) return error.message;
  return offlineLine(error.recipient_offline ? 'unsent' : 'unproven', now, name);
}

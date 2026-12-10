import { t as tr } from '../i18n';
import { HOST_COPY_DA, hostText } from './hostCopy';
import { asActionError } from './state';

/**
 * A card dial (Knock, or the first send to a read card) that failed, said in
 * plain words. Opening a front door only connects: nothing is sent and
 * nothing is paid on any of these paths.
 *
 * Only an allow-list is shown as it is: the plain sentences the host's
 * open_front_door returns itself (pinned to its source by a test), and the
 * app's own words for a box that is not ready. Every other text is the node's
 * or the transport's own and never reaches the owner:
 * - the node's front_door_* refusals each say what to do (your own card, allow
 *   the local address, ask for a fresh card);
 * - the node reached someone else or dialled an address the card does not
 *   allow: ask for a fresh card;
 * - your own box did not answer: say so, not that their box did not;
 * - anything else: we could not reach their box just now, try again later.
 */
export const DIAL_HOST_SENTENCES: readonly string[] = [
  'This front door has expired. Ask for a fresh one.',
  'This front door points to a local network address ({}). Allow it on the card first. Nothing was sent.',
  'Your node cannot open front doors yet.',
  'Your node only connects to peers you added yourself, and a front door does not add one. Nothing was sent.',
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (template: string) => new RegExp(`^${template.split(/\{\d*\}/).map(escape).join('.+')}$`);
// Each sentence as the host says it, and as the app's sample source says it in Danish.
const KEPT = DIAL_HOST_SENTENCES.flatMap((en) => {
  const da = HOST_COPY_DA.find(([e]) => e === en)?.[1];
  return da ? [pattern(en), pattern(da)] : [pattern(en)];
});

const textOf = (e: unknown): string =>
  typeof e === 'string' ? e : String((e as { message?: unknown } | null)?.message ?? e);

export function plainDialFailure(e: unknown): string {
  const known = asActionError(e);
  if (known.code === 'not_ready') return known.message;
  const raw = textOf(e);
  if (KEPT.some((p) => p.test(raw))) return hostText(raw);
  if (raw.includes('front_door_local_consent_required')) return tr('dialLocalConsentNothingPaid');
  if (raw.includes('front_door_invalid: this is your own front door')) return tr('dialOwnCardNothingPaid');
  if (raw.includes('front_door_invalid') || /connected to someone else|dialed an address this front door does not allow/.test(raw)) {
    return tr('dialLedElsewhereNothingPaid');
  }
  if (/^\/front-door\/open (request|response read) failed\b/.test(raw)) return tr('dialOwnNodeNoAnswerNothingPaid');
  return tr('dialFailedNothingPaid');
}

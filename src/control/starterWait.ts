import { createSignal } from 'solid-js';
import { t, type CopyKey } from '../i18n';
import type { WalletOverview } from './types';
import { spendNow } from './wallet';

/**
 * Where the automatic starter request stands, as one fixed word. Help copies the word as it is
 * (`startpenge`), so it is never the box's or the hub's own text.
 */
export type StarterWaitWord = 'venter' | 'aabner' | 'klar' | 'not_invited' | 'hub_busy' | 'hub_capacity'
  | 'ln_peer_not_connected' | 'hub_insufficient_funds' | 'daily_cap_reached' | 'intet_svar' | 'boks_ikke_klar'
  /** The person's own box did not answer a read: not the starter box, and nothing for whoever invited them. */
  | 'boks_svarer_ikke'
  /** The starter box refused this box for good (`reason` says why): a line that stays. */
  | 'afvist';
export const STARTER_WAIT_WORDS: readonly StarterWaitWord[] = ['venter', 'aabner', 'klar', 'not_invited', 'hub_busy',
  'hub_capacity', 'ln_peer_not_connected', 'hub_insufficient_funds', 'daily_cap_reached', 'intet_svar', 'boks_ikke_klar',
  'boks_svarer_ikke', 'afvist'];

/**
 * The hub's refusals that are final for this box (the node's starter_hub.rs `refusal(…)` and
 * konsensus-storage starter.rs; tests/starter-every-answer.test.tsx). Help names the one it was.
 */
export const STARTER_FINAL_REASONS = ['already_served', 'network_mismatch', 'invalid_request', 'ln_signature_invalid',
  'operation_mismatch', 'starter_disabled', 'budget_exhausted', 'expired', 'revoked', 'aborted', 'subsidy_zero_amount',
  'missing_lightning_addr', 'price_open'] as const;
export type StarterFinalReason = typeof STARTER_FINAL_REASONS[number];
export const starterFinalReason = (reason: string | null | undefined): StarterFinalReason | null =>
  ((STARTER_FINAL_REASONS as readonly string[]).includes(reason ?? '') ? reason as StarterFinalReason : null);

/** After this long without money from the first automatic request, the app says so plainly. */
export const STARTER_LATE_MS = 30 * 60 * 1000;

export type StarterWait = { nodeId: string; word: StarterWaitWord; late: boolean; /** With `afvist`: the final reason. */ reason?: StarterFinalReason | null };

const [wait, setWait] = createSignal<StarterWait | null>(null);
/** The automatic starter request's own state; null while none runs. */
export const starterWait = wait;
export const noteStarterWait = (next: StarterWait | null) => setWait(next);

/** The hub's refusal codes the app words, each with the fixed word it stands for. */
export const STARTER_REASON_WORD: Readonly<Record<string, StarterWaitWord>> = {
  not_invited: 'not_invited',
  hub_busy: 'hub_busy',
  rate_limited: 'hub_busy',
  hub_capacity: 'hub_capacity',
  ln_peer_not_connected: 'ln_peer_not_connected',
  hub_insufficient_funds: 'hub_insufficient_funds',
  daily_cap_reached: 'daily_cap_reached',
};
export const starterReasonWord = (reason: string | null | undefined): StarterWaitWord | null =>
  (reason && Object.prototype.hasOwnProperty.call(STARTER_REASON_WORD, reason) ? STARTER_REASON_WORD[reason] : null);

/** One true sentence for why the money has not come; what happens next is said beside it. */
export const STARTER_WAIT_SENTENCE: Partial<Record<StarterWaitWord, CopyKey>> = {
  not_invited: 'starterNotInvited',
  hub_busy: 'starterHubBusy',
  hub_capacity: 'starterHubCapacity',
  ln_peer_not_connected: 'starterNotReached',
  hub_insufficient_funds: 'starterRefusedNoFunds',
  daily_cap_reached: 'starterRefusedDailyCap',
  intet_svar: 'starterNoAnswer',
};

/**
 * What the wallet's channel list says for the starter money: no channel; a channel not active yet
 * (still opening, or down); an active one with nothing to send; or money to send now, the very
 * figure Send uses (`spendNow`, `lightning_spendable_sats`). Null while the list is not read.
 */
export type StarterChannels = 'none' | 'not_active' | 'active_empty' | 'funded';
export function starterChannels(w: WalletOverview | null | undefined): StarterChannels | null {
  if (!w || !Array.isArray(w.channels)) return null;
  if (!w.channels.some((c) => c.active === true)) return w.channels.length ? 'not_active' : 'none';
  // A channel is active here, so this is a figure or not known, never "connecting": no box to name.
  const n = spendNow(w, false, null);
  return typeof n === 'number' && n > 0 ? 'funded' : 'active_empty';
}

/** The automatic request runs for this box: the app itself asks again. */
export const starterAutoRunsFor = (nodeId: string | null | undefined) => {
  const w = wait();
  return !!w && !!nodeId && w.nodeId.toLowerCase() === nodeId.toLowerCase() && w.word !== 'klar' && w.word !== 'afvist';
};

/**
 * The line where a person waits for the first money (the meeting page and the chat): on its way,
 * with why it has not come yet and that the app asks again; after half an hour, that it has not
 * come and whom to ask. Null when no automatic request runs for this box or it was served.
 */
export function starterWaitLine(nodeId: string | null | undefined): { line: string; state?: string } | null {
  const w = wait();
  // Refused for good, and no money: one line that stays, and whom to ask. Already given once is said as that.
  if (w && nodeId && w.word === 'afvist' && w.nodeId.toLowerCase() === nodeId.toLowerCase()) {
    return { line: t(w.reason === 'already_served' ? 'starterServedNoChannel' : 'starterGaveNone') };
  }
  if (!w || !starterAutoRunsFor(nodeId)) return null;
  // The person's own box did not answer: said as that, at any time; the app keeps asking it.
  if (w.word === 'boks_svarer_ikke') return { line: t('starterOwnBoxNoAnswer') };
  // The box has not asked anyone yet: nothing is on its way, and nobody else can help with that.
  if (w.word === 'boks_ikke_klar') return { line: t(w.late ? 'starterBoxNotReadyLate' : 'starterBoxNotReady') };
  if (w.late) return { line: t('starterLate') };
  if (w.word === 'aabner') return { line: t('starterOnTheWay'), state: t('starterMakingReady') };
  const key = STARTER_WAIT_SENTENCE[w.word];
  return key ? { line: t('starterOnTheWay'), state: `${t(key)} ${t('starterTriesAgain')}` } : { line: t('starterOnTheWay') };
}

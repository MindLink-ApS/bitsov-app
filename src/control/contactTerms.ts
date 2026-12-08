import { appEn } from '../appCopy';

/** Contact envelope 24-hour budget. Must equal Rust `device::DEFAULT_BUDGET_MSAT`. */
export const CONTACT_BUDGET_MSAT = 200_000;
const DEFAULT_PER_ACT_MSAT = 10_000;
const MIN_PER_ACT_MSAT = 1_000;

export interface ContactTerms {
  budgetMsat: number;
  perActMsat: number;
  budgetText: string;
  perActText: string;
  peerKey: string;
  sentence: string;
}

/** Matches Rust `device::default_per_act(quoted_msat, budget_msat)`. */
export function contactPerActMsat(
  quotedMsat: number | null,
  budgetMsat: number = CONTACT_BUDGET_MSAT,
): number {
  const budget = Math.max(0, Math.trunc(budgetMsat));
  const raw = quotedMsat === null ? DEFAULT_PER_ACT_MSAT : Math.max(0, Math.trunc(quotedMsat));
  const max = Math.max(budget, MIN_PER_ACT_MSAT);
  return Math.min(Math.max(raw, MIN_PER_ACT_MSAT), max);
}

/** Matches Rust `device::contact_key(peer)`. */
export function contactKeyLabel(peer: string): string {
  return `node ${peer.slice(0, 8)}…${peer.slice(-8)}`;
}

function groupDigits(digits: string): string {
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += '\u202f';
    out += digits[i];
  }
  return out;
}

/** Matches Rust `format::grouped_amount(msat)` (U+202F grouping, integer msat for fractions). */
export function groupedAmount(msat: number): string {
  const n = Math.max(0, Math.trunc(msat));
  if (n === 1_000) return '1 sat';
  if (n % 1_000 === 0) return `${groupDigits(String(n / 1_000))} sats`;
  return `${groupDigits(String(n))} msat`;
}

/** Builds the exact Touch ID sheet terms sentence (matching Rust `device::intent_reason`) and its values. */
export function contactTermsText(
  peer: string,
  quotedMsat: number | null,
  budgetMsat: number = CONTACT_BUDGET_MSAT,
): ContactTerms {
  const budget = Math.max(0, Math.trunc(budgetMsat));
  const perActMsat = contactPerActMsat(quotedMsat, budget);
  const budgetText = groupedAmount(budget);
  const perActText = groupedAmount(perActMsat);
  const peerKey = contactKeyLabel(peer);
  const args = [budgetText, perActText, peerKey];
  const filled = appEn.uiApproveSendTerms.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)] ?? '');
  const sentence = filled[0].toLowerCase() + filled.slice(1);
  return { budgetMsat: budget, perActMsat, budgetText, perActText, peerKey, sentence };
}

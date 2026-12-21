/**
 * Build flag `VITE_BETA_SPEND_LIMITS` (off by default).
 *
 * When set to the exact value `"1"`, spend limits this app sets up from now on
 * start at the beta figures: at most 6,000 sats a payment and 25,000 sats a
 * week. It never changes a limit the owner already approved, and it never
 * changes a number the node keeps: a raise still needs the owner's Touch ID.
 * src-tauri reads the same flag at build time (`budget::beta_spend_limits`).
 */
export type BetaSpendLimitsEnv = { VITE_BETA_SPEND_LIMITS?: string };

export function betaSpendLimitsEnabled(env?: BetaSpendLimitsEnv): boolean {
  // A direct member read, so the build's `define` (vite.config.ts) decides it.
  return (env ? env.VITE_BETA_SPEND_LIMITS : import.meta.env.VITE_BETA_SPEND_LIMITS) === '1';
}

/** The beta figures. */
export const BETA_PER_PAYMENT_MSAT = 6_000_000;
export const BETA_WEEK_MSAT = 25_000_000;
/** A book this app has never saved starts with this all-in limit (mirrors budget.rs `BETA_BOOK_CEILING_MSAT`). */
export const BETA_BOOK_CEILING_MSAT = BETA_WEEK_MSAT;

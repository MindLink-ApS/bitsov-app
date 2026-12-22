/**
 * Build flag `VITE_BETA_SPEND_LIMITS` (off by default).
 *
 * When set to the exact value `"1"`, spend limits this app sets up from now on
 * start at the beta figures: at most 6,000 sats a payment, 12,500 sats a day
 * and 25,000 sats a week. It never changes a limit the owner already approved, and it never
 * changes a number the node keeps: a raise still needs the owner's Touch ID.
 * src-tauri reads the same flag at build time (`budget::beta_spend_limits`).
 */
export type BetaSpendLimitsEnv = { VITE_BETA_SPEND_LIMITS?: string };

export function betaSpendLimitsEnabled(env?: BetaSpendLimitsEnv): boolean {
  // A direct member read, so the build's `define` (vite.config.ts) decides it.
  return (env ? env.VITE_BETA_SPEND_LIMITS : import.meta.env.VITE_BETA_SPEND_LIMITS) === '1';
}

/** The requested beta figures. */
export const BETA_PER_PAYMENT_MSAT = 6_000_000;
/** Rolling 24 hours, the same as the box's `[spend] max_daily_sats`. */
export const BETA_DAY_MSAT = 12_500_000;
export const BETA_WEEK_MSAT = 25_000_000;
/**
 * A book this app has never saved starts with this all-in limit for its
 * rolling day (mirrors budget.rs `BETA_BOOK_CEILING_MSAT`): the beta day. Its
 * rolling week is `BETA_WEEK_MSAT`.
 */
export const BETA_BOOK_CEILING_MSAT = BETA_DAY_MSAT;

/**
 * What the node signs and lets through today, compiled in here so a test can
 * hold every number this app asks for to them (weekly_budget.rs has the same).
 * Above them the node refuses: the app asks for these, and its checks before
 * Confirm say the node's number in words.
 */
export const NODE_WEEKLY_MAX_DAILY_MSAT = 2_500_000;
export const NODE_WEEKLY_MAX_DAYS = 7;
/** The node's default speed stop on a grant: sats reserved in any 10 minutes. */
export const NODE_BREAKER_MSAT_PER_10_MINUTES = 1_000_000;

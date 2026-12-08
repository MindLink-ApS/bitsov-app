/**
 * Skip the first-spend sheet on a single-owner box whose next step is this
 * device's own Touch ID weekly approval.
 *
 * Off by default. Only the exact value `1` in `VITE_FIRST_SPEND_DEFAULT` turns
 * it on; fixed at build time by `vite.config.ts` from the parent process
 * environment (same pattern as `VITE_STARTER_BALANCE`). Unset or any other
 * value keeps the sheet unchanged.
 */
export type FirstSpendDefaultEnv = { VITE_FIRST_SPEND_DEFAULT?: string };

export function firstSpendDefault(env: FirstSpendDefaultEnv = import.meta.env as FirstSpendDefaultEnv): boolean {
  return env.VITE_FIRST_SPEND_DEFAULT === '1';
}

/**
 * Dev-server env for Playwright suites that need one onboarding flag.
 *
 * An onboarding flag at "1" needs a test-network build label (vite.config.ts,
 * `n4Flag`), and in a test-network build every flag not set to "0" is on. So
 * a suite that needs one flag gets the regtest label, that flag, and the other
 * five pinned to "0": the same app it ran against before the label existed.
 * The list mirrors `N4_FLAGS` in vite.config.ts (pinned by
 * tests/playwright-n4-env.test.ts). This file does not import vite.config.ts,
 * so the Playwright config loader never loads Vite.
 */
export const PLAYWRIGHT_N4_FLAGS = [
  'VITE_TRUST_IN_SETUP',
  'VITE_TOUCH_SEND_FIRST',
  'VITE_STARTER_BALANCE',
  'VITE_STARTER_AUTO',
  'VITE_KNOCK_IN_SEND',
  'VITE_PASTE_ON_WELCOME',
] as const;

export function onlyN4Flag(on: (typeof PLAYWRIGHT_N4_FLAGS)[number]): Record<string, string> {
  const env: Record<string, string> = { BITSOV_BUILD_NETWORK: 'regtest' };
  for (const name of PLAYWRIGHT_N4_FLAGS) env[name] = name === on ? '1' : '0';
  return env;
}

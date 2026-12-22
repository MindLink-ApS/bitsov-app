import { expect, it } from 'vitest';
import { appVersion, releaseBuildFlags, releaseFlagsPlugin } from '../vite.config';

// A release DMG names its app version, and its frontend build records the
// flags it was built with, so the packaging script can check the finished app
// (scripts/package-mac.sh --release). Other builds are as before.

it('the app version is the release input when one is given, else package.json', () => {
  expect(appVersion({})).toMatch(/^\d+\.\d+\.\d+$/);
  expect(appVersion({ BITSOV_APP_VERSION: '0.4.2' })).toBe('0.4.2');
  expect(appVersion({ BITSOV_APP_VERSION: ' ' })).toBe(appVersion({}));
  expect(appVersion({ BITSOV_APP_VERSION: 'v1' })).toBe(appVersion({}));
});

it('records the same values the build defines', () => {
  expect(releaseBuildFlags({
    BITSOV_BUILD_NETWORK: 'signet', VITE_STARTER_BALANCE: '1', VITE_STARTER_AUTO: '1',
    VITE_BETA_SPEND_LIMITS: '1', VITE_BETA_FUNDING_CAP_SATS: '21000', VITE_CALL_VIDEO: 'node',
    VITE_RAIL_ADVANCED: 'off', BITSOV_APP_VERSION: '0.4.2',
  })).toEqual({
    app_version: '0.4.2', network: 'signet', starter_balance: '1', starter_auto: '1', spend_limits: '1',
    funding_cap_sats: '21000', call_video: 'node', call_seal: 'off', rail_advanced: 'off',
  });
  // A typo is recorded as what the app got: the cap off, the limits off.
  const typo = releaseBuildFlags({ VITE_BETA_FUNDING_CAP_SATS: '21k', VITE_BETA_SPEND_LIMITS: 'yes' });
  expect([typo.funding_cap_sats, typo.spend_limits]).toEqual(['', '0']);
});

it('writes the record only for a release build', () => {
  const emitted: { fileName: string; source: string }[] = [];
  const ctx = { emitFile: (f: { fileName: string; source: string }) => emitted.push(f) };
  const hook = (env: Record<string, string>) => (releaseFlagsPlugin(env).generateBundle as unknown as (this: typeof ctx) => void).call(ctx);
  hook({});
  expect(emitted).toEqual([]);
  hook({ BITSOV_RELEASE: '1', BITSOV_APP_VERSION: '0.4.2' });
  expect(emitted.map((f) => f.fileName)).toEqual(['build-flags.json']);
  expect(JSON.parse(emitted[0].source).app_version).toBe('0.4.2');
});

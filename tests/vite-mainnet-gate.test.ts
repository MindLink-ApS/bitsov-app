import { expect, it } from 'vitest';
import config, { mainnetBetaFlag, n4Flag, N4_FLAGS } from '../vite.config';

// Real bitcoin and test money are never the same build (src-tauri/src/build_network.rs has the host half).
const REAL = { BITSOV_BUILD_NETWORK: 'mainnet', VITE_BETA_FUNDING_CAP_SATS: '50000' };

it('is the mainnet beta only when the network flag says mainnet, exactly', () => {
  expect(mainnetBetaFlag(REAL)).toBe('1');
  for (const network of [undefined, '', 'signet', 'regtest', 'testnet', 'Mainnet', 'mainnet ']) {
    expect(mainnetBetaFlag({ ...REAL, BITSOV_BUILD_NETWORK: network }), String(network)).toBe('0');
  }
  expect(() => mainnetBetaFlag({ ...REAL, BITSOV_BUILD_NETWORK: 'bitcoin' })).toThrow(/BITSOV_BUILD_NETWORK=mainnet/);
});

it('stops with the test-money limits, and without a ceiling for a box', () => {
  expect(() => mainnetBetaFlag({ ...REAL, VITE_BETA_SPEND_LIMITS: '1' })).toThrow(/for test money/);
  for (const cap of [undefined, '', '0', '50k']) {
    expect(() => mainnetBetaFlag({ ...REAL, VITE_BETA_FUNDING_CAP_SATS: cap })).toThrow(/VITE_BETA_FUNDING_CAP_SATS/);
  }
  // The starter balance and the other test-network steps are off, and asking for one stops the build.
  for (const name of N4_FLAGS) {
    expect(n4Flag(REAL, name)).toBe('0');
    expect(() => n4Flag({ ...REAL, [name]: '1' }, name)).toThrow();
  }
});

it('defines the page flag from the build process, never from a .env file', () => {
  expect(config.define?.['import.meta.env.VITE_MAINNET_BETA']).toBe(JSON.stringify(mainnetBetaFlag(process.env)));
});

import { expect, it } from 'vitest';
import config, { starterAutoFlag, starterBalanceFlag } from '../vite.config';

it.each([undefined, '', '0', 'true', 'yes'])('starter is off in a build without a test network (%s)', value => {
  expect(starterBalanceFlag({ VITE_STARTER_BALANCE: value })).toBe('0');
});
it('asking for the starter without a test network stops the build', () => {
  expect(() => starterBalanceFlag({ VITE_STARTER_BALANCE: '1' })).toThrow(/BITSOV_BUILD_NETWORK=signet or regtest/);
});
it('overrides Vite dotenv loading with the shared build-process flag', () => {
  expect(config.define?.['import.meta.env.VITE_STARTER_BALANCE']).toBe(JSON.stringify(starterBalanceFlag(process.env)));
});

it.each([undefined, '', '0', 'true', 'yes'])('starter auto is off in a build without a test network (%s)', value => {
  expect(starterAutoFlag({ VITE_STARTER_AUTO: value })).toBe('0');
});
it('asking for starter auto without a test network stops the build', () => {
  expect(() => starterAutoFlag({ VITE_STARTER_AUTO: '1' })).toThrow(/BITSOV_BUILD_NETWORK=signet or regtest/);
});
it('overrides Vite dotenv loading with the shared starter auto build-process flag', () => {
  expect(config.define?.['import.meta.env.VITE_STARTER_AUTO']).toBe(JSON.stringify(starterAutoFlag(process.env)));
});

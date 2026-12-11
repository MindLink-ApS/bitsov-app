import { expect, it } from 'vitest';
import config, { starterAutoFlag, starterBalanceFlag } from '../vite.config';

it.each([undefined, '', '0', 'true', 'yes', '1'])('enables starter only for process VITE_STARTER_BALANCE=1 (%s)', value => {
  expect(starterBalanceFlag({ VITE_STARTER_BALANCE: value })).toBe(value === '1' ? '1' : '0');
});
it('overrides Vite dotenv loading with the shared build-process flag', () => {
  expect(config.define?.['import.meta.env.VITE_STARTER_BALANCE']).toBe(JSON.stringify(starterBalanceFlag(process.env)));
});

it.each([undefined, '', '0', 'true', 'yes', '1'])('enables starter auto only for process VITE_STARTER_AUTO=1 (%s)', value => {
  expect(starterAutoFlag({ VITE_STARTER_AUTO: value })).toBe(value === '1' ? '1' : '0');
});
it('overrides Vite dotenv loading with the shared starter auto build-process flag', () => {
  expect(config.define?.['import.meta.env.VITE_STARTER_AUTO']).toBe(JSON.stringify(starterAutoFlag(process.env)));
});

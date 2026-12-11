import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { N4_FLAGS, n4Flag } from '../vite.config';
import { onlyN4Flag, PLAYWRIGHT_N4_FLAGS } from '../playwright.n4-env';

const root = join(__dirname, '..');

describe('Playwright dev servers that need one onboarding flag', () => {
  it('the helper lists exactly the onboarding flags', () => {
    expect([...PLAYWRIGHT_N4_FLAGS]).toEqual([...N4_FLAGS]);
  });

  it.each([...N4_FLAGS])('only %s is on, and the build guard accepts it', (on) => {
    const env = onlyN4Flag(on);
    for (const name of N4_FLAGS) {
      expect(n4Flag(env, name)).toBe(name === on ? '1' : '0');
    }
  });

  it('no Playwright config sets an onboarding flag by hand', () => {
    // A hand-set flag without a test-network label stops the dev server
    // (the WebKit job's failure), and a label without the other five at "0"
    // turns them all on.
    const configs = readdirSync(root).filter((name) => /^playwright\..*config\.ts$/.test(name));
    expect(configs.length).toBeGreaterThan(0);
    for (const name of configs) {
      const text = readFileSync(join(root, name), 'utf8');
      for (const flag of N4_FLAGS) {
        expect(text, `${name} sets ${flag}`).not.toMatch(new RegExp(`\\b${flag}['"]?\\s*:`));
      }
      expect(text, `${name} sets BITSOV_BUILD_NETWORK`).not.toMatch(/\bBITSOV_BUILD_NETWORK['"]?\s*:/);
    }
  });
});

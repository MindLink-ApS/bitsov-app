import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callVideoFlag } from '../vite.config';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('beta builds offer video on node-routed calls', () => {
  it('the Mac beta branch exports VITE_CALL_VIDEO=node before the build runs', () => {
    const s = read('scripts/package-mac.sh');
    const beta = s.indexOf('BUILD_ARGS+=(--config src-tauri/tauri.beta.conf.json)');
    const flag = s.indexOf('export VITE_CALL_VIDEO=node');
    const build = s.indexOf('npm run tauri --');
    expect(beta).toBeGreaterThan(-1);
    expect(flag).toBeGreaterThan(beta);
    expect(flag).toBeLessThan(s.indexOf('\nfi', beta));
    expect(build).toBeGreaterThan(flag);
  });

  it('the TestFlight script exports VITE_CALL_VIDEO=node with node-routed media', () => {
    const s = read('scripts/ios-testflight.sh');
    expect(s).toMatch(/^export VITE_CALL_MEDIA=node$/m);
    expect(s).toMatch(/^export VITE_CALL_VIDEO=node$/m);
  });

  it('the flag the scripts set turns video on, and anything else leaves it off', () => {
    expect(callVideoFlag({ VITE_CALL_VIDEO: 'node' })).toBe('node');
    expect(callVideoFlag({})).toBe('off');
  });
});

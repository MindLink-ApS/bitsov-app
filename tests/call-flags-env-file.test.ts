import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';

// A real `vite build` with a `.env.production` that turns every call flag on
// (Vite reads such a file by itself; it is gitignored, so one can sit on a
// build machine unseen). The call flags come from the parent build process
// only, as the Rust host sees them, so the build must keep their defaults.
const FILE: Record<string, string> = { VITE_CALL_MEDIA: 'webrtc', VITE_CALL_VIDEO: 'node', VITE_CALL_SEAL: 'sealed' };
const DEFAULTS: Record<string, string> = { VITE_CALL_MEDIA: 'node', VITE_CALL_VIDEO: 'off', VITE_CALL_SEAL: 'off' };

describe('a .env file cannot change the call flags', () => {
  let work = '';
  let js = '';
  const saved = Object.fromEntries(Object.keys(FILE).map((k) => [k, process.env[k]]));

  beforeAll(async () => {
    for (const k of Object.keys(FILE)) delete process.env[k];
    work = mkdtempSync(join(tmpdir(), 'call-env-'));
    writeFileSync(join(work, '.env.production'), Object.entries(FILE).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    const outDir = join(work, 'out');
    await build({
      configFile: 'vite.config.ts',
      configLoader: 'runner',
      envDir: work,
      mode: 'production',
      logLevel: 'error',
      build: { outDir, emptyOutDir: true },
    });
    const assets = join(outDir, 'assets');
    js = readdirSync(assets).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(assets, f), 'utf8')).join('\n');
  }, 240_000);

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('built something', () => {
    expect(js.length).toBeGreaterThan(10_000);
  });

  it.each(Object.keys(FILE))('%s keeps the build default and is never read from the env object', (name) => {
    // The only `.NAME` reads allowed are those of a helper's explicit `env`
    // argument; the no-argument side is the define's constant.
    expect(js).not.toMatch(new RegExp(`import\\.meta\\.env\\.${name}`));
    expect(js).not.toMatch(new RegExp(`${name}:["'\`]${FILE[name]}["'\`]`));
    expect(js).toMatch(new RegExp(`${name}:["'\`]${DEFAULTS[name]}["'\`]`));
  });
});

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { N4_FLAGS } from '../vite.config';

// A real `vite build` with a `.env.production` that sets all six onboarding
// flags to "1" (Vite reads such a file by itself; it is gitignored, so one
// can sit on a build machine unseen). Without BITSOV_BUILD_NETWORK the build
// must still compile every flag read to off.
describe('a .env file cannot turn the onboarding flags on', () => {
  let work = '';
  let js = '';
  // The build reads the six flags and the network label from the parent
  // process too; clear them all so only the .env file could turn a flag on.
  const NAMES = ['BITSOV_BUILD_NETWORK', ...N4_FLAGS];
  const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

  beforeAll(async () => {
    for (const name of NAMES) delete process.env[name];
    work = mkdtempSync(join(tmpdir(), 'n4-env-'));
    writeFileSync(join(work, '.env.production'), N4_FLAGS.map((name) => `${name}=1`).join('\n') + '\n');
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
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('built something', () => {
    expect(js.length).toBeGreaterThan(10_000);
  });

  it.each([...N4_FLAGS])('%s is never read from the env object, and is off', (name) => {
    // A read of the whole env object leaves `<obj>.NAME` in the bundle; a
    // direct member read is replaced by the build's define. The one form
    // allowed is a helper's explicit test argument, `(e?e.NAME:"0")`, whose
    // no-argument side is the define's "0".
    const helperArg = new RegExp(`\\((\\w+)\\?\\1\\.${name}:["'\`]0["'\`]\\)`, 'g');
    expect(js.replace(helperArg, '')).not.toMatch(new RegExp(`\\.${name}\\b`));
    // Any env object the bundle still carries holds the define's value, not the file's.
    expect(js).not.toMatch(new RegExp(`${name}:["'\`]1["'\`]`));
  });
});

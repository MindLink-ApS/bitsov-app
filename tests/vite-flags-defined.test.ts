import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import config from '../vite.config';

// Vite fills the import.meta.env object from .env files, which are gitignored
// and never seen by the parent build process or the Rust host. A key the build
// defines keeps the defined value even there; a key it does not define takes
// the file's value. So every VITE_ name the app reads must be defined by
// vite.config.ts, or a stray .env file could change the app.
it('every VITE_ name the app reads is defined by the build', () => {
  const used = new Set(
    execFileSync('git', ['grep', '-ohE', 'VITE_[A-Z0-9_]+', '--', 'src'], { encoding: 'utf8' }).split('\n').filter(Boolean),
  );
  expect(used.size).toBeGreaterThan(5);
  const defined = Object.keys(config.define ?? {});
  const missing = [...used].filter((name) => !defined.includes(`import.meta.env.${name}`)).sort();
  expect(missing).toEqual([]);
});

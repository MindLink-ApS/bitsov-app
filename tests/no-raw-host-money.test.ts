import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { asActionError } from '../src/control/state';
import { softenError } from '../src/control/userFacing';

/**
 * Every host refusal whose last sentence is about money (paid, charged), read from the
 * host's source, not a list. On a Danish screen none of them is ever shown in English:
 * not when it reaches the page raw, and not when it came through the host entry.
 */
const rust = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? rust(p) : p.endsWith('.rs') && !/(?:_tests|\/tests)\.rs$/.test(p) ? [p] : [];
});
const MONEY_LAST = /\b(?:paid|charged)\b[^.!?]*[.!?]?$/;
const lines = [...new Set(rust('src-tauri/src').flatMap((f) => {
  const source = readFileSync(f, 'utf8').split('#[cfg(test)]')[0];
  // A literal may run over lines (`\` at a line's end); a char literal such as '"' is not a string.
  return [...source.replace(/'(?:\\.|[^'\\\n])'/g, "''").matchAll(/"((?:[^"\\]|\\[\s\S])*)"/g)]
    .map((m) => m[1].replace(/\\\s*\n\s*/g, '').replace(/\\"/g, '"'));
}))]
  .filter((s) => /^[A-Z]/.test(s) && /\s/.test(s) && /[.!?]$/.test(s))
  .filter((s) => MONEY_LAST.test(s.split(/(?<=[.!?])\s+/).pop()!))
  // The host's placeholders, filled as the host would: a number.
  .map((s) => s.replace(/\{[^{}]*\}/g, '1000'));

afterEach(() => setLanguagePref('en'));

describe('host refusals that end about money, in Danish', () => {
  it('the scan finds them', () => {
    expect(lines.length).toBeGreaterThan(20);
  });
  it.each(lines)('raw: %s', (line) => {
    setLanguagePref('da');
    const soft = softenError(line);
    expect(soft.summary).not.toBe(line);
    expect(soft.summary).toBe(t('caHostUntranslatedMoney'));
    expect(soft.detail).toBe(line);
  });
  it.each(lines)('through the host entry: %s', (line) => {
    setLanguagePref('da');
    const m = asActionError({ code: 'x', message: line }).message;
    const soft = softenError(m);
    expect(soft.summary).not.toBe(line);
    if (m === line) expect(soft.summary).toBe(t('caHostUntranslatedMoney'));
  });
});

// A ratchet: no internal build codes ("(N1)", "need N1", "node N2") and no "not built" in any
// text the person reads, in English or Danish. Where a feature is missing, the copy says
// "Not available on your box yet." / "Ikke tilgængelig på din boks endnu."
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../src');
const copyFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? copyFiles(join(dir, e.name)) : /Copy\.ts$/.test(e.name) ? [join(dir, e.name)] : []);

/** Every quoted string value in a copy file (keys are left out). */
const values = (file: string) => {
  const out: { file: string; key: string; text: string }[] = [];
  const re = /^\s*"?([A-Za-z0-9_]+)"?\s*:\s*(?:[^"'`\n]*\?\s*)?(["'`])((?:\\.|(?!\2).)*)\2/gm;
  for (const m of readFileSync(file, 'utf8').matchAll(re)) out.push({ file: file.slice(SRC.length + 1), key: m[1], text: m[3] });
  return out;
};

const BANNED: [string, RegExp][] = [
  ['a build code in brackets', /\(\s*(?:node\s+)?N[0-9]\s*\)/],
  ['"need(s) N…" / "kræver N…"', /\b(?:needs?|kræver)\s+N[0-9]\b/i],
  ['"node N…"', /\bnode\s+N[0-9]\b/i],
  ['"not built"', /\bnot built\b/i],
  ['"ikke bygget"', /\bikke bygget\b/i],
];

describe('no build codes in user-facing copy', () => {
  const all = copyFiles(SRC).flatMap(values);

  it('reads the copy files', () => {
    expect(all.length).toBeGreaterThan(500);
    expect(all.some((v) => v.key === 'caEvidenceNotYet')).toBe(true);
  });

  for (const [name, re] of BANNED) {
    it(`never shows ${name}`, () => {
      expect(all.filter((v) => re.test(v.text)).map((v) => `${v.file} ${v.key}: ${v.text}`)).toEqual([]);
    });
  }

  it('says what the person sees instead, in English and Danish', () => {
    const evidence = all.filter((v) => v.key === 'caEvidenceNotYet').map((v) => v.text);
    expect(evidence).toEqual(['Not available on your box yet.', 'Ikke tilgængelig på din boks endnu.']);
  });
});

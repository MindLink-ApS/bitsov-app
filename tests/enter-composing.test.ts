// Enter while a character is being composed confirms that character: it must never send,
// pick or go on, since a message costs money. WebKit can report that Enter with
// `isComposing` already false and keyCode 229, so every Enter handler asks one helper.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { composingKey } from '../src/composingKey';
import { initials } from '../src/control/trackPreview';

const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
});

// Enter on things that hold no text being typed: a button-like control or a select.
const NO_TEXT: [RegExp, RegExp][] = [
  [/CallVideoStage\.tsx$/, /e\.key === 'Enter' \|\| e\.key === ' '/],
  [/Shell\.tsx$/, /tick\(\) && \(e\.key === 'Enter' \|\| e\.key === ' '\)/],
  [/AskPanel\.tsx$/, /event\.key === 'Enter'/],
];

it('the helper: composing by the flag, or by keyCode 229 with the flag already false', () => {
  const key = (init: KeyboardEventInit & { keyCode?: number }) => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', ...init });
    if (init.keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: init.keyCode });
    return e;
  };
  expect(composingKey(key({ isComposing: true }))).toBe(true);
  expect(composingKey(key({ isComposing: false, keyCode: 229 }))).toBe(true);
  expect(composingKey(key({ keyCode: 13 }))).toBe(false);
  expect(composingKey(key({}))).toBe(false);
});

it('no key handler acts on Enter without asking whether a character is being composed', () => {
  const bare: string[] = [];
  for (const file of files(join(__dirname, '../src'))) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/key\s*[!=]==?\s*'Enter'/.test(line)) return;
      if (NO_TEXT.some(([f, l]) => f.test(file) && l.test(line))) return;
      if (/composingKey\(/.test(lines.slice(i, i + 4).join('\n'))) return;
      bare.push(`${file.slice(file.indexOf('src'))}:${i + 1}`);
    });
  }
  expect(bare).toEqual([]);
  // `isComposing` alone is not enough: only the helper reads it.
  const own = files(join(__dirname, '../src')).filter((f) => !f.endsWith('composingKey.ts') && /isComposing/.test(readFileSync(f, 'utf8')));
  expect(own).toEqual([]);
});

it('a name that starts with an emoji keeps the whole emoji as its initials', () => {
  expect(initials('😀 Kim')).toBe('😀K');
  // Cut by UTF-16 units, "a😀" leaves half an emoji (a broken box); by characters, never.
  const loneHalf = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  expect('a😀'.slice(0, 2)).toMatch(loneHalf);
  expect(initials('a😀')).toBe('A😀');
  expect(initials('a😀')).not.toMatch(loneHalf);
  const discover = readFileSync(join(__dirname, '../src/control/Discover.tsx'), 'utf8');
  expect(discover).not.toMatch(/display_name\.slice\(0, 2\)/);
  expect(discover).toMatch(/initials\(c\(\)\.profile\.display_name\)/);
});

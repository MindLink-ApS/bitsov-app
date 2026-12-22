/**
 * On the Mac the red dot only hides the window and the box runs on. So no text
 * may ask for a restart with "luk" or "close": whoever does that restarts
 * nothing. The real thing has one name, "Afslut BitSov" / "Quit BitSov".
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string, end: RegExp): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name), end) : end.test(entry.name) ? [join(dir, entry.name)] : []);
/** Every quoted text with a space in it, comments left out. */
const texts = (file: string) => readFileSync(file, 'utf8').split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .flatMap((line) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]))
  .filter((text) => text.includes(' '));

/** A window or the assistant really is closed and opened again. */
const OTHER_THING = /\b(vindue|vinduet|window|assistenten|assistant)\b/i;
/** Windows and Linux only, where closing the window does quit. */
const CLOSE_IS_QUIT = /^(Du er i et opkald med|You are in a call with) \{0\}/;
const asksRestartByClosing = (text: string) => !CLOSE_IS_QUIT.test(text) && text.split(/[.!?]\s/).some((sentence) => !OTHER_THING.test(sentence) && (
  /(?<!\p{L})luk(?:ke|ker)?(?!\p{L}).*(?<!\p{L})(?:åbn|åbne|start|starte)(?!\p{L})/iu.test(sentence)
  || /\bclos(?:e|ing)\b.*\b(?:reopen|open|start)\b/i.test(sentence)
  || /(?<!\p{L})luk(?:ke|ker)? (?:BitSov|appen|programmet)(?!\p{L})/iu.test(sentence)
  || /\bclos(?:e|ing) (?:BitSov|the app|this app)\b/i.test(sentence)
  || /\b(?:genstart|restart) (?:BitSov|appen|the app)\b/i.test(sentence)));

describe('one name for quitting', () => {
  it('knows the wordings that restart nothing, and the ones that are right', () => {
    for (const bad of ['Luk BitSov, og åbn den igen.', 'BitSov er blevet opdateret. Luk den, og åbn den igen.', 'Luk og åbn BitSov.', 'If this stays, close BitSov and open it again.', 'Genstart BitSov for at forbinde.']) {
      expect(asksRestartByClosing(bad), bad).toBe(true);
    }
    for (const good of ['Afslut BitSov (Cmd-Q), og åbn den igen.', 'Quit BitSov and open it again.', 'Luk vinduet, og åbn assistenten igen fra BitSov-appen.', 'Close and drop the call']) {
      expect(asksRestartByClosing(good), good).toBe(false);
    }
  });

  it('no text asks for a restart by closing', () => {
    const src = [...files('src', /\.tsx?$/), ...files('src-tauri/src', /\.rs$/)];
    expect(src.length).toBeGreaterThan(100);
    expect(src.flatMap((file) => texts(file).filter(asksRestartByClosing).map((text) => `${file}: ${text.slice(0, 160)}`))).toEqual([]);
  });
});

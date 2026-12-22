import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { tellHostLanguage } from '../src/hostLanguage';

afterEach(() => setLanguagePref('en'));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

it("tells the host the app's language at start and on every change, so the sheets follow it", async () => {
  setLanguagePref('da');
  const told: string[] = [];
  const stop = tellHostLanguage(async lang => { told.push(lang); });
  await flush();
  expect(told).toEqual(['da']);
  setLanguagePref('en');
  await flush();
  setLanguagePref('da');
  await flush();
  expect(told).toEqual(['da', 'en', 'da']);
  stop();
  setLanguagePref('en');
  await flush();
  expect(told).toEqual(['da', 'en', 'da']);
});

it('a host that cannot be told (a browser preview) changes nothing on the page', async () => {
  const stop = tellHostLanguage(() => { throw new Error('no host'); });
  setLanguagePref('da');
  await flush();
  stop();
});

it('the app tells it from its first page, and the host takes it as a command of the main window', () => {
  const main = readFileSync(join(__dirname, '../src/main.tsx'), 'utf8');
  expect(main).toContain('tellHostLanguage();');
  const build = readFileSync(join(__dirname, '../src-tauri/build.rs'), 'utf8');
  expect(build).toContain('"app_language",');
  for (const file of ['capabilities/default.json', 'mobile-capabilities/default.json']) {
    expect(readFileSync(join(__dirname, '../src-tauri', file), 'utf8')).toContain('"allow-app-language"');
  }
});

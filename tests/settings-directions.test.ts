import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';

// Every direction into the app's own Settings ("Settings → X", "Indstillinger → X") names a
// tab that exists, in the same language: a renamed tab must not leave old directions behind.
// Copy for people lives in the app's copy files and in host texts (hostCopy, the Rust host).

const TAB_KEYS = ['uiGeneral', 'uiBody', 'uiNode', 'uiDevices', 'uiWallet', 'uiBudget', 'uiProfile', 'helpTitle'] as const;
const tabs = { en: new Set(TAB_KEYS.map((k) => appEn[k])), da: new Set(TAB_KEYS.map((k) => appDa[k])) };

// The phone's own system settings ("Settings → BitSov", "Settings → Apps → BitSov → Permissions"),
// not this app's: these name the operating system's pages.
const SYSTEM_PAGES = new Set(['BitSov', 'Apps']);

const rsFiles = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? rsFiles(p) : p.endsWith('.rs') ? [p] : [];
});
const FILES = [
  'src/appCopy.ts', 'src/controlCopy.ts', 'src/onboarding/onboardingCopy.ts', 'src/onboarding/phoneCopy.ts',
  'src/control/hostCopy.ts', 'src/control/hostMoneyCopy.ts', ...rsFiles('src-tauri/src'),
];

/** Every "Settings → X" (English) and "Indstillinger → X" (Danish) in string literals, not system settings. */
function directions(): { file: string; lang: 'en' | 'da'; tab: string }[] {
  const out: { file: string; lang: 'en' | 'da'; tab: string }[] = [];
  for (const file of FILES) {
    const text = readFileSync(file, 'utf8');
    for (const [lang, re] of [['en', /Settings → ([^→.,;:"'“”()\n]+?)(?= →|[.,;:"'“”()\n]| on | then | and |$)/g], ['da', /Indstillinger → ([^→.,;:"'“”()\n]+?)(?= →|[.,;:"'“”()\n]| på | og |$)/g]] as const) {
      for (const m of text.matchAll(re)) {
        if (/(system|android) $/i.test(text.slice(Math.max(0, m.index! - 8), m.index))) continue;
        out.push({ file, lang, tab: m[1].trim() });
      }
    }
  }
  return out;
}

describe('directions into Settings', () => {
  it('finds the directions it checks', () => {
    const found = directions();
    expect(found.length).toBeGreaterThan(10);
    expect(found).toContainEqual({ file: 'src/appCopy.ts', lang: 'en', tab: appEn.uiNode });
    expect(found).toContainEqual({ file: 'src/appCopy.ts', lang: 'da', tab: appDa.uiNode });
  });

  it('every "Settings → X" names a tab that exists, in its own language', () => {
    const wrong = directions().filter((d) => !SYSTEM_PAGES.has(d.tab) && !tabs[d.lang].has(d.tab)).map((d) => `${d.file}: ${d.lang} "${d.tab}"`);
    expect(wrong).toEqual([]);
  });
});

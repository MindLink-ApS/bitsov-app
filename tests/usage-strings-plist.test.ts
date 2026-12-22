import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The mic, camera and local network prompts are written twice: Info.plist (macOS) and
// Info.ios.plist (iOS). Keep them word-for-word identical so the two
// platforms never ask for the same permission in different words.

const plist = (f: string) => readFileSync(join(__dirname, '../src-tauri', f), 'utf8');

function usage(src: string, key: string): string | undefined {
  const m = src.match(new RegExp(`<key>${key}</key>\\s*<string>([\\s\\S]*?)</string>`));
  return m?.[1];
}

describe('permission usage strings', () => {
  const mac = plist('Info.plist');
  const ios = plist('Info.ios.plist');
  for (const key of ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription', 'NSLocalNetworkUsageDescription']) {
    it(`${key} matches between macOS and iOS`, () => {
      const m = usage(mac, key);
      expect(m, `${key} missing in Info.plist`).toBeTruthy();
      expect(usage(ios, key)).toBe(m);
    });
  }
});

// A Danish Mac asks in Danish too: the Mac bundle carries the same Danish texts as iOS.
describe('Danish permission texts on the Mac', () => {
  const strings = (f: string) => Object.fromEntries([...readFileSync(join(__dirname, '../src-tauri', f), 'utf8')
    .matchAll(/^"(\w+)" = "(.*)";$/gm)].map((m) => [m[1], m[2]]));
  const mac = strings('macos/da.lproj/InfoPlist.strings');
  const ios = strings('gen/apple/bitsov-app_iOS/da.lproj/InfoPlist.strings');
  for (const key of ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription', 'NSLocalNetworkUsageDescription']) {
    it(`${key} is in Danish and matches iOS`, () => {
      expect(mac[key], `${key} missing in the Mac da.lproj`).toBeTruthy();
      expect(mac[key]).toBe(ios[key]);
    });
  }
  it('the microphone question says when, in Danish', () => {
    expect(mac.NSMicrophoneUsageDescription).toBe('BitSov bruger kun mikrofonen, mens du optager en talebesked eller er i et opkald.');
  });
  it('the Mac bundle copies it into Resources/da.lproj', () => {
    const conf = JSON.parse(readFileSync(join(__dirname, '../src-tauri/tauri.conf.json'), 'utf8'));
    expect(conf.bundle.macOS.files['Resources/da.lproj/InfoPlist.strings']).toBe('macos/da.lproj/InfoPlist.strings');
    expect(plist('Info.plist')).toMatch(/<key>CFBundleLocalizations<\/key>\s*<array><string>en<\/string><string>da<\/string><\/array>/);
  });
});

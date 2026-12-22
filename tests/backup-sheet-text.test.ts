import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

describe('the Touch ID sheet at the end of the Mac setup', () => {
  it('shows one of two fixed lines, picked by the host alone from the Mac’s own language', () => {
    const host = read('src-tauri/src/local_owner.rs');
    expect(host).toMatch(/device::registration_message\([\s\S]*?\),\s*backup_reason\(system_language\(\)\.as_deref\(\)\)\.into\(\)/);
    expect(host).toContain('const BACKUP_REASON_EN: &str = "set up this Mac as the owner device for your new BitSov identity";');
    expect(host).toContain('const BACKUP_REASON_DA: &str = "gøre denne Mac til ejerenhed for din nye BitSov-identitet";');
    // The renderer sends the three words and nothing else.
    expect(read('src/onboarding/LocalOwnerCeremony.tsx')).toContain("invoke('local_owner_finalize', { backup_words })");
  });

  it('is explained on the page before it: what it asks and what for, never a quote', () => {
    expect(onboardingEn.obBackupTouchIdAsks).toMatch(/fingerprint.*this Mac the owner device/);
    expect(onboardingDa.obBackupTouchIdAsks).toMatch(/fingeraftryk.*denne Mac bliver ejerenhed/);
    for (const line of [onboardingEn.obBackupTouchIdAsks, onboardingDa.obBackupTouchIdAsks]) expect(line).not.toMatch(/[»«"“”]|engelsk|\{0\}/);
    expect(Object.values(onboardingDa).filter((line) => /set up this Mac|på engelsk/i.test(line))).toEqual([]);
  });
});

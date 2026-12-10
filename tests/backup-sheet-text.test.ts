import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { BACKUP_TOUCH_ID_REASON } from '../src/onboarding/backupSheet';

afterEach(() => setLanguagePref('en'));

describe('the backup Touch ID sheet, shown on the screen before the press', () => {
  it('is the exact reason the host passes to Touch ID', () => {
    const src = readFileSync(join(__dirname, '../src-tauri/src/local_owner.rs'), 'utf8');
    const host = src.match(/device::registration_message\([\s\S]*?\),\s*"([^"]+)"/)?.[1];
    expect(host).toBe(BACKUP_TOUCH_ID_REASON);
  });

  it('is quoted word for word in both languages (macOS shows it in English)', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      expect(t('obBackupTouchIdAsks', BACKUP_TOUCH_ID_REASON)).toContain(BACKUP_TOUCH_ID_REASON);
    }
  });
});

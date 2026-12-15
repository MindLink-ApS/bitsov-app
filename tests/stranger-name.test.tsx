import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { callNotifyName } from '../src/control/Shell';
import { strangerName } from '../src/control/state';
import { setPetname } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';

const KEY = 'c'.repeat(64);

describe('someone who is not a contact is never named by their key', () => {
  afterEach(() => { setPetname(KEY, null); setLanguagePref('en'); });

  it('a stranger is "Someone new" (DA "En ny person"), never any part of the key', () => {
    expect(strangerName(KEY)).toBe('Someone new');
    setLanguagePref('da');
    expect(strangerName(KEY)).toBe('En ny person');
  });

  it('the owner’s own name for them wins', () => {
    setPetname(KEY, 'Kim');
    expect(strangerName(KEY)).toBe('Kim');
  });

  it('a call notification from a stranger gives no name, so it reads "Someone"; a contact keeps theirs', () => {
    expect(callNotifyName(KEY)).toBe('');
    setPetname(KEY, 'Kim');
    expect(callNotifyName(KEY)).toBe('Kim');
  });

  it('every call notification the shell raises names the caller through that rule', () => {
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    const calls = shell.match(/notifications\?\.call\([^,]+,\s*([A-Za-z]+)\(/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c).toMatch(/callNotifyName\($/);
  });
});

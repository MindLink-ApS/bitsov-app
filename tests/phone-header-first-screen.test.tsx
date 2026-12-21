import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { phoneCopy } from '../src/onboarding/phoneCopy';
import { nodePill } from '../src/control/state';

const shell = readFileSync('src/control/Shell.tsx', 'utf8');

describe('phone header and first screen (beta)', () => {
  it('the status pill says one short line with no countdown while a retry waits', () => {
    for (const retryAfterSecs of [1, 19, 600]) {
      const pill = nodePill({ phone: true, remote: true, retryAfterSecs, ready: false, error: null, overview: null, link: null, nowMs: 0 });
      expect(pill.text).toBe('Not connected');
      expect(pill.text).not.toMatch(/\d/);
    }
  });


  it('the header shows the logo mark with its name for screen readers, not the word', () => {
    expect(shell).not.toContain('Bit<span>Sov</span>');
    expect(shell).toMatch(/<div class="mark" role="img" aria-label=\{tr\('uiBrandName'\)\} data-brand-mark>\s*<img src=\{brandMark\} alt=""/);
  });

  it('the phone first screen tells someone without a box what a box is, with no outside link', () => {
    const onboarding = readFileSync('src/onboarding/PhoneOnboarding.tsx', 'utf8');
    expect(onboarding).toMatch(/<Show when=\{screen\(\) === 'start'\}><p class="phone-hint" data-phone-no-box>\{c\(\)\.noBox\}<\/p><\/Show>/);
    expect(onboarding).not.toMatch(/https?:\/\//);
    expect(phoneCopy.da.noBox).toContain('Ingen boks endnu?');
    expect(phoneCopy.en.noBox).toContain('No box yet?');
    // A box inside the Mac app is local only and cannot add a phone (add_device supported() needs remote mode).
    expect(phoneCopy.en.noBox).toContain('The box inside the Mac app cannot connect to a phone yet.');
    expect(phoneCopy.da.noBox).toContain('Boksen i Mac-appen kan endnu ikke forbindes til en telefon.');
  });
});

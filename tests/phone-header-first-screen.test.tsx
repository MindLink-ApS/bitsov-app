import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { boxGuideUrl } from '../src/onboarding/PhoneOnboarding';
import { nodePill } from '../src/control/state';

const shell = readFileSync('src/control/Shell.tsx', 'utf8');
const css = readFileSync('src/styles.css', 'utf8');

describe('phone header and first screen (beta)', () => {
  it('the status pill says one short line with no countdown while a retry waits', () => {
    for (const retryAfterSecs of [1, 19, 600]) {
      const pill = nodePill({ phone: true, remote: true, retryAfterSecs, ready: false, error: null, overview: null, link: null, nowMs: 0 });
      expect(pill.text).toBe('Not connected');
      expect(pill.text).not.toMatch(/\d/);
    }
  });

  it('a long pill text is cut on one line, never wrapped into the header', () => {
    expect(css).toMatch(/\.node-pill \.what \{[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  });

  it('the header shows the logo mark with its name for screen readers, not the word', () => {
    expect(shell).not.toContain('Bit<span>Sov</span>');
    expect(shell).toMatch(/<div class="mark" role="img" aria-label=\{tr\('uiBrandName'\)\} data-brand-mark>\s*<img src=\{brandMark\} alt=""/);
  });

  it('the no-box link is hidden without a public https address and shown with one', () => {
    expect(boxGuideUrl({})).toBe('');
    expect(boxGuideUrl({ VITE_BOX_GUIDE_URL: '' })).toBe('');
    expect(boxGuideUrl({ VITE_BOX_GUIDE_URL: 'http://example.org/guide' })).toBe('');
    expect(boxGuideUrl({ VITE_BOX_GUIDE_URL: ' https://example.org/guide ' })).toBe('https://example.org/guide');
    // A plain build sets none, so the link stays hidden.
    expect(boxGuideUrl()).toBe('');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { phoneCopy } from '../src/onboarding/phoneCopy';

// Three stop screens of the phone's setup, held to one rule: the words say what is known and
// nothing more, and nobody is sent to "the owner" (the reader usually is the owner).

describe.each([
  ['en', 'Scan again', 'Your box needs an update', 'whoever set up your box', /\bowner\b/i, /expired|clock is wrong/i,
    [/more than a day old/, /date or time is wrong/, /scan again/, /make a new code on your computer/]],
  ['da', 'Scan igen', 'Din boks skal opdateres', 'den, der har sat din boks op', /\bejeren\b/i, /udløbet|går forkert$/i,
    [/over et døgn gammel/, /dato eller klokkeslæt forkert/, /scan så igen/, /lav en ny kode på computeren/]],
] as const)('the phone stop screens in %s', (lang, scanAgain, oldBox, helper, owner, verdict, parts) => {
  const c = phoneCopy[lang];

  it('the clock stop states neither cause as fact, and gives both ways out', () => {
    // The host only knows the code's end is over a day past by this phone's clock: a wrong clock, or
    // a code that really is that old. The title asks for a check; it does not say which it is.
    expect(c.clock).not.toMatch(verdict);
    for (const part of parts) expect(c.clockLine.toLowerCase(), String(part)).toMatch(part);
    expect(c.scanAgain).toBe(scanAgain);
  });

  it('a box that is too old is named as that, and its line stands without the title', () => {
    expect(c.unsupportedTitle).toBe(oldBox);
    expect(c.unsupported).toContain(helper);
    // It names the box itself and does not point back to the title with "it" or "then".
    expect(c.unsupported).toMatch(lang === 'en' ? /^Your box cannot add this phone until it is updated\./ : /^Din boks kan ikke tilføje denne telefon, før den er opdateret\./);
  });

  it('nobody is sent to "the owner"', () => {
    for (const key of ['claimMismatchLine', 'unsupported', 'clockLine'] as const) expect(c[key], key).not.toMatch(owner);
    expect(c.claimMismatchLine).toContain(helper);
  });
});

it('where the cause is unknown the old-box line is not said', () => {
  // That stop fires when the phone's own device key is unavailable or support was not reported.
  // Unknown is not "too old": it gets a line that is true for both.
  const src = readFileSync('src/onboarding/PhoneOnboarding.tsx', 'utf8');
  expect(src).toContain("fail({ kind: 'other', detail: c().notReady })");
  expect(src.match(/c\(\)\.unsupported\b/g)).toBeNull();
  expect(src.match(/t\.unsupported\b/g)).toHaveLength(1);
  for (const lang of ['en', 'da'] as const) expect(phoneCopy[lang].notReady).not.toMatch(/box|boks|update|opdater/i);
});

it('no title key is left without a reader', () => {
  expect('expired' in phoneCopy.en).toBe(false);
  expect('expired' in phoneCopy.da).toBe(false);
});

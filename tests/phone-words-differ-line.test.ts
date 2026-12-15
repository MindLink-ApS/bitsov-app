import { expect, it } from 'vitest';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { phoneCopy } from '../src/onboarding/phoneCopy';

// The 4-word check is the step that catches someone else's box answering the pairing.
// When the words differ, the phone tells its owner to refuse on the computer too, and
// names the button to press there. The name has to be the one that computer shows.

it('the phone names the computer\'s own button, in the same language', () => {
  expect(phoneCopy.en.stoppedLine).toBe(`Choose “${onboardingEn.obWordsDiffer}” there too.`);
  expect(phoneCopy.da.stoppedLine).toBe(`Vælg også “${onboardingDa.obWordsDiffer}” på computeren.`);
});

it('the Danish line holds no English button name', () => {
  expect(onboardingDa.obWordsDiffer).not.toBe(onboardingEn.obWordsDiffer);
  expect(phoneCopy.da.stoppedLine).not.toContain(onboardingEn.obWordsDiffer);
});

it('both lines are an instruction, not only a statement that the words differed', () => {
  expect(phoneCopy.en.stoppedLine).toMatch(/^Choose /);
  expect(phoneCopy.da.stoppedLine).toMatch(/^Vælg /);
});

it('the waiting computer\'s longer label starts with the same words, so the instruction fits that screen too', () => {
  // A later rename of either label breaks this test instead of the instruction.
  expect(onboardingEn.obWordsDifferCancel.startsWith(onboardingEn.obWordsDiffer)).toBe(true);
  expect(onboardingDa.obWordsDifferCancel.startsWith(onboardingDa.obWordsDiffer)).toBe(true);
});

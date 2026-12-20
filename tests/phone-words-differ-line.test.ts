import { expect, it } from 'vitest';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { phoneCopy } from '../src/onboarding/phoneCopy';

// The 4-word check is the step that catches someone else's box answering the pairing.
// When the words differ, the phone says first what must not happen (nobody approves on
// the computer), then names the button to press there. The name has to be the one that
// computer shows.

it('the phone names the computer\'s own button, in the same language', () => {
  expect(phoneCopy.en.stoppedLine).toBe(`Do not approve on the computer. Choose “${onboardingEn.obWordsDiffer}” there.`);
  expect(phoneCopy.da.stoppedLine).toBe(`Godkend ikke på computeren. Vælg “${onboardingDa.obWordsDiffer}” dér.`);
});

it('the Danish line holds no English button name', () => {
  expect(onboardingDa.obWordsDiffer).not.toBe(onboardingEn.obWordsDiffer);
  expect(phoneCopy.da.stoppedLine).not.toContain(onboardingEn.obWordsDiffer);
});

it('both lines say first that nobody approves, and then which button to choose', () => {
  expect(phoneCopy.en.stoppedLine).toMatch(/^Do not approve on the computer\. Choose /);
  expect(phoneCopy.da.stoppedLine).toMatch(/^Godkend ikke på computeren\. Vælg /);
});

it('the computer says the same thing from its side', () => {
  // The two screens lie side by side; neither may leave the refusal to the other.
  expect(onboardingEn.obCancelBothDevices).toMatch(/Do not approve/);
  expect(onboardingDa.obCancelBothDevices).toMatch(/Godkend ikke/);
});

it('the waiting computer\'s longer label starts with the same words, so the instruction fits that screen too', () => {
  // A later rename of either label breaks this test instead of the instruction.
  expect(onboardingEn.obWordsDifferCancel.startsWith(onboardingEn.obWordsDiffer)).toBe(true);
  expect(onboardingDa.obWordsDifferCancel.startsWith(onboardingDa.obWordsDiffer)).toBe(true);
});

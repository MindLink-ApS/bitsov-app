import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/platform', async (real) => ({ ...(await real<typeof import('../src/platform')>()), isMacOS: () => true }));

beforeEach(() => localStorage.clear());

it('the Ring confirm says the microphone line until the first capture is asked for, and the marker is set right before it', async () => {
  const { micLineFirst, micAskedBefore } = await import('../src/control/micFirst');
  const { askedMicrophone } = await import('../src/control/MicOffer');
  expect(micLineFirst()).toBe(true);
  let atCapture: boolean | null = null;
  const stream = {} as MediaStream;
  await askedMicrophone(async () => { atCapture = micAskedBefore(); return stream; }, { audio: true });
  expect(atCapture).toBe(true);
  expect(micLineFirst()).toBe(false);
  // One writer of the marker: the capture path calls markMicAsked itself.
  const offer = readFileSync('src/control/MicOffer.tsx', 'utf8');
  expect(offer).toContain('markMicAsked();');
  expect(offer).not.toMatch(/setItem\(MIC_ASKED_KEY/);
});

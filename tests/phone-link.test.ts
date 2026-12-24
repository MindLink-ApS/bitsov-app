import { expect, it } from 'vitest';
import { phoneLink } from '../src/control/phoneLink';
import type { Pill } from '../src/control/state';

// The one line about the box on a phone. Offline must never look like online: nothing is said only
// while the box answers and the pill is well.
const ok: Pill = { tone: 'ok', text: 'Ready to pay', live: true };
const warn: Pill = { tone: 'warn', text: 'Payments paused', live: false };
const all = { pill: ok, answering: true, paused: false, paired: true, silent: false };

it.each([
  ['the box answers', {}, null],
  ['one missed read, which the pill still waits out', { answering: false }, 'connecting'],
  ['no answer for half a minute, whatever the pill says', { answering: false, silent: true }, 'silent'],
  ['no answer', { pill: warn, answering: false }, 'connecting'],
  ['only the live feed is on its way back', { pill: warn }, 'connecting'],
  ['the box answers but holds payments', { pill: warn, paused: true }, 'other'],
  ['no answer outranks an old word about payments', { pill: warn, paused: true, answering: false, silent: true }, 'silent'],
  ['no box is paired', { pill: { ...warn, tone: 'idle' }, paired: false, answering: false }, 'other'],
] as const)('%s', (_why, change, said) => {
  expect(phoneLink({ ...all, ...change } as typeof all)).toBe(said);
});

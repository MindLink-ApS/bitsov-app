import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { ACCEPT_WAIT_MS, meetState, type MeetFacts } from '../src/control/meetState';

afterEach(() => setLanguagePref('en'));

const ready: MeetFacts = { known: true, usable: true, net: 'public', onThisMac: true, connected: true, reached: true, waited: 0, session: true, cost: 3000, funds: 3000, approved: true, keepsDialing: true, remote: false };
const linked = "You're connected with Anna.";

// Each row changes one fact from "everything works".
it.each<[string, Partial<MeetFacts>, string, string | undefined, boolean]>([
  ['everything works', {}, linked, 'You can write now.', true],
  ['a free message needs no money and no approval', { cost: 0, funds: null, approved: false }, linked, 'You can write now.', true],
  ['no secure session', { session: false }, linked, 'The secure connection is not ready yet. Wait a moment.', false],
  ['their price is not read', { cost: null }, linked, 'Their price for a message has not arrived yet.', false],
  ['too little to send', { funds: 2999 }, linked, 'Your box cannot pay for a message yet.', false],
  ['money unknown', { funds: null }, linked, 'Your box cannot pay for a message yet.', false],
  ['no amount approved', { approved: false }, linked, 'Approve an amount for messages first.', false],
  ['a list that is not current', { known: false }, 'Anna is saved.', undefined, false],
  ['not connected, reached before', { connected: false }, 'Anna is saved, but not connected right now.', undefined, false],
  ['just accepted', { connected: false, reached: false }, 'Anna is saved, but not connected yet.', undefined, false],
  ['a minute later', { connected: false, reached: false, waited: ACCEPT_WAIT_MS }, 'Your box has not reached Anna yet.', 'Is their computer on? Your box keeps trying by itself.', false],
  ['a minute later, an older box', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, keepsDialing: false }, 'Your box has not reached Anna yet.', 'Quit BitSov and open it again to try now.', false],
  ['a minute later, over the link', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, keepsDialing: false, remote: true }, 'Your box has not reached Anna yet.', 'Ask them if their box is on.', false],
  ['a minute later, an address on a shared private network', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, net: 'private' }, 'Your box has not reached Anna yet.', 'Check that Tailscale is on, on both Macs.', false],
  ['a minute later, an address that only works in their home', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, net: 'home' }, 'Your box has not reached Anna yet.', 'This invitation only works on the same wifi. Otherwise ask Anna for a new one with an address that works from outside.', false],
  ['the same, but not a minute yet', { connected: false, reached: false, waited: ACCEPT_WAIT_MS - 1, net: 'private' }, 'Anna is saved, but not connected yet.', undefined, false],
  ['the same, connected', { net: 'private' }, linked, 'You can write now.', true],
  ['an address no box can dial', { connected: false, usable: false }, 'Anna is saved, but the address in the invite can’t be used.', 'Ask them for a new invite.', false],
])('%s', (_name, change, line, next, canWrite) => {
  const state = meetState({ ...ready, ...change }, 'Anna');
  expect(state.line).toBe(line);
  expect(state.next).toBe(next);
  expect(state.canWrite).toBe(canWrite);
});

// The app cannot see whether the Mac's question about the local network was answered no, so it is
// asked, never said, and only where that answer could be the reason.
describe('the other possible reason', () => {
  const late: Partial<MeetFacts> = { connected: false, reached: false, waited: ACCEPT_WAIT_MS };
  const ASKED = 'Did you say no to local network? Open System Settings and search for “Local Network”.';
  it.each<[string, Partial<MeetFacts>, string | undefined]>([
    ['a shared private network, after a minute', { ...late, net: 'private' }, ASKED],
    ['the same home, after a minute', { ...late, net: 'home' }, ASKED],
    ['a public address', { ...late, net: 'public' }, undefined],
    ['a box that is not on this Mac', { ...late, net: 'private', onThisMac: false }, undefined],
    ['not a minute yet', { ...late, net: 'private', waited: ACCEPT_WAIT_MS - 1 }, undefined],
    ['reached before', { ...late, net: 'private', reached: true }, undefined],
    ['connected', { net: 'private' }, undefined],
  ])('%s', (_name, change, also) => {
    const state = meetState({ ...ready, ...change }, 'Anna');
    expect(state.also).toBe(also);
    // Neither line claims to know the reason.
    expect(`${state.next ?? ''} ${state.also ?? ''}`).not.toMatch(/probably|because|the reason/i);
  });

  it('in Danish, the likely one first', () => {
    setLanguagePref('da');
    const state = meetState({ ...ready, ...late, net: 'private' }, 'Anna');
    expect([state.next, state.also]).toEqual([
      'Tjek, at Tailscale er tændt på begge Macs.',
      'Har du sagt nej til lokalt netværk? Åbn Systemindstillinger, og søg efter “Lokalt netværk”.',
    ]);
  });
});

it('says it in Danish', () => {
  setLanguagePref('da');
  expect(meetState(ready, 'Anna')).toEqual({ line: 'Du er forbundet med Anna.', next: 'Du kan skrive nu.', canWrite: true });
});

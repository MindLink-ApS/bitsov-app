import { afterEach, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { ACCEPT_WAIT_MS, meetState, type MeetFacts } from '../src/control/meetState';

afterEach(() => setLanguagePref('en'));

const ready: MeetFacts = { known: true, usable: true, sharedNet: false, connected: true, reached: true, waited: 0, session: true, cost: 3000, funds: 3000, approved: true, keepsDialing: true, remote: false };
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
  ['a minute later, an address on a shared private network', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, sharedNet: true }, 'Your box has not reached Anna yet.', 'You are probably not on the same private network. Open Tailscale on both computers.', false],
  ['the same, but not a minute yet', { connected: false, reached: false, waited: ACCEPT_WAIT_MS - 1, sharedNet: true }, 'Anna is saved, but not connected yet.', undefined, false],
  ['the same, connected', { sharedNet: true }, linked, 'You can write now.', true],
  ['an address no box can dial', { connected: false, usable: false }, 'Anna is saved, but the address in the invite can’t be used.', 'Ask them for a new invite.', false],
])('%s', (_name, change, line, next, canWrite) => {
  const state = meetState({ ...ready, ...change }, 'Anna');
  expect(state.line).toBe(line);
  expect(state.next).toBe(next);
  expect(state.canWrite).toBe(canWrite);
});

it('says it in Danish', () => {
  setLanguagePref('da');
  expect(meetState(ready, 'Anna')).toEqual({ line: 'Du er forbundet med Anna.', next: 'Du kan skrive nu.', canWrite: true });
});

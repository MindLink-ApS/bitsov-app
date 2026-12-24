import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { ACCEPT_WAIT_MS, ANSWERS_WAIT_MS, meetState, type MeetFacts } from '../src/control/meetState';

afterEach(() => setLanguagePref('en'));

const ready: MeetFacts = { known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, answering: 0, connected: true, reached: true, waited: 0, session: true, cost: 3000, funds: 3000, approved: true, keepsDialing: true, remote: false };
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
  ['a minute later, an address on a shared private network', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, net: 'private' }, 'Your box has not reached Anna yet.', 'You must be on the same Tailscale network. Have you accepted the invitation to it?', false],
  ['a minute later, an address that only works in their home', { connected: false, reached: false, waited: ACCEPT_WAIT_MS, net: 'home' }, 'Your box has not reached Anna yet.', 'This invitation only works on the same wifi. Otherwise Anna must send a new one.', false],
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
  const BOTH = 'Check that Tailscale is on, on both Macs.';
  const ASKED = 'Did you say no to local network? Open System Settings and search for “Local Network”.';
  it.each<[string, Partial<MeetFacts>, string[] | undefined]>([
    ['a shared private network, after a minute', { ...late, net: 'private' }, [BOTH, ASKED]],
    ['the same, with Tailscale seen on here', { ...late, net: 'private', tailscale: 'on' }, ['Is Tailscale on at Anna’s?', ASKED]],
    ['the same home, after a minute', { ...late, net: 'home' }, [ASKED]],
    ['a public address', { ...late, net: 'public' }, undefined],
    ['a box that is not on this Mac', { ...late, net: 'private', onThisMac: false }, [BOTH]],
    ['not a minute yet', { ...late, net: 'private', waited: ACCEPT_WAIT_MS - 1 }, undefined],
    ['reached before', { ...late, net: 'private', reached: true }, undefined],
    ['connected', { net: 'private' }, undefined],
  ])('%s', (_name, change, also) => {
    const state = meetState({ ...ready, ...change }, 'Anna');
    expect(state.also).toEqual(also);
    // Neither line claims to know the reason.
    expect(`${state.next ?? ''} ${(state.also ?? []).join(' ')}`).not.toMatch(/probably|because|the reason/i);
  });

  it('in Danish, the likely one first', () => {
    setLanguagePref('da');
    const state = meetState({ ...ready, ...late, net: 'private' }, 'Anna');
    expect([state.next, ...state.also!]).toEqual([
      'I skal være på samme Tailscale-netværk. Har du taget imod invitationen til det?',
      'Tjek, at Tailscale er tændt på begge Macs.',
      'Har du sagt nej til lokalt netværk? Åbn Systemindstillinger, og søg efter “Lokalt netværk”.',
    ]);
  });
});

it('says it in Danish', () => {
  setLanguagePref('da');
  expect(meetState(ready, 'Anna')).toEqual({ line: 'Du er forbundet med Anna.', next: 'Du kan skrive nu.', canWrite: true });
});

describe('Tailscale on this Mac, seen by looking', () => {
  const away: Partial<MeetFacts> = { connected: false, reached: false, net: 'private' };
  it.each(['missing', 'off'] as const)('%s: what to press is offered at once, and no guess about the other side', (tailscale) => {
    for (const waited of [0, ACCEPT_WAIT_MS]) {
      expect(meetState({ ...ready, ...away, waited, tailscale }, 'Anna')).toEqual({ line: 'Anna is saved, but not connected yet.', needsTailscale: true, canWrite: false });
    }
  });
  it('on: the question is about their side only', () => {
    expect(meetState({ ...ready, ...away, waited: ACCEPT_WAIT_MS, tailscale: 'on' }, 'Anna').also![0]).toBe('Is Tailscale on at Anna’s?');
  });
  it.each<[string, Partial<MeetFacts>]>([['the same wifi', { ...away, net: 'home' }], ['a public address', { ...away, net: 'public' }], ['connected', { net: 'private' }], ['reached before', { ...away, reached: true }]])('%s needs no Tailscale', (_name, change) => {
    for (const waited of [0, ACCEPT_WAIT_MS]) for (const tailscale of ['missing', 'off'] as const) expect(meetState({ ...ready, ...change, waited, tailscale }, 'Anna').needsTailscale).toBeUndefined();
  });
});

describe('whether their computer answers on that network', () => {
  const late = { ...ready, connected: false, reached: false, net: 'private', waited: ACCEPT_WAIT_MS, tailscale: 'on' } as const;
  // Most often their Mac sleeps or BitSov is closed there: asked first, then the network as before.
  it.each([
    ['en', 'Anna', 'Your Mac cannot reach Anna’s Mac.', 'Is Anna’s Mac on and awake, and is BitSov open? Then your box keeps trying by itself.',
      'You must be on the same Tailscale network. Have you accepted the invitation to it?', 'Check that Tailscale is on at Anna’s, or sign in to Tailscale again.'],
    ['da', 'Anna', 'Din Mac kan ikke nå Annas Mac.', 'Er Annas Mac tændt og vågen, og er BitSov åben? Så prøver din boks selv igen.',
      'I skal være på samme Tailscale-netværk. Har du taget imod invitationen til det?', 'Se, om Tailscale er tændt hos Anna, eller log ind i Tailscale igen.'],
    ['da', 'Jens', 'Din Mac kan ikke nå Jens’ Mac.', 'Er Jens’ Mac tændt og vågen, og er BitSov åben? Så prøver din boks selv igen.',
      'I skal være på samme Tailscale-netværk. Har du taget imod invitationen til det?', 'Se, om Tailscale er tændt hos Jens, eller log ind i Tailscale igen.'],
  ] as const)('nothing comes back: is their Mac awake and BitSov open, then the network (%s, %s)', (lang, name, line, next, same, theirs) => {
    setLanguagePref(lang);
    const state = meetState({ ...late, reach: 'silent' }, name);
    expect([state.line, state.next, state.also![0], state.also![1]]).toEqual([line, next, same, theirs]);
  });
  it.each([
    ['en', 'Is Anna’s Mac on and awake, and is BitSov open?'],
    ['da', 'Er Annas Mac tændt og vågen, og er BitSov åben?'],
  ] as const)('a box that does not dial by itself does not say it tries again (%s)', (lang, next) => {
    setLanguagePref(lang);
    expect(meetState({ ...late, reach: 'silent', keepsDialing: false }, 'Anna').next).toBe(next);
  });
  it.each([['no_box', 'Their Mac answers. Is BitSov open at Anna’s?'], ['answers', 'Their Mac answers. Your box tries again by itself.']] as const)('%s: nothing about the network is asked', (reach, next) => {
    expect(meetState({ ...late, reach }, 'Anna')).toEqual({ line: 'Your box has not reached Anna yet.', next, canWrite: false });
  });
  it.each([['Anna', 'Din Mac kan ikke nå Annas Mac.'], ['Jens', 'Din Mac kan ikke nå Jens’ Mac.']])('in Danish: %s', (name, line) => {
    setLanguagePref('da');
    expect(meetState({ ...late, reach: 'silent' }, name).line).toBe(line);
  });
  // A listening port is not proof of their box: another program, a new identity or an old invitation answers too.
  it.each([
    ['en', 'Their Mac answers, but your boxes do not find each other.', 'Ask Anna for a new invitation.', 'Did you say no to local network? Open System Settings and search for “Local Network”.'],
    ['da', 'Deres Mac svarer, men jeres bokse finder ikke hinanden.', 'Bed Anna om en ny invitation.', 'Har du sagt nej til lokalt netværk? Åbn Systemindstillinger, og søg efter “Lokalt netværk”.'],
  ] as const)('it answers, but three minutes bring no contact: said, with what to do (%s)', (lang, line, next, local) => {
    setLanguagePref(lang);
    expect(meetState({ ...late, reach: 'answers', answering: ANSWERS_WAIT_MS - 1 }, 'Anna').needsNewInvite).toBeUndefined();
    expect(meetState({ ...late, reach: 'answers', answering: ANSWERS_WAIT_MS }, 'Anna')).toEqual({ line, next, also: [local], needsNewInvite: true, canWrite: false });
    // Nothing to ask of this Mac when the box is not on it; and nothing of this once they are connected.
    expect(meetState({ ...late, reach: 'answers', answering: ANSWERS_WAIT_MS, onThisMac: false }, 'Anna').also).toBeUndefined();
    expect(meetState({ ...late, reach: 'answers', answering: ANSWERS_WAIT_MS, connected: true }, 'Anna').needsNewInvite).toBeUndefined();
  });
  it('in Danish: silent, with Tailscale on here', () => {
    setLanguagePref('da');
    expect(meetState({ ...late, reach: 'silent' }, 'Anna').also![1]).toBe('Se, om Tailscale er tændt hos Anna, eller log ind i Tailscale igen.');
    // Not tried yet: only asked about their side.
    expect(meetState({ ...late, reach: null }, 'Anna').also![0]).toBe('Er Tailscale tændt hos Anna?');
  });
  it('does not matter before the minute, on the same wifi, or when connected', () => {
    for (const change of [{ waited: 0 }, { net: 'home' }, { connected: true }] as const) {
      expect(meetState({ ...late, reach: 'silent', ...change }, 'Anna').line).not.toContain('cannot reach');
    }
  });
});

it('a home-only invitation says the same in Danish, and names no single way to go on', () => {
  setLanguagePref('da');
  expect(meetState({ ...ready, connected: false, reached: false, waited: ACCEPT_WAIT_MS, net: 'home' }, 'Anna').next).toBe('Invitationen virker kun på samme wifi. Ellers skal Anna sende en ny.');
});

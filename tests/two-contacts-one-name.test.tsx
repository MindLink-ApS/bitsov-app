import { readFileSync } from 'node:fs';
import { plainName } from '../src/control/bolt11';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { ContactPanel } from '../src/control/ContactPanel';
import { callPersonName } from '../src/control/CallSheetHead';
import { nameInvitedContact } from '../src/control/inviteJoin';
import { meetState, type MeetFacts } from '../src/control/meetState';
import { messagePrice } from '../src/control/sendPath';
import type { PriceQuote } from '../src/control/types';

const quoteCost = (quote: PriceQuote) => messagePrice({ quote, session: true, doorWanted: false, door: null, doorRefused: () => false, name: 'Anna' }).msat;
import {
  petnameClash,
  petnameOf,
  petnameShownOf,
  petnameTakenByOther,
  reloadContactsFromStorageForTests,
  resetContactsForTests,
  setPetname,
} from '../src/control/petnames';
import { peerKnownName, peerPlainName, strangerName } from '../src/control/state';
import { setLanguagePref } from '../src/i18n';
import type { Peer } from '../src/control/types';

const ANNA = 'a1'.repeat(32);
const OTHER = 'b2'.repeat(32);
const THIRD = 'c3'.repeat(32);
// A Cyrillic "А" in front: it reads as "Anna".
const LOOKALIKE = '\u0410nna';

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
beforeEach(() => resetContactsForTests());
afterEach(() => {
  dispose?.();
  dispose = undefined;
  mount?.remove();
  mount = undefined;
  resetContactsForTests();
  setLanguagePref('en');
});

describe('a name another contact already has, or one that looks like it, is never saved', () => {
  it('is caught folded: case, spacing and look-alike letters', () => {
    expect(setPetname(ANNA, 'Anna')).toBe(true);
    for (const name of [LOOKALIKE, 'anna', ' Anna ', 'An na', 'ANNA']) {
      expect(petnameTakenByOther(OTHER, name)).toBe(true);
      expect(petnameClash(OTHER, name)).toBe('Anna');
    }
    expect(petnameTakenByOther(OTHER, 'Anna from work')).toBe(false);
    // The contact itself may keep or retype its own name.
    expect(petnameTakenByOther(ANNA, 'anna')).toBe(false);
  });

  it('setPetname refuses it and keeps the name that was there; nothing else changes', () => {
    setPetname(ANNA, 'Anna');
    setPetname(OTHER, 'Bo');
    expect(setPetname(OTHER, LOOKALIKE)).toBe(false);
    expect(petnameOf(OTHER)).toBe('Bo');
    expect(petnameOf(ANNA)).toBe('Anna');
    expect(setPetname(THIRD, 'anna')).toBe(false);
    expect(petnameOf(THIRD)).toBe(null);
  });

  it('the contact sheet says so, in Danish and English, and keeps the old name', async () => {
    setPetname(ANNA, 'Anna');
    setPetname(OTHER, 'Bo');
    setLanguagePref('da');
    mount = document.createElement('div');
    document.body.append(mount);
    const peer = { node_id: OTHER, label: null } as unknown as Peer;
    dispose = render(() => <ContactPanel open peer={peer} onClose={() => {}} />, mount);
    const input = mount.querySelector<HTMLInputElement>('[data-contact-petname]')!;
    input.value = LOOKALIKE;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('blur'));
    expect(petnameOf(OTHER)).toBe('Bo');
    expect(mount.querySelector('[data-contact-name-taken]')?.textContent).toBe(
      'Du har allerede en kontakt, der hedder Anna. Vælg et andet navn, fx Anna fra arbejdet.');
    setLanguagePref('en');
    expect(mount.querySelector('[data-contact-name-taken]')?.textContent).toBe(
      'You already have a contact called Anna. Choose another name, for example Anna from work.');
    // Another name is saved, and the line goes.
    input.value = 'Anna from work';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('blur'));
    expect(petnameOf(OTHER)).toBe('Anna from work');
    expect(mount.querySelector('[data-contact-name-taken]')).toBeNull();
  });

  it('a name of only dots or dashes folds to nothing, so it is compared as typed', () => {
    expect(setPetname(ANNA, '.')).toBe(true);
    expect(setPetname(OTHER, '.')).toBe(false);
    expect(petnameClash(OTHER, ' . ')).toBe('.');
    expect(setPetname(OTHER, '...')).toBe(true);
    expect(setPetname(THIRD, '...')).toBe(false);
    expect(petnameOf(THIRD)).toBe(null);
  });

  it('an invite never names a contact by eight characters of its key: it stays unnamed', () => {
    setPetname(ANNA, 'Anna');
    expect(nameInvitedContact(OTHER, LOOKALIKE)).toBe('New contact');
    expect(petnameOf(OTHER)).toBe(null);
    expect(nameInvitedContact(THIRD, '')).toBe('New contact');
    expect(petnameOf(THIRD)).toBe(null);
    expect(nameInvitedContact(THIRD, 'Carl')).toBe('Carl');
  });
});

describe('two contacts that already share a name (from before this check)', () => {
  const both = () => {
    localStorage.setItem('bitsov.contacts.v2', JSON.stringify({ v: 2, byId: {
      x: { id: 'x', nodeKey: ANNA, petname: 'Anna' },
      y: { id: 'y', nodeKey: OTHER, petname: LOOKALIKE },
    } }));
    reloadContactsFromStorageForTests();
  };

  it('show the short key beside both, wherever one chooses, writes, calls or pays', () => {
    both();
    expect(peerPlainName(ANNA)).toBe('Anna · a1a1a1a1');
    expect(peerPlainName(OTHER)).toBe(`${LOOKALIKE} · b2b2b2b2`);
    expect(peerKnownName(undefined, ANNA)).toBe('Anna · a1a1a1a1');
    expect(strangerName(OTHER)).toBe(`${LOOKALIKE} · b2b2b2b2`);
    expect(callPersonName(ANNA).name).toBe('Anna · a1a1a1a1');
    // The names themselves are kept as they were.
    expect(petnameOf(ANNA)).toBe('Anna');
  });

  it('the join notice, the accept line and Write get the same shown name', () => {
    both();
    expect(nameInvitedContact(ANNA, 'whatever')).toBe('Anna · a1a1a1a1');
    expect(petnameOf(ANNA)).toBe('Anna');
  });

  it('is never the name a payment says: the review and Touch ID say the key', () => {
    both();
    expect(plainName(petnameOf(ANNA))).toBe('Anna');
    expect([ANNA, OTHER].map((id) => plainName(petnameShownOf(id)))).toEqual([null, null]);
    expect(readFileSync('src/control/Shell.tsx', 'utf8')).not.toContain('plainName(petnameOf(');
  });

  it('the call avatar takes its letters from the name alone, never from the key piece', () => {
    both();
    localStorage.setItem('bitsov.contacts.v2', JSON.stringify({ v: 2, byId: {
      x: { id: 'x', nodeKey: ANNA, petname: 'Anna Berg' },
      y: { id: 'y', nodeKey: OTHER, petname: 'anna berg' },
    } }));
    reloadContactsFromStorageForTests();
    const p = callPersonName(ANNA);
    expect(p.name).toBe('Anna Berg · a1a1a1a1');
    expect(p.initials).toBe('AB');
  });

  it('until one is renamed', () => {
    both();
    expect(setPetname(OTHER, 'Anna from work')).toBe(true);
    expect(peerPlainName(ANNA)).toBe('Anna');
    expect(peerPlainName(OTHER)).toBe('Anna from work');
  });
});

describe('"You can write now" only when what is left covers the price, at a price that is not stale', () => {
  const ready: MeetFacts = { known: true, usable: true, net: 'public', onThisMac: true, tailscale: null, reach: null, connected: true, reached: true, waited: 0, answering: 0, session: true, cost: 3000, funds: 3000, approved: true, keepsDialing: true, remote: false };

  it('says the approved amount is used up when less is left than a message costs', () => {
    const s = meetState({ ...ready, left: 2999 }, 'Anna');
    expect(s.canWrite).toBe(false);
    expect(s.next).toBe('What you approved for messages is used up. Approve more first.');
    expect(s.needsBudget).toBe(true);
    setLanguagePref('da');
    expect(meetState({ ...ready, left: 0 }, 'Anna').next).toBe('Det, du har godkendt til beskeder, er brugt op. Godkend mere først.');
    expect(meetState({ ...ready, left: 3000 }, 'Anna').canWrite).toBe(true);
  });

  it('a stale quote is no price: the page waits and keeps asking', () => {
    expect(quoteCost({ kind: 0, own_msat: 0, peer_msat: 2000, peer_age_secs: 900, peer_stale: true, max_routing_fee_msat: 1000 })).toBe(null);
    expect(quoteCost({ kind: 0, own_msat: 0, peer_msat: 2000, peer_age_secs: 5, peer_stale: false, max_routing_fee_msat: 1000 })).toBe(3000);
    expect(quoteCost({ kind: 0, own_msat: 0, peer_msat: null, peer_age_secs: null, peer_stale: false, max_routing_fee_msat: 1000 })).toBe(null);
  });
});

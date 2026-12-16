import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanSelfName, foldName, resetSelfNamesForTests, selfNameClash, setOwnNames, setSelfNames, shownSelfName, SELF_NAME_MAX } from '../src/control/selfName';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { peerAvatarName, peerName } from '../src/control/state';
import { initials } from '../src/control/trackPreview';
import { setLanguagePref } from '../src/i18n';
import type { Peer } from '../src/control/types';

// D7's conditions for showing a contact's self-chosen name (15 Dec).
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const ch = (code: number) => String.fromCharCode(code);
const peer = (node_id: string, label: string | null): Peer => ({ node_id, addr: null, label, connected: true, fingerprint: null });

beforeEach(() => { resetContactsForTests(); resetSelfNamesForTests(); setLanguagePref('en'); });
afterEach(() => { resetContactsForTests(); resetSelfNamesForTests(); });

describe('cleaning', () => {
  it('applies NFKC, so full-width letters read as plain ones', () => {
    expect(cleanSelfName('ｇｂｏｘ１')).toBe('gbox1');
  });

  it('removes bidi, zero-width and control characters', () => {
    expect(cleanSelfName(`${ch(0x202e)}gbox${ch(0x200b)}1${ch(0x2066)}${ch(7)}`)).toBe('gbox1');
    expect(cleanSelfName(`Mor${ch(0x2028)}Far`)).toBe('MorFar');
  });

  it('removes quote marks, so a name cannot fake the quoting around it', () => {
    expect(cleanSelfName('“Mor” · named by themselves')).toBe('Mor · named by themselves'.replace(/"/g, ''));
    expect(cleanSelfName('"Robin"')).toBe('Robin');
  });

  it(`keeps at most ${SELF_NAME_MAX} characters, and nothing readable means no name`, () => {
    expect([...cleanSelfName('x'.repeat(80))!].length).toBe(SELF_NAME_MAX);
    expect(cleanSelfName(`  ${ch(0x200b)}${ch(0x202e)}  `)).toBeNull();
    expect(cleanSelfName(null)).toBeNull();
  });
});

describe('hidden when it could pass for a name you use', () => {
  it('a name you gave another contact, in any case or with look-alike letters, is hidden with a reason', () => {
    setPetname(B, 'Mor');
    for (const fake of ['Mor', 'MOR', 'mor ', `M${ch(0x043e)}r`, 'M0r']) {
      expect(selfNameClash(A, fake), fake).toBe(true);
      expect(shownSelfName(A, fake), fake).toBeNull();
      expect(peerName(peer(A, fake), A), fake).toBe('New contact');
    }
  });

  it('your own box name is never shown as someone else’s', () => {
    setOwnNames(['gbox2']);
    expect(peerName(peer(A, 'GBOX2'), A)).toBe('New contact');
    expect(peerName(peer(A, 'g.box-2'), A)).toBe('New contact');
    expect(peerName(peer(A, 'gbox1'), A)).toBe('“gbox1” · named by themselves');
  });

  it('a name you use that holds an apostrophe or quote marks is still protected', () => {
    setPetname(B, 'O\'Brien');
    for (const fake of ['O\'Brien', 'OBrien', 'o\u2019brien', '"O Brien"']) {
      expect(selfNameClash(A, fake), fake).toBe(true);
      expect(peerName(peer(A, fake), A), fake).toBe('New contact');
    }
    setOwnNames(['Mor\'s box']);
    expect(selfNameClash(A, 'Mors box')).toBe(true);
    expect(selfNameClash(A, 'Mor\u2019s Box')).toBe(true);
    expect(foldName('O\'Brien')).toBe(foldName('OBrien'));
  });

  it('an unrelated name is shown quoted and marked, and your own name for them always wins', () => {
    expect(peerName(peer(A, 'Robin'), A)).toBe('“Robin” · named by themselves');
    setPetname(A, 'Kim');
    expect(peerName(peer(A, 'Robin'), A)).toBe('Kim');
  });

  it('the avatar takes its letters from the name itself, never from the quotes or the mark', () => {
    expect(initials(peerName(peer(A, 'gbox1'), A))).toBe('“·');
    expect(initials(peerAvatarName(peer(A, 'gbox1'), A))).toBe('GB');
    expect(initials(peerAvatarName(peer(A, 'Robin Berg'), A))).toBe('RB');
    // A hidden look-alike gets the plain "New contact" letters; your own name for them wins.
    setOwnNames(['gbox2']);
    expect(peerAvatarName(peer(A, 'GBOX2'), A)).toBe('New contact');
    setPetname(A, 'Kim');
    expect(peerAvatarName(peer(A, 'gbox1'), A)).toBe('Kim');
  });

  it('reads the peer list when no label is passed (call card, notifications)', () => {
    setSelfNames([{ node_id: A, label: 'Robin' }]);
    expect(shownSelfName(A)).toBe('Robin');
    expect(peerName(undefined, A)).toBe('“Robin” · named by themselves');
  });

  it('folds case, width, look-alikes and spacing the same way', () => {
    expect(foldName('G Box 1')).toBe(foldName('gbox1'));
    expect(foldName('ｇｂｏｘ１')).toBe(foldName('gbox1'));
  });
});

describe('quiet when nothing changed', () => {
  it('setting the same own names or peer labels again does not re-run readers', async () => {
    const { createEffect, createRoot } = await import('solid-js');
    setOwnNames(['gbox2']);
    setSelfNames([{ node_id: A, label: 'Robin' }]);
    let runs = 0;
    const dispose = createRoot((d) => { createEffect(() => { peerName(undefined, A); runs += 1; }); return d; });
    await Promise.resolve();
    const before = runs;
    setOwnNames(['gbox2']);
    setSelfNames([{ node_id: A, label: 'Robin' }]);
    await Promise.resolve();
    expect(runs).toBe(before);
    setOwnNames(['robin']);
    await Promise.resolve();
    expect(runs).toBe(before + 1);
    expect(peerName(undefined, A)).toBe('New contact');
    dispose();
  });
});

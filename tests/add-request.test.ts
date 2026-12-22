import { describe, expect, it } from 'vitest';
import { addRequest, addRequestToken, inviteText, pasteKind, readAddRequest, readInviteText } from '../src/control/addRequest';
import shared from './fixtures/person-code.json';
import { personCode } from '../src/control/personCode';

const OWN = '1'.repeat(64);
const BO = '0123456789abcdef'.repeat(4);
const EVA = 'e'.repeat(64);

describe('a request to be added', () => {
  it.each(['Bo', 'Åse Ø. Nygård', '王小明', '🙂 Bo', 'Bo_-*~`'])('comes back whole, name and id: %s', (name) => {
    const text = addRequest(BO, name);
    expect(readAddRequest(text, OWN)).toEqual({ ok: true, id: BO, name: name.replace('`', '') });
  });

  it('works without a name', () => {
    expect(readAddRequest(addRequest(BO, '  '), OWN)).toEqual({ ok: true, id: BO, name: null });
  });

  it('is found inside a message, whatever is written around it', () => {
    const text = `Hej Anna!\n> ${addRequest(BO, 'Bo')}\n\nVi ses 👋 ring 12345678`;
    expect(readAddRequest(text, OWN)).toEqual({ ok: true, id: BO, name: 'Bo' });
    // The same request twice (quoted and sent) is one request.
    expect(readAddRequest(`${text}\n${text}`, OWN)).toMatchObject({ ok: true, id: BO });
  });

  it('survives a client that changes the case of the letters', () => {
    expect(readAddRequest(addRequest(BO, 'Bo').toUpperCase(), OWN)).toEqual({ ok: true, id: BO, name: 'Bo' });
  });

  it('refuses every shortened copy: never a wrong id or a cut name', () => {
    const text = addRequest(BO, 'Bo Berg');
    const start = text.indexOf('bitsov-add');
    for (let end = start; end < text.length; end++) expect(readAddRequest(text.slice(0, end), OWN).ok, `cut at ${end}`).toBe(false);
    expect(readAddRequest(text.slice(0, -1), OWN)).toEqual({ ok: false, why: 'incomplete' });
    // Cut from the front, the id can still be whole: then it is that id, without a name.
    for (let from = start + 1; from < text.length; from++) {
      const read = readAddRequest(text.slice(from), OWN);
      if (read.ok) expect(read, `starts at ${from}`).toEqual({ ok: true, id: BO, name: null });
    }
    expect(readAddRequest(text.slice(text.indexOf(BO) + 1), OWN)).toEqual({ ok: false, why: 'none' });
  });

  it('refuses a request with one character changed or broken by a line', () => {
    const text = addRequest(BO, 'Bo');
    const at = text.indexOf(BO);
    expect(readAddRequest(`${text.slice(0, at)}f${text.slice(at + 1)}`, OWN)).toEqual({ ok: false, why: 'incomplete' });
    expect(readAddRequest(`${text.slice(0, at + 30)}\n${text.slice(at + 30)}`, OWN)).toEqual({ ok: false, why: 'incomplete' });
  });

  it('still takes a bare id, alone or in a message', () => {
    expect(readAddRequest(` ${BO.toUpperCase()} `, OWN)).toEqual({ ok: true, id: BO, name: null });
    expect(readAddRequest(`Mit id er ${BO}.`, OWN)).toEqual({ ok: true, id: BO, name: null });
    expect(readAddRequest(`${BO}a`, OWN)).toEqual({ ok: false, why: 'none' });
  });

  it('says what is wrong with anything else', () => {
    expect(readAddRequest('', OWN)).toEqual({ ok: false, why: 'none' });
    expect(readAddRequest('Hej Anna', OWN)).toEqual({ ok: false, why: 'none' });
    expect(readAddRequest(addRequest(OWN, 'Me'), OWN)).toEqual({ ok: false, why: 'own' });
    expect(readAddRequest(`bitsov://invite/${BO}`, OWN)).toEqual({ ok: false, why: 'invite' });
    expect(readAddRequest(`${addRequest(BO, 'Bo')}\n${addRequest(EVA, 'Eva')}`, OWN)).toEqual({ ok: false, why: 'several' });
  });

  it('cleans a name on the way in too: no hidden or direction-changing characters, at most 32', () => {
    // Made by something else than this app: the raw name is inside, checksum and all.
    const raw = addRequestToken(BO, `An\u202Ena "x" ${'y'.repeat(60)}`);
    const read = readAddRequest(raw, OWN);
    expect(read.ok && read.name).toMatch(/^Anna x y+$/);
    expect(read.ok && [...read.name!].length).toBe(32);
    // A name nobody can read is no name.
    expect(readAddRequest(addRequestToken(BO, '\u200b\u202e'), OWN)).toEqual({ ok: true, id: BO, name: null });
  });
});

describe('the code of a person', () => {
  it('is 12 characters in three groups, from the first 60 bits of the id', () => {
    expect(personCode('0'.repeat(64))).toBe('2222 2222 2222');
    expect(personCode('f'.repeat(64))).toBe('ZZZZ ZZZZ ZZZZ');
    // Worked out outside this code.
    expect(personCode(BO)).toBe('26KN CTWB PH8Y');
    expect(personCode(BO.toUpperCase())).toBe('26KN CTWB PH8Y');
  });

  // The host works the same code out for the Touch ID sheet, from the id it signs. Both read this file.
  it.each(shared.cases)('$id is $code', ({ id, code }) => {
    expect(personCode(id)).toBe(code);
  });

  it('changes when any of those bits change, and never shows a letter that looks like another', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 15; i++) for (const c of '0123456789abcdef') seen.add(personCode(BO.slice(0, i) + c + BO.slice(i + 1))!);
    expect(seen.size).toBe(15 * 15 + 1);
    for (const code of seen) expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}( [2-9A-HJ-NP-Z]{4}){2}$/);
  });

  it('is nothing for something that is no id', () => {
    expect(personCode('abc')).toBeNull();
    expect(personCode(`${BO}0`)).toBeNull();
  });
});

describe('an invitation link with a capital in its scheme', () => {
  const TOKEN = 'eyJ2Ijoy_-AbC';
  it('is the whole link: the scheme in any case, the token exactly as it came', () => {
    for (const scheme of ['Bitsov', 'BITSOV', 'bitSov']) {
      for (const path of ['invite', 'Invite', 'INVITE']) {
        const pasted = `Hej! ${scheme}://${path}/${TOKEN} ses`;
        expect(readInviteText(pasted).invite, pasted).toBe(`bitsov://invite/${TOKEN}`);
        expect(pasteKind(pasted)).toBe('invite');
        expect(readAddRequest(pasted, OWN)).toEqual({ ok: false, why: 'invite' });
      }
    }
  });
  it('keeps who it is from, as the lower-case one does', () => {
    const sent = inviteText(`bitsov://invite/${TOKEN}`, BO, 'Bo');
    const capital = sent.replace('bitsov://', 'Bitsov://');
    expect(readInviteText(capital)).toEqual(readInviteText(sent));
  });
  it('a link that is really broken stays as it came, for the box to refuse', () => {
    expect(readInviteText('Bitsov:/invite/abc').invite).toBe('Bitsov:/invite/abc');
  });
});

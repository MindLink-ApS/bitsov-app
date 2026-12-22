import { describe, expect, it } from 'vitest';
import { copy } from '../src/i18n';
import { HOST_COPY_DA } from '../src/control/hostCopy';
import { addressKind } from '../src/control/inviteAddress';

// A box stores a name on an invite without an address and never dials it. So no text, in any
// list of words, may ask for a name as the box's address, and every example must be one that works.
const ASKS_FOR_A_NAME = /(?:name|navn|host|vært):port|[a-z][a-z0-9-]*\.[a-z]{2,}:\d{2,5}/i;
const texts = [
  ...Object.entries(copy).flatMap(([lang, words]) => Object.entries(words).map(([key, text]) => [`${lang}:${key}`, String(text)] as const)),
  ...HOST_COPY_DA.flatMap(([en, da]) => [[`host en: ${en}`, en], [`host da: ${en}`, da]] as const),
  // A STUN server is not a box: it may be a name.
].filter(([, text]) => !/stun:/i.test(text));

describe('what an invite address must be', () => {
  it('no words ask for a name', () => {
    expect(texts.filter(([, text]) => ASKS_FOR_A_NAME.test(text)).map(([key]) => key)).toEqual([]);
  });

  it('the check finds the wrong advice', () => {
    for (const wrong of ['Write your address as name:port, for example box.example:9735.', 'Skriv din adresse som navn:port.', 'for eksempel boks.example:9735']) expect(ASKS_FOR_A_NAME.test(wrong), wrong).toBe(true);
  });

  it('every example address in the words can be used', () => {
    const examples = texts.flatMap(([key, text]) => [...text.matchAll(/\d+\.\d+\.\d+\.\d+:\d+/g)].map(([a]) => [key, a] as const));
    expect(examples.length).toBeGreaterThan(0);
    for (const [key, address] of examples) expect(addressKind(address), key).toBe('public');
  });

  it('says the same thing in the form and from the host', () => {
    expect(copy.en.inviteAddrShape).toBe('Write numbers and a port, like 203.0.113.7:9736.');
    expect(copy.da.inviteAddrShape).toBe('Skriv tal og en port, fx 203.0.113.7:9736.');
    const host = HOST_COPY_DA.find(([en]) => en.startsWith('This address cannot be used in an invite.'))!;
    expect(host[0]).toContain(copy.en.inviteAddrShape);
    expect(host[1]).toContain(copy.da.inviteAddrShape);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import cases from './fixtures/invite-addresses.json';
import { setLanguagePref } from '../src/i18n';
import { addressKind, addressNote, addressRefusal, HOME_RANGES, PRIVATE_RANGE, startAddress } from '../src/control/inviteAddress';
import { edges } from './helpers/ipv4Range';

afterEach(() => setLanguagePref('en'));

describe('an address on an invite', () => {
  for (const [kind, addresses] of Object.entries(cases)) {
    it.each(addresses)(`${kind}: %s`, (address) => {
      expect(addressKind(address)).toBe(kind);
      const refused = ['shape', 'name', 'self', 'nobody'].includes(kind);
      expect(addressRefusal(address) !== null).toBe(refused);
      expect(addressNote(address) !== null).toBe(!refused);
    });
  }

  it.each([...HOME_RANGES.map((range) => ['home', range] as const), ['private', PRIVATE_RANGE] as const])('%s range %j: its first and last address, and none outside', (kind, range) => {
    const { first, last, below, above } = edges(range);
    for (const host of [first, last]) {
      expect(addressKind(`${host}:9736`), host).toBe(kind);
      // The same address written inside IPv6.
      expect(addressKind(`[::ffff:${host}]:9736`), host).toBe(kind);
    }
    for (const host of [below, above]) expect(addressKind(`${host}:9736`), host).toBe('public');
  });

  it('ignores space around the address', () => {
    expect(addressKind('  203.0.113.7:9736 ')).toBe('public');
  });

  it('names the port a public address needs, IPv6 too', () => {
    expect(addressNote('203.0.113.7:9736')).toContain('9736');
    expect(addressNote('[2001:db8::7]:9999')).toContain('9999');
  });

  it('starts with the card, then this Mac, then a home-only card, else empty', () => {
    const mac = `${edges(PRIVATE_RANGE).last}:9736`;
    const home = `${edges(HOME_RANGES[0]).last}:9736`;
    expect(startAddress('203.0.113.7:9736', mac)).toBe('203.0.113.7:9736');
    expect(startAddress(home, mac)).toBe(mac);
    expect(startAddress(home, null)).toBe(home);
    // A name or this computer itself is never offered.
    expect(startAddress('box.example.org:9736', mac)).toBe(mac);
    expect(startAddress('127.0.0.1:9736', null)).toBe('');
    expect(startAddress(null, null)).toBe('');
  });
});

/**
 * What an address typed on an invite can do for the person who gets it.
 *
 * The box that accepts an invite reads the address as an IP literal and a port.
 * A name is stored without an address and is never dialled, so it is refused
 * here with the addresses no other box can ever reach. The host checks the same
 * rules again (`src-tauri/src/invite_address.rs`); both read the cases in
 * `tests/fixtures/invite-addresses.json`. Local only: nothing is looked up.
 */

import { t as tr } from '../i18n';

/** Can be put on an invite, and who it works for. */
export type UsableKind = 'home' | 'private' | 'public';
/** Cannot work: not an address, a name, this computer itself, or an address no box has. */
export type RefusedKind = 'shape' | 'name' | 'self' | 'nobody';
export type AddressKind = UsableKind | RefusedKind;

/** An IPv4 network and its prefix length. */
export type Range = { network: readonly [number, number, number, number]; prefix: number };
/** Home and office networks (RFC 1918). */
export const HOME_RANGES: readonly Range[] = [
  { network: [10, 0, 0, 0], prefix: 8 },
  { network: [172, 16, 0, 0], prefix: 12 },
  { network: [192, 168, 0, 0], prefix: 16 },
];
/** Shared address space (RFC 6598): what a private network such as Tailscale hands out. */
export const PRIVATE_RANGE: Range = { network: [100, 64, 0, 0], prefix: 10 };

const asNumber = (octets: readonly number[]): number => octets.reduce((n, octet) => n * 256 + octet, 0);
const inRange = (octets: readonly number[], { network, prefix }: Range): boolean => {
  const size = 2 ** (32 - prefix);
  return Math.floor(asNumber(octets) / size) === Math.floor(asNumber(network) / size);
};

const USABLE: ReadonlySet<AddressKind> = new Set<AddressKind>(['home', 'private', 'public']);

function ipv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return parts.map(Number);
}

/** The eight 16-bit groups of an IPv6 literal. */
function ipv6(text: string): number[] | null {
  let source = text;
  if (source.includes('.')) {
    const cut = source.lastIndexOf(':') + 1;
    const v4 = ipv4(source.slice(cut));
    if (!cut || !v4) return null;
    source = `${source.slice(0, cut)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = source.split('::');
  if (halves.length > 2) return null;
  const groups = (half: string) => (half === '' ? [] : half.split(':'));
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  if (![...head, ...tail].every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  const missing = 8 - head.length - tail.length;
  // "::" stands for at least one group.
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return [...head, ...Array<string>(missing).fill('0'), ...tail].map((g) => parseInt(g, 16));
}

function kindOfV4(octets: number[]): AddressKind {
  const [a, b] = octets;
  if (a === 127) return 'self';
  if (a === 0 || a >= 224 || (a === 169 && b === 254)) return 'nobody';
  if (HOME_RANGES.some((range) => inRange(octets, range))) return 'home';
  if (inRange(octets, PRIVATE_RANGE)) return 'private';
  return 'public';
}

function kindOfV6(g: number[]): AddressKind {
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return kindOfV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return g[7] === 1 ? 'self' : 'nobody';
  if ((g[0] & 0xff00) === 0xff00 || (g[0] & 0xffc0) === 0xfe80) return 'nobody';
  if (g[0] === 0xfd7a && g[1] === 0x115c && g[2] === 0xa1e0) return 'private';
  if ((g[0] & 0xfe00) === 0xfc00) return 'home';
  return 'public';
}

export function addressKind(input: string): AddressKind {
  const text = input.trim();
  const literal = /^(?:\[([^\]]*)\]|([^:[\]]*)):(\d{1,5})$/.exec(text);
  const portOk = literal !== null && Number(literal[3]) > 0 && Number(literal[3]) <= 65535;
  if (literal && portOk) {
    const v4 = literal[2] ? ipv4(literal[2]) : null;
    if (v4) return kindOfV4(v4);
    const v6 = literal[1] ? ipv6(literal[1]) : null;
    if (v6) return kindOfV6(v6);
  }
  // A name, with a good port or none at all.
  const host = literal ? (portOk ? literal[2] ?? '' : '') : text;
  if (/^localhost$/i.test(host)) return 'self';
  return /^[a-z0-9.-]+$/i.test(host) && /[a-z]/i.test(host) ? 'name' : 'shape';
}

export const usableAddress = (input: string): boolean => USABLE.has(addressKind(input));

/** Why the address cannot be used, and what to do about it. Null when it can. */
export function addressRefusal(input: string): string | null {
  switch (addressKind(input)) {
    case 'shape': return tr('inviteAddrShape');
    case 'name': return tr('inviteAddrName');
    case 'self': return tr('inviteAddrSelf');
    case 'nobody': return tr('inviteAddrNobody');
    default: return null;
  }
}

/** Who a usable address works for. */
export function addressNote(input: string): string | null {
  switch (addressKind(input)) {
    case 'home': return tr('inviteAddrHome');
    case 'private': return tr('inviteAddrPrivate');
    case 'public': return tr('inviteAddrPublic', input.trim().slice(input.trim().lastIndexOf(':') + 1));
    default: return null;
  }
}

/**
 * The address to start the form with. The box's own card first, when others can
 * use it away from home; then this Mac's private-network address; then a
 * home-only address from the card. Nothing usable leaves the field empty.
 */
export function startAddress(card: string | null, mac: string | null): string {
  const fromCard = card && usableAddress(card) ? card : null;
  if (fromCard && addressKind(fromCard) !== 'home') return fromCard;
  if (mac && usableAddress(mac)) return mac;
  return fromCard ?? '';
}

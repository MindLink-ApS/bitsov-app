import type { Range } from '../../src/control/inviteAddress';

const text = (n: number): string => [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.');

/** The edges of an IPv4 range, worked out from its network and prefix length. */
export function edges({ network, prefix }: Range) {
  const first = network.reduce((n, octet) => n * 256 + octet, 0);
  const last = first + 2 ** (32 - prefix) - 1;
  return { first: text(first), last: text(last), below: text(first - 1), above: text(last + 1) };
}

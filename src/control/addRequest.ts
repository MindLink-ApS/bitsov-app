/**
 * "Copy my request": one text a person sends to someone who will invite them, and
 * the reader for the field it is pasted into.
 *
 * It carries the id and a name the sender chose. Nothing in it is signed: the name is
 * only claimed, and the id is checked by reading the code aloud (`personCode`). The
 * checksum catches a half or damaged copy, not a forged one. Local only: nothing is
 * sent and the box is not asked.
 */

import { t as tr } from '../i18n';
import { cleanSelfName } from './selfName';

const MARK = 'bitsov-add';
const VERSION = '1';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** CRC-32 of ASCII text, eight hex digits. */
function checksum(text: string): string {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) crc = crcTable[(crc ^ text.charCodeAt(i)) & 255] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join('');
function fromHex(hex: string): string | null {
  if (hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array((hex.match(/../g) ?? []).map((b) => parseInt(b, 16)));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

/** The machine part: hex and dots only, so no chat app reads formatting or a link into it. */
export function addRequestToken(id: string, name: string): string {
  const body = [MARK, VERSION, id.trim().toLowerCase(), toHex(name)].join('.');
  return `${body}.${checksum(body)}`;
}

/** The whole text to copy. */
export function addRequest(id: string, name: string | null | undefined): string {
  const said = cleanSelfName(name);
  return `${said ? tr('addRequestText', said) : tr('addRequestTextNoName')}\n\n${addRequestToken(id, said ?? '')}`;
}

/**
 * Why a paste cannot be used: nothing in it; part of a request is missing or changed;
 * the person's own id; two different people; or an invite, which goes in the other field.
 */
export type AddRequestProblem = 'none' | 'incomplete' | 'own' | 'several' | 'invite';
export type AddRequestRead = { ok: true; id: string; name: string | null } | { ok: false; why: AddRequestProblem };

export function readAddRequest(pasted: string, ownId: string): AddRequestRead {
  const text = pasted.toLowerCase();
  // An invitation carries its sender's own request too, so it is looked for first.
  if (text.includes('bitsov://invite/')) return { ok: false, why: 'invite' };
  const found: { id: string; name: string | null }[] = [];
  if (text.includes(MARK)) {
    for (const [, token] of text.matchAll(/(bitsov-add[0-9a-f.]*)/g)) {
      const parts = /^bitsov-add\.1\.([0-9a-f]{64})\.((?:[0-9a-f]{2})*)\.([0-9a-f]{8})\.?$/.exec(token);
      const name = parts && fromHex(parts[2]);
      if (!parts || name === null || checksum(token.slice(0, token.lastIndexOf(`.${parts[3]}`))) !== parts[3]) return { ok: false, why: 'incomplete' };
      found.push({ id: parts[1], name: cleanSelfName(name) });
    }
  } else {
    for (const [id] of text.matchAll(/(?<![0-9a-z])[0-9a-f]{64}(?![0-9a-z])/g)) found.push({ id, name: null });
  }
  if (found.length === 0) return { ok: false, why: 'none' };
  if (found.some((f) => f.id !== found[0].id || f.name !== found[0].name)) return { ok: false, why: 'several' };
  if (found[0].id === ownId.trim().toLowerCase()) return { ok: false, why: 'own' };
  return { ok: true, ...found[0] };
}

/** The finished invitation as one text: the link, and the inviter's own request for the name in it. */
export function inviteText(link: string, ownId: string, ownName: string | null | undefined): string {
  const said = cleanSelfName(ownName);
  return `${said ? tr('meetInviteText', said) : tr('meetInviteTextNoName')}\n\n${link}\n\n${addRequestToken(ownId, said ?? '')}`;
}

/**
 * The invite link in a pasted text, else the text as it came. `from` is who the text says
 * it is from: only a claim, to be used when the box states the same id as the inviter.
 */
export function readInviteText(pasted: string): { invite: string; from: { id: string; name: string | null } | null } {
  // The scheme in any case ("Bitsov://", a keyboard's capital); the token exactly as it came.
  const link = /bitsov:\/\/invite\/([A-Za-z0-9_-]+)/i.exec(pasted);
  if (!link) return { invite: pasted.trim(), from: null };
  const rest = readAddRequest(pasted.replace(link[0], ''), '');
  return { invite: `bitsov://invite/${link[1]}`, from: rest.ok && pasted.toLowerCase().includes(MARK) ? { id: rest.id, name: rest.name } : null };
}

const OWN_NAME_KEY = 'bitsov.meet.name.v1';
/** The name this person last put on a request or an invitation, on this device. Null when they never chose one. */
export function readOwnName(box: string): string | null {
  try {
    const all = JSON.parse(localStorage.getItem(OWN_NAME_KEY) ?? 'null') as Record<string, unknown> | null;
    const name = all?.[box.toLowerCase()];
    return typeof name === 'string' ? name : null;
  } catch { return null; }
}
export function rememberOwnName(box: string, name: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(OWN_NAME_KEY) ?? 'null') as Record<string, unknown> | null;
    localStorage.setItem(OWN_NAME_KEY, JSON.stringify({ ...(all && typeof all === 'object' ? all : {}), [box.toLowerCase()]: name }));
  } catch { /* private mode: they type it again */ }
}

/** What a pasted text is, so a paste in the wrong place can be taken to the right one. Null for anything else. */
export function pasteKind(pasted: string): 'invite' | 'request' | null {
  const text = pasted.toLowerCase();
  if (text.includes('bitsov://invite/')) return 'invite';
  return text.includes(MARK) || /^\s*[0-9a-f]{64}\s*$/.test(text) ? 'request' : null;
}

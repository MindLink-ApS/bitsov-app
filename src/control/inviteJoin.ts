/**
 * Invites this device sent, kept until the person shows up, and the name the
 * contact gets on either side of an invite.
 *
 * An invite carries no name: the inviter may type one when making it, the
 * person who accepts gets the inviter's key only. A contact is never named by
 * its raw key: the owner's own name for it if there is one, else the name typed
 * on the invite, else a short form of the key. The whole key stays under Details.
 *
 * Local to this device, keyed by the box that made the invite. Nothing here
 * talks to the box or moves money.
 */

import { createRoot, createSignal } from 'solid-js';
import { petnameOf, petnameTakenByOther, setPetname } from './petnames';

const STORE_KEY = 'bitsov.invites.sent.v1';
const MAX_PER_BOX = 50;

export type SentInvite = {
  key: string;
  name: string | null;
  until: number;
  /** When the invite was made (ms). A door admission from before it is not a join. */
  made?: number;
  /** They were already connected when invited: being connected is no sign they joined. */
  present?: boolean;
  /** The box already had them when invited: false only for someone new to it. */
  known?: boolean;
};
/** What showed this key to the box: a door admission at `at` (ms), a live connection, or a fresh message (neither). */
export type JoinSign = { at?: number; connected?: boolean };
type Store = Record<string, SentInvite[]>;

/** Bumped with every change of these records, so a view that asks about one is asked again. */
const [revision, setRevision] = createRoot(() => createSignal(0));

const norm = (s: string) => s.trim().toLowerCase();
const isKey = (s: string) => /^[0-9a-f]{64}$/.test(s);

function read(): Store {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Store = {};
    for (const [box, rows] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      out[box] = rows.filter(
        (r): r is SentInvite =>
          !!r && typeof r === 'object' && typeof (r as SentInvite).key === 'string' && isKey((r as SentInvite).key)
          && typeof (r as SentInvite).until === 'number'
          && ((r as SentInvite).name === null || typeof (r as SentInvite).name === 'string')
          && ((r as SentInvite).made === undefined || typeof (r as SentInvite).made === 'number')
          && ((r as SentInvite).present === undefined || typeof (r as SentInvite).present === 'boolean')
          && ((r as SentInvite).known === undefined || typeof (r as SentInvite).known === 'boolean'),
      );
    }
    return out;
  } catch {
    return {};
  }
}

function write(s: Store) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* private mode: the join line is a nicety, the invite still works */
  }
  setRevision((n) => n + 1);
}

/** A short form of a node key for a name: never the whole key. */
export const keyShortName = (id: string): string => norm(id).slice(0, 8);

/** Remember an invite this box made, with the name the owner typed (if any). */
export function rememberInvite(
  box: string, key: string, name: string | null | undefined, until: number,
  at: { made: number; present: boolean; known?: boolean } = { made: Date.now(), present: false },
) {
  const b = norm(box);
  const k = norm(key);
  if (!b || !isKey(k)) return;
  const s = read();
  const cleaned = (name ?? '').trim() || null;
  // Invited again before they ever came: they are still new to this box.
  const known = (s[b] ?? []).some((r) => r.key === k && r.known === false) ? false : at.known;
  const rows = (s[b] ?? []).filter((r) => r.key !== k);
  rows.push({ key: k, name: cleaned, until, made: at.made, present: at.present, ...(known === undefined ? {} : { known }) });
  s[b] = rows.slice(-MAX_PER_BOX);
  write(s);
}

/** True while this box waits for this key to show up. */
export function invitePending(box: string, key: string): boolean {
  return (read()[norm(box)] ?? []).some((r) => r.key === norm(key));
}

/**
 * The first time this box sees a key it invited: forget the invite and return
 * it. Null for anyone else, and for a key already seen. An expired invite is
 * still a join: the person may have accepted in time and only reached us now.
 * A sign from before the invite is not a join and keeps the invite: a door
 * admission older than the invite, or a connection that was already there.
 */
export function takeJoined(box: string, key: string, sign: JoinSign = {}): SentInvite | null {
  const b = norm(box);
  const k = norm(key);
  const s = read();
  const rows = s[b];
  const hit = rows?.find((r) => r.key === k);
  if (!rows || !hit) return null;
  if (sign.connected && hit.present) return null;
  if (sign.at !== undefined && hit.made !== undefined && sign.at < hit.made) return null;
  s[b] = rows.filter((r) => r.key !== k);
  if (s[b].length === 0) delete s[b];
  write(s);
  return hit;
}

/**
 * Name a contact that just came through an invite, and return the name to show.
 * The owner's own name wins and is never overwritten; else `wanted`; else a short
 * form of the key. A name another contact already has is not reused.
 */
export function nameInvitedContact(key: string, wanted?: string | null): string {
  const own = petnameOf(key);
  if (own) return own;
  const typed = (wanted ?? '').trim();
  const name = typed && !petnameTakenByOther(key, typed) ? typed : keyShortName(key);
  setPetname(key, name);
  return petnameOf(key) ?? name;
}

/*
 * Accepted invites, kept until the box is first seen connected to the inviter (or a
 * message comes from them). The box keeps no "last connected" time, so this device's
 * own record is what tells "never reached" from "not connected right now".
 */
const ACCEPTED_KEY = 'bitsov.invites.accepted.v1';

function readAccepted(): Record<string, string[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCEPTED_KEY) ?? 'null') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .filter((row): row is [string, unknown[]] => Array.isArray(row[1]))
      .map(([box, keys]) => [box, keys.filter((k): k is string => typeof k === 'string' && isKey(k))]));
  } catch {
    return {};
  }
}

function writeAccepted(box: string, keys: string[]) {
  try {
    localStorage.setItem(ACCEPTED_KEY, JSON.stringify({ ...readAccepted(), [box]: keys.slice(-MAX_PER_BOX) }));
  } catch {
    /* private mode: a refusal then keeps its ordinary words */
  }
  setRevision((n) => n + 1);
}

/** This box accepted an invite. `known`: it already had the inviter, so nothing is claimed about them. */
export function rememberAccepted(box: string, key: string, at: { known: boolean }) {
  const b = norm(box);
  const k = norm(key);
  if (at.known || !b || !isKey(k)) return;
  writeAccepted(b, [...(readAccepted()[b] ?? []).filter((x) => x !== k), k]);
}

/** The box was seen connected to them, or they wrote or were admitted: on either side of an invite. */
export function markReached(box: string, key: string) {
  const b = norm(box);
  const k = norm(key);
  const keys = readAccepted()[b];
  if (keys?.includes(k)) writeAccepted(b, keys.filter((x) => x !== k));
  // The sent invite itself stays until it is a join (`takeJoined`).
  const s = read();
  if (s[b]?.some((r) => r.key === k && r.known === false)) {
    s[b] = s[b].map((r) => (r.key === k ? { ...r, known: true } : r));
    write(s);
  }
}

/** An invite brought this person, new to the box, and nothing has shown them since. Tracked in a reactive scope. */
export function notReachedSinceInvite(box: string, key: string): boolean {
  revision();
  const b = norm(box);
  const k = norm(key);
  return (readAccepted()[b] ?? []).includes(k) || (read()[b] ?? []).some((r) => r.key === k && r.known === false);
}

export function resetSentInvitesForTests() {
  try {
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(ACCEPTED_KEY);
  } catch {
    /* ignore */
  }
}

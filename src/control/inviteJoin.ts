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
import { t } from '../i18n';
import { petnameOf, petnameShownOf, setPetname } from './petnames';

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


/**
 * Whether the box already had someone, after one more invite. What was settled before stands: a
 * contact stays one, and someone invited again before they ever came is still new, although the
 * first invite put them on the list. Contact itself is never undone: see `REACHED_KEY`.
 */
const knownAfter = (before: boolean | undefined, now: boolean | undefined): boolean | undefined => before ?? now;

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
  const known = knownAfter((s[b] ?? []).find((r) => r.key === k)?.known, at.known);
  const rows = (s[b] ?? []).filter((r) => r.key !== k);
  rows.push({ key: k, name: cleaned, until, made: at.made, present: at.present, ...(known === undefined ? {} : { known }) });
  s[b] = rows.slice(-MAX_PER_BOX);
  write(s);
}

/** Someone this device invited may still answer: they have not shown up, and the invitation has not run out. */
export function anyInviteWaiting(box: string, now: number): boolean {
  revision();
  return (read()[norm(box)] ?? []).some((r) => r.until > now);
}

/** The name typed on an invite this device sent, while the person has not shown up. */
export function sentInviteName(box: string, key: string): string | null {
  return read()[norm(box)]?.find((r) => r.key === norm(key))?.name ?? null;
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
/** A cancelled invite: kept no more, so nobody is waited for and no later sign is a join through it. */
export function forgetInvite(box: string, key: string, untilMs?: number) {
  const b = norm(box);
  const k = norm(key);
  // Only the invite that was cancelled (its end, when given): a newer one for the same person stays.
  if (untilMs !== undefined && read()[b]?.some((r) => r.key === k && r.until !== untilMs)) return;
  // Its open "did the box have them before" question goes too: nothing is decided for a cancelled invite.
  const open = undecided.get(slot(b, k));
  if (open?.how === 'sent' && undecided.delete(slot(b, k))) setRevision((n) => n + 1);
  const s = read();
  if (!s[b]?.some((r) => r.key === k)) return;
  s[b] = s[b].filter((r) => r.key !== k);
  if (s[b].length === 0) delete s[b];
  write(s);
}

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
 * The owner's own name wins and is never overwritten; else `wanted`. A name another
 * contact already has, or one like it, is not used: the contact stays unnamed and is
 * shown as unnamed contacts are, so the thread asks who it is. Never part of the key.
 */
export function nameInvitedContact(key: string, wanted?: string | null): string {
  const typed = (wanted ?? '').trim();
  if (!petnameOf(key) && typed) setPetname(key, typed);
  return petnameShownOf(key) ?? t('contactNew');
}

/*
 * Accepted invites, kept until the box is first seen connected to the inviter (or a
 * message comes from them). The box keeps no "last connected" time, so this device's
 * own record is what tells "never reached" from "not connected right now".
 */
const ACCEPTED_KEY = 'bitsov.invites.accepted.v1';
/** Everyone the box has been seen in contact with. A one-way step: nothing here takes a key out. */
const REACHED_KEY = 'bitsov.invites.reached.v1';
const MAX_REACHED_PER_BOX = 1000;

function readKeys(store: string): Record<string, string[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(store) ?? 'null') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .filter((row): row is [string, unknown[]] => Array.isArray(row[1]))
      .map(([box, keys]) => [box, keys.filter((k): k is string => typeof k === 'string' && isKey(k))]));
  } catch {
    return {};
  }
}

function writeKeys(store: string, box: string, keys: string[], max: number) {
  try {
    localStorage.setItem(store, JSON.stringify({ ...readKeys(store), [box]: keys.slice(-max) }));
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
  writeKeys(ACCEPTED_KEY, b, [...(readKeys(ACCEPTED_KEY)[b] ?? []).filter((x) => x !== k), k], MAX_PER_BOX);
}

/*
 * An act made before the box's contacts were read: whether it already had this person is not
 * known, and that is neither yes nor no. It is decided by the first list asked for after the act
 * (`asked` orders the two). Until then nothing is claimed. In memory: a restart leaves it open.
 */
const undecided = new Map<string, { box: string; key: string; how: 'sent' | 'accepted'; asked: number }>();
const slot = (box: string, key: string) => `${norm(box)}|${norm(key)}`;

export function decideKnownLater(box: string, key: string, how: 'sent' | 'accepted', asked: number) {
  if (!norm(box) || !isKey(norm(key))) return;
  undecided.set(slot(box, key), { box: norm(box), key: norm(key), how, asked });
  setRevision((n) => n + 1);
}

/** Not yet known whether the box had them before. Tracked in a reactive scope. */
export function knownUndecided(box: string, key: string): boolean {
  revision();
  return undecided.has(slot(box, key));
}

/** The contacts list of `box`, asked for at `asked`: settles the acts made before it was asked for. */
export function decideKnownFrom(box: string, list: readonly { node_id: string; connected?: boolean; session?: boolean | null }[], asked: number) {
  let changed = false;
  for (const [id, act] of undecided) {
    if (act.box !== norm(box) || asked < act.asked) continue;
    const listed = list.find((p) => norm(p.node_id) === act.key);
    // Neither connected nor known: the box could not say, so the next list does.
    if (listed && listed.connected !== true && listed.session === null) continue;
    undecided.delete(id);
    changed = true;
    // Both acts put the person on the list themselves (an older box lists someone invited after its
    // next start), so being listed says nothing: only a connection or a session shows contact.
    const known = listed?.connected === true || listed?.session === true;
    if (known) markReached(act.box, act.key);
    else if (act.how === 'accepted') rememberAccepted(act.box, act.key, { known });
    else {
      const s = read();
      if (s[act.box]?.some((r) => r.key === act.key && r.known === undefined)) {
        s[act.box] = s[act.box].map((r) => (r.key === act.key && r.known === undefined ? { ...r, known: false } : r));
        write(s);
      }
    }
  }
  if (changed) setRevision((n) => n + 1);
}

/** The box was seen connected to them, or they wrote or were admitted: on either side of an invite. */
export function markReached(box: string, key: string) {
  if (undecided.delete(slot(box, key))) setRevision((n) => n + 1);
  const b = norm(box);
  const k = norm(key);
  const reached = readKeys(REACHED_KEY)[b] ?? [];
  if (!b || !isKey(k) || reached.includes(k)) return;
  writeKeys(REACHED_KEY, b, [...reached, k], MAX_REACHED_PER_BOX);
}

/** An invite brought this person, new to the box, and nothing has shown them since. Tracked in a reactive scope. */
export function notReachedSinceInvite(box: string, key: string): boolean {
  revision();
  const b = norm(box);
  const k = norm(key);
  if (readKeys(REACHED_KEY)[b]?.includes(k)) return false;
  return (readKeys(ACCEPTED_KEY)[b] ?? []).includes(k) || (read()[b] ?? []).some((r) => r.key === k && r.known === false);
}

export function resetSentInvitesForTests() {
  undecided.clear();
  try {
    localStorage.removeItem(STORE_KEY);
    localStorage.removeItem(ACCEPTED_KEY);
    localStorage.removeItem(REACHED_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * A contact's self-chosen name (the peer's own `label`), shown only as a marked,
 * quoted suggestion: never as the owner's name for them (D7, 15 Dec).
 *
 * - Cleaned: NFKC, control and bidi characters removed, quotes removed, spaces
 *   collapsed, at most 32 characters.
 * - Hidden, with a warning, when it folds (case, width, common look-alike
 *   letters, spacing and punctuation) to a name the owner gave another contact
 *   or to the owner's own box name, so a peer cannot pass as someone known.
 * - The owner's own name for a contact (petname) always wins; "Use this name"
 *   copies the cleaned name into that petname, which the owner can edit.
 */

import { createRoot, createSignal } from 'solid-js';
import { petnameOf, petnamesOfOthers } from './petnames';

export const SELF_NAME_MAX = 32;

// C0/C1 controls, zero-width and direction marks, bidi embeddings/isolates, BOM.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const QUOTES = /[\u0022\u0027\u0060\u00ab\u00bb\u2018-\u201f\u2039\u203a\u300c-\u300f\uff02\uff07]/g;

/** The cleaned self-chosen name, or null when nothing readable is left. */
export function cleanSelfName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.normalize('NFKC').replace(HIDDEN, '').replace(QUOTES, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const chars = [...cleaned];
  return chars.length <= SELF_NAME_MAX ? cleaned : chars.slice(0, SELF_NAME_MAX).join('').trimEnd();
}

// Look-alike letters folded to one Latin form (Cyrillic, Greek), plus digits that read as letters.
const LOOKALIKE: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', ɡ: 'g',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
  '0': 'o', '1': 'l', '3': 'e', '5': 's', '|': 'l', ı: 'i', ł: 'l', ø: 'o',
};

/**
 * The comparison form: two names that fold the same could be mistaken for each other.
 * Hidden characters and quote marks go from BOTH sides: a shown self-chosen name has
 * already lost them, so a name you use that contains one (O'Brien) must lose it too.
 */
export function foldName(name: string): string {
  const plain = name.normalize('NFKC').replace(HIDDEN, '').replace(QUOTES, '');
  const base = plain.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC').toLocaleLowerCase('en');
  return [...base].map((c) => LOOKALIKE[c] ?? c).join('').replace(/[\s._\-·,]+/g, '').replace(/rn/g, 'm').replace(/vv/g, 'w');
}

const state = createRoot(() => {
  // Unchanged values must not notify: every shown contact name reads these.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const [claims, setClaims] = createSignal<Record<string, string>>({}, { equals: same });
  const [own, setOwn] = createSignal<string[]>([], { equals: same });
  return { claims, setClaims, own, setOwn };
});

/** The peers' own labels, by node id (from the node's peer list). */
export function setSelfNames(peers: { node_id: string; label: string | null }[]): void {
  const next: Record<string, string> = {};
  for (const p of peers) if (p.label) next[p.node_id.trim().toLowerCase()] = p.label;
  state.setClaims(next);
}

/** The owner's own names (their box's public name): a peer may never show up as one of these. */
export function setOwnNames(names: (string | null | undefined)[]): void {
  state.setOwn(names.filter((n): n is string => !!n && !!n.trim()));
}

/** The cleaned self-chosen name for this contact, hidden or not. */
export function selfNameOf(nodeId: string, label?: string | null): string | null {
  return cleanSelfName(label !== undefined ? label : state.claims()[nodeId.trim().toLowerCase()]);
}

/** True when the self-chosen name could be mistaken for a name the owner already uses. */
export function selfNameClash(nodeId: string, label?: string | null): boolean {
  const name = selfNameOf(nodeId, label);
  if (!name) return false;
  const want = foldName(name);
  if (!want) return false;
  return petnamesOfOthers(nodeId).some((p) => foldName(p) === want) || state.own().some((o) => foldName(o) === want);
}

/** The self-chosen name to show, or null: none given, the owner named them, or it clashes. */
export function shownSelfName(nodeId: string, label?: string | null): string | null {
  if (petnameOf(nodeId)) return null;
  return selfNameClash(nodeId, label) ? null : selfNameOf(nodeId, label);
}

/** The owner's own names, as set from their public card. */
export const ownNames = (): string[] => state.own();

/** Test reset. */
export function resetSelfNamesForTests(): void {
  state.setClaims({});
  state.setOwn([]);
}

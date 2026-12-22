/**
 * The comparison form of a name: two names that fold the same could be mistaken for each other
 * (case, width, accents, common look-alike letters, spacing and punctuation). Used for every name
 * the owner gives a contact and for the contacts' own names. No imports, so both sides can use it.
 */

// C0/C1 controls, zero-width and direction marks, bidi embeddings/isolates, BOM.
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
export const QUOTES = /[\u0022\u0027\u0060\u00ab\u00bb\u2018-\u201f\u2039\u203a\u300c-\u300f\uff02\uff07]/g;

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


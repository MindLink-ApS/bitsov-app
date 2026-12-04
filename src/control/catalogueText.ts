// Catalogue v0 in plain words. Entries come from other nodes: every field is
// shown as text, never as HTML or an opened link, and a price is display only.
import { t as tr } from '../i18n';
import { amount as fmtAmount } from './format';
import { cleanText } from './porchText';
import type { CatalogueEntry } from './types';

/** Node capability while the owner has the catalogue on. */
export const CATALOGUE_CAPABILITY = 'catalogue_v0';

export type CatalogueEnv = { VITE_CATALOGUE?: string };

/** Build flag: only the exact value "1" shows the catalogue. Off by default. */
export const catalogueFlag = (env: CatalogueEnv = import.meta.env as CatalogueEnv) => env.VITE_CATALOGUE === '1';

/** One line of untrusted text: controls and invisible characters removed, whitespace folded. */
export function oneLine(text: string): string {
  return cleanText(text).replace(/\s+/g, ' ').trim();
}

/** "2 sats per message", "No extra charge …". Rounded up: a shown price is never lower than asked. */
export function priceWords(price: CatalogueEntry['price']): string {
  switch (price.unit) {
    case 'free': return tr('catPriceFree');
    case 'message': return tr('catPricePerMessage', fmtAmount(price.msat, 'up'));
    case 'minute': return tr('catPricePerMinute', fmtAmount(price.msat, 'up'));
    case 'call': return tr('catPricePerCall', fmtAmount(price.msat, 'up'));
    default: return tr('catPriceUnknown');
  }
}

/** "Open source · MIT licence"; a choice reads "MIT or Apache-2.0". */
export function licenceWords(licence: string): string {
  const ids = oneLine(licence).split(' OR ').filter(Boolean);
  return tr('catLicence', ids.join(` ${tr('catOr')} `));
}

/** The source address as plain text without its scheme, for reading, not opening. */
export function sourceText(url: string): string {
  return oneLine(url).replace(/^https:\/\//i, '');
}

/** Who offers it, in words. */
export function sellerWords(entry: Pick<CatalogueEntry, 'own' | 'outside'>): string {
  if (entry.own) return tr('catYours');
  return entry.outside ? tr('catOutside') : tr('catFirstParty');
}

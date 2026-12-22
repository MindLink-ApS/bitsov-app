import { language, type Language } from '../i18n';

/**
 * What the Touch ID dialog says when a contact's spending is approved, built
 * the way the host builds it (src-tauri/src/device.rs `intent_reason`,
 * `contact_key`, and src-tauri/src/format.rs `grouped_amount`). The screen
 * shows it word for word before the press, so the dialog shows nothing new.
 * A test pins this to the host's format string and its test vectors.
 */
const NNBSP = ' ';

/** format.rs `amount`: whole sats when exact, else integer msat. */
function hostAmount(msat: number): string {
  if (msat === 1000) return '1 sat';
  return msat % 1000 === 0 ? `${msat / 1000} sats` : `${msat} msat`;
}

/** format.rs `grouped_amount`: digits grouped by three with a narrow no-break space. */
export function hostGroupedAmount(msat: number): string {
  const [digits, unit] = hostAmount(msat).split(' ');
  return `${digits.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP)} ${unit}`;
}

/** device.rs `contact_key`: the node key as the dialog names it, first 8 and last 8. */
export function hostContactKey(peer: string): string {
  const p = peer.toLowerCase();
  return `node ${p.slice(0, 8)}…${p.slice(-8)}`;
}

/**
 * device.rs `intent_reason_in` for a contact, in the app's language: the host draws the
 * sheet in the language this page tells it (`src/hostLanguage.ts`).
 */
export function sendPromptReason(peer: string, budgetMsat: number, perActMaxMsat: number, lang: Language = language()): string {
  if (lang === 'da') {
    const p = peer.toLowerCase();
    return `godkende at betale op til ${hostGroupedAmount(budgetMsat)} i alt i op til 24 timer, højst ${hostGroupedAmount(perActMaxMsat)} pr. besked, til kontakten ${p.slice(0, 8)}…${p.slice(-8)}`;
  }
  return `approve paying up to ${hostGroupedAmount(budgetMsat)} in total for up to 24 hours, at most ${hostGroupedAmount(perActMaxMsat)} per message, to ${hostContactKey(peer)}`;
}

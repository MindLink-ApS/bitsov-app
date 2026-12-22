import { copy, language, t as tr } from '../i18n';
import { HOST_COPY_DA, nodeTail } from './hostCopy';
/**
 * Soften backend refusal codes so the UI never shows raw snake_case strings
 * as the primary message. Details stay available behind a tap.
 */

export type SoftenedError = {
  /** One plain sentence for the owner. */
  summary: string;
  /** Raw or technical text, shown only when the owner opens Details. */
  detail: string | null;
  /** Money outcomes must never be replaced by a contextual fallback. */
  money?: boolean;
};

/**
 * A money refusal that ends in the node's own (English) text: the host's line, and that text for Details.
 * Null when the whole message is the host's.
 */
export function splitNodeText(message: string): SoftenedError | null {
  const split = nodeTail(message.trim());
  return split && { summary: split.line, detail: split.text, money: true };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let danishLines: { whole: Set<string>; filled: RegExp[] } | undefined;
/** A line the app has in Danish: its own copy, or the host's sentence translated (`HOST_COPY_DA`). */
function knownDanishLine(line: string): boolean {
  if (!danishLines) {
    const all = [...Object.values(copy.da), ...HOST_COPY_DA.map(([, da]) => da)];
    const slot = /\{\d*\}/;
    danishLines = {
      whole: new Set(all.filter((da) => !slot.test(da))),
      // A template needs words of its own (three or more) to say a line is Danish: "{0} og {1}" says nothing.
      filled: all.filter((da) => slot.test(da) && (da.replace(/\{\d*\}/g, '').match(/\p{L}{2,}/gu) ?? []).length >= 3).map((da) => new RegExp(`^${escape(da).replace(/\\\{\d*\\\}/g, '[\\s\\S]+?')}$`)),
    };
  }
  return danishLines.whole.has(line) || danishLines.filled.some((re) => re.test(line));
}
/** Danish as a whole, or sentence by sentence as `hostText` joins the host's lines. */
function knownDanish(message: string): boolean {
  if (knownDanishLine(message)) return true;
  const parts = message.split(/(?<=[.!?])\s+/);
  return parts.length > 1 && parts.every(knownDanishLine);
}

/**
 * Map host/node error text to a calm summary (+ optional detail).
 * `fallback` replaces only the generic summary for technical text; money text is never replaced.
 */
export function softenError(raw: unknown, fallback?: string): SoftenedError {
  const m = String(raw ?? '').trim();
  if (!m) return { summary: tr('caSomethingWentWrong'), detail: null };

  const split = splitNodeText(m);
  if (split) return split;
  // In Danish a host sentence with no translation is never shown as it came: one honest
  // general line, the sentence under Details. English is shown as the host wrote it.
  const untranslated = language() === 'da' && !knownDanish(m);

  // Preserve the entire money warning. In particular, transport/address text
  // inside an unknown or settled outcome must not turn it into a connection error.
  // The same in Danish: the host's refusals arrive translated (`hostCopy`).
  if (/(?:^|[^\p{L}])(?:betalt|betales|betale|betalte|afregnet|afregnes)(?![\p{L}])|(?:^|[^\p{L}])betaling(?:en)? ukendt(?![\p{L}])/iu.test(m)) {
    return { summary: m, detail: null, money: true };
  }
  if (/\b(?:payment|spend)_[a-z_]+\b|\b(?:failed_paid|undelivered_pending|price_cap_exceeded|budget_exceeded|budget_exhausted|ceiling_exhausted|week_exhausted)\b|\b(?:paid|charged|settled)\b|\b(?:payment|spend)(?: status| outcome)? (?:is )?(?:unknown|refused|failed|uncertain)\b/i.test(m)) {
    // About money, the general line claims neither paid nor unpaid.
    if (untranslated) return { summary: tr('caHostUntranslatedMoney'), detail: m, money: true };
    return { summary: m.replace(/\b(payment_refused|spend_unknown|payment_unknown|payment_settled_undelivered)\b/g, code => code.replace(/_/g, ' ')), detail: null, money: true };
  }

  // The proxy wraps this advice in a 503, sometimes with an endpoint prefix.
  // Extract only the countdown, never an arbitrary technical response body.
  const retry = /\b(?:remote_retry_wait|rate_limited)\b.*?waiting (\d+) s\b/i.exec(m);
  if (retry) return { summary: tr('caRemoteConnectionUnavailableWaitingS', retry[1]), detail: m };

  if (
    /introduction_unavailable/i.test(m) ||
    /no[ _]dialable[ _]peer[ _]endpoint/i.test(m) ||
    /advertised_addr/i.test(m)
  ) {
    return {
      summary: tr('caWeCouldNotFindAPublicAddressForYour'),
      detail: m,
    };
  }

  if (/connection[ _]refused|ECONN|network[ _]error|failed to fetch|timed?[ _]out|connection[ _](lost|closed)/i.test(m)) {
    return { summary: tr('caWeCouldNotConnectToYourNode'), detail: m };
  }

  const technical = (text: string) => /[a-z0-9]+_[a-z0-9_]+|\b(?:Error|TypeError):|[{}\n]|(?:https?:|bitsov:)\/\/|(?:^|\s)\/[\w/.-]+|\b[45]\d\d\b|\b[a-f0-9]{16,}\b|\b[\w.-]+:\d{2,5}\b/i.test(text);
  // Known refusals may carry readable advice, but never surface a raw dump.

  const coded = /^([a-z][a-z0-9_]+):\s*(.+)$/is.exec(m);
  if (coded && !untranslated) {
    const [, code, rest] = coded;
    if (/unavailable|not_found|refused|denied|invalid/i.test(code) && !technical(rest)) {
      return { summary: rest.trim() || tr('caThatIsNotAvailableRightNow'), detail: m };
    }
  }

  return technical(m)
    ? { summary: fallback ?? tr('caThatCouldNotBeCompletedOpenDetailsForMore'), detail: m }
    : untranslated ? { summary: fallback ?? tr('caHostUntranslated'), detail: m } : { summary: m, detail: null };
}

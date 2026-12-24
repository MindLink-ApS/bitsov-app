import { language, t as tr } from '../i18n';
import { isAppText, nodeTail } from './hostCopy';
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
  return split && { summary: split.line, detail: split.text, ...(split.money ? { money: true } : {}) };
}

/**
 * Map host/node error text to a calm summary (+ optional detail).
 * `fallback` replaces only the generic summary for technical text; money text is never replaced.
 */
export function softenError(raw: unknown, fallback?: string): SoftenedError {
  const m = String(raw ?? '').trim();
  if (!m) return { summary: tr('caSomethingWentWrong'), detail: null };

  // The order: money first, then whether the line is the host's with no Danish on a Danish
  // screen, and only then the split of a host line from the node's own text after it.
  const split = splitNodeText(m);
  // In Danish a host sentence with no translation is never shown as it came: one honest
  // general line, the sentence under Details. Text the app made or translated carries a
  // mark (`isAppText`) and is shown; only the rest is judged. For a host line that ends in
  // the node's text, the line is what is judged. English is unchanged.
  const untranslated = language() === 'da' && !isAppText(split?.summary ?? m);

  // Preserve the entire money warning. In particular, transport/address text
  // inside an unknown or settled outcome must not turn it into a connection error.
  // The same in Danish: the host's refusals arrive translated (`hostCopy`).
  const money = !!split?.money
    || /(?:^|[^\p{L}])(?:betalt|betales|betale|betalte|afregnet|afregnes)(?![\p{L}])|(?:^|[^\p{L}])betaling(?:en)? ukendt(?![\p{L}])/iu.test(m)
    || /\b(?:payment|spend)_[a-z_]+\b|\b(?:failed_paid|undelivered_pending|price_cap_exceeded|budget_exceeded|budget_exhausted|ceiling_exhausted|week_exhausted|box_day_used|box_week_used)\b|\b(?:paid|charged|settled)\b|\b(?:payment|spend)(?: status| outcome)? (?:is )?(?:unknown|refused|failed|uncertain)\b/i.test(m);
  if (money) {
    // About money, the general line claims neither paid nor unpaid.
    if (untranslated) return { summary: tr('caHostUntranslatedMoney'), detail: m, money: true };
    // The host's line, and the node's own text after it under Details.
    if (split) return split;
    return { summary: m.replace(/\b(payment_refused|spend_unknown|payment_unknown|payment_settled_undelivered)\b/g, code => code.replace(/_/g, ' ')), detail: null, money: true };
  }
  if (split) return untranslated ? { summary: fallback ?? tr('caHostUntranslated'), detail: m } : split;

  // Text the app made or translated (`isAppText`) is shown as it stands: none of the rules
  // below (connection, technical, a context's fallback) is for words the app wrote itself.
  if (isAppText(m)) return { summary: m, detail: null };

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

  // host:port, never a clock: "kl. 10:00" / "at 10:00" is the person's time (the week refusal).
  const technical = (text: string) => /[a-z0-9]+_[a-z0-9_]+|\b(?:Error|TypeError):|[{}\n]|(?:https?:|bitsov:)\/\/|(?:^|\s)\/[\w/.-]+|\b[45]\d\d\b|\b[a-f0-9]{16,}\b|\b(?!\d{1,2}:\d{2}\b)[\w.-]+:\d{2,5}\b/i.test(text);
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

/**
 * Why an action failed: a figure in sats is shown whole, unless it is a host sentence with
 * no Danish on a Danish screen; that one is judged like any other (the money line, the
 * sentence under Details).
 */
export function failedReason(m: string, fallback: string): SoftenedError {
  if (/\d\s*m?sats?\b/i.test(m) && (language() !== 'da' || isAppText(m))) return { summary: m, detail: null };
  return softenError(m, fallback);
}

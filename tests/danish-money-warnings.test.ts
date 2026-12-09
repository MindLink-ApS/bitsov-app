import { afterEach, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { admissionCopy, undeliveredCopy } from '../src/control/state';

afterEach(() => setLanguagePref('en'));
it('preserves both paid-but-undelivered warnings exactly in Danish', () => {
  setLanguagePref('da');
  const retry = undeliveredCopy({ paid_msat: 1500, retry: true });
  expect(retry).toEqual({
    title: 'Betalt ca. 2 sats. Beskeden er ikke kommet frem endnu.',
    body: 'Prøv igen betaler intet uden at spørge dig først. Send den ikke som en ny besked.',
    detail: 'Betalingen er gået igennem, men beskeden er ikke nået frem til modtageren. Prøv igen sender den en gang til uden at betale igen. En første besked kan stadig kræve beskedens pris. BitSov viser dig prisen, før der betales.',
  });
  const stop = undeliveredCopy({ paid_msat: 1000, retry: false });
  expect(stop).toEqual({
    title: 'Betalt 1 sat. Beskeden er ikke kommet frem endnu.',
    body: 'Send den ikke igen. Så kan du komme til at betale to gange.',
    detail: 'Betalingen er gået igennem, men beskeden er ikke nået frem til modtageren. Tjek denne besked, før du sender noget andet.',
  });
  expect(t('caRetryDelivery')).toBe('Prøv igen');
  expect(retry.body.toLowerCase()).not.toMatch(/send igen|send den igen|prøv at sende/);
  for (const part of [retry.body, retry.detail]) expect(part.toLowerCase()).not.toMatch(/costs nothing|koster ikke|nothing more/);
  expect(retry.detail.toLowerCase()).toContain('beskedens pris');
  expect(stop.body.toLowerCase()).toContain('betale to gange');
  expect(stop.body.toLowerCase()).not.toMatch(/prøv igen|prøv levering/);
  for (const c of [retry, stop]) expect(`${c.title} ${c.body} ${c.detail}`.toLowerCase()).not.toContain('ikke sendt');
});
it('preserves quoted versus estimated admission, fee ceilings, and approval in Danish', () => {
  setLanguagePref('da');
  const price = { admission_msat: 1500, message_msat: 2000, max_routing_fee_msat: 500, total_msat: 4000 };
  expect(admissionCopy({ ...price, quoted: true })).toEqual({
    body: 'Kræver højst 4 sats mere: beskedens pris og gebyrer og kun adgang igen, hvis det kræves.',
    detail: 'Deres pris: 1,5 sats for adgang igen, derefter 2 sats for denne besked. Plus højst 0,5 sats i netværksgebyrer (4 sats i alt). Hvis du stadig har adgang, betales kun beskeden og dens gebyr.',
    action: 'Godkend højst 4 sats og prøv igen',
  });
  expect(admissionCopy({ ...price, quoted: false })).toEqual({
    body: 'Kræver op til cirka 4 sats mere: beskedens pris og kun adgang igen, hvis det kræves.',
    detail: 'Denne beskeds 2 sats og cirka 1,5 sats, hvis der kræves adgang igen. Plus højst 0,5 sats i netværksgebyrer (4 sats i alt). Noden afviser før betaling, hvis den faktiske pris er højere.',
    action: 'Godkend højst 4 sats og prøv igen',
  });
});
it('keeps the English money warnings unchanged', () => {
  setLanguagePref('en');
  const retry = undeliveredCopy({ paid_msat: 1000, retry: true });
  expect(retry).toEqual({
    title: 'Paid 1 sat. The message has not arrived yet.',
    body: 'Try again pays nothing without asking you first. Do not send it as a new message.',
    detail: 'The payment went through, but the message has not reached the other person. Try again sends it once more without paying again. A first message may still need its message price. BitSov shows you that price before it pays.',
  });
  const stop = undeliveredCopy({ paid_msat: 1000, retry: false });
  expect(stop).toEqual({
    title: 'Paid 1 sat. The message has not arrived yet.',
    body: 'Do not send it again. That could pay twice.',
    detail: 'The payment went through, but the message has not reached the other person. Check this message before you send anything else.',
  });
  expect(t('caRetryDelivery')).toBe('Try again');
  expect(retry.body.toLowerCase()).not.toContain('send again');
  for (const part of [retry.body, retry.detail]) expect(part.toLowerCase()).not.toMatch(/costs nothing|koster ikke|nothing more/);
  expect(retry.detail.toLowerCase()).toContain('message price');
  expect(stop.body.toLowerCase()).toContain('pay twice');
  for (const c of [retry, stop]) expect(`${c.title} ${c.body} ${c.detail}`.toLowerCase()).not.toContain('not sent');
  expect(admissionCopy({ admission_msat: 1500, message_msat: 2000, max_routing_fee_msat: 500, total_msat: 4000, quoted: true })).toEqual({
    body: 'Needs up to 4 sats more: the message price and fees, plus admission again only if it is due.',
    detail: 'Their price: 1.5 sats to be admitted again, then 2 sats for this message. Plus up to 0.5 sats network fees (4 sats in all). If still admitted, pays only the message and its fee.',
    action: 'Approve up to 4 sats and retry',
  });
  expect(admissionCopy({ admission_msat: 1500, message_msat: 2000, max_routing_fee_msat: 500, total_msat: 4000, quoted: false })).toEqual({
    body: 'Needs up to about 4 sats more: the message price, plus admission again only if it is due.',
    detail: 'This message’s 2 sats, and about 1.5 sats if admission is asked again. Plus up to 0.5 sats network fees (4 sats in all). Node refuses before paying if the real price is higher.',
    action: 'Approve up to 4 sats and retry',
  });
});

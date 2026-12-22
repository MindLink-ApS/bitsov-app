import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { applyDelivery, deliveryFromReceipt, paidRefusedLine } from '../src/control/state';
import { paidLineAfterRefusal } from '../src/control/format';
import { menuSpendNow } from '../src/control/wallet';
import { appDa, appEn } from '../src/appCopy';
import type { WalletOverview } from '../src/control/types';

// Money words must say only what the code proves: a refused message is called paid only when its
// payment is proven, a known paid amount is not called unknown, and the menu figure is the one the
// person can spend, never the box's legacy total.

const A = 'a'.repeat(64);
const EN = 'Paid, but Robin did not accept it. The money does not come back. Do not send it again.';
const DA = 'Betalt, men Robin tog ikke imod den. Pengene kommer ikke tilbage. Send den ikke igen.';

beforeEach(() => { resetContactsForTests(); setPetname(A, 'Robin'); });
afterEach(() => { setLanguagePref('en'); resetContactsForTests(); });

describe('paid, then refused: one plain line, only when the payment is proven', () => {
  it.each([['en', EN], ['da', DA]] as const)('%s: a refusal of a message with a paid receipt says paid, not coming back, do not send again', (locale, line) => {
    setLanguagePref(locale);
    expect(paidRefusedLine({ status: 'rejected', reason: 'their own words' }, 2000, A)).toBe(line);
  });

  it('the box’s own failed_paid state proves it without a receipt amount', () => {
    expect(paidRefusedLine({ status: 'rejected', reason: null, paid: true }, undefined, A)).toBe(EN);
    expect(paidRefusedLine(deliveryFromReceipt({ delivered: false, state: 'failed_paid' }), undefined, A)).toBe(EN);
  });

  it('no proof, no "Paid": no receipt amount, a zero amount, or no named contact', () => {
    expect(paidRefusedLine({ status: 'rejected', reason: 'x' }, undefined, A)).toBeNull();
    expect(paidRefusedLine({ status: 'rejected', reason: 'x' }, 0, A)).toBeNull();
    expect(paidRefusedLine({ status: 'rejected', reason: 'x' }, Number.NaN, A)).toBeNull();
    expect(paidRefusedLine({ status: 'rejected', reason: 'x' }, 2000, null)).toBeNull();
  });

  it('only a refusal gets the line', () => {
    for (const status of ['accepted', 'sent', 'queued', 'delivered'] as const) {
      expect(paidRefusedLine({ status, reason: null, paid: true }, 2000, A)).toBeNull();
    }
    expect(paidRefusedLine(undefined, 2000, A)).toBeNull();
  });

  it('the name is the owner’s own name for the contact, never their self-chosen one', () => {
    resetContactsForTests();
    expect(paidRefusedLine({ status: 'rejected', reason: null, paid: true }, undefined, A)).toBe('Paid, but New contact did not accept it. The money does not come back. Do not send it again.');
  });

  it('"does not come back" lives in one copy key, in both languages', () => {
    expect(appEn.chatMoneyDoesNotComeBack).toBe('The money does not come back.');
    expect(appDa.chatMoneyDoesNotComeBack).toBe('Pengene kommer ikke tilbage.');
    const others = (copy: Record<string, string>, phrase: string) => Object.entries(copy).filter(([k, v]) => k !== 'chatMoneyDoesNotComeBack' && v.includes(phrase));
    expect(others(appEn, 'does not come back')).toEqual([]);
    expect(others(appDa, 'kommer ikke tilbage')).toEqual([]);
  });

  it('the receipt path keeps the proof and no app sentence as a reason', () => {
    expect(deliveryFromReceipt({ delivered: false, state: 'failed_paid' })).toEqual({ status: 'rejected', reason: null, paid: true });
  });

  it('a poll read of failed_paid is proof; a live event alone is not, and never drops earlier proof', () => {
    const event = { type: 'delivery' as const, message_id: 'm1', status: 'rejected', reason: null };
    expect(applyDelivery({}, event, true).m1).toEqual({ status: 'rejected', reason: 'no reason given', paid: true });
    expect(applyDelivery({}, { ...event, reason: 'their words' }).m1).toEqual({ status: 'rejected', reason: 'their words' });
    const proven = { m1: { status: 'rejected' as const, reason: null, paid: true as const } };
    expect(applyDelivery(proven, { ...event, reason: 'their words' }).m1).toEqual({ status: 'rejected', reason: 'their words', paid: true });
    expect(applyDelivery({}, { ...event, status: 'delivered' }, true).m1).toEqual({ status: 'delivered', reason: null });
  });
});

describe('the composer’s paid line after a refused send', () => {
  it('paid, not delivered: the settled amount the host reports, in the receipt’s own words', () => {
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered', undelivered: { paid_msat: 2250 } }))
      .toBe('paid about 3 sats · network fee amount unknown');
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered', undelivered: { paid_msat: 3000 } }))
      .toBe('paid 3 sats · network fee amount unknown');
  });

  it('da: same words as a receipt', () => {
    setLanguagePref('da');
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered', undelivered: { paid_msat: 3000 } }))
      .toBe('betalt 3 sats · netværksgebyrets beløb ukendt');
  });

  it('no reliable amount stays unknown: failed_paid carries none, and a zero or missing figure proves nothing', () => {
    const unknown = 'paid amount unknown · check pending result';
    expect(paidLineAfterRefusal({ code: 'failed_paid' })).toBe(unknown);
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered' })).toBe(unknown);
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered', undelivered: { paid_msat: 0 } })).toBe(unknown);
    expect(paidLineAfterRefusal({ code: 'payment_settled_undelivered', undelivered: { paid_msat: Number.MAX_SAFE_INTEGER + 2 } })).toBe(unknown);
    expect(paidLineAfterRefusal({ code: 'spend_unknown' })).toBe(unknown);
    expect(paidLineAfterRefusal({ code: 'payment_unknown' })).toBe(unknown);
  });

  it('other refusals set no paid line', () => {
    expect(paidLineAfterRefusal({ code: 'price_changed' })).toBeNull();
    expect(paidLineAfterRefusal({ code: 'peer_not_ready' })).toBeNull();
  });
});

describe('the avatar menu’s figure is the Wallet headline’s', () => {
  const W: WalletOverview = { balance_msat: 480_000_000, lightning_outbound_msat: 300_000_000, channels: [] };
  it('the spendable sats, never the legacy total', () => {
    expect(menuSpendNow({ ...W, lightning_spendable_sats: 4210 }, false, false, 'b0'.repeat(32))).toBe(4210);
    expect(menuSpendNow({ ...W, lightning_spendable_sats: 0 }, false, false, 'b0'.repeat(32))).toBe(0);
  });
  it('no number when the source is missing, the box is not ready, or sends are held', () => {
    expect(menuSpendNow(W, false, false, 'b0'.repeat(32))).toBeNull();
    expect(menuSpendNow({ ...W, lightning_spendable_sats: null }, false, false, 'b0'.repeat(32))).toBeNull();
    expect(menuSpendNow(null, false, false, 'b0'.repeat(32))).toBeNull();
    expect(menuSpendNow({ ...W, lightning_spendable_sats: 4210 }, true, false, 'b0'.repeat(32))).toBeNull();
    expect(menuSpendNow({ ...W, lightning_spendable_sats: 4210 }, false, true, 'b0'.repeat(32))).toBeNull();
  });
});

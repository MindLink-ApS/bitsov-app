/**
 * The line in the call confirm when the box can hold a call for fewer minutes
 * than its node's limit: how long the call can last, in plain words, or, with
 * no minute at all, the reason and "Allow longer calls", which opens the
 * existing budget request with the full call's hold. Nothing is paid here.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { callHoldMsat, CallMinutesFitNote } from '../src/control/ringBudget';
import type { CallQuote } from '../src/control/types';

const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 240 * 15_000, minutes_payable: true,
};

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
afterEach(() => {
  setLanguagePref('en');
  dispose?.();
  mount?.remove();
});
function show(minutes: number, ask?: (amount: number | null) => void) {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <CallMinutesFitNote fit={{ minutes, limit: 60 }} name="Robin" quote={QUOTE} limitMinutes={60} ask={ask} />, mount);
  return mount;
}

describe('how long the call can last, before Ring', () => {
  it('says the minutes in plain words', () => {
    const m = show(9);
    expect(m.querySelector('[data-call-minutes-fit]')?.textContent).toBe('This call can last up to 9 minutes. Then it ends by itself, and nothing more is paid.');
    expect(m.querySelector('[data-call-allow-longer]')).toBeNull();
  });

  it('in Danish too', () => {
    setLanguagePref('da');
    expect(show(9).querySelector('[data-call-minutes-fit]')?.textContent).toBe('Dette opkald kan vare op til 9 minutter. Så slutter det af sig selv, og der betales ikke mere.');
  });

  it('with no minute, says why and offers "Allow longer calls", which asks for the full call', () => {
    const asked: (number | null)[] = [];
    const m = show(0, (amount) => asked.push(amount));
    expect(m.querySelector('[data-call-minutes-fit]')).toBeNull();
    expect(m.querySelector('[data-call-minutes-none] p')?.textContent).toBe('There is not enough left of the budget for Robin for even one minute of a call, so you cannot ring now. Nothing is paid.');
    const button = m.querySelector<HTMLButtonElement>('[data-call-allow-longer]')!;
    expect(button.textContent).toBe('Allow longer calls');
    button.click();
    expect(asked).toEqual([callHoldMsat(QUOTE, 60)]);
  });

  it('with no minute, in Danish', () => {
    setLanguagePref('da');
    const m = show(0, () => {});
    expect(m.querySelector('[data-call-minutes-none] p')?.textContent).toBe('Der er ikke nok tilbage af budgettet til Robin til bare ét minuts opkald, så du kan ikke ringe nu. Der betales intet.');
    expect(m.querySelector('[data-call-allow-longer]')?.textContent).toBe('Tillad længere opkald');
  });
});

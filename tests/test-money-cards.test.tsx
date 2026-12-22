/**
 * Every card in a chat that shows an amount carries the test-money mark on a test box, in every
 * state (asked, paid, own request, expired), and none does on mainnet. The check is by what is on
 * screen, not by component name: a card added or moved elsewhere without the mark fails here.
 */
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlCenter } from '../src/control/Shell';
import { resetPaymentRecords } from '../src/control/paymentRecords';
import { sampleBolt11, sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Message, PaymentRecord } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';

const A = 'a'.repeat(64);
const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 14, 0, 0).getTime();
const h = (n: number) => String(n).repeat(64).slice(0, 64);
let mount: HTMLElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  localStorage.clear();
  resetPaymentRecords();
  resetContactsForTests();
  setPetname(A, 'Robin');
  setLanguagePref('en');
});
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.useRealTimers(); setLanguagePref('system'); });

// Asked of the owner: payable, paid, expired. Asked by the owner: open, paid, expired.
const cards: [string, boolean, PaymentRecord['state'], PaymentRecord['direction'], number][] = [
  ['in-open', false, 'none', null, NOW],
  ['in-paid', false, 'settled', 'sent', NOW],
  ['in-expired', false, 'none', null, NOW - 2 * HOUR],
  ['own-open', true, 'open', 'received', NOW],
  ['own-paid', true, 'settled', 'received', NOW],
  ['own-expired', true, 'none', null, NOW - 2 * HOUR],
];

async function chat(network: string) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...(await overview()), network }) as never;
  const book = new Map<string, PaymentRecord>();
  const messages = cards.map(([id, out, state, direction, at], i) => {
    const bolt11 = sampleBolt11(400_000, id, h(i + 1), at);
    book.set(bolt11, { payment_hash: h(i + 1), state, direction, amount_msat: direction ? 400_000 : null, at_ms: state === 'settled' ? NOW - 60_000 : null });
    return { id, kind: 0, sender: out ? SAMPLE_OWN_ID : A, recipient: out ? A : SAMPLE_OWN_ID, timestamp: NOW - 1000 + i, plaintext: bolt11, payment_amount_msat: 1000 } as Message;
  });
  source.messages = async () => messages as never;
  source.paymentRecords = async (list: string[]) => list.map((b) => book.get(b) ?? { payment_hash: h(9), state: 'none', direction: null, amount_msat: null, at_ms: null }) as never;
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
  mount = document.createElement('div');
  document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect(mount.querySelector(`[data-track="peer:${A}"]`)).not.toBeNull());
  mount.querySelector<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
  // A request in another network's money is not payable here, so it shows no card; the owner's own always do.
  const shown = cards.filter(([id, out]) => out || network !== 'mainnet');
  await vi.waitFor(() => expect(shown.every(([id]) => mount.querySelector(`[data-message="${id}"] .request-card`))).toBe(true));
}

/** Every card on screen that shows an amount of sats: request cards and payment artifacts, whatever made them. */
const amountCards = () => [...mount.querySelectorAll<HTMLElement>('.request-card, [data-artifact]')]
  .filter((el) => /\d\s?sats?(?![a-z])/.test(el.textContent ?? ''));

describe('test money on every card with an amount', () => {
  it('a test box: each card, in each state, carries the mark', async () => {
    await chat('regtest');
    await vi.waitFor(() => expect(mount.querySelector('[data-message="own-paid"] [data-own-request-paid]')).not.toBeNull());
    await vi.waitFor(() => expect(mount.querySelector('[data-message="in-paid"] [data-request-paid]')).not.toBeNull());
    const found = amountCards();
    expect(found.length).toBeGreaterThanOrEqual(cards.length);
    const states = cards.map(([id]) => mount.querySelector(`[data-message="${id}"] .request-card`)!.getAttribute('data-request-status') ?? mount.querySelector(`[data-message="${id}"] .request-card`)!.getAttribute('data-own-request-status'));
    expect(states).toEqual(['payable', 'settled', 'expired', 'open', 'paid', 'expired']);
    const unmarked = found.filter((el) => !el.querySelector('[data-test-money]')).map((el) => el.closest('[data-message]')?.getAttribute('data-message') ?? el.className);
    expect(unmarked).toEqual([]);
  });

  it('mainnet: no card says test money', async () => {
    await chat('mainnet');
    expect(amountCards().length).toBeGreaterThanOrEqual(3);
    expect(mount.querySelector('[data-test-money]')).toBeNull();
  });
});

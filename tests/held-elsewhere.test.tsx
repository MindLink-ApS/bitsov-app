import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { PorchPanel } from '../src/control/Porch';
import { RemoveBox } from '../src/control/PhoneYou';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { PaymentReceipt, Peer } from '../src/control/types';
import { resetActivityLog } from '../src/control/wallet';
import { setLanguagePref } from '../src/i18n';

// A payment is refused because another box may have paid the same. The box can be gone: the person can let go
// of that one thing, told what it may cost, and pays again only with a new press.

let dispose: (() => void) | undefined;
let mount: HTMLDivElement;
afterEach(() => { dispose?.(); mount?.remove(); document.querySelectorAll('[data-sheet]').forEach((s) => s.remove()); setLanguagePref('system'); resetActivityLog(); });
const show = (view: () => Element | unknown) => { mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(view as never, mount); };
const find = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const type = (s: string, v: string) => { const i = find<HTMLInputElement>(s)!; i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
const HELD = { code: 'not_dispatched', reason: 'another_box', pending_id: 'rec-7',
  message: 'Another box you used on this device (aaaa...bbbb) may already have paid this. Nothing was sent or paid now. To see how it ended, pair with that box again with a new code from it.' };

async function payRefused(error: object = HELD) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  let held = true;
  const book = source.budgetStatus.bind(source);
  source.budgetStatus = async () => ({ ...(await book()), ceiling_msat: 2_000_000 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.keysend = vi.fn(async (_d: string, msat: number): Promise<PaymentReceipt> => {
    if (held) throw error;
    return { method: 'keysend', status: 'settled', amount_msat: msat, max_routing_fee_msat: 10_000, paid_at_ms: Date.now(), pending_id: 'h1' };
  });
  source.letGoElsewhere = vi.fn(async () => { held = false; });
  show(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />);
  await vi.waitFor(() => expect(find('[data-composer]')).not.toBeNull());
  find('[data-composer-mode="pay"]')!.click();
  [...mount.querySelectorAll<HTMLButtonElement>('[data-composer-panel="pay"] [role="tab"]')][1].click();
  const press = async () => {
    type('[data-pay-amount]', '1250'); type('[data-pay-pubkey]', '02' + '5a'.repeat(32));
    await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(find('[data-pay-confirm]')).not.toBeNull());
    find('[data-pay-confirm]')!.click();
  };
  await press();
  return { source, press };
}

it('says what holds it and what letting go may cost, and pays again only on a new press', async () => {
  const { source, press } = await payRefused();
  await vi.waitFor(() => expect(find('[data-held-elsewhere="rec-7"]')?.textContent).toBe(HELD.message));
  expect(find('[data-sheet]')!.textContent).toContain('It may then be paid twice.');
  find('[data-held-keep]')!.click();
  await vi.waitFor(() => expect(find('[data-sheet]')).toBeNull());
  expect(source.letGoElsewhere).not.toHaveBeenCalled();
  await press();
  await vi.waitFor(() => expect(find('[data-held-let-go]')).not.toBeNull());
  find('[data-held-let-go]')!.click();
  await vi.waitFor(() => expect(find('[data-sheet]')).toBeNull());
  expect(vi.mocked(source.letGoElsewhere).mock.calls).toEqual([['rec-7']]);
  expect(source.keysend).toHaveBeenCalledTimes(2);
  await press();
  await vi.waitFor(() => expect(find('[data-pay-settled]')).not.toBeNull());
  expect(source.keysend).toHaveBeenCalledTimes(3);
});

it('stays open and says so when it cannot be let go of', async () => {
  const { source } = await payRefused();
  source.letGoElsewhere = vi.fn(async () => { throw { code: 'money_busy', message: 'Another payment action is still running. Nothing was changed; try again in a moment.' }; });
  await vi.waitFor(() => expect(find('[data-held-let-go]')).not.toBeNull());
  find('[data-held-let-go]')!.click();
  await vi.waitFor(() => expect(find('[data-sheet]')!.textContent).toContain('still running'));
});

it('asks nothing for any other refusal', async () => {
  const { source } = await payRefused({ code: 'not_dispatched', pending_id: 'rec-7', message: 'Not sent.' });
  await vi.waitFor(() => expect(source.keysend).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(find('[data-sheet]')).toBeNull();
});

it('is said in Danish', async () => {
  setLanguagePref('da');
  await payRefused();
  await vi.waitFor(() => expect(find('[data-held-elsewhere]')?.textContent).toContain('har måske allerede betalt dette'));
  expect(find('[data-held-let-go]')!.textContent).toBe('Slip den');
});

it('a page that is refused gives the same way on', async () => {
  const id = 'a'.repeat(64);
  const refused = vi.fn();
  const quote = { principal_msat: 1000, max_routing_fee_msat: 5000, total_msat: 6000 };
  const source = { porchCards: async () => [], porchQuote: async () => quote, porchRead: async () => { throw HELD; } };
  show(() => <PorchPanel source={source as never} now={Date.now()} nodeReads moneyBlocked={false} spendGate={<span />} nameOf={() => 'Robin'} onRefused={refused}
    peers={[{ node_id: id, addr: '34.90.12.8:9735', label: 'Robin', connected: true, fingerprint: 'aaaaaaaa', porch: true } as Peer]}
    spend={{ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 } as never} />);
  await vi.waitFor(() => expect(find('[data-porch-open-card]')).not.toBeNull());
  find('[data-porch-open-card]')!.click();
  await vi.waitFor(() => expect(find('[data-porch-confirm]')).not.toBeNull());
  find('[data-porch-confirm]')!.click();
  await vi.waitFor(() => expect(refused.mock.calls[0]?.[0]).toMatchObject({ reason: 'another_box', pending_id: 'rec-7' }));
});

it('removing a box says when a payment there is still open', async () => {
  for (const open of [false, true]) {
    show(() => <RemoveBox onRemove={async () => {}} openPayment={open} />);
    find('[data-you-row="remove"]')!.click();
    await vi.waitFor(() => expect(find('[data-remove-box-yes]')).not.toBeNull());
    expect(find('[data-remove-box-open-payment]') !== null).toBe(open);
    dispose?.(); mount.remove();
  }
});

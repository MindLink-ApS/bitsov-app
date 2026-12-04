// Approve today's amount on this Mac with Touch ID (owner-present self grant).
// The host and the node hold every term; these tests drive the renderer with a
// mocked source, so nothing reaches the Keychain or a biometric prompt.
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import type { BudgetView, SelfGrantOffer, SpendView } from '../src/control/types';

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  mount?.remove();
  vi.restoreAllMocks();
  setLanguagePref('en');
});
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const type = (value: string) => {
  const area = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  area.value = value;
  area.dispatchEvent(new Event('input', { bubbles: true }));
};
const OFFER: SelfGrantOffer = { offered: true, available: true, reason: null, budget_msat: 2_500_000, per_call_max_msat: 50_000, cooldown_until_ms: null };
// Words no screen on this path may show.
const FORBIDDEN = /terminal|konsensus|command|BITSOV_|--op|seed|frø/i;

function setup(offer: SelfGrantOffer) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  let approved = false;
  let spend: SpendView = { state: 'locked', granted_op: null, basis: null, open_until_ms: null, pending: null, window_ms: 600000 };
  const base = source.budgetStatus;
  const grant = () => ({ expires_at_ms: Date.now() + 86_400_000, budget_msat: 2_500_000, remaining_msat: 2_500_000, per_call_max_msat: 50_000 });
  source.budgetStatus = async () => ({
    ...await base(),
    autopay: approved
      ? { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 2_500_000 }
      : { state: 'off', basis: null, open_until_ms: null, ceiling_msat: null },
    node_grant: approved ? grant() : null,
  } as BudgetView);
  source.spendStatus = async () => spend;
  // This Mac was enrolled as the box's owner device when it was set up.
  source.deviceKeyStatus = async () => ({ state: 'registered', available: true, key_id: 'key', fingerprint: 'fp', owner_action: null, expires_at_ms: null });
  source.selfGrantOffer = vi.fn(async () => approved ? { ...OFFER, available: false, reason: 'running' as const } : offer);
  source.selfGrantApprove = vi.fn(async () => {
    approved = true;
    spend = { ...spend, state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 86_400_000, granted_op: 'self-op' };
    return spend;
  });
  source.relationApprove = vi.fn(async () => spend);
  source.spendRequest = vi.fn(async () => spend);
  source.budgetApprove = vi.fn(async () => { throw { code: 'node', message: 'unreachable in this test' }; });
  source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 0, peer_stale: false, max_routing_fee_msat: 5000 });
  source.send = vi.fn(async (recipient) => ({ message_id: 'message-a', operation_id: 'op-a', state: 'sent', recipient, is_room: false, delivered: true, amount_msat: 1000, fee_paid_msat: 0, sent_at_ms: Date.now() }));
  source.onLive = async handler => { handler({ type: 'link', state: 'closed', detail: null }); return () => {}; };
  source.liveLink = async () => 'closed';
  return source;
}

async function open(source: ReturnType<typeof sampleSource>) {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  // The box runs on this Mac: not a remote pairing.
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($('[data-composer] textarea')).not.toBeNull());
  await vi.waitFor(() => expect($('[data-budget-stale]')).toBeNull());
}

it.each(['en', 'da'] as const)('the first paid message takes one Send and one Touch ID, nothing at the node (%s)', async (lang) => {
  setLanguagePref(lang);
  const source = setup(OFFER);
  await open(source);
  await vi.waitFor(() => expect(source.selfGrantOffer).toHaveBeenCalled());
  type('hello');
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  expect(mount.textContent).not.toMatch(FORBIDDEN);
  // Decision 1: Send. Decision 2 is the Touch ID dialog the host raises.
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(source.selfGrantApprove).toHaveBeenCalledTimes(1));
  // The renderer names no terms: the host reads them from the node.
  expect(source.selfGrantApprove).toHaveBeenCalledWith(undefined);
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect((source.send as ReturnType<typeof vi.fn>).mock.calls[0][2]).toBe('hello');
  // Never the per-contact envelope, never a request to the node's computer.
  expect(source.relationApprove).not.toHaveBeenCalled();
  expect(source.spendRequest).not.toHaveBeenCalled();
  expect(source.budgetApprove).not.toHaveBeenCalled();
  expect(mount.textContent).not.toMatch(FORBIDDEN);
});

it('a Mac without Touch ID keeps today\'s path and never asks the host to approve', async () => {
  const source = setup({ offered: false, available: false, reason: 'no_touch_id', budget_msat: 0, per_call_max_msat: 0, cooldown_until_ms: null });
  source.deviceKeyStatus = async () => ({ state: 'none', available: false, key_id: null, fingerprint: null, owner_action: null, expires_at_ms: null });
  await open(source);
  await vi.waitFor(() => expect(source.selfGrantOffer).toHaveBeenCalled());
  type('hello');
  $<HTMLButtonElement>('[data-send]')!.click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(source.selfGrantApprove).not.toHaveBeenCalled();
});

it.each(['file', 'text'] as const)('a %s changed while Touch ID is up is not sent without a new press', async (what) => {
  const source = setup(OFFER);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const approve = source.selfGrantApprove as ReturnType<typeof vi.fn>;
  const inner = approve.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
  approve.mockImplementation(async (...args: unknown[]) => { await gate; return inner(...args); });
  source.fileSend = vi.fn(async (recipient, filename) => ({ message_id: 'file-1', recipient, filename, size_bytes: 2, delivered: true, amount_msat: 1000, readmission_msat: 0, fee_paid_msat: 0, total_msat: 1000, max_routing_fee_msat: 5000, sent_at_ms: Date.now() }));
  await open(source);
  await vi.waitFor(() => expect(source.selfGrantOffer).toHaveBeenCalled());
  const pick = (name: string) => {
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], name, { type: 'text/plain' })], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (what === 'file') {
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    pick('first.txt');
  } else {
    type('hello');
  }
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(source.selfGrantApprove).toHaveBeenCalledTimes(1));
  // While the dialog is up, the owner changes what is in the composer.
  if (what === 'file') pick('second.txt'); else type('something else');
  release();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(source.fileSend).not.toHaveBeenCalled();
  expect(source.send).not.toHaveBeenCalled();
});

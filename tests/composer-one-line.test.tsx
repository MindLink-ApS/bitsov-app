import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';

// The price's state is one short line, now in the thread header (behind its ⓘ, with its refresh);
// under the composer only what asks something of the owner stays in sight.
const A = 'a'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s)!;
const line = () => $('[data-send-price]')?.textContent;
const type = (text: string) => {
  const area = $<HTMLTextAreaElement>('[data-composer] textarea');
  area.value = text;
  area.dispatchEvent(new Event('input', { bubbles: true }));
};
const quote = { kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 };
// The host's canonical refusal, as its quote read passes it on.
const OFFLINE = '/messages/first-contact/quote failed (400): Recipient is offline. A first-contact quote needs a connected node.';
function sourceForSend() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => quote;
  source.send = vi.fn(async () => { throw new Error('not sent in these tests'); });
  return source;
}
async function open(source: Source, draft = 'Hi there') {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active={true} ready={true} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  type(draft);
}
/** What a sighted owner reads under the composer: screen-reader-only text left out. */
const visibleUnderComposer = () => {
  const meta = $('[data-composer]').cloneNode(true) as HTMLElement;
  meta.querySelectorAll('.sr-only, textarea, details, [data-send]').forEach((n) => n.remove());
  return meta.textContent ?? '';
};
/** The box's contacts list agrees with the refusal: nobody is connected. */
const everyoneAway = (source: ReturnType<typeof sourceForSend>) => {
  const read = source.peers;
  source.peers = async () => (await read()).map((p) => ({ ...p, connected: false }));
};
const count = (text: string, part: string) => text.split(part).length - 1;
/** The header's line for the price, behind its ⓘ. */
const headLine = () => mount.querySelector('.track-head [data-head-problem]')?.textContent ?? '';

it.each([
  ['en-US', `Quote unavailable: ${OFFLINE}`, 'Robin is offline. Try again when they are online.'],
  ['da-DK', `Quote unavailable: ${OFFLINE}`, 'Robin er offline. Prøv igen, når de er online.'],
  ['en-US', '/messages/first-contact/quote failed (403): Recipient is offline. Message will be queued and sent when they reconnect.', 'Robin is offline. Try again when they are online.'],
])('names an offline contact in one plain line (%s)', async (locale, reason, expected) => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
  const source = sourceForSend();
  everyoneAway(source);
  source.priceQuote = async () => ({ ...quote, send_unavailable: reason });
  await open(source);
  await vi.waitFor(() => expect(line()).toBe(expected));
  const shown = visibleUnderComposer();
  expect(count(shown, expected)).toBe(0);
  expect(headLine()).toBe(expected);
  expect(shown + headLine()).not.toMatch(/\/messages|failed \(|\(400\)|Quote unavailable/);
  expect(mount.querySelectorAll('[data-price-retry]').length).toBe(1);
  // With words typed, nothing can pay: Send becomes "send when they are back", whose one line names them too.
  expect($('[data-send]')).toBeNull();
  expect($('[data-send-when-back]')).not.toBeNull();
  expect(mount.querySelectorAll('[data-send-when-back-line]')).toHaveLength(1);
  expect($('[data-send-when-back-line]').textContent).toContain('Robin');
});

it('says the price cannot be read, never the host text, for any other quote failure', async () => {
  const source = sourceForSend();
  source.priceQuote = async () => ({ ...quote, send_unavailable: 'Quote unavailable: /messages/first-contact/quote failed (502): bad gateway' });
  await open(source);
  await vi.waitFor(() => expect(line()).toBe('The price can’t be read right now.'));
  const shown = visibleUnderComposer();
  expect(shown + headLine()).not.toMatch(/\/messages|failed \(|502|bad gateway/);
  expect(count(shown, 'The price can’t be read right now.')).toBe(0);
  expect(headLine()).toBe('The price can’t be read right now.');
  expect(mount.querySelectorAll('[data-price-retry]').length).toBe(1);
  // The detail stays behind the ⓘ, folded away.
  expect($('[data-composer-info] [data-price-detail]')?.textContent).toContain('bad gateway');
});

it('names an offline contact when their own first-contact quote is refused', async () => {
  const source = sourceForSend();
  const read = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await read(), autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 100000, ceiling_msat: 500000 }, rows: [] });
  everyoneAway(source);
  source.firstContactQuote = async () => { throw OFFLINE; };
  await open(source);
  await vi.waitFor(() => expect(line()).toBe('Robin is offline. Try again when they are online.'));
  const shown = visibleUnderComposer();
  expect(count(shown, 'Robin is offline.')).toBe(0);
  expect(headLine()).toBe('Robin is offline. Try again when they are online.');
  expect(shown + headLine()).not.toMatch(/\/messages|failed \(/);
  expect(mount.querySelectorAll('[data-price-retry]').length).toBe(1);
});

it('folds the composer check away once it finds nothing pending', async () => {
  const source = sourceForSend();
  const budget = await source.budgetStatus();
  source.budgetStatus = async () => ({ ...budget, unsettled_msat: 2000 });
  source.spendReconcile = vi.fn(async () => 'No pending spend.');
  await open(source);
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull());
  $('[data-composer] [data-spend-reconcile]').click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).toBeNull());
  expect($('[data-composer] [data-reconciliation]')).toBeNull();
  expect(visibleUnderComposer()).not.toContain('No payment is waiting');
});

it('keeps the composer check while the node’s unsettled amount changes under it, then folds it', async () => {
  const source = sourceForSend();
  const budget = await source.budgetStatus();
  let unsettled = 2000;
  source.budgetStatus = async () => ({ ...budget, unsettled_msat: unsettled });
  // The first check answers for the app's own record while the node comes to hold a new amount.
  source.spendReconcile = vi.fn(async () => { unsettled = 5000; return 'No pending spend.'; });
  await open(source);
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull());
  $('[data-composer] [data-spend-reconcile]').click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(1));
  // The answer was for the old amount: no "nothing waiting" beside the new one, the check stays.
  await new Promise((r) => setTimeout(r, 50));
  expect(visibleUnderComposer()).not.toContain('No payment is waiting');
  expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull();
  // Asked again with nothing new: now it folds.
  $('[data-composer] [data-spend-reconcile]').click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).toBeNull());
  expect($('[data-composer] [data-reconciliation]')).toBeNull();
});

it('brings the check back, without the old answer, when the amount changes after a fold', async () => {
  const source = sourceForSend();
  const budget = await source.budgetStatus();
  let unsettled = 2000;
  source.budgetStatus = async () => ({ ...budget, unsettled_msat: unsettled });
  source.spendReconcile = vi.fn(async () => 'No pending spend.');
  await open(source);
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull());
  $('[data-composer] [data-spend-reconcile]').click();
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).toBeNull());
  // Settles, then the same amount is pending again: a new activity, not the one checked.
  unsettled = 0;
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).toBeNull(), { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 6000));
  unsettled = 2000;
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull(), { timeout: 15000 });
  expect(visibleUnderComposer()).not.toContain('No payment is waiting');
  expect($('[data-composer] [data-reconciliation]')).toBeNull();
}, 30000);

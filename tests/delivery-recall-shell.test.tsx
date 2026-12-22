import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import type { LiveEvent, OpView } from '../src/control/types';

// UX-RT 498 in the real chat: the app starts again with nothing in memory; opening the chat
// asks the box, and the old own bubbles get their mark from its answer.
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); });
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const PEER = 'a'.repeat(64);

it('after a restart, opening the chat puts ✓ and "refused after payment" back from the box', async () => {
  setLanguagePref('da');
  const base = sampleSource();
  const own = (await base.messages(PEER)).filter((m) => m.sender === SAMPLE_OWN_ID).map((m) => m.id);
  expect(own.length).toBe(2);
  const [older, newer] = own;
  const ops: OpView[] = own.map((id, i) => ({ op_id: `00000000-0000-4000-8000-00000000000${i}`, kind: 'message', peer: PEER, call_id: null, state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: id }));
  const read = vi.fn(async (_op: string, id: string): Promise<LiveEvent | null> =>
    ({ type: 'delivery', message_id: id, status: id === newer ? 'delivered' : 'rejected', reason: null } as LiveEvent));
  const opList = vi.fn(async (peer?: string) => ({ operations: ops.filter((o) => !peer || o.peer === peer), skipped: 0, has_more: false }));
  const source = { ...base, messageDelivery: read, opList };
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  document.querySelector<HTMLElement>(`[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  expect(document.querySelector(`[data-message="${newer}"] [data-delivery="delivered"]`)?.getAttribute('aria-label')).toBe('Leveret');
  expect(document.querySelector(`[data-message="${older}"] [data-delivery="rejected"]`)).not.toBeNull();
  // Read only, the newest first, one each.
  expect(read.mock.calls.map((c) => c[1])).toEqual([newer, older]);
});

it('a box that answers nothing leaves the bubble with only its time: no mark is guessed', async () => {
  const base = sampleSource();
  const own = (await base.messages(PEER)).filter((m) => m.sender === SAMPLE_OWN_ID).map((m) => m.id);
  const read = vi.fn(async () => { throw 'operation not found'; });
  const opList = vi.fn(async () => ({ operations: own.map((id, i): OpView => ({ op_id: `00000000-0000-4000-8000-00000000000${i}`, kind: 'message', peer: PEER, call_id: null, state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: id })), skipped: 0, has_more: false }));
  dispose = render(() => <ControlCenter source={{ ...base, messageDelivery: read, opList }} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  document.querySelector<HTMLElement>(`[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  expect(read).toHaveBeenCalled();
  for (const id of own) expect(document.querySelector(`[data-message="${id}"] [data-delivery]`)).toBeNull();
});

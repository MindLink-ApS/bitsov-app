// Work that goes on after a wait belongs to the box it was begun on: when the page has moved to another
// box meanwhile (in the same shell, never built again), nothing more of it is sent through that one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import type { Source } from '../src/control/source';

const A = 'a'.repeat(64);
const OTHER_BOX = 'e'.repeat(64);
const chat = `peer:${A}`;
let dispose: (() => void) | undefined;
let mount: HTMLElement;
beforeEach(() => { localStorage.clear(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const later = () => new Promise((r) => setTimeout(r, 40));
const go = async (key: string) => {
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)).not.toBeNull());
  $(`[data-track="${key}"]`)!.click();
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)?.getAttribute('aria-current')).toBe('true'));
};
function setup(tune: (source: Source) => void) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => ({ kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 });
  source.messages = async () => [];
  source.opList = async () => ({ operations: [], skipped: 0, has_more: false });
  tune(source);
  const [own, setOwn] = createSignal<string | null>(SAMPLE_OWN_ID);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={own()} firstRun={<span />} />, mount);
  return { source, setOwn };
}

it('what the page spends is meant for the box it shows at that press', async () => {
  const meant: (string | null)[] = [];
  const s = setup((source) => {
    source.send = vi.fn(async () => { throw { code: 'spend_refused', message: 'x' }; }) as never;
    source.forBox = (box) => ({ ...source, send: (...args) => { meant.push(box); return source.send(...args); } });
  });
  const press = async (text: string) => {
    const area = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    area.value = text; area.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect($('[data-send-price]')?.textContent).toMatch(/^up to/));
    $('[data-send]')!.click();
  };
  await go(chat);
  await press('one');
  await vi.waitFor(() => expect(meant).toEqual([SAMPLE_OWN_ID]));
  s.setOwn(OTHER_BOX);
  await go(chat);
  await press('two');
  await vi.waitFor(() => expect(meant).toEqual([SAMPLE_OWN_ID, OTHER_BOX]));
});

it('Deliver again, still waiting for its approval at the switch, is not sent through the other box', async () => {
  let status!: (v: unknown) => void;
  const retries: unknown[] = [];
  const s = setup((source) => {
    source.send = vi.fn(async () => { throw { code: 'payment_settled_undelivered', message: 'x', operation_id: 'op-u', pending_id: 'p-u',
      undelivered: { paid_msat: 2250, retry: true, requoted: false, amount_msat: 2250, fee_paid_msat: 0 } }; }) as never;
    source.retry = (async (...args: unknown[]) => { retries.push(args); throw { code: 'retry_needs_admission', message: 'needs', admission: { total_msat: 5000, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 3000, expires_at: Math.floor(Date.now() / 1000) + 600 } }; }) as never;
    source.firstContactRequest = async () => ({ id: 'own-1', request: {}, owner_command: 'x', ready: false, expires_at_ms: Date.now() + 60000 }) as never;
    source.firstContactStatus = (() => new Promise((resolve) => { status = resolve; })) as never;
    source.firstContactCancel = async () => {};
  });
  await go(chat);
  const area = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  area.value = 'paid once'; area.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect($('[data-send-price]')?.textContent).toMatch(/^up to/));
  $('[data-send]')!.click();
  const pressed = async (button: string) => {
    await vi.waitFor(() => expect($<HTMLButtonElement>(button)?.disabled).toBe(false));
    $(button)!.click();
  };
  await pressed('[data-retry-delivery]');
  await vi.waitFor(() => expect(retries).toHaveLength(1));
  await pressed('[data-retry-approve]');
  await later();
  await pressed('[data-retry-approve]');
  await vi.waitFor(() => expect(status).toBeTypeOf('function'));
  s.setOwn(OTHER_BOX);
  status({ ready: true, id: 'own-1', expires_at_ms: Date.now() + 60000 });
  await later();
  expect(retries).toHaveLength(1);
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { markVerified, petnameOf, replaceContactKey, resetContactsForTests, setPetname } from '../src/control/petnames';
import type { Source } from '../src/control/source';
import { leftToUse, type GrantInput } from '../src/control/sendPath';
import { sendPrecheck } from '../src/control/sendPrecheck';
import { setLanguagePref } from '../src/i18n';

let dispose: (() => void) | undefined;
const PEER = SAMPLE_PEERS[0].node_id;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); resetContactsForTests(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const QUOTE = { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 3, peer_stale: false, max_routing_fee_msat: 5000 };
async function mount({ phone = true, change = (_: Source) => {}, hostedBy = 'Karen’s box' as string | null } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(phone ? 'iPhone' : 'Macintosh');
  if (phone) vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.priceQuote = vi.fn(async () => QUOTE);
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  change(source);
  const [live, setLive] = createSignal(true);
  const retry = vi.fn(async () => {});
  dispose = render(() => <ControlCenter source={source} active ready live={live()} phone={phone} remote={phone} localApproval spendScoped hostedBy={hostedBy} error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={retry} />, document.body);
  await settle();
  return { source, setLive, retry };
}
const chat = async () => { $(`[data-phone-list] [data-track="peer:${PEER}"]`)!.click(); await settle(); };
const write = async (text: string) => { const box = $<HTMLTextAreaElement>('[data-composer] textarea')!; box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };
const open = async (...rows: string[]) => { $('[data-phone-tab="you"]')!.click(); await settle(); for (const row of rows) { $(`[data-you-row="${row}"]`)!.click(); await settle(); } };

it('a chat’s bar holds the person and the call, and nothing of prices, presence or settings', async () => {
  await mount(); await chat();
  const bar = $('.track-head')!;
  expect(bar.querySelector('h1')?.textContent).toBe('Robin');
  expect(bar.querySelector('[data-call="audio"]')).not.toBeNull();
  expect(bar.querySelector('.context-toggle, [data-head-chip], [data-head-status], [data-head-refresh], [data-composer-info]')).toBeNull();
  // Nor does any of it stand somewhere else in the chat.
  expect($('section.track [data-head-chip], section.track [data-head-status]')).toBeNull();
  expect(bar.textContent).not.toMatch(/sat|online|offline/i);
});

it('the computer’s bar keeps its price, its status and its settings', async () => {
  await mount({ phone: false });
  await vi.waitFor(() => expect($('.track-head [data-head-chip]')).not.toBeNull());
  expect($('.track-head [data-head-status]')).not.toBeNull();
  expect($('.track-head .context-toggle')).not.toBeNull();
});

it('says under the name that the box is away, with Retry behind it, and never that the person is there', async () => {
  vi.useFakeTimers();
  const { setLive, retry } = await mount(); await chat();
  setLive(false); await vi.advanceTimersByTimeAsync(1000);
  expect($('.track-head [data-phone-link-state]')?.textContent).toBe('Connecting to your box…');
  await vi.advanceTimersByTimeAsync(30_000);
  $('.track-head [data-phone-link]')!.click(); await settle();
  $('[data-sheet] [data-offline-retry]')!.click(); await settle();
  expect(retry).toHaveBeenCalledOnce();
  setLive(true); await settle();
  expect($('.track-head [data-phone-link-state]')?.textContent).toBe('');
});

it('a key that changed is still said in the bar', async () => {
  await mount();
  markVerified(PEER); replaceContactKey(PEER, PEER);
  const old = 'e'.repeat(64);
  resetContactsForTests(); markVerified(old); replaceContactKey(old, PEER);
  await settle(); await chat();
  expect($('.track-head [data-contact-pill="key-changed"]')).not.toBeNull();
});

it('writes a name the person chose with ~, and speaks it in words', async () => {
  await mount(); resetContactsForTests(); await settle(); await chat();
  expect($('.track-head h1')?.textContent).toBe('~Robin');
  expect($('.track-head [data-contact-open]')?.getAttribute('aria-label')).toContain('Robin, named by themselves');
  // The words stand in the chat, where the name can be taken over.
  expect($('[data-claimed-name]')?.textContent).toContain('Robin');
});

it('shows what the ceiling over Send is made of, and the parts add up to it', async () => {
  await mount(); await chat(); await write('hello');
  await vi.waitFor(() => expect($('[data-press-cost]')).not.toBeNull());
  const cap = Number($('[data-press-cost]')!.dataset.pressCost);
  $('[data-press-cost]')!.click(); await settle();
  const sats = (fact: string) => Number(/[\d.]+/.exec($(`[data-sheet] [data-fact="${fact}"] dd`)?.textContent ?? '0')![0]);
  expect(sats('cap') * 1000).toBe(cap);
  expect(sats('door') + sats('message') + sats('fee')).toBe(sats('cap'));
});

it('a price that cannot be read is said at the field, with a press that reads it again', async () => {
  let fails = true;
  const { source } = await mount({ change: (s) => { s.priceQuote = vi.fn(async () => { if (fails) throw new Error('GET /price failed (500): internal'); return QUOTE; }); } });
  await chat(); await write('hello');
  const reason = () => $('[data-composer] [data-send-disabled-reason]')!;
  await vi.waitFor(() => expect($('[data-composer] [data-price-retry]')).not.toBeNull());
  expect(reason().classList.contains('sr-only')).toBe(false);
  expect(reason().textContent).toBe('The price can’t be read right now.');
  expect($('[data-composer] [data-price-retry]')!.textContent).toBe('Try again');
  expect($('[data-press-cost]')).toBeNull();
  const reads = vi.mocked(source.priceQuote).mock.calls.length;
  fails = false; $('[data-composer] [data-price-retry]')!.click();
  await vi.waitFor(() => expect($('[data-press-cost]')).not.toBeNull());
  expect(vi.mocked(source.priceQuote).mock.calls.length).toBeGreaterThan(reads);
  expect($('[data-composer] [data-price-retry]')).toBeNull();
});

it('a call that was not closed is the first thing in Chats, and stands there only', async () => {
  await mount({ change: (s) => { s.opList = async () => ({ operations: [], skipped: 0, has_more: false, unresolved_calls: [{ index_id: 'c'.repeat(64), acknowledged: false, hangup_cap_msat: 5000 }] }); } });
  expect(document.querySelectorAll('[data-call-repairs]')).toHaveLength(1);
  expect($('[data-phone-list] > [data-call-repairs]')).not.toBeNull();
  expect($('[data-phone-list] > [data-call-repairs]')!.compareDocumentPosition($('[data-phone-chats]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('Your box: its name and state, the devices, and two ways on', async () => {
  await mount({ change: (s) => { s.pairedDevices = async () => [{ name: 'iPhone', added_at: 1, this_device: true }, { name: 'Karen’s Mac', added_at: 2, this_device: false }, { name: ' ', added_at: 3, this_device: false }]; } });
  await open('box');
  await vi.waitFor(() => expect($('[data-box-row="this-device"]')).not.toBeNull());
  expect([...document.querySelectorAll('[data-settings] .phone-row')].map((r) => r.querySelector('.phone-row-words')!.textContent)).toEqual(
    ['Karen’s boxAnswers', 'This phone', 'Karen’s Mac', 'No name', 'Add a device', 'Change to another box', 'Technical details']);
  // Nothing of a computer, and none of the box's readings, on this page.
  expect($('[data-settings]')!.textContent).not.toMatch(/Mac instead|node|Lightning|STUN/i);
  expect($('[data-use-local]')).toBeNull();
});

it('Your box: says it when the devices could not be read, and Retry when the box is silent', async () => {
  vi.useFakeTimers();
  const { setLive, retry } = await mount({ hostedBy: null, change: (s) => { s.pairedDevices = async () => { throw new Error('x'); }; s.deviceKeys = async () => { throw new Error('x'); }; } });
  await open('box'); await vi.advanceTimersByTimeAsync(100);
  expect($('[data-device-read-error]')).not.toBeNull();
  expect($('[data-box-row="box"]')?.textContent).toBe('Your boxAnswers');
  setLive(false); await vi.advanceTimersByTimeAsync(31_500);
  expect($('[data-you-row="silent"]')?.textContent).toBe('Your boxNot answering');
  $('[data-you-row="silent"]')!.click(); await settle();
  $('[data-sheet] [data-offline-retry]')!.click(); await settle();
  expect(retry).toHaveBeenCalledOnce();
});

it('the box’s readings are behind Technical details, and its own ways back lead there', async () => {
  await mount(); await open('box', 'technical');
  await vi.waitFor(() => expect($('[data-panel="node"]')).not.toBeNull());
  expect($('[data-use-local]')).toBeNull();
  $('[data-you-row="body"]')!.click(); await settle();
  const title = () => $('.phone-bar h1')?.textContent;
  expect(title()).toBe('Status');
  for (const up of ['Technical details', 'Your box']) { $('[data-ios-back="settings-page"]')!.click(); await settle(); expect(title()).toBe(up); }
  $('[data-you-row="change"]')!.click(); await settle();
  expect($('[data-pair-another-open]')).not.toBeNull();
});

const HOUR = 3_600_000;
const room = (budget: Record<string, unknown> = {}, grant: Record<string, unknown> = {}): GrantInput => ({
  target: PEER, room: false, costMsat: 1000, nowMs: 0, budgetStale: false, spendPending: false, noEnvelopeFor: null, readmit: false, message: true,
  budget: { paused: false, waiting_for_owner: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, preset: 'x', presets: [], ceiling_msat: 900_000, spent_msat: 0, unsettled_msat: 0,
    rows: [{ target: PEER, room: false, limit_msat: 800_000, spent_msat: 0 }], window_ms: 1, max_daily_msat: 1, box_budget: { daily_msat: 1, day_left_msat: 700_000, weekly_msat: 1, week_left_msat: 600_000 },
    node_grant: { expires_at_ms: HOUR, budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 400_000, message_per_payment_max_msat: 400_000, ...grant }, ...budget } as never,
});

it('what is left is the smallest of the approval, the app and the money', () => {
  expect(leftToUse(room(), 10_000)).toBe(500_000);
  expect(leftToUse(room({ ceiling_msat: 450_000 }), 10_000)).toBe(450_000);
  expect(leftToUse(room({ rows: [{ target: PEER, room: false, limit_msat: 90_000, spent_msat: 2000 }] }), 10_000)).toBe(88_000);
  expect(leftToUse(room({ week_msat: 100_000, week_accounted_msat: 95_000 }), 10_000)).toBe(5000);
  expect(leftToUse(room(), 40)).toBe(40_000);
});

it('follows the rule of the check before a payment: what a live approval holds is already set aside in the box’s day and week', () => {
  // The box's own day and week leave that out, so they are what is left BESIDE the approval, never a limit on it.
  const day = room({ box_budget: { daily_msat: 1, day_left_msat: 0, weekly_msat: 1, week_left_msat: 0 } });
  expect(leftToUse(day, 10_000)).toBe(500_000);
  const input = (allInMsat: number) => ({ ready: true, cooldown: false, allInMsat, spendableSats: 10_000, budget: day.budget, target: PEER, nowMs: 0, invoiceOk: true });
  expect(sendPrecheck(input(400_000) as never)).toBeNull();
  // A box that has no weekly budget says nothing of a day: the approval is what it allows.
  expect(leftToUse(room({ box_budget: undefined }), 10_000)).toBe(500_000);
});

it('too little is said, not hidden: what is left is the same whether this send fits in it or not', () => {
  const little = room({}, { remaining_msat: 3000 });
  expect(leftToUse({ ...little, costMsat: 1000 }, 10_000)).toBe(3000);
  expect(leftToUse({ ...little, costMsat: 7000 }, 10_000)).toBe(3000);
  expect(leftToUse({ ...room({}, { remaining_msat: 0 }), costMsat: 7000 }, 10_000)).toBe(0);
  // Above what one payment may be, the approval still has what it has.
  expect(leftToUse({ ...room(), costMsat: 450_000 }, 10_000)).toBe(500_000);
});

it('says nothing of what is left while one of them is not known', () => {
  expect(leftToUse(room({ node_grant: null }), 10_000)).toBeNull();
  expect(leftToUse(room({ week_msat: 100_000 }), 10_000)).toBeNull();
  expect(leftToUse(room({ paused: true }), 10_000)).toBeNull();
  expect(leftToUse({ ...room(), budget: null }, 10_000)).toBeNull();
  expect(leftToUse({ ...room(), budgetStale: true }, 10_000)).toBeNull();
  expect(leftToUse({ ...room(), room: true }, 10_000)).toBeNull();
  for (const money of [null, undefined, 'connecting']) expect(leftToUse(room(), money)).toBeNull();
});

it('someone without a name of yours: who they say they are, and one press that keeps it', async () => {
  await mount(); resetContactsForTests(); await settle(); await chat();
  const intro = $('[data-add-name]')!;
  expect(intro.querySelector('p')!.textContent).toBe('~Robin chose their own name.');
  expect([...intro.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Save name']);
  expect(petnameOf(PEER)).toBeNull();
  intro.querySelector('button')!.click(); await settle();
  expect(petnameOf(PEER)).toBe('Robin');
  expect($('[data-add-name]')).toBeNull();
  expect($('.track-head h1')!.textContent).toBe('Robin');
});

it('a name someone else already has is not kept by a press', async () => {
  await mount(); resetContactsForTests(); setPetname('d'.repeat(64), 'Robin'); await settle(); await chat();
  expect($('[data-claimed-clash]')).not.toBeNull();
  expect($('[data-use-claimed]')).toBeNull();
  $('[data-add-name] button')!.click(); await settle();
  expect(petnameOf(PEER)).toBeNull();
});

it('removes the connection only after a question that says where the money is', async () => {
  let fails = true;
  const forget = vi.fn(async () => { if (fails) throw 'could not'; });
  await mount({ change: (s) => { s.remoteAccessForget = forget; } }); await open('box', 'technical');
  const rows = [...document.querySelectorAll<HTMLElement>('[data-settings] .phone-row')];
  expect(rows[rows.length - 1].dataset.youRow).toBe('remove');
  rows[rows.length - 1].click(); await settle();
  expect($('[data-sheet]')!.textContent).toContain('your money stay on the box');
  $('[data-remove-box-keep]')!.click(); await settle();
  expect($('[data-sheet]')).toBeNull();
  expect(forget).not.toHaveBeenCalled();
  $('[data-you-row="remove"]')!.click(); await settle();
  $('[data-remove-box-yes]')!.click(); await settle();
  // A removal that failed is not called done.
  expect($('[data-remove-box-done]')).toBeNull();
  expect($('[data-remove-box-yes]')).not.toBeNull();
  fails = false; $('[data-remove-box-yes]')!.click(); await settle();
  expect(forget).toHaveBeenCalledTimes(2);
  // It says which box, so that only what is kept of that one goes, and that the person was asked.
  expect(forget).toHaveBeenLastCalledWith(true, SAMPLE_OWN_ID);
  expect($('[data-sheet]')).toBeNull();
  expect($('[data-remove-box-done]')?.textContent).toContain('Your money is still on your box');
  expect($('[data-you-row="remove"]')).toBeNull();
});

it('while the box is on its way back the bar speaks of the box, never of the person', async () => {
  for (const [lang, words] of [['en', 'Connecting to your box…'], ['da', 'Forbinder til din boks…']] as const) {
    setLanguagePref(lang);
    const { setLive } = await mount(); await chat();
    setLive(false); await settle();
    expect($('.track-head [data-phone-link-state]')?.textContent).toBe(words);
    dispose?.(); dispose = undefined; document.body.innerHTML = '';
  }
});

it('says how little is left in the sheet itself, where the send does not fit', async () => {
  await mount({ change: (s) => {
    const read = s.budgetStatus, wallet = s.wallet;
    s.wallet = async () => ({ ...await wallet(), lightning_spendable_sats: 12_345 });
    s.budgetStatus = async () => ({ ...await read(), ceiling_msat: 5_000_000, spent_msat: 0, unsettled_msat: 0, rows: [{ target: PEER, room: false, limit_msat: 900_000, spent_msat: 0 }],
      node_grant: { expires_at_ms: Date.now() + HOUR, budget_msat: 500_000, remaining_msat: 3000, per_call_max_msat: 400_000, message_per_payment_max_msat: 400_000 } }) as never;
  } });
  await chat(); await write('hello');
  await vi.waitFor(() => expect($('[data-press-cost]')).not.toBeNull());
  expect(Number($('[data-press-cost]')!.dataset.pressCost)).toBeGreaterThan(3000);
  $('[data-press-cost]')!.click(); await settle();
  expect($('[data-facts-note]')?.textContent).toBe('You have 3 sats left to use.');
});

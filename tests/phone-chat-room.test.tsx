import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { reloadCostsForTests, rememberCost } from '../src/control/messageCosts';
import { resetContactsForTests } from '../src/control/petnames';
import type { Message } from '../src/control/types';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';
import { setShowLegacyRoomsUi } from '../src/control/Shell';

let dispose: (() => void) | undefined;
const PEER = SAMPLE_PEERS[0].node_id;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); reloadCostsForTests(); resetContactsForTests(); setLanguagePref('en'); });
afterEach(() => { setShowLegacyRoomsUi(false); dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const at = (minutes: number) => new Date().setHours(8, minutes, 0, 0);
const message = (id: string, own: boolean, minutes: number, more: Partial<Message> = {}): Message => ({ id, kind: 0, sender: own ? SAMPLE_OWN_ID : PEER, recipient: own ? PEER : SAMPLE_OWN_ID,
  timestamp: at(minutes), plaintext: `text ${id}`, payment_amount_msat: 1000, ...more });
const paid = (id: string, amount: number, fee: number) => rememberCost(SAMPLE_OWN_ID, id, { amount_msat: amount, fee_paid_msat: fee });
async function chat(messages: Message[], { phone = true, change = (_: Source) => {} } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(phone ? 'iPhone' : 'Macintosh');
  if (phone) vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.messages = async (peer) => (peer.toLowerCase() === PEER ? structuredClone(messages) : []);
  change(source);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  if (phone) { $(`[data-phone-list] [data-track="peer:${PEER}"]`)!.click(); await settle(); }
  await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
  return source;
}
const open = (s: Source) => { s.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }); };
const bubble = (id: string) => $(`[data-message="${id}"] .bubble`)!;
const time = (id: string) => $<HTMLButtonElement>(`[data-message="${id}"] [data-message-facts]`)!;
const facts = () => Object.fromEntries([...document.querySelectorAll('[data-sheet] [data-fact]')].map((f) => [f.getAttribute('data-fact'), f.querySelector('dd')!.textContent!.replace(/\s/g, ' ')]));
const write = async (text: string) => { const box = $<HTMLTextAreaElement>('[data-composer] textarea')!; box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };

it('puts the time in the bubble, with what an own message cost beside it only when all of it is known', async () => {
  paid('known', 1000, 1000);
  await chat([message('theirs', false, 1), message('known', true, 2), message('unknown', true, 3)]);
  expect(bubble('known').contains(time('known'))).toBe(true);
  expect(time('known').textContent!.replace(/\s/g, ' ')).toMatch(/^2 sats · 08:02/);
  // The box's history has the price but not the fee: nothing is shown as what was paid.
  expect(time('unknown').textContent).toMatch(/^08:03/);
  expect(time('theirs').textContent).toMatch(/^08:01/);
  // The lightning mark and the price line under the bubble are gone from the phone.
  expect(document.querySelector('.stream .bolt, .stream [data-message-cost]')).toBeNull();
});

it('tells the rest when the bubble is pressed, and never more than is known', async () => {
  paid('known', 1000, 500);
  await chat([message('theirs', false, 1), message('known', true, 2), message('unknown', true, 3), message('none', true, 4, { payment_amount_msat: null })]);
  const shut = async () => { $('[data-sheet-close]')!.click(); await settle(); };
  bubble('known').click(); await settle();
  expect($('[data-sheet] h2')?.textContent).toBe('Your message');
  expect(facts().sent).toBe('08:02');
  expect(facts().paid).toBe('about 2 satsexactly 1.5 sats');
  await shut(); time('unknown').click(); await settle();
  expect(facts()).toEqual({ sent: '08:03', paid: '1 sat plus fee' });
  await shut(); time('none').click(); await settle();
  expect(facts()).toEqual({ sent: '08:04' });
  await shut(); bubble('theirs').click(); await settle();
  expect($('[data-sheet] h2')?.textContent).toBe('Message from Robin');
  expect(facts()).toEqual({ sent: '08:01', got: '1 sat' });
});

it('writes a name the person chose with ~ over their message', async () => {
  await chat([message('theirs', false, 1)]);
  resetContactsForTests(); await settle();
  bubble('theirs').click(); await settle();
  expect($('[data-sheet] h2')?.textContent).toBe('Message from ~Robin');
});

it('keeps the computer’s chat as it was', async () => {
  paid('known', 1000, 1000);
  await chat([message('known', true, 2)], { phone: false });
  await vi.waitFor(() => expect($('[data-message="known"]')).not.toBeNull());
  expect($('[data-message="known"] [data-message-cost]')).not.toBeNull();
  expect($('[data-message-facts], [data-press-cost], .send-btn.arrow')).toBeNull();
  expect($('[data-composer] [data-send]')?.textContent).toContain('Send');
});

it('joins what one person writes in a row, and parts it at the other person', async () => {
  await chat([message('a', false, 1), message('b', false, 2), message('c', true, 3)]);
  const row = (id: string) => { const c = $(`[data-message="${id}"]`)!.closest('.row-holder')!.classList; return [c.contains('goes-on'), c.contains('followed')]; };
  expect([row('a'), row('b'), row('c')]).toEqual([[false, true], [true, false], [false, false]]);
  expect($('.stream .row-holder .day')?.textContent).toBe('Today');
});

it('says over Send the most the press can cost, and caps the send at that very number', async () => {
  const source = await chat([message('a', true, 1)], { change: open });
  const send = vi.spyOn(source, 'send').mockImplementation(() => new Promise(() => {}));
  const cost = () => $('[data-press-cost]');
  expect(cost()).toBeNull();
  await write('hello');
  await vi.waitFor(() => expect(cost()).not.toBeNull());
  const shown = Number(cost()!.dataset.pressCost);
  expect(cost()!.textContent).toMatch(/^Costs at most \d+/);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  $<HTMLButtonElement>('[data-send]')!.click();
  // A first spend may ask for the budget before anything goes: allow it, as a person would.
  await vi.waitFor(() => { $<HTMLButtonElement>('[data-first-spend-allow]')?.click(); expect(send).toHaveBeenCalled(); }, { timeout: 8000 });
  expect(send.mock.calls[0][3]).toBe(shown);
}, 15_000);

it('has the microphone until there are words, then Send', async () => {
  await chat([message('a', true, 1)]);
  const mic = () => $<HTMLButtonElement>('[data-voice-record]')!, send = () => $<HTMLButtonElement>('[data-send]')!;
  expect([mic().hidden, send().hidden]).toEqual([false, true]);
  await write('hello');
  expect([mic().hidden, send().hidden]).toEqual([true, false]);
  await write('');
  expect([mic().hidden, send().hidden]).toEqual([false, true]);
});

it('is an arrow when the press sends, and words when it does something else', async () => {
  let paused = false;
  await chat([message('a', true, 1)], { change: (s) => { open(s); const budget = s.budgetStatus; s.budgetStatus = async () => ({ ...await budget(), paused }); } });
  const send = () => $<HTMLButtonElement>('[data-send]')!;
  await write('hello');
  await vi.waitFor(() => expect(send().getAttribute('aria-label')).toBe('Send'));
  expect(send().classList.contains('arrow')).toBe(true);
  dispose?.(); document.body.innerHTML = ''; paused = true;
  await chat([message('a', true, 1)], { change: (s) => { open(s); const budget = s.budgetStatus; s.budgetStatus = async () => ({ ...await budget(), paused }); } });
  await write('hello');
  await vi.waitFor(() => expect(send().getAttribute('aria-label')).toBe('Resume payments'));
  expect(send().classList.contains('arrow')).toBe(false);
  expect(send().textContent).toBe('Resume payments');
});

it('opens the emoji from +', async () => {
  await chat([message('a', true, 1)]);
  $('[data-composer-plus]')!.click(); await settle();
  $('[data-composer-menu] [data-emoji]')!.click(); await settle();
  expect($('.emoji-picker')).not.toBeNull();
  expect($('[data-composer-menu]')?.hidden).toBe(true);
});

it('+ while the emoji stand open only puts them away; the next press opens the menu', async () => {
  await chat([message('theirs', false, 1)]);
  const plus = $('[data-composer-plus]')!;
  // As a finger does it: down, then the click.
  const press = async () => { plus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); plus.click(); await settle(); };
  await press();
  $('[data-composer-menu] [data-emoji]')!.click(); await settle();
  expect($('[data-emoji-picker]')).not.toBeNull();
  await press();
  expect($('[data-emoji-picker]')).toBeNull();
  expect($('[data-composer-menu]')!.hidden).toBe(true);
  await press();
  expect($('[data-composer-menu]')!.hidden).toBe(false);
});

it('You: one list that says the box answers, and never a limit’s figure', async () => {
  await chat([]);
  $('[data-phone-tab="you"]')!.click(); await settle();
  expect($('[data-you-row="box"] .phone-row-value')?.textContent).toBe('Answers');
  expect($('[data-you-row="limits"]')?.textContent).toBe('Spending limits');
  expect($('[data-you-row="language"] .phone-row-value')?.textContent).toBe('English');
});

it('keeps the box’s own table of facts apart from a message’s', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync('src/styles.css', 'utf8');
  // The Mac's Settings → Box draws `dl.facts` as a two-column table; the sheet's list has a name of its own.
  expect(css).toMatch(/^\.facts \{[^}]*display: grid/m);
  expect(css.match(/^\.facts\b[^{]*\{[^}]*display: block/m)).toBeNull();
});

it('a message proven to have cost nothing says Free, and an unknown sum still says nothing', async () => {
  paid('free', 0, 0);
  await chat([message('free', true, 1, { payment_amount_msat: 0 }), message('unknown', true, 2, { payment_amount_msat: 0 })]);
  expect(time('free').textContent!.replace(/\s/g, ' ')).toMatch(/^Free · 08:01/);
  expect(time('unknown').textContent).toMatch(/^08:02/);
  time('free').click(); await settle();
  expect(facts().paid).toBe('Free');
});

it('a room can only be written to: no + that offers to attach or pay, and the emoji in its place', async () => {
  setShowLegacyRoomsUi(true);
  const ROOM = '9'.repeat(64);
  // A tablet's window made narrow while a room is open is how a phone's bar meets one.
  let narrow = false; const changed: (() => void)[] = [];
  vi.stubGlobal('matchMedia', (q: string) => ({ get matches() { return q.includes('max-width: 767px') && narrow; }, media: q, addEventListener: (_: string, f: () => void) => { changed.push(f); }, removeEventListener() {} }));
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.rooms = async () => [{ id: ROOM, name: 'Test room', created_by: SAMPLE_OWN_ID, created_at: null }];
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  $(`[data-track="room:${ROOM}"]`)!.click(); await settle();
  narrow = true; changed.forEach((f) => f()); await settle();
  expect($('[data-phone-in-chat="true"]')).not.toBeNull();
  expect($('[data-composer-plus], [data-composer-menu], [data-voice-record]')).toBeNull();
  const emoji = $<HTMLButtonElement>('[data-composer-bar] [data-emoji]')!;
  expect(emoji.hidden).toBe(false);
  expect(emoji.getAttribute('aria-label')).toBe('Emoji');
  emoji.click(); await settle();
  expect($('[data-emoji-picker]')).not.toBeNull();
});

it('the press is the bubble’s own: a phone gives no click to a thing only the page listens for', async () => {
  await chat([message('theirs', false, 1)]);
  // WebKit asks the pressed element, and what is around it, whether anyone listens; a listener on the document alone is nobody.
  const stop = (e: Event) => e.stopPropagation();
  $('[data-message="theirs"]')!.addEventListener('click', stop);
  bubble('theirs').click(); await settle();
  expect($('[data-sheet]')).not.toBeNull();
  const scrim = $('[data-sheet]')!; scrim.parentElement!.addEventListener('click', stop);
  scrim.click(); await settle();
  expect($('[data-sheet]')).toBeNull();
});

it('words marked in the message field do not keep the press from a bubble; words marked in the bubble do', async () => {
  await chat([message('theirs', false, 1)]);
  const marked = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'words', anchorNode: $('[data-composer] textarea') } as unknown as Selection);
  bubble('theirs').click(); await settle(); expect($('[data-sheet]')).not.toBeNull();
  $('[data-sheet-close]')!.click(); await settle();
  marked.mockReturnValue({ toString: () => 'text', anchorNode: bubble('theirs') } as unknown as Selection);
  bubble('theirs').click(); await settle(); expect($('[data-sheet]')).toBeNull();
});

it('another box: what was paid for a message at the old one stands at no message of the new', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const OTHER = '9'.repeat(64), [box, setBox] = createSignal(SAMPLE_OWN_ID);
  const source = sampleSource({ firstLiveMs: 1e9 }); open(source);
  const sent = (): Message => ({ ...message('one', true, 2, { payment_amount_msat: null }), sender: box() });
  const history: Message[] = [];
  source.messages = async (peer) => (peer.toLowerCase() === PEER ? history.map((m) => ({ ...m, sender: box() })) : []);
  source.send = vi.fn(async () => { history.push(sent()); return { message_id: 'one', recipient: PEER, is_room: false, delivered: true, amount_msat: 3000, total_msat: 3000, max_routing_fee_msat: 0, fee_paid_msat: 0, sent_at_ms: at(2) }; }) as never;
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={box()} firstRun={null} />, document.body);
  await settle(); $(`[data-phone-list] [data-track="peer:${PEER}"]`)!.click(); await settle();
  await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
  await write('hello'); await vi.waitFor(() => expect($<HTMLButtonElement>('[data-composer] [data-send]')!.disabled).toBe(false));
  $('[data-composer] [data-send]')!.click();
  await vi.waitFor(() => expect($('[data-message="one"]')).not.toBeNull());
  bubble('one').click(); await settle(); expect(facts().paid).toBe('3 sats');
  $('[data-sheet-close]')!.click(); await settle();
  // The new box answers with a message of its own under that id, at its own price.
  setBox(OTHER); history[0] = { ...history[0], payment_amount_msat: 1000 }; await settle();
  $('[data-ios-back="thread"]')!.click(); await settle(); $(`[data-phone-list] [data-track="peer:${PEER}"]`)!.click(); await settle();
  await vi.waitFor(() => { bubble('one').click(); expect(facts().paid).toBe('1 sat plus fee'); });
});

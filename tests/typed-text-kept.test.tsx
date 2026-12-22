// What was typed and not sent stays in its own chat, on its own box, until BitSov quits: in memory
// only. A message that was handed over, or whose result is not known, never comes back as a draft.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { createCallQuitGuard, unsentQuit, type ClosableWindow, type UnsentQuit } from '../src/control/quitGuard';
import { QuitConfirm } from '../src/control/QuitConfirm';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { createTypedText, type TypedText } from '../src/control/typedText';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const OTHER_BOX = 'e'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const area = () => $<HTMLTextAreaElement>('[data-composer] textarea')!;
const type = (text: string) => { area().value = text; area().dispatchEvent(new Event('input', { bubbles: true })); };
const unsent = () => [...mount.querySelectorAll('[data-unsent] .bubble')].map((b) => b.textContent);
const go = async (key: string) => {
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)).not.toBeNull());
  $(`[data-track="${key}"]`)!.click();
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)?.getAttribute('aria-current')).toBe('true'));
};
const press = async (text: string) => {
  type(text);
  await vi.waitFor(() => expect($('[data-send-price]')?.textContent).toMatch(/^up to/));
  $<HTMLButtonElement>('[data-send]')!.click();
};
const refused = { code: 'price_changed', message: 'The price changed.' };

type Pending = { text: string; settle: (v: unknown) => void; fail: (e: unknown) => void };
function setup(rebuilt = true, tune?: (source: ReturnType<typeof sampleSource>) => void) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => ({ kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 });
  const pending: Pending[] = [];
  source.send = vi.fn((_to: string, _room: boolean, text: string) => new Promise((settle, fail) => pending.push({ text, settle, fail }))) as never;
  tune?.(source);
  const [own, setOwn] = createSignal<string | null>(SAMPLE_OWN_ID);
  const [shown, setShown] = createSignal(true);
  const [ready, setReady] = createSignal(true);
  const [active, setActive] = createSignal(true);
  const typed: TypedText = createTypedText();
  mount = document.createElement('div'); document.body.appendChild(mount);
  // A locked box builds the shell again. Another box does not have to: `rebuilt` false keeps the one there was.
  dispose = render(() => <Show when={shown() && (rebuilt ? own() ?? 'unknown' : 'same')} keyed>
    <ControlCenter source={source} typed={typed} active={active()} ready={ready()} boxStopped={!ready()} error={null} ownId={own()} firstRun={<span />} />
  </Show>, mount);
  return { source, typed, pending, setOwn, setShown, setReady, setActive, sends: () => (source.send as unknown as ReturnType<typeof vi.fn>).mock.calls.length };
}

describe('a draft belongs to its chat', () => {
  it('two chats each keep their own text, and coming back shows it', async () => {
    const { typed } = setup();
    await go(`peer:${A}`);
    type('for A');
    await go(`peer:${B}`);
    expect(area().value).toBe('');
    type('for B');
    await go(`peer:${A}`);
    expect(area().value).toBe('for A');
    await go(`peer:${B}`);
    expect(area().value).toBe('for B');
    expect(typed.any()).toBe(true);
    type('');
    await go(`peer:${A}`);
    type('');
    expect(typed.any()).toBe(false);
  });

  it('opening settings and a stopped box leave it, also when the start page came in between', async () => {
    const s = setup();
    await go(`peer:${A}`);
    type('still here');
    s.setReady(false);
    expect(area().value).toBe('still here');
    s.setActive(false);
    expect(area()).toBeNull();
    s.setActive(true); s.setReady(true);
    await vi.waitFor(() => expect(area()?.value).toBe('still here'));
    s.setShown(false); s.setShown(true);
    await go(`peer:${A}`);
    expect(area().value).toBe('still here');
    expect(s.sends()).toBe(0);
  });

  it('another box has its own drafts, also for the same person', async () => {
    const s = setup();
    await go(`peer:${A}`);
    type('on the first box');
    s.setOwn(OTHER_BOX);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
    type('on the second box');
    s.setOwn(SAMPLE_OWN_ID);
    await go(`peer:${A}`);
    expect(area().value).toBe('on the first box');
  });

  it('never leaves the page: no storage, no log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const s = setup();
    await go(`peer:${A}`);
    type('a private sentence');
    await go(`peer:${B}`);
    s.setShown(false);
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('private sentence');
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls.map((c) => c.map(String))))).not.toContain('private sentence');
  });
});

it('what the assistant drafts never replaces words already in the field', async () => {
  const s = setup();
  await go(`peer:${A}`);
  type('my own words');
  await go(`peer:${B}`);
  s.typed.setByAi(SAMPLE_OWN_ID, `peer:${B}`, true);
  await vi.waitFor(() => expect($('[data-drafted]')).not.toBeNull());
  await go(`peer:${A}`);
  expect($('[data-drafted]')).toBeNull();
  expect(area().value).toBe('my own words');
  expect(s.typed.any()).toBe(true);
});

describe('a message that was pressed is never a draft again by itself', () => {
  it('in flight: gone from the field in its chat, after a chat switch, a rebuilt shell and another box', async () => {
    const s = setup();
    await go(`peer:${A}`);
    await press('on its way');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    expect(area().value).toBe('');
    expect(s.typed.any()).toBe(false);
    await go(`peer:${B}`);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
    s.setShown(false); s.setShown(true);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
    expect(unsent()).toEqual([]);
    expect(s.typed.any()).toBe(false);
  });

  it.each([
    ['unknown', { code: 'spend_unknown', message: 'x' }],
    ['paid, not delivered', { code: 'payment_settled_undelivered', message: 'x', operation_id: 'op-1' }],
    ['paid, refused', { code: 'failed_paid', message: 'x', operation_id: 'op-1' }],
  ])('%s: no draft and no unsent card, here or after the shell was rebuilt', async (_name, error) => {
    const s = setup();
    await go(`peer:${A}`);
    await press('maybe paid');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    s.pending[0].fail(error);
    await vi.waitFor(() => expect($('[data-sending]')).toBeNull());
    await go(`peer:${B}`);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
    expect(unsent()).toEqual([]);
    s.setShown(false); s.setShown(true);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
    expect(unsent()).toEqual([]);
    expect(s.typed.any()).toBe(false);
  });

  it('sent: gone', async () => {
    const s = setup();
    await go(`peer:${A}`);
    await press('hello');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    s.pending[0].settle({ message_id: 'm1', recipient: A, is_room: false, delivered: true, amount_msat: 2250, fee_paid_msat: 0, max_routing_fee_msat: 7500, total_msat: 9750, sent_at_ms: Date.now() });
    await vi.waitFor(() => expect($('[data-message="m1"]')).not.toBeNull());
    expect(area().value).toBe('');
    expect(s.typed.any()).toBe(false);
  });
});

describe('another box in the same shell, never built again', () => {
  const chat = `peer:${A}`;
  const onFirst = (s: ReturnType<typeof setup>) => ({ draft: s.typed.draft(SAMPLE_OWN_ID, chat), cards: s.typed.cards(SAMPLE_OWN_ID, chat).map((c) => c.text) });
  const nothingOnSecond = (s: ReturnType<typeof setup>) => {
    expect(area().value).toBe('');
    expect(unsent()).toEqual([]);
    expect(s.typed.draft(OTHER_BOX, chat)).toBe('');
    expect(s.typed.cards(OTHER_BOX, chat)).toEqual([]);
  };
  const settled = () => new Promise((r) => setTimeout(r, 30));

  it('during a send: a late refusal keeps the words on the box they were pressed on', async () => {
    const s = setup(false);
    await go(chat);
    await press('pressed on the first');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    s.setOwn(OTHER_BOX);
    s.pending[0].fail(refused);
    await settled();
    nothingOnSecond(s);
    expect(onFirst(s)).toEqual({ draft: '', cards: ['pressed on the first'] });
    s.setOwn(SAMPLE_OWN_ID);
    await vi.waitFor(() => expect(unsent()).toEqual(['pressed on the first']));
  });

  it('during a send, with a second one held behind an unknown result: the held words stay on the first box', async () => {
    const s = setup(false);
    await go(chat);
    await press('one');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    await press('two');
    s.setOwn(OTHER_BOX);
    s.pending[0].fail({ code: 'spend_unknown', message: 'x' });
    await settled();
    nothingOnSecond(s);
    expect(s.sends()).toBe(1);
    expect(onFirst(s)).toEqual({ draft: '', cards: ['two'] });
  });

  it.each(['refused', 'approved'])('during an approval (%s after the switch): nothing is sent, and the words stay on the first box', async (answer) => {
    let finish!: () => void;
    const locked = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600000, granted_op: null };
    // A box without budgets: the press asks for a spending window, then sends (Approve & send).
    const s = setup(false, (source) => {
      source.budgetStatus = async () => { throw { code: 'unsupported', message: 'no budgets' }; };
      source.spendStatus = (async () => locked) as never;
      source.spendRequest = (() => new Promise((resolve, reject) => {
        finish = () => (answer === 'refused' ? reject({ code: 'spend_refused', message: 'no' }) : resolve({ ...locked, state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, granted_op: 'g1', request_id: null }));
      })) as never;
    });
    await go(chat);
    type('waits for approval');
    await vi.waitFor(() => expect($('[data-send]')?.textContent).toMatch(/Approve/));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $('[data-send]')!.click();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    s.setOwn(OTHER_BOX);
    finish();
    await settled();
    nothingOnSecond(s);
    expect(s.sends()).toBe(0);
    const left = onFirst(s);
    expect([left.draft, ...left.cards].filter(Boolean)).toEqual(['waits for approval']);
  });

  it.each(['sent', 'refused'])('during a file (%s after the switch): the message typed beside it stays on the first box', async (answer) => {
    const s = setup(false);
    let settle!: { ok: (v: unknown) => void; no: (e: unknown) => void };
    s.source.fileSend = vi.fn(() => new Promise((ok, no) => { settle = { ok, no }; })) as never;
    await go(chat);
    type('beside the file');
    $('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $('[data-send]')!.click();
    await vi.waitFor(() => expect(settle).toBeDefined());
    s.setOwn(OTHER_BOX);
    if (answer === 'sent') settle.ok({ message_id: 'f1', recipient: A, is_room: false, delivered: true, amount_msat: 1, fee_paid_msat: 0, max_routing_fee_msat: 0, total_msat: 1, sent_at_ms: Date.now(), filename: 'a.txt' });
    else settle.no(refused);
    await settled();
    nothingOnSecond(s);
    expect($('[data-file-chip]')?.textContent ?? '').not.toContain('a.txt');
    expect(onFirst(s)).toEqual({ draft: 'beside the file', cards: [] });
  });

  const good = { message_id: 'm1', recipient: A, is_room: false, delivered: true, amount_msat: 2250, fee_paid_msat: 0, max_routing_fee_msat: 7500, total_msat: 9750, sent_at_ms: Date.now() };
  it.each([['in the same shell', false], ['in a shell built again', true]])('a message queued behind another (%s): never sent through the other box, back where it was pressed', async (_name, rebuilt) => {
    const s = setup(rebuilt);
    await go(chat);
    await press('one');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    await press('two');
    await press('three');
    s.setOwn(OTHER_BOX);
    await go(chat);
    s.pending[0].settle(good);
    await settled();
    expect(s.pending.map((p) => p.text)).toEqual(['one']);
    nothingOnSecond(s);
    expect($('[data-sending]')).toBeNull();
    expect(onFirst(s)).toEqual({ draft: '', cards: ['two', 'three'] });
    s.setOwn(SAMPLE_OWN_ID);
    await go(chat);
    await vi.waitFor(() => expect(unsent()).toEqual(['two', 'three']));
    expect(s.sends()).toBe(1);
    expect(mount.querySelector('[data-unsent-reason]')!.textContent).toContain('The box changed, or could not be seen, before it was sent. Nothing was paid.');
  });

  it('the box is not named at the turn of a queued message: it is not sent on a guess', async () => {
    const s = setup(false);
    await go(chat);
    await press('one');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    await press('two');
    s.setOwn(null);
    s.pending[0].settle(good);
    await settled();
    expect(s.sends()).toBe(1);
    expect(onFirst(s).cards).toEqual(['two']);
  });

  it('queued behind another on the same box: sent in its turn, once', async () => {
    const s = setup(false);
    await go(chat);
    await press('one');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    await press('two');
    s.pending[0].settle(good);
    await vi.waitFor(() => expect(s.pending.map((p) => p.text)).toEqual(['one', 'two']));
    expect(onFirst(s)).toEqual({ draft: '', cards: [] });
  });

  it('typing goes to the box that is there at that key press', async () => {
    const s = setup(false);
    await go(chat);
    type('first');
    s.setOwn(OTHER_BOX);
    expect(area().value).toBe('');
    type('second');
    s.setOwn(SAMPLE_OWN_ID);
    expect(area().value).toBe('first');
  });
});

describe('an unsent card', () => {
  it('stays in its chat through a rebuilt shell, and goes once when put back', async () => {
    const s = setup();
    await go(`peer:${A}`);
    await press('was refused');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    await go(`peer:${B}`);
    s.pending[0].fail(refused);
    await go(`peer:${A}`);
    await vi.waitFor(() => expect(unsent()).toEqual(['was refused']));
    s.setShown(false); s.setShown(true);
    await go(`peer:${B}`);
    expect(unsent()).toEqual([]);
    await go(`peer:${A}`);
    expect(unsent()).toEqual(['was refused']);
    expect(s.typed.any()).toBe(true);
    $('[data-unsent-restore]')!.click();
    await vi.waitFor(() => expect(area().value).toBe('was refused'));
    expect(unsent()).toEqual([]);
    type('');
    expect(s.typed.any()).toBe(false);
  });

  it('refused after its shell was gone: the card waits on the box and chat it was pressed on', async () => {
    const s = setup();
    await go(`peer:${A}`);
    await press('late answer');
    await vi.waitFor(() => expect(s.pending).toHaveLength(1));
    s.setOwn(OTHER_BOX);
    await go(`peer:${A}`);
    s.pending[0].fail(refused);
    await new Promise((r) => setTimeout(r, 20));
    expect(area().value).toBe('');
    expect(unsent()).toEqual([]);
    s.setOwn(SAMPLE_OWN_ID);
    await go(`peer:${A}`);
    expect([area().value, ...unsent()].filter(Boolean)).toEqual(['late answer']);
  });

  it('Discard removes it for good', async () => {
    const s = setup();
    await go(`peer:${A}`);
    s.typed.addCard(SAMPLE_OWN_ID, `peer:${A}`, { text: 'away', why: 'refused', reason: '', at: Date.now() });
    await vi.waitFor(() => expect(unsent()).toEqual(['away']));
    $('[data-unsent-discard]')!.click();
    expect(unsent()).toEqual([]);
    expect(s.typed.any()).toBe(false);
  });
});

describe('quitting asks once', () => {
  function guard(call: string | null, unsentNow = true, hides = false) {
    const hide = vi.fn(async () => {}), endCall = vi.fn(async () => {});
    const [peer, setPeer] = createSignal(call);
    const [unsent, setUnsent] = createSignal(unsentNow);
    let onClose: ((e: { preventDefault(): void }) => void) | null = null;
    let onQuit = () => {};
    const win: ClosableWindow = { onCloseRequested: async (h) => { onClose = h as never; return () => { onClose = null; }; }, destroy: vi.fn(async () => {}) };
    const text: UnsentQuit = { unsent, onQuitAsked: async (h) => { onQuit = h; return () => {}; }, heard: vi.fn(async () => {}), quitNow: vi.fn(async () => {}) };
    let g!: ReturnType<typeof createCallQuitGuard>;
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => {
      g = createCallQuitGuard(peer, () => win, () => (hides ? { hide, endCall } : null), text);
      return <Show when={g.question()}>{(q) => <QuitConfirm name={q().name} unsent={q().unsent} keepRunning={q().hides} onStay={() => g.stay()} onClose={() => g.quit()} />}</Show>;
    }, mount);
    const close = () => { let held = false; onClose?.({ preventDefault: () => { held = true; } }); return held; };
    return { win, text, hide, endCall, setPeer, setUnsent, close, quit: () => onQuit(), listening: () => onClose !== null };
  }
  const dialogs = () => document.querySelectorAll('[data-quit-confirm]');
  const words = () => document.querySelector('#quit-confirm-text')?.textContent;
  const button = (which: 'stay' | 'yes') => document.querySelector<HTMLButtonElement>(`[data-quit-${which}]`)!;

  it('Cmd-Q with an unsent message, in Danish: Bliv keeps everything, Afslut alligevel quits once', async () => {
    setLanguagePref('da');
    const g = guard(null);
    g.quit(); g.quit();
    expect(g.text.heard).toHaveBeenCalled();
    expect(dialogs()).toHaveLength(1);
    expect(words()).toBe('Du har en besked, der ikke er sendt.');
    expect([button('stay').textContent, button('yes').textContent]).toEqual(['Bliv', 'Afslut alligevel']);
    button('stay').click();
    expect(dialogs()).toHaveLength(0);
    expect(g.text.quitNow).not.toHaveBeenCalled();
    g.quit();
    button('yes').click();
    expect(dialogs()).toHaveLength(0);
    expect(g.text.quitNow).toHaveBeenCalledTimes(1);
    expect(g.win.destroy).not.toHaveBeenCalled();
  });

  it('a call and an unsent message are one question', async () => {
    const g = guard('Robin');
    await vi.waitFor(() => expect(g.listening()).toBe(true));
    expect(g.close()).toBe(true);
    g.quit();
    expect(dialogs()).toHaveLength(1);
    expect(words()).toContain('in a call with Robin');
    expect(words()).toContain('a message that is not sent');
    g.setPeer(null);
    expect(dialogs()).toHaveLength(1);
    expect(words()).toBe('You have a message that is not sent.');
    button('yes').click();
    expect(g.text.quitNow).toHaveBeenCalledTimes(1);
  });

  it('closing the window where that quits asks too, and closes it on yes; with nothing typed nobody asks', async () => {
    const g = guard(null);
    await vi.waitFor(() => expect(g.listening()).toBe(true));
    expect(g.close()).toBe(true);
    expect(dialogs()).toHaveLength(1);
    button('yes').click();
    expect(g.win.destroy).toHaveBeenCalledTimes(1);
    g.setUnsent(false);
    await vi.waitFor(() => expect(g.listening()).toBe(false));
    g.quit();
    expect(dialogs()).toHaveLength(0);
    expect(g.text.quitNow).toHaveBeenCalledTimes(1);
  });

  it('where a close hides the window it asks nothing about a message, and never hides over an open quit question', async () => {
    const g = guard(null, true, true);
    await vi.waitFor(() => expect(g.listening()).toBe(true));
    expect(g.close()).toBe(true);
    await vi.waitFor(() => expect(g.hide).toHaveBeenCalledTimes(1));
    expect(dialogs()).toHaveLength(0);
    g.quit();
    expect(words()).toBe('You have a message that is not sent.');
    expect(g.close()).toBe(true);
    expect(g.hide).toHaveBeenCalledTimes(1);
    expect(dialogs()).toHaveLength(1);
    button('stay').click();
    g.setPeer('Robin');
    g.close();
    expect(words()).toBe('This ends the call with Robin and hides the window. BitSov keeps running.');
    button('yes').click();
    await vi.waitFor(() => expect(g.hide).toHaveBeenCalledTimes(2));
    expect(g.text.quitNow).not.toHaveBeenCalled();
  });

  it('what counts: a draft in any chat or an unsent card, not a message on its way', () => {
    const typed = createTypedText();
    expect(unsentQuit(typed).unsent()).toBe(false);
    typed.setDraft('box', 'peer:a', '  ');
    expect(unsentQuit(typed).unsent()).toBe(false);
    typed.setDraft('box', 'peer:a', 'hi');
    expect(unsentQuit(typed).unsent()).toBe(true);
    typed.setDraft('box', 'peer:a', '');
    const id = typed.addCard('box', 'peer:b', { text: 'x', why: 'held', reason: '', at: 1 });
    expect(unsentQuit(typed).unsent()).toBe(true);
    typed.dropCard(id);
    expect(unsentQuit(typed).unsent()).toBe(false);
  });

  it('speaks to the host with exactly these words', async () => {
    const said: [string, unknown][] = [];
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 7, invoke: async (cmd: string, args: unknown) => { said.push([cmd, args]); return 1; } });
    try {
      const typed = createTypedText();
      typed.setDraft('box', 'peer:a', 'secret words');
      const quit = unsentQuit(typed);
      await quit.onQuitAsked(() => {});
      await quit.heard();
      await quit.quitNow();
      expect(said.map(([cmd]) => cmd)).toEqual(['plugin:event|listen', 'quit_hold', 'app_quit']);
      expect(said[0][1]).toMatchObject({ event: 'quit-asked' });
      expect(said[1][1]).toEqual({ unsent: true });
      expect(said[2][1]).toEqual({ anyway: true });
      expect(JSON.stringify(said)).not.toContain('secret words');
    } finally { vi.unstubAllGlobals(); }
  });

  it('text typed before the box said its name belongs to that box', () => {
    const typed = createTypedText();
    const unnamed = typed.unnamedBox();
    typed.setDraft(unnamed, 'peer:a', 'early');
    typed.nameBox(unnamed, 'BOX');
    expect(typed.draft('box', 'peer:a')).toBe('early');
    // An answer that lands later still names the place its press was made on.
    typed.addCard(unnamed, 'peer:a', { text: 'late', why: 'refused', reason: '', at: 1 });
    expect(typed.cards('box', 'peer:a').map((c) => c.text)).toEqual(['late']);
    expect(typed.unnamedBox()).not.toBe(unnamed);
  });
});

it('no text promises that a draft or message is saved: it says until when', () => {
  const all = Object.entries({ ...appEn, ...controlEn }).concat(Object.entries({ ...appDa, ...controlDa }));
  const promise = /(draft|message|words)\b[^.]*\b(is|are) (kept|saved)|(udkast|besked(en)?|ordene)\b[^.]*\b(gemmes|er gemt)/i;
  expect(all.filter(([, v]) => promise.test(v)).map(([k, v]) => `${k}: ${v}`)).toEqual([]);
  expect(appDa.uiYourDraftIsKeptNothingIsSentUntil).toContain('Dit udkast bliver her, til du afslutter BitSov.');
});

it.each([['en', 'Messages only get through when both your'], ['da', 'Beskeder kommer kun frem, når begge jeres']] as const)('an empty chat says once that both must be awake (%s)', async (lang, words) => {
  setLanguagePref(lang);
  const s = setup();
  s.source.messages = async () => [];
  s.setShown(false); s.setShown(true);
  await go(`peer:${A}`);
  await vi.waitFor(() => expect(mount.querySelectorAll('[data-both-awake]')).toHaveLength(1));
  expect($('[data-both-awake]')!.textContent).toContain(words);
});

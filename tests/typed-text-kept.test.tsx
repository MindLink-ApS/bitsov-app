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
function setup() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => ({ kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 });
  const pending: Pending[] = [];
  source.send = vi.fn((_to: string, _room: boolean, text: string) => new Promise((settle, fail) => pending.push({ text, settle, fail }))) as never;
  const [own, setOwn] = createSignal<string | null>(SAMPLE_OWN_ID);
  const [shown, setShown] = createSignal(true);
  const [ready, setReady] = createSignal(true);
  const [active, setActive] = createSignal(true);
  const typed: TypedText = createTypedText();
  mount = document.createElement('div'); document.body.appendChild(mount);
  // As in App: another box, a locked box or a start page builds the shell again.
  dispose = render(() => <Show when={shown() && (own() ?? 'unknown')} keyed>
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
  function guard(call: string | null, unsentNow = true) {
    const [peer, setPeer] = createSignal(call);
    const [unsent, setUnsent] = createSignal(unsentNow);
    let onClose: ((e: { preventDefault(): void }) => void) | null = null;
    let onQuit = () => {};
    const win: ClosableWindow = { onCloseRequested: async (h) => { onClose = h as never; return () => { onClose = null; }; }, destroy: vi.fn(async () => {}) };
    const text: UnsentQuit = { unsent, onQuitAsked: async (h) => { onQuit = h; return () => {}; }, heard: vi.fn(async () => {}), quitNow: vi.fn(async () => {}) };
    let g!: ReturnType<typeof createCallQuitGuard>;
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => {
      g = createCallQuitGuard(peer, () => win, text);
      return <Show when={g.question()}>{(q) => <QuitConfirm name={q().name} unsent={q().unsent} onStay={() => g.stay()} onClose={() => g.quit()} />}</Show>;
    }, mount);
    const close = () => { let held = false; onClose?.({ preventDefault: () => { held = true; } }); return held; };
    return { win, text, setPeer, setUnsent, close, quit: () => onQuit(), listening: () => onClose !== null };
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
    typed.setDraft('', 'peer:a', 'early');
    typed.nameBox('BOX');
    expect([typed.draft('', 'peer:a'), typed.draft('box', 'peer:a')]).toEqual(['', 'early']);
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

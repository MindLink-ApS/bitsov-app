import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CallPanel, callWriteInstead } from '../src/control/Shell';
import { IDLE, type CallView } from '../src/control/call';
import { sampleSource } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

// A call she placed and nobody answered ends on a card with Call again and Close. The next move is
// usually a message, so the card also offers "Write instead": it goes to the text field and nothing else.

const PEER = 'ab12cd34' + '0'.repeat(48) + 'ef56ab78';
const unanswered = (over: Partial<CallView> = {}): CallView => ({
  ...IDLE, phase: 'ended', state: 'ended', peer: PEER, callId: '0123456789abcdef0123456789abcdef', media: 'audio', outgoing: true,
  reason: 'timeout', liveAt: null, close: { status: 'closed', message: null }, pendingCount: 0, unknownCount: 0, ...over,
} as CallView);

let dispose: (() => void) | null = null;
afterEach(() => { dispose?.(); dispose = null; document.body.innerHTML = ''; setLanguagePref('en'); });
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

function card(view: CallView, writeInstead: (() => void) | undefined) {
  const spies = { accept: vi.fn(), decline: vi.fn(), ignore: vi.fn(), hangup: vi.fn(), dismiss: vi.fn(), closeAgain: vi.fn(), endStuck: vi.fn(), callAgain: vi.fn(), quote: vi.fn() };
  const noop = () => {};
  dispose = render(() => (
    <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={view}
      streams={{ local: null, remote: null }} nameOf={() => 'Robin'}
      quote={(async (peer: string) => { spies.quote(); return { ok: true, value: await sampleSource().callQuote(peer) }; }) as never}
      accept={spies.accept} decline={spies.decline} ignore={spies.ignore} hangup={spies.hangup} mute={noop} camera={noop}
      dismiss={spies.dismiss} closeAgain={spies.closeAgain} endStuck={spies.endStuck} callAgain={spies.callAgain} writeInstead={writeInstead} />
  ), document.body);
  return spies;
}
const button = () => $<HTMLButtonElement>('[data-call-write-instead]');

describe('which ended calls offer it', () => {
  it('every way an outgoing call goes unanswered', () => {
    for (const reason of ['timeout', 'declined', 'busy', 'failed'] as const) expect(callWriteInstead(unanswered({ reason })), reason).toBe(true);
  });

  it('not a call that was answered, and not a call she received', () => {
    expect(callWriteInstead(unanswered({ liveAt: 1_000, reason: 'hangup' }))).toBe(false);
    expect(callWriteInstead(unanswered({ outgoing: false }))).toBe(false);
  });

  it('not while a payment of the call is settling or unknown: the money line is read first', () => {
    expect(callWriteInstead(unanswered({ pendingCount: 1 }))).toBe(false);
    expect(callWriteInstead(unanswered({ unknownCount: 1 }))).toBe(false);
  });

  it('not a call the box is still closing, and not before the call has ended', () => {
    expect(callWriteInstead(unanswered({ stuck: { opId: null } }))).toBe(false);
    expect(callWriteInstead(unanswered({ phase: 'ringing' }))).toBe(false);
    expect(callWriteInstead(unanswered({ peer: null }))).toBe(false);
  });
});

describe('the button on the ended card', () => {
  it('says "Write instead" and "Skriv i stedet", and is a quiet button: never the colour of a button that spends', () => {
    card(unanswered(), () => {});
    expect(button()?.textContent).toBe('Write instead');
    expect(button()!.className).toBe('soft');
    expect(button()!.disabled).toBe(false);
    dispose!(); dispose = null;
    setLanguagePref('da');
    card(unanswered(), () => {});
    expect(button()?.textContent).toBe('Skriv i stedet');
  });

  it('a press asks for the text field, once, and nothing else: no call, no price read, no close', () => {
    const write = vi.fn();
    const spies = card(unanswered(), write);
    button()!.click();
    expect(write).toHaveBeenCalledTimes(1);
    for (const [name, spy] of Object.entries(spies)) expect(spy, name).not.toHaveBeenCalled();
    // The card and its money lines stay as they were.
    expect($('[data-call-panel="ended"]')).not.toBeNull();
    expect($('[data-call-again]')).not.toBeNull();
    expect($('[data-call-dismiss]')).not.toBeNull();
  });

  it('is not there for an answered call, while a payment settles, or where the shell gives it nothing to do', () => {
    card(unanswered({ liveAt: 1_000, reason: 'hangup' }), () => {});
    expect(button()).toBeNull();
    dispose!(); dispose = null;
    card(unanswered({ pendingCount: 1 }), () => {});
    expect(button()).toBeNull();
    dispose!(); dispose = null;
    card(unanswered(), undefined);
    expect(button()).toBeNull();
  });
});

describe('what the shell does on a press', () => {
  const shell = readFileSync('src/control/Shell.tsx', 'utf8');
  const start = shell.indexOf('        writeInstead={');
  const handler = shell.slice(start, shell.indexOf('\n', start));

  it('opens that chat and puts the cursor in its message field', () => {
    expect(shell.split('        writeInstead={').length).toBe(2);
    expect(handler).toContain("setTrack({ kind: 'peer', id: peer.toLowerCase() })");
    expect(handler).toContain("querySelector<HTMLTextAreaElement>('[data-message-draft]:not(:disabled)')?.focus()");
    expect(shell.split('data-message-draft\n').length).toBe(2);
  });

  it('sends nothing and pays nothing: it reaches no call, no action and no source', () => {
    for (const word of ['calls.', 'actions.', 'source.', 'submit', 'send', 'pay', 'place', 'dismiss', 'setDraft', '.click(']) expect(handler, word).not.toContain(word);
  });
});

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CallPanel, callCardSettled, callWriteInstead, openPeerKeepingDraft } from '../src/control/Shell';
import { IDLE, type CallView } from '../src/control/call';
import { sampleSource } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

// A call she placed and nobody answered ends on a card with Call again and Close. The next move is
// usually a message, so the card also offers "Write instead". The card lies over the message field (it is fixed
// to the bottom of the window), so the press closes the card and goes to the field. It sends and pays nothing.

const PEER = 'ab12cd34' + '0'.repeat(48) + 'ef56ab78';
const unanswered = (over: Partial<CallView> = {}): CallView => ({
  ...IDLE, phase: 'ended', state: 'ended', peer: PEER, callId: '0123456789abcdef0123456789abcdef', media: 'audio', outgoing: true,
  reason: 'timeout', liveAt: null, close: { status: 'closed', message: null }, pendingCount: 0, unknownCount: 0, ...over,
} as CallView);

let dispose: (() => void) | null = null;
afterEach(() => { dispose?.(); dispose = null; document.body.innerHTML = ''; setLanguagePref('en'); });
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

function card(view: CallView, writeInstead: ((peer: string) => void) | undefined) {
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

  it('a press asks the shell once, naming the person on the card, and does nothing itself: no call, no price read', () => {
    const write = vi.fn();
    const spies = card(unanswered(), write);
    button()!.click();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(PEER);
    for (const [name, spy] of Object.entries(spies)) expect(spy, name).not.toHaveBeenCalled();
    // The card itself closes nothing and changes nothing: that is the shell's one step.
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

  it('closes the ended card, opens that chat and puts the cursor in its message field', () => {
    expect(shell.split('        writeInstead={').length).toBe(2);
    // The same two steps as the card's own Close, and the person comes from the card, not from a second read of the call.
    expect(handler).toContain('writeInstead={(peer) => { closeCallApproval(); calls.dismiss(); ');
    expect(handler).not.toContain('callView()');
    // A chat that is already open is left alone (her unsent words stay); any other is opened.
    expect(handler).toContain('openPeerKeepingDraft(track(), peer, setTrack)');
    expect(handler).not.toContain('setTrack({');
    expect(handler).toContain("querySelector<HTMLTextAreaElement>('[data-message-draft]:not(:disabled)')?.focus()");
    expect(shell.split('data-message-draft\n').length).toBe(2);
  });

  it('sends nothing and pays nothing: apart from closing the card it reaches no call, no action and no source', () => {
    const rest = handler.replace('closeCallApproval(); calls.dismiss(); ', '');
    expect(rest.length).toBe(handler.length - 'closeCallApproval(); calls.dismiss(); '.length);
    for (const word of ['calls.', 'actions.', 'source.', 'submit', 'send', 'pay', 'place', 'dismiss', 'setDraft', '.click(']) expect(rest, word).not.toContain(word);
  });

  it('closing is safe exactly here: Close is free whenever the button is offered, and closing an ended call only clears the card', () => {
    // Close is disabled only while a payment settles; the button is never offered then.
    expect(shell).toContain('data-call-dismiss disabled={v().pendingCount > 0}');
    expect(callWriteInstead(unanswered({ pendingCount: 1 }))).toBe(false);
    const engine = readFileSync('src/control/call.ts', 'utf8');
    expect(engine).toContain("dismiss: () => { if (view.phase === 'ended' && view.pendingCount === 0) set(IDLE); },");
  });

  it('sits in the row whose buttons are 8 px apart, next to Call again', () => {
    const css = readFileSync('src/styles.css', 'utf8');
    expect(css).toContain('.call-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); }');
    // 0.5rem is 8 px at the 16 px base; the phone rule keeps it at 8 px for its 17 px base.
    expect(css).toContain('  --s-2: 0.5rem;');
    expect(css).toContain('  --s-2: min(.470588rem, 12px);');
  });
});

describe('the chat that is already open is not opened again', () => {
  it('opens another person’s chat, and leaves the open one as it is whatever the case of the id', () => {
    const open = vi.fn();
    openPeerKeepingDraft({ kind: 'peer', id: PEER }, PEER.toUpperCase(), open);
    expect(open).not.toHaveBeenCalled();
    openPeerKeepingDraft({ kind: 'peer', id: 'cd'.repeat(32) }, PEER.toUpperCase(), open);
    openPeerKeepingDraft({ kind: 'wallet' }, PEER, open);
    openPeerKeepingDraft(null, PEER, open);
    expect(open.mock.calls).toEqual([[{ kind: 'peer', id: PEER }], [{ kind: 'peer', id: PEER }], [{ kind: 'peer', id: PEER }]]);
  });
});

describe('not offered while anything of the call is still open at the box', () => {
  const hold = (over: Record<string, unknown> = {}) => ({ reserved_msat: 60_000, spent_msat: 0, remaining_msat: 0, per_block_msat: 10_000, per_block_fee_msat: 5_000, max_call_minutes: 4, released_msat: 60_000, closed: true, ...over });
  const minutes = (over: Record<string, unknown> = {}) => ({ paying: false, lostMinute: false, undeliveredMinute: false, confirming: false, reservation: hold(), ...over });
  const withMinutes = (m: Record<string, unknown>) => unanswered({ minutes: m } as unknown as Partial<CallView>);

  it('a settled card offers it: the box confirmed the end and the hold is closed with nothing left in it', () => {
    expect(callWriteInstead(withMinutes(minutes()))).toBe(true);
    expect(callWriteInstead(unanswered({ close: null } as unknown as Partial<CallView>))).toBe(true);
  });

  it.each([
    ['the box is still closing the call', unanswered({ close: { status: 'closing', message: null } } as unknown as Partial<CallView>)],
    ['the box refused to close and the card offers a retry', unanswered({ close: { status: 'refused', message: 'no' } } as unknown as Partial<CallView>)],
    ['a minute is being paid', withMinutes(minutes({ paying: true }))],
    ['a minute payment is lost', withMinutes(minutes({ lostMinute: true }))],
    ['a minute payment did not arrive', withMinutes(minutes({ undeliveredMinute: true }))],
    ['the hold is still being confirmed', withMinutes(minutes({ confirming: true }))],
    ['the hold is still open', withMinutes(minutes({ reservation: hold({ closed: false, remaining_msat: 60_000, released_msat: 0 }) }))],
    ['a closed hold still has money in it', withMinutes(minutes({ reservation: hold({ remaining_msat: 1 }) }))],
  ])('%s: no button, and Escape may not close it either', (_name, view) => {
    expect(callCardSettled(view)).toBe(false);
    expect(callWriteInstead(view)).toBe(false);
    card(view, vi.fn());
    expect(button()).toBeNull();
    // Close itself is still there: this change does not touch it.
    expect($('[data-call-dismiss]')).not.toBeNull();
  });

  it('Escape and Write instead read the same check, in one place', () => {
    const shell = readFileSync('src/control/Shell.tsx', 'utf8');
    expect(shell).toContain('const escapeMayClose = () => callCardSettled(v());');
    expect(shell).toContain("v.peer !== null && v.callId !== null && callCardSettled(v);");
  });
});


import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { CallPanel } from '../src/control/Shell';
import { IDLE, type CallView } from '../src/control/call';

// "Call again" on an ended call keeps why the price could not be read, not the finished
// sentence: once the person is back, the card no longer says they are offline.

const PEER = 'a'.repeat(64);
const view = { ...IDLE, phase: 'ended', state: 'ended', peer: PEER, callId: '1'.repeat(32), media: 'audio', outgoing: true, reason: 'timeout', liveAt: null, close: { status: 'closed', message: null } } as CallView;
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; });

it('drops "offline" on the ended card when they are connected again', async () => {
  const [connected, setConnected] = createSignal(false);
  const noop = () => {};
  dispose = render(() => (
    <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={view}
      streams={{ local: null, remote: null }} nameOf={() => 'Robin'} reach={() => ({ connected: connected(), reached: true })}
      quote={(async () => ({ ok: false, error: { code: 'node', message: '/pricing failed (400): Recipient is offline. Message will be queued' } })) as never}
      accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop}
      dismiss={noop} closeAgain={noop} endStuck={noop} callAgain={noop} />
  ), document.body);
  const line = 'Robin is offline. Try again when they are online.';
  document.querySelector<HTMLButtonElement>('[data-call-again]')!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain(line));
  setConnected(true);
  expect(document.body.textContent).not.toContain('offline');
  expect(document.body.textContent).toContain('Robin is connected now. Try again.');
  expect(document.querySelector<HTMLButtonElement>('[data-call-again]')!.disabled).toBe(false);
});

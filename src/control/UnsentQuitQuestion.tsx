import { Show } from 'solid-js';
import { keepsRunningOnClose } from '../platform';
import { createCloseNotice } from './CloseNotice';
import { QuitConfirm } from './QuitConfirm';
import { createCallQuitGuard, desktopWindow, unsentQuit } from './quitGuard';
import type { TypedText } from './typedText';

/** The quit question where the shell is not there to ask it (a locked box): no call can run, typed text can wait. */
export function UnsentQuitQuestion(props: { typed: TypedText }) {
  const notice = createCloseNotice(() => false);
  // On the Mac a close hides the window here too: a window destroyed on this page would take the typed text with it.
  const keep = () => (desktopWindow() && keepsRunningOnClose() ? { hide: () => notice.hide(), endCall: async () => {} } : null);
  const guard = createCallQuitGuard(() => null, desktopWindow, keep, unsentQuit(props.typed));
  return (
    <Show when={guard.question()}>
      {(q) => <QuitConfirm name={q().name} unsent={q().unsent} onStay={() => guard.stay()} onClose={() => guard.quit()} />}
    </Show>
  );
}

import { Show } from 'solid-js';
import { QuitConfirm } from './QuitConfirm';
import { createCallQuitGuard, desktopWindow, unsentQuit } from './quitGuard';
import type { TypedText } from './typedText';

/** The quit question where the shell is not there to ask it (a locked box): no call can run, typed text can wait. */
export function UnsentQuitQuestion(props: { typed: TypedText }) {
  const guard = createCallQuitGuard(() => null, desktopWindow, unsentQuit(props.typed));
  return (
    <Show when={guard.question()}>
      {(q) => <QuitConfirm name={q().name} unsent={q().unsent} onStay={() => guard.stay()} onClose={() => guard.quit()} />}
    </Show>
  );
}

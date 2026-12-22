import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { t } from '../i18n';
import { DelayedSpinner } from '../control/DelayedSpinner';
import { hostText } from '../control/hostCopy';
import { QuitButton } from '../control/QuitButton';
import './boxStarting.css';

/** How long an ordinary start may take before the page says it is slow. A UI cue, not a result. */
export const START_SLOW_MS = 20_000;

/**
 * The page a returning owner meets while the box starts: never the setup. The messages and
 * contacts are in the box, so they cannot be read before it answers. One line per state, and
 * a button only where a press helps.
 */
export function BoxStarting(props: {
  remote: boolean;
  /** The host waited a full minute for the box, which is still running. */
  slow: boolean;
  /** The box ended or could not be started. */
  stopped: boolean;
  /** The host's own words, for Details. */
  error: string | null;
  /** The box answered, but this app could not sign in to it. */
  signInFailed: boolean;
  onRetrySignIn: () => void | Promise<void>;
  onQuit: () => Promise<void>;
}) {
  const [late, setLate] = createSignal(false);
  const timer = setTimeout(() => setLate(true), START_SLOW_MS);
  onCleanup(() => clearTimeout(timer));
  const [retrying, setRetrying] = createSignal(false);
  const state = () => props.stopped || (props.error !== null && !props.signInFailed) ? 'failed' as const
    : props.signInFailed ? 'sign-in' as const
    : props.slow || late() ? 'slow' as const : 'starting' as const;
  let title!: HTMLHeadingElement;
  // A change for the worse is read out; the first page is not pulled into focus.
  createEffect((before: string | undefined) => {
    const now = state();
    if (before !== undefined && now !== before && (now === 'failed' || now === 'sign-in')) queueMicrotask(() => title.focus({ preventScroll: true }));
    return now;
  });
  return (
    <section class="box-starting" data-box-starting={state()} aria-label={t('startTitle')}>
      <h1 ref={title} tabindex="-1">{t(state() === 'failed' ? (props.remote ? 'startStoppedTitleRemote' : 'startStoppedTitle') : state() === 'sign-in' ? 'startSignInTitle' : props.remote ? 'startTitleRemote' : 'startTitle')}</h1>
      <p role="status">{t(state() === 'failed' ? (props.remote ? 'startStoppedRemote' : 'startStopped') : state() === 'sign-in' ? 'startSignIn' : state() === 'slow' ? (props.slow ? 'startVerySlow' : 'startSlow') : 'startSoon')}</p>
      <Show when={state() === 'starting' || state() === 'slow'}><DelayedSpinner /></Show>
      <Show when={state() === 'sign-in' || (state() === 'failed' && props.remote)}>
        <button type="button" class="primary" data-start-retry disabled={retrying()} onClick={async () => {
          setRetrying(true);
          try { await props.onRetrySignIn(); } finally { setRetrying(false); }
        }}>{t('obTryAgain')}</button>
      </Show>
      <Show when={!props.remote && (state() === 'failed' || (state() === 'slow' && props.slow))}>
        <QuitButton primary={state() === 'failed'} onQuit={props.onQuit} />
      </Show>
      <Show when={(state() === 'failed' || state() === 'sign-in') && props.error}>
        {(error) => <details class="quiet-detail" data-start-detail><summary>{t('uiDetails')}</summary><p class="hint">{hostText(error())}</p></details>}
      </Show>
    </section>
  );
}

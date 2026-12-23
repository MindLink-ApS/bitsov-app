import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { t } from '../i18n';
import { DelayedSpinner } from '../control/DelayedSpinner';
import { HelpStatusLine } from '../control/HelpPage';
import { hostText } from '../control/hostCopy';
import { QuitButton } from '../control/QuitButton';
import { BoxEndButton, boxEndLine, restarting, type BoxEnd } from '../control/boxEnd';
import './boxStarting.css';

/** How long an ordinary start may take before the page says it is slow. A UI cue, not a result. */
export const START_SLOW_MS = 20_000;
/** From here waiting is no longer the only thing on offer, whatever the host has said. */
export const START_STUCK_MS = 60_000;

/**
 * The page a returning owner meets while the box starts: never the setup. The messages and
 * contacts are in the box, so they cannot be read before it answers. One line per state, and
 * a button only where a press helps.
 */
export function BoxStarting(props: {
  remote: boolean;
  /** Its saved link could not be read. */
  linkUnreadable?: boolean;
  /** The host waited a full minute for the box, which is still running. */
  slow: boolean;
  /** The box ended or could not be started. */
  stopped: boolean;
  /** What becomes of a box that ended (the host's word). */
  end: BoxEnd | null;
  /** The host's own words, for Details. */
  error: string | null;
  /** The box answered, but this app could not sign in to it. */
  signInFailed: boolean;
  onRetrySignIn: () => void | Promise<void>;
  onQuit: () => Promise<void>;
  onStartAgain: () => Promise<void>;
  /** Opens the setup, where a new link can be scanned or pasted (a box elsewhere). */
  onChangeBox: () => void;
}) {
  const [late, setLate] = createSignal(false);
  const timer = setTimeout(() => setLate(true), START_SLOW_MS);
  const [stuck, setStuck] = createSignal(false);
  const stuckTimer = setTimeout(() => setStuck(true), START_STUCK_MS);
  onCleanup(() => { clearTimeout(timer); clearTimeout(stuckTimer); });
  const verySlow = () => props.slow || stuck();
  const [retrying, setRetrying] = createSignal(false);
  const state = () => restarting(props.end) ? (verySlow() ? 'slow' as const : 'starting' as const)
    : props.stopped || props.end !== null || (props.error !== null && !props.signInFailed) || (props.remote && props.signInFailed) ? 'failed' as const
    : props.signInFailed ? 'sign-in' as const
    : verySlow() || late() ? 'slow' as const : 'starting' as const;
  /** It ended after it had started, as the line under the title says: never titled as one that did not start. */
  const ran = () => props.end === 'closed' || props.end === 'tries';
  let title!: HTMLHeadingElement;
  // A change for the worse is read out; the first page is not pulled into focus.
  createEffect((before: string | undefined) => {
    const now = state();
    if (before !== undefined && now !== before && (now === 'failed' || now === 'sign-in')) queueMicrotask(() => title.focus({ preventScroll: true }));
    return now;
  });
  return (
    <section class="box-starting" data-box-starting={state()} aria-label={t('startTitle')}>
      <h1 ref={title} tabindex="-1">{t(state() === 'failed' ? (props.remote ? 'startStoppedTitleRemote' : ran() ? 'startEndedTitle' : 'startStoppedTitle') : state() === 'sign-in' ? 'startSignInTitle' : props.remote ? 'startTitleRemote' : 'startTitle')}</h1>
      <p role="status">{props.end !== null && (state() === 'failed' || props.end === 'again') ? boxEndLine(props.end) : t(state() === 'failed' ? (props.linkUnreadable ? 'startLinkUnreadable' : props.remote ? 'startStoppedRemote' : 'startStopped') : state() === 'sign-in' ? 'startSignIn' : state() === 'slow' ? (verySlow() && !props.remote ? 'startVerySlow' : 'startSlow') : 'startSoon')}</p>
      <Show when={state() === 'starting' || state() === 'slow'}><DelayedSpinner /></Show>
      <Show when={state() !== 'starting'}><HelpStatusLine /></Show>
      <Show when={state() === 'sign-in' || (state() === 'failed' && props.remote)}>
        <button type="button" class="primary" data-start-retry disabled={retrying()} onClick={async () => {
          setRetrying(true);
          try { await props.onRetrySignIn(); } finally { setRetrying(false); }
        }}>{t('obTryAgain')}</button>
      </Show>
      <Show when={!props.remote && (state() === 'failed' || (state() === 'slow' && verySlow()))}>
        <Show when={state() === 'failed'} fallback={<QuitButton onQuit={props.onQuit} />}>
          <BoxEndButton end={props.end} primary onStart={props.onStartAgain} onQuit={props.onQuit} />
        </Show>
      </Show>
      <Show when={props.remote && state() !== 'starting'}>
        <button type="button" class="quiet" data-start-change onClick={props.onChangeBox}>{t('obUseDifferentNode')}</button>
      </Show>
      <Show when={(state() === 'failed' || state() === 'sign-in') && props.error}>
        {(error) => <details class="quiet-detail" data-start-detail><summary>{t('uiDetails')}</summary><p class="hint">{hostText(error())}</p></details>}
      </Show>
    </section>
  );
}

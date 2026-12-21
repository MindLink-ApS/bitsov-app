import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import { t as tr } from '../i18n';
import { shownPhase, type CallView } from './call';

/** After this long in one waiting step, the card says the call is taking longer than usual. */
export const LONG_WAIT_MS = 20_000;

/** A call that waits: our offer being sent, ringing, or connecting after an answer. */
export const callWaiting = (v: Pick<CallView, 'phase' | 'interruptedUntil'>): boolean =>
  ['calling', 'ringing', 'connecting'].includes(shownPhase(v));

/**
 * The red button's word. Until they answer the call can still be called off, so it is Cancel
 * (sending the offer, then ringing); from their answer on it is Hang up.
 */
export const callEndButtonKey = (v: Pick<CallView, 'phase'>): 'uiCancel' | 'uiHangUp' =>
  v.phase === 'calling' || v.phase === 'ringing' ? 'uiCancel' : 'uiHangUp';

/** One line once a waiting step has lasted 20 seconds; each step counts from its own start. Display only. */
export function CallLongWait(props: { view: CallView }) {
  const step = createMemo(() => (callWaiting(props.view) ? `${props.view.callId}|${props.view.phase}` : null));
  const [long, setLong] = createSignal(false);
  createEffect(on(step, (key) => {
    setLong(false);
    if (!key) return;
    const timer = setTimeout(() => setLong(true), LONG_WAIT_MS);
    onCleanup(() => clearTimeout(timer));
  }));
  return (
    <Show when={long() && step() !== null}>
      <p class="call-status" role="status" data-call-long-wait>{tr('callLongWait')}</p>
    </Show>
  );
}

/**
 * Under Cancel while a paid-minutes call rings: the offer that made it ring is paid (the ringing
 * step starts only once the host's offer payment succeeded), Cancel sends a paid hangup bounded by
 * the signal price, and no minute is paid before their answer (block 0 is started by the answer).
 * Display only; it names no amount.
 */
export function CallRingingCost(props: { view: CallView; routed: boolean }) {
  const shown = () => props.routed && props.view.outgoing && props.view.phase === 'ringing' && props.view.minutes !== null;
  return (
    <Show when={shown()}>
      <p class="hint" data-call-ringing-cost>{tr('callRingingCancelCost')}</p>
    </Show>
  );
}

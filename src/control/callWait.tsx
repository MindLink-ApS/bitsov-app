import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import { t as tr } from '../i18n';
import { shownPhase, type CallView } from './call';
import { amount } from './format';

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
 * The most Cancel can cost while our call rings: the hangup ceiling sent with the offer, as
 * `amount()` words it (rounded up). Null when the view holds no usable figure: the line is then left out.
 */
export const ringingCancelMax = (v: Pick<CallView, 'hangupMaxMsat'>): string | null => {
  const max = v.hangupMaxMsat;
  return typeof max === 'number' && Number.isSafeInteger(max) && max > 0 ? amount(max, 'up') : null;
};

/**
 * Under Cancel while a paid-minutes call rings: the offer that made it ring is paid (the ringing
 * step starts only once the host's offer payment succeeded), no minute is paid before their answer
 * (block 0 is started by the answer), and Cancel sends a paid hangup bounded by the ceiling sent
 * with the offer (`hangupMaxMsat`, the signal price plus its routing-fee cap). Display only.
 */
export function CallRingingCost(props: { view: CallView; routed: boolean }) {
  const shown = () => props.routed && props.view.outgoing && props.view.phase === 'ringing' && props.view.minutes !== null;
  return (
    <Show when={shown()}>
      <p class="hint" data-call-ringing-cost>{tr('callRingingCancelCost')}</p>
      <Show when={ringingCancelMax(props.view)}>
        {(max) => <p class="hint" data-call-ringing-max>{tr('callRingingCancelMax', max())}</p>}
      </Show>
    </Show>
  );
}

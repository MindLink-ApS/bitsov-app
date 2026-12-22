import { createEffect, For, on, onCleanup, Show } from 'solid-js';
import { t } from '../i18n';
import { clock } from './format';
import type { DoNotRing, DoNotRingKind } from './doNotRing';

const CHOICES = [
  { kind: 'hour', label: 'doNotRingHour' },
  { kind: 'morning', label: 'doNotRingMorning' },
  { kind: 'manual', label: 'doNotRingManual' },
] as const satisfies readonly { kind: DoNotRingKind; label: string }[];

/** What the app says while "Ring ikke" is on, with the one press that ends it. */
export function doNotRingLine(state: NonNullable<ReturnType<DoNotRing['state']>>): string {
  return state.until === null ? t('doNotRingOnManual') : t('doNotRingOnUntil', clock(state.until));
}

/** Settings: "Ring ikke" for an hour, until 7 in the morning, or until I let calls ring again. */
export function DoNotRingSettings(props: { doNotRing: DoNotRing }) {
  const d = props.doNotRing;
  return <section class="panel" data-do-not-ring-settings>
    <h3>{t('doNotRingTitle')}</h3>
    <p class="hint">{t('doNotRingHint')}</p>
    <div class="row">
      <For each={CHOICES}>{c =>
        <button type="button" class="soft" data-do-not-ring-choice={c.kind} aria-pressed={d.state()?.kind === c.kind}
          onClick={() => d.set(c.kind)}>{t(c.label)}</button>}
      </For>
    </div>
    <Show when={d.state()}>{s =>
      <p role="status">{doNotRingLine(s())}{' '}
        <button type="button" class="link" onClick={() => d.clear()}>{t('doNotRingEnd')}</button>
      </p>}
    </Show>
  </section>;
}

/** The line in the app while "Ring ikke" is on, wherever the person is, with one press to end it. */
export function DoNotRingOn(props: { doNotRing: DoNotRing }) {
  return <Show when={props.doNotRing.state()}>{s =>
    <p class="ok-note intro-notice" role="status" data-do-not-ring-on>
      {doNotRingLine(s())}{' '}
      <button type="button" class="link" data-do-not-ring-end onClick={() => props.doNotRing.clear()}>{t('doNotRingEnd')}</button>
    </p>}
  </Show>;
}

/** The host's menu-bar item (Mac, window hidden) asks for this: `hour` or `off`. */
export const DO_NOT_RING_EVENT = 'do-not-ring';
type HostLink = {
  invoke: (cmd: 'tray_ring_state', args: { on: boolean }) => Promise<unknown>;
  listen: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;
};

/**
 * The Mac menu-bar item says "Ring ikke i en time" or "Lad det ringe igen", as calls ring or not here,
 * and its press asks for one or the other. The choice itself lives on this page (`doNotRing.ts`).
 * It never touches a call.
 */
export function linkDoNotRingToMenuBar(d: DoNotRing, host: HostLink): void {
  createEffect(on(() => d.on(), (quiet) => { void Promise.resolve().then(() => host.invoke('tray_ring_state', { on: quiet })).catch(() => { /* The item keeps its last words. */ }); }));
  let stop: (() => void) | null = null;
  let gone = false;
  void Promise.resolve().then(() => host.listen(DO_NOT_RING_EVENT, (e) => {
    if (e.payload === 'hour') d.set('hour');
    else if (e.payload === 'off') d.clear();
  })).then((un) => { if (gone) un(); else stop = un; }).catch(() => { /* No menu-bar item to listen to. */ });
  onCleanup(() => { gone = true; stop?.(); });
}

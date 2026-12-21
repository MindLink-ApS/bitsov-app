import { t as tr } from '../i18n';
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';

/**
 * Mount only while loading. Fast operations never flash a spinner.
 * `class` replaces the spinner's own look; `decorative` marks an icon beside
 * text that already says what is happening (hidden from assistive tech).
 * `label` puts visible words beside it, saying only what is awaited.
 */
export function DelayedSpinner(props: { small?: boolean; class?: string; decorative?: boolean; label?: string }) {
  const [visible, setVisible] = createSignal(false);
  onMount(() => {
    const timer = setTimeout(() => setVisible(true), 600);
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Show when={visible()}>
      <Show when={props.label} fallback={<Show when={props.decorative} fallback={<span class={props.class ?? (props.small ? 'spinner small' : 'spinner')} role="status" aria-label={tr('caLoading')} />}>
        <span class={props.class ?? 'spinner'} aria-hidden="true" data-delayed-spinner />
      </Show>}>
        <span class="spinner-words" role="status" data-spinner-words>
          <span class={props.class ?? 'spinner small'} aria-hidden="true" data-delayed-spinner />
          <span>{props.label}</span>
        </span>
      </Show>
    </Show>
  );
}

/**
 * Placeholder rows in the shape of the chat list (initials circle, two lines),
 * after the same delay as the spinner. One "Loading" status for assistive tech;
 * the rows themselves are decorative. Static under reduced motion.
 */
export function DelayedSkeletonRows(props: { count?: number }) {
  const [visible, setVisible] = createSignal(false);
  onMount(() => {
    const timer = setTimeout(() => setVisible(true), 600);
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Show when={visible()}>
      <div class="skeleton-rows" role="status" aria-label={tr('caLoading')} data-skeleton-rows>
        <For each={Array.from({ length: props.count ?? 3 }, (_, i) => i)}>
          {() => (
            <span class="skeleton-row" aria-hidden="true">
              <span class="sk-avatar" />
              <span class="sk-lines"><span class="sk-line" /><span class="sk-line short" /></span>
            </span>
          )}
        </For>
      </div>
    </Show>
  );
}

import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { t } from '../i18n';

/**
 * The recovery words are plain text in the window, so anyone who sees the screen sees them: a call with
 * screen sharing, a recording, someone behind the chair. The app cannot keep them out of a sharing and never
 * says it does. It asks first, puts nothing of the words in the page before the answer, and takes them out
 * again when the owner goes to another window.
 */
export function createWordsCover(showing: () => boolean) {
  const [cover, setCover] = createSignal<'before' | 'away' | null>('before');
  const leave = () => { if (showing() && cover() === null) setCover('away'); };
  const hidden = () => { if (document.hidden) leave(); };
  onMount(() => { window.addEventListener('blur', leave); document.addEventListener('visibilitychange', hidden); });
  onCleanup(() => { window.removeEventListener('blur', leave); document.removeEventListener('visibilitychange', hidden); });
  // Every phrase starts covered, a second one too.
  createEffect(on(showing, (on) => { if (!on) setCover('before'); }));
  return { cover, show: () => setCover(null) };
}

/** Where words are typed: the same question, and nothing to press. */
export const ScreenSeen = () => <p class="hint" data-screen-seen>{t('obScreenSeen')}</p>;

/** Instead of the words, until the owner says nobody else sees the screen. */
export function WordsCovered(props: { why: 'before' | 'away'; count: number; busy: boolean; onShow: () => void; /** The whole page, with its own title. */ page?: boolean }) {
  const title = () => props.why === 'away' ? t('obWordsCovered') : t('obWordsComing', props.count);
  return <>
    <Show when={props.page} fallback={<><h3>{title()}</h3><p data-screen-seen>{t('obScreenSeen')}</p></>}>
      <header class="ob-head"><h1 tabindex="-1">{title()}</h1><p class="lede" data-screen-seen>{t('obScreenSeen')}</p></header>
    </Show>
    {/* It can stand where the button of the page before stood: a double click there does not answer this. */}
    <button type="button" class={props.page ? 'primary' : undefined} data-words-show disabled={props.busy} onClick={(e) => { if (e.detail <= 1) props.onShow(); }}>{t('obShowWords')}</button>
  </>;
}

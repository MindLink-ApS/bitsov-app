import { createSignal, createUniqueId, For, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { t, type CopyKey } from '../i18n';

/**
 * Plain answers to the questions people ask whoever set up their box. No links
 * out, no contact, no promise of money back: what is true today, in words.
 * The same words show in Settings → Help and, before the app opens, over the
 * step someone is on (that step and its fields stay as they were).
 */
export const HELP_SECTIONS: { title: CopyKey; body: CopyKey; id: string }[] = [
  { id: 'lost', title: 'helpLostTitle', body: 'helpLost' },
  { id: 'new-phone', title: 'helpNewPhoneTitle', body: 'helpNewPhone' },
  { id: 'new-box', title: 'helpNewBoxTitle', body: 'helpNewBox' },
  { id: 'cost', title: 'helpCostTitle', body: 'helpCost' },
];
/** Every key the Help page shows: the guard reads exactly these. */
export const HELP_KEYS: CopyKey[] = ['helpTitle', 'helpLede', ...HELP_SECTIONS.flatMap((s) => [s.title, s.body])];

export function HelpPage(props: { headingId?: string }) {
  return (
    <section class="panel help-page" data-help-page aria-labelledby={props.headingId}>
      <h3 id={props.headingId}>{t('helpTitle')}</h3>
      <p class="hint">{t('helpLede')}</p>
      <For each={HELP_SECTIONS}>
        {(s) => (
          <div class="help-section" data-help-section={s.id}>
            <h4>{t(s.title)}</h4>
            <p>{t(s.body)}</p>
          </div>
        )}
      </For>
    </section>
  );
}

/**
 * "Help" after a line that says to ask whoever set up the box. It opens the
 * Help page over the current screen and closes back to it: nothing underneath
 * is unmounted, so a step in progress keeps its place and what was typed.
 */
export function HelpLink() {
  const [open, setOpen] = createSignal(false);
  const headingId = createUniqueId();
  let opener: HTMLButtonElement | undefined;
  const close = () => { setOpen(false); opener?.focus(); };
  return (
    <>
      {' '}
      <button type="button" class="link" data-help-open ref={opener} aria-haspopup="dialog" onClick={() => setOpen(true)}>{t('helpOpen')}</button>
      <Show when={open()}>
        <Portal>
          <HelpOverlay headingId={headingId} onClose={close} />
        </Portal>
      </Show>
    </>
  );
}

function HelpOverlay(props: { headingId: string; onClose: () => void }) {
  let close!: HTMLButtonElement;
  onMount(() => {
    close.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); props.onClose(); } };
    document.addEventListener('keydown', key);
    onCleanup(() => document.removeEventListener('keydown', key));
  });
  return (
    <div class="info-scrim help-overlay" role="dialog" aria-modal="true" aria-labelledby={props.headingId} data-help-overlay>
      <div class="info-modal help-overlay-card">
        <HelpPage headingId={props.headingId} />
        <div class="form-actions">
          <button type="button" class="primary" data-help-close ref={close} onClick={() => props.onClose()}>{t('uiClose')}</button>
        </div>
      </div>
    </div>
  );
}

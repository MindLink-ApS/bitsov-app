import { createUniqueId, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { t } from '../i18n';

/** A dialog on top of everything: its Escape closes only it, Tab stays inside, and what is behind is inert until it closes. */
export function holdBehind(root: HTMLElement, onClose: () => void) {
  const key = (e: KeyboardEvent) => {
    // Help opened from here lies on top and has the keys until it closes.
    if (root.closest('[inert]')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const items = [...root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.hasAttribute('disabled'));
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at === items.length - 1 ? 0 : at + 1);
    e.preventDefault(); items[next].focus();
  };
  document.addEventListener('keydown', key, true);
  const host = root.parentElement;
  const behind = [...document.body.children].filter((n) => n !== host && !n.hasAttribute('inert'));
  behind.forEach((n) => n.setAttribute('inert', ''));
  onCleanup(() => {
    document.removeEventListener('keydown', key, true);
    behind.forEach((n) => n.removeAttribute('inert'));
  });
}

/** A short explanation behind a quiet line: from the bottom edge on a phone, in the middle on a computer. */
export function Sheet(props: { title: string; onClose: () => void; children: JSX.Element }) {
  const heading = createUniqueId();
  let root!: HTMLDivElement;
  let title!: HTMLHeadingElement;
  const opener = document.activeElement as HTMLElement | null;
  // The heading, not a button: a focused button would wear a ring nobody asked for, and the name is read first.
  onMount(() => { title.focus(); holdBehind(root, () => props.onClose()); });
  onCleanup(() => queueMicrotask(() => { if (opener?.isConnected) opener.focus(); }));
  return <Portal>
    <div ref={root} class="info-scrim sheet-scrim" role="dialog" aria-modal="true" aria-labelledby={heading} data-sheet
      on:click={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div class="info-modal sheet">
        <header class="sheet-head">
          <h2 id={heading} ref={title} tabindex={-1}>{props.title}</h2>
          <button type="button" class="sheet-close" data-sheet-close aria-label={t('uiClose')} onClick={() => props.onClose()}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19" /></svg>
          </button>
        </header>
        {props.children}
      </div>
    </div>
  </Portal>;
}

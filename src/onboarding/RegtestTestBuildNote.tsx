import { onCleanup, onMount } from 'solid-js';
import { t } from '../i18n';

/** Marks a debug `regtest-test` build. While it is shown, the document root
 * reserves a row for it and the active screen takes only the remaining height
 * (styles.css, `data-regtest-note`). Fixed full-screen surfaces (Wallet, the
 * phone Starter layer) start below it, using the note's measured height. */
export function RegtestTestBuildNote() {
  let note: HTMLParagraphElement | undefined;
  onMount(() => {
    const root = document.documentElement;
    root.dataset.regtestNote = 'true';
    const measure = () => { if (note) root.style.setProperty('--regtest-note-h', `${note.getBoundingClientRect().height}px`); };
    measure();
    if (typeof ResizeObserver === 'function' && note) {
      const observer = new ResizeObserver(measure);
      observer.observe(note);
      onCleanup(() => observer.disconnect());
    }
  });
  onCleanup(() => {
    delete document.documentElement.dataset.regtestNote;
    document.documentElement.style.removeProperty('--regtest-note-h');
  });
  return <p ref={note} class="regtest-test-build" role="status" data-regtest-test-build>{t('obRegtestTestBuild')}</p>;
}

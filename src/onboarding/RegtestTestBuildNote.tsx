import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import { t } from '../i18n';
import { Sheet } from '../control/sheet';
import { setTestStripShown } from '../control/testMoney';

/** Marks a debug `regtest-test` build: one thin line on every screen, with the whole text behind a tap. While it is shown, the document root
 * reserves a row for it and the active screen takes only the remaining height
 * (styles.css, `data-regtest-note`). Fixed full-screen surfaces (Wallet, the
 * phone Starter layer) start below it, using the note's measured height. */
export function RegtestTestBuildNote() {
  let note: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);
  onMount(() => {
    const root = document.documentElement;
    root.dataset.regtestNote = 'true';
    setTestStripShown(true);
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
    setTestStripShown(false);
    document.documentElement.style.removeProperty('--regtest-note-h');
  });
  return <>
    <button type="button" ref={note} class="test-line" data-regtest-test-build aria-haspopup="dialog" onClick={() => setOpen(true)}><span>{t('testMoneyMark')}</span></button>
    <Show when={open()}>
      <Sheet title={t('testMoneyMark')} onClose={() => setOpen(false)}>
        <p>{t('obTestBuild')}</p>
        <div class="sheet-rows">
          <details>
            <summary>{t('phoneTechnical')}</summary>
            <p class="hint" data-regtest-test-build-more>{t('obRegtestTestBuild')}</p>
          </details>
        </div>
      </Sheet>
    </Show>
  </>;
}

import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import { t } from '../i18n';
import { Sheet } from '../control/sheet';
import { mainnetBanner, mainnetSays } from '../control/testMoney';

/** A build note on every screen. While it is shown, the document root
 * reserves a row for it and the active screen takes only the remaining height
 * (styles.css, `data-regtest-note`). Fixed full-screen surfaces (Wallet, the
 * phone Starter layer) start below it, using the note's measured height. */
function useBuildNote(note: () => HTMLElement | undefined, mainnet: boolean) {
  onMount(() => {
    const root = document.documentElement;
    root.dataset.regtestNote = 'true';
    if (mainnet) root.dataset.mainnetNote = 'true';
    const measure = () => { const el = note(); if (el) root.style.setProperty('--regtest-note-h', `${el.getBoundingClientRect().height}px`); };
    measure();
    const el = note();
    if (typeof ResizeObserver === 'function' && el) {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    }
  });
  onCleanup(() => {
    delete document.documentElement.dataset.regtestNote;
    delete document.documentElement.dataset.mainnetNote;
    document.documentElement.style.removeProperty('--regtest-note-h');
  });
}

/** Marks a debug `regtest-test` build: one thin line on every screen, with the whole text behind a tap. */
export function RegtestTestBuildNote() {
  let note: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);
  useBuildNote(() => note, false);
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

/** Marks the mainnet beta on every screen: what the box itself says its money is (testMoney.tsx). A sentence, whole: never the thin test line. */
export function MainnetBetaNote(props: { refused?: boolean }) {
  let note: HTMLParagraphElement | undefined;
  useBuildNote(() => note, true);
  return <p ref={note} class="real-money-banner" role="status" data-mainnet-beta={mainnetSays(props.refused)}>{mainnetBanner(props.refused)}</p>;
}

import { onCleanup, onMount } from 'solid-js';
import { t } from '../i18n';

/** A build note on every screen. While it is shown, the document root
 * reserves a row for it and the active screen takes only the remaining height
 * (styles.css, `data-regtest-note`). Fixed full-screen surfaces (Wallet, the
 * phone Starter layer) start below it, using the note's measured height. */
function BuildNote(props: { mainnet?: boolean }) {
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
  return props.mainnet
    ? <p ref={note} class="regtest-test-build mainnet-beta-build" role="status" data-mainnet-beta>{t('obMainnetBeta')}</p>
    : <p ref={note} class="regtest-test-build" role="status" data-regtest-test-build>{t('obRegtestTestBuild')}</p>;
}

/** Marks a debug `regtest-test` build. */
export function RegtestTestBuildNote() {
  return <BuildNote />;
}

/** Marks the mainnet beta build: sats there are real. */
export function MainnetBetaNote() {
  return <BuildNote mainnet />;
}

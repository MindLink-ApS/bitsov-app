import { onCleanup, onMount } from 'solid-js';
import { t } from '../i18n';

/** Marks a debug `regtest-test` build. While it is shown, the document root
 * reserves a row for it and the active screen takes only the remaining height
 * (styles.css, `data-regtest-note`). */
export function RegtestTestBuildNote() {
  onMount(() => { document.documentElement.dataset.regtestNote = 'true'; });
  onCleanup(() => { delete document.documentElement.dataset.regtestNote; });
  return <p class="regtest-test-build" role="status" data-regtest-test-build>{t('obRegtestTestBuild')}</p>;
}

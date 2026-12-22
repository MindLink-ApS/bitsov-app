import { createSignal, Show } from 'solid-js';
import { t } from '../i18n';

/** Quits BitSov as Cmd-Q does, box first. For a box on this computer that did not start or has stopped. */
export function QuitButton(props: { onQuit: () => Promise<void>; primary?: boolean }) {
  const [failed, setFailed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  return <>
    <button type="button" class={props.primary ? 'primary' : 'soft'} data-app-quit disabled={busy()} onClick={async () => {
      setBusy(true); setFailed(false);
      try { await props.onQuit(); } catch { setFailed(true); setBusy(false); }
    }}>{t('quitBitsov')}</button>
    <Show when={failed()}><span class="err-note" role="alert">{t('quitByHand')}</span></Show>
  </>;
}

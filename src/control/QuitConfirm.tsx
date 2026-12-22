import { t as tr } from '../i18n';
import { onCleanup, onMount, Show } from 'solid-js';
import { onEscape } from './escapeStack';
import { inertOutside } from './modalInert';

/**
 * The one question before BitSov quits: about a call ("You are in a call with X.
 * Closing BitSov drops the call. Close anyway?"), about a message that is not
 * sent, or about both at once. On the Mac, where a close hides the window and
 * BitSov keeps running, a close asks to end the call and hide the window instead.
 * A real modal: everything behind it is inert while it is open (so Tab cannot
 * leave it), Escape or the scrim means Stay, and closing it returns focus to
 * whatever had it before. It opens as a native modal dialog, so it sits above a
 * spending sheet that is already open (those are native modals too) instead of
 * under it.
 */
export function QuitConfirm(props: { name: string | null; unsent?: boolean; keepRunning?: boolean; /** Calls beside this one that ring now and become missed calls. */ others?: number; onStay: () => void; onClose: () => void }) {
  let layer!: HTMLDialogElement;
  const opener = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
  onMount(() => {
    // The newest native modal is the top one: this question wins over any sheet behind it.
    if (typeof layer.showModal === 'function' && !layer.open) layer.showModal();
    const release = inertOutside(layer, '[data-quit-keep]');
    layer.querySelector<HTMLElement>('[data-quit-stay]')?.focus();
    const stopEscape = onEscape(() => props.onStay());
    onCleanup(() => {
      stopEscape();
      release();
      if (layer.open) layer.close();
      if (opener && opener.isConnected && opener !== document.body) opener.focus();
    });
  });
  return (
    <dialog ref={layer} class="quit-layer" data-quit-layer role="alertdialog" aria-labelledby="quit-confirm-text" aria-describedby={props.keepRunning && props.others ? 'quit-confirm-others' : undefined}
      onCancel={(e) => { e.preventDefault(); props.onStay(); }}>
      <div class="settings-scrim open" data-quit-scrim onClick={() => props.onStay()} />
      <div class="panel quit-confirm" data-quit-confirm>
        <p id="quit-confirm-text">{props.keepRunning && props.name !== null ? tr('quitHideDuringCall', props.name) : props.name === null ? tr('quitUnsent') : props.unsent ? tr('quitCallAndUnsent', props.name) : tr('quitDuringCall', props.name)}</p>
        <Show when={props.keepRunning && props.others}>
          {(n) => <p id="quit-confirm-others" data-quit-others>{n() === 1 ? tr('quitOtherCall') : tr('quitOtherCalls', n())}</p>}
        </Show>
        <div class="row" style={{ 'justify-content': 'flex-end', gap: 'var(--s-2)' }}>
          <button type="button" class="quiet" data-quit-stay onClick={() => props.onStay()}>{tr(props.unsent ? 'quitStay' : 'quitStayInCall')}</button>
          <button type="button" class="danger" data-quit-yes onClick={() => props.onClose()}>{tr(props.keepRunning ? 'quitEndAndHide' : props.unsent ? 'quitAnyway' : 'quitCloseAndDrop')}</button>
        </div>
      </div>
    </dialog>
  );
}

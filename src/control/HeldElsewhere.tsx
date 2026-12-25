import { Show, createEffect, createSignal, on } from 'solid-js';
import { t } from '../i18n';
import { asActionError } from './state';
import { Sheet } from './sheet';
import { SoftError } from './SoftError';
import type { ActionError } from './types';

/** A payment that was refused because another box may have paid it: what holds it can be let go of by name. */
export const heldElsewhere = (e: ActionError): boolean => e.code === 'not_dispatched' && e.reason === 'another_box' && !!e.pending_id;

/** The way on when that box is gone: the person lets it go, knowing the price. Nothing is sent from here. */
export function HeldElsewhere(props: { held: ActionError | null; letGo: (name: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(on(() => props.held, () => setError(null)));
  const close = () => { if (!busy()) props.onClose(); };
  const letGo = async (name: string) => {
    if (busy()) return;
    setBusy(true); setError(null);
    try { await props.letGo(name); props.onClose(); } catch (e) { setError(asActionError(e).message); } finally { setBusy(false); }
  };
  return <Show when={props.held}>
    {(held) => <Sheet title={t('heldElsewhereTitle')} onClose={close}>
      <p data-held-elsewhere={held().pending_id}>{held().message}</p>
      <p class="hint">{t('heldElsewhereRisk')}</p>
      <Show when={error()}>{(e) => <SoftError message={e()} />}</Show>
      <button type="button" class="phone-wide" data-held-keep disabled={busy()} onClick={close}>{t('heldElsewhereKeep')}</button>
      <button type="button" class="phone-wide quiet" data-held-let-go disabled={busy()} onClick={() => void letGo(held().pending_id!)}>{t('heldElsewhereLetGo')}</button>
    </Sheet>}
  </Show>;
}

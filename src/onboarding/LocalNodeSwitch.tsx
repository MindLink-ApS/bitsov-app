import { t } from '../i18n';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createSignal, on, Show } from 'solid-js';
import { SoftError } from '../control/SoftError';
import { mainnetBuild } from '../control/testMoney';

/** Only changes the next startup; the live connection and trust stay remote. */
/**
 * `remoteOnly`: an app that runs no box here. There is no "this Mac instead"; removing the connection
 * is an act of its own, and asks first: it says that the money stays on the box. The app for real
 * bitcoin is such an app by its build, whatever the caller passes. `onForget(true)`: the person was
 * asked and said yes; the host of such an app forgets nothing without it.
 */
export function LocalNodeSwitch(props: { onForget: (asked?: boolean) => Promise<void>; disabled?: boolean; remoteRevision?: number; remoteOnly?: boolean }) {
  const remoteOnly = () => props.remoteOnly === true || mainnetBuild();
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(busy);
  const [forgotten, setForgotten] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(on(() => props.remoteRevision, () => {
    setForgotten(false);
    setError(null);
  }));
  const forget = async (asked = false) => {
    if (busy() || forgotten() || props.disabled) return;
    setBusy(true);
    setError(null);
    try {
      await (asked ? props.onForget(true) : props.onForget());
      setForgotten(true);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return <Show when={!remoteOnly()} fallback={
    <div class="local-node-switch">
      <Show when={!forgotten()} fallback={<p class="hint" role="status">{t('obConnectionRemoved')}</p>}>
        <Show when={asking()} fallback={<button type="button" class="quiet" data-remove-connection disabled={props.disabled} onClick={() => setAsking(true)}>{t('obRemoveConnection')}</button>}>
          <div role="group" aria-label={t('obRemoveConnection')} data-remove-connection-asks>
            <p>{t('obRemoveConnectionAsks')}</p>
            <div class="form-actions">
              <button type="button" class="primary soft" data-remove-connection-keep disabled={busy()} onClick={() => setAsking(false)}>{t('obRemoveConnectionKeep')}</button>
              <button type="button" class="danger soft" data-remove-connection-yes disabled={busy() || props.disabled} onClick={() => void forget(true)}>{t(busy() ? 'obForgettingLink' : 'obRemoveConnectionYes')}</button>
            </div>
          </div>
        </Show>
      </Show>
      <Show when={error()}><SoftError message={error()!} /></Show>
    </div>
  }><div class="local-node-switch">
    <button type="button" class="quiet" data-use-local disabled={busy() || forgotten() || props.disabled} onClick={() => void forget()}>
      {busy() ? t('obForgettingLink') : t('obUseMac')}
    </button>
    <p class="hint">{t('obSeparateWallet')}</p>
    <Show when={forgotten()}>
      <p class="hint" role="status">{t('obRemoteForgotten')}</p>
    </Show>
    <Show when={error()}><SoftError message={error()!} /></Show>
  </div></Show>;
}

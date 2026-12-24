import { t } from '../i18n';
import { usePairingActivity } from '../pairingActivity';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { Onboarding } from './Onboarding';
import { INITIAL_PAIRING } from './pairing';
import type { RemoteImportView, RemotePreviewView } from '../control/source';
import { shortId } from '../control/format';

/** Settings → Node, remote only: replace this app's node with another one.
 *  Like first-run connect it attaches after an explicit confirmation. */
export function PairAnotherNode(props: {
  currentNodeId: () => string | null | undefined;
  currentHostedBy?: () => string | null | undefined;
  onPreview: (link: string) => Promise<RemotePreviewView>;
  onReplace: (link: string, compared: string) => Promise<RemoteImportView>;
  onScan?: () => Promise<string>;
  mobile?: boolean;
  phone?: boolean;
  /** A phone goes on in its own pairing flow, which asks before it switches. */
  onPhoneFlow?: () => void;
  /** A payment of the box in use has no final result yet. */
  openPayment?: () => boolean;
  /** A switch ended before the new box was confirmed: the old one is in use again. */
  undone?: () => boolean;
}) {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(busy);
  const [saved, setSaved] = createSignal<RemoteImportView | null>(null);
  const [stillOld, setStillOld] = createSignal(false);
  createEffect(() => { if (props.undone?.()) setSaved(null); });
  const [pending, setPending] = createSignal<{ view: RemotePreviewView; answer: (ok: boolean) => void } | null>(null);
  const answer = (ok: boolean) => {
    const asked = pending();
    if (!asked) return;
    setPending(null);
    asked.answer(ok);
  };
  onCleanup(() => answer(false));
  const confirm = (view: RemotePreviewView) => new Promise<boolean>(resolve => {
    answer(false);
    setPending({ view, answer: resolve });
  });
  // An open question is not work in flight: closing answers it with Cancel.
  const close = () => {
    if (busy() && pending() === null) return;
    answer(false);
    setBusy(false);
    setOpen(false);
  };
  const currentLabel = () => {
    const id = props.currentNodeId();
    const host = props.currentHostedBy?.();
    const name = id ? t('obSwitchNamed', shortId(id)) : t('obSwitchCurrent');
    return host ? `${name} ${t('obHostedByParenthesis')} ${host})` : name;
  };

  return <div class="pair-another-node" data-pair-another>
    <Show when={open()} fallback={<>
      <button type="button" class="quiet" data-pair-another-open disabled={saved() !== null} onClick={() => { if (props.onPhoneFlow) props.onPhoneFlow(); else setOpen(true); }}>{t('obPairAnother')}</button>
      <Show when={saved()} fallback={<p class="hint">{t('obSwitchNodeHint')}</p>}>
        <p class="hint" role="status" data-pair-another-saved>{t('obNewNodeSaved')}</p>
      </Show>
    </>}>
      <Onboarding
        status={() => ({ ready: false, node_id: null, error: null })}
        pairing={() => INITIAL_PAIRING}
        trustAck={() => false}
        onRetry={() => {}}
        selectedTarget="network"
        formOnly
        pairingInputId="pair-another-link"
        onPreviewRemote={link => props.onPreview(link)}
        confirmImport={confirm}
        onImportRemote={async (link, compared) => {
          setStillOld(false);
          try {
            const result = await props.onReplace(link, compared);
            setSaved(result);
            return result;
          } catch (error) { setStillOld(true); throw error; }
        }}
        onBusyChange={setBusy}
        onScanRemote={props.onScan}
        mobile={props.mobile}
        phone={props.phone}
      />
      <Show when={stillOld() && !pending()}><p class="hint" role="status" data-pair-another-still-old>{t('obSwitchStill')}</p></Show>
      <Show when={pending()}>{asked => (
        <div class="panel pairing" role="alertdialog" aria-labelledby="pair-another-title" data-pair-another-confirm>
          <h2 id="pair-another-title">{t('switchTitle')}</h2>
          <p><bdi data-pair-another-current>{currentLabel()}</bdi>{' '}{t('obSwitchStops')}</p>
          <p>{t('obSwitchNew')}{' '}<bdi>{asked().view.endpoint}</bdi>{t('obSwitchFingerprint')}{' '}<bdi>{asked().view.node_id_fingerprint}</bdi>.</p>
          <p>{t('obSwitchStays')}</p>
          <Show when={props.openPayment?.()}><p data-switch-open-payment>{t('obSwitchOpenPayment')}</p></Show>
          <p class="hint">{t('obSwitchNothingYet')}</p>
          <div class="form-actions">
            <button type="button" class="primary" data-pair-another-confirm-yes onClick={() => answer(true)}>{t('switchYes')}</button>
            <button type="button" class="quiet" data-pair-another-confirm-no onClick={() => answer(false)}>{t('switchNo')}</button>
          </div>
        </div>
      )}</Show>
      <button type="button" class="quiet" data-pair-another-close disabled={busy() && pending() === null} onClick={close}>{t('obClose')}</button>
    </Show>
  </div>;
}

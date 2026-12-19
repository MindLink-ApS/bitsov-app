import { t } from '../i18n';
import { HelpLink } from '../control/HelpPage';
import { createSignal, Show } from 'solid-js';
import { onboardingDiagnostic } from './pairing';

/**
 * A fresh Mac: nothing exists until the owner asks for it. Either button
 * creates the box; the second one then opens the restore form instead of
 * making new recovery words.
 */
export function LocalNodeSetup(props: {
  onConfirm: () => Promise<void>;
  onIntent?: (intent: 'create' | 'restore' | null) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const confirm = async (intent: 'create' | 'restore') => {
    if (busy()) return;
    setBusy(true); setError(null);
    try {
      props.onIntent?.(intent);
      await props.onConfirm();
    }
    catch (e) { props.onIntent?.(null); setError(String(e)); }
    finally { setBusy(false); }
  };
  return <div class="panel" data-local-setup data-create-or-restore aria-busy={busy()}>
    <h2>{t('obSetUpMacTitle')}</h2>
    <p>{t('obSetUpMacShort')}</p>
    <details class="node-details" data-setup-details>
      <summary>{t('obSetUpDetails')}</summary>
      <p>{t('obNothingCreated')}{' '}{t('obSetUpMacExplain')}</p>
    </details>
    <Show when={error()}><p class="error" role="alert">{onboardingDiagnostic(error()!, t('obPairingLinkHelp'))}</p><p class="hint" data-help-after-error><HelpLink /></p></Show>
    <button type="button" class="primary" data-local-setup-confirm disabled={busy()} onClick={() => void confirm('create')}>
      {busy() ? t('obSettingUpMac') : t('obSetUpMacConfirm')}
    </button>
    <button type="button" class="quiet" data-local-setup-restore disabled={busy()} onClick={() => void confirm('restore')}>
      {t('obSetUpMacHaveWords')}
    </button>
  </div>;
}

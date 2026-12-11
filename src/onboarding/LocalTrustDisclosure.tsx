import type { ParentProps } from 'solid-js';
import { t } from '../i18n';

/** Gate G6 local-trust disclosure for a box running on this Mac. */
export function LocalTrustDisclosure(props: ParentProps<{ 'data-gate': string; address?: string }>) {
  return (
    <section class="panel disclosure" data-gate={props['data-gate']}>
      <h2>{t('obLocalTrustTitle')}</h2>
      <p>{t('obLocalTrustAwake')}</p>
      <p>{t('obLocalTrustPrograms')}</p>
      <details class="node-details" data-local-trust-address>
        <summary>{t('obLocalTrustDetails')}</summary>
        <p>{t('obLocalTrustAddress')} <code>{props.address ?? '127.0.0.1'}</code></p>
      </details>
      <p>{t('obTrustKeysStay')}</p>
      {props.children}
    </section>
  );
}

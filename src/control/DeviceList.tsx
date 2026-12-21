import { createResource, For, Match, Show, Switch } from 'solid-js';
import { language, t } from '../i18n';
import type { DeviceKeysView } from './ownerApproval';

export type DeviceKind = 'computer' | 'phone' | 'tablet';

const KIND = { computer: 'devKindComputer', phone: 'devKindPhone', tablet: 'devKindTablet' } as const;

const addedOn = (secs: number) =>
  new Date(secs * 1000).toLocaleDateString(language() === 'da' ? 'da-DK' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Read only: the devices the box knows for this pairing (`GET /pair/device-keys`),
 * by name, kind and the day each was added. The box answers that route with this
 * pairing's own keys only, so every row is this device and its kind is this
 * platform's; other devices are counted, not listed. Nothing here removes a
 * device, and no key or id is shown.
 */
export function DeviceList(props: { load: () => Promise<DeviceKeysView>; kind: DeviceKind }) {
  const [keys] = createResource(() => props.load());
  const count = () => keys()?.owner_device_count ?? 0;
  return (
    <section class="panel device-list" data-device-list>
      <h3>{t('devListTitle')}</h3>
      <Switch>
        <Match when={keys.error}><p class="hint" role="status" data-device-read-error>{t('devReadError')}</p></Match>
        <Match when={keys()}>
          {(view) => (
            <>
              <Show when={view().device_keys.length} fallback={<p class="hint">{t('devNone')}</p>}>
                <ul class="device-rows">
                  <For each={view().device_keys}>
                    {(k) => (
                      <li data-device-row>
                        <strong>{k.name?.trim() || t('devNoName')}</strong>
                        {' · '}{t(KIND[props.kind])}
                        {' · '}{t('devAdded', addedOn(k.registered_at))}
                        {' · '}<span data-device-this>{t('devThis')}</span>
                      </li>
                    )}
                  </For>
                </ul>
                <p class="hint">{t('devOnlyThis')}</p>
              </Show>
              <Show when={count() >= 1}>
                <p class="hint" data-device-owner-count>{count() === 1 ? t('devOwnerCountOne') : t('devOwnerCount', count())}</p>
              </Show>
            </>
          )}
        </Match>
      </Switch>
      <p class="hint" data-device-lost>{t('devLost')}</p>
    </section>
  );
}

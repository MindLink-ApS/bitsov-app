import { createResource, For, Match, Show, Switch } from 'solid-js';
import { language, t } from '../i18n';
import type { DeviceKeysView, PairedDevice } from './ownerApproval';

export type DeviceKind = 'computer' | 'phone' | 'tablet';

const KIND = { computer: 'devKindComputer', phone: 'devKindPhone', tablet: 'devKindTablet' } as const;

const addedOn = (secs: number) =>
  new Date(secs * 1000).toLocaleDateString(language() === 'da' ? 'da-DK' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

type Rows = { rows: PairedDevice[]; all: boolean };

/**
 * Read only: the devices paired to the box (`GET /pair`, through the host's
 * `paired_devices`), by name and the day each was added. An owner device sees
 * every pairing; any other pairing sees only its own row. The box gives no
 * kind for other devices, so the kind shows on this device's row only.
 * If that read fails, the list falls back to this pairing's own keys
 * (`GET /pair/device-keys`) and says only this device is shown.
 * The approver count always comes from device-keys. Nothing here removes a
 * device, and no key or id is shown.
 */
export function DeviceList(props: { loadPaired: () => Promise<PairedDevice[]>; load: () => Promise<DeviceKeysView>; kind: DeviceKind }) {
  const [keys] = createResource(() => props.load());
  const [list] = createResource(async (): Promise<Rows> => {
    try {
      return { rows: await props.loadPaired(), all: true };
    } catch {
      const view = await props.load();
      return { rows: view.device_keys.map((k) => ({ name: k.name ?? '', added_at: k.registered_at, this_device: true })), all: false };
    }
  });
  const count = () => (keys.error ? 0 : keys()?.owner_device_count ?? 0);
  return (
    <section class="panel device-list" data-device-list>
      <h3>{t('devListTitle')}</h3>
      <Switch>
        <Match when={list.error}><p class="hint" role="status" data-device-read-error>{t('devReadError')}</p></Match>
        <Match when={list()}>
          {(view) => (
            <Show when={view().rows.length} fallback={<p class="hint">{t('devNone')}</p>}>
              <ul class="device-rows">
                <For each={view().rows}>
                  {(d) => (
                    <li data-device-row>
                      <strong>{d.name.trim() || t('devNoName')}</strong>
                      <Show when={d.this_device}>{' · '}{t(KIND[props.kind])}</Show>
                      {' · '}{t('devAdded', addedOn(d.added_at))}
                      <Show when={d.this_device}>{' · '}<span data-device-this>{t('devThis')}</span></Show>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={!view().all}><p class="hint" data-device-only-this>{t('devOnlyThis')}</p></Show>
            </Show>
          )}
        </Match>
      </Switch>
      <Show when={count() >= 1}>
        <p class="hint" data-device-owner-count>{count() === 1 ? t('devOwnerCountOne') : t('devOwnerCount', count())}</p>
      </Show>
      <p class="hint" data-device-lost>{t('devLost')}</p>
    </section>
  );
}

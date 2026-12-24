import { createResource, For, Match, Show, Switch } from 'solid-js';
import { language, t } from '../i18n';
import type { DeviceKeysView, PairedDevice } from './ownerApproval';

export type DeviceKind = 'computer' | 'phone' | 'tablet';

const KIND = { computer: 'devKindComputer', phone: 'devKindPhone', tablet: 'devKindTablet' } as const;

const addedOn = (secs: number) =>
  new Date(secs * 1000).toLocaleDateString(language() === 'da' ? 'da-DK' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

type Rows = { rows: PairedDevice[]; all: boolean };

type DeviceReads = { loadPaired: () => Promise<PairedDevice[]>; load: () => Promise<DeviceKeysView>; ownFingerprint: () => string | null; reread?: () => number };

/** The paired devices, or the box's owner devices when that list cannot be read ({@link DeviceList}). */
export function createDeviceRows(props: DeviceReads) {
  const [list] = createResource(() => [props.reread?.() ?? 0] as const, async (): Promise<Rows> => {
    try {
      return { rows: await props.loadPaired(), all: true };
    } catch {
      const view = await props.load();
      const own = props.ownFingerprint()?.toLowerCase() || null;
      return {
        rows: view.device_keys.map((k) => ({ name: k.name ?? '', added_at: k.registered_at, this_device: own !== null && k.fingerprint.toLowerCase() === own })),
        all: false,
      };
    }
  });
  return list;
}

/**
 * Read only: the devices paired to the box (`GET /pair`, through the host's
 * `paired_devices`), by name and the day each was added. An owner device sees
 * every pairing; any other pairing sees only its own row. The box gives no
 * kind for other devices, so the kind shows on this device's row only.
 * If that read fails, the list falls back to the box's owner devices
 * (`GET /pair/device-keys`) and says the full list could not be read. There
 * "this device" is only the row whose fingerprint is this device's own, as
 * `approveWhere` matches it; without a match no row is labelled.
 * The approver count comes from device-keys, and only while device approvals are on. Nothing here removes a
 * device, and no key, fingerprint or id is shown.
 * `reread`: each new value reads the rows and the count again (Settings opened again, or
 * this device enrolled or added one); the last rows stay shown while the new read runs.
 */
export function DeviceList(props: DeviceReads & { kind: DeviceKind }) {
  const [keys] = createResource(() => [props.reread?.() ?? 0] as const, () => props.load());
  const list = createDeviceRows(props);
  // Devices that can approve: only while the box has device approvals on, the same
  // rule first-contact self approval uses (device_approvals 'enabled' + owner_device_count).
  const count = () => {
    const k = keys.error ? undefined : keys();
    return k?.device_approvals === 'enabled' ? k.owner_device_count : 0;
  };
  return (
    <section class="panel device-list" data-device-list>
      <h3>{t('devListTitle')}</h3>
      <Switch>
        <Match when={list.error}><p class="hint" role="status" data-device-read-error>{t('devReadError')}</p></Match>
        <Match when={list()}>
          {(view) => (
            <>
            {/* "No devices" only when the box's own list was read and is empty; a failed read says so instead. */}
            <Show when={view().rows.length} fallback={<Show when={view().all}><p class="hint">{t('devNone')}</p></Show>}>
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
            </Show>
            <Show when={!view().all}><p class="hint" role="status" data-device-read-error>{t('devReadError')}</p></Show>
            </>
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

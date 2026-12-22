import { invoke, isTauri } from '@tauri-apps/api/core';
import { Show, createSignal } from 'solid-js';
import { t as tr } from '../i18n';
import { appPlatform, isMacOS, isMobilePlatform } from '../platform';
import { permissionPlace, type CallMedia } from './call';

/** The Mac app opens the Microphone (or Camera) pane of System Settings: a fixed place the host picks. */
export const macSettingsButton = () => isTauri() && !isMobilePlatform() && isMacOS();

/**
 * The microphone (or camera) was refused when Call or Accept was tapped.
 * Nothing was sent or paid; this says where to allow it. Phones get a button
 * to the app's own settings page; the Mac app gets one to its pane in System
 * Settings. Elsewhere it names the place.
 */
export function MicAccessNote(props: { media: CallMedia; openSettings?: () => Promise<void> }) {
  const [failed, setFailed] = createSignal(false);
  const video = () => props.media === 'video';
  const mac = () => !props.openSettings && !isMobilePlatform() && macSettingsButton();
  const open = () => props.openSettings?.()
    ?? (mac() ? invoke<void>('open_privacy_settings', { pane: video() ? 'camera' : 'microphone' }) : invoke<void>('open_app_settings'));
  return (
    <section class="call-permission" role="alert" data-call-permission={props.media}>
      <strong data-call-permission-title>{tr(video() ? 'caMicCameraAccessTitle' : 'caMicAccessTitle')}</strong>
      <p class="hint" data-call-permission-steps>
        {tr('caMicAccessSteps', tr(video() ? 'caMicCameraPane' : 'caMicPane'), permissionPlace(appPlatform()))}
      </p>
      <p class="hint" data-call-permission-nothing>{tr('caNothingSentOrPaid')}</p>
      <Show when={isMobilePlatform() || props.openSettings || mac()}>
        <button type="button" class="primary soft" data-call-permission-open disabled={failed()}
          onClick={() => { try { void open().catch(() => setFailed(true)); } catch { setFailed(true); } }}>{tr(mac() ? 'openSystemSettings' : 'caOpenSettings')}</button>
      </Show>
    </section>
  );
}

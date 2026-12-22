import { releaseCaptures } from '../capture';
import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { t as tr } from '../i18n';

/** Kept only on this Mac: the person has read here that the box keeps running. */
const READ = 'bitsov.closeNotice.read';
const read = () => { try { return localStorage.getItem(READ) === 'true'; } catch { return false; } };

/** One for the app: a window closed while the box starts is said once the shell that follows is there. */
const [due, setDue] = createSignal(false);

/**
 * The first time the Mac window hides with the box still running, that is said
 * once: as a notification where the person allowed them, else in the app, on a
 * card that is there when the window opens again. The host answers which it was.
 */
export function createCloseNotice(noticesAllowed: () => boolean) {
  return {
    due,
    hide: async () => {
      releaseCaptures(); // Nothing listens or films behind a hidden window, whoever opened it.
      const told = await invoke<boolean>('window_hide', { noticesAllowed: noticesAllowed() && !read() });
      setDue(told === false && !read());
    },
    gotIt: () => { try { localStorage.setItem(READ, 'true'); } catch { /* Said again after the next close. */ } setDue(false); },
  };
}

export function CloseNotice(props: { notice: ReturnType<typeof createCloseNotice> }) {
  return (
    <Show when={props.notice.due()}>
      <section class="panel" data-close-notice>
        <p>{tr('closeKeepsRunning')}</p>
        <button type="button" class="soft" data-close-notice-ok onClick={() => props.notice.gotIt()}>{tr('caGotIt')}</button>
      </section>
    </Show>
  );
}

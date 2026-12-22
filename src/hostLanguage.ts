/**
 * Tells the host the app's language, now and whenever it changes, so the Touch ID sheets
 * and the app menu say what the screen says (src-tauri/src/system_words.rs). The host
 * takes only "en" or "da" and picks its own fixed words for either.
 */
import { createEffect, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { language } from './i18n';

export function tellHostLanguage(send: (lang: string) => Promise<unknown> = lang => invoke('app_language', { lang })): () => void {
  return createRoot(dispose => {
    let told: string | undefined;
    createEffect(() => {
      const lang = language();
      if (lang === told) return;
      told = lang;
      // Outside the app (a browser preview) there is no host to tell.
      void Promise.resolve().then(() => send(lang)).catch(() => undefined);
    });
    return dispose;
  });
}

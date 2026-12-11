/**
 * Build flag `VITE_PASTE_ON_WELCOME` (off by default).
 *
 * When set to the exact value `"1"`, the start screen's "Add a contact" card
 * holds the profile-link box and "Read card" itself, in place of the
 * "Paste a contact's card" button that leads to Browse. Reading opens Browse
 * already reading that link, exactly as if it had been pasted there. Unset or
 * any other value keeps the button.
 */
export type PasteOnWelcomeEnv = { VITE_PASTE_ON_WELCOME?: string };

export function pasteOnWelcomeEnabled(env?: PasteOnWelcomeEnv): boolean {
  // A direct member read, so the build's `define` (vite.config.ts) decides it,
  // not a Vite .env file that lands on the whole env object.
  return (env ? env.VITE_PASTE_ON_WELCOME : import.meta.env.VITE_PASTE_ON_WELCOME) === '1';
}

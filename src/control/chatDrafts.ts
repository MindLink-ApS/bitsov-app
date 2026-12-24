import { createStore, reconcile } from 'solid-js/store';

type Draft = { text: string; /** Written by the assistant, not by the owner. */ byAi: boolean };

/**
 * The words typed and not sent, one draft per chat (`trackKey`). One for the
 * whole app, above the shell, so another chat, the settings or a locked box in
 * between loses none. Only the plain text: never an amount, a file, a recording,
 * a price or an approval.
 *
 * In memory only, on purpose: nothing here is written to storage or a log, and
 * nothing here sends. It ends with the app, and with the box it was typed on.
 */
export function createChatDrafts() {
  const [drafts, setDrafts] = createStore<Record<string, Draft | undefined>>({});
  let box = '';
  /** The contacts' chats as this box last listed them. */
  let listed: readonly string[] = [];
  return {
    text: (chat: string): string => drafts[chat]?.text ?? '',
    byAi: (chat: string): boolean => drafts[chat]?.byAi === true,
    setText(chat: string, text: string) {
      setDrafts(chat, text === '' ? undefined : { text, byAi: drafts[chat]?.byAi === true });
    },
    setByAi(chat: string, byAi: boolean) {
      // The assistant may open an empty field too: marked, though there is nothing to lose yet.
      if (drafts[chat] || byAi) setDrafts(chat, { text: drafts[chat]?.text ?? '', byAi });
    },
    forget(chat: string) { setDrafts(chat, undefined); },
    /**
     * The box the app is on. Another box, or another identity on this one, starts
     * with no drafts. A moment with no name ('') is still the box there was.
     */
    onBox(id: string) {
      const now = id.toLowerCase();
      if (!now) return;
      if (box && box !== now) { setDrafts(reconcile({})); listed = []; }
      box = now;
    },
    /** The box's list of contacts, read now. Who was on it and no longer is was removed; who never was (a stranger at the door) stays. */
    onContacts(chats: readonly string[]) {
      const now = new Set(chats);
      for (const chat of listed) if (!now.has(chat)) setDrafts(chat, undefined);
      listed = chats;
    },
  };
}
export type ChatDrafts = ReturnType<typeof createChatDrafts>;

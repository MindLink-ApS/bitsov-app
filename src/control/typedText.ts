import { batch } from 'solid-js';
import { createStore } from 'solid-js/store';
import type { Artifact } from './types';

type UnsentCard = Extract<Artifact, { type: 'unsent' }>;
type Draft = { text: string; /** Written by the assistant, not by the owner. */ byAi: boolean };

/**
 * What was typed and not sent: one draft per box and chat, and the "not sent,
 * nothing was paid" cards. One for the whole app, above the shell, so a chat
 * switch, the settings, a stopped box or a start page in between loses nothing.
 *
 * In memory only, on purpose: messages are encrypted where the box keeps them,
 * and this page has no such place, so the text ends with BitSov and is never
 * written to storage or a log. A message that was pressed leaves its draft at
 * the press; only a result proven unpaid puts words back.
 */
export function createTypedText() {
  const [drafts, setDrafts] = createStore<Record<string, Draft | undefined>>({});
  const [cards, setCards] = createStore<Record<string, UnsentCard[] | undefined>>({});
  let seq = 0;
  const at = (box: string, chat: string) => `${box.toLowerCase()}|${chat}`;
  return {
    draft: (box: string, chat: string): string => drafts[at(box, chat)]?.text ?? '',
    byAi: (box: string, chat: string): boolean => drafts[at(box, chat)]?.byAi === true,
    setDraft(box: string, chat: string, text: string) {
      const key = at(box, chat);
      setDrafts(key, text === '' ? undefined : { text, byAi: drafts[key]?.byAi ?? false });
    },
    setByAi(box: string, chat: string, byAi: boolean) {
      const key = at(box, chat);
      // The assistant may open an empty field: marked, though there is nothing to lose yet.
      if (drafts[key] || byAi) setDrafts(key, { text: drafts[key]?.text ?? '', byAi });
    },
    cards: (box: string, chat: string): readonly UnsentCard[] => cards[at(box, chat)] ?? [],
    addCard(box: string, chat: string, card: Omit<UnsentCard, 'id' | 'type'>): string {
      const id = `unsent-${seq++}`;
      setCards(at(box, chat), (old) => [...(old ?? []), { ...card, id, type: 'unsent' as const }]);
      return id;
    },
    dropCard(id: string) {
      for (const key of Object.keys(cards)) {
        const left = cards[key]?.filter((c) => c.id !== id);
        if (left && left.length !== cards[key]!.length) setCards(key, left.length ? left : undefined);
      }
    },
    /** The box said who it is: what was typed before that belongs to it. */
    nameBox(box: string) {
      batch(() => {
        for (const key of Object.keys(drafts)) {
          if (!key.startsWith('|') || !drafts[key]) continue;
          if (!drafts[box.toLowerCase() + key]) setDrafts(box.toLowerCase() + key, drafts[key]);
          setDrafts(key, undefined);
        }
        for (const key of Object.keys(cards)) {
          if (!key.startsWith('|') || !cards[key]) continue;
          setCards(box.toLowerCase() + key, (old) => [...(old ?? []), ...cards[key]!]);
          setCards(key, undefined);
        }
      });
    },
    /** Something typed is not sent, in any chat on any box: quitting would lose it. */
    any: (): boolean => Object.values(drafts).some((d) => !!d?.text.trim()) || Object.values(cards).some((c) => !!c?.length),
  };
}
export type TypedText = ReturnType<typeof createTypedText>;

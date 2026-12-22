import { batch } from 'solid-js';
import { createStore } from 'solid-js/store';
import type { Artifact } from './types';

type UnsentCard = Extract<Artifact, { type: 'unsent' }>;
/** Where words belong: the box and the chat of the press or key press, taken once and passed along. */
export type Place = { box: string; chat: string };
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
  let unnamed = 0;
  let live = '';
  /** What a box that had not said its name yet turned out to be. A place taken before that stays right. */
  const names = new Map<string, string>();
  const boxOf = (box: string) => names.get(box) ?? box.toLowerCase();
  const at = (box: string, chat: string) => `${boxOf(box)}|${chat}`;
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
    /** A box that has not said who it is: a place of its own until `nameBox`. */
    unnamedBox: () => `?${++unnamed}`,
    /** The box said who it is: what was typed before that belongs to it. */
    nameBox(before: string, box: string) {
      const old = `${boxOf(before)}|`;
      names.set(before, box.toLowerCase());
      batch(() => {
        for (const key of Object.keys(drafts)) {
          if (!key.startsWith(old) || !drafts[key]) continue;
          const now = at(box, key.slice(old.length));
          if (!drafts[now]) setDrafts(now, drafts[key]);
          setDrafts(key, undefined);
        }
        for (const key of Object.keys(cards)) {
          if (!key.startsWith(old) || !cards[key]) continue;
          const moved = cards[key]!;
          setCards(at(box, key.slice(old.length)), (now) => [...(now ?? []), ...moved]);
          setCards(key, undefined);
        }
      });
    },
    /** The box the app is on at this moment, as its shell knows it; '' while that is not known. */
    setLive(box: string) { live = box; },
    /** Money and words of this place may go out now: the box is known, and it is the one of the press. */
    isLive: (p: Place) => live !== '' && boxOf(p.box) === boxOf(live),
    same: (a: Place, b: Place) => at(a.box, a.chat) === at(b.box, b.chat),
    /** Something typed is not sent, in any chat on any box: quitting would lose it. */
    any: (): boolean => Object.values(drafts).some((d) => !!d?.text.trim()) || Object.values(cards).some((c) => !!c?.length),
  };
}
export type TypedText = ReturnType<typeof createTypedText>;

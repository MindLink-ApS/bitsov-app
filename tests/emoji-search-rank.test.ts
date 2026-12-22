import { describe, expect, it } from 'vitest';
import { EVERYDAY_EMOJI, offersEmoji, searchEmoji } from '../src/control/emoji';

// The 30 words people type most into an emoji search, and the emoji they expect first:
// the one Enter puts in the draft. One table per language; each word stands on its own.
const DA: readonly (readonly [string, string])[] = [
  ['hjerte', '❤️'], ['tommel', '👍'], ['tommelfinger', '👍'], ['smil', '😊'], ['grin', '😂'],
  ['græd', '😭'], ['trist', '😢'], ['kys', '😘'], ['kærlighed', '❤️'], ['ild', '🔥'],
  ['fest', '🎉'], ['kage', '🎂'], ['sol', '☀️'], ['stjerne', '⭐'], ['blomst', '🌹'],
  ['hund', '🐶'], ['kat', '🐱'], ['klap', '👏'], ['ok', '👌'], ['vink', '👋'],
  ['øjne', '👀'], ['øl', '🍺'], ['kaffe', '☕'], ['gave', '🎁'], ['sove', '😴'],
  ['vred', '😡'], ['tænker', '🤔'], ['blink', '😉'], ['kram', '🤗'], ['rose', '🌹'],
];
const EN: readonly (readonly [string, string])[] = [
  ['heart', '❤️'], ['thumb', '👍'], ['thumbs up', '👍'], ['smile', '😊'], ['laugh', '😂'],
  ['cry', '😭'], ['sad', '😢'], ['kiss', '😘'], ['love', '❤️'], ['fire', '🔥'],
  ['party', '🎉'], ['cake', '🎂'], ['sun', '☀️'], ['star', '⭐'], ['flower', '🌹'],
  ['dog', '🐶'], ['cat', '🐱'], ['clap', '👏'], ['ok', '👌'], ['wave', '👋'],
  ['eyes', '👀'], ['beer', '🍺'], ['coffee', '☕'], ['gift', '🎁'], ['sleep', '😴'],
  ['angry', '😡'], ['think', '🤔'], ['wink', '😉'], ['hug', '🤗'], ['rose', '🌹'],
];

describe('emoji search puts what a person means first', () => {
  it.each([...DA.map(([w, e]) => ['da', w, e]), ...EN.map(([w, e]) => ['en', w, e])])('%s "%s" gives %s first', (_lang, word, first) => {
    expect(searchEmoji(word)[0]).toBe(first);
  });

  it('has thirty words in each language', () => {
    expect(DA).toHaveLength(30);
    expect(EN).toHaveLength(30);
  });

  it('puts a whole word before a word start, and a word start before the rest', () => {
    // "hjerte" is a whole word for ❤️ and 💘 alike: the everyday one leads.
    const hjerte = searchEmoji('hjerte');
    expect(hjerte.indexOf('❤️')).toBeLessThan(hjerte.indexOf('💘'));
    // "tommel" only starts words, in 👍, 🤏 and 🫰: the everyday one leads.
    const tommel = searchEmoji('tommel');
    expect(tommel.slice(0, 2)).toEqual(['👍', '👎']);
    expect(tommel.indexOf('👍')).toBeLessThan(tommel.indexOf('🤏'));
    // An everyday emoji that holds the word only inside a longer one (🤦 for "ild")
    // comes after every emoji that has it whole or at a word start.
    const ild = searchEmoji('ild');
    expect(ild[0]).toBe('🔥');
    expect(ild.indexOf('❤️‍🔥')).toBeLessThan(ild.indexOf('🤦'));
  });

  it('keeps every hit, just in a better order', () => {
    expect(searchEmoji('hjerte').length).toBeGreaterThan(100);
    expect(searchEmoji('calendar')[0]).toBe('📅');
    expect(searchEmoji('qqqzzz')).toEqual([]);
  });

  it('lists only emoji the picker offers, each once', () => {
    expect(new Set(EVERYDAY_EMOJI).size).toBe(EVERYDAY_EMOJI.length);
    for (const e of EVERYDAY_EMOJI) expect(offersEmoji(e), e).toBe(true);
  });
});

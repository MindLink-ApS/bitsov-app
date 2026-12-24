import { afterEach, describe, expect, it } from 'vitest';
import { EMOJIS, EMOJI_CATEGORIES, bigEmojiCount, insertEmoji, loadRecent, saveRecent, searchEmoji, withTone } from '../src/control/emoji';

afterEach(() => localStorage.clear());

const graphemes = (s: string) => [...new ((Intl as unknown as { Segmenter: new (l?: string, o?: { granularity: 'grapheme' }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter)(undefined, { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);

describe('full emoji set', () => {
  it('offers the whole Unicode set in the standard categories, each emoji once', () => {
    expect(EMOJI_CATEGORIES.map((c) => c.id)).toEqual(['people', 'nature', 'food', 'activities', 'travel', 'objects', 'symbols', 'flags']);
    expect(EMOJIS.length).toBeGreaterThan(1800);
    expect(new Set(EMOJIS).size).toBe(EMOJIS.length);
    for (const e of ['😀', '🦩', '🫠', '🇩🇰', '🏳️‍🌈', '👨‍👩‍👧‍👦', '#️⃣', '❤️‍🔥']) expect(EMOJIS).toContain(e);
    // Every emoji in the set is one character as people see it.
    for (const e of EMOJIS) expect(graphemes(e)).toHaveLength(1);
  });

  it('search finds "hjerte" in Danish and "heart" in English', () => {
    expect(searchEmoji('hjerte')).toContain('❤️');
    expect(searchEmoji('heart')).toContain('❤️');
    expect(searchEmoji('HJERTE ')).toContain('❤️');
    expect(searchEmoji('danmark')).toContain('🇩🇰');
    expect(searchEmoji('denmark')).toContain('🇩🇰');
    // Several words must all match; nothing matches nonsense; blank finds nothing.
    expect(searchEmoji('rødt hjerte')).toContain('❤️');
    expect(searchEmoji('qqqzzz')).toEqual([]);
    expect(searchEmoji('   ')).toEqual([]);
  });

  it('a flag inserts as one character at the cursor', () => {
    const { next, caret } = insertEmoji('hej ven', '🇩🇰', 4, 4);
    expect(next).toBe('hej 🇩🇰ven');
    expect(caret).toBe(4 + '🇩🇰'.length);
    expect(graphemes(next)).toEqual(['h', 'e', 'j', ' ', '🇩🇰', 'v', 'e', 'n']);
  });

  it('a ZWJ family inserts as one grapheme and shows large on its own', () => {
    const family = '👨‍👩‍👧‍👦';
    expect(EMOJIS).toContain(family);
    const { next } = insertEmoji('a', family, 1, 1);
    expect(graphemes(next)).toEqual(['a', family]);
    expect(bigEmojiCount(family)).toBe(1);
  });

  it('recents keep emoji outside the old 24, skin tones included, and still drop junk', () => {
    saveRecent(['🦩', '👍🏽', '🇩🇰', '👨‍👩‍👧‍👦', '👍']);
    expect(loadRecent()).toEqual(['🦩', '👍🏽', '🇩🇰', '👨‍👩‍👧‍👦', '👍']);
    localStorage.setItem('bitsov.emoji.recent', JSON.stringify(['🦩', 'abc', '👍🏿x', 7, '<b>']));
    expect(loadRecent()).toEqual(['🦩']);
  });

  it('applies one skin tone where the emoji takes it, and leaves others alone', () => {
    expect(withTone('👍', 3)).toBe('👍🏽');
    expect(withTone('☝️', 1)).toBe('☝🏻');
    expect(withTone('🏃‍♀️', 5)).toBe('🏃🏿‍♀️');
    expect(withTone('🦩', 3)).toBe('🦩');
    expect(withTone('👍', 0)).toBe('👍');
  });
});

it('still finds an emoji by a word that only sits inside a longer keyword', () => {
  // The generator leaves out a keyword contained in another keyword of the same row.
  expect(searchEmoji('medici')).toContain('💊');
  expect(searchEmoji('kalender')).toContain('📅');
  expect(searchEmoji('calendar')[0]).toBe('📅');
});

describe('two people, each in a skin tone', () => {
  it('every fully-qualified emoji of the pinned source can be inserted, two-tone ones included', async () => {
    const { OFFERED_COUNT } = await import('../src/control/emoji');
    const { EMOJI_FULLY_QUALIFIED } = await import('../src/control/emojiCopy');
    expect(EMOJI_FULLY_QUALIFIED).toBe(3781);
    expect(OFFERED_COUNT).toBe(EMOJI_FULLY_QUALIFIED);
  });

  it('one tone applies to both people of a couple or of people holding hands', () => {
    expect(withTone('🧑‍🤝‍🧑', 1)).toBe('🧑🏻‍🤝‍🧑🏻');
    expect(withTone('👩‍❤️‍💋‍👨', 5)).toBe('👩🏿‍❤️‍💋‍👨🏿');
    expect(withTone('👨‍❤️‍👨', 3)).toBe('👨🏽‍❤️‍👨🏽');
  });

  it('two different tones are found by search, after the plain emoji, and kept as recents', async () => {
    const { offersEmoji, emojiName } = await import('../src/control/emoji');
    for (const e of ['🫱🏻‍🫲🏽', '🧑🏻‍🤝‍🧑🏽', '👩🏻‍❤️‍💋‍👨🏿']) {
      expect(offersEmoji(e), e).toBe(true);
      expect(graphemes(e)).toHaveLength(1);
    }
    const hits = searchEmoji('handshake');
    expect(hits).toContain('🤝');
    expect(hits).toContain('🫱🏻‍🫲🏽');
    // The two-tone forms come after every plain emoji.
    const firstMixed = hits.indexOf('🫱🏻‍🫲🏼');
    expect(firstMixed).toBeGreaterThan(hits.indexOf('🤝'));
    expect(hits.slice(firstMixed).every((e) => /[\u{1F3FB}-\u{1F3FF}]/u.test(e))).toBe(true);
    expect(emojiName('🫱🏻‍🫲🏽', 'da')).toBe('håndtryk: lys teint og medium teint');
    saveRecent(['🫱🏻‍🫲🏽', '🧑🏻‍🤝‍🧑🏻']);
    expect(loadRecent()).toEqual(['🫱🏻‍🫲🏽', '🧑🏻‍🤝‍🧑🏻']);
  });
});

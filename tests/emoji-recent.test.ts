import { afterEach, describe, expect, it } from 'vitest';
import { loadRecent, nextRecent, RECENT_MAX, saveRecent } from '../src/control/emoji';

afterEach(() => localStorage.clear());

describe('recent emoji', () => {
  it('moves a pick to the front once and keeps at most RECENT_MAX', () => {
    expect(nextRecent(['👍', '😂'], '😂')).toEqual(['😂', '👍']);
    const many = ['😀', '😂', '🙂', '😍', '🙏', '👍', '👎', '❤️'];
    expect(nextRecent(many, '🔥')).toEqual(['🔥', ...many.slice(0, RECENT_MAX - 1)]);
  });
  it('round-trips through this device only, and drops anything the picker does not offer', () => {
    saveRecent(['👍', '🎉']);
    expect(loadRecent()).toEqual(['👍', '🎉']);
    localStorage.setItem('bitsov.emoji.recent', JSON.stringify(['👍', '<b>', 7, '🎉']));
    expect(loadRecent()).toEqual(['👍', '🎉']);
    localStorage.setItem('bitsov.emoji.recent', 'not json');
    expect(loadRecent()).toEqual([]);
  });
});

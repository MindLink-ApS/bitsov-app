import { describe, expect, it } from 'vitest';
import { EMOJIS, insertEmoji, pickerMove, type PickerCell } from '../src/control/emoji';

describe('emoji set', () => {
  it('is the built-in Unicode set with no empty entries', () => {
    // Every old fixed-list emoji is still offered.
    for (const e of ['😀', '😂', '🙂', '😍', '🙏', '👍', '👎', '❤️', '🔥', '🎉', '✅', '❌', '👀', '💬', '📎', '📸', '☕', '🚀', '⚡', '🫂', '😅', '🫡', '🤝', '✨']) expect(EMOJIS).toContain(e);
    expect(new Set(EMOJIS).size).toBe(EMOJIS.length);
    for (const e of EMOJIS) expect(e.length).toBeGreaterThan(0);
  });

  it('inserts at the caret without a network fetch', () => {
    expect(insertEmoji('', '😀', 0, 0)).toEqual({ next: '😀', caret: '😀'.length });
    expect(insertEmoji('ab', '✨', 1, 1)).toEqual({ next: 'a✨b', caret: 1 + '✨'.length });
  });
});

describe('pickerMove', () => {
  const flat = (section: string, n: number): PickerCell[] => Array.from({ length: n }, () => ({ section, top: 0, left: 0, width: 0, height: 0 }));
  /** `n` buttons of 26px with 2px gaps, `perRow` a row, the block starting at `top`. */
  const drawn = (section: string, n: number, perRow: number, top: number): PickerCell[] =>
    Array.from({ length: n }, (_, i) => ({ section, top: top + Math.floor(i / perRow) * 30, left: 8 + (i % perRow) * 28, width: 26, height: 28 }));

  it('before layout, a short recent row is a row of its own', () => {
    const cells = [...flat('recent', 1), ...flat('grid', 20)];
    expect(pickerMove(cells, 0, 'ArrowDown', 8)).toBe(1);
    expect(pickerMove(cells, 1, 'ArrowDown', 8)).toBe(9);
    expect(pickerMove(cells, 6, 'ArrowUp', 8)).toBe(0);
    expect(pickerMove(cells, 0, 'ArrowUp', 8)).toBe(0);
    // A partial last row gives its last emoji; below it nothing moves.
    expect(pickerMove(cells, 16, 'ArrowDown', 8)).toBe(20);
    expect(pickerMove(cells, 20, 'ArrowDown', 8)).toBe(20);
    expect(pickerMove(cells, 18, 'ArrowDown', 8)).toBe(18);
  });

  it('with three recent emoji, Down keeps the place in the row', () => {
    const cells = [...flat('recent', 3), ...flat('grid', 16)];
    expect(pickerMove(cells, 2, 'ArrowDown', 8)).toBe(5);
    expect(pickerMove(cells, 5, 'ArrowUp', 8)).toBe(2);
    expect(pickerMove(cells, 10, 'ArrowUp', 8)).toBe(2);
  });

  it('once drawn, the rows are the drawn ones, whatever the fallback says', () => {
    // Seven a row on a narrow phone, with one recent emoji above.
    const cells = [...drawn('recent', 1, 7, 8), ...drawn('grid', 20, 7, 50)];
    expect(pickerMove(cells, 0, 'ArrowDown', 8)).toBe(1);
    expect(pickerMove(cells, 1, 'ArrowDown', 8)).toBe(8);
    expect(pickerMove(cells, 4, 'ArrowDown', 8)).toBe(11);
    expect(pickerMove(cells, 11, 'ArrowUp', 8)).toBe(4);
    expect(pickerMove(cells, 4, 'ArrowUp', 8)).toBe(0);
    // The last row has six: from the seventh column, Down takes the nearest, its last.
    expect(pickerMove(cells, 14, 'ArrowDown', 8)).toBe(20);
  });

  it('once drawn, Up and Down take the emoji drawn nearest, not the same count along the row', () => {
    // Two recent emoji drawn over the grid's fourth and fifth columns.
    const recent: PickerCell[] = [92, 120].map((left) => ({ section: 'recent', top: 8, left, width: 26, height: 28 }));
    const cells = [...recent, ...drawn('grid', 16, 8, 50)];
    expect(pickerMove(cells, 1, 'ArrowDown', 8)).toBe(2 + 4);
    expect(pickerMove(cells, 2 + 3, 'ArrowUp', 8)).toBe(0);
    // Left of both, the nearest is the first; right of both, the second.
    expect(pickerMove(cells, 2 + 0, 'ArrowUp', 8)).toBe(0);
    expect(pickerMove(cells, 2 + 7, 'ArrowUp', 8)).toBe(1);
  });

  it('Left, Right, Home and End run through both blocks and stop at the ends', () => {
    const cells = [...flat('recent', 2), ...flat('grid', 4)];
    expect(pickerMove(cells, 1, 'ArrowRight', 8)).toBe(2);
    expect(pickerMove(cells, 2, 'ArrowLeft', 8)).toBe(1);
    expect(pickerMove(cells, 0, 'ArrowLeft', 8)).toBe(0);
    expect(pickerMove(cells, 5, 'ArrowRight', 8)).toBe(5);
    expect(pickerMove(cells, 3, 'Home', 8)).toBe(0);
    expect(pickerMove(cells, 3, 'End', 8)).toBe(5);
    expect(pickerMove(cells, 3, 'a', 8)).toBe(3);
  });
});

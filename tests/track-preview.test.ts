import { describe, expect, it } from 'vitest';
import { initials, lastLine } from '../src/control/trackPreview';

const isFile = (t: string) => t.startsWith('{"file"');

describe('chat list preview', () => {
  it('is the newest text message, on one line', () => {
    expect(lastLine([
      { kind: 0, plaintext: 'older', timestamp: 1 },
      { kind: 0, plaintext: 'see you\n at  8', timestamp: 3 },
      { kind: 0, plaintext: 'middle', timestamp: 2 },
    ], isFile)).toEqual({ text: 'see you at 8', at: 3 });
  });
  it('skips files, other kinds and empty text; nothing to show is null', () => {
    expect(lastLine([
      { kind: 0, plaintext: 'hi', timestamp: 1 },
      { kind: 0, plaintext: '{"file":1}', timestamp: 5 },
      { kind: 200, plaintext: 'call', timestamp: 6 },
      { kind: 0, plaintext: '   ', timestamp: 7 },
      { kind: 0, plaintext: null, timestamp: 8 },
    ], isFile)).toEqual({ text: 'hi', at: 1 });
    expect(lastLine(undefined, isFile)).toBeNull();
    expect(lastLine([{ kind: 200, plaintext: 'x', timestamp: 1 }], isFile)).toBeNull();
  });
  it('cuts a long line at 80 characters, never inside an emoji', () => {
    const long = '😀'.repeat(100);
    const out = lastLine([{ kind: 0, plaintext: long, timestamp: 1 }], isFile)!.text;
    expect(Array.from(out)).toHaveLength(81);
    expect(out.endsWith('…')).toBe(true);
  });
  it('initials: first letters of two words, or the first two of one', () => {
    expect(initials('Anna Berg')).toBe('AB');
    expect(initials('robin')).toBe('RO');
    expect(initials('  ')).toBe('');
    expect(initials('Ølstue Åse')).toBe('ØÅ');
  });
});

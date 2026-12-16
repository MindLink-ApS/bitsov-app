import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// In the narrow top rail (≤680px) an entry is as wide as its name. The name sits inside
// .track-text, a flex item that shrinks by default: there it must not, or the name collapses.
describe('narrow rail', () => {
  const css = readFileSync('src/styles.css', 'utf8');
  const start = css.indexOf('.rail .track-link { width: max-content; }');
  const block = css.slice(css.lastIndexOf('@media', start), css.indexOf('\n}', start));

  it('keeps the name whole: neither the name nor its wrapper shrinks', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block.startsWith('@media (max-width: 680px)')).toBe(true);
    expect(block).toContain('.rail .track-link .name { flex: none;');
    expect(block).toContain('.rail .track-text { flex: none; }');
  });

  it('leaves the wide rail and the phone chat list alone: the wrapper still fills the row there', () => {
    expect(css).toContain('.track-text { flex: 1; min-width: 0;');
    expect(css.match(/\.track-text \{ flex: none; \}/g)).toHaveLength(1);
  });
});

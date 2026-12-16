import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Phone design spec, part A: stand-alone text actions on a phone are text buttons, not underlined links.
const css = readFileSync(join(__dirname, '..', 'src', 'styles.css'), 'utf8');
const phone = "html:is([data-platform='ios'], [data-platform='android'])";
const standalone = `${phone} button.link:not(:is(p, li, .hint, .stamp) *)`;

describe('phone text buttons', () => {
  const start = css.indexOf(`${standalone},`);
  const rule = css.slice(start, css.indexOf('}', start) + 1);

  it('a stand-alone link button on a phone has no underline and reads as a button', () => {
    expect(start).toBeGreaterThan(-1);
    expect(rule).toContain('text-decoration: none;');
    expect(rule).toContain('font-weight: var(--text-button-weight);');
    expect(rule).toContain('color: var(--text-button-ink);');
    expect(rule).toContain(`${phone} .first-spend-options summary`);
  });

  it('comes after the desktop link style, so it wins on a phone and leaves the desktop alone', () => {
    const desktop = css.indexOf('.link { background: none;');
    expect(desktop).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(desktop);
    expect(css.slice(desktop, css.indexOf('}', desktop))).toContain('text-decoration: underline');
  });

  it('a link inside a sentence keeps its underline: the phone rule excludes p, li, .hint and .stamp', () => {
    expect(rule).not.toMatch(/(^|,\s*)html[^,{]*\s\.link\s*[,{]/m);
    expect(standalone).toContain(':not(:is(p, li, .hint, .stamp) *)');
  });

  it('keeps the 44px target the phone layout already gives these buttons', () => {
    expect(css).toContain('button.link:not(:is(p, li, .hint, .stamp) *) { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; min-width: 44px; }');
  });
});

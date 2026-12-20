import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom does not apply the stylesheet, so these read the rules themselves.
// On a touch screen a press must answer in the button, and a button that spends
// must never look disabled, done or in progress while it is pressed.
const css = readFileSync(join(__dirname, '..', 'src', 'styles.css'), 'utf8');

/** The body of the `@media (hover: none)` block, braces-aware. */
function touchBlock(): string {
  const start = css.indexOf('@media (hover: none) {');
  expect(start, 'the touch block exists').toBeGreaterThan(0);
  expect(css.indexOf('@media (hover: none) {', start + 1), 'and only once').toBe(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(css.indexOf('{', start) + 1, i);
  }
  throw new Error('unclosed block');
}

/** Every rule in the whole stylesheet whose selector has :active, as [selector, body]. */
function activeRules(): [string, string][] {
  const out: [string, string][] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].includes(':active')) out.push([m[1].trim(), m[2]]);
  }
  return out;
}

const hex = (name: string, from: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(from)![1];
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const darker = (c: number[], black: number) => c.map((v) => v * (1 - black));

describe('a pressed button on a touch screen', () => {
  it('answers every press with a tint, and a button that spends with a darker fill', () => {
    const block = touchBlock();
    expect(block).toContain('button:active:not(:disabled) { background-image: linear-gradient(color-mix(in srgb, currentColor 14%, transparent), color-mix(in srgb, currentColor 14%, transparent)) !important; }');
    expect(block).toContain('.primary.money:active:not(:disabled), button.danger:active:not(:disabled) { background-image: linear-gradient(rgb(0 0 0 / 0.14), rgb(0 0 0 / 0.14)) !important; }');
  });

  it('never fades, and so never looks like the disabled button', () => {
    for (const [selector, body] of activeRules()) expect(body, selector).not.toMatch(/opacity|filter/);
    // The disabled look itself is what it was.
    expect(css).toContain('button:disabled { opacity: 0.5; cursor: default; }');
    expect(css).toContain('.call-actions .call-answer:disabled { opacity: 0.55; }');
  });

  it('never uses a colour that means done or failed', () => {
    for (const [selector, body] of activeRules()) expect(body, selector).not.toMatch(/--ok|--err|--warn/);
  });

  it('changes no size or place, so the button stays under the finger', () => {
    for (const [selector, body] of activeRules()) {
      expect(body, selector).not.toMatch(/(^|[;\s])(width|height|min-width|min-height|max-width|max-height|padding[a-z-]*|margin[a-z-]*|font-size|font-weight|border-width|inset|top|left|right|bottom|position|display)\s*:/);
      // A squeeze is allowed only as a transform (no layout shift), and stays small.
      const scale = /transform:\s*scale\(([\d.]+)\)/.exec(body);
      if (scale) expect(Number(scale[1]), selector).toBeGreaterThanOrEqual(0.9);
    }
  });

  it('ends with the press: no animation, and the hover look is taken back on touch', () => {
    for (const [selector, body] of activeRules()) expect(body, selector).not.toMatch(/animation|transition/);
    const block = touchBlock();
    expect(block).toContain('.primary:hover:not(:disabled) { opacity: 1; }');
    expect(block).toContain('.primary.money:hover:not(:disabled) { background-color: var(--money); }');
    expect(block).toContain('.call-actions .call-answer:hover:not(:disabled) { background-color: var(--ok); }');
    // The wallet's Send is an outline: money-coloured words on no fill. The money fill here would hide its words,
    // so it takes its own rule back, later than the money rule it is as specific as.
    expect(css).toContain(".wallet-actions [data-wallet-go='send'] { background: transparent; color: var(--money);");
    const outlined = ".wallet-actions [data-wallet-go='send']:hover:not(:disabled) { background-color: transparent; }";
    expect(block).toContain(outlined);
    expect(block.indexOf(outlined)).toBeGreaterThan(block.indexOf('.primary.money:hover:not(:disabled) { background-color: var(--money); }'));
    // Colour only: the `background` shorthand here would wipe the pressed tint.
    expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/background:/);
    // No button has a background image of its own for the tint to replace.
    expect(css.split('background-image').length - 1).toBe(2);
    // They have to come after the hover rules they take back.
    const at = css.indexOf('@media (hover: none) {');
    expect(at).toBeGreaterThan(css.indexOf('.primary.money:hover:not(:disabled) { background: var(--accent-hi); opacity: 1; }'));
    expect(at).toBeGreaterThan(css.indexOf('.call-actions .call-answer:hover:not(:disabled) {'));
  });

  it('keeps the words readable on the darker fill, in both themes', () => {
    const dark = css.slice(0, css.indexOf("html[data-theme='light'] {"));
    const light = css.slice(css.indexOf("html[data-theme='light'] {"));
    for (const [name, theme] of [['dark', dark], ['light', light]] as const) {
      // The button that spends: the accent with its own ink.
      expect(contrast(darker(rgb(hex('accent', theme)), 0.14), rgb(hex('accent-ink', theme))), `${name} money`).toBeGreaterThanOrEqual(4.5);
      // Answer: the theme's green with the page colour as text.
      expect(contrast(darker(rgb(hex('ok', theme)), 0.14), rgb(hex('bg', theme))), `${name} answer`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

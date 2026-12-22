import { expect } from 'vitest';

const CHOSEN = 'input, textarea, select, details, [role="radio"], [role="tab"], [role="switch"], [role="checkbox"], [aria-pressed], [aria-expanded]';

const visible = (el: Element) => el.isConnected && !el.closest('[hidden]');
const stateOf = (el: Element) => JSON.stringify([
  (el as HTMLInputElement).value ?? null,
  (el as HTMLInputElement).checked ?? null,
  el instanceof HTMLDetailsElement ? el.open : null,
  ...['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'].map((a) => el.getAttribute(a)),
]);
const nameOf = (el: Element) => `<${el.tagName.toLowerCase()} ${[...el.attributes].filter((a) => a.name === 'id' || a.name.startsWith('data-')).map((a) => `${a.name}="${a.value}"`).join(' ')}>`;

/**
 * What a person chose, opened, typed or stood in on `root` is the same after every one of ten
 * polls: the same elements (not new ones that look alike), with the same state, and the same
 * focus. The app gets new status and pairing objects at every poll although nothing in them
 * changed, so `poll` must let that happen: a stand-in host answers with a copy, never with the
 * same object twice (the same object hides the fault, since nothing then changes at all).
 */
export async function keepsThroughPolls(root: ParentNode, poll: () => Promise<unknown>, polls = 10) {
  const before = [...root.querySelectorAll(CHOSEN)].filter(visible).map((el) => ({ el, name: nameOf(el), state: stateOf(el) }));
  expect(before, 'something on the page to keep').not.toHaveLength(0);
  const focus = document.activeElement;
  for (let i = 1; i <= polls; i++) {
    await poll();
    for (const { el, name, state } of before) {
      expect(visible(el), `${name} is still there after poll ${i}`).toBe(true);
      expect(stateOf(el), `${name} after poll ${i}`).toBe(state);
    }
    expect(document.activeElement === focus, `focus stays after poll ${i}`).toBe(true);
  }
}

/** Past the page before the recovery words ("Nobody can see my screen"), if it is there; the text that then stands. */
export const showWords = (root: HTMLElement | null | undefined): string => {
  root?.querySelector<HTMLButtonElement>('[data-words-show]')?.click();
  return root?.textContent ?? '';
};

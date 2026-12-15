// People read "box" (DA "boks"), not "node". This ratchet stops new "node" copy and lets the
// listed keys only shrink. Host messages (control/hostCopy.ts and control/hostMoneyCopy.ts) are the
// host's own literals and are not in `copy`, so they are out of scope here.
import { describe, expect, it } from 'vitest';
import { copy } from '../src/i18n';
import { NODE_WORDS, TOTAL_AT_START } from './box-word-ratchet.allowlist';

// Any word that starts with "node", including Danish compounds (nodeversion, nodenøgle, nodeejer).
// Unicode letter boundaries, so æ/ø/å never split a word; node_id and node2 are identifiers, not words.
const NODE_WORD = /(?<![\p{L}\p{N}_])node\p{L}*(?![\p{N}_])/giu;
const nodeWords = (text: string) => (text.match(NODE_WORD) ?? []).length;

describe('"box" in copy people read: the node ratchet', () => {
  it('counts the word and its Danish forms, whole words only', () => {
    expect(nodeWords('Your node and other nodes')).toBe(2);
    expect(nodeWords('Noden og noderne, nodens noder')).toBe(4);
    // Danish compounds count as one word each, æ/ø/å included.
    expect(nodeWords('nodeversion, nodenøgle, nodeejer, Nodeversionen')).toBe(4);
    expect(nodeWords('node_id, node2, anode, knudenode, your box')).toBe(0);
  });

  it('real Danish compounds are on the list, not missed', () => {
    // "Denne nodeversion …" and "Nodenøgle …": a plain \b count read these as 0 or split them at ø.
    expect(copy.da.uiThisNodeVersionDoesNotLimitAppTokens).toMatch(/nodeversion/i);
    expect(NODE_WORDS['da:uiThisNodeVersionDoesNotLimitAppTokens']).toBeGreaterThan(0);
    expect(copy.da.caNodeKeyChanged).toMatch(/^Nodenøgle/);
    expect(NODE_WORDS['da:caNodeKeyChanged']).toBe(nodeWords(copy.da.caNodeKeyChanged));
  });

  it('no new copy says "node", and no listed key says it more often', () => {
    const problems: string[] = [];
    for (const lang of ['en', 'da'] as const) {
      for (const [key, text] of Object.entries(copy[lang])) {
        const name = `${lang}:${key}`;
        const n = nodeWords(String(text));
        const listed = NODE_WORDS[name];
        if (listed === undefined && n > 0) problems.push(`${name}: says "node" ${n}× (new copy says "box"/"boks")`);
        else if (listed !== undefined && n > listed) problems.push(`${name}: says "node" ${n}×, listed at ${listed} (grew)`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the list starts at 827 "node" words and only goes down', () => {
    expect(TOTAL_AT_START).toBe(827);
    expect(Object.values(NODE_WORDS).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(TOTAL_AT_START);
  });

  it('the list only shrinks: a key that says it less is lowered, and a gone key is removed', () => {
    const problems: string[] = [];
    for (const [name, listed] of Object.entries(NODE_WORDS)) {
      const [lang, ...rest] = name.split(':');
      const text = (copy as Record<string, Record<string, string>>)[lang]?.[rest.join(':')];
      if (text === undefined) problems.push(`${name}: listed but gone; remove it`);
      else if (nodeWords(text) < listed) problems.push(`${name}: now ${nodeWords(text)}, listed at ${listed}; lower it${nodeWords(text) ? '' : ' (remove it)'}`);
    }
    expect(problems).toEqual([]);
  });
});

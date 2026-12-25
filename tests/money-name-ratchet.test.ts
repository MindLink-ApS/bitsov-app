import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appEn } from '../src/appCopy';

/**
 * A sentence about money names a contact by the name the owner gave them, or "New contact": never by
 * the name the contact chose for themselves (peerPlainName / moneyName / the composer's moneyWho).
 * This reads the source, so a new money line that takes another name fails here before it ships.
 */
const DIR = join(__dirname, '..', 'src', 'control');
const FILES = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f));

/** Copy that takes a value and speaks of money. */
const MONEY_WORD = /\b(pay|pays|paid|price|prices|priced|cost|costs|budget|invoice|request|admission|sats?|fee|fees|spend|spent|charges?|approval|approved?|approves)\b/i;
const MONEY_KEYS = new Set(Object.entries(appEn).filter(([, text]) => /\{\d\}/.test(text) && MONEY_WORD.test(text)).map(([key]) => key));

/** A line that formats an amount is a money line whatever its copy says. */
const AMOUNT = /\bfmtAmount\(|\bsats\(|\bsatUnit\(|<AmountWithExact\b|\bfeeCeiling\(/;

/** Components that show money and take the contact's name as `name`: their callers are checked instead. */
const MONEY_COMPONENTS = ['PayeeLine', 'RequestCard', 'TouchApproval', 'BudgetBar', 'CallButtons', 'RingBudgetNote', 'InCallPay'];

/** A name that may be the contact's own: allowed nowhere in a money line. */
const OTHER_NAME = /\bpeerName\(|\btrackName\(|\btrackKeyName\(|\bcallPersonName\(|(?<![.\w])nameOf\(|\bprops\.nameOf\(|\bprops\.name\b/;
const PLAIN_NAME = /^(?:moneyWho\(\)|peerPlainName\(.*\)|moneyName\(.*\))$/;

/**
 * Money lines that keep another name, each with its reason. A line leaves this list when it is fixed;
 * a new line may not join it without a ruling.
 */
const KEPT: Record<string, string> = {
  "Shell.tsx|aria-label={tr('budgetDailySats', row.room ? props.nameOf(row.target, row.room) : limitName(": 'a room row is named by the room; a contact row by limitName: moneyName, with the short key when the owner gave no name',
};

type Line = { file: string; fn: string; no: number; text: string };
const lines: Line[] = FILES.flatMap((file) => {
  let fn = '';
  return readFileSync(join(DIR, file), 'utf8').split('\n').map((text, i) => {
    const top = /^(?:export )?function (\w+)/.exec(text);
    if (top) fn = top[1];
    return { file, fn, no: i + 1, text };
  });
});

describe('money sentences name a contact by the plain name', () => {
  it('finds the money copy it guards', () => {
    for (const key of ['uiRequestFrom', 'uiPasteAnInvoiceFrom', 'uiNamedPrice', 'phoneSendFirstMessagePrice', 'touchDoorAfterwards', 'extraPriceUpdated', 'chatEachMessage']) {
      expect(MONEY_KEYS.has(key), key).toBe(true);
    }
    expect(MONEY_KEYS.size).toBeGreaterThan(40);
  });

  it('no money copy is handed a name that may be the contact\'s own', () => {
    const bad: string[] = [];
    for (const l of lines) {
      const keys = [...l.text.matchAll(/\b(?:tr|t)\('([A-Za-z0-9]+)'/g)].map((m) => m[1]).filter((k) => MONEY_KEYS.has(k));
      if (AMOUNT.test(l.text)) keys.push('(an amount)');
      if (!keys.length || !OTHER_NAME.test(l.text)) continue;
      // Inside a money component `props.name` is the plain name its callers must pass (next test).
      const rest = MONEY_COMPONENTS.includes(l.fn) ? l.text.replace(/\bprops\.name\b/g, '') : l.text;
      // moneyName(nameOf, id) takes the lookup to keep "You"; that use of nameOf is the helper itself.
      const judged = rest.replace(/moneyName\(\(id\) => props\.nameOf\(id, false\), [^)]*\)/g, '').replace(/moneyName\((?:props\.)?nameOf, [^)]*\)/g, '');
      if (!OTHER_NAME.test(judged)) continue;
      if (Object.keys(KEPT).some((k) => k.startsWith(`${l.file}|`) && l.text.includes(k.split('|')[1]))) continue;
      bad.push(`${l.file}:${l.no} (${l.fn}) ${keys.join(',')}: ${l.text.trim().slice(0, 160)}`);
    }
    expect(bad).toEqual([]);
  });

  it('every money component is given the plain name', () => {
    const bad: string[] = [];
    const seen: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(join(DIR, file), 'utf8');
      for (const m of src.matchAll(new RegExp(`<(${MONEY_COMPONENTS.join('|')})\\b([^]*?)/>`, 'g'))) {
        const no = src.slice(0, m.index).split('\n').length;
        const fn = lines.find((l) => l.file === file && l.no === no)!.fn;
        const name = /\bname=\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(m[2]);
        if (!name) continue;
        seen.push(m[1]);
        const given = name[1].trim();
        if (PLAIN_NAME.test(given)) continue;
        if (given === 'props.name' && MONEY_COMPONENTS.includes(fn)) continue;
        bad.push(`${file}:${no} (${fn}) <${m[1]} name={${given}}>`);
      }
    }
    expect(bad).toEqual([]);
    for (const c of ['PayeeLine', 'RequestCard', 'TouchApproval', 'BudgetBar', 'CallButtons']) expect(seen, c).toContain(c);
  });

  it('the overview panel, the payments card and the room\'s paid-refusal line get the plain name', () => {
    const shell = readFileSync(join(DIR, 'Shell.tsx'), 'utf8');
    // The overview panel says what was paid, spent and refused on lines that span several source lines,
    // so it is given plain-name lookups whole.
    expect(shell).toContain('nameOfTrack={moneyTrackKeyName}');
    expect(shell).toContain('nameOf={moneyNameOf}');
    expect(shell).not.toContain('nameOfTrack={trackKeyName}');
    // The assistant's payments card lists who, when and how much on separate lines: its cards get the plain name.
    const ai = readFileSync(join(DIR, 'AiTrack.tsx'), 'utf8');
    expect(ai).toContain('const moneyNameOf = (id: string) => peerPlainName(id);');
    expect(ai).toContain('cardText(c, moneyNameOf)');
    expect(ai).toContain('nameOf={moneyNameOf}');
    expect(ai).not.toContain('nameOf={nameOf}');
    expect(ai).not.toContain('cardText(c, nameOf)');
    const room = readFileSync(join(DIR, 'RoomPanel.tsx'), 'utf8');
    const paid = room.split('\n').filter((l) => l.includes("t('roomPaidNoRetry')"));
    expect(paid.length).toBe(1);
    expect(paid[0]).toContain('{peerPlainName(r.peer)}');
    // The room's prices, review and receipt put the name and the amount on different source lines, so the
    // lookup that may return a self-chosen name is allowed only on the lines that say no money.
    const NO_MONEY = ['const title = ', 'class="who"', 'data-room-to>', 'nameOf: (id: string) => string;'];
    expect(room.split('\n').filter((l) => /\bnameOf\b/.test(l) && !NO_MONEY.some((ok) => l.includes(ok)))).toEqual([]);
  });

  it('a helper that builds a money sentence is handed the plain name', () => {
    // The copy key sits inside the helper, so the line that calls it shows no money word: check the argument.
    const HELPER = /\bringBudgetText\((?!name:)([^,]+),/;
    const calls = lines.flatMap((l) => { const m = HELPER.exec(l.text); return m && !/\bfunction\b/.test(l.text) ? [{ l, arg: m[1].trim() }] : []; });
    // RingBudgetNote's own call at least (the confirm now says the call's approval in its own line).
    expect(calls.length).toBeGreaterThan(0);
    // Inside RingBudgetNote `props.name` is the plain name its callers must pass.
    const bad = calls.filter(({ l, arg }) => !PLAIN_NAME.test(arg) && !(l.fn === 'RingBudgetNote' && arg === 'props.name'))
      .map(({ l, arg }) => `${l.file}:${l.no}: ${arg}`);
    expect(bad).toEqual([]);
  });

  it('the composer and the conversation use their own name only where no money is said', () => {
    const NO_MONEY = [/tr\('uiMessage', props\.name\)/, /tr\('uiChooseAFileFor', props\.name\)/, /const moneyWho = /, /^\s*name=\{props\.name\}$/, /\btitle=\{(phoneName\(\) \?\? )?props\.name\}/];
    const bad = lines
      .filter((l) => l.file === 'Shell.tsx' && (l.fn === 'Composer' || l.fn === 'Conversation') && /\bprops\.name\b/.test(l.text))
      .filter((l) => !NO_MONEY.some((ok) => ok.test(l.text)))
      .map((l) => `Shell.tsx:${l.no} (${l.fn}): ${l.text.trim().slice(0, 160)}`);
    expect(bad).toEqual([]);
  });
});

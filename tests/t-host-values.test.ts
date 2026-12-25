import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostText, UPGRADE_FOR_ALL_IN } from '../src/control/hostCopy';

/**
 * `t()` takes names, amounts and dates as plain values, and the host's text only through
 * `hostPart(...)`: the caller says what a value is, so a line whose hole holds the host's
 * words is judged as those words are. This lists every such call; a new one is added here.
 */
const HOST_VALUES = [
  'src/control/AiTrack.tsx caThisAnswerWasNotSaved',
  'src/control/CallRepairs.tsx caCouldnTRepairTheCall',
  'src/control/Shell.tsx uiPaymentNotSent',
  'src/control/Shell.tsx uiPaymentOutcomeUnknownCheckPendingResultBeforePaying',
  'src/control/call.ts caCallRecoveryFailed',
  'src/control/call.ts uiRecoveryCouldNotStartStillWaitingForThe',
  'src/control/call.ts caCouldnTEndTheCall',
  'src/control/call.ts caMinutesGrantRefused',
];
/** Values that read like the host's but are the app's own words, each with why. */
const APP_WORDED: Record<string, string> = {
  'src/assistant/AskPanel.tsx caSampleDataNotYourNode': 'mockReasonText words the reason from the app copy',
  'src/assistant/source.ts caNotYourNode': 'REASON_TEXT is the app copy for each reason code',
  'src/control/RoomPanel.tsx roomTo': 'contact names, joined',
  'src/control/call.ts caNothingWasPaid': 'mediaError words the media error from the app copy',
  'src/control/sendPath.ts uiPriceUnavailable': 'one fixed host line with its own Danish row, checked below',
};
/**
 * A line with a host part is a `HostLine`, which a page cannot render as it is: only
 * through `softenError` (`SoftLine`, `SoftDetail`, `SoftError`). The call engine keeps
 * strings in its views, so it takes these three through `engineText`; each is shown only
 * where it is softened, and this names the place.
 */
const ENGINE_SHOWN: Record<string, { file: string; softened: RegExp }[]> = {
  caCouldnTEndTheCall: [
    { file: 'src/control/Shell.tsx', softened: /softenError\(close\(\)\.message \?\? ''\)\.summary[\s\S]{0,400}<SoftDetail message=\{close\(\)\.message\}/ },
    { file: 'src/control/CallRepairs.tsx', softened: /<SoftLine text=\{result\(\)\} \/><\/p><SoftDetail message=\{result\(\)\}/ },
  ],
  caCallRecoveryFailed: [{ file: 'src/control/Shell.tsx', softened: /softenError\(callErrorLine\(v\(\)\)\)\.summary[\s\S]{0,200}<SoftDetail message=\{callErrorLine\(v\(\)\)\}/ }],
  caMinutesGrantRefused: [{ file: 'src/control/Shell.tsx', softened: /softenError\(callErrorLine\(v\(\)\)\)\.summary/ }],
};
/** A value read from the host: a refusal's message or reason, a caught error, the host's own words. */
const HOSTISH = /\.message\b|asActionError\(|hostText\(|plainLine\(|\brecoveryError\b|\.reason\b|String\(\s*e\s*\)|\b(?:e|err|error)\b(?!\s*[:=])|\.raw\b|\bdetail\b/;

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : [];
});

/** Each `t('key', …)` / `tr('key', …)` call with its values, read with balanced brackets. */
function calls(file: string): { key: string; values: string[] }[] {
  const src = readFileSync(file, 'utf8');
  const out: { key: string; values: string[] }[] = [];
  for (const m of src.matchAll(/\btr?\(\s*'([A-Za-z0-9_]+)'\s*,/g)) {
    const values: string[] = [];
    let depth = 0, at = m.index! + m[0].length, start = at, quote = '';
    for (; at < src.length; at++) {
      const c = src[at];
      if (quote) { if (c === '\\') at++; else if (c === quote) quote = ''; continue; }
      if (c === '\'' || c === '"' || c === '`') quote = c;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) { values.push(src.slice(start, at).trim()); start = at + 1; }
    }
    values.push(src.slice(start, at).trim());
    out.push({ key: m[1], values: values.filter(Boolean) });
  }
  return out;
}

const all = files('src').filter((f) => !f.endsWith('.d.ts')).flatMap((f) => calls(f).map((c) => ({ ...c, file: f.replace(/\\/g, '/') })));

describe('host text in the app\'s copy', () => {
  it('reads the calls', () => {
    expect(all.length).toBeGreaterThan(200);
  });
  it('every value that comes from the host is a hostPart', () => {
    const bare = all.filter((c) => !(`${c.file} ${c.key}` in APP_WORDED)).flatMap((c) => c.values.filter((v) => HOSTISH.test(v) && !/^hostPart\(/.test(v)).map((v) => `${c.file} ${c.key}: ${v}`));
    expect(bare).toEqual([]);
  });
  it('every hostPart is listed', () => {
    const wrapped = [...new Set(all.filter((c) => c.values.some((v) => /^hostPart\(/.test(v))).map((c) => `${c.file} ${c.key}`))].sort();
    expect(wrapped).toEqual([...HOST_VALUES].sort());
  });
  it('the call engine takes a host line as a string only in the named places, and each is shown softened', () => {
    const src = files('src').map((f) => [f.replace(/\\/g, '/'), readFileSync(f, 'utf8')] as const);
    const used = src.flatMap(([f, text]) => [...text.matchAll(/engineText\(tr\('([A-Za-z0-9_]+)'/g)].map((m) => `${f} ${m[1]}`)).sort();
    expect(used).toEqual(Object.keys(ENGINE_SHOWN).map((k) => `src/control/call.ts ${k}`).sort());
    expect(src.filter(([f, text]) => f !== 'src/textMark.ts' && /engineText\((?!tr\()/.test(text)).map(([f]) => f)).toEqual([]);
    for (const [key, places] of Object.entries(ENGINE_SHOWN)) {
      for (const { file, softened } of places) expect(readFileSync(file, 'utf8'), `${key} in ${file}`).toMatch(softened);
    }
  });
  it('the one fixed host line in a hole has its Danish', () => {
    expect(hostText(UPGRADE_FOR_ALL_IN, 'da')).not.toBe(UPGRADE_FOR_ALL_IN);
  });
});

#!/usr/bin/env node
// Regenerates src/control/emojiCopy.ts from pinned Unicode data files. It is named
// like the other *Copy.ts files because it holds display names in English and Danish.
//
//   node scripts/gen-emoji-data.mjs <data-dir>
//
// <data-dir> holds the five files below. Missing files are downloaded from the
// pinned URLs; every file must match its pinned SHA-256, so a regenerated file
// only changes when this script changes. Nothing is fetched by the app itself.
//
// Sources (Unicode License v3):
//   emoji-test.txt  Unicode Emoji 16.0: every fully-qualified emoji, its group and English name
//   CLDR 46 annotations (en, da): short names (tts) and search keywords
//   CLDR 46 main/da.xml: Danish country names, for flags (annotations have none in Danish)
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const EMOJI_VERSION = '16.0';
const CLDR_VERSION = '46';
const CLDR = `https://raw.githubusercontent.com/unicode-org/cldr/release-${CLDR_VERSION}/common`;
const FILES = {
  'emoji-test.txt': [`https://www.unicode.org/Public/emoji/${EMOJI_VERSION}/emoji-test.txt`, '24f0c534e86cf142e2496953e8f0e46a3e702392911eddcd29c6cced85139697'],
  'annotations-en.xml': [`${CLDR}/annotations/en.xml`, '7d491f1782480d50ee953d3943e8a65eacaa4394b41af9e9f89c9be418256ade'],
  'annotations-da.xml': [`${CLDR}/annotations/da.xml`, '4e59b94927065125f6b3e36efb77d270af32a0e730ea7d6c23f87436e8c8669f'],
  'annotationsDerived-en.xml': [`${CLDR}/annotationsDerived/en.xml`, '461d1578079c5ebc947e506df6b5a55c93f006160e8dff3f05dcf917ce081604'],
  'annotationsDerived-da.xml': [`${CLDR}/annotationsDerived/da.xml`, 'bee54bdb32f5b2e2e79fb04afb60fbff621efbf2650fee7a7e14203d7edfd90e'],
  'main-da.xml': [`${CLDR}/main/da.xml`, '0965632d45476bac53f9c21bc3f32f530161529635fbf171f44d8d86d5743abb'],
};

/** Picker categories in display order, built from emoji-test.txt groups (Component is left out). */
const CATEGORIES = [
  ['people', ['Smileys & Emotion', 'People & Body']],
  ['nature', ['Animals & Nature']],
  ['food', ['Food & Drink']],
  ['activities', ['Activities']],
  ['travel', ['Travel & Places']],
  ['objects', ['Objects']],
  ['symbols', ['Symbols']],
  ['flags', ['Flags']],
];

const TONES = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
const TONE_RE = /[\u{1F3FB}-\u{1F3FF}]/u;

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/gen-emoji-data.mjs <data-dir>');
  process.exit(2);
}

async function load(name) {
  const [url, sha] = FILES[name];
  const path = join(dir, name);
  if (!existsSync(path)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = readFileSync(path);
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== sha) throw new Error(`${name}: sha256 ${got}, expected ${sha}`);
  return bytes.toString('utf8');
}

/** The single-tone form of `base`: the modifier goes right after the first code point, replacing an FE0F there. */
export function withTone(base, tone) {
  const [first, ...rest] = [...base];
  if (rest[0] === '\uFE0F') rest.shift();
  return first + tone + rest.join('');
}

const PERSON_RE = /\p{Emoji_Modifier_Base}/u;
/**
 * Two people (a couple, people holding hands) in one tone: the modifier goes after the first and
 * the last person, never on what joins them (the 🤝 between two people takes none).
 */
export function withToneAll(base, tone) {
  const cps = [...base];
  const people = cps.flatMap((c, i) => (PERSON_RE.test(c) ? [i] : []));
  const at = new Set([people[0], people[people.length - 1]]);
  return cps.map((c, i) => (at.has(i) ? c + tone : c)).join('');
}

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const key = (e) => e.replace(/\uFE0F/g, '');

function annotations(...xmls) {
  const names = new Map();
  const words = new Map();
  for (const xml of xmls) {
    for (const m of xml.matchAll(/<annotation cp="([^"]+)"( type="tts")?>([^<]*)<\/annotation>/g)) {
      const cp = key(unescape(m[1]));
      const text = unescape(m[3]).trim();
      if (m[2]) names.set(cp, text);
      else words.set(cp, text.split('|').map((w) => w.trim().toLowerCase()).filter(Boolean));
    }
  }
  return { names, words };
}

const test = await load('emoji-test.txt');
const en = annotations(await load('annotations-en.xml'), await load('annotationsDerived-en.xml'));
const da = annotations(await load('annotations-da.xml'), await load('annotationsDerived-da.xml'));

// Danish country names by region code; "↑↑↑" marks a value inherited from the parent locale.
const territories = new Map();
for (const m of (await load('main-da.xml')).matchAll(/<territory type="([A-Z]{2})">([^<]*)<\/territory>/g)) {
  if (m[2] !== '↑↑↑') territories.set(m[1], unescape(m[2]));
}
/** "DK" for 🇩🇰; null for anything that is not two regional indicators. */
function region(e) {
  const cps = [...e].map((c) => c.codePointAt(0));
  if (cps.length !== 2 || !cps.every((c) => c >= 0x1f1e6 && c <= 0x1f1ff)) return null;
  return String.fromCharCode(...cps.map((c) => c - 0x1f1e6 + 65));
}

const fully = new Set();
const rows = [];
let group = '';
for (const line of test.split('\n')) {
  const g = /^# group: (.+)$/.exec(line);
  if (g) { group = g[1].trim(); continue; }
  const m = /^[0-9A-F ]+;\s*fully-qualified\s*#\s*(\S+)\s+E[\d.]+\s+(.+)$/.exec(line);
  if (!m) continue;
  fully.add(m[1]);
  rows.push({ group, emoji: m[1], name: m[2].trim() });
}

/**
 * Emoji whose English keyword list is left out (man feeding baby, Santa Claus, billed cap).
 * They keep their English and Danish names and their Danish keywords, so search still finds them.
 */
const NO_EN_WORDS = new Set(['\u{1F468}\u{200D}\u{1F37C}', '\u{1F385}', '\u{1F9E2}']);

/** [emoji, "English<TAB>Danish<TAB>keywords"] for one row of emoji-test.txt. */
function entryOf(r) {
  const k = key(r.emoji);
  const country = region(r.emoji);
  const daName = da.names.get(k) ?? (country && territories.has(country) ? `flag: ${territories.get(country)}` : '');
  const seen = new Set([r.name.toLowerCase(), daName.toLowerCase()]);
  const kw = [];
  for (const w of [...(da.words.get(k) ?? []), ...(NO_EN_WORDS.has(k) ? [] : en.words.get(k) ?? [])]) {
    if (!seen.has(w) && !w.includes('|')) { seen.add(w); kw.push(w); }
  }
  // Search matches substrings of the joined names and words, so a word that sits
  // inside another of the same row's words finds nothing more; leave it out.
  const words = kw.filter((w) => !kw.some((o) => o !== w && o.includes(w)));
  // One string per row for the text, so no name or keyword stands alone in quotes.
  return [r.emoji, [r.name, daName, words.join('|')].join('\t')];
}

const out = [];
/** Every emoji the picker can insert: grid rows and the tone forms they build. */
const offered = new Set();
let total = 0, toned = 0;
for (const [id, groups] of CATEGORIES) {
  const list = [];
  for (const r of rows) {
    if (!groups.includes(r.group) || TONE_RE.test(r.emoji)) continue;
    const entry = entryOf(r);
    offered.add(r.emoji);
    // 1: one person or hand takes the tone; 2: each person of two takes the same tone.
    const tone = TONES.every((t) => fully.has(withTone(r.emoji, t))) ? 1
      : [...r.emoji].filter((c) => PERSON_RE.test(c)).length >= 2 && TONES.every((t) => fully.has(withToneAll(r.emoji, t))) ? 2 : 0;
    if (tone) {
      toned++;
      entry.push(tone);
      for (const t of TONES) offered.add(tone === 1 ? withTone(r.emoji, t) : withToneAll(r.emoji, t));
    }
    list.push(entry);
  }
  total += list.length;
  out.push(`  { id: '${id}', emoji: [\n${list.map((e) => `    ${JSON.stringify(e)},`).join('\n')}\n  ] },`);
}

// Two people in two different tones (a handshake, a couple) cannot be built from one
// tone: each is kept as its own row, found by search, not drawn in the grid.
const mixed = rows.filter((r) => r.group !== 'Component' && !offered.has(r.emoji));
for (const r of mixed) offered.add(r.emoji);
// Every fully-qualified emoji of the pinned source, except the bare components, can be inserted.
const wanted = rows.filter((r) => r.group !== 'Component');
const missing = wanted.filter((r) => !offered.has(r.emoji));
if (missing.length) throw new Error(`not offered: ${missing.map((r) => r.emoji).join(' ')}`);

const header = `// GENERATED by scripts/gen-emoji-data.mjs. Do not edit by hand.
// Unicode Emoji ${EMOJI_VERSION} (emoji-test.txt, fully-qualified) with CLDR ${CLDR_VERSION} names and keywords (en, da).
// Data © Unicode, Inc., Unicode License v3 (see THIRD_PARTY_NOTICES.md).
// ${total} emoji; ${toned} take a skin tone, applied by withTone() in emoji.ts.
// One-tone forms are not listed: they are built from the base emoji. The ${mixed.length}
// two-tone forms are listed once each in EMOJI_MIXED_TONES. ${wanted.length} in all.
`;
const body = `${header}
/**
 * [emoji, "English name<TAB>Danish name<TAB>keywords joined by |", tone]: tone 1 when one person
 * or hand takes a skin tone, 2 when each of two people takes the same one.
 */
export type EmojiRow = readonly [string, string, (1 | 2)?];
export type EmojiCategoryId = ${CATEGORIES.map(([id]) => `'${id}'`).join(' | ')};

export const EMOJI_VERSION = '${EMOJI_VERSION}';

/** Fully-qualified emoji in the pinned source, components left out: every one can be inserted. */
export const EMOJI_FULLY_QUALIFIED = ${wanted.length};

export const EMOJI_DATA: readonly { id: EmojiCategoryId; emoji: readonly EmojiRow[] }[] = [
${out.join('\n')}
];

/** Two people in two different skin tones: found by search, not drawn in the grid. */
export const EMOJI_MIXED_TONES: readonly EmojiRow[] = [
${mixed.map((r) => `  ${JSON.stringify(entryOf(r))},`).join('\n')}
];
`;
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'control', 'emojiCopy.ts');
writeFileSync(target, body);
console.log(`wrote ${target}: ${total} emoji, ${toned} with skin tones, ${mixed.length} two-tone, ${wanted.length} in all`);

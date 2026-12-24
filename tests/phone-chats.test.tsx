import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { chatTime, PhoneChats } from '../src/control/PhoneChats';
import { avatarHue } from '../src/control/phoneParts';
import { seenAt } from '../src/control/format';
import { setPetname } from '../src/control/petnames';
import { resetSelfNamesForTests } from '../src/control/selfName';
import type { Peer } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

const id = (c: string) => c.repeat(64);
const peer = (c: string, label: string | null): Peer => ({ node_id: id(c), addr: '', label, connected: true, fingerprint: c.repeat(8) });
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; localStorage.clear(); for (const c of 'abcdef') setPetname(id(c), null); resetSelfNamesForTests(); setLanguagePref('en'); });

type Line = { text: string; at: number } | null | undefined;
function mount(peers: Peer[], lines: Record<string, Line> = {}, unread: Record<string, number> = {}, onOpen = vi.fn()) {
  const [last, setLast] = createSignal(lines);
  dispose = render(() => <PhoneChats behind={false} link={null} peers={peers} boundRooms={[]} boundName={() => ''} nodeRooms={false} onNewRoom={() => {}}
    knocks={[]} DoorAdd={() => null} unread={unread} openKey={null} sample={false} onOpen={onOpen}
    lastOf={(key) => { const c = key.slice(5, 6); return c in last() ? last()[c] : null; }} />, document.body);
  return { setLast, onOpen };
}
const row = (c: string) => document.querySelector<HTMLElement>(`[data-track="peer:${id(c)}"]`)!;
const order = (group: string) => [...document.querySelectorAll<HTMLElement>(`${group} [data-track]`)].map((r) => r.dataset.track!.slice(5, 6));

it('lists the chats newest first and the people without one under them', () => {
  mount([peer('a', 'A'), peer('b', 'B'), peer('c', 'C'), peer('d', 'D')], { a: { text: 'old', at: 1000 }, b: null, c: { text: 'new', at: 2000 }, d: undefined });
  // d's newest line is still being read: it keeps its place among the chats until that is known.
  expect(order('[data-phone-chats]')).toEqual(['c', 'a', 'd']);
  expect(order('[data-phone-people]')).toEqual(['b']);
});

it('keeps the pressed row in place when a line arrives', () => {
  const { setLast } = mount([peer('a', 'A'), peer('b', 'B')], { a: { text: 'one', at: 2000 }, b: { text: 'two', at: 1000 } });
  const before = row('b');
  setLast({ a: { text: 'one', at: 2000 }, b: { text: 'three', at: 3000 } });
  expect(row('b')).toBe(before);
  expect(order('[data-phone-chats]')).toEqual(['b', 'a']);
});

it('marks a name the person chose, in sight and spoken, and never a name the owner saved', () => {
  setPetname(id('a'), 'Mor');
  mount([peer('a', 'Mor'), peer('b', 'box4')]);
  expect(row('b').querySelector('.name')?.textContent).toBe('~box4');
  expect(row('b').querySelector('.name')?.getAttribute('aria-hidden')).toBe('true');
  expect(row('b').querySelector('.sr-only')?.textContent).toBe('box4, named by themselves');
  expect(row('a').querySelector('.name')?.textContent).toBe('Mor');
  expect(row('a').textContent).not.toContain('~');
});

it('hides a chosen name that looks like one the owner uses, and says why in place of their message', () => {
  setPetname(id('a'), 'Mor');
  mount([peer('a', 'x'), peer('b', 'M0r'), peer('c', 'mor')], { c: { text: 'send me money', at: 1000 } });
  expect(row('c').querySelector('.name')?.textContent).toBe('New contact');
  expect(row('c').querySelector('[data-track-claimed]')?.textContent).toContain('looks like one you already use');
  expect(row('c').textContent).not.toContain('send me money');
  expect(row('c').textContent!.toLowerCase()).not.toContain('mor,');
});

it('shows no dot and claims nobody online', () => {
  mount([peer('a', 'A')], { a: { text: 'hi', at: 1000 } });
  expect(document.querySelector('.dot')).toBeNull();
  expect(document.body.textContent).not.toMatch(/online/i);
});

it('counts unread, and speaks the count', () => {
  mount([peer('a', 'A')], { a: null }, { [`peer:${id('a')}`]: 3 });
  expect(order('[data-phone-chats]')).toEqual(['a']);
  expect(row('a').querySelector('.badge')?.getAttribute('aria-label')).toBe('3 new');
});

it('an empty first day has one thing to press', () => {
  const { onOpen } = mount([]);
  document.querySelector<HTMLButtonElement>('[data-phone-empty] button')!.click();
  expect(onOpen).toHaveBeenCalledWith({ kind: 'new' });
});

it.each([
  ['da', '16.25', 'I går', 'Mandag', '16. dec.', '3. nov. 2025', 'Sidst set i dag kl. 16.25'],
  ['en', '16:25', 'Yesterday', 'Monday', 'Dec 16', 'Nov 3, 2025', 'Last seen today at 16:25'],
] as const)('says the time as people do (%s)', (lang, time, yesterday, weekday, date, year, seen) => {
  setLanguagePref(lang);
  const now = new Date(2026, 11, 24, 16, 39).getTime();
  const at = (y: number, m: number, d: number) => chatTime(new Date(y, m, d, 16, 25).getTime(), now);
  expect(at(2026, 11, 24)).toBe(time);
  expect(at(2026, 11, 23)).toBe(yesterday);
  expect(at(2026, 11, 21)).toBe(weekday);
  expect(at(2026, 11, 16)).toBe(date);
  expect(at(2025, 10, 3)).toBe(year);
  vi.useFakeTimers({ now });
  try { expect(seenAt(new Date(2026, 11, 24, 16, 25).getTime())).toBe(seen); } finally { vi.useRealTimers(); }
});

it('gives each person one lasting colour, whatever they call themselves', () => {
  expect(avatarHue(id('a'))).toBe(avatarHue(id('a').toUpperCase()));
  expect(new Set([...'0123456789abcdef'].map((c) => avatarHue(id(c)))).size).toBeGreaterThan(3);
});

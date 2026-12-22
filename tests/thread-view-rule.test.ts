// One rule for who moves the thread's view, and why. Each kind of arrival, read from each place, in
// the chat shown: does the view move to the newest, and is it counted on the "↓ N new" pill?
// (A send to another chat than the one shown is in tests/thread-stays-put.test.tsx: it never reaches
// this chat's rows.)
import { describe, expect, it } from 'vitest';
import { judgeArrivals, seenOf, type ThreadRow } from '../src/control/threadView';

const msg = (id: string, own = false, text = id): ThreadRow => ({ key: `message:${id}`, kind: 'message', id, own, text });
const card = (id: string, text: string, echoes: string[] = []): ThreadRow => ({ key: `artifact:${id}`, kind: 'sending', text, echoes });
const line = (id: string): ThreadRow => ({ key: `artifact:${id}`, kind: 'other' });

/** Ten messages from the friend; the person reads from `m3` (in view: m3, m4). */
const HISTORY = Array.from({ length: 10 }, (_, i) => msg(`m${i}`));
const READING = ['message:m3', 'message:m4'];

type Case = {
  arrival: string;
  /** The rows before and after it arrived. */
  before: ThreadRow[];
  after: ThreadRow[];
  where: 'at the end' | 'reading older';
  follow: boolean;
  count: number;
};

const sending = card('s1', 'on its way');
const cases: Case[] = [
  { arrival: 'a message from the friend, below', before: HISTORY, after: [...HISTORY, msg('n1')], where: 'reading older', follow: false, count: 1 },
  { arrival: 'a message from the friend, at the end', before: HISTORY, after: [...HISTORY, msg('n1')], where: 'at the end', follow: false, count: 0 },
  { arrival: 'two messages from the friend, above a card on its way', before: [...HISTORY, sending], after: [...HISTORY, msg('n1'), msg('n2'), sending], where: 'reading older', follow: false, count: 2 },
  { arrival: 'a message from the friend above a retry card and a call line', before: [...HISTORY, line('retry'), line('call')], after: [...HISTORY, msg('n1'), line('retry'), line('call')], where: 'reading older', follow: false, count: 1 },
  { arrival: 'a late message from the friend, above the place read', before: HISTORY, after: [...HISTORY.slice(0, 2), msg('late'), ...HISTORY.slice(2)], where: 'reading older', follow: false, count: 0 },
  { arrival: 'older history read in', before: HISTORY, after: [msg('old1'), msg('old2', true), ...HISTORY], where: 'reading older', follow: false, count: 0 },
  { arrival: 'my message from another device', before: HISTORY, after: [...HISTORY, msg('mine', true)], where: 'reading older', follow: true, count: 0 },
  { arrival: 'my message from another device, with a card of mine on its way', before: [...HISTORY, sending], after: [...HISTORY, msg('mine', true, 'from my phone'), sending], where: 'reading older', follow: true, count: 0 },
  { arrival: 'the live echo of my send, while its card shows', before: [...HISTORY, sending], after: [...HISTORY, msg('echo', true, 'on its way'), card('s1', 'on its way', ['echo'])], where: 'reading older', follow: false, count: 0 },
  { arrival: 'the echo, then its card turning into the sent message', before: [...HISTORY, msg('echo', true, 'on its way'), card('s1', 'on its way', ['echo'])], after: [...HISTORY, msg('echo', true, 'on its way')], where: 'reading older', follow: false, count: 0 },
  { arrival: 'my card turning into the sent message', before: [...HISTORY, sending], after: [...HISTORY, msg('sent', true, 'on its way')], where: 'reading older', follow: false, count: 0 },
  { arrival: 'a card, a clock line', before: HISTORY, after: [...HISTORY, line('clock'), card('s2', 'x')], where: 'reading older', follow: false, count: 0 },
  // History merged into a partial cache lands between messages already shown: older than the newest, never an arrival.
  { arrival: 'history of mine merged in between two shown messages, below the place', before: HISTORY, after: [...HISTORY.slice(0, 7), msg('h-mine', true), ...HISTORY.slice(7)], where: 'reading older', follow: false, count: 0 },
  { arrival: 'history from the friend merged in between two shown messages, below the place', before: HISTORY, after: [...HISTORY.slice(0, 7), msg('h-friend'), ...HISTORY.slice(7)], where: 'reading older', follow: false, count: 0 },
  { arrival: 'history merged in both ways: mine and theirs, above and below the place', before: HISTORY, after: [msg('h0'), ...HISTORY.slice(0, 2), msg('h1', true), ...HISTORY.slice(2, 8), msg('h2'), msg('h3', true), ...HISTORY.slice(8)], where: 'reading older', follow: false, count: 0 },
  { arrival: 'history of mine merged in just before the newest shown', before: HISTORY, after: [...HISTORY.slice(0, 9), msg('h-mine', true), HISTORY[9]], where: 'reading older', follow: false, count: 0 },
  // A live message in the same batch as history: only the one after the newest shown arrived.
  { arrival: 'history in between, and a message from the friend live at the end', before: HISTORY, after: [...HISTORY.slice(0, 6), msg('h1', true), msg('h2'), ...HISTORY.slice(6), msg('n1')], where: 'reading older', follow: false, count: 1 },
  { arrival: 'history in between, and my message from another device live at the end', before: HISTORY, after: [...HISTORY.slice(0, 6), msg('h1'), ...HISTORY.slice(6), msg('mine', true)], where: 'reading older', follow: true, count: 0 },
  { arrival: 'history in between, and two from the friend live above a card on its way', before: [...HISTORY, sending], after: [...HISTORY.slice(0, 5), msg('h1', true), ...HISTORY.slice(5), msg('n1'), msg('n2'), sending], where: 'reading older', follow: false, count: 2 },
];

describe('who moves the view, and why', () => {
  it.each(cases)('$arrival, $where: follow $follow, counted $count', ({ before, after, where, follow, count }) => {
    expect(judgeArrivals(seenOf(before), after, { following: where === 'at the end', place: READING })).toEqual({ follow, count });
  });

  it('the place read went (a day line or row older history removed): the next row still shown keeps it', () => {
    const after = [...HISTORY.filter((row) => row.key !== 'message:m3'), msg('n1')];
    expect(judgeArrivals(seenOf(HISTORY), after, { following: false, place: READING })).toEqual({ follow: false, count: 1 });
    // With nothing of the place left, the first row seen before stands for it.
    expect(judgeArrivals(seenOf(HISTORY), [...HISTORY, msg('n1')], { following: false, place: ['message:gone'] })).toEqual({ follow: false, count: 1 });
  });
});

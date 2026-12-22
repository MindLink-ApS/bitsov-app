import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { headChip, headStatus } from '../src/control/threadHead';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { escapeDepth } from '../src/control/escapeStack';
import type { Source } from '../src/control/source';
import type { Peer } from '../src/control/types';

// The thread header carries the chat's meta: the price per message as a chip,
// the contact's status as a dot and a word, and a refresh that spins while the
// price is being read. Under the composer nothing is said in the normal case.
const A = 'a'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s)!;
const head = () => $('.track-head');
const chip = () => head()?.querySelector('[data-head-chip]')?.textContent?.trim();
const status = () => head()?.querySelector<HTMLElement>('[data-head-status]');
const refresh = () => head()?.querySelector<HTMLButtonElement>('[data-head-refresh]');
const type = (text: string) => {
  const area = $<HTMLTextAreaElement>('[data-composer] textarea');
  area.value = text;
  area.dispatchEvent(new Event('input', { bubbles: true }));
};
const quote = { kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 };
const OFFLINE = '/messages/first-contact/quote failed (400): Recipient is offline. A first-contact quote needs a connected node.';
function sourceForSend() {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => quote;
  source.send = vi.fn(async () => { throw new Error('not sent in these tests'); });
  return source;
}
/** The box's contacts list agrees with the refusal: nobody is connected. */
const everyoneAway = (source: Source) => {
  const read = source.peers;
  source.peers = async () => (await read()).map((p) => ({ ...p, connected: false }));
};
async function open(source: Source, draft = 'Hi there') {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active={true} ready={true} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  if (draft) type(draft);
}
/** What a sighted owner reads under the input: screen-reader-only text left out. */
const visibleUnderComposer = () => {
  const meta = $('[data-composer]').cloneNode(true) as HTMLElement;
  meta.querySelectorAll('.sr-only, textarea, [data-send], [data-send-when-back], [data-composer-plus], [data-composer-menu], [data-voice-record], [data-file-input]').forEach((n) => n.remove());
  // A folded ⓘ shows its icon only; the open spending window's own ⓘ (with Lock now) is an icon, not text.
  meta.querySelectorAll('details:not([open])').forEach((d) => d.querySelectorAll(':scope > :not(summary)').forEach((n) => n.remove()));
  meta.querySelectorAll('[data-spend-status]:not([open]) > summary').forEach((n) => n.remove());
  return (meta.textContent ?? '').replace(/\s+/g, ' ').trim();
};

describe('header chip and status (pure)', () => {
  it('says the price per message, members for a room, and a dash while unknown', () => {
    expect(headChip(null, false)).toBe('–');
    expect(headChip(1000, false)).toBe('1 sat');
    expect(headChip(9750, false)).toBe('10 sats');
    expect(headChip(2500, true, 2)).toMatch(/^≈ 3 sats · 2 members$/);
  });
  it('reads connecting, offline or online', () => {
    expect(headStatus({ linkDown: true, connected: true, offline: false })).toBe('connecting');
    expect(headStatus({ linkDown: false, connected: true, offline: true })).toBe('offline');
    expect(headStatus({ linkDown: false, connected: false, offline: false })).toBe('offline');
    expect(headStatus({ linkDown: false, connected: true, offline: false })).toBe('online');
    expect(headStatus({ linkDown: false, connected: undefined, offline: false, loading: true })).toBe('connecting');
  });
});

it.each([
  ['en-US', '3 sats', 'online'],
  ['da-DK', '3 sats', 'online'],
])('puts the rate and status in the header and nothing under the input (%s)', async (locale, rate, word) => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
  await open(sourceForSend());
  await vi.waitFor(() => expect(chip()).toBe(rate));
  expect(status()?.dataset.headStatus).toBe('online');
  expect(status()?.textContent).toContain(word);
  expect(refresh()?.getAttribute('aria-busy')).toBe('false');
  expect(visibleUnderComposer()).toBe('');
  // The price line is still announced, for a screen reader only.
  expect($('[data-send-price]').closest('.sr-only, .send-price.sr-only')).not.toBeNull();
  expect($('[data-send-price]').textContent).toMatch(/^up to |^højst /);
});

it('spins the refresh while the price is read, and shows a dash until it is known', async () => {
  const source = sourceForSend();
  let resolve!: (q: typeof quote) => void;
  source.priceQuote = () => new Promise((r) => { resolve = r; });
  await open(source, '');
  await vi.waitFor(() => expect(refresh()?.getAttribute('aria-busy')).toBe('true'));
  expect(refresh()?.classList.contains('spinning')).toBe(true);
  expect(chip()).toBe('–');
  expect(status()?.dataset.headStatus).toBe('online');
  resolve(quote);
  await vi.waitFor(() => expect(refresh()?.getAttribute('aria-busy')).toBe('false'));
  expect(chip()).toBe('3 sats');
});

it.each([
  ['en-US', 'offline', 'Robin is offline. Try again when they are online.', 'Send when Robin is back', 'Nothing is paid now. When Robin is back, you see the price and press Send.'],
  ['da-DK', 'offline', 'Robin er offline. Prøv igen, når de er online.', 'Send, når Robin er tilbage', 'Intet betales nu. Når Robin er tilbage, ser du prisen og trykker Send.'],
])('moves an offline refusal into the header: status, refresh, and the line behind ⓘ (%s)', async (locale, word, sentence, keepWord, keepLine) => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
  const source = sourceForSend();
  const read = vi.fn(async () => ({ ...quote, send_unavailable: `Quote unavailable: ${OFFLINE}` }));
  source.priceQuote = read;
  everyoneAway(source);
  await open(source);
  await vi.waitFor(() => expect(status()?.dataset.headStatus).toBe('offline'));
  expect(status()?.textContent).toContain(word);
  expect(chip()).toBe('–');
  expect(head().querySelector('[data-head-problem]')?.textContent).toBe(sentence);
  expect(visibleUnderComposer()).not.toContain('offline');
  // With words typed, Send becomes "send when they are back", which pays nothing now.
  expect(visibleUnderComposer()).toBe(keepLine);
  expect($('[data-send]')).toBeNull();
  expect($<HTMLButtonElement>('[data-send-when-back]').textContent).toBe(keepWord);
  // The header's refresh reads the price again.
  const calls = read.mock.calls.length;
  expect(refresh()?.hasAttribute('data-price-retry')).toBe(true);
  refresh()!.click();
  await vi.waitFor(() => expect(read.mock.calls.length).toBe(calls + 1));
});

describe('an offline refusal and the contacts list: the newest one is told, in the header and behind it alike', () => {
  const refuse = (source: Source) => { source.priceQuote = async () => ({ ...quote, send_unavailable: `Quote unavailable: ${OFFLINE}` }); };
  const problem = () => head().querySelector('[data-head-problem]')?.textContent;

  it.each([
    ['en-US', 'online', 'Robin is connected now. Try again.'],
    ['da-DK', 'online', 'Robin er på nu. Prøv igen.'],
  ])('a list read after the refusal has them connected: online, and the price can be asked again (%s)', async (locale, word, sentence) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
    const source = sourceForSend();
    refuse(source);
    await open(source);
    await vi.waitFor(() => expect(problem()).toBe(sentence));
    expect(status()?.dataset.headStatus).toBe('online');
    expect(status()?.textContent).toContain(word);
    expect(status()?.textContent).not.toMatch(/offline/);
    // No price is known, so none is shown and Send stays off.
    expect(chip()).toBe('–');
    expect($<HTMLButtonElement>('[data-send]').disabled).toBe(true);
    expect(refresh()?.hasAttribute('data-price-retry')).toBe(true);
  });

  it('the refusal is newer than the list: offline, although the list still has them connected', async () => {
    const source = sourceForSend();
    const peers = source.peers;
    let refused = false;
    // Nothing answers the contacts read that follows the refusal.
    source.peers = () => (refused ? new Promise(() => {}) : peers());
    await open(source);
    await vi.waitFor(() => expect(status()?.dataset.headStatus).toBe('online'));
    await vi.waitFor(() => expect(chip()).toBe('3 sats'));
    source.priceQuote = async () => { refused = true; return { ...quote, send_unavailable: `Quote unavailable: ${OFFLINE}` }; };
    refresh()!.click();
    await vi.waitFor(() => expect(problem()).toBe('Robin is offline. Try again when they are online.'));
    expect(status()?.dataset.headStatus).toBe('offline');
  });
});

it('keeps the host detail behind the header ⓘ for any other refusal', async () => {
  const source = sourceForSend();
  source.priceQuote = async () => ({ ...quote, send_unavailable: 'Quote unavailable: /messages/first-contact/quote failed (502): bad gateway' });
  await open(source);
  await vi.waitFor(() => expect(head().querySelector('[data-head-problem]')?.textContent).toBe('The price can’t be read right now.'));
  expect(head().querySelector('[data-composer-info] [data-price-detail]')?.textContent).toContain('bad gateway');
  expect(visibleUnderComposer()).toBe('');
});

it('keeps the pending-result check under the input while anything is pending', async () => {
  const source = sourceForSend();
  const budget = await source.budgetStatus();
  source.budgetStatus = async () => ({ ...budget, unsettled_msat: 2000 });
  await open(source);
  await vi.waitFor(() => expect($('[data-composer] [data-spend-reconcile]')).not.toBeNull());
  expect(visibleUnderComposer()).toContain('Check pending result');
  await vi.waitFor(() => expect(chip()).toBe('3 sats'));
});

const info = () => head().querySelector<HTMLDetailsElement>('[data-composer-info]')!;
const summary = () => info().querySelector<HTMLElement>(':scope > summary')!;

it.each([
  ['en-US', 'At most 10 sats with network fee'],
  ['da-DK', 'Højst 10 sats med netværksgebyr'],
])('the chip is their own price; the all-in ceiling is the first line behind ⓘ (%s)', async (locale, ceiling) => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
  await open(sourceForSend());
  // 2,250 msat is their price and 7,500 the most routing may cost: 3 sats on the chip, at most 10 in all.
  await vi.waitFor(() => expect(chip()).toBe('3 sats'));
  expect(info().open).toBe(false);
  summary().click();
  expect(info().open).toBe(true);
  const first = info().querySelector('.head-panel')!.firstElementChild!;
  expect(first.matches('[data-head-ceiling]')).toBe(true);
  expect(first.textContent).toBe(ceiling);
  // What Send caps at is still the ceiling.
  expect($('[data-send-price]').textContent).toMatch(/10 sats/);
});

it('a first contact: the chip is the message part, ⓘ has the door price and the ceiling', async () => {
  const source = sourceForSend();
  const read = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await read(), autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 100000, ceiling_msat: 500000 }, rows: [] });
  source.firstContactQuote = async () => ({ recipient: A, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 5000, total_msat: 7000, expires_at: Math.floor(Date.now() / 1000) + 600 });
  await open(source);
  await vi.waitFor(() => expect(head().querySelector('[data-head-door-price]')?.textContent).toBe('1 sat to reach them · 1 sat/message'));
  expect(chip()).toBe('1 sat');
  expect(head().querySelector('[data-head-ceiling]')?.textContent).toBe('At most 7 sats with network fee');
});

it('closes the ⓘ panel on Escape and on a tap outside it, and it opens again', async () => {
  await open(sourceForSend());
  await vi.waitFor(() => expect(chip()).toBe('3 sats'));
  const depth = escapeDepth();
  summary().click();
  await vi.waitFor(() => expect(escapeDepth()).toBe(depth + 1));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(info().open).toBe(false);
  await vi.waitFor(() => expect(escapeDepth()).toBe(depth));
  summary().click();
  await vi.waitFor(() => expect(escapeDepth()).toBe(depth + 1));
  // A tap inside the panel keeps it open; one outside closes it.
  info().querySelector('.head-panel')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(info().open).toBe(true);
  $('[data-composer] textarea').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(info().open).toBe(false);
  summary().click();
  expect(info().open).toBe(true);
});

describe('a contact whose status is not known', () => {
  it('reads unknown, never offline, when nothing says either way', () => {
    expect(headStatus({ linkDown: false, connected: undefined, offline: false })).toBe('unknown');
    expect(headStatus({ linkDown: false, connected: undefined, offline: false, loading: false })).toBe('unknown');
    // A refusal as offline still reads offline.
    expect(headStatus({ linkDown: false, connected: undefined, offline: true })).toBe('offline');
  });
  it.each([
    ['en-US', 'status unknown'],
    ['da-DK', 'status ukendt'],
  ])('shows a dash, and says "status unknown" to a screen reader (%s)', async (locale, words) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
    const source = sourceForSend();
    const peers = source.peers;
    // The host's peer row came without a connected flag.
    source.peers = async () => (await peers()).map((p) => (p.node_id === A ? ({ ...p, connected: undefined } as unknown as Peer) : p));
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active={true} ready={true} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    // Opened first only when it is known to be online, so open it here.
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
    $(`[data-track="peer:${A}"]`).click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`).getAttribute('aria-current')).toBe('true'));
    await vi.waitFor(() => expect(chip()).toBe('3 sats'));
    expect(status()?.dataset.headStatus).toBe('unknown');
    expect(status()?.textContent?.trim()).toBe('–');
    expect(status()?.textContent).not.toMatch(/offline/);
    expect(summary().getAttribute('aria-label')).toContain(words);
  });
});

describe('the refresh spinner while our box is unreachable', () => {
  it('stops after 15 s and becomes the retry mark, which tries again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const source = sourceForSend();
      const read = vi.fn(async () => quote);
      source.priceQuote = read;
      mount = document.createElement('div'); document.body.appendChild(mount);
      dispose = render(() => <ControlCenter source={source} active={true} ready={true} live={false} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
      await vi.waitFor(() => expect(refresh()?.classList.contains('spinning')).toBe(true));
      expect(refresh()?.hasAttribute('data-price-retry')).toBe(false);
      await vi.advanceTimersByTimeAsync(14_000);
      expect(refresh()?.classList.contains('spinning')).toBe(true);
      await vi.advanceTimersByTimeAsync(1500);
      expect(refresh()?.classList.contains('spinning')).toBe(false);
      expect(refresh()?.getAttribute('aria-busy')).toBe('false');
      expect(refresh()?.hasAttribute('data-price-retry')).toBe(true);
      expect(refresh()?.disabled).toBe(false);
      // A tap tries again: the price is read again and the spinner runs for another round.
      const calls = read.mock.calls.length;
      refresh()!.click();
      await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(calls));
      expect(refresh()?.classList.contains('spinning')).toBe(true);
      await vi.advanceTimersByTimeAsync(15_500);
      expect(refresh()?.hasAttribute('data-price-retry')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// One table over the header's states: what a sighted owner reads (chip, status word, the ⓘ mark,
// the refresh) is true, and the line under the input appears only to say why Send is off when
// nothing else in sight says it.
describe('the header, state by state', () => {
  type Row = { name: string; setup?: (s: ReturnType<typeof sourceForSend>) => void; chip: string; status: string; problem: boolean; spinning: boolean; under: string | RegExp };
  // Rooms, an admission resume and the budget reasons for Send are in control-budget and optimistic-h1.
  const rows: Row[] = [
    { name: 'a price known, online', chip: '3 sats', status: 'online', problem: false, spinning: false, under: '' },
    { name: 'the price still being read', setup: (s) => { s.priceQuote = () => new Promise(() => {}); }, chip: '–', status: 'online', problem: false, spinning: true, under: '' },
    { name: 'their node refused as offline', setup: (s) => { everyoneAway(s); s.priceQuote = async () => ({ ...quote, send_unavailable: `Quote unavailable: ${OFFLINE}` }); }, chip: '–', status: 'offline', problem: true, spinning: false, under: /^Nothing is paid now\. When Robin is back/ },
    { name: 'any other price refusal', setup: (s) => { s.priceQuote = async () => ({ ...quote, send_unavailable: 'Quote unavailable: bad gateway' }); }, chip: '–', status: 'online', problem: true, spinning: false, under: '' },
    {
      name: 'a first contact',
      setup: (s) => {
        const read = s.budgetStatus;
        s.budgetStatus = async () => ({ ...await read(), autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 100000, ceiling_msat: 500000 }, rows: [] });
        s.firstContactQuote = async () => ({ recipient: A, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 5000, total_msat: 7000, expires_at: Math.floor(Date.now() / 1000) + 600 });
      },
      // The first contact's own budget line stays under the input: it asks something of the owner.
      chip: '1 sat', status: 'online', problem: false, spinning: false, under: /After that: up to 100 sats a day to Robin/,
    },
  ];
  it.each(rows.map((r) => [r.name, r] as const))('%s', async (_name, row) => {
    const source = sourceForSend();
    row.setup?.(source);
    await open(source);
    await vi.waitFor(() => expect(chip()).toBe(row.chip));
    await vi.waitFor(() => expect(status()?.dataset.headStatus).toBe(row.status));
    expect(summary().classList.contains('problem')).toBe(row.problem);
    expect(refresh()?.classList.contains('spinning') ?? false).toBe(row.spinning);
    if (typeof row.under === 'string') expect(visibleUnderComposer()).toBe(row.under);
    else expect(visibleUnderComposer()).toMatch(row.under);
  });
});

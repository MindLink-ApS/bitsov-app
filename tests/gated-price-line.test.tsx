import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS, SAMPLE_PRESETS } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { FirstContactQuote } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { satsWhole } from '../src/control/format';

// A phone that cannot spend shows a price only where it helps a decision. For
// the first message to someone new, that is one line: why Send waits, then
// what that message costs right now. The itemised door lines and the daily
// choice's cost line stay hidden while the gate holds. A quote that is stale
// or unknown adds nothing: the reason stands alone.

const GATE = {
  en: 'Approve spending on the computer next to your box to send from this phone.',
  da: 'Godkend forbrug på computeren ved siden af din boks for at sende fra denne telefon.',
} as const;
const peer = SAMPLE_PEERS[0];
const NAME = peer.label;
const quote = (over: Partial<FirstContactQuote> = {}): FirstContactQuote => ({
  recipient: peer.node_id, admission_msat: 3000, message_msat: 2000, max_routing_fee_msat: 0, total_msat: 5000,
  expires_at: Math.floor(Date.now() / 1000) + 600, ...over,
});

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); });

function newContact(source: Source, q: (() => Promise<FirstContactQuote>) | null) {
  source.peers = async () => [peer];
  source.messages = async () => [];
  source.budgetStatus = async () => ({
    paused: false, waiting_for_owner: false, preset: 'careful',
    autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
    ceiling_msat: 500_000, spent_msat: 0, unsettled_msat: 0, rows: [],
    presets: SAMPLE_PRESETS, window_ms: 86_400_000, max_daily_msat: 100_000_000, node_grant: null,
  });
  source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 0, max_routing_fee_msat: 0, peer_stale: false });
  if (q) source.firstContactQuote = q;
}
async function mount(source: Source, phone: boolean, scoped: () => boolean = () => false) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(phone ? 'iPhone' : 'Macintosh');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  dispose = render(() => (
    <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null}
      phone={phone} remote={phone} localApproval={!phone} spendScoped={scoped()} />
  ), document.body);
  await vi.waitFor(() => expect(document.querySelector('[data-track^="peer:"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-track^="peer:"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-composer]')).not.toBeNull());
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = 'hello'; box.dispatchEvent(new Event('input', { bubbles: true }));
}
const $ = (s: string) => document.querySelector<HTMLElement>(s);
const reason = () => $('[data-composer] [data-send-disabled-reason]')?.textContent ?? null;

/** What a sighted owner reads: screen-reader-only text and folded ⓘ panels left out. */
const onScreen = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.sr-only').forEach((n) => n.remove());
  copy.querySelectorAll('details:not([open])').forEach((d) => d.querySelectorAll(':scope > :not(summary)').forEach((n) => n.remove()));
  return copy.textContent ?? '';
};
const prices = () => ({
  itemised: $('[data-first-contact-cost]'),
  sendPrice: $('[data-send-price]')?.textContent ?? '',
  doorQuote: $('[data-door-quote]'),
});

it.each(['en', 'da'] as const)('%s: gated with a fresh quote: one line, the reason then the price, and nothing itemised', async (lang) => {
  setLanguagePref(lang);
  const source = sampleSource(); newContact(source, async () => quote());
  await mount(source, true);
  const line = lang === 'en'
    ? `${GATE.en} Right now, the first message to ${NAME} costs up to 5 sats.`
    : `${GATE.da} Lige nu koster den første besked til ${NAME} højst 5 sats.`;
  await vi.waitFor(() => expect(reason()).toBe(line));
  expect(($('[data-composer] [data-send]') as HTMLButtonElement).disabled).toBe(true);
  const p = prices();
  expect(p.itemised).toBeNull();
  expect(p.doorQuote).toBeNull();
  expect(p.sendPrice).toBe('');
  // The phone's own words stay in sight under the input.
  expect($('[data-composer] [data-send-gate-line]')?.textContent).toBe(GATE[lang]);
  // The chip is the message part; the total is behind the header's ⓘ, not in sight twice. The full reason is the screen reader's.
  expect((onScreen().match(/5 sats/g) ?? []).length).toBe(0);
  expect(document.querySelector('.track-head [data-head-chip]')?.textContent).toBe('2 sats');
  expect(document.querySelector('.track-head [data-head-ceiling]')?.textContent).toMatch(/5 sats/);
});

it('gated: the total is the tightest whole-sat ceiling, never "about", while the ungated itemised line keeps its own words', async () => {
  const parts = { admission_msat: 3000, message_msat: 2000, max_routing_fee_msat: 1, total_msat: 5001 };
  // Ungated, the itemised line is unchanged: it still says "about" for parts that round.
  const mac = sampleSource(); newContact(mac, async () => quote(parts));
  await mount(mac, false);
  await vi.waitFor(() => expect($('[data-first-contact-cost]')).not.toBeNull());
  expect($('[data-first-contact-cost]')!.textContent).toContain('about 6 sats');
  dispose?.(); document.body.innerHTML = '';
  const phone = sampleSource(); newContact(phone, async () => quote(parts));
  await mount(phone, true);
  await vi.waitFor(() => expect(reason()).toBe(`${GATE.en} Right now, the first message to ${NAME} costs up to 6 sats.`));
});

it.each([
  ['en', 5_001, 6], ['da', 5_001, 6], ['en', 5_000, 5], ['en', 1, 1], ['da', 999_001, 1000], ['en', 1_234_567, 1235],
] as const)('%s: a total of %i msat reads "up to %i" sats: no about or ca., and never below the total', async (lang, total, figure) => {
  const words = `${satsWhole(figure)} ${figure === 1 ? 'sat' : 'sats'}`;
  setLanguagePref(lang);
  const source = sampleSource(); newContact(source, async () => quote({ admission_msat: total, message_msat: 0, max_routing_fee_msat: 0, total_msat: total }));
  await mount(source, true);
  await vi.waitFor(() => expect(reason()).toContain(words));
  const line = reason()!;
  expect(line).not.toMatch(/\babout\b|\bca\.|cirka/i);
  expect(line.endsWith(`costs up to ${words}.`) || line.endsWith(`højst ${words}.`)).toBe(true);
  expect(figure * 1000).toBeGreaterThanOrEqual(total);
  expect((figure - 1) * 1000).toBeLessThan(total);
});

it.each([
  ['expired', () => async () => quote({ expires_at: Math.floor(Date.now() / 1000) - 5 })],
  ['unavailable', () => async () => { throw { code: 'node', message: 'no quote' }; }],
  ['still loading', () => () => new Promise<FirstContactQuote>(() => {})],
  ['invalid', () => async () => quote({ total_msat: 0 })],
] as const)('gated with a quote that is %s: the reason only, and no price anywhere', async (_what, q) => {
  const source = sampleSource(); newContact(source, q());
  await mount(source, true);
  await vi.waitFor(() => expect(reason()).toBe(GATE.en));
  await new Promise(r => setTimeout(r, 50));
  expect(reason()).toBe(GATE.en);
  const p = prices();
  expect(p.itemised).toBeNull();
  expect(p.doorQuote).toBeNull();
  expect(p.sendPrice).toBe('');
});

it('not gated (the owner computer): the itemised line is unchanged and no gate words show', async () => {
  const source = sampleSource(); newContact(source, async () => quote());
  await mount(source, false);
  await vi.waitFor(() => expect($('[data-first-contact-cost]')).not.toBeNull());
  expect($('[data-first-contact-cost]')!.textContent).toContain('5 sats');
  expect(document.body.textContent).not.toContain(GATE.en);
  expect(document.body.textContent).not.toContain('Right now, the first message');
});

it('a daily-choice sheet already open when the gate starts drops its cost line: the reason carries the price', async () => {
  const source = sampleSource(); newContact(source, async () => quote());
  const open = source.budgetStatus;
  // No daily approval yet: Send opens the daily choice.
  source.budgetStatus = async () => ({ ...await open(), autopay: { state: 'off' as const, open_until_ms: null, ceiling_msat: 0, basis: 'node_grant' as const } } as Awaited<ReturnType<Source['budgetStatus']>>);
  const [scoped, setScoped] = createSignal(true);
  await mount(source, true, scoped);
  await vi.waitFor(() => expect(($('[data-composer] [data-send]') as HTMLButtonElement).disabled).toBe(false));
  ($('[data-composer] [data-send]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect($('[data-first-spend-cost]')).not.toBeNull());
  setScoped(false);
  await vi.waitFor(() => expect(reason()).toBe(`${GATE.en} Right now, the first message to ${NAME} costs up to 5 sats.`));
  expect($('[data-first-spend-cost]')).toBeNull();
  expect($('[data-first-spend-keyboard-cost]')).toBeNull();
});

it('gated, to someone already written to (no door): the reason stays as it is and the message price line is kept', async () => {
  const source = sampleSource();
  const budget = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await budget(), node_grant: null });
  await mount(source, true);
  await vi.waitFor(() => expect(reason()).toBe(GATE.en));
  await vi.waitFor(() => expect($('[data-send-price]')?.textContent ?? '').toMatch(/sat/));
  expect($('[data-first-contact-cost]')).toBeNull();
  expect(document.body.textContent).not.toContain('Right now, the first message');
});

// Review probe (#851): a phone that starts with daily approval off, spending
// locked and no grant never opens the daily-choice sheet (the gate stops Send
// first), so the read-only door quote must still be read while gated.
it('gated from the start, daily approval off and no grant: the door quote is still read, and the price shows once', async () => {
  const source = sampleSource();
  const read = vi.fn(async () => quote());
  newContact(source, read);
  const open = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await open(), autopay: { state: 'off' as const, open_until_ms: null, ceiling_msat: 0, basis: 'node_grant' as const }, node_grant: null } as Awaited<ReturnType<Source['budgetStatus']>>);
  await mount(source, true);
  await vi.waitFor(() => expect(reason()).toBe(`${GATE.en} Right now, the first message to ${NAME} costs up to 5 sats.`));
  expect(read).toHaveBeenCalled();
  expect($('[data-first-spend-cost]')).toBeNull();
  // The chip is the message part; the total is behind the header's ⓘ, not in sight twice. The full reason is the screen reader's.
  expect((onScreen().match(/5 sats/g) ?? []).length).toBe(0);
  expect(document.querySelector('.track-head [data-head-chip]')?.textContent).toBe('2 sats');
  expect(document.querySelector('.track-head [data-head-ceiling]')?.textContent).toMatch(/5 sats/);
});

// Review probe (#851): an emoji-only first message while gated says its
// price once, in the reason; the large-emoji note adds no second amount.
it.each(['en', 'da'] as const)('%s: gated, an emoji-only first message: no emoji price note, and the total is said once', async (lang) => {
  setLanguagePref(lang);
  const source = sampleSource(); newContact(source, async () => quote());
  await mount(source, true);
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = '\u{1F44B}'; box.dispatchEvent(new Event('input', { bubbles: true }));
  const words = lang === 'en' ? 'costs up to 5 sats.' : 'højst 5 sats.';
  await vi.waitFor(() => expect(reason()?.endsWith(words)).toBe(true));
  await new Promise(r => setTimeout(r, 50));
  expect($('[data-emoji-price]')).toBeNull();
  // Said once, behind the header's ⓘ; nothing in sight repeats it.
  expect((onScreen().match(/\b5 sats?\b/g) ?? []).length).toBe(0);
  expect(document.querySelector('.track-head [data-head-ceiling]')?.textContent).toMatch(/\b5 sats\b/);
});

it('not gated, an emoji-only message keeps its price note', async () => {
  const source = sampleSource(); newContact(source, async () => quote());
  await mount(source, false);
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = '\u{1F44B}'; box.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect($('[data-emoji-price]')).not.toBeNull());
});

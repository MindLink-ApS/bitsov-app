import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS, SAMPLE_PRESETS } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { FirstContactQuote, NodeGrantSummary } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

// An emoji-only draft says it sends a paid message, with its price. On a phone
// that cannot spend, nothing can go, so the reason is the one money line: the
// emoji note gives way, for a first contact and a returning one alike.

const GATE = {
  en: 'Approve spending on the computer next to your box to send from this phone.',
  da: 'Godkend forbrug på computeren ved siden af din boks for at sende fra denne telefon.',
} as const;
const NOTE = { en: 'Sent as a message', da: 'Sendes som en besked' } as const;
const peer = SAMPLE_PEERS[0];

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); });

const quote = (): FirstContactQuote => ({
  recipient: peer.node_id, admission_msat: 3000, message_msat: 2000, max_routing_fee_msat: 0, total_msat: 5000,
  expires_at: Math.floor(Date.now() / 1000) + 600,
});
function newContact(source: Source) {
  source.peers = async () => [peer];
  source.messages = async () => [];
  source.budgetStatus = async () => ({
    paused: false, waiting_for_owner: false, preset: 'careful',
    autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
    ceiling_msat: 500_000, spent_msat: 0, unsettled_msat: 0, rows: [],
    presets: SAMPLE_PRESETS, window_ms: 86_400_000, max_daily_msat: 100_000_000, node_grant: null,
  });
  source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 0, max_routing_fee_msat: 0, peer_stale: false });
  source.firstContactQuote = async () => quote();
}
const noGrant = (source: Source) => {
  const budget = source.budgetStatus;
  source.budgetStatus = async () => ({ ...await budget(), node_grant: null });
};
const withGrant = (source: Source) => {
  const budget = source.budgetStatus;
  const expires = Date.now() + 3_600_000;
  const g: NodeGrantSummary = { expires_at_ms: expires, budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 10_000, message_per_payment_max_msat: 10_000 } as NodeGrantSummary;
  source.budgetStatus = async () => ({ ...await budget(), node_grant: g });
};
async function mount(source: Source, phone: boolean) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(phone ? 'iPhone' : 'Macintosh');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  dispose = render(() => (
    <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null}
      phone={phone} remote={phone} localApproval={!phone} spendScoped={false} />
  ), document.body);
  await vi.waitFor(() => expect(document.querySelector('[data-track^="peer:"]')).not.toBeNull());
  document.querySelector<HTMLButtonElement>('[data-track^="peer:"]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-composer]')).not.toBeNull());
}
const type = (text: string) => {
  const box = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
};
const $ = (s: string) => document.querySelector<HTMLElement>(s);
const reason = () => $('[data-composer] [data-send-disabled-reason]')?.textContent ?? null;

/** What a sighted owner reads: screen-reader-only text and folded ⓘ panels left out. */
const onScreen = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.sr-only').forEach((n) => n.remove());
  copy.querySelectorAll('details:not([open])').forEach((d) => d.querySelectorAll(':scope > :not(summary)').forEach((n) => n.remove()));
  return copy.textContent ?? '';
};
const send = () => $('[data-composer] [data-send]') as HTMLButtonElement;

it.each(['en', 'da'] as const)('%s: gated, first contact, a 👍 draft: the reason with its one price, and no emoji price line', async (lang) => {
  setLanguagePref(lang);
  const source = sampleSource(); newContact(source);
  await mount(source, true);
  type('👍');
  const line = lang === 'en'
    ? `${GATE.en} Right now, the first message to ${peer.label} costs up to 5 sats.`
    : `${GATE.da} Lige nu koster den første besked til ${peer.label} højst 5 sats.`;
  await vi.waitFor(() => expect(reason()).toBe(line));
  expect(send().disabled).toBe(true);
  expect($('[data-emoji-price]')).toBeNull();
  expect(document.body.textContent).not.toContain(NOTE[lang]);
  // The chip is the message part; the total is behind the header's ⓘ, not in sight twice. The full reason is the screen reader's.
  expect((onScreen().match(/5 sats/g) ?? []).length).toBe(0);
  expect(document.querySelector('.track-head [data-head-chip]')?.textContent).toBe('2 sats');
  expect(document.querySelector('.track-head [data-head-ceiling]')?.textContent).toMatch(/5 sats/);
});

it.each(['en', 'da'] as const)('%s: gated, returning contact, a 👍 draft: the reason, and no emoji price line', async (lang) => {
  setLanguagePref(lang);
  const source = sampleSource(); noGrant(source);
  await mount(source, true);
  type('👍');
  await vi.waitFor(() => expect(reason()).toBe(GATE[lang]));
  expect(send().disabled).toBe(true);
  expect($('[data-emoji-price]')).toBeNull();
  expect(document.body.textContent).not.toContain(NOTE[lang]);
});

it('not gated (the phone has a grant): the same 👍 draft keeps its emoji price line', async () => {
  const source = sampleSource(); withGrant(source);
  await mount(source, true);
  type('👍');
  await vi.waitFor(() => expect($('[data-emoji-price]')).not.toBeNull());
  // One price for every message, the header's: the line says only what the press sends.
  expect($('[data-emoji-price]')!.textContent).toBe('Sent as a message.');
  expect(reason()).not.toBe(GATE.en);
});

it('not gated (the computer): a 👍 draft to a new contact keeps its emoji price line', async () => {
  const source = sampleSource(); newContact(source);
  await mount(source, false);
  type('👍');
  await vi.waitFor(() => expect($('[data-emoji-price]')).not.toBeNull());
  expect($('[data-emoji-price]')!.textContent).toBe('Sent as a message.');
  // A first contact: the most it can cost stands by the field instead.
  await vi.waitFor(() => expect($('[data-first-message-max]')).not.toBeNull());
});

it('gated, a text draft: no emoji note either way (only an emoji-only draft gets one)', async () => {
  const source = sampleSource(); noGrant(source);
  await mount(source, true);
  type('hello 👍');
  await vi.waitFor(() => expect(reason()).toBe(GATE.en));
  expect($('[data-emoji-price]')).toBeNull();
});

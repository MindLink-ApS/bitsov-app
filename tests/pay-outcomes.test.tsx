import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter, STILL_SENDING_MS } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import type { PaymentReceipt } from '../src/control/types';

// After Confirm the person is never left guessing, whatever the host answers. Every result has a
// card in the chat (a receipt, a failure, or a result not known yet), and on a phone the panel
// steps aside so it is seen; or, only where the host proves nothing was paid and there is no card,
// the panel stays and one line says so.

const NOTHING = 'Intet blev betalt.';
const DONT = 'Betal ikke igen';
type Want = 'receipt' | 'failed' | 'open' | 'refused' | 'unknown' | 'line';
const receipt = (status: PaymentReceipt['status']) => async (_: unknown, msat: number): Promise<PaymentReceipt> => ({ method: 'keysend', amount_msat: msat, status, paid_at_ms: Date.now() });
const refuse = (code: string, message = 'Host words.', more: object = {}) => async (): Promise<PaymentReceipt> => { throw { code, message, ...more }; };

/** Every answer a direct payment can get from the host (do_payment_pay / do_payment_keysend, money_post_with). */
const OUTCOMES: [string, Want, (dest: unknown, msat: number) => Promise<PaymentReceipt>, string?][] = [
  ['settled', 'receipt', receipt('settled')],
  ['failed at the node', 'failed', receipt('failed')],
  ['pending', 'open', receipt('pending')],
  ['in flight', 'open', receipt('inflight')],
  // Proven unpaid, with a card.
  ...['spend_refused', 'invalid', 'not_dispatched', 'price_quote_unavailable', 'budget_ledger_full'].map((c) => [c, 'refused', refuse(c)] as [string, Want, ReturnType<typeof refuse>]),
  ['the box cannot see the chain', 'refused', refuse('not_ready', 'x', { reason: 'chain_unavailable' })],
  // Proven unpaid, no card: the line.
  ['price_changed', 'line', refuse('price_changed'), 'Prisen ændrede sig'],
  ['price_cap_exceeded', 'line', refuse('price_cap_exceeded'), 'Prisen ændrede sig'],
  ['not_ready', 'line', refuse('not_ready'), 'Din boks er ikke klar endnu'],
  ['spend_locked', 'line', refuse('spend_locked'), 'skal godkendes igen'],
  ['spend_expired', 'line', refuse('spend_expired'), 'skal godkendes igen'],
  ...['budget_paused', 'budget_exhausted', 'ceiling_exhausted', 'budget_needed', 'first_contact',
    'grant_ended', 'grant_per_call', 'grant_exhausted', 'grant_recipient', 'grant_unpriced', 'grant_paused', 'grant_failures_pending', 'grant_rate_limited',
    'grant_velocity', 'grant_ledger', 'grant_refused', 'grant_first_contact', 'grant_no_envelope', 'grant_unknown',
  ].map((c) => [c, 'line', refuse(c), 'Host words.'] as [string, Want, ReturnType<typeof refuse>, string]),
  ['grant_messaging', 'line', refuse('grant_messaging'), 'Denne tilladelse dækker beskeder og opkald'],
  // Not proven either way: a card that says so, and no other payment until it is checked.
  ...['spend_unknown', 'payment_unknown', 'app_not_ready', 'budget_unreadable', 'node', 'grant_from_a_newer_host', 'never_seen'].map((c) => [c, 'unknown', refuse(c)] as [string, Want, ReturnType<typeof refuse>]),
  ['an error with no code', 'unknown', async () => { throw new Error('the bridge broke'); }],
];

const [box, setBox] = createSignal(SAMPLE_OWN_ID);
let dispose: (() => void) | undefined;
afterEach(() => { setBox(SAMPLE_OWN_ID); dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); });

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const text = (sel: string) => $(sel)?.textContent ?? '';
const fill = (sel: string, value: string) => { const el = $<HTMLInputElement>(sel)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
const cards = () => document.querySelectorAll('[data-artifact="payment"], [data-artifact="failed"]').length;
const PAY = '[data-composer-panel="pay"] [data-send]';
const NOTE = '[data-composer-note]';
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function openReview(phone: boolean, answer: (dest: unknown, msat: number) => Promise<PaymentReceipt>) {
  vi.useFakeTimers();
  setLanguagePref('da');
  if (phone) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    vi.stubGlobal('__TAURI_INTERNALS__', {});
  }
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  const pay = vi.fn(answer);
  source.keysend = pay as unknown as typeof source.keysend;
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={box()} firstRun={null} phone={phone} />, document.body);
  await vi.waitFor(() => expect($('[data-track^="peer:"]')).not.toBeNull());
  $('[data-track^="peer:"]')!.click();
  await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
  expect(!!$('[data-phone-shell="true"]')).toBe(phone);
  $('[data-composer-mode="pay"]')!.click();
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'Direkte')!.click();
  fill('[data-pay-pubkey]', '02' + '11'.repeat(32));
  fill('[data-pay-amount]', '400');
  await vi.waitFor(() => expect($<HTMLButtonElement>(PAY)!.disabled).toBe(false));
  const before = cards();
  $(PAY)!.click();
  await tick();
  return { source, pay, before };
}
async function confirm(phone: boolean, answer: (dest: unknown, msat: number) => Promise<PaymentReceipt>) {
  const { pay, before } = await openReview(phone, answer);
  $('[data-pay-confirm]')!.click();
  await tick();
  expect(pay).toHaveBeenCalledTimes(1);
  return { pay, before };
}
const mode = () => $('[data-composer]')!.getAttribute('data-mode');

for (const phone of [true, false]) {
  describe(phone ? 'phone' : 'Mac', () => {
    it.each(OUTCOMES)('%s: %s', async (_name, want, answer, why) => {
      const { pay, before } = await confirm(phone, answer);
      await tick(50);
      expect($('[data-composer-paying]'), 'no longer on its way').toBeNull();
      expect($('[data-pay-confirm]')).toBeNull();
      if (want === 'line') {
        expect(cards()).toBe(before);
        expect(mode(), 'the panel stays').toBe('pay');
        expect(document.querySelectorAll(NOTE)).toHaveLength(1);
        expect(text(NOTE).startsWith(NOTHING) || text(NOTE).endsWith(NOTHING)).toBe(true);
        expect(text(NOTE)).toContain(why!);
        expect($<HTMLInputElement>('[data-pay-amount]')!.value, 'what was typed is kept').toBe('400');
      } else {
        expect(cards(), 'a card in the chat').toBe(before + 1);
        expect(mode(), 'a phone shows the chat').toBe(phone ? 'message' : 'pay');
        const all = document.querySelectorAll('[data-artifact="payment"], [data-artifact="failed"]');
        const card = all[all.length - 1];
        if (want === 'receipt') expect(card.querySelector('[data-pay-settled]')).not.toBeNull();
        if (want === 'failed') expect(card.textContent).toContain('mislykkedes');
        if (want === 'refused') expect(card.querySelector('.kind')!.textContent).toBe('Betaling ikke sendt');
        const open = want === 'open' || want === 'unknown';
        expect(card.querySelector('[data-pay-unknown]')?.textContent?.includes(DONT) ?? false).toBe(open);
        expect(card.textContent!.includes(NOTHING), 'never said where it is not proven').toBe(false);
        if (open) {
          // No second payment until it is checked, from a panel opened again too.
          if (phone) $('[data-composer-mode="pay"]')!.click();
          await tick(50);
          fill('[data-pay-pubkey]', '02' + '11'.repeat(32));
          fill('[data-pay-amount]', '400');
          await tick(50);
          expect($<HTMLButtonElement>(PAY)!.disabled).toBe(true);
          expect(text('[data-send-disabled-reason]')).toContain('kendes ikke endnu');
          $<HTMLFormElement>('form[data-composer]')!.requestSubmit();
          await tick(50);
          expect($('[data-pay-confirm]')).toBeNull();
        }
      }
      expect(pay).toHaveBeenCalledTimes(1);
    });

    it('a limit reached while the review is open turns Confirm off and says why over it', async () => {
      const { source, pay } = await openReview(phone, receipt('settled'));
      const now = $<HTMLButtonElement>('[data-pay-confirm]')!;
      expect(now.disabled).toBe(false);
      expect($('[data-pay-precheck]')).toBeNull();
      const budget = source.budgetStatus;
      source.budgetStatus = async () => ({ ...await budget(), ceiling_msat: 100_000 });
      await vi.waitFor(() => expect($('[data-pay-precheck]')).not.toBeNull(), { timeout: 20_000 });
      const off = $<HTMLButtonElement>('[data-pay-confirm]')!, why = $('[data-pay-precheck]')!;
      expect(off.disabled).toBe(true);
      expect(off.getAttribute('aria-describedby')).toContain(why.id);
      expect(why.compareDocumentPosition(off) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      off.click();
      await tick(50);
      expect(pay).not.toHaveBeenCalled();
      // Back: the same reason over Pay, and nothing asks for what is filled in.
      $('[data-pay-back]')!.click();
      await tick();
      expect($<HTMLButtonElement>(PAY)!.disabled).toBe(true);
      expect($('[data-pay-precheck]')).not.toBeNull();
      expect($('[data-send-disabled-reason]')).toBeNull();
    });

    it('says at once what is on its way, and after 10 s not to pay again, until the result', async () => {
      let answer!: (r: PaymentReceipt) => void;
      const { pay } = await confirm(phone, () => new Promise((r) => { answer = r; }));
      const line = () => text('[data-composer-paying]');
      expect(line()).toBe('Betaler op til 405 sats… Testpenge');
      await tick(STILL_SENDING_MS - 200);
      expect(line()).toBe('Betaler op til 405 sats… Testpenge');
      await tick(400);
      expect(line()).toBe('Betaler stadig. Betal ikke igen.');
      await tick(60_000);
      expect(line()).toBe('Betaler stadig. Betal ikke igen.');
      expect($<HTMLButtonElement>(PAY)!.disabled).toBe(true);
      answer({ method: 'keysend', amount_msat: 400_000, status: 'settled', paid_at_ms: Date.now() });
      await tick(50);
      expect($('[data-composer-paying]')).toBeNull();
      expect($('[data-pay-settled]')).not.toBeNull();
      expect(pay).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a refusal with no card of its own', 'price_changed', 'Betaling ikke sendt'],
      ['a refusal with a card', 'invalid', 'Betaling ikke sendt'],
      ['a result not known', 'node', 'Betal ikke igen'],
    ])('belongs to the box where Pay was pressed: %s, answered while the app is on another one', async (_name, code, words) => {
      let fail!: () => void;
      const { before } = await confirm(phone, () => new Promise((_, no) => { fail = () => no({ code, message: 'x' }); }));
      expect($('[data-composer-paying]')).not.toBeNull();
      setBox('9'.repeat(64));
      await tick();
      expect($('[data-composer-paying]'), 'not a payment of this box').toBeNull();
      fail();
      await tick(50);
      expect(text(NOTE)).not.toContain(NOTHING);
      expect(cards(), 'the other box paid and refused nothing').toBe(0);
      setBox(SAMPLE_OWN_ID);
      await tick(50);
      expect(cards()).toBe(before + 1);
      expect(text('[data-artifact="failed"]')).toContain(words);
    });

    it('is said too when the form was edited, the panel closed, or another chat opened meanwhile', async () => {
      for (const meanwhile of ['edited', 'closed', 'left'] as const) {
        let fail!: () => void;
        const { before } = await confirm(phone, () => new Promise((_, no) => { fail = () => no({ code: 'price_changed', message: 'x' }); }));
        if (meanwhile === 'edited') fill('[data-pay-note]', 'mere');
        if (meanwhile === 'closed') $('[data-composer-panel="pay"] [data-composer-close]')!.click();
        const tracks = document.querySelectorAll<HTMLElement>('[data-track^="peer:"]');
        if (meanwhile === 'left') tracks[1].click();
        await tick();
        expect(!!$('[data-composer-paying]'), 'the line belongs to its own chat').toBe(meanwhile !== 'left');
        fail();
        await tick(50);
        if (meanwhile === 'left') {
          expect($(NOTE)).toBeNull();
          document.querySelectorAll<HTMLElement>('[data-track^="peer:"]')[0].click();
          await tick(50);
          expect(cards()).toBe(before + 1);
          expect(text('[data-artifact="failed"]')).toContain('Betaling ikke sendt');
          expect(text('[data-artifact="failed"]')).toContain(NOTHING);
        } else {
          expect(text(NOTE)).toContain(NOTHING);
          expect(mode()).toBe(meanwhile === 'edited' ? 'pay' : 'message');
        }
        dispose!(); dispose = undefined; document.body.innerHTML = ''; vi.useRealTimers();
      }
    });
  });
}

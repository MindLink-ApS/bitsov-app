import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlCenter, SLOW_WORK_MS } from '../src/control/Shell';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { sampleBolt11, sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';

// A press the box takes its time over: the button says at once what it does, takes no
// second press, and after ten seconds one line says it is slow. Never that it failed.

const A = 'a'.repeat(64);
let mount: HTMLElement;
let dispose: (() => void) | undefined;
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\u202f|\u00a0/g, ' ');
const send = () => $<HTMLButtonElement>('[data-composer] [data-send]')!;
const type = (sel: string, value: string) => { const el = $<HTMLInputElement>(sel)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); localStorage.clear(); resetContactsForTests(); setPetname(A, 'Robin'); setLanguagePref('da'); });
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.useRealTimers(); setLanguagePref('system'); });

async function open(extra: Partial<Source>) {
  const source = Object.assign(sampleSource({ firstLiveMs: 1e9 }), extra);
  mount = document.createElement('div');
  document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
  $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
  await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
  return source;
}
/** Settled by hand: the box that takes its time. */
function late<T>() {
  let yes!: (v: T) => void;
  let no!: (e: unknown) => void;
  const answer = new Promise<T>((resolve, reject) => { yes = resolve; no = reject; });
  return { answer, yes, no };
}
const request = async () => {
  $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
  type('[data-request-amount]', '400');
  await vi.waitFor(() => expect(send().disabled).toBe(false));
};

describe('making a request', () => {
  it('says so on the button at once, takes one press, and after ten seconds says it is slow', async () => {
    const box = late<Awaited<ReturnType<Source['invoiceCreate']>>>();
    const invoiceCreate = vi.fn(() => box.answer);
    await open({ invoiceCreate: invoiceCreate as never });
    await request();
    expect(send().textContent!.trim()).toBe('Lav anmodning');
    send().click();
    // In the same turn: no timer has run.
    expect(send().textContent!.trim()).toBe('Laver anmodning…');
    expect(send().disabled).toBe(true);
    send().click();
    $<HTMLFormElement>('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(SLOW_WORK_MS - 500);
    expect(invoiceCreate).toHaveBeenCalledTimes(1);
    expect($('[data-send-slow]')).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(text('[data-send-slow]')).toBe('Det tager længere tid end normalt. Vent lidt.');
    expect($('[data-send-slow]')!.getAttribute('role')).toBe('status');
    expect(text('[data-composer]')).not.toMatch(/mislyk|fejl|ikke sendt/i);
    box.yes({ bolt11: sampleBolt11(400_000, null, 'ab'.repeat(32)), amount_msat: 400_000, note: null, expires_at_ms: Date.now() + 3_600_000 });
    await vi.waitFor(() => expect($('[data-request-created]')).not.toBeNull());
    expect(text('[data-request-created] .basis')).toMatch(/^Anmodningen på 400 sats er klar\. Send den til Robin/);
    expect($('[data-send-slow]')).toBeNull();
    expect(send().textContent!.trim()).toBe('Lav anmodning');
  });

  it('a box that refuses frees the button, and the next wait starts its own ten seconds', async () => {
    const first = late<never>();
    const second = late<never>();
    const answers = [first.answer, second.answer];
    await open({ invoiceCreate: (() => answers.shift()!) as never });
    await request();
    send().click();
    await vi.advanceTimersByTimeAsync(SLOW_WORK_MS + 100);
    expect($('[data-send-slow]')).not.toBeNull();
    first.no({ code: 'node', message: 'Boksen svarede ikke.' });
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    expect($('[data-send-slow]')).toBeNull();
    send().click();
    await vi.advanceTimersByTimeAsync(SLOW_WORK_MS - 500);
    expect($('[data-send-slow]')).toBeNull();
    expect(send().textContent!.trim()).toBe('Laver anmodning…');
  });
});

describe('sending', () => {
  it('while the box is asked for an approval, the button says that, never "sending"', async () => {
    const box = late<never>();
    const budgetApprove = vi.fn(() => box.answer);
    await open({ budgetApprove: budgetApprove as never });
    type('[data-message-draft]', 'Hej');
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    send().click();
    await vi.waitFor(() => expect($('[data-first-spend-sheet]')).not.toBeNull());
    $<HTMLButtonElement>('[data-first-spend-sheet] [data-first-spend-allow]')!.click();
    await vi.waitFor(() => expect(budgetApprove).toHaveBeenCalledTimes(1));
    expect(send().textContent!.trim()).toBe('Spørger din boks…');
    expect(send().getAttribute('aria-label')).toBe('Spørger din boks…');
    expect(send().disabled).toBe(true);
    send().click();
    await vi.advanceTimersByTimeAsync(SLOW_WORK_MS + 100);
    expect(text('[data-send-slow]')).toBe('Det tager længere tid end normalt. Vent lidt.');
    expect(budgetApprove).toHaveBeenCalledTimes(1);
  });

  it('with payments open, the message is in the chat as "Sender" at once and the field is free', async () => {
    const box = late<never>();
    const sent = vi.fn(() => box.answer);
    const base = sampleSource({ firstLiveMs: 1e9 });
    await open({
      send: sent as never,
      budgetStatus: (async () => ({ ...await base.budgetStatus(), autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, ceiling_msat: 500_000 }, rows: [{ target: A, room: false, limit_msat: 100_000, spent_msat: 0 }] })) as never,
      priceQuote: (async () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 1, peer_stale: false, max_routing_fee_msat: 0 })) as never,
    });
    type('[data-message-draft]', 'Hej');
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    send().click();
    expect(text('[data-sending]')).toMatch(/^HejSender/);
    expect($<HTMLTextAreaElement>('[data-message-draft]')!.value).toBe('');
    send().click();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe('one word', () => {
  it.each([['da', /faktura/i], ['en', /invoice/i]] as const)('nothing about asking a friend for money says "%s" invoice', async (lang, word) => {
    setLanguagePref(lang);
    const { bolt11 } = { bolt11: sampleBolt11(400_000, 'middag', 'ab'.repeat(32)) };
    await open({ invoiceCreate: (async () => ({ bolt11, amount_msat: 400_000, note: 'middag', expires_at_ms: Date.now() + 3_600_000 })) as never });
    await request();
    expect(text('[data-composer-panel="request"]')).not.toMatch(word);
    send().click();
    await vi.waitFor(() => expect($('[data-artifact="invoice"]')).not.toBeNull());
    expect(text('[data-composer-panel="request"]')).not.toMatch(word);
    expect(text('[data-artifact="invoice"]')).not.toMatch(word);
    expect($('[data-artifact="invoice"] svg.qr')!.getAttribute('aria-label')).not.toMatch(word);
  });
});

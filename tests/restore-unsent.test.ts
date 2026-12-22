import { describe, expect, it } from 'vitest';
import { appDa, appEn } from '../src/appCopy';
import { controlDa, controlEn } from '../src/controlCopy';
import { restorableFailed } from '../src/control/Shell';
import type { Artifact } from '../src/control/types';

const failed = (over: Record<string, unknown> = {}): Artifact => ({
  id: 'f', at: 0, type: 'failed', action: 'Not sure', error: { code: 'payment_unknown', message: 'x' }, text: 'words',
  op: { op_id: 'op', kind: 'message', peer: 'p', call_id: null, state: 'unpaid', cap_msat: 1, paid_msat: 0, message_id: null }, ...over,
} as Artifact);

describe('the words go back to the field only once nothing was paid', () => {
  it('only a kept, unconfirmed card whose payment the host records as unpaid', () => {
    expect(restorableFailed(failed())).toBe(true);
    for (const state of ['unknown', 'dispatching', 'paid', 'paid_undelivered', 'failed_paid', 'settled', 'admission_resumable', 'closed']) {
      expect(restorableFailed(failed({ op: { ...(failed() as { op: object }).op, state } })), state).toBe(false);
    }
    expect(restorableFailed(failed({ op: undefined }))).toBe(false);
    expect(restorableFailed(failed({ text: undefined }))).toBe(false);
    expect(restorableFailed(failed({ confirmedBy: 'm-1' }))).toBe(false);
  });

  it('D7’s words, in English and Danish', () => {
    expect(appEn.chatPutBackInTheBox).toBe('Put back to edit');
    expect(appDa.chatPutBackInTheBox).toBe('Læg tilbage for at rette');
    expect(appEn.uiSendOrClearTheMessageInTheBox).toBe('First send or delete what you’re writing now. Then put the unsent message back.');
    expect(appDa.uiSendOrClearTheMessageInTheBox).toBe('Send eller slet først det, du er ved at skrive. Læg så den usendte besked tilbage.');
    expect(appEn.chatNotSentNothingWasPaid).toBe('Not sent. Nothing was paid.');
    expect(appDa.chatNotSentNothingWasPaid).toBe('Ikke sendt. Intet blev betalt.');
    expect(appEn.chatBackInTheMessageField).toBe('Your message is back in the message field. Send asks for the price again.');
    expect(appDa.chatBackInTheMessageField).toBe('Din besked er tilbage i feltet. Når du sender, vises prisen igen.');
    expect(controlEn.caNotSentYourMessageIsBackInTheBox).toBe('Not sent. Your message is back in the message field; press Send to try again.');
    expect(controlEn.caNotSentNothingWasPaidTheMessageIsKept).toBe('Not sent. Nothing was paid. The message stays in this chat until you quit BitSov: put it back to edit and try again.');
  });

  it('no English chat or composer string calls the message field "the box" (there, the box is the node)', () => {
    const field = /\b(back in the box|in the box first|put it back in the box|Put back in the box|the message in the box)\b/i;
    const all = { ...appEn, ...controlEn } as Record<string, string>;
    expect(Object.entries(all).filter(([, v]) => field.test(v)).map(([k]) => k)).toEqual([]);
    expect(controlDa.caNotSentYourMessageIsBackInTheBox).toContain('feltet');
  });
});

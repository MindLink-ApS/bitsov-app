import { render } from 'solid-js/web';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { SoftError } from '../src/control/SoftError';
import { asActionError, peerNotReadyMessage } from '../src/control/state';
import { provenUnpaid, sendFacts } from '../src/control/paymentOutcome';
import { splitNodeText, softenError } from '../src/control/userFacing';
import { inviteProblem } from '../src/control/inviteProblem';
import { refusalWords } from '../src/control/call';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); });

const NOT_SENT = { en: 'Not sent - nothing was paid.', da: 'Ikke sendt – intet blev betalt.' };
const UNKNOWN = { en: 'Outcome unknown; another spend is blocked until reconciled.', da: 'Udfaldet er ukendt; nye betalinger er blokeret, indtil det er afklaret.' };

describe('the box\'s own text stays behind Details', () => {
  it.each(['en', 'da'] as const)('a refusal in %s has one language on the line', (lang) => {
    setLanguagePref(lang);
    const read = (code: string, message: string) => softenError(asActionError({ code, message }).message);
    expect(read('not_dispatched', `${NOT_SENT.en} Payment failed: no path`)).toEqual({ summary: NOT_SENT[lang], detail: 'Payment failed: no path', money: true });
    expect(read('spend_unknown', `${UNKNOWN.en} /messages/compose failed (503): Insufficient free disk space`))
      .toEqual({ summary: UNKNOWN[lang], detail: '/messages/compose failed (503): Insufficient free disk space', money: true });
    const fee = read('not_dispatched', `${NOT_SENT.en} Network fee would exceed your limit. (route fee too high)`);
    expect(fee.detail).toBe('route fee too high');
    expect(fee.summary).toBe(lang === 'da' ? 'Ikke sendt – intet blev betalt. Netværksgebyret ville overstige din grænse.' : 'Not sent - nothing was paid. Network fee would exceed your limit.');
  });
  it('the host\'s own sentences stay whole, and so does a money warning about an unknown result', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      for (const message of [
        NOT_SENT.en,
        `${NOT_SENT.en} Their box is still catching up. Try again shortly.`,
        `${NOT_SENT.en} Your node is not in this room's member list.`,
        `${UNKNOWN.en} Check the pending result before sending again.`,
        `${UNKNOWN.en} The node reports 500 msat paid, beyond the confirmed ceiling (400). Funds may already have moved; do not retry.`,
      ]) expect(splitNodeText(asActionError({ code: 'x', message }).message), `${lang} ${message}`).toBeNull();
    }
  });
  it('shows the text under Details', () => {
    setLanguagePref('da');
    dispose = render(() => <SoftError message={asActionError({ code: 'not_dispatched', message: `${NOT_SENT.en} Payment failed: no path` }).message} />, document.body);
    expect(document.querySelector('[data-soft-summary]')!.textContent).toBe(NOT_SENT.da);
    expect(document.querySelector('[data-soft-detail]')!.textContent).toContain('Payment failed: no path');
  });
});

describe('proven refusals', () => {
  it('a call at its time limit or with a too dear hang-up holds nothing', () => {
    for (const code of ['call_duration_cap', 'call_closing_above_limit']) {
      expect(provenUnpaid(code), code).toBe(true);
      expect(sendFacts(code)).toEqual({ paymentKnown: true, fenceCleared: true });
    }
  });
  it('codes the host does not prove stay unknown', () => {
    // `call_not_reachable` reaches this box after the offer was paid; `call_renew_not_due` is no payment at all.
    for (const code of ['disk_low', 'box_locked', 'call_not_reachable', 'call_renew_not_due', 'duplicate_payment', 'payee_not_allowed']) expect(provenUnpaid(code), code).toBe(false);
  });
  it.each([
    ['Not sent - nothing was paid. Your box is low on disk space. Free up space, then try again.', 'Ikke sendt – intet blev betalt. Din boks mangler diskplads. Frigør plads, og prøv igen.'],
    ['Not sent - nothing was paid. Your box or theirs is low on disk space. Check yours, then try again.', 'Ikke sendt – intet blev betalt. Din eller deres boks mangler diskplads. Tjek din, og prøv igen.'],
    ['Not sent - nothing was paid. Their box is still catching up. Try again shortly.', 'Ikke sendt – intet blev betalt. Deres boks er ved at komme ajour. Prøv igen om lidt.'],
    ['Not sent - nothing was paid. Their box cannot reach Bitcoin right now. Try again later.', 'Ikke sendt – intet blev betalt. Deres boks har ikke forbindelse til Bitcoin lige nu. Prøv igen senere.'],
    ['Your box has already used this payment, so it may have gone through. Nothing new was paid. Check your payments first.', 'Din boks har allerede brugt denne betaling, så den kan være gået igennem. Intet nyt blev betalt. Tjek dine betalinger først.'],
    ['Your box is not allowed to pay this recipient. Nothing was paid. Ask its owner to allow them.', 'Din boks må ikke betale denne modtager. Intet blev betalt. Bed boksens ejer om at tillade det.'],
    ['This call has reached its longest time. The next minute was not paid. Call again to keep talking.', 'Opkaldet har nået sin længste tid. Det næste minut blev ikke betalt. Ring igen for at tale videre.'],
  ])('%s', (en, da) => {
    setLanguagePref('da');
    expect(asActionError({ code: 'x', message: en }).message).toBe(da);
    expect(softenError(da)).toMatchObject({ summary: da, detail: null, money: true });
  });
  it('a too dear hang-up has the app\'s own words, in the language of the moment', () => {
    const words = refusalWords({ code: 'call_closing_above_limit', message: 'x' })!;
    expect(words()).toBe('Hanging up would cost more than your box allows. Nothing was paid. Ask them about their price.');
    setLanguagePref('da');
    expect(words()).toBe('At lægge på ville koste mere, end din boks tillader. Intet er betalt. Spørg dem om deres pris.');
  });
});

describe('a contact\'s box that is not ready', () => {
  it('only says it cannot reach Bitcoin when that is the reason', () => {
    expect(peerNotReadyMessage('peer_not_ready:not_synced', 'Robin')).toBe('Robin’s box is still catching up. Try again shortly.');
    expect(peerNotReadyMessage('peer_not_ready:chain_unavailable', 'Robin')).toBe('Robin’s box cannot reach Bitcoin right now. Try again later.');
    setLanguagePref('da');
    expect(peerNotReadyMessage('peer_not_ready:not_synced', 'Robin')).toBe('Robins boks er ved at komme ajour. Prøv igen om lidt.');
    expect(peerNotReadyMessage('peer_not_ready:chain_unavailable', 'Robin')).toBe('Robins boks har ikke forbindelse til Bitcoin lige nu. Prøv igen senere.');
  });
});

describe('invites', () => {
  const da = (raw: string, which: 'create' | 'redeem') => { setLanguagePref('da'); return inviteProblem(raw, which); };
  it.each([
    ['/invites/accept failed (400): invalid invite: invite expired at 1766000000 (now 1766000001)', 'Invitationen er udløbet. Bed om en ny.'],
    ['/invites/accept failed (400): wrong invitee', 'Invitationen er lavet til en anden boks. Bed om en, der er lavet med dit id.'],
    ['/invites/accept failed (400): invalid invite: invalid signature', 'Linket til invitationen er ufuldstændigt eller ændret. Kopiér hele linket igen.'],
    ['/invites/accept failed (400): invalid token base64: Invalid padding', 'Linket til invitationen er ufuldstændigt eller ændret. Kopiér hele linket igen.'],
    ['that does not look like a BitSov invite', 'Linket til invitationen er ufuldstændigt eller ændret. Kopiér hele linket igen.'],
    ['/invites/accept failed (400): invalid invite: unsupported invite version: 9 (supported: 1..=2)', 'Invitationen kræver en nyere boks. Opdatér din boks, og prøv igen.'],
    ['/invites/accept failed (429): invite accept rate limit exceeded', 'For mange forsøg. Vent et minut, og prøv igen.'],
    ['/invites/accept failed (500): failed to persist accepted invite: busy', 'Invitationen kunne ikke accepteres lige nu. Prøv igen om lidt.'],
  ])('accept: %s', (raw, line) => expect(da(raw, 'redeem')).toBe(line));
  it.each([
    ['your address must be host:port, as the invitee will dial it', 'Skriv din adresse som navn:port, for eksempel boks.example:9735.'],
    ['expected a 64-character hex node id', 'Deres id skal være på 64 tegn. Kopiér det igen.'],
    ['/invites failed (409): pending invite already exists for this invitee; revoke it before re-issuing', 'De har allerede en åben invitation. Brug den, eller vent, til den udløber.'],
    ['/invites failed (500): storage', 'Invitationen kunne ikke laves lige nu. Prøv igen om lidt.'],
  ])('create: %s', (raw, line) => expect(da(raw, 'create')).toBe(line));
  it('leaves a lost connection and a plain refusal their own words', () => {
    expect(inviteProblem('/invites/accept request failed: connection refused', 'redeem')).toBe(softenError('connection refused').summary);
    const owner = 'Your box allows this only from its owner, not from a paired app. Ask the person who set it up.';
    expect(inviteProblem(owner, 'redeem')).toBe(owner);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { hostText } from '../src/control/hostCopy';
import { failedReason, softenError } from '../src/control/userFacing';
import { hostPart, textMark } from '../src/textMark';
import { asActionError } from '../src/control/state';
import { callRefusal, closeOutcome, recoveryFailed } from '../src/control/call';

afterEach(() => setLanguagePref('en'));

const UNKNOWN = 'Your box has a mood today and will think about it.';
const UNKNOWN_MONEY = 'The invoice was settled by another wallet before this one.';
/** As a refusal reaches the page: through the one place host errors enter. */
const fromHost = (message: string, code = 'x') => asActionError({ code, message }).message;

describe('a host sentence with no Danish is never shown as it came', () => {
  it('in Danish: one honest general line, the sentence under Details', () => {
    setLanguagePref('da');
    expect(softenError(fromHost(UNKNOWN))).toEqual({ summary: 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.', detail: UNKNOWN });
    // A coded refusal with readable words is no exception.
    expect(softenError(fromHost(`invite_invalid: ${UNKNOWN}`)).summary).not.toContain(UNKNOWN);
  });

  it('in Danish, about money: a line that claims neither way, never "intet blev betalt", and still money', () => {
    setLanguagePref('da');
    const soft = softenError(fromHost(UNKNOWN_MONEY));
    expect(soft).toEqual({ summary: 'Boksen svarede noget, appen ikke kan oversætte. Tjek beskeden, før du prøver igen.', detail: UNKNOWN_MONEY, money: true });
    expect(soft.summary).not.toMatch(/intet|ikke betalt|blev betalt/i);
    // A context's fallback never replaces it.
    expect(softenError(fromHost(UNKNOWN_MONEY), 'Invitationen blev ikke lavet.').summary).toBe(soft.summary);
  });

  it('in Danish, what is Danish stays: the host translated, the app\'s own words, joined sentences', () => {
    setLanguagePref('da');
    const offline = hostText('Not sent - nothing was paid. Recipient is offline.');
    expect(softenError(offline).summary).toBe(offline);
    expect(softenError(t('caThatIsNotAvailableRightNow'))).toEqual({ summary: t('caThatIsNotAvailableRightNow'), detail: null });
    const paid = hostText('Your node accepted unlock and is still starting. Wait for it to reconnect.');
    expect(softenError(paid)).toEqual({ summary: 'Boksen er låst op og starter stadig. Vent lidt, så forbinder den igen.', detail: null });
  });

  it('in English nothing changes', () => {
    expect(softenError(fromHost(UNKNOWN))).toEqual({ summary: UNKNOWN, detail: null });
    expect(softenError(fromHost(UNKNOWN_MONEY))).toEqual({ summary: UNKNOWN_MONEY, detail: null, money: true });
  });
});

/** Every branch of `asActionError` that makes or joins a message, judged by its mark, not its words. */
describe('what the app made or joined is shown; only the host\'s raw text is judged', () => {
  const opens = Date.UTC(2026, 11, 28, 9, 0);
  const general = 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.';
  it('a refusal the page words itself from its code', () => {
    setLanguagePref('da');
    const m = asActionError({ code: 'grant_messaging', message: UNKNOWN }).message;
    expect(m).toBe(t('caGrantMessagingPayment'));
    expect(softenError(m).summary).toBe(m);
  });
  it('the week refusal: the host\'s translated line joined with when the week opens, shown whole', () => {
    setLanguagePref('da');
    const week = 'You have used 20,000 sats of your 25,000 sats weekly limit (rolling 7 days), and this costs 6,000 sats. Nothing was sent.';
    const m = asActionError({ code: 'week_exhausted', message: week, opens_at_ms: opens }).message;
    expect(m.startsWith('Du har brugt 20,000 sats af din ugegrænse på 25,000 sats')).toBe(true);
    expect(m).toContain('Den åbner igen');
    expect(softenError(m)).toEqual({ summary: m, detail: null });
  });
  it('the week refusal in English: the host\'s line and when the week opens, shown whole (a clock is no address)', () => {
    setLanguagePref('en');
    const week = 'You have used 20,000 sats of your 25,000 sats weekly limit (rolling 7 days), and this costs 6,000 sats. Nothing was sent.';
    const m = asActionError({ code: 'week_exhausted', message: week, opens_at_ms: opens }).message;
    expect(m).toContain('It opens again');
    expect(softenError(m)).toEqual({ summary: m, detail: null });
    expect(softenError('Could not reach 10.0.0.1:80 now.').detail).toBe('Could not reach 10.0.0.1:80 now.');
    expect(softenError('Could not reach box:8080 now.').detail).toBe('Could not reach box:8080 now.');
  });
  it('the week refusal: a raw host line joined with when the week opens, judged as raw, the whole under Details', () => {
    setLanguagePref('da');
    const m = asActionError({ code: 'week_exhausted', message: UNKNOWN, opens_at_ms: opens }).message;
    expect(softenError(m)).toEqual({ summary: general, detail: m });
  });
  it('the same message read again (an error passed on) keeps its mark', () => {
    setLanguagePref('da');
    const once = asActionError({ code: 'x', message: 'this call has ended; start a new call' });
    expect(softenError(asActionError(once).message).summary).toBe('Opkaldet er slut. Start et nyt opkald.');
    const raw = asActionError({ code: 'x', message: UNKNOWN });
    expect(softenError(asActionError(raw).message).summary).toBe(general);
  });
  it('a host string with no code, and an error the page threw in its own words', () => {
    setLanguagePref('da');
    expect(softenError(asActionError(UNKNOWN).message).summary).toBe(general);
    const own = asActionError(new Error(t('caTheMeetingEnded'))).message;
    expect(softenError(own)).toEqual({ summary: t('caTheMeetingEnded'), detail: null });
    const sample = asActionError(t('caUnlockIsNotAvailableWithSampleData')).message;
    expect(softenError(sample).summary).toBe(t('caUnlockIsNotAvailableWithSampleData'));
  });
  it('a raw host line that never passed the host entry is still judged', () => {
    setLanguagePref('da');
    expect(softenError(UNKNOWN)).toEqual({ summary: general, detail: UNKNOWN });
  });
  it('the page\'s own words, whole or filled in, are shown', () => {
    setLanguagePref('da');
    expect(softenError(t('caTheMeetingEnded')).summary).toBe(t('caTheMeetingEnded'));
    const filled = t('caContactOfflineTryWhenOnline', 'Maja');
    expect(softenError(filled).summary).toBe(filled);
  });
});

describe('Danish for the sentences a friend meets in the first week', () => {
  it.each([
    ['Your node accepted unlock and is still starting. Wait for it to reconnect.', 'Boksen er låst op og starter stadig. Vent lidt, så forbinder den igen.'],
    ['that does not look like a BitSov invite', 'Det ligner ikke en BitSov-invitation. Indsæt hele linket igen.'],
    ["Local network access is denied or unavailable. Check BitSov's Local Network permission in Settings and your network connection.",
      'BitSov har ikke adgang til det lokale netværk, eller netværket er væk. Tjek BitSov under Lokalt netværk i Indstillinger, og tjek din netværksforbindelse.'],
    ['Could not reach your node to cancel the request; it may still be approved there. timed out',
      'Boksen kunne ikke nås, så anmodningen er ikke annulleret og kan stadig blive godkendt dér. timed out'],
    ['Your node did not cancel the request; it may still be approved there. /x failed (500): busy',
      'Boksen annullerede ikke anmodningen, så den kan stadig blive godkendt dér. /x failed (500): busy'],
    ['this node does not support a replacement budget request', 'Din boks kan ikke tage imod et nyt budget endnu. Opdatér boksen.'],
    ['this call already has agreed minutes; start a new call', 'Opkaldet har allerede aftalte minutter. Start et nyt opkald.'],
    ['this call has ended; start a new call', 'Opkaldet er slut. Start et nyt opkald.'],
  ])('%s', (en, da) => {
    expect(hostText(en, 'da')).toBe(da);
    expect(hostText(en, 'en')).toBe(en);
  });
  // The page's templates that fill in a host line: judged as that line was.
  const known = 'this call has ended; start a new call';
  const joins: [string, (host: unknown) => string][] = [
    ['ending a call', (host) => closeOutcome({ ok: false, error: asActionError({ code: 'x', message: host }) } as never).message!],
    ['a grant refusal for a call', (host) => callRefusal(asActionError({ code: 'grant_per_call', message: host }))],
    ['a failed call recovery', (host) => recoveryFailed({ code: 'x', message: host })],
  ];
  for (const [what, join] of joins) {
    it(`${what}: with a translated host line it is shown; with a raw one, judged`, () => {
      setLanguagePref('da');
      const made = join(known);
      expect(made).toContain('Opkaldet er slut. Start et nyt opkald.');
      expect(softenError(made).summary).toBe(made);
      const raw = join(UNKNOWN);
      expect(softenError(raw).detail).toBe(raw);
      expect(softenError(raw).summary).not.toBe(raw);
    });
  }
});

describe('what the app wrote is shown as it stands; the host\'s raw pieces stay under Details', () => {
  it('a request that could not be cancelled: the line in Danish, the node\'s timeout or failed request under Details', () => {
    setLanguagePref('da');
    for (const [en, da, tail] of [
      ['Could not reach your node to cancel the request; it may still be approved there.', 'Boksen kunne ikke nås, så anmodningen er ikke annulleret og kan stadig blive godkendt dér.', 'timed out'],
      ['Your node did not cancel the request; it may still be approved there.', 'Boksen annullerede ikke anmodningen, så den kan stadig blive godkendt dér.', '/approvals/cancel failed (503): busy'],
    ]) {
      const m = asActionError({ code: 'node', message: `${en} ${tail}` }).message;
      expect(softenError(m)).toEqual({ summary: da, detail: tail });
    }
  });
  it('a line that led into the node\'s text ends as a sentence', () => {
    setLanguagePref('da');
    const m = asActionError({ code: 'node', message: 'Quote unavailable: connection refused' }).message;
    expect(softenError(m)).toEqual({ summary: 'Prisen er ikke tilgængelig.', detail: 'connection refused' });
  });
  it('the app\'s own line is never re-read as a connection or technical error, in either language', () => {
    for (const lang of ['da', 'en'] as const) {
      setLanguagePref(lang);
      const line = t('caContactOfflineTryWhenOnline', 'Failed To Fetch');
      expect(softenError(line, 'a context line')).toEqual({ summary: line, detail: null });
    }
  });
  it('a name of three words or more is a plain value: the line stays the app\'s own', () => {
    setLanguagePref('da');
    const line = t('caContactOfflineTryWhenOnline', 'Alpha Beta Gamma Delta');
    expect(softenError(line).summary).toBe(line);
  });
  it('a host part is judged as the host\'s text was: translated, shown; raw, under Details', () => {
    setLanguagePref('da');
    const made = t('caCouldnTEndTheCall', hostPart(asActionError({ code: 'x', message: 'this call has ended; start a new call' }).message));
    expect(softenError(made).summary).toBe(made.text);
    const raw = t('caCouldnTEndTheCall', hostPart(UNKNOWN));
    expect(softenError(raw)).toEqual({ summary: 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.', detail: raw.text });
  });
  it('a failed action with a figure in sats: whole in English and when the app made it; judged when it is raw host text in Danish', () => {
    const line = 'You have used 20,000 sats of your 25,000 sats weekly limit (rolling 7 days), and this costs 6,000 sats. Nothing was sent.';
    setLanguagePref('en');
    expect(failedReason(line, 'x')).toEqual({ summary: line, detail: null });
    setLanguagePref('da');
    const raw = 'The box spent 5 sats on something new. Nothing was paid.';
    expect(failedReason(raw, 'x')).toEqual({ summary: 'Boksen svarede noget, appen ikke kan oversætte. Tjek beskeden, før du prøver igen.', detail: raw, money: true });
    const da = asActionError({ code: 'week_exhausted', message: line }).message;
    expect(failedReason(da, 'x')).toEqual({ summary: da, detail: null });
  });
  it('a mark that was read, or set from the host, does not expire, however many lines the app fills after it', () => {
    setLanguagePref('da');
    const shown = t('caContactOfflineTryWhenOnline', 'Robin');
    expect(textMark(shown)).toBe('made');
    const raw = asActionError({ code: 'x', message: UNKNOWN }).message;
    for (let i = 0; i < 25_000; i++) t('caContactOfflineTryWhenOnline', `n${i}`);
    expect(textMark(shown)).toBe('made');
    expect(textMark(raw)).toBe('raw');
    expect(softenError(shown).summary).toBe(shown);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../src/i18n';
import { hostText } from '../src/control/hostCopy';
import { softenError } from '../src/control/userFacing';

afterEach(() => setLanguagePref('en'));

const UNKNOWN = 'Your box has a mood today and will think about it.';
const UNKNOWN_MONEY = 'The invoice was settled by another wallet before this one.';

describe('a host sentence with no Danish is never shown as it came', () => {
  it('in Danish: one honest general line, the sentence under Details', () => {
    setLanguagePref('da');
    expect(softenError(UNKNOWN)).toEqual({ summary: 'Det svar har appen ingen dansk tekst til endnu. Åbn Detaljer for at læse det.', detail: UNKNOWN });
    // A coded refusal with readable words is no exception.
    expect(softenError(`invite_invalid: ${UNKNOWN}`).summary).not.toContain(UNKNOWN);
  });

  it('in Danish, about money: a line that claims neither way, never "intet blev betalt", and still money', () => {
    setLanguagePref('da');
    const soft = softenError(UNKNOWN_MONEY);
    expect(soft).toEqual({ summary: 'Boksen svarede noget, appen ikke kan oversætte. Tjek beskeden, før du prøver igen.', detail: UNKNOWN_MONEY, money: true });
    expect(soft.summary).not.toMatch(/intet|ikke betalt|blev betalt/i);
    // A context's fallback never replaces it.
    expect(softenError(UNKNOWN_MONEY, 'Invitationen blev ikke lavet.').summary).toBe(soft.summary);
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
    expect(softenError(UNKNOWN)).toEqual({ summary: UNKNOWN, detail: null });
    expect(softenError(UNKNOWN_MONEY)).toEqual({ summary: UNKNOWN_MONEY, detail: null, money: true });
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
});

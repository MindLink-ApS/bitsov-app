import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { HelpPage } from '../src/control/HelpPage';
import { setMoneyNetwork } from '../src/control/testMoney';
import { setLanguagePref } from '../src/i18n';
import { appDa } from '../src/appCopy';
import { controlDa } from '../src/controlCopy';

// A Danish Mac on a box that reports real money: no line it can show speaks of test money,
// and the lines on the send, call and failed screens say "boks", never "node".

const DA: Record<string, string> = { ...appDa, ...controlDa };
const NODE_WORD = /(?<![\p{L}\p{N}_])node\p{L}*(?![\p{N}_])/iu;
const TEST_WORDS = /testpenge|testversion|testnode|signet|mainnet/i;
const sentences = (text: string) => text.split(/[.!?](?:\s|$)/).filter((s) => s.trim()).length;

/** Danish lines a real-money Mac shows on the screens fixed for tonight. */
const SCREEN_KEYS = [
  'obBetaMainnet', 'obBetaLocalConfig', 'starterOnTheWay', 'helpQCallRealMoney',
  'uiSendingSpendsSatsFromYourNodeOneApproval', 'firstSpendGrantRemaining', 'uiEndingTheCallAtYourNode',
  'uiCallMinutePrice', 'uiCallReservationShort', 'caFailedReasonCheckNode', 'caHostUntranslated',
];

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setMoneyNetwork(null, null); setLanguagePref('en'); });
const show = (ui: () => any) => { mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(ui, mount); };

describe('Danish words on a real-money Mac', () => {
  it.each(SCREEN_KEYS)('%s: no test money, no test network, no "node"', (key) => {
    const text = DA[key];
    expect(text, key).toBeTruthy();
    expect(text).not.toMatch(TEST_WORDS);
    expect(text).not.toMatch(NODE_WORD);
  });

  it('Help on a box that reports mainnet never speaks of test money', () => {
    setLanguagePref('da');
    setMoneyNetwork('box-a', 'bitcoin');
    show(() => <HelpPage ownMac localBox />);
    expect(mount!.textContent).not.toMatch(/testpenge/i);
    expect(mount!.querySelector('[data-help-question="test-money"]')).toBeNull();
  });

  it('Help on a box that reports signet keeps the test-money answer', () => {
    setLanguagePref('da');
    setMoneyNetwork('box-a', 'signet');
    show(() => <HelpPage ownMac localBox />);
    expect(mount!.querySelector('[data-help-question="test-money"]')).not.toBeNull();
  });

  it('the fallback and the failed line are one short sentence; the failed line still says look before you retry', () => {
    expect(sentences(DA.caHostUntranslated)).toBe(1);
    expect(sentences(DA.caFailedReasonCheckNode)).toBe(1);
    expect(DA.caFailedReasonCheckNode).toContain('se resultatet, før du prøver igen');
    expect(DA.caHostUntranslated).toContain('Detaljer');
  });

  it('money lines keep their promise word for word, only "node" became "boks"', () => {
    expect(DA.firstSpendGrantRemaining).toBe('Din boks tillader {0} mere indtil {1}.');
    expect(DA.uiSendingSpendsSatsFromYourNodeOneApproval).toBe('Afsendelse bruger sats fra din boks. Én godkendelse dækker de næste ti minutter og gemmes aldrig.');
    expect(DA.uiCallMinutePrice).toBe('Derefter {0} pr. minut plus højst {1} i routing pr. minut, betalt af din boks, mens opkaldet varer.');
    expect(DA.uiCallReservationShort).toBe('Din boks reserverer højst {0} til minutterne og giver det ubrugte tilbage. Skulle den bruge mere, ringer den ikke op, og der betales intet. Du bekræfter, før det første minut betales.');
  });
});

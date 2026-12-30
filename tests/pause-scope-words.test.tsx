import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { appEn, appDa } from '../src/appCopy';
import { controlEn, controlDa } from '../src/controlCopy';

// Pause on this app stops this device only: the box is never told, so every
// other phone or computer paired to it keeps paying. The node's own breaker is
// per grant, so it too covers one device. Every pause status line says which.

const THIS = /this device/i;
const DETTE = /dette apparats?\b/i;
const OTHERS_EN = 'Other phones and computers paired to your box can still pay, if they were allowed to.';
const OTHERS_DA = 'Andre telefoner og computere, der er parret med din boks, kan stadig betale, hvis de har fået lov til det.';

const WORDS = {
  uiPaymentsArePausedNewAppPaymentsAreBlocked: [
    'Payments are paused. New app payments are blocked. In-flight payments, owner commands and background workers can still spend. Other phones and computers paired to your box can still pay, if they were allowed to.',
    'Betalinger er sat på pause. Nye appbetalinger blokeres. Igangværende betalinger, ejerkommandoer og baggrundsprocesser kan stadig bruge penge. Andre telefoner og computere, der er parret med din boks, kan stadig betale, hvis de har fået lov til det.',
  ],
  caPausedNewAppPaymentsAreBlockedInFlightPayments: [
    'Paused. New app payments are blocked; in-flight payments, owner commands and background workers can still spend. Other phones and computers paired to your box can still pay, if they were allowed to.',
    'På pause. Nye appbetalinger er blokeret; igangværende betalinger, ejerkommandoer og baggrundsprocesser kan stadig bruge penge. Andre telefoner og computere, der er parret med din boks, kan stadig betale, hvis de har fået lov til det.',
  ],
  caPausedNewAppPaymentsBlocked: ['Paused here · new payments from this device blocked', 'Sat på pause her · nye betalinger fra dette apparat blokeres'],
  uiPauseAppPayments: ['Pause payments from this device', 'Sæt dette apparats betalinger på pause'],
  caSpendingIsPausedAfterFailedPayments: ['Spending from this device is paused after failed payments.', 'Forbrug fra dette apparat er sat på pause efter mislykkede betalinger.'],
  precheckPaused: ['Payments from this device are paused.', 'Betalinger fra dette apparat er sat på pause.'],
  // The middle of "Not extended: … " after a press to go on, when this device's spending is closed or paused.
  callGoOnWhyPaused: ['spending from this device is closed or paused.', 'betalinger fra dette apparat er lukket eller sat på pause.'],
  caNothingMoreIsPaidUntilItIsReset: ['Nothing more is paid from it until the pause is reset.', 'Der betales ikke mere fra det, før pausen nulstilles.'],
  // Help on a box this Mac runs alone: why a call may not start.
  helpQCall: [
    'You can only call a friend who is on right now (green dot), and both Macs must have BitSov open. Calls cost test money: with none left, or with payments from this device paused, you can’t call. If your helper asked you to use Tailscale, it must be on, on both Macs.',
    'Du kan kun ringe til en ven, der er online lige nu (grøn prik), og begge Macs skal have BitSov åben. Opkald koster testpenge: er de brugt, eller er dette apparats betalinger på pause, kan du ikke ringe. Har den, der hjælper dig, bedt dig bruge Tailscale, skal det være tændt på begge Macs.',
  ],
  // The same answer on a box that does not report a test network: "money", not "test money".
  helpQCallRealMoney: [
    'You can only call a friend who is on right now (green dot), and both Macs must have BitSov open. Calls cost money: with none left, or with payments from this device paused, you can’t call. If your helper asked you to use Tailscale, it must be on, on both Macs.',
    'Du kan kun ringe til en ven, der er online lige nu (grøn prik), og begge Macs skal have BitSov åben. Opkald koster penge: er de brugt, eller er dette apparats betalinger på pause, kan du ikke ringe. Har den, der hjælper dig, bedt dig bruge Tailscale, skal det være tændt på begge Macs.',
  ],
  // Beside the pause button, on a box this Mac runs alone: what stops, and what brings it back.
  uiPauseWhatStops: [
    'Stops new payments from this device, also messages and calls that cost money. Resume payments turns them on again.',
    'Stopper nye betalinger fra dette apparat, også beskeder og opkald, der koster penge. Genoptag betalinger slår dem til igen.',
  ],
} as const;

const EN: Record<string, string> = { ...appEn, ...controlEn };
const DA: Record<string, string> = { ...appDa, ...controlDa };

// Lines about a pause that are not this app's Pause or the node's per-grant breaker,
// each read and kept as it is. Anything else that speaks of paused payments must say whose.
const NOT_THE_PAYMENT_PAUSE: Record<string, string> = {
  caVideoPaused: 'video, not payments',
  approvalRefusalKeyCooldown: 'device approvals cool down after a device change',
  weeklyPaused: 'device approvals cool down after a device change',
  pauseOneHour: 'a part of weeklyPaused: how long that cooldown still runs',
  pauseHours: 'a part of weeklyPaused: how long that cooldown still runs',
  caWhenALimitIsReachedSpendingPausesUntilYou: 'a limit being reached, not Pause',
  caRateAndSpeedLimitsClearByThemselvesOnlyThis: 'follows the breaker line, which says whose',
  callSpendingPaused: 'already says "here", on the paused device',
  caPaymentsArePausedResumeThemToSend: 'shown only on the paused device, at its own Send',
  caPaymentsArePausedResumeThemFirst: 'shown only on the paused device, at its own Send',
  caPaused: 'a one-word state chip beside a line that says whose',
  appPaysNothingNow: 'about what this app pays, shown only on the paused device',
  helpCost: 'says itself: this device, and not other devices',
  helpLost: 'says itself: a pause on another device does not stop that phone',
  pillPaymentsPaused: 'the box itself says it cannot pay (money_ready), not this app\'s Pause',
};

describe('the words', () => {
  it.each(Object.keys(WORDS) as (keyof typeof WORDS)[])('%s reads exactly as D7 ruled, in English and Danish', (key) => {
    expect(EN[key]).toBe(WORDS[key][0]);
    expect(DA[key]).toBe(WORDS[key][1]);
  });

  it('every payment-pause line says "this device" or that other devices can still pay, in both languages', () => {
    const pauseLines = Object.keys(EN).filter((k) => /paus/i.test(k + ' ' + EN[k]) && !(k in NOT_THE_PAYMENT_PAUSE));
    expect(pauseLines.sort()).toEqual(Object.keys(WORDS).sort());
    // The breaker's second sentence follows its first ("from this device") on one line: "from it" is that device.
    const follows = (k: string, line: string, it: RegExp) => k === 'caNothingMoreIsPaidUntilItIsReset' && it.test(line);
    for (const k of pauseLines) {
      expect(THIS.test(EN[k]) || EN[k].includes(OTHERS_EN) || follows(k, EN[k], /from it\b/), `${k} EN`).toBe(true);
      expect(DETTE.test(DA[k]) || DA[k].includes(OTHERS_DA) || follows(k, DA[k], /fra det\b/), `${k} DA`).toBe(true);
    }
  });

  it('the breaker\'s second sentence keeps to that device: "from it"', () => {
    expect(EN.caNothingMoreIsPaidUntilItIsReset).toMatch(/from it\b/);
    expect(DA.caNothingMoreIsPaidUntilItIsReset).toMatch(/fra det\b/);
  });

  it('no pause line claims every payment from the box stops', () => {
    for (const k of Object.keys(WORDS)) {
      expect(EN[k]).not.toMatch(/\b(all|every) (payments?|spending|devices?)\b|nothing can be paid|no device can pay/i);
      expect(DA[k]).not.toMatch(/\balle (betalinger|apparater)\b|intet kan betales|intet apparat kan betale/i);
    }
  });

  it('the exemptions are still pause lines (a renamed key does not slip through)', () => {
    for (const k of Object.keys(NOT_THE_PAYMENT_PAUSE)) expect(k in EN, k).toBe(true);
  });
});

describe('on screen', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); vi.restoreAllMocks(); });
  const $ = (s: string) => mount.querySelector<HTMLElement>(s);

  async function shell(paused: boolean) {
    const source = sampleSource({ firstLiveMs: 1e9 });
    const budget = source.budgetStatus;
    source.budgetStatus = async () => ({ ...await budget(), paused });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    await vi.waitFor(() => expect($('[data-tab="budget"]')).not.toBeNull());
    $('[data-tab="budget"]')!.click();
  }

  it.each(['en', 'da'] as const)('%s: the Pause button names this device', async (lang) => {
    setLanguagePref(lang);
    await shell(false);
    await vi.waitFor(() => expect($('[data-panel="budget"] [data-pause-all]')?.textContent).toBe(WORDS.uiPauseAppPayments[lang === 'en' ? 0 : 1]));
  });

  it.each(['en', 'da'] as const)('%s: paused, the budget summary says "here" and "this device"', async (lang) => {
    setLanguagePref(lang);
    await shell(true);
    await vi.waitFor(() => expect(mount.textContent).toContain(WORDS.caPausedNewAppPaymentsBlocked[lang === 'en' ? 0 : 1]));
  });

  it.each(['en', 'da'] as const)('%s: the one-word "paused" chip never stands alone: its organ carries a full pause line', async (lang) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    const budget = source.budgetStatus;
    source.budgetStatus = async () => ({ ...await budget(), paused: true });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
    const i = lang === 'en' ? 0 : 1;
    await vi.waitFor(() => expect($('[data-organ="setpoints"] .organ-summary')?.textContent).toBe(lang === 'en' ? EN.caPaused : DA.caPaused));
    const organ = $('[data-organ="setpoints"]')!;
    expect(organ.querySelector('[data-setpoint-paused]')!.textContent).toContain(WORDS.caPausedNewAppPaymentsAreBlockedInFlightPayments[i]);
  });

  it('the breaker card renders both sentences, for the device\'s own grant', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'control', 'OwnerApprovals.tsx'), 'utf8');
    expect(src).toContain("<Show when={props.reason === 'grant_paused'}>\n        <p><strong>{tr('caSpendingIsPausedAfterFailedPayments')}</strong>{' '}{tr('caNothingMoreIsPaidUntilItIsReset')}</p>");
  });
});

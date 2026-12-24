import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HelpLink, HelpPage, HELP_CARD_KEYS, HELP_KEYS } from '../src/control/HelpPage';
import { InitializationRepair } from '../src/onboarding/InitializationRepair';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { appEn, appDa } from '../src/appCopy';

const WORDS: Record<string, [string, string]> = {
  helpTitle: ['Help', 'Hjælp'],
  helpOpen: ['Help', 'Hjælp'],
  helpLede: ['Short answers to common questions. For anything else, ask whoever set up your box.', 'Korte svar på almindelige spørgsmål. Spørg den, der har sat din boks op, om alt andet.'],
  helpLostTitle: ['If a phone is lost', 'Hvis en telefon er væk'],
  helpLost: [
    'A phone you approved for spending can still pay your contacts, within its limits, until it is removed at your box or its approval ends. Pausing payments on another device does not stop it. Ask whoever set up your box to remove it there.',
    'En telefon, du har godkendt forbrug for, kan stadig betale dine kontakter inden for sine grænser, indtil den bliver fjernet på din boks, eller dens godkendelse udløber. En pause på et andet apparat stopper den ikke. Bed den, der har sat din boks op, om at fjerne den der.',
  ],
  helpNewPhoneTitle: ['A new phone', 'En ny telefon'],
  helpNewPhone: [
    'On the new phone, choose Connect to your box and follow the steps. Your money stays in your box. To pay from the new phone, spending is approved again on the computer connected to your box. Your messages come with you on the new phone. Your names for contacts and the people you muted stay on the old phone.',
    'Vælg Forbind til din boks på den nye telefon, og følg trinnene. Dine penge bliver i din boks. For at betale fra den nye telefon skal forbrug godkendes igen på computeren, der er forbundet med din boks. Dine beskeder følger med til den nye telefon. Dine navne til kontakter og de personer, du har slået lyden fra for, bliver på den gamle telefon.',
  ],
  helpNewBoxTitle: ['If the computer with your box dies or is replaced', 'Hvis computeren med din boks dør eller skiftes ud'],
  helpNewBox: [
    'Never copy your box’s folder to a new computer. Never restore it from a backup, not even on the same Mac. Your recovery phrase brings back your wallet. Money in open payment channels needs a helper to run the recovery. That takes days. Restore before you add money to the new box.',
    'Kopiér aldrig boksens mappe til en ny computer. Gendan den aldrig fra en backup, heller ikke på samme Mac. Din gendannelsessætning henter din tegnebog tilbage. Penge i åbne betalingskanaler kræver, at en hjælper kører gendannelsen. Det tager dage. Gendan, før du sætter penge ind i den nye boks.',
  ],
  helpLostCap: ['This device can spend at most {0} a week. Each device has its own limit.', 'Denne enhed kan højst bruge {0} om ugen. Hver enhed har sin egen grænse.'],
  helpBackupKept: ['New Time Machine copies leave out your box’s live payment state. Older copies still hold it. Never restore your box’s folder from a backup.', 'Nye Time Machine-kopier tager ikke boksens aktuelle betalingstilstand med. Ældre kopier har den stadig. Gendan aldrig boksens mappe fra en backup.'],
  helpBackupNotKept: ['Time Machine may still copy your box’s live payment state. Never restore your box’s folder from a backup.', 'Time Machine kan stadig tage boksens aktuelle betalingstilstand med. Gendan aldrig boksens mappe fra en backup.'],
  helpQuitTitle: ['When you quit BitSov', 'Når du afslutter BitSov'],
  helpQuit: ['Quit stops your box, so you get no messages. Do not turn off the Mac during a payment.', "Afslut stopper din boks; så kan du ikke få beskeder. Sluk ikke Mac'en midt i en betaling."],
  helpSeeDevices: ['See your devices', 'Se dine enheder'],
  helpCostTitle: ['What things cost', 'Hvad ting koster'],
  helpCost: [
    'Messages and calls can cost a little. When BitSov knows the price, it shows the most a message or call can cost before you send. A pause stops new payments from the app on this device. It does not stop other devices, or payments already under way.',
    'Beskeder og opkald kan koste lidt. Når BitSov kender prisen, viser den, hvad en besked eller et opkald højst kan koste, før du sender. En pause stopper nye betalinger fra appen på dette apparat. Den stopper ikke andre apparater eller betalinger, der allerede er i gang.',
  ],
};

// Help may not promise what the app cannot keep, point anywhere outside it, or speak operator.
const BANNED_EN = /\b(refunds?|money back|guarantee[ds]?|support|contact us|e-?mail|hours|secure|safe|private|encrypted|protected|konsensus|terminal|console|command|always|instantly|never lose|cannot lose)\b|--|client=|https?:|www\.|mailto:|from this Mac/i;
const BANNED_DA = /\b(refusion|pengene tilbage|garanti\w*|support|kontakt os|e-?mail|åbningstider|sikker\w*|privat\w*|krypteret|beskyttet|konsensus|terminal|konsol|kommando\w*|altid|med det samme|mister aldrig)\b|--|client=|https?:|www\.|mailto:|fra denne Mac/i;

const EN = appEn as Record<string, string>;
const DA = appDa as Record<string, string>;

describe('the words', () => {
  it.each(Object.keys(WORDS))('%s reads as D7 confirmed, in English and Danish', (k) => {
    expect(EN[k]).toBe(WORDS[k][0]);
    expect(DA[k]).toBe(WORDS[k][1]);
  });

  it('the page shows exactly the confirmed keys', () => {
    expect([...HELP_KEYS].sort()).toEqual(Object.keys(WORDS).filter((k) => k !== 'helpOpen').sort());
  });

  it.each(HELP_KEYS)('%s keeps clear of promises, links out and operator words', (k) => {
    expect(EN[k]).not.toMatch(BANNED_EN);
    expect(DA[k]).not.toMatch(BANNED_DA);
    expect(EN[k] + DA[k]).not.toMatch(/\u2014/);
  });

  it.each(HELP_CARD_KEYS)('the card word %s keeps clear of the same words', (k) => {
    expect(EN[k]).not.toMatch(BANNED_EN);
    expect(DA[k]).not.toMatch(BANNED_DA);
  });

  it('the guard bites: each banned word is caught', () => {
    for (const w of ['refund', 'money back', 'guaranteed', 'support', 'secure', 'safe', 'private', 'always', 'instantly', 'never lose', 'cannot lose', 'from this Mac', 'run konsensus --x', 'https://x'])
      expect(`a ${w} b`, w).toMatch(BANNED_EN);
    for (const w of ['altid', 'med det samme', 'mister aldrig', 'sikkert', 'privat', 'pengene tilbage', 'fra denne Mac'])
      expect(`a ${w} b`, w).toMatch(BANNED_DA);
  });

  it('the cost answer names no box-wide stop, in either language', () => {
    expect(EN.helpCost).not.toMatch(/app payments|\b(all|every) (payments?|devices?)\b|whole box|your box stops|nothing (more )?(can be )?paid|no device can pay/i);
    expect(DA.helpCost).not.toMatch(/appbetalinger|\balle (betalinger|apparater)\b|hele boksen|intet kan betales|intet apparat kan betale/i);
  });

  // UX-RT 192 P1: Help promises no restore screen. UX-RT 411 M2: it says the phrase brings
  // back the wallet only, and that channel money needs a helper and days.
  it('the new-box answer promises no restore screen, and brings back only the wallet', () => {
    for (const k of HELP_KEYS) {
      expect(EN[k], k).not.toMatch(/restore screen|comes back/i);
      expect(DA[k], k).not.toMatch(/skærmen for gendannelse|kommer tilbage/i);
      if (k !== 'helpNewBox') { expect(EN[k], k).not.toMatch(/brings? back/i); expect(DA[k], k).not.toMatch(/henter .*tilbage/i); }
    }
    expect(EN.helpNewBox).toContain('Your recovery phrase brings back your wallet.');
    expect(EN.helpNewBox).toMatch(/needs a helper.*That takes days\./);
    expect(DA.helpNewBox).toContain('Din gendannelsessætning henter din tegnebog tilbage.');
    expect(EN.helpNewBox + DA.helpNewBox).not.toMatch(/everything|channels? come|\balt\b/i);
  });

  // UX-RT 192 P2: a new phone paired to the same box reads its messages from there;
  // names for contacts and mutes are kept per device, so they stay behind.
  it('the new-phone answer says messages come along and what stays on the old phone', () => {
    expect(EN.helpNewPhone).toContain('Your messages come with you on the new phone.');
    expect(EN.helpNewPhone).toContain('Your names for contacts and the people you muted stay on the old phone.');
    expect(DA.helpNewPhone).toContain('Dine beskeder følger med til den nye telefon.');
    expect(DA.helpNewPhone).toContain('bliver på den gamle telefon.');
    // It never says everything comes along.
    expect(EN.helpNewPhone).not.toMatch(/everything|all your/i);
    expect(DA.helpNewPhone).not.toMatch(/\balt\b|alle dine/i);
  });

  it('the lost-phone answer names both ends and that a pause elsewhere does not stop it', () => {
    expect(EN.helpLost).toContain('removed at your box or its approval ends');
    expect(EN.helpLost).toContain('does not stop it');
    expect(EN.helpCost).toContain('from the app on this device');
    expect(EN.helpCost).toContain('It does not stop other devices, or payments already under way.');
    expect(DA.helpCost).toContain('Den stopper ikke andre apparater eller betalinger, der allerede er i gang.');
    expect(EN.helpCost).toMatch(/^.*When BitSov knows the price/);
    expect(EN.helpNewPhone).not.toMatch(/chat/i);
  });
});

describe('on screen', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  afterEach(() => { dispose?.(); mount?.remove(); document.querySelectorAll('[data-help-overlay]').forEach((n) => n.remove()); setLanguagePref('en'); });
  const show = (ui: () => any) => { mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(ui, mount); };
  const overlay = () => document.querySelector<HTMLElement>('[data-help-overlay]');

  it.each(['en', 'da'] as const)('%s: the page shows the title, lede and four answers in order', (lang) => {
    setLanguagePref(lang);
    show(() => <HelpPage />);
    const i = lang === 'en' ? 0 : 1;
    const page = mount.querySelector('[data-help-page]')!;
    expect(page.querySelector('h3')!.textContent).toBe(WORDS.helpTitle[i]);
    expect([...page.querySelectorAll('[data-help-section]')].map((s) => s.getAttribute('data-help-section'))).toEqual(['lost', 'new-phone', 'new-box', 'cost']);
    expect(page.textContent).toContain(WORDS.helpLost[i]);
    expect(page.textContent).toContain(WORDS.helpCost[i]);
    expect(page.querySelectorAll('a')).toHaveLength(0);
  });

  it('a step in progress keeps its place and what was typed: open Help, close it, all as it was', () => {
    show(() => <div><input data-typed /><HelpLink /></div>);
    const input = mount.querySelector<HTMLInputElement>('[data-typed]')!;
    input.value = 'half typed';
    const opener = mount.querySelector<HTMLButtonElement>('[data-help-open]')!;
    opener.click();
    expect(overlay()).not.toBeNull();
    expect(overlay()!.getAttribute('role')).toBe('dialog');
    expect(overlay()!.getAttribute('aria-modal')).toBe('true');
    expect(mount.contains(overlay())).toBe(false);
    expect(mount.querySelector('[data-typed]')).toBe(input);
    overlay()!.querySelector<HTMLButtonElement>('[data-help-close]')!.click();
    expect(overlay()).toBeNull();
    expect(mount.querySelector('[data-typed]')).toBe(input);
    expect(input.value).toBe('half typed');
    expect(document.activeElement).toBe(opener);
  });

  it('the repair step, declined, stays declined after Help opens and closes', () => {
    show(() => <InitializationRepair repairing={false} onConfirm={async () => {}} />);
    mount.querySelector<HTMLButtonElement>('[data-repair-decline]')!.click();
    expect(mount.querySelector('[data-repair-review]')).not.toBeNull();
    mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
    expect(overlay()!.textContent).toContain(WORDS.helpLost[0]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(overlay()).toBeNull();
    expect(mount.querySelector('[data-repair-review]')).not.toBeNull();
    expect(mount.querySelector('[data-repair-consent]')).toBeNull();
  });

  it('Escape over another listener closes Help only; the step underneath does not hear it', () => {
    const under = vi.fn();
    document.addEventListener('keydown', under);
    try {
      show(() => <HelpLink />);
      mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(overlay()).toBeNull();
      expect(under).not.toHaveBeenCalled();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(under).toHaveBeenCalledTimes(1);
    } finally { document.removeEventListener('keydown', under); }
  });

  it('while Help is open, what is behind it is inert and Tab stays on Help; closing gives it back', () => {
    show(() => <div><input data-typed /><HelpLink /></div>);
    mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
    expect(mount.hasAttribute('inert')).toBe(true);
    const close = overlay()!.querySelector<HTMLButtonElement>('[data-help-close]')!;
    expect(document.activeElement).toBe(close);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    // Close is the last button; Tab wraps to the first one on Help (its copy button), never behind it.
    expect(document.activeElement).toBe(overlay()!.querySelector('[data-help-copy]'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(close);
    close.click();
    expect(mount.hasAttribute('inert')).toBe(false);
  });

  it('Help sits above a call and its approval, and every other panel, below only quitting and a pairing request', () => {
    const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const layers: [string, number][] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const z = /(?:^|;)\s*z-index:\s*(\d+)/.exec(m[2]);
      if (z) layers.push([m[1].trim(), Number(z[1])]);
    }
    const z = (sel: string) => layers.find(([s]) => s === sel)?.[1];
    const help = z('.info-scrim.help-overlay')!;
    expect(help).toBeDefined();
    expect(help).toBeGreaterThan(z('.call-panel[data-call-approval-open]')!);
    expect(help).toBeGreaterThan(z('.info-scrim')!);
    expect(help).toBeLessThan(z('.quit-confirm')!);
    // Only the app's own interruptions stay above Help: quitting, and a pairing request under review.
    const above = layers.filter(([s, n]) => n >= help && s !== '.info-scrim.help-overlay' && !/quit|pairing-link/.test(s));
    expect(above).toEqual([]);
    // And Help is the last layer in the page: nothing added later paints over it at the same level.
    show(() => <div class="call-panel" data-call-panel data-call-approval-open><HelpLink /></div>);
    mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
    expect(document.body.lastElementChild!.contains(overlay()!)).toBe(true);
    expect(overlay()!.classList.contains('info-scrim')).toBe(true);
    expect(overlay()!.classList.contains('help-overlay')).toBe(true);
    expect(mount.hasAttribute('inert')).toBe(true);
  });

  it('an error alert announces the error, not the Help button', async () => {
    const { LocalNodeSetup } = await import('../src/onboarding/LocalNodeSetup');
    show(() => <LocalNodeSetup onConfirm={async () => { throw new Error('no'); }} />);
    mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')).not.toBeNull());
    expect(mount.querySelector('[role="alert"] [data-help-open]')).toBeNull();
    expect(mount.querySelector('[data-help-after-error] [data-help-open]')).not.toBeNull();
  });

  it('Escape closes only while Help is open', () => {
    show(() => <HelpLink />);
    mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(overlay()).toBeNull();
    mount.querySelector<HTMLButtonElement>('[data-help-open]')!.click();
    expect(overlay()).not.toBeNull();
  });

  it.each(['en', 'da'] as const)('%s: Settings has a Help tab that shows the page', async (lang) => {
    setLanguagePref(lang);
    show(() => <ControlCenter source={sampleSource({ firstLiveMs: 1e9 })} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />);
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="help"]')).not.toBeNull());
    const tab = mount.querySelector<HTMLButtonElement>('[data-tab="help"]')!;
    expect(tab.textContent).toBe(WORDS.helpTitle[lang === 'en' ? 0 : 1]);
    tab.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-help-page]')).not.toBeNull());
    expect(tab.getAttribute('aria-selected')).toBe('true');
  });

  // A box elsewhere (remote): the phone answers are for it. A box on this Mac alone has none (help-for-a-friend).
  it.each(['en', 'da'] as const)('%s: a lost phone is one tap from the device list: See your devices opens Devices', async (lang) => {
    setLanguagePref(lang);
    show(() => <ControlCenter source={sampleSource({ firstLiveMs: 1e9 })} active ready remote error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />);
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="help"]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-tab="help"]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-help-page]')).not.toBeNull());
    const see = mount.querySelectorAll<HTMLButtonElement>('[data-help-see-devices]');
    expect(see).toHaveLength(1);
    expect(see[0].closest('[data-help-section]')!.getAttribute('data-help-section')).toBe('lost');
    expect(see[0].textContent).toBe(WORDS.helpSeeDevices[lang === 'en' ? 0 : 1]);
    see[0].click();
    await vi.waitFor(() => expect(mount.querySelector('[data-tab="devices"]')!.getAttribute('aria-selected')).toBe('true'));
    expect(mount.querySelector('[data-tab="help"]')!.getAttribute('aria-selected')).toBe('false');
    expect(mount.querySelector('[data-help-page]')).toBeNull();
  });

  it('over a step, where there is no Settings to open, Help shows no device button', () => {
    show(() => <HelpPage />);
    expect(mount.querySelector('[data-help-see-devices]')).toBeNull();
  });
});

describe('where the link sits', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', 'src', p), 'utf8');
  const SITES: [string, string][] = [
    ['onboarding/LocalNodeSetup.tsx', "t('obPairingLinkHelp'))}</p><p class=\"hint\" data-help-after-error><HelpLink /></p>"],
    ['onboarding/Onboarding.tsx', "{t('obPackagedAppLimits')}<HelpLink />"],
    ['onboarding/Onboarding.tsx', "onboardingDiagnostic(reason(), t('obPairingLinkHelp'))}<HelpLink />"],
    ['onboarding/Onboarding.tsx', 'onReconnect={props.onRetry} />\n            <p class="hint" data-help-after-error><HelpLink /></p>'],
    ['onboarding/InitializationRepair.tsx', "{t('obRepairHelp')}<HelpLink />"],
    ['onboarding/LockedNode.tsx', "{t('obLockedOwnerHelp')}<HelpLink />"],
    ['onboarding/LockedNode.tsx', "{t('obFinishAtBox')}<HelpLink />"],
    ['onboarding/LockedNode.tsx', "{t('obBoxApprovalHelp')}<HelpLink />"],
    ['onboarding/DeviceApprovals.tsx', "t('obApprovalOffHelp'))}<HelpLink />"],
    ['onboarding/DeviceApprovals.tsx', "t('obDeviceSetupHelp'))} /><p class=\"hint\" data-help-after-error><HelpLink /></p>"],
    ['control/Shell.tsx', "{tr('uiRunThisCommandOnceInTheOwnerS')}<HelpLink />"],
    ['control/Shell.tsx', "{tr('caApprovalWho')}<HelpLink />"],
    ['control/Shell.tsx', "{tr('caTheBoxOwnerApprovesThisGiftOnce')}<HelpLink />"],
    ['control/Discover.tsx', "<Show when={ask().command}><HelpLink /></Show>"],
  ];
  it.each(SITES)('%s: Help follows the "ask whoever set up your box" line', (file, needle) => {
    expect(src(file)).toContain(needle);
  });
});

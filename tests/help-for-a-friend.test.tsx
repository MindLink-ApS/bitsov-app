import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HelpPage, HELP_QUESTIONS, HELP_OWN_MAC_KEYS } from '../src/control/HelpPage';
import { setMoneyNetwork } from '../src/control/testMoney';
import { HubTrust, HUB_TRUST_CARDS, HUB_TRUST_CARDS_OWN_MAC } from '../src/control/HubTrust';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { DeviceApprovals } from '../src/onboarding/DeviceApprovals';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { setLanguagePref, t } from '../src/i18n';
import { appEn, appDa } from '../src/appCopy';
import { controlEn, controlDa } from '../src/controlCopy';
import { onboardingEn, onboardingDa } from '../src/onboarding/onboardingCopy';
import type { DeviceView } from '../src/control/types';

// A friend on their own Mac, with the box that Mac runs and no one else uses (UX-RT 507): Help
// answers the ten questions of the first evening, nothing speaks of phones or of somebody who
// set the box up, and the words name the buttons the app really has. A box elsewhere is unchanged.

const EN: Record<string, string> = { ...appEn, ...controlEn, ...onboardingEn };
const DA: Record<string, string> = { ...appDa, ...controlDa, ...onboardingDa };
const sentences = (text: string) => text.split(/[.!?](?:\s|$)/).filter((s) => s.trim()).length;

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setMoneyNetwork(null, null); setLanguagePref('en'); });
const show = (ui: () => any) => { mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(ui, mount); };

describe('the ten questions', () => {
  it('ten, in the order of the first evening', () => {
    expect(HELP_QUESTIONS.map((q) => q.id)).toEqual(['call', 'sound', 'delivered', 'test-money', 'grey', 'tailscale', 'words', 'stop', 'update', 'who-sees']);
  });

  it.each(HELP_QUESTIONS.map((q) => [q.id, q] as const))('%s: at most three plain sentences, in English and Danish', (_id, q) => {
    for (const words of [EN, DA]) {
      expect(words[q.title]).toBeTruthy();
      expect(sentences(words[q.body]), words[q.body]).toBeLessThanOrEqual(3);
      // The friend set the box up: no one else to ask, and no phone in this test.
      expect(words[q.body]).not.toMatch(/whoever set up|den, der har sat|\bphone|\btelefon|\bnode/i);
    }
  });

  it.each(HELP_QUESTIONS.map((q) => [q.id, q] as const))('%s: shown closed on a box on this Mac, never on a box elsewhere', (id, q) => {
    // The test-money answer shows only on a box that reports a test network.
    setMoneyNetwork('box-a', 'signet');
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      show(() => <HelpPage ownMac localBox />);
      const item = mount.querySelector<HTMLDetailsElement>(`[data-help-question="${id}"]`)!;
      expect(item.tagName).toBe('DETAILS');
      expect(item.open).toBe(false);
      expect(item.querySelector('summary')!.textContent).toBe(t(q.title));
      expect(item.querySelector('p')!.textContent).toBe(t(q.body));
      dispose!(); mount.remove();
      show(() => <HelpPage />);
      expect(mount.querySelector(`[data-help-question="${id}"]`)).toBeNull();
      dispose!(); mount.remove();
      show(() => <HelpPage localBox />);
      expect(mount.querySelector(`[data-help-question="${id}"]`)).toBeNull();
      dispose!(); mount.remove(); dispose = undefined;
    }
  });

  it('on a box on this Mac: no phone answers, no "ask whoever set up your box", and the copy button comes last', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      show(() => <HelpPage ownMac localBox onDevices={() => {}} weeklyMsat={1_000_000} />);
      const page = mount.querySelector('[data-help-page]')!;
      expect([...page.querySelectorAll('[data-help-section]')].map((s) => s.getAttribute('data-help-section'))).toEqual(['new-box', 'cost']);
      expect(page.textContent).not.toContain(t('helpLede'));
      expect(page.textContent).toContain(t('helpLedeOwnMac'));
      expect(page.querySelector('[data-help-see-devices]')).toBeNull();
      // The stop question says what the old quit answer said, so that one goes.
      expect(page.querySelector('[data-help-section="quit"]')).toBeNull();
      const order = [...page.querySelectorAll('[data-help-question], [data-help-still-stuck], [data-help-copy]')].map((n) => n.getAttribute('data-help-question') ?? (n.hasAttribute('data-help-copy') ? 'copy' : 'stuck'));
      expect(order.slice(-2)).toEqual(['stuck', 'copy']);
      expect(page.querySelector('[data-help-still-stuck]')!.textContent).toBe(lang === 'en' ? 'Still not working?' : 'Virker det stadig ikke?');
      expect(page.querySelector('[data-help-copy]')!.textContent).toBe(lang === 'en' ? 'Copy details for whoever is helping me' : 'Kopiér oplysninger til den, der hjælper mig');
      dispose!(); mount.remove(); dispose = undefined;
    }
  });

  it('a box elsewhere keeps its page as it was: the copy button first, the four answers, no questions', () => {
    show(() => <HelpPage onDevices={() => {}} />);
    const page = mount.querySelector('[data-help-page]')!;
    expect([...page.querySelectorAll('[data-help-details], [data-help-section]')].map((s) => s.getAttribute('data-help-section') ?? 'details')).toEqual(['details', 'lost', 'new-phone', 'new-box', 'cost']);
    expect(page.textContent).toContain(t('helpLede'));
    expect(page.querySelector('[data-help-still-stuck]')).toBeNull();
  });

  it('the own-Mac words carry no promise the code does not keep', () => {
    for (const k of HELP_OWN_MAC_KEYS) {
      // The Mac's own settings pane is named as macOS names it ("Anonymitet og sikkerhed").
      const own = (w: Record<string, string>) => w[k].replace(w.caSystemSettingsPrivacySecurity, '');
      expect(own(EN) + own(DA), k).not.toMatch(/\u2014|refund|guarantee|always|instantly|encrypted|private|secure|altid|krypteret|privat|sikker|pengene tilbage/i);
    }
  });
});

describe('the answers name what the app really has', () => {
  const app = readFileSync(join(__dirname, '../src-tauri/src/app.rs'), 'utf8');
  it('sound: the microphone place, Do not ring under General in Profile and settings, Let calls ring again', () => {
    for (const w of [EN, DA]) {
      expect(w.helpQSound).toContain(w.caMicPane);
      expect(w.helpQSound).toContain(w.caSystemSettingsPrivacySecurity);
      expect(w.helpQSound).toContain(w.doNotRingTitle);
      expect(w.helpQSound).toContain(w.uiGeneral);
      expect(w.helpQSound).toContain(w.uiProfileAndSettings);
      expect(w.helpQSound).toContain(w.doNotRingEnd);
    }
  });
  it('delivered: the mark word itself; test money: the Wallet tab', () => {
    for (const w of [EN, DA]) {
      expect(w.helpQDelivered).toContain(w.chatDelivered);
      expect(w.helpQDeliveredTitle).toContain(w.chatDelivered);
      expect(w.helpQTestMoney).toContain(w.uiWallet);
    }
    // The same time the starter wait itself says.
    expect(EN.helpQTestMoney).toContain('5 to 15 minutes'); expect(EN.starterOnTheWay).toContain('5 to 15 minutes');
    expect(DA.helpQTestMoney).toContain('5 til 15 minutter'); expect(DA.starterOnTheWay).toContain('5 til 15 minutter');
  });
  it('stop: the red button keeps a box on a Mac running, and the menu item is named as the host names it', () => {
    expect(app).toContain('if danish { ("Åbn BitSov", "Afslut BitSov") } else { ("Open BitSov", "Quit BitSov") }');
    expect(EN.helpQStop).toContain('Quit BitSov');
    expect(DA.helpQStop).toContain('Afslut BitSov');
    expect(app).toContain('label == MAIN_WINDOW_LABEL && box_outlives_last_window && !quit_begun');
  });
  it('grey: a contact not connected has the plain dot, a connected one the green one', () => {
    const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
    expect(shell).toContain("<span class={`dot ${p.connected ? 'ok' : ''}`}");
  });
  it('who can see: no server keeps it; the starter box sees what the hub card says it sees; Tailscale sees which Macs', () => {
    expect(EN.helpQWhoSees).toContain('no server keeps it');
    expect(DA.helpQWhoSees).toContain('ingen server gemmer den');
    // The hub card's own words: amount, time and the next hop, which on a two-friend test is the friend.
    expect(EN.hubSees).toContain('amount, time and the next hop');
    expect(EN.helpQWhoSees).toContain('amount, time and the next hop, which can be your friend');
    expect(DA.hubSees).toContain('beløb, tidspunkt og næste hop');
    expect(DA.helpQWhoSees).toContain('beløb, tidspunkt og næste led, som kan være din ven');
    expect(EN.helpQWhoSees + DA.helpQWhoSees).toMatch(/Tailscale sees which Macs connect.*Tailscale ser, hvilke Macs der forbinder/);
  });
  it('24 words: the wallet on a new Mac, not contacts or messages, only when the old Mac is gone, never two boxes', () => {
    expect(DA.helpQWords).toContain('gendannelsessætning');
    expect(EN.helpQWords).toContain('recovery phrase');
    expect(DA.helpQWords).toMatch(/send dem aldrig til nogen, heller ikke til den, der hjælper dig/);
    expect(EN.helpQWords).toContain('They bring back your wallet on a new Mac, not your contacts or messages');
    expect(DA.helpQWords).toContain('De henter din tegnebog tilbage på en ny Mac, ikke dine kontakter eller beskeder');
    expect(EN.helpQWords).toContain('Use them only if the old Mac is gone, and never run two boxes with the same words.');
    expect(DA.helpQWords).toContain('Brug dem kun, hvis den gamle Mac er væk, og kør aldrig to bokse med de samme ord.');
    // Channel money: no promise, the same as the new-box answer says (it needs a helper).
    expect(EN.helpQWords).toContain('money in a channel may need help');
    expect(EN.helpNewBox).toContain('Money in open payment channels needs a helper');
    expect(EN.helpQWordsTitle).toBe('Where are my 24 words, and what can they bring back?');
    expect(DA.helpQWordsTitle).toBe('Hvor er mine 24 ord, og hvad kan de hente tilbage?');
  });
  it('call: costs test money (a signet box), and a pause or no money stops it', () => {
    expect(readFileSync(join(__dirname, '../src-tauri/src/bootstrap-product.toml'), 'utf8')).toMatch(/\nnetwork = "signet"\n/);
    expect(EN.helpQCall).toContain('Calls cost test money');
    expect(EN.helpQCallRealMoney).toBe(EN.helpQCall.replace('Calls cost test money', 'Calls cost money'));
    expect(DA.helpQCall).toContain('Opkald koster testpenge');
    expect(DA.helpQCallRealMoney).toBe(DA.helpQCall.replace('Opkald koster testpenge', 'Opkald koster penge'));
  });
  it('delivered: the chat\'s own words for waiting and for not sent, nothing paid', () => {
    for (const w of [EN, DA]) {
      expect(w.helpQDelivered).toContain(w.chatQueued);
      expect(w.helpQDelivered).toContain(w.chatNotSentNothingWasPaid.split('.')[0]);
    }
  });
  it('test money: the same 30 minutes after which the app itself calls it late', async () => {
    const { STARTER_LATE_MS } = await import('../src/control/starterWait');
    expect(STARTER_LATE_MS).toBe(30 * 60 * 1000);
    expect(EN.helpQTestMoney).toContain('after 30 minutes');
    expect(DA.helpQTestMoney).toContain('efter 30 minutter');
  });
  it('stop: the menu bar item stops the box; Cmd-Q only when BitSov is in front; the channel waits about a day', () => {
    expect(EN.helpQStop).toContain('Quit BitSov in the menu bar stops your box; Cmd-Q works when BitSov is in front.');
    expect(DA.helpQStop).toContain('Afslut BitSov i menulinjen stopper din boks; Cmd-Q virker, når BitSov er forrest.');
    expect(EN.helpQStop).toContain('within about a day'); expect(EN.hubOffMac).toContain('within about a day');
    expect(DA.helpQStop).toContain('inden for omkring et døgn'); expect(DA.hubOffMac).toContain('inden for omkring et døgn');
  });
});

describe('in the app: own Mac against a box elsewhere', () => {
  async function open(remote: boolean, tab: string) {
    const source = sampleSource({ firstLiveMs: 1e9 });
    // An approval that is open: Status then shows its pause link.
    const status = source.budgetStatus;
    source.budgetStatus = async () => { const v = await status(); return { ...v, paused: false, waiting_for_owner: false, autopay: { ...v.autopay, state: 'open', open_until_ms: Date.now() + 3_600_000 } }; };
    show(() => <ControlCenter source={source} active ready remote={remote} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />);
    await vi.waitFor(() => expect(mount.querySelector(`[data-tab="${tab}"]`)).not.toBeNull());
    mount.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
  }
  it.each([false, true])('remote %s: Help shows the questions only on the own Mac', async (remote) => {
    await open(remote, 'help');
    await vi.waitFor(() => expect(mount.querySelector('[data-help-page]')).not.toBeNull());
    expect(mount.querySelectorAll('[data-help-question]')).toHaveLength(remote ? 0 : 10);
    expect(mount.querySelector('[data-help-section="lost"]') !== null).toBe(remote);
  });
  it.each([false, true])('remote %s: the line beside the pause button only on the own Mac', async (remote) => {
    await open(remote, 'budget');
    await vi.waitFor(() => expect(mount.querySelector('[data-pause-all]')).not.toBeNull());
    const line = mount.querySelector('[data-pause-what]');
    expect(line !== null).toBe(!remote);
    if (line) expect(line.textContent).toBe(EN.uiPauseWhatStops);
  });
  it.each([false, true])('remote %s: on Status, the line beside its pause link only on the own Mac', async (remote) => {
    await open(remote, 'body');
    await vi.waitFor(() => expect(mount.querySelector('[data-setpoint-pause]')).not.toBeNull());
    const line = mount.querySelector('[data-pause-what]');
    expect(line !== null).toBe(!remote);
    if (line) expect(line.previousElementSibling!.querySelector('[data-setpoint-pause]')).not.toBeNull();
  });
  it.each([false, true])('remote %s: the hub card says "while BitSov is off" only on the own Mac', async (remote) => {
    await open(remote, 'node');
    await vi.waitFor(() => expect(mount.querySelector('[data-hub-trust-toggle]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-hub-trust-toggle]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-hub-trust]')).not.toBeNull());
    const text = mount.querySelector('[data-hub-trust]')!.textContent!;
    expect(text.includes(EN.hubOffMac)).toBe(!remote);
    expect(text.includes(EN.hubLocked)).toBe(remote);
  });
});

describe('the hub card on a box on this Mac', () => {
  it('the locked card is replaced by its own-Mac words; every other card stays', () => {
    expect(HUB_TRUST_CARDS_OWN_MAC.map((c) => c.heading)).toEqual(HUB_TRUST_CARDS.map((c) => (c.heading === 'hubLockedHeading' ? 'hubOffHeading' : c.heading)));
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      show(() => <HubTrust level={3} ownMac />);
      const text = mount.textContent!;
      expect(text).toContain(t('hubOffMac'));
      expect(text).not.toContain(t('hubLocked'));
      expect(text).not.toMatch(/watchtower|vagttårn|unlock|låser op/i);
      dispose!(); mount.remove(); dispose = undefined;
    }
    // The day is the channel's own wait: LDK's default of 144 blocks, which the box keeps (no setting in the app).
    expect(readFileSync(join(__dirname, '../src-tauri/src/bootstrap-product.toml'), 'utf8')).not.toMatch(/to_self_delay/);
    expect(EN.hubOffMac).toContain('within about a day');
    expect(DA.hubOffMac).toContain('inden for omkring et døgn');
  });
});

describe('Devices on a box on this Mac', () => {
  const registered = { available: true, state: 'registered', owner_device_count: 1 } as unknown as DeviceView;
  it('never asks for a second owner device; a box elsewhere still does', () => {
    show(() => <DeviceApprovals device={registered} remote={false} mobile={false} showRegistered onRegister={async () => {}} onCancel={async () => {}} />);
    expect(mount.textContent).not.toContain(t('obOnlyOwnerDevice'));
    dispose!(); mount.remove();
    show(() => <DeviceApprovals device={registered} remote mobile={false} showRegistered onRegister={async () => {}} onCancel={async () => {}} />);
    expect(mount.textContent).toContain(t('obOnlyOwnerDevice'));
  });
});

describe('"24 ord" beside the word, where the friend meets it', () => {
  it.each(['en', 'da'] as const)('%s: the page with the words says how many', async (lang) => {
    setLanguagePref(lang);
    const words = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ');
    const api: OwnerApi = {
      create: vi.fn(async () => ({ ceremony_id: 'c'.repeat(32), node_id: 'a'.repeat(64), mnemonic: words, backup_check: [0, 4, 9], expires_at: Date.now() / 1000 + 3600 })),
      cancel: vi.fn(async () => {}), finalize: vi.fn(async () => {}), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}),
    };
    show(() => <LocalOwnerCeremony api={api} onComplete={() => {}} />);
    [...mount.querySelectorAll('button')].find((b) => b.textContent === t('obCreateIdentity'))!.click();
    await vi.waitFor(() => expect(mount.querySelector('h1')).not.toBeNull());
    await vi.waitFor(() => expect(mount.querySelector('[data-words-show]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-words-show]')!.click();
    await vi.waitFor(() => expect(mount.querySelector('h1')!.textContent).toBe(lang === 'en' ? 'Write down your recovery phrase: 24 words' : 'Skriv din gendannelsessætning ned: 24 ord'));
  });
});

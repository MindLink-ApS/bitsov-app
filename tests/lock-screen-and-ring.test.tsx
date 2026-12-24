import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemo, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { appleBiometry } from '../src/platform';
import { LockedNode, RememberUnlock } from '../src/onboarding/LockedNode';
import { CallRepairs } from '../src/control/CallRepairs';
import { IncomingCallAlerts, RING_HEARD_MS } from '../src/control/IncomingCallAlerts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
let dispose: (() => void) | undefined;
let mount: HTMLElement;
const show = (ui: () => any) => { mount = document.createElement('div'); document.body.append(mount); dispose = render(ui, mount); };
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
/** What is read without opening Details. */
const face = () => { const c = mount.cloneNode(true) as HTMLElement; c.querySelectorAll('details > :not(summary), .sr-only').forEach(n => n.remove()); return c.textContent!; };
beforeEach(() => setLanguagePref('da'));
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setLanguagePref('system'); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('after unlocking', () => {
  it.each([['ios', 'Face ID'], ['desktop', 'Touch ID']] as const)('asks in Danish on %s', (platform, name) => {
    show(() => <RememberUnlock platform={platform} onChoose={async () => {}} onDone={() => {}} />);
    expect($('h2')!.textContent).toBe(`Brug ${name} næste gang?`);
    expect($('[data-remember-yes]')!.textContent).toBe(`Brug ${name}`);
    expect($('[data-remember-no]')!.textContent).toBe('Ikke nu');
    expect(mount.textContent).not.toMatch(/\b(the|your|password|remember|unlock|now)\b/i);
  });
  it('an iPad comes with either sensor, so its words name neither', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD);
    show(() => <RememberUnlock platform="ios" onChoose={async () => {}} onDone={() => {}} />);
    expect($('h2')!.textContent).toBe('Lås op med ansigt eller finger næste gang?');
    expect($('[data-remember-yes]')!.textContent).toBe('Brug ansigt eller finger');
    expect(mount.textContent).not.toMatch(/Touch ID|Face ID/);
  });
  it.each(['Escape', 'the round button', 'Ikke nu'])('is a named dialog with the focus, and %s means not now', async (way) => {
    const choices: boolean[] = [];
    const done = vi.fn();
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={done} />);
    const dialog = $('[role="dialog"]')!;
    expect(document.activeElement).toBe(dialog);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Brug Touch ID næste gang?');
    if (way === 'Escape') dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    else $<HTMLButtonElement>(way === 'Ikke nu' ? '[data-remember-no]' : '[data-remember-close]')!.click();
    await settle();
    expect(choices).toEqual([false]);
    expect(done).toHaveBeenCalledOnce();
  });
  it('names the sensor of the iPhone by its screen: a Home button means Touch ID', () => {
    for (const [width, height] of [[375, 667], [667, 375], [414, 736], [320, 568]]) expect(appleBiometry('ios', { width, height })).toBe('Touch ID');
    for (const [width, height] of [[440, 956], [375, 812], [320, 693]]) expect(appleBiometry('ios', { width, height })).toBe('Face ID');
    expect(appleBiometry('android', { width: 375, height: 667 })).toBeNull();
    expect(appleBiometry('desktop')).toBeNull();
  });
});

describe('the lock screen', () => {
  it('keeps the refusal and the tries left between the field and the button', async () => {
    show(() => <LockedNode platform="ios" typedUnlockSupported attemptsLeft={17} onUnlock={async () => {}} onUnlockWithPassword={async () => { throw 'Nej.'; }} />);
    const input = $<HTMLInputElement>('#node-unlock-password')!;
    input.value = 'x'; input.dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLButtonElement>('form button[type="submit"]')!.click();
    await vi.waitFor(() => expect($('form [role="alert"]')).not.toBeNull());
    expect($('form [data-unlock-attempts]')!.textContent).toBe('Du har 17 forsøg tilbage.');
    expect($('form [data-unlock-attempts]')!.compareDocumentPosition($('form button')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mount.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });
  it('says what being locked costs on its face; the provider is one closed row', () => {
    show(() => <LockedNode platform="ios" typedUnlockSupported onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />);
    expect(face()).toContain('mislykkes betalinger til dig');
    expect($<HTMLDetailsElement>('[data-locked-hub]')!.open).toBe(false);
    expect($('[data-locked-hub] > summary')!.textContent).toBe('Din Lightning-udbyder');
  });
  it('hiding the provider closes its row, and opening the row shows it again', async () => {
    show(() => <LockedNode platform="ios" onUnlock={async () => {}} />);
    const row = $<HTMLDetailsElement>('[data-locked-hub]')!;
    row.open = true;
    $<HTMLButtonElement>('[data-hub-trust-dismiss]')!.click();
    expect(row.open).toBe(false);
    expect($('[data-hub-trust]')).toBeNull();
    row.open = true; row.dispatchEvent(new Event('toggle')); await settle();
    expect($('[data-hub-trust]')).not.toBeNull();
  });
});

describe('a call that did not end', () => {
  const rows = (...caps: (number | null)[]) => ({ opList: async () => ({ operations: [], skipped: 0, has_more: false,
    unresolved_calls: caps.map((hangup_cap_msat, i) => ({ index_id: 'cd'[i].repeat(64), acknowledged: false, hangup_cap_msat })) }) }) as never;
  it('says what happened and what ending costs; the id waits under support details', async () => {
    show(() => <CallRepairs source={rows(5000)} refreshKey={null} blocked={false} onEnded={() => {}} />);
    await vi.waitFor(() => expect($('[data-call-repair]')).not.toBeNull());
    expect($('strong')!.textContent).toBe('Dit sidste opkald blev ikke afsluttet rigtigt.');
    expect($('[data-call-repair]')!.textContent!.trim()).toBe('Afslut opkald · højst 5 sats');
    expect(face()).not.toMatch(/cccc|post|repar/i);
    expect($('[data-call-repair-support]')!.textContent).toContain('cccccccccccc');
  });
  it('with no known price the press only checks, and says it is free; several calls are counted', async () => {
    show(() => <CallRepairs source={rows(null, 5000)} refreshKey={null} blocked={false} onEnded={() => {}} />);
    await vi.waitFor(() => expect($('[data-call-repair]')).not.toBeNull());
    expect($('strong')!.textContent).toBe('2 opkald blev ikke afsluttet rigtigt.');
    expect([...mount.querySelectorAll('[data-call-repair]')].map(b => b.textContent!.trim())).toEqual(['Tjek opkaldet · gratis', 'Afslut opkald · højst 5 sats']);
  });
});

describe('the ringtone', () => {
  const view = (over = {}) => ({ phase: 'incoming', callId: 'c1', peer: 'a'.repeat(64), silenced: false, outgoing: false, ...over }) as never;
  /** Stands in for the webview's audio: `allow` false refuses play, as WebKit does without a touch. */
  let allow: boolean; let stuck: boolean; let made: FakeAudio[];
  class FakeAudio extends EventTarget {
    loop = false; volume = 1; muted = false; paused = true; currentTime = 0; plays: boolean[] = [];
    constructor(public src: string) { super(); made.push(this); }
    play() {
      this.plays.push(this.muted);
      if (!allow) return Promise.reject(new DOMException('no gesture', 'NotAllowedError'));
      this.paused = false; if (!stuck) this.currentTime = 0.1;
      return Promise.resolve();
    }
    pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')); } }
  }
  beforeEach(() => { allow = true; stuck = false; made = []; vi.stubGlobal('Audio', FakeAudio); });
  /** One view object per state, as the call engine gives: a different one is a waiting call. */
  const alerts = () => { const now = view(); show(() => <IncomingCallAlerts view={now} waiting={[]} nameOf={() => 'Robin'} />); };

  it('a refused ringtone is said on the screen, and one press starts it', async () => {
    allow = false;
    alerts(); await settle();
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    allow = true;
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    expect(made).toHaveLength(1);
    expect(made[0].paused).toBe(false);
  });
  it('a press that cannot start it says so and leaves no dead button', async () => {
    allow = false;
    alerts(); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless]')!.textContent).toBe('Opkaldet har ingen ringetone.');
    expect($('[data-ring-sound-on]')).toBeNull();
  });
  it('one that never moves, or that another app takes, is said too', async () => {
    vi.useFakeTimers();
    stuck = true;
    alerts(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless]')).not.toBeNull();
    dispose!(); mount.remove(); stuck = false;
    alerts(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    made[made.length - 1].pause(); await settle();
    expect($('[data-ring-soundless]')).not.toBeNull();
  });
  it('says nothing while it is heard, when it is quieted, and once the call is over', async () => {
    vi.useFakeTimers();
    const [quiet, setQuiet] = createSignal(false);
    const [over, setOver] = createSignal<object>({});
    show(() => { const now = createMemo(() => view(over())); return <IncomingCallAlerts view={now()} waiting={[]} nameOf={() => 'Robin'} quiet={() => quiet()} />; });
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    setQuiet(true); vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect(made[0].paused).toBe(true);
    expect($('[data-ring-soundless]')).toBeNull();
    allow = false; setQuiet(false); await settle();
    expect($('[data-ring-soundless]')).not.toBeNull();
    setOver({ phase: 'ended' }); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('on an iPhone the first touch starts the ringtone muted once, and the call rings with that element', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const [over, setOver] = createSignal<object>({ phase: 'idle' });
    show(() => { const now = createMemo(() => view(over())); return <IncomingCallAlerts view={now()} waiting={[]} nameOf={() => 'Robin'} />; });
    expect(made).toHaveLength(0);
    document.dispatchEvent(new Event('touchend')); await settle();
    document.dispatchEvent(new Event('touchend')); await settle();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ plays: [true], paused: true, muted: false });
    setOver({ phase: 'incoming' }); await settle();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ plays: [true, false], paused: false, loop: true });
  });
});

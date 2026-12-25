import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemo, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { appleBiometry } from '../src/platform';
import { LockedNode, RememberUnlock } from '../src/onboarding/LockedNode';
import { CallRepairs } from '../src/control/CallRepairs';
import { IncomingCallAlerts, RING_HEARD_MS } from '../src/control/IncomingCallAlerts';
import { escapeDepth, onEscape, RING_ESCAPE_MS } from '../src/control/escapeStack';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
let dispose: (() => void) | undefined;
let mount: HTMLElement;
const show = (ui: () => any) => { mount = document.createElement('div'); document.body.append(mount); dispose = render(ui, mount); };
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
/** What is read without opening Details. */
/** The Escape stack remembers when a ringtone last stopped. Tests that press Escape in the question run on a clock
    that stands still, far behind the real one and a minute on for each test: nothing an earlier test left counts
    in them, and nothing they leave counts later. */
let then = new Date(2026, 0, 1, 12).getTime();
const fixedClock = () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(then += 60_000); };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const face = () => { const c = mount.cloneNode(true) as HTMLElement; c.querySelectorAll('details > :not(summary), .sr-only').forEach(n => n.remove()); return c.textContent!; };
beforeEach(() => setLanguagePref('da'));
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setLanguagePref('system'); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The host makes this offer only on a Mac and on an Android phone (where it takes a typed password).
// The iPhone and iPad cases here pin words that no iPhone or iPad shows until the host offers it there.
describe('after unlocking', () => {
  beforeEach(fixedClock);
  it.each([['ios', 'Face ID'], ['desktop', 'Touch ID']] as const)('asks in Danish on %s', (platform, name) => {
    show(() => <RememberUnlock platform={platform} onChoose={async () => {}} onDone={() => {}} />);
    expect($('h2')!.textContent).toBe(`Brug ${name} næste gang?`);
    expect($('[data-remember-yes]')!.textContent).toBe(`Brug ${name}`);
    expect($('[data-remember-no]')!.textContent).toBe('Ikke nu');
    expect(mount.textContent).not.toMatch(/\b(the|your|password|remember|unlock|now)\b/i);
  });
  it.each([
    ['da', 'Siger du ja, gemmes din adgangskode på denne Mac, beskyttet af Touch ID.'],
    ['en', 'If you say yes, your password is saved on this Mac, protected by Touch ID.'],
  ] as const)('the line is an offer, and no answer is given before the person gives one (%s)', (language, line) => {
    setLanguagePref(language);
    const choices: boolean[] = [];
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    expect($('.remember-line')!.textContent).toBe(line);
    expect(choices).toEqual([]);
  });
  /** What ends the saved password, under "What does this mean?": one sentence, and nothing else there. */
  const stops = () => { const said = [...mount.querySelectorAll('details > p')]; expect(said).toHaveLength(1); return said[0].textContent!; };
  const WAY_BACK = { da: 'er den ikke længere godkendt: lås op fra en anden godkendt enhed eller ved boksen, og opsæt godkendelser igen i Indstillinger.',
    en: 'it is no longer approved: unlock from another approved device or at the box, then set up approvals again in Settings.' };
  it.each([
    ['a Mac', 'desktop', null, 'Touch ID', 'Mac'],
    ['an iPhone', 'ios', { width: 393, height: 852 }, 'Face ID', 'iPhone'],
    ['an iPhone with a Home button', 'ios', { width: 375, height: 667 }, 'Touch ID', 'iPhone'],
  ] as const)('a changed sensor ends the approval of %s too: the sentence names that one sensor and the way back the box takes', (_, platform, size, sensor, device) => {
    if (size) vi.stubGlobal('screen', size);
    show(() => <RememberUnlock platform={platform} onChoose={async () => {}} onDone={() => {}} />);
    expect(stops()).toBe(`Hvis du ændrer ${sensor} på denne ${device}, ${WAY_BACK.da}`);
    expect(mount.textContent).not.toMatch(sensor === 'Touch ID' ? /ansigt|face/i : /finger|touch/i);
    setLanguagePref('en');
    expect(stops()).toBe(`If you change ${sensor} on this ${device}, ${WAY_BACK.en}`);
    expect(mount.textContent).not.toMatch(sensor === 'Touch ID' ? /face/i : /finger|touch/i);
  });
  it.each([['an iPad', 'ios', 'iPad', 'iPad'], ['an Android phone', 'android', 'telefon', 'phone']] as const)('%s comes with either sensor, so the sentence names both', (_, platform, da, en) => {
    if (platform === 'ios') vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPAD);
    show(() => <RememberUnlock platform={platform} onChoose={async () => {}} onDone={() => {}} />);
    expect(stops()).toBe(`Hvis du ændrer fingeraftryk eller ansigter på denne ${da}, ${WAY_BACK.da}`);
    setLanguagePref('en');
    expect(stops()).toBe(`If you change the fingerprints or faces on this ${en}, ${WAY_BACK.en}`);
  });
  it('the sheet never says that typing the password is the way back after a changed sensor: the box asks for this device\'s approval first', () => {
    for (const language of ['da', 'en'] as const) for (const platform of ['desktop', 'android', 'ios'] as const) {
      setLanguagePref(language);
      show(() => <RememberUnlock platform={platform} onChoose={async () => {}} onDone={() => {}} />);
      expect(mount.querySelector('details')!.textContent).not.toMatch(/type the password|skrive adgangskoden/i);
      dispose!(); dispose = undefined; mount.remove();
    }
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
  it('while a ringtone sounds, Escape quiets it and the question stays; the next Escape means not now', async () => {
    const choices: boolean[] = [];
    // Stands in for the ringing call's card: its Escape quiets the ringtone, and it says whether one sounds.
    let sounds = true;
    const quiet = vi.fn(() => { sounds = false; });
    const off = onEscape(quiet, () => sounds);
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    const dialog = $('[role="dialog"]')!;
    const press = () => { const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); dialog.dispatchEvent(key); return key; };
    expect(press().defaultPrevented).toBe(true);
    await settle();
    expect(quiet).toHaveBeenCalledOnce();
    expect(choices).toEqual([]);
    expect($('[data-remember-yes]')).not.toBeNull();
    later(RING_ESCAPE_MS);
    press(); await settle();
    expect(quiet).toHaveBeenCalledOnce();
    expect(choices).toEqual([false]);
    off();
    expect(escapeDepth()).toBe(0);
  });
  it.each([['held down', true], ['pressed again at once', false]] as const)('Escape %s after it quieted a ringtone is still that one press: no answer', async (_, repeat) => {
    const choices: boolean[] = [];
    let sounds = true;
    const off = onEscape(() => { sounds = false; }, () => sounds);
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    const dialog = $('[role="dialog"]')!;
    const press = (init: KeyboardEventInit = {}) => { const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }); dialog.dispatchEvent(key); return key; };
    press();
    expect(press({ repeat }).defaultPrevented).toBe(true);
    await settle();
    expect(choices).toEqual([]);
    expect($('[data-remember-yes]')).not.toBeNull();
    // A key still down after the moment has passed is no answer either; a new press is.
    later(RING_ESCAPE_MS);
    press({ repeat: true }); await settle();
    expect(choices).toEqual([]);
    press(); await settle();
    expect(choices).toEqual([false]);
    off();
  });
  it('a clock set back does not keep Escape from the question', async () => {
    const choices: boolean[] = [];
    let sounds = true;
    const off = onEscape(() => { sounds = false; }, () => sounds);
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    const press = () => $('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    press();
    later(-5_000);
    press(); await settle();
    expect(choices).toEqual([false]);
    off();
  });
  it('a key already down when the question opens is not an answer', async () => {
    const choices: boolean[] = [];
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    const key = new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true });
    $('[role="dialog"]')!.dispatchEvent(key);
    await settle();
    expect(key.defaultPrevented).toBe(true);
    expect(choices).toEqual([]);
    expect($('[data-remember-yes]')).not.toBeNull();
  });
  it('a call that already rings quietly leaves Escape to the question', async () => {
    const choices: boolean[] = [];
    const quiet = vi.fn();
    const off = onEscape(quiet, () => false);
    show(() => <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />);
    $('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(quiet).not.toHaveBeenCalled();
    expect(choices).toEqual([false]);
    off();
  });
  it('names the sensor of the iPhone by its screen: a Home button means Touch ID', () => {
    for (const [width, height] of [[375, 667], [667, 375], [414, 736], [320, 568]]) expect(appleBiometry('ios', { width, height })).toBe('Touch ID');
    for (const [width, height] of [[440, 956], [375, 812], [320, 693]]) expect(appleBiometry('ios', { width, height })).toBe('Face ID');
    expect(appleBiometry('android', { width: 375, height: 667 })).toBeNull();
    expect(appleBiometry('desktop')).toBeNull();
  });
});

describe('where the question sits', () => {
  const css = readFileSync(join(__dirname, '../src/onboarding/lockedNode.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** Every @media that restyles the question, and the sheet's own rules outside them. */
  const blocks = [...css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})+)\s*\}/g)];
  const cards = blocks.filter(b => b[2].includes('.remember-')).map(b => ({ when: b[1].trim(), rules: b[2] }));
  const sheet = blocks.reduce((rest, b) => rest.replace(b[0], ''), css);
  type Screen = { width: number; height: number; pointer: 'fine' | 'coarse'; hover: 'hover' | 'none' };
  /** Whether a screen meets a media condition. A feature this does not know fails the test: add it here first. */
  const meets = (when: string, s: Screen) => when.split(',').some(part => [...part.matchAll(/\(([a-z-]+):\s*([^)]+)\)/g)].every(([, feature, value]) => {
    if (feature === 'min-width') return s.width >= parseFloat(value);
    if (feature === 'min-height') return s.height >= parseFloat(value);
    if (feature === 'pointer') return s.pointer === value;
    if (feature === 'hover') return s.hover === value;
    throw new Error(`unknown media feature ${feature}`);
  }));
  const finger = { pointer: 'coarse', hover: 'none' } as const;
  const mouse = { pointer: 'fine', hover: 'hover' } as const;
  /** The four paddings of one element in a set of rules (top, right, bottom, left), or null when the rules set none. */
  const padding = (rules: string, name: string) => {
    const edges: (string | undefined)[] = [undefined, undefined, undefined, undefined];
    for (const [, selector, body] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selector.split(',').some(one => one.trim() === name)) continue;
      for (const [, edge, value] of body.matchAll(/(?:^|;)\s*padding(-top|-right|-bottom|-left)?:\s*([^;]+)/g)) {
        if (edge) { edges[['-top', '-right', '-bottom', '-left'].indexOf(edge)] = value; continue; }
        // Split on the spaces outside brackets.
        const parts: string[] = []; let depth = 0; let part = '';
        for (const ch of value.trim()) {
          if (ch === '(') depth++; if (ch === ')') depth--;
          if (ch === ' ' && depth === 0) { if (part) parts.push(part); part = ''; } else part += ch;
        }
        if (part) parts.push(part);
        const [top, right = top, bottom = top, left = right] = parts;
        edges.splice(0, 4, top, right, bottom, left);
      }
    }
    return edges;
  };
  /** One layout's paddings: what the card layout sets, else what the sheet set. */
  const layout = (rules: string | null) => ['.remember-scrim', '.remember-card'].map(name => {
    const own = padding(sheet, name);
    const over = rules === null ? [] : padding(rules, name);
    return own.map((value, edge) => over[edge] ?? value ?? '');
  });

  /** One property of one element: what the card layout sets, else what the sheet set. */
  const declared = (rules: string | null, name: string, property: string) => {
    let found: string | undefined;
    for (const set of [sheet, rules ?? '']) for (const [, selector, body] of set.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selector.split(',').some(one => one.trim() === name)) continue;
      const hit = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`).exec(body);
      if (hit) found = hit[1].trim();
    }
    return found;
  };
  /** A length in px: numbers, max(), min(), calc() with + and -, and var() from `vars` (else its fallback). Anything else fails the test. */
  const px = (text: string, vars: Record<string, number>): number => {
    const tokens = text.match(/var\(\s*--[\w-]+(?:\s*,[^()]*)?\)|max|min|calc|-?\d*\.?\d+(?:px)?|[(),+-]/g) ?? [];
    if (tokens.join('').replace(/\s/g, '') !== text.replace(/\s/g, '')) throw new Error(`cannot read ${text}`);
    let i = 0;
    const one = (): number => {
      const token = tokens[i++];
      if (token === 'max' || token === 'min') { i++; const list = [sum()]; while (tokens[i] === ',') { i++; list.push(sum()); } i++; return Math[token](...list); }
      if (token === 'calc' || token === '(') { if (token === 'calc') i++; const inner = sum(); i++; return inner; }
      const named = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)$/.exec(token ?? '');
      if (named) { if (named[1] in vars) return vars[named[1]]; if (named[2] === undefined) throw new Error(`no value for ${named[1]}`); return parseFloat(named[2]); }
      if (token === undefined || Number.isNaN(parseFloat(token))) throw new Error(`cannot read ${text}`);
      return parseFloat(token);
    };
    const sum = (): number => { let total = one(); while (tokens[i] === '+' || tokens[i] === '-') total += tokens[i++] === '+' ? one() : -one(); return total; };
    const length = sum();
    if (i !== tokens.length) throw new Error(`cannot read ${text}`);
    return length;
  };

  it('is a card only where there is room for one: a phone on its side keeps the sheet from the bottom edge', () => {
    expect(cards).toHaveLength(1);
    const card = (s: Screen) => meets(cards[0].when, s);
    // iPhones and an Android phone on their side: wide, low, and used by finger.
    for (const [width, height] of [[667, 375], [844, 390], [932, 430], [956, 440], [915, 412]]) expect(card({ width, height, ...finger }), `${width}×${height}`).toBe(false);
    expect(card({ width: 440, height: 956, ...finger })).toBe(false);
    // A tablet either way up, and a computer's window however low.
    expect(card({ width: 744, height: 1133, ...finger })).toBe(true);
    expect(card({ width: 1180, height: 820, ...finger })).toBe(true);
    expect(card({ width: 900, height: 560, ...mouse })).toBe(true);
    expect(card({ width: 640, height: 900, ...mouse })).toBe(false);
  });
  it.each([['the sheet', null], ['the card', 0]] as const)('%s keeps every safe area, in the scrim or in the card', (_, which) => {
    const [scrim, card] = layout(which === null ? null : cards[which].rules);
    for (const [edge, name] of ['top', 'right', 'bottom', 'left'].entries()) {
      expect(`${scrim[edge]} | ${card[edge]}`, name).toContain(`var(--safe-area-${name}, 0px)`);
    }
  });
  it.each([['the sheet', null], ['the card', 0]] as const)('in %s the round X stays out of the right safe area, and keeps its place where there is none', (_, which) => {
    const rules = which === null ? null : cards[which].rules;
    const [scrim, card] = layout(rules);
    const margin = declared(rules, '.remember-card .remember-close', 'margin-right')!;
    // From the screen's right edge to the X's own box: the scrim's padding, the card's, and the X's margin (negative: it reaches out of the words' column).
    for (const inset of [0, 13, 14, 20, 24, 47, 59]) {
      const sizes = { '--s-3': 12, '--s-4': 16, '--safe-area-right': inset };
      expect(px(scrim[1] || '0px', sizes) + px(card[1], sizes) + px(margin, sizes), `inset ${inset}`).toBeGreaterThanOrEqual(inset);
    }
    expect(px(margin, { '--safe-area-right': 0 })).toBe(-7);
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
  /** A list here holds every play() back until the test lets it go, and the sound starts (or is refused) only then:
      a hang-up or a quiet press can come in between. */
  let held: (() => void)[] | null;
  const letGo = async () => { const waiting = held ?? []; held = null; for (const go of waiting) go(); await settle(); };
  class FakeAudio extends EventTarget {
    loop = false; volume = 1; muted = false; paused = true; currentTime = 0; plays: boolean[] = [];
    /** Listeners now on this element. */
    listening = 0;
    constructor(public src: string) { super(); made.push(this); }
    addEventListener(...args: Parameters<EventTarget['addEventListener']>) { this.listening++; super.addEventListener(...args); }
    removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) { this.listening--; super.removeEventListener(...args); }
    play() {
      this.plays.push(this.muted);
      const start = () => {
        if (!allow) throw new DOMException('no gesture', 'NotAllowedError');
        this.paused = false; if (!stuck) this.move();
      };
      if (held) return new Promise<void>((done, refuse) => held!.push(() => { try { start(); done(); } catch (e) { refuse(e); } }));
      try { start(); return Promise.resolve(); } catch (e) { return Promise.reject(e); }
    }
    pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')); } }
    /** The sound moves on, as the webview reports while it plays; `by` 0 is a report with the sound still at its start. */
    move(by = 0.1) { this.currentTime += by; this.dispatchEvent(new Event('timeupdate')); }
    /** The webview takes the sound up again by itself, with no press. */
    resume() { this.paused = false; this.move(); }
  }
  beforeEach(() => { allow = true; stuck = false; held = null; made = []; vi.stubGlobal('Audio', FakeAudio); });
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
  it.each([
    ['da', 'Det ringer stadig, men lyden kunne ikke starte.', 'Slå lyd til'],
    ['en', 'Still ringing, but the sound could not start.', 'Turn on sound'],
  ] as const)('a press that cannot start it says only what is known, and the button stays for the next press (%s)', async (language, line, button) => {
    setLanguagePref(language);
    allow = false;
    alerts(); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe(line);
    expect($('[data-ring-sound-on]')!.textContent).toBe(button);
    allow = true;
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    expect(made).toHaveLength(1);
    expect(made[0].paused).toBe(false);
  });
  it('what a failed press said stays when the wait for the first try to be heard runs out', async () => {
    vi.useFakeTimers();
    allow = false;
    alerts(); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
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
  it('a ringtone that starts late takes "Det ringer uden lyd" back by itself', async () => {
    vi.useFakeTimers();
    held = [];
    alerts(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    await letGo();
    expect(made[0].paused).toBe(false);
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('a ringtone another app took and gave back takes the line back by itself', async () => {
    alerts(); await settle();
    made[0].pause(); await settle();
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    made[0].resume(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('a ringtone that starts by itself after a failed press takes that line back too', async () => {
    allow = false;
    alerts(); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
    made[0].resume(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('a ringtone still at its start, or paused, keeps the line whatever the webview reports', async () => {
    vi.useFakeTimers();
    stuck = true;
    alerts(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    made[0].move(0); await settle();
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    made[0].paused = true; made[0].move(); await settle();
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
  });
  it('a press is not believed on play() alone: a sound that still does not move keeps its line, and after the wait the line says it could not start', async () => {
    vi.useFakeTimers();
    stuck = true;
    alerts(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
    vi.advanceTimersByTime(RING_HEARD_MS - 1); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
    vi.advanceTimersByTime(1); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
    expect($('[data-ring-sound-on]')).not.toBeNull();
    made[0].move(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('a press whose sound is still starting when the wait runs out says so, and the line goes when it starts', async () => {
    vi.useFakeTimers();
    allow = false;
    alerts(); await settle();
    allow = true; held = [];
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
    expect($('[data-ring-sound-on]')).not.toBeNull();
    await letGo();
    expect(made[0].paused).toBe(false);
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it('a ringtone a press started and another app then took rings without sound: the wait of the press does not call it a failed start', async () => {
    vi.useFakeTimers();
    allow = false;
    alerts(); await settle();
    allow = true;
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    made[0].pause(); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
  });
  /** One call whose state the test changes: `over` ends it, `quiet` is the press that quiets it. */
  const live = () => {
    const [quiet, setQuiet] = createSignal(false);
    const [over, setOver] = createSignal<object>({});
    show(() => { const now = createMemo(() => view(over())); return <IncomingCallAlerts view={now()} waiting={[]} nameOf={() => 'Robin'} quiet={() => quiet()} />; });
    return { setQuiet, hangUp: () => setOver({ phase: 'ended' }) };
  };
  it.each(['hung up', 'quieted'] as const)('a call %s while its ringtone is still starting does not ring on', async (how) => {
    held = [];
    const call = live(); await settle();
    if (how === 'hung up') call.hangUp(); else call.setQuiet(true);
    await settle();
    await letGo();
    expect(made).toHaveLength(1);
    expect(made[0].paused).toBe(true);
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it.each(['hung up', 'quieted'] as const)('a call %s while "Slå lyd til" is still starting the ringtone does not ring on', async (how) => {
    allow = false;
    const call = live(); await settle();
    allow = true; held = [];
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    if (how === 'hung up') call.hangUp(); else call.setQuiet(true);
    await settle();
    expect($('[data-ring-soundless]')).toBeNull();
    await letGo();
    expect(made).toHaveLength(1);
    expect(made[0].paused).toBe(true);
    expect($('[data-ring-soundless]')).toBeNull();
  });
  it.each(['hung up', 'quieted', 'off the screen'] as const)('a call %s takes the listener and the timer of its ringtone with it', async (how) => {
    vi.useFakeTimers();
    // Not heard yet: the wait of the first try is still running when the call goes.
    stuck = true;
    const call = live(); await settle();
    expect(made[0].listening).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    if (how === 'hung up') call.hangUp(); else if (how === 'quieted') call.setQuiet(true); else { dispose!(); dispose = undefined; }
    await settle();
    expect(made[0].paused).toBe(true);
    expect(made[0].listening).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['hung up', 'quieted', 'off the screen'] as const)('a call %s after a press takes the wait of that press with it', async (how) => {
    vi.useFakeTimers();
    stuck = true;
    const call = live(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    expect(vi.getTimerCount()).toBe(0);
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect(vi.getTimerCount()).toBe(1);
    if (how === 'hung up') call.hangUp(); else if (how === 'quieted') call.setQuiet(true); else { dispose!(); dispose = undefined; }
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(made[0].listening).toBe(0);
  });
  it('a second press starts the wait again: one timer, not two', async () => {
    vi.useFakeTimers();
    stuck = true;
    alerts(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    vi.advanceTimersByTime(RING_HEARD_MS - 1); await settle();
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer uden lyd');
    vi.advanceTimersByTime(RING_HEARD_MS - 1); await settle();
    expect($('[data-ring-soundless] span')!.textContent).toBe('Det ringer stadig, men lyden kunne ikke starte.');
  });
  it.each([['starts', true], ['is refused', false]] as const)('a press whose sound %s after the call got a new one says nothing about the new one', async (_, starts) => {
    allow = false;
    const call = live(); await settle();
    held = [];
    $<HTMLButtonElement>('[data-ring-sound-on]')!.click(); await settle();
    // Quieted and ringing again: the call has a new sound, refused like the first.
    call.setQuiet(true); await settle();
    const pressed = held; held = null;
    call.setQuiet(false); await settle();
    expect(made).toHaveLength(2);
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    allow = starts; held = pressed; await letGo();
    expect(made.map(a => a.paused)).toEqual([true, true]);
    expect($('[data-ring-soundless]')!.textContent).toContain('Det ringer uden lyd');
    expect($('[data-ring-sound-on]')).not.toBeNull();
  });
  it('a ringtone that ended a moment ago still takes Escape from the question: no answer until the moment has passed', async () => {
    fixedClock();
    const choices: boolean[] = [];
    const [over, setOver] = createSignal<object>({});
    show(() => { const now = createMemo(() => view(over())); return <>
      <IncomingCallAlerts view={now()} waiting={[]} nameOf={() => 'Robin'} />
      <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />
    </>; });
    await settle();
    expect(made[0].paused).toBe(false);
    // The caller gives up as the finger comes down.
    setOver({ phase: 'ended' }); await settle();
    expect(made[0].paused).toBe(true);
    const press = async () => { $('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle(); };
    await press();
    expect(choices).toEqual([]);
    expect($('[data-remember-yes]')).not.toBeNull();
    later(RING_ESCAPE_MS);
    await press();
    expect(choices).toEqual([false]);
  });
  it.each(['was refused', 'never moved', 'was taken by another app'] as const)('a ringtone that %s made no sound when its call ended: Escape in the question is an answer at once', async (how) => {
    fixedClock();
    if (how === 'was refused') allow = false;
    if (how === 'never moved') stuck = true;
    const choices: boolean[] = [];
    const [over, setOver] = createSignal<object>({});
    show(() => { const now = createMemo(() => view(over())); return <>
      <IncomingCallAlerts view={now()} waiting={[]} nameOf={() => 'Robin'} />
      <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />
    </>; });
    await settle();
    if (how === 'was taken by another app') { made[0].pause(); await settle(); }
    setOver({ phase: 'ended' }); await settle();
    $('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
    expect(choices).toEqual([false]);
  });
  it('the short tone of a waiting call that ended long ago is no ringtone stopping when that call goes', async () => {
    fixedClock();
    const choices: boolean[] = [];
    const first = view({ phase: 'live' });
    const [waiting, setWaiting] = createSignal<never[]>([view({ callId: 'c2' })]);
    show(() => <>
      <IncomingCallAlerts view={first} waiting={waiting()} nameOf={() => 'Robin'} />
      <RememberUnlock platform="desktop" onChoose={async c => { choices.push(c); }} onDone={() => {}} />
    </>);
    await settle();
    expect(made).toHaveLength(1);
    expect(made[0].loop).toBe(false);
    // The tone has played to its end.
    made[0].paused = true;
    setWaiting([]); await settle();
    $('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle();
    expect(choices).toEqual([false]);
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
  it('on an iPhone a first touch refused after the screen is gone does not listen for the next touch', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    allow = false;
    show(() => <IncomingCallAlerts view={view({ phase: 'idle' })} waiting={[]} nameOf={() => 'Robin'} />);
    document.dispatchEvent(new Event('touchend'));
    dispose!(); dispose = undefined;
    await settle();
    document.dispatchEvent(new Event('touchend')); await settle();
    expect(made).toHaveLength(1);
  });
});

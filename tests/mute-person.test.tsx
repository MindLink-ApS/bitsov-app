import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ContactPanel } from '../src/control/ContactPanel';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { isPersonMuted, reloadMutedPeople, setPersonMuted } from '../src/control/mutedPeople';
import { setLanguagePref } from '../src/i18n';
import type { Peer } from '../src/control/types';
import { replaceContactKey, resetContactsForTests, setPetname } from '../src/control/petnames';

// UX-RT 191 Mute (D7 words): on the contact panel, this device only; the chat row is marked.
const A = 'a'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setPersonMuted(A, false); setLanguagePref('en'); localStorage.removeItem('bitsov.mutedPeople'); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const peer = { node_id: A, addr: null, label: null, connected: true, fingerprint: null } as Peer;
const WORDS = {
  en: { mute: 'Mute', unmute: 'Unmute', line: 'Muted: you won’t be notified of their messages. Their calls still ring, and they can still write to you as before.' },
  da: { mute: 'Slå lyd fra', unmute: 'Slå lyd til', line: 'Lydløs: du får ikke besked, når de skriver. Deres opkald ringer stadig, og de kan skrive til dig som før.' },
} as const;

it.each(['en', 'da'] as const)('%s: Mute on the contact panel says what it does and does not do, and Unmute undoes it', async (lang) => {
  setLanguagePref(lang);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ContactPanel open peer={peer} onClose={() => {}} />, mount);
  const toggle = $<HTMLButtonElement>('[data-contact-mute-toggle]')!;
  expect(toggle.textContent?.trim()).toBe(WORDS[lang].mute);
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect($('[data-contact-muted-line]')).toBeNull();
  toggle.click();
  await vi.waitFor(() => expect($('[data-contact-muted-line]')?.textContent).toBe(WORDS[lang].line));
  expect(toggle.textContent?.trim()).toBe(WORDS[lang].unmute);
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(isPersonMuted(A)).toBe(true);
  // Kept on this device: still muted after a restart.
  reloadMutedPeople();
  expect(isPersonMuted(A)).toBe(true);
  // Never a claim that payments stop, or that they are blocked.
  expect($('[data-contact-muted-line]')!.textContent).not.toMatch(/block|blok|paid|pays|betal/i);
  toggle.click();
  await vi.waitFor(() => expect($('[data-contact-muted-line]')).toBeNull());
  expect(isPersonMuted(A)).toBe(false);
  expect(toggle.textContent?.trim()).toBe(WORDS[lang].mute);
});

it('the chat row of a muted person says Muted, and only theirs', async () => {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={sampleSource({ firstLiveMs: 1e9 })} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
  expect(mount.querySelectorAll('[data-track-muted]')).toHaveLength(0);
  setPersonMuted(A, true);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"] [data-track-muted]`)?.textContent).toBe('Muted'));
  expect(mount.querySelectorAll('[data-track-muted]')).toHaveLength(1);
  setPersonMuted(A, false);
  await vi.waitFor(() => expect(mount.querySelectorAll('[data-track-muted]')).toHaveLength(0));
});

it('a mute moves with the contact when its node key is replaced, like the petname (D7 P3)', () => {
  const OLD = 'c'.repeat(64);
  const NEW = 'd'.repeat(64);
  resetContactsForTests();
  try {
    setPetname(OLD, 'Robin');
    setPersonMuted(OLD, true);
    expect(replaceContactKey(OLD, NEW)).toBe(true);
    expect(isPersonMuted(NEW)).toBe(true);
    expect(isPersonMuted(OLD)).toBe(false);
    // A key change that is refused moves nothing.
    setPersonMuted(NEW, false);
    expect(replaceContactKey('e'.repeat(64), 'f'.repeat(64))).toBe(false);
    expect(isPersonMuted('f'.repeat(64))).toBe(false);
  } finally { setPersonMuted(OLD, false); setPersonMuted(NEW, false); resetContactsForTests(); }
});

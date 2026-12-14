import { afterEach, expect, it } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { vi } from 'vitest';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

// A field run: the live connection dropped mid-session and the call
// button went grey with no word why. A disabled call says, in plain words,
// that the app is reconnecting to the box, and says nothing once it is back.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('system'); });

const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);

it.each([
  ['en', 'Reconnecting to your box…'],
  ['da', 'Genopretter forbindelsen til din boks…'],
] as const)('a call blocked by a lost connection says why in %s', async (lang, words) => {
  setLanguagePref(lang);
  const [live, setLive] = createSignal(true);
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={sampleSource({ firstLiveMs: 1e9 })} active ready live={live()} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
  expect($('[data-call-blocked]')).toBeNull();

  setLive(false);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(true));
  const call = $<HTMLButtonElement>('[data-call="audio"]')!;
  const reason = $('[data-call-blocked]')!;
  expect(reason?.textContent).toBe(words);
  expect(call.title).toBe(words);
  expect(call.getAttribute('aria-describedby')).toBe(reason.id);

  setLive(true);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
  expect($('[data-call-blocked]')).toBeNull();
  expect($<HTMLButtonElement>('[data-call="audio"]')!.title).not.toBe(words);
  expect($<HTMLButtonElement>('[data-call="audio"]')!.getAttribute('aria-describedby')).toBeNull();
});

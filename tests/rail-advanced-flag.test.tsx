import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { render } from 'solid-js/web';
import config, { railAdvancedFlag } from '../vite.config';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

// Beta builds hide the "Advanced" fold in the sidebar. "Add someone" lives
// under Contacts, so it stays reachable either way.

let dispose: (() => void) | undefined;
const tick = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllEnvs(); setLanguagePref('en'); });

async function mount() {
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  const source = sampleSource();
  dispose = render(() => <ControlCenter source={source} active ready live error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await tick();
}

const contactsGroup = () => [...document.querySelectorAll('.rail .track-group')].find(g => g.querySelector(':scope > h2')?.textContent === 'Contacts');

it.each([[undefined, 'on'], ['', 'on'], ['1', 'on'], ['on', 'on'], ['yes', 'on'], ['0', 'off'], ['off', 'off']] as const)('VITE_RAIL_ADVANCED=%s builds with the fold %s', (value, want) => {
  expect(railAdvancedFlag({ VITE_RAIL_ADVANCED: value })).toBe(want);
});

it('passes the build-process flag through the Vite define block', () => {
  expect(config.define?.['import.meta.env.VITE_RAIL_ADVANCED']).toBe(JSON.stringify(railAdvancedFlag(process.env)));
});

it('keeps the fold by default and shows Add someone under Contacts, outside it', async () => {
  await mount();
  expect(document.querySelector('[data-rail-advanced]')).not.toBeNull();
  expect(document.querySelector('[data-rail-advanced] [data-assistants]')).not.toBeNull();
  expect(document.querySelector('[data-rail-advanced] [data-track="porch"]')).not.toBeNull();
  const add = document.querySelectorAll<HTMLButtonElement>('[data-track="discover"]');
  expect(add).toHaveLength(1);
  expect(add[0].closest('[data-rail-advanced]')).toBeNull();
  expect(contactsGroup()?.contains(add[0])).toBe(true);
});

it.each(['off', '0'])('hides the fold when VITE_RAIL_ADVANCED=%s and keeps Add someone working', async value => {
  vi.stubEnv('VITE_RAIL_ADVANCED', value);
  await mount();
  expect(document.querySelector('[data-rail-advanced]')).toBeNull();
  expect(document.querySelector('[data-assistants]')).toBeNull();
  expect(document.querySelector('[data-track="porch"]')).toBeNull();
  expect(document.querySelector('[data-track="ai"]')).toBeNull();
  const add = document.querySelector<HTMLButtonElement>('[data-track="discover"]');
  expect(add).not.toBeNull();
  expect(contactsGroup()?.contains(add)).toBe(true);
  // The whole label, with no tag beside it to crowd it out.
  expect(add!.querySelector('.name')?.textContent).toContain('Add someone');
  expect(add!.querySelector('.meta')).toBeNull();
  add!.click();
  await tick();
  expect(document.querySelector('[data-track="discover"]')?.getAttribute('aria-current')).toBe('true');
});

it('beta Mac packages and TestFlight builds turn the fold off', () => {
  const mac = readFileSync('scripts/package-mac.sh', 'utf8');
  const beta = mac.slice(mac.indexOf('if [ "$BETA" = 1 ]; then'));
  expect(beta.slice(0, beta.indexOf('\nfi\n'))).toMatch(/export VITE_RAIL_ADVANCED=off/);
  expect(readFileSync('scripts/ios-testflight.sh', 'utf8')).toMatch(/^export VITE_RAIL_ADVANCED=off$/m);
});

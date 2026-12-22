import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { keepsThroughPolls } from './keepsThroughPolls';

// The host is asked every 1.5 s. None of its answers may undo what a person has chosen or typed.

const OWN = '1'.repeat(64);
const fresh = { ready: false, node_id: null, error: null, local_setup_needed: true, returning: false };
const back = { ...fresh, local_setup_needed: false, returning: true };
const unpaired = { state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: false, bootstrap: null };
const refused = { ...unpaired, remote: true, state: 'failed', refused: true, reason: 'authentication_failed' };

let dispose: (() => void) | undefined;
let mount: HTMLElement;
let reads = 0;
const $ = <T extends Element = HTMLElement>(sel: string) => {
  const el = mount.querySelector<T>(sel);
  if (!el || el.closest('[hidden]')) throw new Error(`not on the page: ${sel}`);
  return el;
};
const poll = async () => { const before = reads; await vi.advanceTimersByTimeAsync(1500); expect(reads).toBeGreaterThan(before); };
const type = (sel: string, text: string) => {
  const field = $<HTMLInputElement>(sel);
  field.focus();
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
};

async function open(status: object, pairing: object = unpaired, answers: Record<string, unknown> = {}) {
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: async (cmd: string) => {
    // A new object each time, as over the real bridge, with something new in it.
    if (cmd === 'node_status') return { ...structuredClone(status), read: ++reads };
    if (cmd === 'pairing_status') return { ...structuredClone(pairing), read: reads };
    if (cmd in answers) return structuredClone(answers[cmd]);
    throw new Error(`unexpected ${cmd}`);
  } });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  dispose = render(() => <App />, mount);
  await vi.advanceTimersByTimeAsync(10);
}

beforeEach(() => { vi.useFakeTimers(); reads = 0; mount = document.createElement('div'); document.body.appendChild(mount); });
afterEach(() => { dispose?.(); dispose = undefined; mount.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const elsewhere = () => { $<HTMLDetailsElement>('[data-setup-advanced]').open = true; $('[data-target="network"]').click(); };
const LINK = '#remote-pairing-link';

it('setup: a box elsewhere stays chosen while half a link is typed', async () => {
  await open(fresh);
  elsewhere();
  type(LINK, 'bitsov://pair/ha');
  await keepsThroughPolls(mount, poll);
  expect($('[data-target="network"]').getAttribute('aria-checked')).toBe('true');
  expect($<HTMLInputElement>(LINK).value).toBe('bitsov://pair/ha');
});

it('setup: a link under review stays under review', async () => {
  await open(fresh, unpaired, { remote_access_preview: { endpoint: 'box.example:443', node_id_fingerprint: 'ABCD', hosted_by: null, second_device: false, first_run: false } });
  elsewhere();
  type(LINK, 'bitsov://pair/synthetic');
  $<HTMLFormElement>('[data-remote-access]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.advanceTimersByTimeAsync(10);
  const review = $('[data-pairing-preview]');
  await keepsThroughPolls(mount, poll);
  expect($('[data-pairing-preview]')).toBe(review);
});

it('setup: this computer stays chosen, with what was opened', async () => {
  await open(fresh);
  $<HTMLDetailsElement>('[data-setup-details]').open = true;
  await keepsThroughPolls(mount, poll);
});

it('start: opened details stay open', async () => {
  await open({ ...back, error: 'node start failed' });
  $<HTMLDetailsElement>('[data-start-detail]').open = true;
  await keepsThroughPolls(mount, poll);
});

it('start: another box stays the choice while its link is typed', async () => {
  await open(back, { ...unpaired, remote: true, state: 'failed', reason: 'transport failed' });
  $('[data-start-change]').click();
  type(LINK, 'bitsov://pair/ha');
  await keepsThroughPolls(mount, poll);
});

it('start: a link typed in place of one that could not be read', async () => {
  await open({ ...back, link_unreadable: true, error: 'the remote access descriptor is corrupt' });
  $('[data-start-change]').click();
  type(LINK, 'bitsov://pair/ha');
  await keepsThroughPolls(mount, poll);
});

it('pairing: a new link typed after a refusal', async () => {
  await open(back, refused);
  type(LINK, 'bitsov://pair/ha');
  await keepsThroughPolls(mount, poll);
});

it('pairing: a locked box, with its unlock field half filled', async () => {
  await open({ ...back, node_id: OWN, locked: true, unlock_state: 'locked', typed_unlock_supported: true, attempts_left: 5 }, { ...unpaired, remote: true, state: 'paired' });
  type('input[type="password"]', 'half');
  await keepsThroughPolls(mount, poll);
});

it('no effect in the app reads a whole polled object', () => {
  const source = readFileSync('src/App.tsx', 'utf8');
  const effects = source.split('  createEffect(').slice(1).map((s) => {
    let depth = 1, i = 0;
    for (; depth && i < s.length; i++) depth += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0;
    return s.slice(0, i);
  });
  expect(effects.length).toBeGreaterThan(4);
  // The facts are memos beside the signals; an effect depends on those.
  expect(effects.filter((e) => /\b(status|pairing|lastRead|pillStatus)\(\)/.test(e))).toEqual([]);
});

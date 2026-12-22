import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';

// When the pill says the box can't be reached or stopped, Box settings opens on
// the one thing to do, with Try now; a healthy box shows nothing extra.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); vi.restoreAllMocks(); });
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);

function open(props: { remote?: boolean; error: string | null }) {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  const source = sampleSource({ firstLiveMs: 1e9 });
  dispose = render(() => <ControlCenter source={source} active ready remote={props.remote} error={props.error} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  return source;
}

it.each([
  [false, 'local', 'Box stopped', 'Try again. If it stays like this, quit BitSov and open it again.'],
  [true, 'remote', 'Can’t reach your box', 'Check that your box is plugged in and online, then try again.'],
] as const)('remote=%s: a stuck pill opens Box settings on what to do, with Try now', async (remote, where, pill, todo) => {
  open({ remote, error: 'connection refused' });
  await vi.waitFor(() => expect($('.rail .node-pill .what')?.textContent).toBe(pill));
  $<HTMLButtonElement>('.rail .node-pill')!.click();
  await vi.waitFor(() => expect($('[data-panel="node"] [data-node-todo]')).not.toBeNull());
  const box = $('[data-panel="node"] [data-node-todo]')!;
  expect(box.getAttribute('data-node-todo')).toBe(where);
  expect(box.textContent).toContain(todo);
  // First in the panel, right under its heading.
  expect($('[data-panel="node"]')!.firstElementChild?.nextElementSibling).toBe(box);
  const tryNow = box.querySelector<HTMLButtonElement>('[data-node-try-now]')!;
  expect(tryNow.textContent).toBe('Try now');
  tryNow.click();
  await vi.waitFor(() => expect(tryNow.disabled).toBe(false));
});

it('a healthy box shows no to-do in Box settings', async () => {
  open({ error: null });
  await vi.waitFor(() => expect($('.rail .node-pill')).not.toBeNull());
  $<HTMLButtonElement>('.rail .node-pill')!.click();
  await vi.waitFor(() => expect($('[data-panel="node"]')).not.toBeNull());
  expect($('[data-node-todo]')).toBeNull();
});

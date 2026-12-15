import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { lastLine } from '../src/control/trackPreview';
import { resetContactsForTests } from '../src/control/petnames';

// After a restart, a contact never opened this session still shows its newest
// line in the chat list, read once from history (not merged into the thread).

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); resetContactsForTests(); });

it('a contact not opened yet shows its newest line from history', async () => {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const reads = vi.spyOn(source, 'messages');
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  const kim = SAMPLE_PEERS[1].node_id.toLowerCase();
  const expected = lastLine(await source.messages(kim));
  expect(expected).not.toBeNull();
  await vi.waitFor(() => expect(mount.querySelector(`[data-track="peer:${kim}"] .track-last-text`)?.textContent).toBe(expected!.text), { timeout: 4000 });
  // Kim's thread was not opened: the row is not current.
  expect(mount.querySelector(`[data-track="peer:${kim}"]`)!.getAttribute('aria-current')).not.toBe('true');
  // One history read per contact for previews, not one per render.
  const kimReads = reads.mock.calls.filter(([p]) => p.toLowerCase() === kim).length;
  await new Promise((r) => setTimeout(r, 30));
  expect(reads.mock.calls.filter(([p]) => p.toLowerCase() === kim).length).toBe(kimReads);
});

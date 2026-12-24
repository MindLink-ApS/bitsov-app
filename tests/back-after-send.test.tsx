import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { resetContactsForTests } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';

// Send pressed in a chat, then Back. What a press reads of the chat must not live on after the chat is closed:
// it woke when the chat went, read what was no longer there, and stopped the page half way.
const PEER = SAMPLE_PEERS[0].node_id;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 160; i++) await Promise.resolve(); };
let dispose: (() => void) | undefined;
const thrown: unknown[] = [];
const onError = (e: ErrorEvent) => { thrown.push(e.error ?? e.message); e.preventDefault(); };
beforeEach(() => { localStorage.clear(); resetContactsForTests(); setLanguagePref('en'); thrown.length = 0; window.addEventListener('error', onError);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { window.removeEventListener('error', onError); dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['open', 'closed'] as const)('Back works after Send was pressed, with the approval %s', async (state) => {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state, basis: null, open_until_ms: state === 'open' ? Date.now() + 600_000 : null, pending: null, window_ms: 600_000 }) as never;
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  for (const peer of [PEER, SAMPLE_PEERS[1].node_id]) {
    $(`[data-phone-list] [data-track="peer:${peer}"]`)!.click(); await settle();
    await vi.waitFor(() => expect($('[data-composer]')).not.toBeNull());
    const field = $<HTMLTextAreaElement>('[data-composer] textarea')!; field.value = 'hello'; field.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    for (let i = 0; i < 3; i++) { $<HTMLFormElement>('form[data-composer]')!.requestSubmit(); await settle(); }
    $('[data-ios-back="thread"]')!.click(); await settle();
    expect(thrown).toEqual([]);
    expect($('[data-composer]')).toBeNull();
    expect($('[data-phone-list]')!.hidden).toBe(false);
  }
});

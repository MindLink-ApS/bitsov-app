// The first hide says that the box keeps running: as a notification where allowed, else on a card in the app.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CloseNotice, createCloseNotice } from '../src/control/CloseNotice';
import { setLanguagePref } from '../src/i18n';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), invoke }));
let dispose: (() => void) | undefined;
let root: HTMLElement;
const card = () => root.querySelector('[data-close-notice]');
function setup(allowed: boolean) {
  const notice = createCloseNotice(() => allowed);
  root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <CloseNotice notice={notice} />, root);
  return notice;
}
beforeEach(() => { localStorage.clear(); invoke.mockReset(); });
afterEach(() => { dispose?.(); root.remove(); setLanguagePref('en'); });

it('given as a notification: no card in the app', async () => {
  invoke.mockResolvedValue(true);
  await setup(true).hide();
  expect(invoke).toHaveBeenCalledWith('window_hide', { noticesAllowed: true });
  expect(card()).toBeNull();
});

it.each([['en', 'BitSov keeps running'], ['da', 'BitSov kører videre']] as const)('not given (%s): the app says it, until it is read', async (lang, words) => {
  setLanguagePref(lang);
  invoke.mockResolvedValue(false);
  const notice = setup(false);
  await notice.hide();
  expect(invoke).toHaveBeenCalledWith('window_hide', { noticesAllowed: false });
  expect(card()?.textContent).toContain(words);
  root.querySelector<HTMLButtonElement>('[data-close-notice-ok]')!.click();
  expect(card()).toBeNull();
  await notice.hide();
  expect(card()).toBeNull();
});

it('a window that could not hide says nothing', async () => {
  invoke.mockRejectedValue('window_hide is not available here');
  await expect(setup(false).hide()).rejects.toBe('window_hide is not available here');
  expect(card()).toBeNull();
});

it('read in the app: later allowing notifications does not say it a second time', async () => {
  invoke.mockResolvedValue(false);
  const notice = setup(true);
  await notice.hide();
  root.querySelector<HTMLButtonElement>('[data-close-notice-ok]')!.click();
  await notice.hide();
  expect(invoke).toHaveBeenLastCalledWith('window_hide', { noticesAllowed: false });
});

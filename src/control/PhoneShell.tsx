import { createSignal, For, type JSX, onCleanup, onMount } from 'solid-js';
import { navigationBlocked } from '../ios/edgeBack';
import { isIpad, isMobilePlatform } from '../platform';
import { t, type CopyKey } from '../i18n';

export type PhoneTab = 'chats' | 'calls' | 'wallet' | 'you';

/** Below this window width a tablet (iPad mini portrait, split-screen) uses the phone layout. */
export const TABLET_SPLIT_MIN_WIDTH = 768;

/** iPhones/iPods and Android handsets keep tabs across rotation. Tablets show the
 * chat list beside the conversation from TABLET_SPLIT_MIN_WIDTH on, by window
 * width (so split-screen follows), and the phone tabs below it. Desktop builds
 * always retain their existing rail. */
export function createPhoneLayout() {
  if (!isMobilePlatform()) return () => false;
  if (!isIpad() && (/iPhone|iPod/i.test(navigator.userAgent) || /Android.*Mobile/i.test(navigator.userAgent))) return () => true;
  const media = window.matchMedia(`(max-width: ${TABLET_SPLIT_MIN_WIDTH - 1}px)`);
  const [narrow, setNarrow] = createSignal(media.matches);
  const change = () => setNarrow(media.matches);
  media.addEventListener('change', change);
  onCleanup(() => media.removeEventListener('change', change));
  return () => isMobilePlatform() && narrow();
}

const labels: Record<PhoneTab, CopyKey> = { chats: 'phoneChats', calls: 'phoneCalls', wallet: 'uiWallet', you: 'uiYou' };
/** Line icons in the app's stroke style (24 grid, 1.8 stroke, round joins). The selected tab fills its shape. */
const icons: Record<PhoneTab, () => JSX.Element> = {
  chats: () => <path class="fillable" d="M12 4c4.97 0 9 3.36 9 7.5S16.97 19 12 19c-.98 0-1.92-.13-2.8-.37L4.5 20.5l1.33-3.6C4.07 15.56 3 13.62 3 11.5 3 7.36 7.03 4 12 4z" />,
  calls: () => <path class="fillable" d="M6.6 3.5h2.6l1.4 4.1-1.9 1.3a12 12 0 0 0 6.4 6.4l1.3-1.9 4.1 1.4v2.6c0 1.2-1 2.1-2.2 2.1C10.4 19.5 4.5 13.6 4.5 5.7c0-1.2.9-2.2 2.1-2.2z" />,
  wallet: () => <>
    <path class="fillable" d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" />
    <path class="cut" d="M20 10.5h-3.5a1.5 1.5 0 0 0 0 3H20" />
  </>,
  you: () => <>
    <circle class="fillable" cx="12" cy="8.5" r="3.6" />
    <path class="fillable" d="M4.8 19.5c.9-3.3 3.8-5.3 7.2-5.3s6.3 2 7.2 5.3" />
  </>,
};
export function PhoneTabs(props: { selected: PhoneTab; calls: boolean; onSelect: (tab: PhoneTab) => void; behind: boolean }) {
  const tabs = (): PhoneTab[] => props.calls ? ['chats', 'calls', 'wallet', 'you'] : ['chats', 'wallet', 'you'];
  return <nav class="phone-tabs" data-phone-tabs aria-label={t('phoneNavigation')} inert={props.behind}>
    <For each={tabs()}>{tab => <button type="button" data-phone-tab={tab} aria-current={props.selected === tab ? 'page' : undefined}
      onClick={() => props.onSelect(tab)}>
      <svg class="phone-tab-icon" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{icons[tab]()}</svg>
      <span class="phone-tab-label">{t(labels[tab])}</span>
    </button>}</For>
  </nav>;
}

/** Android adjustResize can shrink both viewports. Compare with the height
 * before focus; only a focused editor may turn a resize into keyboard state. */
export function installAndroidKeyboardVisibility() {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const height = () => Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
  let restingHeight = height();
  const update = () => {
    const editing = document.activeElement?.matches('input, textarea, [contenteditable="true"]') ?? false;
    const current = height();
    const wasOpen = root.dataset.keyboardOpen === 'true';
    if (!editing && !wasOpen) restingHeight = current;
    root.dataset.keyboardOpen = String((editing || wasOpen) && restingHeight - current > 80);
    if (current > restingHeight) restingHeight = current;
  };
  const rotate = () => { restingHeight = height(); update(); };
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', rotate);
  viewport?.addEventListener('resize', update);
  document.addEventListener('focusin', update);
  // Blur can precede the keyboard's closing frame; resize restores the baseline.
  document.addEventListener('focusout', update);
  update();
  return () => {
    window.removeEventListener('resize', update);
    window.removeEventListener('orientationchange', rotate);
    viewport?.removeEventListener('resize', update);
    document.removeEventListener('focusin', update);
    document.removeEventListener('focusout', update);
    delete root.dataset.keyboardOpen;
  };
}

/** Keep the new navigation behind the same money/approval surfaces that block
 * edge Back. Check synchronously as well: a sheet can arrive before an observer. */
export function createPhoneNavigationGuard(enabled: () => boolean) {
  const [blocked, setBlocked] = createSignal(false);
  const check = () => enabled() && navigationBlocked();
  onMount(() => {
    if (!isMobilePlatform()) return;
    const update = () => setBlocked(check());
    const observer = new MutationObserver(update);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'inert', 'aria-hidden', 'open', 'role', 'class', 'style', 'data-approval', 'data-ai-card', 'data-state', 'data-phone-onboarding', 'data-swipe-call', 'data-swipe-approval', 'data-swipe-money'] });
    update(); onCleanup(() => observer.disconnect());
  });
  return { blocked, check };
}

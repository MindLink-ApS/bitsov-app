import { createSignal, onCleanup } from 'solid-js';
import { DelayedSpinner } from '../control/DelayedSpinner';
import { t } from '../i18n';

/** While the box is waited for: from here the page says it is taking longer. A UI cue, not a result. */
export const SETUP_LONGER_MS = 20_000;
/** From here a box whose identity is committed is said to miss the network, if the computer is offline. */
export const SETUP_NO_CHAIN_MS = 70_000;

/** How long the box has been waited for, as words that change, never a count. `committed`: the host says its identity is. */
export function createSetupWait(committed: () => boolean) {
  const [waited, setWaited] = createSignal<0 | 1 | 2>(0);
  let timers: ReturnType<typeof setTimeout>[] = [];
  const stop = () => { timers.forEach(clearTimeout); timers = []; setWaited(0); };
  /** `since`: when the wait began (ms), for a page that takes over from another one. */
  const start = (since = Date.now()) => {
    stop();
    const gone = Math.max(0, Date.now() - since);
    setWaited(gone >= SETUP_NO_CHAIN_MS ? 2 : gone >= SETUP_LONGER_MS ? 1 : 0);
    if (gone < SETUP_LONGER_MS) timers.push(setTimeout(() => setWaited(1), SETUP_LONGER_MS - gone));
    if (gone < SETUP_NO_CHAIN_MS) timers.push(setTimeout(() => setWaited(2), SETUP_NO_CHAIN_MS - gone));
  };
  // The one network failure this page can see: the computer itself says that it is offline. A box
  // that takes long may as well have a slow disk, so without that the line stays neutral.
  const [offline, setOffline] = createSignal(navigator.onLine === false);
  const lookOnline = () => setOffline(navigator.onLine === false);
  for (const event of ['online', 'offline']) window.addEventListener(event, lookOnline);
  onCleanup(() => { stop(); for (const event of ['online', 'offline']) window.removeEventListener(event, lookOnline); });
  const line = () => waited() === 2 && committed() && offline() ? 'obLocalSetupNoChain' as const
    : waited() >= 1 ? 'obLocalSetupLonger' as const : 'obLocalSetupFinishing' as const;
  return { start, stop, line };
}

/** The spinner and its line, the same on every page of the wait. */
export const SetupWaitLine = (props: { line: ReturnType<ReturnType<typeof createSetupWait>['line']> }) => <div class="state" data-owner-waiting>
  <DelayedSpinner decorative />
  <p role="status" data-owner-finishing>{t(props.line)}</p>
</div>;

/** The page after the setup's own, while the box starts again: the wait goes on from where it was. */
export function SetupWaiting(props: { since: number; committed: boolean }) {
  const wait = createSetupWait(() => props.committed);
  wait.start(props.since);
  return <section class="setup-page" data-setup-waiting aria-label={t('obSetUpMacTitle')}>
    <header class="ob-head"><h1>{t('obSetUpMacTitle')}</h1></header>
    <SetupWaitLine line={wait.line()} />
  </section>;
}

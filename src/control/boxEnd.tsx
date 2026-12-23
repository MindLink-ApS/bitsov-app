import { createSignal, Show } from 'solid-js';
import { t, type CopyKey } from '../i18n';
import { HelpDetailsCard } from './HelpPage';
import { QuitButton } from './QuitButton';

/**
 * What becomes of the box on this computer after its process ended, as the host says it
 * (`Status::box_end`): being started again, or the one known reason it is not.
 */
export type BoxEnd = 'starting' | 'again' | 'tries' | 'closed' | 'not_started' | 'busy' | 'disk' | 'port' | 'other_box' | 'newer' | 'updated' | 'password' | 'key_missing' | 'moved' | 'data' | 'config' | 'not_opened';

const ENDS: Record<Exclude<BoxEnd, 'starting' | 'again'>, { line: CopyKey; press: 'start' | 'quit' }> = {
  tries: { line: 'boxEndTries', press: 'start' },
  closed: { line: 'boxEndClosed', press: 'start' },
  not_started: { line: 'boxEndNotStarted', press: 'start' },
  disk: { line: 'boxEndDisk', press: 'start' },
  // It could not take its port; "another BitSov" only when one answers at the box's address.
  port: { line: 'boxEndPort', press: 'start' },
  other_box: { line: 'boxEndOtherBox', press: 'start' },
  // What this Mac keeps to open the box with did not open. The host cannot tell a cancel or a closed lid
  // from a key that is gone for good: both are said, in that order, with the details for a helper.
  not_opened: { line: 'boxEndNotOpened', press: 'start' },
  // Starting again cannot help these, and the host refuses it.
  busy: { line: 'boxEndBusy', press: 'quit' },
  newer: { line: 'boxEndNewer', press: 'quit' },
  updated: { line: 'boxEndUpdated', press: 'quit' },
  password: { line: 'boxEndPassword', press: 'quit' },
  // Never an offer that could run the same box in two places.
  key_missing: { line: 'boxEndKeyMissing', press: 'quit' },
  moved: { line: 'boxEndMoved', press: 'quit' },
  data: { line: 'boxEndData', press: 'quit' },
  config: { line: 'boxEndConfig', press: 'quit' },
};

/** The app is starting the box again by itself: nothing to press. */
export const restarting = (end: BoxEnd | null | undefined) => end === 'starting' || end === 'again';

/** A box that ended with no more known than that (an older host, a setup) keeps the plain line. */
const known = (end: BoxEnd | null | undefined) => end && end !== 'starting' && end !== 'again' ? ENDS[end] : undefined;

/** Whether pressing "Start the box again" can help with this end (the host refuses it otherwise). */
export const startHelps = (end: BoxEnd | null | undefined) => known(end)?.press === 'start';

export const boxEndLine = (end: BoxEnd | null | undefined) => t(end === 'again' ? 'boxEndAgain' : known(end)?.line ?? 'causeStopped');

/** The one thing to do about a box that stays ended. */
export function BoxEndButton(props: { end: BoxEnd | null | undefined; primary?: boolean; onStart: () => Promise<void>; onQuit: () => Promise<void> }) {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  return <Show when={known(props.end)?.press === 'start'} fallback={<QuitButton primary={props.primary} onQuit={props.onQuit} />}>
    <button type="button" class={props.primary ? 'primary' : 'soft'} data-box-start-again disabled={busy()} onClick={async () => {
      setBusy(true); setFailed(false);
      // The host has taken the press; the page follows what it says of the box.
      try { await props.onStart(); } catch { setFailed(true); } finally { setBusy(false); }
    }}>{t('boxStartAgain')}</button>
    <Show when={props.end === 'not_opened'}><HelpDetailsCard /></Show>
    <Show when={failed()}><span class="err-note" role="alert">{t('boxStartAgainFailed')}</span></Show>
  </Show>;
}

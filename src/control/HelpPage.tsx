import { createSignal, createUniqueId, For, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { t, type CopyKey } from '../i18n';
import { amount } from './format';
import type { LiveStoreBackup } from '../onboarding/pairing';
import { currentHelpReport, helpStatusLine, refreshHelpMic } from './helpFacts';

/**
 * Plain answers to the questions people ask whoever set up their box. No links
 * out, no contact, no promise of money back: what is true today, in words.
 * The same words show in Settings → Help and, before the app opens, over the
 * step someone is on (that step and its fields stay as they were).
 */
export const HELP_SECTIONS: { title: CopyKey; body: CopyKey; id: string }[] = [
  { id: 'lost', title: 'helpLostTitle', body: 'helpLost' },
  { id: 'new-phone', title: 'helpNewPhoneTitle', body: 'helpNewPhone' },
  { id: 'new-box', title: 'helpNewBoxTitle', body: 'helpNewBox' },
  { id: 'cost', title: 'helpCostTitle', body: 'helpCost' },
];
/** Every key the Help page shows: the guard reads exactly these. */
export const HELP_KEYS: CopyKey[] = ['helpTitle', 'helpLede', ...HELP_SECTIONS.flatMap((s) => [s.title, s.body]), 'helpSeeDevices', 'helpLostCap', 'helpQuitTitle', 'helpQuit', 'helpBackupKept', 'helpBackupNotKept'];

/**
 * The weekly cap of THIS device's own pairing (the only figure the app can read): said as this
 * device's, never as a lost device's. A lost device has its own limit, which this app cannot read.
 */
export const lostCapText = (weeklyMsat: number | null | undefined) =>
  (typeof weeklyMsat === 'number' && weeklyMsat > 0 ? t('helpLostCap', amount(weeklyMsat, 'down')) : null);

/**
 * In Settings, onDevices opens the Devices page from the lost-phone answer, so the list is one tap
 * away. Over a step (HelpLink) there is no Settings to open, so no button shows there.
 * weeklyMsat: the live weekly figure a lost device may still spend; null or absent shows no sentence.
 * localBox: this computer runs the box, so quitting the app stops it; the quit answer shows only then.
 * liveStoreBackup: whether Time Machine leaves out the box's live payment state. Only `excluded`
 * says it does; anything else known says it may still copy it; unknown says nothing.
 */
export function HelpPage(props: {
  headingId?: string; onDevices?: () => void; weeklyMsat?: number | null; localBox?: boolean; liveStoreBackup?: LiveStoreBackup | null;
  copy?: (text: string) => Promise<void>;
}) {
  return (
    <section class="panel help-page" data-help-page aria-labelledby={props.headingId}>
      <h3 id={props.headingId}>{t('helpTitle')}</h3>
      <HelpStatusLine />
      <HelpDetailsCard copy={props.copy} />
      <p class="hint">{t('helpLede')}</p>
      <For each={HELP_SECTIONS}>
        {(s) => (
          <div class="help-section" data-help-section={s.id}>
            <h4>{t(s.title)}</h4>
            <p>{t(s.body)}</p>
            <Show when={s.id === 'lost' && lostCapText(props.weeklyMsat)}>{(line) => <p data-help-lost-cap>{line()}</p>}</Show>
            <Show when={s.id === 'new-box' && props.localBox && props.liveStoreBackup}>{(found) =>
              <p data-help-live-store-backup={found()}>{t(found() === 'excluded' ? 'helpBackupKept' : 'helpBackupNotKept')}</p>}</Show>
            <Show when={s.id === 'lost' && props.onDevices}>
              {(open) => <button type="button" class="soft" data-help-see-devices onClick={() => open()()}>{t('helpSeeDevices')}</button>}
            </Show>
          </div>
        )}
      </For>
      <Show when={props.localBox}>
        <div class="help-section" data-help-section="quit">
          <h4>{t('helpQuitTitle')}</h4>
          <p>{t('helpQuit')}</p>
        </div>
      </Show>
    </section>
  );
}

/** Version, day and the box's state in one line, so a photo of the screen carries them. */
export function HelpStatusLine() {
  return <p class="hint" data-help-status-line>{helpStatusLine()}</p>;
}

/** The text for whoever helps (`helpReport`): fixed lines, nothing that names anyone or anything. */
function HelpDetailsCard(props: { copy?: (text: string) => Promise<void> }) {
  const [said, setSaid] = createSignal<'helpCopied' | 'helpCopyFailed' | null>(null);
  const copy = async () => {
    const write = props.copy ?? ((text: string) => navigator.clipboard.writeText(text));
    // The system's microphone answer is read now, so the copy says it as it is at this moment.
    await refreshHelpMic();
    try { await write(currentHelpReport()); setSaid('helpCopied'); } catch { setSaid('helpCopyFailed'); }
  };
  return (
    <div class="help-section" data-help-details>
      <button type="button" class="soft" data-help-copy onClick={() => void copy()}>{t('helpCopyDetails')}</button>
      <p class="hint">{t('helpCopyDetailsHint')}</p>
      <Show when={said()}>{(key) => <p role="status" data-help-copy-said>{t(key())}</p>}</Show>
    </div>
  );
}

/** The card's words: under the same guard as the answers. */
export const HELP_CARD_KEYS: CopyKey[] = ['helpCopyDetails', 'helpCopyDetailsHint', 'helpCopied', 'helpCopyFailed'];

/**
 * "Help" after a line that says to ask whoever set up the box. It opens the
 * Help page over the current screen and closes back to it: nothing underneath
 * is unmounted, so a step in progress keeps its place and what was typed.
 */
export function HelpLink() {
  const [open, setOpen] = createSignal(false);
  const headingId = createUniqueId();
  let opener: HTMLButtonElement | undefined;
  const close = () => { setOpen(false); opener?.focus(); };
  return (
    <>
      {' '}
      <button type="button" class="link" data-help-open ref={opener} aria-haspopup="dialog" onClick={() => setOpen(true)}>{t('helpOpen')}</button>
      <Show when={open()}>
        <Portal>
          <HelpOverlay headingId={headingId} onClose={close} />
        </Portal>
      </Show>
    </>
  );
}

function HelpOverlay(props: { headingId: string; onClose: () => void }) {
  let close!: HTMLButtonElement;
  let root!: HTMLDivElement;
  onMount(() => {
    close.focus();
    // Help is on top: its Escape closes Help only, never a sheet or step underneath.
    // Tab stays inside Help; what is behind it is inert until Help closes.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); props.onClose(); return; }
      if (e.key === 'Tab') {
        const items = [...root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.hasAttribute('disabled'));
        if (items.length === 0) return;
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at === items.length - 1 ? 0 : at + 1);
        e.preventDefault(); items[next].focus();
      }
    };
    document.addEventListener('keydown', key, true);
    const host = root.parentElement;
    const behind = [...document.body.children].filter((n) => n !== host && !n.hasAttribute('inert'));
    behind.forEach((n) => n.setAttribute('inert', ''));
    onCleanup(() => {
      document.removeEventListener('keydown', key, true);
      behind.forEach((n) => n.removeAttribute('inert'));
    });
  });
  return (
    <div ref={root} class="info-scrim help-overlay" role="dialog" aria-modal="true" aria-labelledby={props.headingId} data-help-overlay>
      <div class="info-modal help-overlay-card">
        <HelpPage headingId={props.headingId} />
        <div class="form-actions">
          <button type="button" class="primary" data-help-close ref={close} onClick={() => props.onClose()}>{t('uiClose')}</button>
        </div>
      </div>
    </div>
  );
}

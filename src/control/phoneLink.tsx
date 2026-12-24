import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import { t } from '../i18n';
import { isIpad } from '../platform';
import { seenAt } from './format';
import { HelpLink, HelpStatusLine } from './HelpPage';
import { createRetry } from './OfflineNode';
import { Sheet } from './sheet';
import type { Pill } from './state';

/** How long the box may be silent before the line says so. */
export const BOX_SILENT_MS = 30_000;

/**
 * What the one line beside a phone page's title says about the box: nothing while all is well,
 * connecting at once, not answering after {@link BOX_SILENT_MS}, and otherwise the box's own state
 * (payments paused, say). Answering and not paused: only the live feed is on its way back.
 */
export type PhoneLink = 'connecting' | 'silent' | 'other' | null;
export function phoneLink(s: { pill: Pill; answering: boolean; paused: boolean; paired: boolean; silent: boolean }): PhoneLink {
  // The pill waits out one missed read; what can be sent does not, so neither does this line.
  if (s.pill.tone === 'ok' && s.answering) return null;
  if (!s.paired) return 'other';
  if (s.answering) return s.paused ? 'other' : 'connecting';
  return s.silent ? 'silent' : 'connecting';
}

/** The state above, followed over time. The silence is counted from when this phone saw it, never from an old time. */
export function createPhoneLink(read: { shown: () => boolean; pill: () => Pill; answering: () => boolean; paused: () => boolean; paired: () => boolean }) {
  const [silent, setSilent] = createSignal(false);
  const quiet = createMemo(() => read.shown() && !read.answering());
  createEffect(on(quiet, (now) => {
    setSilent(false);
    if (!now) return;
    const timer = setTimeout(() => setSilent(true), BOX_SILENT_MS);
    onCleanup(() => clearTimeout(timer));
  }));
  return () => phoneLink({ pill: read.pill(), answering: read.answering(), paused: read.paused(), paired: read.paired(), silent: silent() });
}

/** What the owner can do about a silent box, in two questions and one press; the machine's words stay folded. */
export function BoxSilent(props: { lastSeen?: number | null; retryAfterSecs?: number | null; onRetry: () => void | Promise<void>; onChangeBox?: () => void }) {
  const { busy, failed, retry } = createRetry(() => props.onRetry());
  return <div class="box-silent" data-node-offline>
    <Show when={props.lastSeen}>{(at) => <p class="hint" data-offline-last-seen>{seenAt(at())}</p>}</Show>
    <ul>
      <li>{t('phoneAskBoxOn')}</li>
      <li>{t(isIpad() ? 'phoneAskIpadOnline' : 'phoneAskOnline')}</li>
    </ul>
    <Show when={failed()}><p role="status">{t('caStillUnavailableCheckTheConnectionAndTryAgain')}</p></Show>
    <button type="button" class="primary" data-offline-retry disabled={busy()} onClick={() => void retry()}>{busy() ? t('caRetrying') : t('caRetryNow')}</button>
    <div class="sheet-rows">
      <details data-offline-technical>
        <summary>{t('phoneTechnical')}</summary>
        <HelpStatusLine />
        <Show when={props.retryAfterSecs}>
          <p class="hint" data-remote-retry>{t('caRemoteConnectionUnavailableWaiting')}{' '}{props.retryAfterSecs}{' '}{t('caSBeforeRetrying')}</p>
        </Show>
      </details>
      <HelpLink />
      <Show when={props.onChangeBox}><button type="button" class="link" data-offline-change onClick={() => props.onChangeBox!()}>{t('obUseDifferentNode')}</button></Show>
    </div>
  </div>;
}

export function PhoneLinkLine(props: {
  state: PhoneLink;
  pill: Pill;
  /** The box's cause in words, for the sheet of a state that is not a lost connection. */
  cause: string;
  lastSeen?: number | null;
  retryAfterSecs?: number | null;
  onRetry: () => void | Promise<void>;
  /** Leads to another box, where the page has no other way there. */
  onChangeBox?: () => void;
  /** In a chat's bar, under a person's name: amber, with a chevron, since grey there reads as "last seen". */
  inChat?: boolean;
}) {
  const [open, setOpen] = createSignal(false);
  // Nothing to explain any more: the box answers.
  createEffect(() => { if (props.state === null || props.state === 'connecting') setOpen(false); });
  const words = () => props.state === 'connecting' ? t('phoneLinkConnecting') : props.state === 'silent' ? t('uiNodeNotAnswering') : props.pill.text;
  return <>
    <span class="phone-link" classList={{ 'in-chat': props.inChat }} role="status" data-phone-link-state={props.state ?? 'ok'}>
      <Show when={props.state}>
        <Show when={props.state !== 'connecting'} fallback={words()}>
          <button type="button" data-phone-link aria-haspopup="dialog" onClick={() => setOpen(true)}>{words()}<Show when={props.inChat}><i class="phone-chevron" aria-hidden="true" /></Show></button>
        </Show>
      </Show>
    </span>
    <Show when={open()}>
      <Sheet title={words()} onClose={() => setOpen(false)}>
        <Show when={props.state === 'silent'} fallback={<p data-phone-link-cause>{props.cause}</p>}>
          <BoxSilent lastSeen={props.lastSeen} retryAfterSecs={props.retryAfterSecs} onRetry={props.onRetry} onChangeBox={props.onChangeBox} />
        </Show>
      </Sheet>
    </Show>
  </>;
}

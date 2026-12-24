import { t as tr } from '../i18n';
import { createSignal, Show } from 'solid-js';
import { softenError, splitNodeText } from './userFacing';
import type { HostLine } from '../textMark';

/** The line to read of a refusal: never the node's own text ({@link NodeText} shows that). */
export const plainLine = (message: string): string => splitNodeText(message)?.summary ?? message;

/** The node's own text of a refusal, closed under Details; nothing when there is none. */
export function NodeText(props: { message: string }) {
  return (
    <Show when={splitNodeText(props.message)?.detail}>
      {(text) => (
        <details class="quiet-detail" data-node-text>
          <summary>{tr('uiDetails')}</summary>
          <p class="hint">{text()}</p>
        </details>
      )}
    </Show>
  );
}

/** The line to read of an error, softened (`softenError`): put inside a line's own markup, with {@link SoftDetail} after it. */
export function SoftLine(props: { text: string | HostLine | null | undefined }) {
  return <>{props.text ? softenError(props.text).summary : ''}</>;
}

/** The softened line's Details, for a line that keeps its own markup: nothing when there is none. */
export function SoftDetail(props: { message: string | HostLine | null | undefined; data?: string }) {
  return (
    <Show when={props.message ? softenError(props.message).detail : null}>
      {(text) => (
        <details class="quiet-detail" data-soft-detail={props.data ?? ''}>
          <summary>{tr('uiDetails')}</summary>
          <p class="hint">{text()}</p>
        </details>
      )}
    </Show>
  );
}

/** Calm error line; technical detail only behind a tap when present. */
export function SoftError(props: {
  message: string;
  /** Marks the block for tests / selectors (e.g. discover-error, intro-unavailable). */
  data?: string;
  class?: string;
  summary?: string;
  detailNote?: string;
  onReconnect?: () => void | Promise<void>;
}) {
  const soft = () => softenError(props.message);
  const [reconnecting, setReconnecting] = createSignal(false);
  const reconnect = async () => {
    if (reconnecting()) return;
    setReconnecting(true);
    try { await props.onReconnect?.(); }
    finally { setReconnecting(false); }
  };
  const summary = () => soft().money ? soft().summary : props.summary ?? soft().summary;
  const detail = () => soft().detail ?? (props.summary && props.summary !== props.message && !soft().money ? props.message : null);
  return (
    <div class={props.class ?? 'soft-error'} data-soft-error={props.data ?? ''}>
      <p
        class="err-note"
        role="alert"
        data-soft-summary
        data-discover-error={props.data === 'discover-error' ? soft().summary : undefined}
        data-intro-unavailable={props.data === 'intro-unavailable' ? soft().summary : undefined}
        data-fd-edit-error={props.data === 'fd-edit-error' ? soft().summary : undefined}
        data-door-error={props.data === 'door-error' ? soft().summary : undefined}
      >
        {summary()}
      </p>
      <Show when={props.onReconnect && !soft().money}>
        {/* The way forward is a real button, not a quiet link. */}
        <button type="button" class="soft" data-soft-reconnect disabled={reconnecting()} onClick={() => void reconnect()}>{reconnecting() ? tr('callReconnecting') : tr('caReconnect')}</button>
      </Show>
      <Show when={detail()}>
        {(d) => (
          <details class="quiet-detail" data-soft-detail>
            <summary>{tr('uiDetails')}</summary>
            <p class="hint">{d()}</p>
            <Show when={props.detailNote}><p class="hint">{props.detailNote}</p></Show>
          </details>
        )}
      </Show>
    </div>
  );
}

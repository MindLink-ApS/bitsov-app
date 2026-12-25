import { t as tr } from '../i18n';
import { createEffect, createSignal, For, Show } from 'solid-js';
import type { Source } from './source';
import type { UnresolvedCall } from './types';
import { closeOutcome } from './call';
import { hostPart, type HostLine } from '../textMark';
import { SoftDetail, SoftLine } from './SoftError';
import { amount as fmtAmount } from './format';
import { asActionError } from './state';

/** The host owns both repair evidence and closure; acknowledgement grants neither. */
export function CallRepairs(props: { source: Source; refreshKey: string | null; blocked: boolean; onEnded: () => void }) {
  const [rows, setRows] = createSignal<UnresolvedCall[]>([]);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [result, setResult] = createSignal<string | HostLine | null>(null);
  let generation = 0;
  const refresh = async () => {
    const current = ++generation;
    try {
      const list = await props.source.opList();
      if (current === generation) setRows(list.unresolved_calls ?? []);
    } catch { /* A failed read never dismisses an unresolved entry. */ }
  };
  createEffect(() => { props.refreshKey; void refresh(); });
  const repair = async (row: UnresolvedCall) => {
    const index = row.index_id;
    if (busy() || props.blocked) return;
    setBusy(index);
    setResult(null);
    try {
      const callId = await props.source.opRepairCallIndex(index);
      if (callId === null) {
        setResult(tr('callEndNotYet'));
      } else if (row.hangup_cap_msat == null) {
        setResult(tr('callEndPriceFound'));
      } else {
        const outcome = await props.source.opEndCall(callId, row.hangup_cap_msat)
          .then(value => closeOutcome({ ok: true, value }), error => closeOutcome({ ok: false, error: asActionError(error) }));
        setResult(outcome.status === 'closed' ? tr('callEndDone') : outcome.message);
        if (outcome.status === 'closed') await props.source.opRepairCallIndex(index);
        props.onEnded();
      }
      await refresh();
    } catch (error) { setResult(tr('callEndCouldNot', hostPart(asActionError(error).message))); }
    finally { setBusy(null); }
  };
  const title = () => rows().length > 1 ? tr('callEndMany', rows().length) : tr('callEndOne');
  return <Show when={rows().length || result()}>
    <section class="call-repairs" data-call-repairs aria-label={rows().length ? title() : undefined}>
      <Show when={rows().length}>
        <strong>{title()}</strong>
        <p class="hint">{tr('callEndWhy')}</p>
        <For each={rows()}>{row => <div class="call-actions">
          <button type="button" classList={{ primary: row.hangup_cap_msat != null, soft: row.hangup_cap_msat == null }} data-call-repair disabled={props.blocked || busy() !== null} onClick={() => void repair(row)}>
            {busy() === row.index_id ? tr('caChecking') : row.hangup_cap_msat != null ? tr('callEndUpTo', fmtAmount(row.hangup_cap_msat, 'up')) : row.acknowledged ? tr('callEndCheckAgain') : tr('callEndCheck')}
          </button>
        </div>}</For>
      </Show>
      <Show when={result()}><p class="hint" role="status" data-call-repair-result><SoftLine text={result()} /></p><SoftDetail message={result()} data="call-repair" /></Show>
      {/* The id is only for whoever helps; it is not part of the decision. */}
      <Show when={rows().length}>
        <details class="quiet-detail" data-call-repair-support>
          <summary>{tr('callEndSupport')}</summary>
          <For each={rows()}>{row => <p class="hint">{tr('callEndRecord', row.index_id.slice(0, 12))}{row.acknowledged ? tr('caAcknowledged') : ''}</p>}</For>
        </details>
      </Show>
    </section>
  </Show>;
}

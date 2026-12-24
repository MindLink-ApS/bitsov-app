import { Show } from 'solid-js';
import { t } from '../i18n';
import { markWordsSaved, type FundingGate } from './fundingGate';
import { satsWhole } from './format';

/**
 * Only a box with no record sees this (set up before the record existed): one
 * line, one note and one button, in place of any address or invoice. The
 * button is the one decision: it writes the same per-box record the setup
 * retype writes, and funding opens at once. No extra screen.
 */
export function WordsFirst(props: { nodeId: string }) {
  return (
    <div class="wallet-request" role="status" data-fund-words>
      <p>{t('fundWordsFirst')}</p>
      <p class="hint" data-fund-words-note>{t('fundWordsNote')}</p>
      <button type="button" class="primary soft" data-fund-words-saved disabled={!props.nodeId} onClick={() => markWordsSaved(props.nodeId)}>{t('fundWordsButton')}</button>
    </div>
  );
}

/** The beta cap line; at or over the cap, the refusal (and a calm note when over). */
export function CapLines(props: { gate: FundingGate }) {
  return (
    <Show when={props.gate.capSats}>
      {(cap) => (
        <>
          <p class="hint" data-fund-cap>{t('fundCapLine', satsWhole(cap()))}</p>
          <Show when={props.gate.full}>
            <Show when={props.gate.heldSats !== null} fallback={<p class="hint" role="status" data-fund-cap-unread>{t('fundCapUnread')}</p>}>
              <Show when={props.gate.openFull} fallback={<p role="status" data-fund-cap-reached>{t('fundCapReached')}</p>}>
                <p role="status" data-fund-cap-open>{t('fundCapOpen')}</p>
              </Show>
              <Show when={props.gate.heldSats! > cap()}>
                <p class="hint" data-fund-cap-over>{t('fundCapOver')}</p>
              </Show>
            </Show>
          </Show>
        </>
      )}
    </Show>
  );
}

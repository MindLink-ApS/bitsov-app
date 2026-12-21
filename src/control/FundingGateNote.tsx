import { Show } from 'solid-js';
import { t } from '../i18n';
import { capNumber, type FundingGate } from './fundingGate';

/** One plain line and one button, in place of any address or invoice. */
export function WordsFirst(props: { onWords?: () => void }) {
  return (
    <div class="wallet-request" role="status" data-fund-words>
      <p>{t('fundWordsFirst')}</p>
      <button type="button" class="primary soft" data-fund-words-go onClick={() => props.onWords?.()}>{t('fundWordsButton')}</button>
    </div>
  );
}

/** The beta cap line; at or over the cap, the refusal (and a calm note when over). */
export function CapLines(props: { gate: FundingGate }) {
  return (
    <Show when={props.gate.capSats}>
      {(cap) => (
        <>
          <p class="hint" data-fund-cap>{t('fundCapLine', capNumber(cap()))}</p>
          <Show when={props.gate.full}>
            <Show when={props.gate.heldSats !== null} fallback={<p class="hint" role="status" data-fund-cap-unread>{t('fundCapUnread')}</p>}>
              <p role="status" data-fund-cap-reached>{t('fundCapReached')}</p>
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

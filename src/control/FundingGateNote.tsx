import { Show } from 'solid-js';
import { t } from '../i18n';
import { capNumber, markWordsSaved, partnerLine, wordsElsewhere, type FundingGate } from './fundingGate';
import { mayBeRealMoney } from './testMoney';

/** Before money goes in, and beside every address: from an app at another computer than the box, the way out is at the box. */
export function WayOut() {
  return <Show when={wordsElsewhere() && mayBeRealMoney()}><p data-way-out>{t('wayOutElsewhere')}</p></Show>;
}

/**
 * In place of any address or invoice while the box names nobody it may have a channel with:
 * one line, and nothing to press. Where the box has not said, the same place says that, with
 * one button that asks it again (`onAgain`, where the page can).
 */
export function NoPartner(props: { gate: FundingGate; onAgain?: () => void }) {
  return (
    <div class="wallet-request" role="status" data-fund-no-partner={props.gate.partner}>
      <p>{partnerLine(props.gate.partner)}</p>
      <Show when={props.gate.partner === 'unread' && props.onAgain}>
        <button type="button" class="soft" data-fund-partner-again onClick={() => props.onAgain!()}>{t('obTryAgain')}</button>
      </Show>
    </div>
  );
}

/**
 * Only a box with no record sees this (set up before the record existed): one
 * line, one note and one button, in place of any address or invoice. The
 * button is the one decision: it writes the same per-box record the setup
 * retype writes, and funding opens at once. No extra screen. For a box on
 * another computer it says that this app cannot see the words.
 */
export function WordsFirst(props: { nodeId: string }) {
  return (
    <div class="wallet-request" role="status" data-fund-words>
      <p>{t('fundWordsFirst')}</p>
      <Show when={wordsElsewhere()}><p data-fund-words-elsewhere>{t('fundWordsElsewhere')}</p></Show>
      <p class="hint" data-fund-words-note>{t('fundWordsNote')}</p>
      <WayOut />
      <Show when={mayBeRealMoney()}><p class="hint" data-words-not-channels>{t('wordsNotChannels')}</p></Show>
      <button type="button" class="primary soft" data-fund-words-saved disabled={!props.nodeId} onClick={() => markWordsSaved(props.nodeId)}>{t(wordsElsewhere() ? 'fundWordsElsewhereButton' : 'fundWordsButton')}</button>
    </div>
  );
}

/** Above every address and invoice form: the way out, then the beta cap line; at or over the cap, the refusal (and a calm note when over). */
export function CapLines(props: { gate: FundingGate }) {
  return (<>
    <WayOut />
    <Show when={props.gate.capSats}>
      {(cap) => (
        <>
          <p class="hint" data-fund-cap>{t('fundCapLine', capNumber(cap()))}</p>
          <Show when={props.gate.full}>
            <Show when={props.gate.heldSats !== null} fallback={<p class="hint" role="status" data-fund-cap-unread>{t('fundCapUnread')}</p>}>
              <Show when={props.gate.openFull} fallback={<p role="status" data-fund-cap-reached>{t('fundCapReached')}</p>}>
                <p role="status" data-fund-cap-open>{t(props.gate.depositFull ? 'fundCapDeposit' : 'fundCapOpen')}</p>
              </Show>
              <Show when={props.gate.heldSats! > cap()}>
                <p class="hint" data-fund-cap-over>{t('fundCapOver')}</p>
              </Show>
            </Show>
          </Show>
        </>
      )}
    </Show>
  </>);
}

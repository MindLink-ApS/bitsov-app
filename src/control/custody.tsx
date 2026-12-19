import { t } from '../i18n';
import { Show } from 'solid-js';
import { appPlatform, type AppPlatform } from '../platform';
import type { CustodyMode } from './types';

// Where the node's seed lives, said plainly (node REMOTE-SIGNER.md §2, §6).
// The host already strengthened unverified connections to `hosted_custody`;
// this only words the mode the host passed through.

export type CustodyBadge = { label: string; tone: 'ok' | 'warn' | 'plain'; title: string; note?: string };

export function custodyBadge(mode: CustodyMode | null | undefined, platform: AppPlatform = appPlatform(), reportedMode?: CustodyMode | null): CustodyBadge | null {
  switch (mode) {
    case 'local_seed':
      return {
        label: t('extraSeedOnThisMachine'),
        tone: 'plain',
        title: t('extraYourRecoveryPhraseIsStoredUnencryptedOnThis'),
      };
    case 'encrypted_seed':
      return {
        label: t('extraEncryptedSeed'),
        tone: 'ok',
        title: t('extraYourRecoveryPhraseIsEncryptedOnThisMachine'),
      };
    case 'hosted_custody':
      // A phone never runs the box, so every paired phone gets this mode. On a
      // phone or tablet, say what is known: the keys are not on it. One line
      // stays visible without a tap (who can spend), true whether or not the
      // box is hosted; the full warning stays in the title, word for word.
      // An explicit hosted report keeps its label. Other reports never prove
      // local custody and cannot weaken the effective mode or warning tone.
      if (platform !== 'desktop') {
        return {
          label: t(reportedMode === 'hosted_custody' ? 'extraHostedCustody' : 'extraKeysOnBoxNotDevice'),
          tone: 'warn',
          title: t('extraSeedOnAnotherComputerOrServerOrThis'),
          note: t('extraWhoeverCanReachTheBoxCanSpend'),
        };
      }
      return {
        label: t('extraHostedCustody'),
        tone: 'warn',
        title: t('extraSeedOnAnotherComputerOrServerOrThis'),
      };
    case 'money_signer':
      return {
        label: t('extraMoneyOnYourDevice'),
        tone: 'warn',
        title: t('extraLightningAndOnChainKeysAndOwnerApprovals'),
      };
    case 'remote_signer':
      return {
        label: t('extraYourKeysRemoteNode'),
        tone: 'ok',
        title: t('extraMoneyKeysOwnerApprovalsAndTheIdentityRoot'),
      };
    default:
      return null;
  }
}

export function CustodyBadgeView(props: { mode: CustodyMode | null | undefined; platform?: AppPlatform; reportedMode?: CustodyMode | null }) {
  const platform = () => props.platform ?? appPlatform();
  const badge = () => custodyBadge(props.mode, platform(), props.reportedMode);
  // A phone has no hover, so a `title` is never read there: the badge opens
  // its explanation on a tap instead.
  return (
    <Show when={badge()}>
      {(b) => (
        <Show when={platform() !== 'desktop'} fallback={
          <span class={`contact-pill ${b().tone}`} data-custody={props.mode} title={b().title}>
            {b().label}
          </span>
        }>
          <details class="custody-more" data-custody-more>
            <summary class={`contact-pill ${b().tone}`} data-custody={props.mode}>{b().label}</summary>
            <p class="hint" data-custody-detail>{b().title}</p>
          </details>
          <Show when={b().note}><p class="hint custody-note" data-custody-note>{b().note}</p></Show>
        </Show>
      )}
    </Show>
  );
}

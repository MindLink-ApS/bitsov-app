import { t, type CopyKey } from '../i18n';
import { HelpLink } from '../control/HelpPage';
import { deviceWord, isMobilePlatform } from '../platform';
import type { JoinInput, JoinView } from './AddDevice';
import { BoxIllustration } from './BoxIllustration';
import { LocalNodeSwitch } from './LocalNodeSwitch';
import { mainnetBuild } from '../control/testMoney';
import { LocalNodeSetup } from './LocalNodeSetup';
import { DeviceApprovals } from './DeviceApprovals';
import { SoftError } from '../control/SoftError';
import { softenError } from '../control/userFacing';
import { createEffect, createSignal, For, Match, onMount, Show, Switch } from 'solid-js';
import { CONNECT_BOX_FIRST, firstLinkWhileConnected, normalizePairingLink, onboardingDiagnostic, pairingProblem, withoutErrorPrefix, type PairingProblem, onboardingSteps, scopeWords, SECURE_STORAGE_KEPT, type NodeStatus, type PairingView } from './pairing';
import { Portal } from 'solid-js/web';
import type { DeviceView } from '../control/types';
import type { RemoteImportView, RemotePreviewView } from '../control/source';
import { usePairingActivity } from '../pairingActivity';
import './phoneFirstRun.css';

// Claim discipline (BitSov-bitsov docs/security/pairing.md): less exposure, not solved
// local security. The short code is a tripwire, never described as what protects the
// pairing — in the sidecar deployment this app reads the node's stdout by construction.

const STATUS_TEXT = {
  todo: null,
  active: 'obNow',
  done: 'obDone',
  failed: 'obFailed',
  skipped: 'obUnavailableNode',
  blocked: 'obUnavailableHere',
} satisfies Record<string, CopyKey | null>;

export type NodeTarget = 'local' | 'network' | 'cloud';

/** Three stages the owner sees; the four host steps map onto them. */
export type Stage = 'node' | 'identity' | 'fund';
const STEP_LABEL = { node: 'obYourNode', pair: 'obPairApp', identity: 'obYourIdentity', fund: 'obAddSats' } as const;

/** A home box or an internal test node. Rendered once, either on the open screen or under Advanced. */
function ExtraTargets(props: {
  networkSelected: boolean;
  onNetwork: () => void;
  networkTitle: string;
  networkBody: string;
  hostedBy: string | null;
  showCloud: boolean;
  cloudSelected: boolean;
  onCloud: () => void;
}) {
  return <>
    <button
      type="button"
      class="node-target-card"
      classList={{ selected: props.networkSelected }}
      role="radio"
      aria-checked={props.networkSelected}
      onClick={props.onNetwork}
      data-target="network"
    >
      <div class="target-icon">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2" y="2" width="20" height="8" rx="2" />
          <rect x="2" y="14" width="20" height="8" rx="2" />
          <line x1="6" y1="6" x2="6.01" y2="6" />
          <line x1="6" y1="18" x2="6.01" y2="18" />
        </svg>
      </div>
      <div class="target-info">
        <div class="target-head">
          <strong>{props.networkTitle}</strong>
          <div class="row" style={{ width: 'auto', gap: 'var(--s-2)' }}>
            <Show when={props.hostedBy} fallback={<span class="target-badge">{t('obPairingLink')}</span>}>
              {(label) => (
                <span class="target-badge hosted-by" data-hosted-by title={t('obHostedByName', label())}>
                  {t('obHostedBy')}{' '}<bdi>{label()}</bdi>
                </span>
              )}
            </Show>
            <span class="target-radio-indicator" aria-hidden="true">✓</span>
          </div>
        </div>
        <p>{props.networkBody}</p>
      </div>
    </button>
    <Show when={props.showCloud}>
      <button
        type="button"
        class="node-target-card"
        classList={{ selected: props.cloudSelected }}
        role="radio"
        aria-checked={props.cloudSelected}
        onClick={props.onCloud}
        data-target="cloud"
      >
        <div class="target-icon">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          </svg>
        </div>
        <div class="target-info">
          <div class="target-head">
            <strong>{t('obInternalTestNode')}</strong>
            <div class="row" style={{ width: 'auto', gap: 'var(--s-2)' }}>
              <span class="target-badge">{t('obPairingLink')}</span>
              <span class="target-radio-indicator" aria-hidden="true">✓</span>
            </div>
          </div>
          <p>{t('obTestNodeWarning')}</p>
        </div>
      </button>
    </Show>
  </>;
}

function ChoiceDetails(props: { localAvailable: boolean }) {
  return <details class="node-details" data-choice-details>
    <summary>{t('obChoiceDetails')}</summary>
    <p>{t('obPaymentsNeedHome')}</p>
    <Show when={props.localAvailable}>
      <p>{t('obMacNodeHint')}</p>
    </Show>
    <p>{t('obHomeComputerHint')}</p>
  </details>;
}

export function onboardingStage(steps: { id: string; status: string }[]): Stage {
  const by = (id: string) => steps.find((s) => s.id === id)?.status;
  const settled = (st?: string) => st === 'done' || st === 'skipped';
  // A phone has no node step: only pairing gates the first stage there.
  const node = by('node');
  if ((node !== undefined && !settled(node)) || !settled(by('pair'))) return 'node';
  return by('identity') === 'done' ? 'fund' : 'identity';
}

export function Onboarding(props: {
  status: () => NodeStatus;
  pairing: () => PairingView;
  trustAck: () => boolean;
  onRetry: () => void;
  /** Fresh Mac only: the owner's explicit choice to create a node here. */
  onSetupLocal?: () => Promise<void>;
  onSetupIntent?: (intent: 'create' | 'restore' | null) => void;
  selectedTarget?: NodeTarget;
  onTargetChange?: (target: NodeTarget) => void;
  device?: () => DeviceView | null;
  joinDevice?: (input: JoinInput) => Promise<JoinView>;
  /** `asked`: the person was asked first and said yes (an app that runs no box forgets nothing without it). */
  onForgetRemote?: (asked?: boolean) => Promise<void>;
  onPreviewRemote?: (link: string) => Promise<RemotePreviewView>;
  onBusyChange?: (busy: boolean) => void;
  onImportRemote?: (link: string) => Promise<RemoteImportView>;
  onScanRemote?: () => Promise<string>;
  /** Mobile wording (Android or iOS), independent of scanner capability. */
  mobile?: boolean;
  /** A phone or tablet build (Android or iOS). Defaults to the runtime platform. */
  phone?: boolean;
  /** Touch ID approvals setup, offered once the app is paired (Settings → Node has the same). */
  onRegisterDevice?: () => Promise<unknown>;
  onCancelDevice?: () => Promise<unknown>;
  initialPairingLink?: string;
  pairingInputId?: string;
  /** Only the ticket form (Settings → Node → Pair another node). */
  formOnly?: boolean;
  /** Asked after review, before anything is saved; false leaves everything as it was. */
  confirmImport?: (view: RemotePreviewView) => Promise<boolean>;
  /** Kept as it is, but out of sight: another step has the page to itself. */
  hidden?: boolean;
  /** Where the closed "Use a different box" row goes once this app is paired: below the step that is left. Without one it ends this section. */
  changeBoxMount?: () => HTMLElement | undefined;
}) {
  // Runtime, opt-in only. This changes presentation, never node authority.
  const testNodes = (() => {
    try { return localStorage.getItem('bitsov.test-nodes') === '1'; } catch { return false; }
  })();
  const steps = () => onboardingSteps(props.status(), props.pairing(), props.trustAck(), phone());
  const stage = () => onboardingStage(steps());
  // On a phone the only target is your node (there is no "This Mac").
  const phone = () => props.phone ?? props.mobile ?? isMobilePlatform();
  const mobileBiometrics = () => props.mobile ?? isMobilePlatform();
  // A phone shows one primary action: Scan until a link is in review. Once paired, or
  // when pairing failed (its retry is the action), Scan steps back.
  const reviewWaits = () => phone() && !!props.onScanRemote && !remoteLink() && !preview();
  const scanLeads = () => reviewWaits() && !['paired', 'fallback', 'failed'].includes(props.pairing().state);
  const device = () => deviceWord() === 'iPad' ? 'iPad' : t('obPhone');
  const [internalTarget, setInternalTarget] = createSignal<NodeTarget>(
    phone() || props.pairing().remote || props.initialPairingLink !== undefined ? 'network' : 'local',
  );
  const localUnavailable = () => props.status().network_refusal === 'local_unavailable';
  // Nor is a new box here offered beside somebody's link that could not be read.
  // An app that runs no box here (the mainnet beta, or the host says so) connects only to a box elsewhere: this Mac is never offered as one.
  const runsNoBox = () => mainnetBuild() || props.status().remote_only === true;
  const noLocal = () => runsNoBox() || localUnavailable() || props.status().link_unreadable === true;
  // An app that runs no box on this computer: there is no "where", only the link to the box, and
  // no other BitSov that could show it. The first link is made at the box.
  const noBoxHere = () => !phone() && (runsNoBox() || props.status().error === CONNECT_BOX_FIRST);
  // Such an app has a saved link when it has taken one up in this run (also one it cannot read or could not use),
  // or when one was saved or removed just now. With none saved its host says only "connect to your box first".
  const linkSaved = () => props.pairing().state !== 'starting' || props.status().link_unreadable === true || remoteChoiceEdited()
    || (!!props.status().error && props.status().error !== CONNECT_BOX_FIRST);
  // This Mac is the default. A home box stays available under Advanced, so the first screen's choice is create or restore.
  // Folded only while This Mac is the choice: a home box already chosen (a pairing link, a saved box) stays in view and in one group.
  const foldHome = () => !phone() && !noLocal() && stage() === 'node' && target() === 'local';
  const target = () => noLocal() ? 'network' : props.selectedTarget ?? internalTarget();
  const setTarget = (t: NodeTarget) => {
    setInternalTarget(t);
    props.onTargetChange?.(t);
  };
  // This Mac's own setup, before there is anything to be paired with: the setup below is the step,
  // so pairing is not announced as done here. Its check code stays, folded.
  const ownSetup = () => !!props.status().local_owner && !!props.pairing().bootstrap && !props.pairing().remote;
  const isEnrolled = () => props.device?.()?.state === 'registered';
  // Paired with a box elsewhere that has its identity: one step is left, and it is not choosing a box.
  // Where the box runs, "Use this Mac instead" and the pairing link wait together behind one closed row.
  const settledRemote = () => !props.formOnly && props.pairing().remote && props.pairing().state === 'paired' && !props.pairing().bootstrap && stage() !== 'node';
  const [approvalsSkipped, setApprovalsSkipped] = createSignal(false);
  const [remoteLink, setRemoteLink] = createSignal('');
  const [previewing, setPreviewing] = createSignal(false);
  const [preview, setPreview] = createSignal<{ link: string; view: RemotePreviewView } | null>(null);
  const [importing, setImporting] = createSignal(false);
  const [scanning, setScanning] = createSignal(false);
  const [forgetting, setForgetting] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
  const [remoteRevision, setRemoteRevision] = createSignal(0);
  const [remoteChoiceEdited, setRemoteChoiceEdited] = createSignal(false);
  // The saved link was removed in this window: the connection is live until the app is quit.
  const [removedHere, setRemovedHere] = createSignal(false);
  const [importResult, setImportResult] = createSignal<RemoteImportView | null>(null);
  const [importError, setImportError] = createSignal<PairingProblem | null>(null);
  const busy = () => importing() || previewing() || scanning() || forgetting() || confirming();
  usePairingActivity(() => busy() || remoteLink().length > 0 || preview() !== null || importResult() !== null);
  createEffect(() => props.onBusyChange?.(busy()));
  const editLink = (link: string) => {
    if (busy()) return;
    setPreview(null);
    setImportResult(null);
    setRemoteLink(link);
  };
  const prefill = (link: string) => {
    setPreview(null);
    setImportResult(null);
    setRemoteLink('');
    setImportError(null);
    try { setRemoteLink(normalizePairingLink(link)); }
    catch (error) { setImportError(pairingProblem(error)); }
  };
  onMount(() => {
    if (props.initialPairingLink !== undefined) prefill(props.initialPairingLink);
  });
  // A link saved this session wins over the running node's; forgetting reverts.
  const [savedHostedBy, setSavedHostedBy] = createSignal<string | null | undefined>(undefined);
  const hostedBy = () => {
    const saved = savedHostedBy();
    return saved !== undefined ? saved : props.pairing().hosted_by ?? null;
  };

  const importRemote = async (event: Event) => {
    event.preventDefault();
    if (busy()) return;
    const reviewed = preview();
    setImportError(null);
    setImportResult(null);
    if (!reviewed || reviewed.link !== remoteLink()) {
      setPreview(null);
      setPreviewing(true);
      try {
        const link = normalizePairingLink(remoteLink());
        if (!props.onPreviewRemote) throw new Error(t('obPreviewUnavailable'));
        const view = await props.onPreviewRemote(link);
        // Keep the normalized, parsed ticket as the sole confirmation authority.
        setRemoteLink(link);
        setPreview({ link, view });
      } catch (error) {
        setRemoteLink('');
        setImportError(pairingProblem(error));
      } finally { setPreviewing(false); }
      return;
    }
    if (phone() && reviewed.view.first_run) return;
    if (props.confirmImport) {
      setConfirming(true);
      let confirmed = false;
      try { confirmed = await props.confirmImport(reviewed.view); }
      catch { confirmed = false; }
      finally { setConfirming(false); }
      // Cancel, or a link edited meanwhile, saves nothing.
      if (!confirmed || preview() !== reviewed || remoteLink() !== reviewed.link) return;
    }
    // Keep the reviewed ticket in this screen until connect succeeds. Native
    // inbox receipts are take-once, so a retry must not depend on another tap.
    setImporting(true);
    try {
      if (!props.onImportRemote) throw new Error(t('obImportUnavailable'));
      const result = await props.onImportRemote(reviewed.link);
      setRemoteLink('');
      setPreview(null);
      setRemoteRevision(n => n + 1);
      setRemoteChoiceEdited(true);
      setSavedHostedBy(result.hosted_by ?? null);
      setImportResult(result);
    } catch (error) {
      // An app that runs no box, still connected to one: the first link of another box is taken at the next start,
      // once the old connection is removed. The host's answers here name a phone, or quitting alone.
      setImportError(runsNoBox() && firstLinkWhileConnected(error)
        ? { text: t(removedHere() ? 'obQuitThenPaste' : 'obConnectedToAnother'), known: true } : pairingProblem(error));
    } finally { setImporting(false); }
  };

  const scanRemote = async () => {
    if (busy() || !props.onScanRemote) return;
    setPreview(null);
    setScanning(true);
    setRemoteLink('');
    setImportResult(null);
    setImportError(null);
    try { prefill(await props.onScanRemote()); }
    catch {
      // Native errors may contain scanner input. Never display or log them.
      setImportError({ text: t('obScanFailed'), known: true });
    } finally { setScanning(false); }
  };

  // After a refusal: scan (or paste) a new link from an owner device. The saved
  // link stays until the new one is reviewed and saved.
  const pairAgain = async () => {
    if (busy()) return;
    if (props.onScanRemote) return scanRemote();
    document.getElementById(props.pairingInputId ?? 'remote-pairing-link')?.focus();
  };

  const forgetRemote = async (asked?: boolean) => {
    if (busy()) return;
    setPreview(null);
    setRemoteLink('');
    setForgetting(true);
    try {
      await (asked ? props.onForgetRemote!(true) : props.onForgetRemote!());
      setRemoteChoiceEdited(true);
      setRemovedHere(true);
      setSavedHostedBy(undefined);
      setImportResult(null);
      setImportError(null);
    } finally { setForgetting(false); }
  };

  const targetSection = () => <>
      {/* Both node locations are first-class choices; compact once the node is up. */}
      <div class="node-target-section" classList={{ compact: stage() !== 'node' }}>
        <h2 class="node-target-title" classList={{ 'sr-only': stage() === 'node' }}>{t('obNodeLocation')}</h2>
        <div class="node-target-grid" role="radiogroup" aria-label={t('obChooseLocation')}>
          {/* Option 1: This computer (local node). A phone has no node of its own to run. */}
          <Show when={!phone() && !noLocal()}>
          <button
            type="button"
            class="node-target-card"
            classList={{ selected: target() === 'local' }}
            role="radio"
            aria-checked={target() === 'local'}
            onClick={() => setTarget('local')}
            data-target="local"
          >
            <div class="target-icon">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="3" width="20" height="14" rx="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </div>
            <div class="target-info">
              <div class="target-head">
                <strong>{t('obThisMac')}</strong>
                <div class="row" style={{ width: 'auto', gap: 'var(--s-2)' }}>
                  <span class="target-badge">{t('obKeysOnMac')}</span>
                  <span class="target-radio-indicator" aria-hidden="true">✓</span>
                </div>
              </div>
              <p data-local-awake>{t('obMacAwakeShort')}</p>
              <p class="hint" data-local-only>{t('obMacOnlyHint')}</p>
            </div>
          </button>
          </Show>

          {/* A phone's only path stays on the open screen. On a Mac the home box is under Advanced, so This Mac is not a second decision. */}
          <Show when={!foldHome()}>
            <ExtraTargets
              networkSelected={target() === 'network'}
              onNetwork={() => setTarget('network')}
              networkTitle={localUnavailable() ? t('obBetaConnectSignet') : phone() ? t('obYourNode') : t('obComputerAtHome')}
              networkBody={phone()
                ? t('obHomeNodeConnect', props.onScanRemote ? t('obScanOrPaste') : t('obPaste'), device())
                : t('obHomeComputerShort')}
              hostedBy={hostedBy()}
              showCloud={testNodes}
              cloudSelected={target() === 'cloud'}
              onCloud={() => setTarget('cloud')}
            />
          </Show>
        </div>
        <Show when={foldHome()}>
          <details class="node-details node-target-advanced" data-setup-advanced>
            <summary>{t('obSetupAdvanced')}</summary>
            <div class="node-target-grid" role="radiogroup" aria-label={t('obChooseLocation')}>
              <ExtraTargets
                networkSelected={target() === 'network'}
                onNetwork={() => setTarget('network')}
                networkTitle={t('obComputerAtHome')}
                networkBody={t('obHomeComputerShort')}
                hostedBy={hostedBy()}
                showCloud={testNodes}
                cloudSelected={target() === 'cloud'}
                onCloud={() => setTarget('cloud')}
              />
            </div>
            <ChoiceDetails localAvailable />
            <Show when={target() === 'local'}>
              <p class="hint" data-join-from-device>
                {t('obJoiningAnotherDevice')}{' '}
                <button type="button" class="link" data-join-open onClick={() => setTarget('network')}>{t('obScanPasteTicket')}</button>
              </p>
            </Show>
          </details>
        </Show>
        {/* An app that runs no box has one way only: nothing to choose between, and no phone beside it. */}
        <Show when={!foldHome() && !phone() && !noBoxHere() && stage() === 'node'}>
          <ChoiceDetails localAvailable={!noLocal()} />
        </Show>

        <p class="hint connect-line">
          {props.pairing().remote || props.status().link_unreadable ? t('obConnectsRemote') : phone() ? t('obDeviceNotConnected', device()) : t('obConnectsMac')}
          <Show when={!props.pairing().remote && target() !== 'local'}> {phone() ? t('obDeviceConnectsOnSave', device()) : t('obLinkNextStart')}</Show>
          <Show when={isEnrolled()}>
            {mobileBiometrics()
              ? t('obDeviceApproves', device())
              : t('obTouchIdContactBudget')}
          </Show>
        </p>
      </div>
  </>;
  const localSwitch = () => <>
      {/* "Use this Mac instead" means nothing on a phone. An app that runs no box has no "instead": once a link is
          saved it offers only to remove it, and asks first. Without that step a saved box that this app will not
          use, or the wrong box, could not be changed for a new box: its first link is taken only at a start with none saved. */}
      <Show when={!phone() && props.onForgetRemote && (runsNoBox() ? linkSaved() : !noLocal() && (props.pairing().remote || target() !== 'local' || remoteChoiceEdited()))}>
        <LocalNodeSwitch remoteOnly={runsNoBox()} onForget={forgetRemote} disabled={busy()} remoteRevision={remoteRevision()} />
      </Show>
  </>;
  const remoteForm = () => <>
      <Show when={target() !== 'local'}>
      <form class="panel pairing remote-form" data-remote-access onSubmit={importRemote}>
        <h2>{props.onScanRemote ? t('obScanPasteLink') : t('obPasteLink')}</h2>
        <Show when={noBoxHere()} fallback={<p class="hint">{t('obJoinFromOwner')}</p>}>
          <p class="hint" data-link-from-box>{t('obLinkFromBox')}</p>
        </Show>
        <p class="hint">{t('obAfterPowerCut')}</p>
        <Show when={props.onScanRemote}>
          <p class="hint">{t('obCameraPurpose')}</p>
          <button
            type="button"
            classList={{ primary: scanLeads(), quiet: !scanLeads() }}
            data-scan-pairing-qr
            disabled={busy()}
            onClick={() => void scanRemote()}
          >
            {scanning() ? t('obScanning') : t('obScanQr')}
          </button>
        </Show>
        <label for={props.pairingInputId ?? 'remote-pairing-link'}>{t('obPairingLink')}</label>
        <input
          id={props.pairingInputId ?? 'remote-pairing-link'}
          type="password"
          autocomplete="off"
          autocapitalize="none"
          autocorrect="off"
          spellcheck={false}
          disabled={busy()}
          value={remoteLink()}
          onInput={(event) => editLink(event.currentTarget.value)}
          placeholder="bitsov://pair/…"
        />
        <Show when={preview()}>{review => (
          <div class="panel" data-pairing-preview role="status">
            <Show when={phone() && review().view.first_run} fallback={<>
            <p>{t('obPairEndpoint')}{' '}<bdi>{review().view.endpoint}</bdi></p>
            <p>{t('obNodeFingerprint')}{' '}<bdi>{review().view.node_id_fingerprint}</bdi></p>
            <Show when={review().view.hosted_by}>{label => <p>{t('obHostedBy')}{' '}<bdi>{label()}</bdi></p>}</Show>
            <p>{t('obCompareDetails')}</p>
            </>}>
              <p role="status">{t('obFirstRunDevice', device())}</p>
            </Show>
          </div>
        )}</Show>
        <div class="form-actions">
          <Show when={!(phone() && preview()?.view.first_run)}>
          <button type="submit" classList={{ primary: !reviewWaits(), quiet: reviewWaits() }} disabled={busy()}>
            {importing() ? t('obSaving') : previewing() ? t('obCheckingTicket') : preview() ? t('obUseRemote') : t('obReviewTicket')}
          </button>
          </Show>
          <Show when={remoteLink() || preview() || importResult()}>
            <button type="button" class="quiet" data-cancel-pairing-review disabled={busy()} onClick={() => editLink('')}>{t('obCloseReview')}</button>
          </Show>
        </div>
        {/* An app that runs no box connects at once, or says after the link is taken that it must be opened again. */}
        <Show when={!noBoxHere()}><p class="hint">{phone() ? t('obLinkSavedConnect', device()) : t('obLinkStored')}</p></Show>
        <Show when={importResult()}>
          {(result) => (
            <p class="ok-note" data-import-result>
              {t('obRemoteNode')}{' '}{result().endpoint}
              <Show when={result().hosted_by}>
                {(label) => <> {t('obHostedByParenthesis')}{' '}<bdi data-hosted-by>{label()}</bdi>)</>}
              </Show>
              {' '}{t('obSavedFingerprint')}{' '}{result().node_id_fingerprint}. {result().restart_required ? t('obRestartConnect') : t('obConnectingNode')}
            </p>
          )}
        </Show>
        <Show when={importError()}>
          {(problem) => (
            <Show when={!problem().known} fallback={
              // The app's own format check: its message is the next step, shown as written.
              <div class="soft-error" data-soft-error="pairing-format">
                <p class="err-note" role="alert" data-soft-summary>{problem().text}</p>
              </div>
            }>
              <PairingSoftError message={onboardingDiagnostic(problem().text, t('obPairingLinkHelp'))} />
            </Show>
          )}
        </Show>
      </form>
      </Show>
  </>;
  // A pairing link in hand (opened, pasted, under review or refused) is never left inside a closed row.
  const [changeOpen, setChangeOpen] = createSignal(false);
  const linkInHand = () => remoteLink().length > 0 || preview() !== null || importResult() !== null || importError() !== null;
  const changeBox = () => (
    <details class="sheet-row change-box" data-change-box hidden={props.hidden} open={changeOpen() || linkInHand()} onToggle={(event) => setChangeOpen(event.currentTarget.open)}>
      <summary>{t('obUseDifferentNode')}</summary>
      <div class="onboarding change-box-body">{targetSection()}{localSwitch()}{remoteForm()}</div>
    </details>
  );

  return (
    <section class="onboarding" hidden={props.hidden} aria-label={props.formOnly ? t('obPairAnother') : t('obFirstRun')} data-stage={stage()}>
      <Show when={!props.formOnly}>
      <ol class="steps stepper" aria-label={t('obSetupProgress')}>
        <For each={steps()}>
          {(step) => (
            <li class={`step ${step.status}`} classList={{ joined: step.id === 'pair' && !phone() }} data-step={step.id} data-status={step.status}>
              <span class="pip" aria-hidden="true" />
              {/* Node and pair read as one stage: two pips, one label after both. */}
              <span class="step-label" classList={{ 'sr-only': step.id === 'node' }}>
                <Show when={step.id === 'pair'}><span class="sr-only">{t(STEP_LABEL.pair)}: </span></Show>
                {t(step.id === 'pair' ? STEP_LABEL.node : step.id === 'node' ? 'obStartNode' : STEP_LABEL[step.id])}
                <Show when={step.id === 'fund'}><span class="step-optional"> {t('obOptional')}</span></Show>
              </span>
              <Show when={STATUS_TEXT[step.status]}>
                {/* Progress pips say now/done; waiting and failure are said in words. */}
                <span class="step-status" classList={{ 'sr-only': !['failed', 'blocked', 'skipped'].includes(step.status) }}>{t(STATUS_TEXT[step.status]!)}</span>
              </Show>
            </li>
          )}
        </For>
      </ol>

      <Show
        when={stage() === 'node'}
        fallback={
          <header class="ob-head" data-ob-head="trust">
            {/* Named like its step: the stepper above says "Your identity". */}
            <h1>{(phone() && !props.pairing().bootstrap) || settledRemote() ? t('obPhoneAlmostDone') : t('obYourIdentity')}</h1>
            <Show
              when={!props.pairing().bootstrap}
              fallback={<Show when={props.status().local_owner && !props.pairing().remote} fallback={<p class="lede">{t('obNoIdentity')}{' '}{props.pairing().remote ? t('obRestoreAtNode') : t('obRestoreOnMac')} {t('obCreateNotAvailable')}</p>}><p class="lede">{props.status().owner_no_touch_id ? t('obCreateIdentityBelowNoTouchId') : t('obCreateIdentityBelow')}</p></Show>}
            >
              <p class="lede">{phone() ? t('obPhoneTrustLede') : settledRemote() ? t('obTrustLede') : t(props.pairing().remote ? 'obReadTrustElsewhere' : 'obReadTrust')}</p>
            </Show>
          </header>
        }
      >
        <header class="ob-head" data-ob-head="node">
          <Show when={target() !== 'local'}><BoxIllustration /></Show>
          <h1>{phone() ? t('obConnectDevice', device()) : noBoxHere() ? t('obConnectBoxTitle') : props.status().local_setup_needed && target() === 'local' ? t('obSetUpMacTitle') : t('obWhereNode')}</h1>
          <p class="lede">{phone()
            ? t('obDevicePayments', device())
            : noBoxHere() ? t('obConnectBoxLede') : t('obPaymentsShort')}</p>
        </header>
      </Show>

      <Show when={!settledRemote()}>{targetSection()}{localSwitch()}</Show>

      <Show when={!phone() && !noLocal() && props.onSetupLocal && props.status().local_setup_needed && !props.pairing().remote && target() === 'local'}>
        <LocalNodeSetup onConfirm={props.onSetupLocal!} onIntent={props.onSetupIntent} />
      </Show>

      <Switch>
        <Match when={props.pairing().state === 'pending'}>
          <div class="panel pairing" data-pairing="pending">
            <div class="touchid-hero">
              <div class="touchid-badge-pulse">
                <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 12c0-3 2.5-5 5-5" />
                  <path d="M12 12c0 3-2.5 5-5 5" />
                  <path d="M7 12c0-2.8 2.2-5 5-5s5 2.2 5 5-2.2 5-5 5" />
                  <path d="M12 2a10 10 0 0 0-10 10c0 4.4 2.9 8.2 7 9.5" />
                  <path d="M21.2 15c.5-1 .8-2 .8-3a10 10 0 0 0-10-10" />
                </svg>
              </div>
              <div>
                <h2>{props.pairing().remote ? t('obConnectingNode') : t('obPairingNode')}</h2>
                <p>{t('obEstablishingPairing')}</p>
                <Show when={isEnrolled()}>
                  <p class="hint">
                    {mobileBiometrics()
                      ? t('obBiometricsAlreadySetup', device())
                      : t('obTouchIdAlreadySetup')}
                  </p>
                </Show>
              </div>
            </div>
            <Show when={!props.pairing().remote} fallback={<p class="hint">{t('obWaitingEncrypted')}</p>}>
              <details class="pairing-details" data-pairing-how>
                <summary>{t('obPairingDetails')}</summary>
                <p class="hint">{t('obFileChallenge')}</p>
              </details>
            </Show>
          </div>
        </Match>

        <Match when={props.pairing().state === 'paired'}>
          <div class="panel pairing" data-pairing="paired">
            <Show when={!ownSetup()}>
            <div class="touchid-hero paired">
              <Show when={props.pairing().remote} fallback={
                <div class="touchid-badge ok">
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 12c0-3 2.5-5 5-5" />
                    <path d="M12 12c0 3-2.5 5-5 5" />
                    <path d="M7 12c0-2.8 2.2-5 5-5s5 2.2 5 5-2.2 5-5 5" />
                    <path d="M12 2a10 10 0 0 0-10 10c0 4.4 2.9 8.2 7 9.5" />
                    <path d="M21.2 15c.5-1 .8-2 .8-3a10 10 0 0 0-10-10" />
                  </svg>
                  <span class="touchid-check">✓</span>
                </div>
              }><BoxIllustration paired /></Show>
              <div class="touchid-text">
                <h2>{props.pairing().remote ? t('obPairedBox') : t('obAppIsPaired')}</h2>
                <Show
                  when={isEnrolled()}
                  fallback={<span class="touchid-status-pill" data-device-badge="none">{props.status().local_owner && !props.pairing().bootstrap ? t('obOwnerNotEnrolled') : t('obAppPaired')}</span>}
                >
                  <span class="touchid-status-pill" data-device-badge="registered">
                    {mobileBiometrics()
                      ? t('obBiometricsEnabled')
                      : t('obTouchIdEnrolled')}
                  </span>
                </Show>
                <p class="hint" style={{ margin: '4px 0 0' }} data-pairing-plain>
                  {props.pairing().remote ? t('obEncryptedBox') : t('obOnlyMacNode')}
                </p>
              </div>
            </div>

            {/* What this app may do stays in view (not behind the details). A phone keeps it in the details. */}
            <p class="pairing-access" hidden={phone()}>
              {t('obAccess')}{' '}<strong>{scopeWords(props.pairing().scopes)}</strong>
            </p>
            </Show>

            <Show when={props.pairing().bootstrap && !ownSetup()}>
              <p class="hint" data-identity-free>
                {t('obFreshIdentity')}{' '}{props.pairing().remote ? t('obSetupBoxBelow') : t('obCanRestoreMac')} {t('obNothingCreated')}</p>
            </Show>

            {/* Progressive disclosure: technical codes & tripwires kept under summary */}
            <details class="pairing-details">
              <summary>{t('obPairingDetails')}</summary>
              <div class="pairing-details-body">
                <Show
                  when={props.pairing().remote}
                  fallback={
                    <Show
                      when={isEnrolled()}
                      fallback={<p class="hint" style={{ margin: '4px 0 0' }}>{t('obLoopbackFile')}</p>}
                    >
                      <p class="hint" style={{ margin: '4px 0 0' }}>
                        {t('obLoopbackTouchId')}</p>
                    </Show>
                  }
                >
                  <p class="hint" style={{ margin: '4px 0 0' }}>
                    {t('obPinnedConnection')}</p>
                </Show>
                <Show when={props.pairing().short_code}>
                  <p class="short-code" data-short-code>
                    {t('obPairingCode')}{' '}<code>{props.pairing().short_code}</code>
                    <Show
                      when={props.pairing().code_from_node}
                      fallback={<span> {t('obCodeDerived')}</span>}
                    >
                      <span> {t('obCodeMatches')}</span>
                    </Show>
                  </p>
                  <p class="hint">
                    {t('obCodeTripwire')}</p>
                </Show>
                <p class="hint">
                  {t('obPackagedAppLimits')}<HelpLink /></p>
                <p class="hint">{t('obLocalSecurityLimit')}</p>
              </div>
            </details>
          </div>
        </Match>

        {/* No Secure Enclave on this Mac: permanent, so there is no Try again. */}
        <Match when={props.pairing().state !== 'paired' && props.status().connection_error?.kind === 'secure_storage_unavailable'}>
          <div class="panel pairing error" data-pairing="secure-storage-unavailable">
            <h2>{t('obPairingFailedTitle')}</h2>
            <p class="err-note" role="alert">{t('pairing.secureStorageUnavailable')}</p>
            <Show when={props.status().connection_error?.detail === SECURE_STORAGE_KEPT}>
              <p class="hint">{t('pairing.secureStorageKept')}</p>
            </Show>
          </div>
        </Match>

        {/* A definitive refusal: one way forward, and no Try again that cannot help. */}
        <Match when={props.pairing().state === 'failed' && props.pairing().refused}>
          <div class="panel pairing error" data-pairing="refused">
            <h2>{t('obRefusedTitle')}</h2>
            <p class="err-note" role="alert" data-refused-summary>{t('obRefusedLine')}</p>
            <p class="hint">{runsNoBox() ? t('obRefusedHowBox') : props.onScanRemote ? t('obRefusedHow') : t('obRefusedHowPaste')}</p>
            <button type="button" class="primary" data-pair-again disabled={busy()} onClick={() => void pairAgain()}>
              {scanning() ? t('obScanning') : props.onScanRemote ? t('obScanNewQr') : t('obPasteNewLink')}
            </button>
            <Show when={props.pairing().reason}>{reason => (
              <details class="quiet-detail" data-soft-detail>
                <summary>{t('uiDetails')}</summary>
                <p class="hint">{onboardingDiagnostic(reason(), t('obPairingLinkHelp'))}<HelpLink /></p>
              </details>
            )}</Show>
          </div>
        </Match>

        <Match when={props.pairing().state === 'failed'}>
          <div class="panel pairing error" data-pairing="failed">
            <h2>{t('obPairingFailedTitle')}</h2>
            <SoftError message={onboardingDiagnostic(props.pairing().reason ?? t('obPairingFailed'), t('obPairingLinkHelp'))} summary={t('obCouldNotPair')} detailNote={noBoxHere() ? undefined : t('obNoFallback')} onReconnect={props.onRetry} />
            <p class="hint" data-help-after-error><HelpLink /></p>
          </div>
        </Match>

        <Match when={props.pairing().state === 'fallback'}>
          <div class="panel pairing" data-pairing="fallback">
            <h2>{t('obPairingUnavailable')}</h2>
            <p data-older-box>{t('obOlderBoxShort')}</p>
            <details class="pairing-details">
              <summary>{t('obPairingDetails')}</summary>
              <p class="hint">{t('obOlderNode')}</p>
            </details>
          </div>
        </Match>
      </Switch>

      <Show when={approvalsSkipped() && props.pairing().state === 'paired' && !isEnrolled()}>
        <p class="hint" data-device-approvals-deferred>
          {t('approvalSetupReason')}{' '}
          <button type="button" class="link" data-device-approvals-later onClick={() => setApprovalsSkipped(false)}>
            {t(mobileBiometrics() ? 'obSetupBiometrics' : 'obSetupTouchId')}
          </button>
        </p>
      </Show>
      {/* Touch ID approvals belong to setup, right after pairing (they used to live only in + New). */}
      {/* A phone sets up approvals later, in Settings; its first run ends at the trust step. */}
      <Show when={!phone() && props.onRegisterDevice && props.onCancelDevice && props.pairing().state === 'paired' && stage() !== 'node' && !approvalsSkipped()}>
        <DeviceApprovals
          device={props.device?.() ?? null}
          joinDevice={props.joinDevice}
          remote={props.pairing().remote}
          mobile={mobileBiometrics()}
          onRegister={props.onRegisterDevice!}
          onCancel={props.onCancelDevice!}
          onSkip={() => setApprovalsSkipped(true)}
        />
      </Show>
      </Show>

      <Show when={!settledRemote()} fallback={
        <Show when={props.changeBoxMount?.()} fallback={changeBox()}>{(mount) => <Portal mount={mount()}>{changeBox()}</Portal>}</Show>
      }>{remoteForm()}</Show>
    </section>
  );
}

/**
 * An unexpected pairing failure: the summary is chosen from the full text, as
 * before, and Details shows the reason without a leading "Error:".
 */
function PairingSoftError(props: { message: string }) {
  const soft = () => softenError(props.message);
  return <SoftError message={withoutErrorPrefix(props.message)} summary={soft().detail !== null ? soft().summary : undefined} />;
}

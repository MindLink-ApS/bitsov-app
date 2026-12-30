import { mainnetBuild, setMainnetBuild, TestMoneyMark } from './control/testMoney';
import { t } from './i18n';
import { hostText } from './control/hostCopy';
import { invoke } from '@tauri-apps/api/core';
import { PhoneTrust } from './onboarding/PhoneTrust';
import { PhoneOnboarding } from './onboarding/PhoneOnboarding';
import { MainnetBetaNote, RegtestTestBuildNote } from './onboarding/RegtestTestBuildNote';
import { appPlatform, deviceWord, isMobilePlatform } from './platform';
import { pollWatchBatch, statusWatchSamples, watchPoller, type WatchSamples, type WatchUpdates } from './control/watches';
import type { AssistantId } from './control/assistants';
import { createChatDrafts } from './control/chatDrafts';
import { aDayOrMore, askedInVain, boxLastAnswered, boxLockedSince, boxSilentSince, noteBoxAnswered, noteBoxLocked, noteBoxUnlocked } from './control/boxWatch';
import { macSaysOffline } from './control/macOnline';
import { LockedNode, RememberUnlock } from './onboarding/LockedNode';
import { unlockRemembered } from './onboarding/unlockMemory';
import { RemoteOwnerCeremony } from './onboarding/RemoteOwnerCeremony';
import { SetupWaiting } from './onboarding/SetupWait';
import { ScreenSeen } from './onboarding/wordsCover';
import { LocalOwnerCeremony } from './onboarding/LocalOwnerCeremony';
import { LocalTrustDisclosure } from './onboarding/LocalTrustDisclosure';
import { InitializationRepair } from './onboarding/InitializationRepair';
import { restoreFailureKind } from './onboarding/restoreFailure';
import { OfflineNode } from './control/OfflineNode';
import { StoredChats } from './control/PhoneChats';
import { savedPeople } from './control/petnames';
import { followHelpBox } from './control/helpFacts';
import { boxOffline, boxPage, boxRefused, boxRepairing } from './control/boxPage';
import { HelpLink, HelpStatusLine } from './control/HelpPage';
import { SoftError } from './control/SoftError';
import { DelayedSpinner } from './control/DelayedSpinner';
import { isMoneyNotReady } from './control/readiness';
import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, Match, Show, Switch, untrack, type ParentProps } from 'solid-js';
import { qrSvg } from './qr';
import { Onboarding, type NodeTarget } from './onboarding/Onboarding';
import { BoxStarting, START_SLOW_MS } from './onboarding/BoxStarting';
import { QuitButton } from './control/QuitButton';
import { CONNECT_BOX_FIRST, FIRST_RUN_PHONE_MESSAGE, INITIAL_PAIRING, type NodeStatus, type PairingView } from './onboarding/pairing';
import { amount as fmtAmount } from './control/format';
import { ControlCenter } from './control/Shell';
import { markLocalSetupCompleted } from './control/setupSession';
import { capNumber, fundingRefusal, hubRemembered, markWordsSaved, stoppedHere, type FundingGate } from './control/fundingGate';
import { CapLines, NoPartner, WordsFirst } from './control/FundingGateNote';
import { asActionError, INITIAL_PILL_STATUS, pillStatusAfter, type PillStatus } from './control/state';
import { hostSource, inHost, sampleRequest, type SampleStart, type Source } from './control/source';
import { sampleSource } from './control/sample';
import type { DeviceView, FundingAddress, FundState } from './control/types';
import { cancelPairingScan, mobileQrScannerAvailable, scanPairingLink } from './pairingScanner';
import { cameraQrScannerAvailable, scanPairingLinkWithCamera } from './cameraQrScanner';
import { PairingActivityProvider, usePairingActivity, usePairingBlocked } from './pairingActivity';
import { pairingLinkInboxAvailable, watchPairingLinks } from './pairingDeepLink';

// The control center. First run (Start node → Pair this app → Create/restore
// identity → Fund) is the shell's first state, shown in the centre track until
// the node is ready and the Gate G6 disclosure is accepted; then the rail,
// tracks and the Node/Wallet panel open. The Rust host bundles + supervises the
// node, pairs with it (or, on a node without pairing routes, mints via
// /auth/local), and exposes every node call as a Tauri command. This renderer
// only reflects that state: it never talks to the node directly, never touches a
// non-loopback host (Gate G2), and never holds a JWT or private key. The gated
// LocalOwnerCeremony displays a new phrase once. Restore accepts a recovery
// phrase as a write-only input: masked on entry, passed
// straight to the host, and cleared the moment it is submitted.

const DEFAULT_FUNDING_SATS = 50_000;
// The Wallet panel shows the node balance; this block is deposit-only.
const short = (id: string) => (id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-8)}` : id);

/** How often the host is asked for its status and pairing. */
const POLL_MS = 1500;

export default function App() {
  return <PairingActivityProvider><AppScreen /></PairingActivityProvider>;
}

function AppScreen() {
  // Dev mode: sample data with no node (a plain browser tab, or `?sample`).
  const sample = sampleRequest(window.location.search, inHost(), import.meta.env.DEV);
  const canScanPairingQr = mobileQrScannerAvailable();
  // Android or iOS: the first run has no "This Mac".
  const platform = appPlatform();
  const onPhone = isMobilePlatform(platform);
  // A desktop (macOS) webview scans with the camera; jsQR loads only on Scan.
  const desktopScan = !canScanPairingQr && cameraQrScannerAvailable();
  const [pairingRequest, setPairingRequest] = createSignal<{ link: string } | null>(null);
  const [queuedPairing, setQueuedPairing] = createSignal<{ link: string } | null>(null);
  const [pairingBusy, setPairingBusy] = createSignal(false);
  const activityBlocked = usePairingBlocked();
  const pairingBlocked = () => pairingRequest() !== null || activityBlocked();
  // Typed and unsent text, in memory only, above the shell: a locked box in between loses none.
  const drafts = createChatDrafts();
  const closePairing = () => { if (!pairingBusy()) setPairingRequest(null); };
  const reviewPairing = () => {
    if (pairingBlocked()) return;
    const queued = queuedPairing();
    if (!queued) return;
    setPairingRequest(queued);
    setQueuedPairing(null);
  };
  let stopPairingLinks: (() => void) | undefined;
  onMount(() => {
    // Android intents and iOS opened URLs share one review-only queue.
    if (pairingLinkInboxAvailable()) stopPairingLinks = watchPairingLinks(link => setQueuedPairing({ link }));
  });
  onCleanup(() => stopPairingLinks?.());
  // `?sample&organism=v2` shows the organism view against a node with N1/N2.
  const organism = new URLSearchParams(window.location.search).get('organism') === 'v2' ? 'v2' : 'v1';
  const noPeers = new URLSearchParams(window.location.search).get('peers') === '0';
  // `?sample&peers=12`: a long contact list (scripts/ui-layout checks the meeting planner with it).
  const peerCount = Number(new URLSearchParams(window.location.search).get('peers')) || undefined;
  const rooms = new URLSearchParams(window.location.search).get('rooms') === '1';
  const [source, setSource] = createSignal<Source>(sample ? sampleSource({ organism, noPeers, peerCount, rooms }) : hostSource);
  const [status, setStatus] = createSignal<NodeStatus>({ ready: false, node_id: null, error: null });
  const [pairing, setPairing] = createSignal<PairingView>(INITIAL_PAIRING);
  // Every poll sets a new status and a new pairing object, changed or not. An effect reads only
  // facts from here, each of which moves when it changes: one that read the whole object ran
  // every 1.5 s and undid what a person had just chosen (tests/keepsThroughPolls.ts).
  const statusReady = createMemo(() => status().ready);
  const statusNodeId = createMemo(() => status().node_id);
  const pairingState = createMemo(() => pairing().state);
  const pairingBootstrap = createMemo(() => pairing().bootstrap);
  const remote = createMemo(() => pairing().remote);
  const networkRefused = createMemo(() => boxRefused(status()));
  const repairing = createMemo(() => boxRepairing(status()));
  // Whether somebody has a box behind this app, as the host has said it. A read that failed, or
  // one from before the host looked, says nothing; a yes stays for this run.
  const [returning, setReturning] = createSignal<boolean | null>(null);
  // The last status the host did answer: what is known of the box when a read fails.
  const [lastRead, setLastRead] = createSignal<NodeStatus | null>(null);
  const linkUnreadable = createMemo(() => lastRead()?.link_unreadable === true);
  // What the rail pill shows: the status poll, with one missed read debounced (display only).
  const [pillStatus, setPillStatus] = createSignal<PillStatus>(INITIAL_PILL_STATUS);
  const notePillStatus = (read: NodeStatus) =>
    setPillStatus(prev => pillStatusAfter(prev, read, pairing().refused === true, Date.now()));
  // Gate G6: the funds UI stays behind an explicit trust disclosure.
  const [sessionTrust, setSessionTrust] = createSignal<string | null>(null);
  const trustKey = createMemo(() => status().node_id ? `bitsov.trust.v1.${pairing().remote ? 'remote' : 'local'}.${status().node_id!.toLowerCase()}` : null);
  const trustAck = createMemo(() => {
    if (source().mode === 'sample') return sessionTrust() === 'sample' || sample === 'shell';
    if (pairing().state === 'failed' || pairing().bootstrap) return false;
    const key = trustKey();
    // A transient missing identity does not close a warm shell. A different
    // identity or connection mode is a new trust boundary.
    if (sessionTrust()) return !key || sessionTrust() === key;
    if (!status().ready || !['paired', 'fallback'].includes(pairing().state) || !key) return false;
    return pairing().trust_acknowledged_node_id?.toLowerCase() === status().node_id?.toLowerCase();
  });
  const acceptTrust = async () => {
    const key = source().mode === 'sample' ? 'sample' : trustKey();
    if (!key) return;
    if (key !== 'sample') {
      const accepted = await source().trustAcknowledge(status().node_id!, pairing().remote, false);
      if (!accepted) throw new Error(t('obTrustSaveFailed'));
      // An IPC response for the previous node must never accept its replacement.
      if (trustKey() !== key) return;
    }
    setSessionTrust(key);
  };
  // Session-only: lower-cased node id from local owner setup when confirming with the G6 disclosure shown.
  const [trustReadInSetup, setTrustReadInSetup] = createSignal<string | null>(null);
  const rememberTrustInSetup = (nodeId: string) => {
    const id = nodeId.trim().toLowerCase();
    if (!onPhone && source().mode === 'node' && id) setTrustReadInSetup(id);
  };
  const [restoring, setRestoring] = createSignal(false);
  const [setupIntent, setSetupIntent] = createSignal<'create' | 'restore' | null>(null);
  // Display only. The Mac setup has the page to itself while it shows the recovery phrase, checks
  // it or waits; and while the host still restarts the box, after a status poll took its screen away.
  const [setupWhole, setSetupWhole] = createSignal(false);
  const [setupRestarting, setSetupRestarting] = createSignal(false);
  /** When that wait began, so its words change at the same times on both pages. */
  let setupSince = 0;
  const waitingAfterSetup = () => setupRestarting() && !showIdentityGate() && !status().error && !networkRefused();
  createEffect(() => { if (setupRestarting() && statusReady() && !pairingBootstrap()) setSetupRestarting(false); });
  // Lifted so IdentityGate can stay mounted when ready is false (restart_node
  // clears ready). Restore retry/error must not be gated on ready: IdentityGate
  // must still show restore errors if ready is false.
  const [restoreError, setRestoreError] = createSignal<string | null>(null);
  // A ready node can arrive before its pairing reply. Startup snapshots do not
  // establish the final mode, so wait for authentication before offering trust.
  const showIdentityGate = () => !networkRefused() && (
    ((status().ready || pairing().bootstrap === 'bootstrap') && (pairing().state === 'paired' || pairing().state === 'fallback')) ||
    restoring() || restoreError() !== null);
  createEffect(() => {
    if (source().mode === 'node' && trustAck() && trustKey()) setSessionTrust(trustKey());
  });
  // Stored at the confirm press so a poll settling before the finalize reply unmounts the ceremony cannot drop it;
  // only a finalized, verified identity reaches a settled non-bootstrap status with that exact node id.
  createEffect(() => {
    const expected = trustReadInSetup();
    if (!expected) return;
    if (onPhone || source().mode !== 'node' || remote() || trustAck()) {
      setTrustReadInSetup(null);
      return;
    }
    if (pairingBootstrap() || !statusReady() || !statusNodeId() ||
        !['paired', 'fallback'].includes(pairingState()) || networkRefused()) return;
    // Clear first so a mismatch never retries and a failed save never loops;
    // IdentityGate remains as fallback.
    setTrustReadInSetup(null);
    if (statusNodeId()?.toLowerCase() !== expected) return;
    void untrack(() => acceptTrust()).catch(() => {});
  });
  let migratingTrust = false;
  let migrationBoundary: string | null = null;
  const [migrationRound, setMigrationRound] = createSignal(0);
  createEffect(() => {
    migrationRound();
    const key = trustKey();
    if (source().mode !== 'node' || sessionTrust() || !statusReady() ||
        !['paired', 'fallback'].includes(pairingState()) || pairingBootstrap() || !key) return;
    // Only the first authenticated boundary may import a legacy flag this run.
    migrationBoundary ??= key;
    if (migrationBoundary !== key || migratingTrust) return;
    try { if (localStorage.getItem(key) !== 'accepted') return; }
    catch { return; }
    migratingTrust = true;
    void source().trustAcknowledge(statusNodeId()!, remote(), true).then(accepted => {
      try { localStorage.removeItem(key); } catch { /* the host also makes migration idempotent */ }
      if (accepted && trustKey() === key) setSessionTrust(key);
    }).catch(() => {
      // Keep the legacy flag for a later retry; failed persistence is not consent.
      setTimeout(() => { if (alive) setMigrationRound(n => n + 1); }, POLL_MS);
    }).finally(() => { migratingTrust = false; });
  });
  // Readiness describes this connection attempt. Opening the shell records that
  // setup completed for this trust boundary; a cooldown is not a new first run.
  const shellOpen = createMemo<boolean>((wasOpen) => {
    if (!trustAck()) return false;
    return status().ready || wasOpen;
  }, false);
  const live = () => shellOpen() && !status().locked && status().ready && !status().retry_after_secs;
  // A phone (Android or iOS) has no node of its own: its first run is "connect to your node".
  const [selectedTarget, setSelectedTarget] = createSignal<NodeTarget>(
    onPhone ? 'network' : 'local',
  );
  createEffect(() => setSelectedTarget(remote() || onPhone || linkUnreadable() ? 'network' : 'local'));
  // Decide from the first persisted pairing snapshot, never from the temporary
  // empty startup state. Keep this choice through connect and owner approval.
  const [phoneSetup, setPhoneSetup] = createSignal<boolean | null>(null);
  const [phoneDone, setPhoneDone] = createSignal(false);
  const phoneTrustFlow = () => onPhone && phoneDone() && !trustAck();
  const phoneFlow = () => onPhone && source().mode === 'node' && phoneSetup() === true && !phoneDone() && !trustAck();
  // The phone's route is still unknown and the host already reports an error:
  // secure setup could not finish at launch. Say so, with the owner's retry,
  // instead of the empty page every phone screen leaves while the route is unknown.
  const setupHeld = () => onPhone && phoneSetup() === null && !!status().error;
  const [setupRetrying, setSetupRetrying] = createSignal(false);
  const [device, setDevice] = createSignal<DeviceView | null>(null);
  // The node accepted a typed password; the host holds it for one yes/no.
  const [rememberOffer, setRememberOffer] = createSignal(false);
  const [rememberChoosing, setRememberChoosing] = createSignal(false);
  const [rememberSaved, setRememberSaved] = createSignal(false);
  // The question waits for the page it is about: over a box that is still locked or still
  // opening it read as the answer to an unlock that had not finished. The host keeps the offer meanwhile.
  const showRemember = () => (rememberOffer() && !status().locked) || rememberChoosing() || rememberSaved();
  // Once pairing has an outcome, the start spinner no longer describes the state.
  usePairingActivity(() => showRemember() || restoring() || repairing());
  const starting = () => pairing().state === 'starting' || pairing().state === 'pending';
  // An app that runs no box, with no link saved yet: the first screen after install. Nothing was
  // tried, so nothing failed and nothing is starting: the page asks for the link.
  const connectFirst = createMemo(() => status().error === CONNECT_BOX_FIRST);

  let readWatchSamples: (() => WatchSamples) | null = null;
  const watchRevisions: Partial<Record<AssistantId, string>> = {};
  const [watchUpdates, setWatchUpdates] = createSignal<WatchUpdates>({});
  const [watchError, setWatchError] = createSignal<string | null>(null);
  const watchesAllowed = () => {
    if (shellOpen()) return true;
    // An accepted node may start locked/offline. Preserve the first-run trust
    // gate without requiring a fresh ready state to observe its status.
    if (pairing().bootstrap || !['paired', 'fallback'].includes(pairing().state)) return false;
    const key = trustKey();
    try { return key !== null && localStorage.getItem(key) === 'accepted'; }
    catch { return false; }
  };
  const watches = watchPoller(samples => pollWatchBatch(source(), samples, watchRevisions), result => {
    setWatchUpdates(old => ({ ...old, ...result.updates }));
    setWatchError(result.failed ? t('obWatchSaveFailed') : null);
  });
  onCleanup(watches.close);
  const [lastSeen, setLastSeen] = createSignal<{ nodeId: string; at: number } | null>(null);
  // The box this app is paired with, also while it does not answer or is locked.
  const pairedBox = () => status().node_id ?? status().paired_box ?? null;
  // When the box itself last answered, as the host saw it and this device wrote it down (boxWatch.ts).
  const boxAnswered = () => boxLastAnswered(pairedBox());
  // For "Last seen": that answer where there is one, else this run's own sight of the box as ready.
  const lastAnswered = () => {
    const answered = boxAnswered();
    if (answered !== null) return answered;
    const seen = lastSeen();
    return seen && (!status().node_id || status().node_id === seen.nodeId) ? seen.at : null;
  };
  const offline = () => boxOffline(status());
  // How long this run has itself asked the box in vain without a break (boxWatch.ts); null while it answers or is locked.
  const [askedInVainMs, setAskedInVainMs] = createSignal<number | null>(null);
  let askedAt = Date.now();
  const noteAsked = (read: NodeStatus) => {
    const now = Date.now();
    const sinceLastRead = now - askedAt;
    askedAt = now;
    setAskedInVainMs(prev => askedInVain(prev, boxOffline(read), macSaysOffline(), sinceLastRead));
  };
  // Help says what these pages say: it reads this one answer, never a copy of the status.
  const boxNow = createMemo(() => boxPage({ status: status(), lastRead: lastRead(), held: setupHeld(), remote: pairing().remote }));
  // The host's positive fact that the box connected now is the one this app started itself:
  // `local_owner` is set only by this launch starting its own box (a saved link takes effect at
  // the next launch), and the box answers and has not ended. Before any answer, with a link that
  // cannot be read, a box elsewhere or a box that stopped, it is not known.
  const ownBoxConnected = () => !onPhone && status().local_owner === true && status().ready === true
    && status().box_stopped !== true && !pairing().remote && lastRead()?.link_unreadable !== true;
  followHelpBox(boxNow, ownBoxConnected, () => status().node_id);
  onCleanup(() => followHelpBox(null));
  const offlineScreen = (level: () => 1 | 2 = () => 2) => <Show when={offline()}><OfflineNode remote={pairing().remote} level={level()}
    lastSeen={lastAnswered()}
    silentSince={boxSilentSince(boxAnswered(), askedInVainMs(), macSaysOffline())} deviceOffline={macSaysOffline()}
    retryAfterSecs={status().retry_after_secs} onRetry={retryPairing} /></Show>;
  let timer: number | undefined;
  // The connection card's facts: when the status read last reached the node, and its round trip (display only).
  const [nodeAnswer, setNodeAnswer] = createSignal<{ at: number; ms: number } | null>(null);
  /** One status read, as the poll does it: nothing else is read. */
  let statusRead: Promise<void> | null = null;
  const readStatus = () => {
    const read = readStatusOnce();
    statusRead = read;
    void read.finally(() => { if (statusRead === read) statusRead = null; });
    return read;
  };
  /**
   * The connection card's Check now: one status read, or the one already in
   * flight (a poll's or an earlier check's). Held here, outside the card, so
   * leaving the page and coming back cannot start a second one.
   */
  const [checkingStatus, setCheckingStatus] = createSignal(false);
  let checkRead: Promise<void> | null = null;
  const checkStatus = () => {
    if (checkRead) return checkRead;
    setCheckingStatus(true);
    const read = (statusRead ?? readStatus()).finally(() => { checkRead = null; setCheckingStatus(false); });
    checkRead = read;
    return read;
  };
  const readStatusOnce = async () => {
    const started = performance.now();
    try {
      const next = await source().nodeStatus();
      batch(() => {
        // Absent only from a host without the field, which has nothing more to say.
        if (next.returning !== null) setReturning(prev => prev === true || next.returning === true);
        setLastRead(next);
        setStatus(next);
      });
      notePillStatus(next);
      noteAsked(next);
      // A locked box watches nothing and an off box answers nothing: the app keeps count itself (boxWatch.ts).
      if (next.locked) noteBoxLocked(next.node_id ?? next.paired_box);
      // Only what the host saw the box itself answer is written down, at the time the host gives.
      // That the host still says "ready" is no answer: a computer that slept says it of a box that went off.
      if (typeof next.box_answered_at === 'number' && Number.isSafeInteger(next.box_answered_at) && next.box_answered_at > 0) {
        noteBoxAnswered(next.node_id ?? next.paired_box, next.box_answered_at * 1000);
      }
      if (next.ready && !next.locked && !next.retry_after_secs && next.node_id) {
        noteBoxUnlocked(next.node_id);
        setLastSeen({ nodeId: next.node_id, at: Date.now() });
        setNodeAnswer({ at: Date.now(), ms: Math.round(performance.now() - started) });
      }
      // The host offers after every typed unlock. A device that already holds the password is not asked:
      // "Not now" there would leave it saved. The offer runs out in the host by itself.
      setRememberOffer(!!next.remember_offer && !unlockRemembered());
    } catch (e) {
      const failed: NodeStatus = { ready: false, node_id: null, error: String(e) };
      setStatus(failed);
      notePillStatus(failed);
      noteAsked(failed);
    }
  };
  // The mainnet beta says so once; a missed status read never takes the mark away.
  const hostSaysMainnet = createMemo(() => status().mainnet_beta === true);
  createEffect(() => { if (hostSaysMainnet()) setMainnetBuild(true); });
  onCleanup(() => setMainnetBuild(false));
  // An app that runs no box on this computer: a fact of the build, kept from the first read that
  // says it. Every shell is given it, the open one too; one status read that leaves it out changes nothing.
  const [runsNoBox, setRunsNoBox] = createSignal(false);
  const hostSaysNoBox = createMemo(() => status().remote_only === true || status().mainnet_beta === true || status().regtest_test_build === true);
  createEffect(() => { if (hostSaysNoBox()) setRunsNoBox(true); });
  const remoteOnly = () => runsNoBox() || mainnetBuild();
  let alive = true;
  // Set when this app has just set up a box elsewhere: its words were retyped here, so
  // the record the funding gate reads is true for that box, and only for that one.
  let pendingRemoteWords = false;
  const markRemoteWords = () => {
    if (!alive || !pendingRemoteWords) return;
    const current = status();
    if (!pairing().remote || source().mode !== 'node') { pendingRemoteWords = false; return; }
    if (current.ready && !current.locked && !current.retry_after_secs && !pairing().bootstrap && current.node_id) {
      pendingRemoteWords = false;
      markWordsSaved(current.node_id);
    }
  };
  // Another link is taken: words retyped for the box before it say nothing of the box of this one.
  // Dropped before the link is sent, so no status read in between can mark the new box.
  const importRemote = (link: string) => { pendingRemoteWords = false; return source().remoteAccessImport(link); };
  let pendingLocalSetupMark = false;
  const markCompletedLocalNode = () => {
    if (!alive || !pendingLocalSetupMark) return;
    if (source().mode !== 'node' || pairing().remote) {
      pendingLocalSetupMark = false;
      return;
    }
    const current = status();
    if (current.ready && !current.locked && !current.retry_after_secs && !pairing().bootstrap && current.node_id) {
      pendingLocalSetupMark = false;
      markLocalSetupCompleted(current.node_id);
      // Finishing the Mac setup needs the three retyped words (or the whole phrase,
      // for a restore): the one record the funding gate reads, kept per box.
      markWordsSaved(current.node_id);
    }
  };
  // Set while the host finishes a local setup, outside the ceremony: a status
  // poll can unmount the ceremony before its call returns, and its own
  // onComplete then never runs. The mark itself still waits for a ready,
  // finished (non-bootstrap) local status in markCompletedLocalNode.
  const localSetupFinishing = () => { pendingLocalSetupMark = true; setupSince = Date.now(); setSetupRestarting(true); };
  // A setup whose box did not answer in time but holds the confirmed identity is handed to
  // the ordinary start (the host says `returning`): its words were confirmed, so the mark waits.
  const localSetupFailed = () => {
    setSetupRestarting(false);
    void readStatus().then(() => { if (alive && returning() !== true) pendingLocalSetupMark = false; });
  };
  const completeLocalSetup = () => {
    setSetupIntent(null);
    void poll().then(() => {
      if (!alive) return;
      pendingLocalSetupMark = true;
      markCompletedLocalNode();
    });
  };
  const poll = async () => {
    await readStatus();
    void watches.tick(watchesAllowed(), statusWatchSamples(status().ready, status().locked === true, readWatchSamples?.() ?? {}));
    try {
      const next = await source().pairingStatus();
      setPairing(next);
      if (phoneSetup() === null) {
        // Never infer a new install from the host's temporary remote=false.
        if (typeof status().phone_setup === 'boolean') setPhoneSetup(status().phone_setup!);
        else if (status().phone_setup === undefined && (next.remote || ['paired', 'fallback'].includes(next.state) || status().locked)) setPhoneSetup(false);
      }
    } catch {
      /* keep the last known pairing state; node_status carries host errors */
    }
    markCompletedLocalNode();
    markRemoteWords();
    // This command reads /pair/device-keys remotely. Once setup is complete,
    // the shell owns its paced refresh; the status poll must not duplicate it.
    if (status().locked || shellOpen() || status().retry_after_secs) return;
    try {
      setDevice(await source().deviceKeyStatus());
    } catch {
      /* keep last known or null */
    }
  };
  const retryPairing = async () => {
    const remote = pairing().remote;
    setPairing({ ...INITIAL_PAIRING, remote, state: 'pending' });
    try {
      setPairing(await source().pairingRetry());
    } catch (e) {
      setPairing({ ...INITIAL_PAIRING, remote, state: 'failed', reason: String(e) });
    } finally {
      await poll();
    }
  };
  const useSample = (start: SampleStart) => {
    setTrustReadInSetup(null);
    setSource(sampleSource({ organism, noPeers, peerCount, rooms }));
    setReturning(false);
    setSessionTrust(start === 'shell' ? 'sample' : null);
    void poll();
  };

  onMount(() => {
    void poll();
    timer = window.setInterval(() => void poll(), POLL_MS);
  });
  onCleanup(() => {
    alive = false;
    if (timer) window.clearInterval(timer);
  });

  // Offline, the setup steps below would read as progress: they wait behind
  // one quiet choice, for an owner who wants to point the app elsewhere.
  // They are only HIDDEN, never unmounted: an owner ceremony in progress
  // (for example across the box's restart after setup) keeps its state and
  // its polling, and continues when the box is back. A repair prompt is never hidden.
  const [changeNode, setChangeNode] = createSignal(false);
  const [changeBoxSlot, setChangeBoxSlot] = createSignal<HTMLElement>();
  const answering = createMemo(() => !offline() && status().ready);
  createEffect(() => { if (answering()) setChangeNode(false); });
  // Somebody who has a box meets its start, never the setup. The setup returns only for what
  // it alone can do: a step that was not finished (terms, identity) or a repair to agree to.
  // Until the host has looked (a moment after launch) neither page is shown.
  const startUnknown = () => !onPhone && returning() === null;
  // Nothing learned for long: no guess, but a way out.
  const [unknownLong, setUnknownLong] = createSignal(false);
  const unknownTimer = window.setTimeout(() => setUnknownLong(true), START_SLOW_MS);
  onCleanup(() => clearTimeout(unknownTimer));
  const startBoxAgain = async () => { try { await source().boxStartAgain(); } finally { await poll(); } };
  // Nor for a box that said no to this app, or a Mac that cannot keep its key: no start can
  // succeed then, and the setup has the way on (a new link).
  const startCannotSucceed = () => pairing().refused === true || status().connection_error?.kind === 'secure_storage_unavailable';
  const returningStart = () => returning() === true && !startCannotSucceed() && !trustAck() && !showIdentityGate() && !repairing()
    && !networkRefused() && !status().locked && !offline() && !changeNode();
  // A phone that starts while its box is away shows the people it has names for, not a page about the box.
  // Only for a phone whose setup is done and whose box has not said no; the trust gate and the shell stay
  // closed. It holds for a moment once the box answers, until the pairing read says who it is.
  const storedNow = createMemo(() => onPhone && source().mode === 'node' && phoneSetup() === false && pairing().remote && !pairing().bootstrap && !pairing().refused
    && !status().locked && !status().ready && !networkRefused() && !repairing() && !linkUnreadable() && !changeNode()
    && (offline() || (starting() && !status().error)) && savedPeople().length > 0);
  const [storedChats, setStoredChats] = createSignal(false);
  createEffect(on([storedNow, statusReady], ([now, ready]) => {
    if (now || !ready) { setStoredChats(now); return; }
    const timer = window.setTimeout(() => setStoredChats(false), 2 * POLL_MS);
    onCleanup(() => clearTimeout(timer));
  }));
  const setupHidden = () => (offline() && !changeNode() && !repairing());
  const phoneOnboarding = () => <PhoneOnboarding
    status={status} pairing={pairing} device={device} platform={platform}
    scan={canScanPairingQr ? scanPairingLink : undefined} cancelScan={cancelPairingScan}
    preview={link => source().remoteAccessPreview(link)}
    connect={async link => { try { return await source().remoteAccessImport(link); } finally { await poll(); } }}
    retry={retryPairing}
    forget={async () => { await source().remoteAccessForget(undefined, status().node_id); await poll(); }}
    beginJoin={() => source().joinDevice({ action: 'start_second' })}
    join={input => source().joinDevice(input)}
    openSettings={() => invoke<void>('open_app_settings')}
    openTailscale={() => invoke<void>('open_tailscale')}
    incoming={queuedPairing()} onConsumeLink={() => setQueuedPairing(null)}
    onDone={() => { setPhoneDone(true); void poll(); }} />;
  const firstRun = (
    <Show when={!phoneFlow() && !phoneTrustFlow() && (!onPhone || phoneSetup() !== null)}>
    <div class="first-run" data-first-run classList={{ 'phone-first-run': onPhone }}>
      {/* While the setup steps are hidden, the offline card is the page: its title is the page's h1. */}
      {offlineScreen(() => (setupHidden() ? 1 : 2))}
      <Show when={setupHidden()}>
        <button type="button" class="quiet offline-change" data-offline-change onClick={() => setChangeNode(true)}>{t('obUseDifferentNode')}</button>
      </Show>
      <Show when={returningStart()}>
        <BoxStarting remote={pairing().remote || linkUnreadable()} linkUnreadable={linkUnreadable() && !pairing().remote}
          slow={!!lastRead()?.box_slow} stopped={!!lastRead()?.box_stopped} end={lastRead()?.box_end ?? null} onStartAgain={startBoxAgain}
          signInFailed={pairing().state === 'failed'} error={pairing().state === 'failed' ? pairing().reason : lastRead()?.error ?? null}
          onRetrySignIn={retryPairing} onQuit={() => source().appQuit()} onChangeBox={() => setChangeNode(true)} />
      </Show>
      <Show when={startUnknown() && unknownLong() && !offline()}>
        <section class="box-starting" data-start-unknown><p role="status">{t('startSlow')}</p><QuitButton onQuit={() => source().appQuit()} /></section>
      </Show>
      <div class="setup-steps" data-setup-steps hidden={setupHidden() || returningStart() || startUnknown()}>

      <Show
        when={status().initialization_repair && status().initialization_repair !== 'none'}
        fallback={<>
          <Show when={!onPhone || !phoneDone()}>
          <Onboarding
            hidden={setupWhole() || waitingAfterSetup()}
            status={status}
            pairing={pairing}
            selectedTarget={selectedTarget()}
            onTargetChange={setSelectedTarget}
            trustAck={trustAck}
            onRetry={() => void retryPairing()}
            onSetupLocal={async () => { try { await source().nodeSetupLocal(true); } finally { await poll(); } }}
            onSetupIntent={setSetupIntent}
            device={device}
            joinDevice={input => source().joinDevice(input)}
            onForgetRemote={(asked) => source().remoteAccessForget(asked, status().node_id)}
            onPreviewRemote={(link) => source().remoteAccessPreview(link)}
            onImportRemote={importRemote}
            onScanRemote={canScanPairingQr ? scanPairingLink : desktopScan ? scanPairingLinkWithCamera : undefined}
            mobile={onPhone}
            phone={onPhone}
            onRegisterDevice={async () => setDevice(await source().deviceKeyRegister())}
            onCancelDevice={async () => setDevice(await source().deviceKeyCancel())}
            changeBoxMount={changeBoxSlot}
          />
          </Show>

          <Show
            when={showIdentityGate()}
            fallback={
              <Show
                when={status().error && !connectFirst() && pairing().state !== 'failed' && !offline()}
                fallback={
                  <Show when={waitingAfterSetup()} fallback={<Show when={starting() && !connectFirst() && !status().local_setup_needed && !networkRefused()}>
                    <div class="state">
                      <DelayedSpinner />
                      {pairing().remote ? t('obConnectingNode') : t('obStartingNode')}
                    </div>
                  </Show>}>
                    <SetupWaiting since={setupSince} committed={status().setup_box_starting === true} />
                  </Show>
                }
              >
                <div class="state error">
                  <Show when={onPhone && status().error === FIRST_RUN_PHONE_MESSAGE} fallback={<SoftError message={status().error!} summary={t('obNodeUnavailable')} onReconnect={retryPairing} />}>
                    <p role="status">{t('obFirstRunDevice', deviceWord() === 'iPad' ? 'iPad' : t('obPhone'))}</p>
                  </Show>
                  <Show when={import.meta.env.DEV && source().mode === 'node'}>
                    <button class="quiet" data-use-sample onClick={() => useSample('shell')}>
                      {t('obExploreSample')}</button>
                  </Show>
                </div>
              </Show>
            }
          >
            <Show when={!trustAck()}>
              <Show when={pairing().remote && pairing().bootstrap === 'bootstrap'} fallback={
                <Show when={status().local_owner && pairing().bootstrap === 'bootstrap' && !pairing().remote}
                  fallback={<IdentityGate
                  phone={onPhone}
                  source={source()}
                  nodeId={() => status().node_id}
                  remote={pairing().remote}
                  // Only for a box on this computer: the host sends a phrase to no other box, and an app
                  // that runs no box has nowhere to send one. The box's words are never typed here for nothing.
                  canRestore={!pairing().remote && !remoteOnly() && (!pairing().bootstrap || pairing().bootstrap === 'bootstrap')}
                  bootstrap={!!pairing().bootstrap}
                  startIntent={setupIntent}
                  intentSettled={() => !pairing().remote && !pairing().bootstrap && !status().local_owner && !!status().node_id}
                  onStartUsed={() => setSetupIntent(null)}
                  onContinue={acceptTrust}
                  onRestoring={setRestoring}
                  restoreError={restoreError}
                  setRestoreError={setRestoreError}
                />}>
                  <LocalOwnerCeremony
                    touchId={!status().owner_no_touch_id}
                    keychainProtected={status().keychain_protected === true}
                    start={setupIntent()}
                    onStartUsed={() => setSetupIntent(null)}
                    onTrustPending={rememberTrustInSetup}
                    onTrustPendingCancelled={() => setTrustReadInSetup(null)}
                    onTrustReadInSetup={rememberTrustInSetup}
                    onComplete={completeLocalSetup}
                    onFinishing={localSetupFinishing}
                    onFinishFailed={localSetupFailed}
                    boxCommitted={status().setup_box_starting === true}
                    noBoxHere={returning() === false}
                    onWholePage={setSetupWhole}
                  />
                </Show>
              }>
                <RemoteOwnerCeremony phone={onPhone} onComplete={() => { pendingRemoteWords = mainnetBuild(); void poll(); }} />
              </Show>
            </Show>
          </Show>
          {/* Below the step that is left: the closed row for choosing another box (Onboarding fills it). */}
          <div class="change-box-slot" ref={setChangeBoxSlot} />
        </>}
      >
        <Show keyed when={status().initialization_repair?.startsWith('price_floor') ? 'price' : 'marker'}>{(kind) =>
          <InitializationRepair
            priceFloor={kind === 'price'}
            repairing={status().initialization_repair === 'repairing' || status().initialization_repair === 'price_floor_repairing'}
            onConfirm={async () => {
              try {
                if (kind === 'price') await source().nodeRepairPriceFloor(true);
                else await source().nodeRepairInitialized(true);
              } finally { await poll(); }
            }}
          />
        }</Show>
      </Show>
      </div>
    </div>
    </Show>
  );

  // The shell reads the node only once it is running AND the trust
  // disclosure is accepted; before that it may call node_status and
  // pairing_status, nothing else.
  return (
    <>
    <Show when={status().regtest_test_build === true}>
      <RegtestTestBuildNote />
    </Show>
    <Show when={mainnetBuild()}>
      <MainnetBetaNote refused={status().network_refusal === 'not_mainnet'} />
    </Show>
    <Show when={setupHeld()}>
      <div class="first-run phone-first-run" data-secure-setup-held>
        <div class="state error">
          <h1>{t('obSecureSetupHeldTitle')}</h1>
          <p role="alert">{t('obSecureSetupHeld', deviceWord() === 'iPad' ? 'iPad' : t('obPhone'))}</p>
          <HelpStatusLine />
          <button type="button" class="primary" data-secure-setup-retry disabled={setupRetrying()} onClick={async () => {
            if (setupRetrying()) return;
            setSetupRetrying(true);
            // A refusal keeps this screen: the next status read still carries the error.
            try { await invoke<void>('secure_setup_retry'); } catch { /* shown by the status read below */ }
            finally { await poll(); setSetupRetrying(false); }
          }}>{t('obTryAgain')}</button>
          <p class="hint" data-secure-setup-help><HelpLink /></p>
        </div>
      </div>
    </Show>
    <Show when={networkRefused()}>
      <div class="panel" role="alert" data-network-refusal>
        <p>{t(mainnetBuild()
          ? (status().network_refusal === 'not_mainnet' ? 'obMainnetBetaNeedsMainnet' : 'obMainnetBetaUnknown')
          : status().network_refusal === 'local_unavailable' ? 'obBetaLocalUnavailable'
          : status().network_refusal === 'mainnet' ? (pairing().remote ? 'obBetaMainnet' : 'obBetaLocalConfig')
          : 'obBetaUnknown')}</p>
      </div>
      {/* Beside the refusal, not in it: the alert stays words only, with no action. */}
      <div data-network-refusal-help>
        <HelpStatusLine />
        <p class="hint"><HelpLink /></p>
      </div>
    </Show>
    <div class="pairing-link-layer" classList={{ reviewing: pairingRequest() !== null }}>
    <Show when={queuedPairing() && !phoneFlow() && !phoneTrustFlow() && (!onPhone || phoneSetup() !== null)}>
      <aside class="panel pairing-link-banner" data-pairing-link-banner role="status">
        <p>{pairingBlocked() ? t('obLinkQueued') : t('obLinkWaiting')}</p>
        <button type="button" data-review-pairing disabled={pairingBlocked()} onClick={reviewPairing}>{t('obReviewIncoming')}</button>
        <button type="button" class="quiet" onClick={() => setQueuedPairing(null)}>{t('obDismissLink')}</button>
      </aside>
    </Show>
    <Show when={pairingRequest()}>{request => (
      <PairingLinkOverlay onClose={closePairing}>
        <h1>{t('obPairDevice', deviceWord() === 'phone' ? t('obPhone') : deviceWord())}</h1>
        <p>{t('obReviewEndpoint', deviceWord() === 'phone' ? t('obPhone') : deviceWord())}</p>
        <Onboarding status={() => ({ ready: false, node_id: null, error: null })}
          pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}}
          selectedTarget="network" initialPairingLink={request().link} pairingInputId="incoming-pairing-link"
          onPreviewRemote={link => source().remoteAccessPreview(link)}
          onImportRemote={async link => {
            const imported = await importRemote(link);
            // Explicit paired-phone review owns replacement. Reopen its usual
            // enrollment/trust gates, including when replacing the same node.
            setPhoneDone(false); setPhoneSetup(false);
            await poll();
            return imported;
          }}
          onBusyChange={setPairingBusy}
          onScanRemote={canScanPairingQr ? scanPairingLink : undefined} mobile={onPhone} phone={onPhone} />
        <button type="button" class="quiet" data-close-pairing disabled={pairingBusy()} onClick={closePairing}>{t('obClosePairing')}</button>
      </PairingLinkOverlay>
    )}</Show>
    </div>
    <div data-app-screen inert={pairingRequest() !== null} style={{ display: 'contents' }}>
    <Show when={status().local_owner && status().owner_warning}>
      <aside role="alert" class="panel" data-owner-warning>{hostText(status().owner_warning!)}</aside>
    </Show>
    <Show when={showRemember()}>
      <RememberUnlock mobile={onPhone} platform={platform} onChoose={async (remember) => {
        // The host consumes the offer during storage. Keep this dialog mounted
        // across polls so a slow save retains its busy state and any refusal.
        setRememberChoosing(true);
        try {
          await source().nodeUnlockRemember(remember);
          if (remember) setRememberSaved(true);
        } finally {
          await poll();
          setRememberChoosing(false);
        }
      }} onDone={() => { setRememberOffer(false); setRememberSaved(false); }} />
    </Show>
    <Show when={phoneFlow()}><div class="phone-flow-host" hidden={!!status().locked}>{phoneOnboarding()}</div></Show>
    <Show when={!status().locked} fallback={<LockedNode
      mobile={onPhone}
      platform={platform}
      typedUnlockSupported={status().typed_unlock_supported}
      state={status().unlock_state}
      pending={status().pending_device}
      attemptsLeft={status().attempts_left}
      hub={hubRemembered(status().node_id)}
      lockedADay={aDayOrMore(boxLockedSince(pairedBox(), status().locked_since))}
      accepted={status().remember_offer === true}
      onReconnect={retryPairing}
      onCancel={async () => { await source().deviceKeyCancel(); await poll(); }}
      hostError={status().error}
      onUnlock={async () => { try { await source().nodeUnlock(); } finally { await poll(); } }}
      onUnlockWithPassword={status().typed_unlock_supported ? async (password) => {
        try { await source().nodeUnlockPassword(password); } finally { await poll(); }
      } : undefined}
    />}>
    <Show when={phoneTrustFlow()}><PhoneTrust onContinue={acceptTrust} /></Show>
    <Show when={!phoneFlow() && !phoneTrustFlow() && (!onPhone || phoneSetup() !== null)}>
    <Show
      when={trustAck()}
      fallback={<Show when={!storedChats()} fallback={<StoredChats lastSeen={lastAnswered()} retryAfterSecs={status().retry_after_secs} onRetry={retryPairing} onChangeBox={() => setChangeNode(true)} />}>
        <ControlCenter localApproval={pairing().state === 'fallback'} spendScoped={pairing().scopes.includes('spend')} remote={pairing().remote} remoteOnly={remoteOnly()} localOwner={status().local_owner === true && !pairing().remote} phone={onPhone} retryAfterSecs={status().retry_after_secs} onReconnect={retryPairing} source={source()} active={false} ready={status().ready} boxStopped={status().box_stopped === true} boxStartedHere={status().box_started_here} boxEnd={status().box_end} onStartBox={startBoxAgain} error={status().error} pillStatus={pillStatus()} ownId={status().node_id} firstRun={firstRun} />
      </Show>}
    >
      <ControlCenter
        localApproval={pairing().state === 'fallback'}
        spendScoped={pairing().scopes.includes('spend')}
        remote={pairing().remote} remoteOnly={remoteOnly()} localOwner={status().local_owner === true && !pairing().remote}
        phone={onPhone}
        hostedBy={pairing().hosted_by ?? null}
        offline={offlineScreen()}
        lastSeen={lastAnswered()}
        retryAfterSecs={status().retry_after_secs}
        onReconnect={retryPairing}
        source={source()}
        active={shellOpen()}
        onWatchSamples={read => { readWatchSamples = read; }}
        watchUpdates={watchUpdates()}
        watchError={watchError()}
        live={live()}
        nodeAnswer={nodeAnswer()}
        onCheckNode={checkStatus}
        checkingNode={checkingStatus()}
        nodeLocked={status().locked === true}
        ready={status().ready}
        boxStopped={status().box_stopped === true}
        boxStartedHere={status().box_started_here}
        boxEnd={status().box_end}
        onStartBox={startBoxAgain}
        liveStoreBackup={status().live_store_backup ?? null}
        error={status().error}
        pillStatus={pillStatus()}
        ownId={status().node_id}
        drafts={drafts}
        firstRun={firstRun}
        fund={(guarded, blocked, gate) => <Fund source={guarded} moneyBlocked={blocked} ready={live} gate={gate} />}
      />
    </Show>
    </Show>
    </Show>
    </div>
    </>
  );
}

function PairingLinkOverlay(props: ParentProps<{ onClose: () => void }>) {
  let dialog!: HTMLDivElement;
  const previousFocus = document.activeElement as HTMLElement | null;
  onMount(() => dialog.focus());
  onCleanup(() => queueMicrotask(() => {
    if (previousFocus?.isConnected) previousFocus.focus();
  }));
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      props.onClose();
    }
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), summary, a[href]')];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) { event.preventDefault(); dialog.focus(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
      event.preventDefault(); first.focus();
    }
  };
  return <div ref={dialog} class="pairing-link-overlay" role="dialog" aria-modal="true"
    aria-label={t('obPairDevice', deviceWord() === 'phone' ? t('obPhone') : deviceWord())} data-pairing-link-screen tabindex="-1" onKeyDown={onKeyDown}>
    {props.children}
  </div>;
}

/**
 * Identity + the Gate G6 trust disclosure, which must be read and accepted
 * before any funding UI is shown. Also the place to restore an existing identity —
 * before there is money on this node, not after.
 */
function IdentityGate(props: {
  /** A phone reads the remote disclosure in its own language and plain words. */
  phone?: boolean;
  source: Source;
  nodeId: () => string | null;
  remote: boolean;
  /** Restore is local; the host checks the node router before submitting. */
  canRestore: boolean;
  bootstrap: boolean;
  /** Initial action chosen when setting up this Mac; consumed once settled. */
  startIntent?: () => 'create' | 'restore' | null;
  /** True once the local legacy path has settled and this gate owns the intent. */
  intentSettled?: () => boolean;
  /** Called once when a non-null `startIntent` has been consumed. */
  onStartUsed?: () => void;
  onContinue: () => Promise<void>;
  onRestoring: (value: boolean) => void;
  restoreError: () => string | null;
  setRestoreError: (value: string | null) => void;
}) {
  const [showRestore, setShowRestore] = createSignal(false);
  let intentUsed = false;
  createEffect(() => {
    if (intentUsed) return;
    const intent = props.startIntent?.() ?? null;
    if (!intent || !props.intentSettled?.()) return;
    intentUsed = true;
    untrack(() => {
      props.onStartUsed?.();
      if (intent === 'restore' && props.canRestore && !props.remote) setShowRestore(true);
    });
  });
  const [phrase, setPhrase] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [savingTrust, setSavingTrust] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // A failed save of the G6 acknowledgement: plain summary, raw text only in Details.
  const [trustError, setTrustError] = createSignal<string | null>(null);
  const [restored, setRestored] = createSignal<string | null>(null);
  usePairingActivity(() => showRestore() || busy() || savingTrust());
  // Only the latest Continue may report a failed save. A restore or a new trust
  // boundary bumps this, so an acknowledgement still in flight cannot write later.
  let trustAttempt = 0;
  const dropTrustError = () => { trustAttempt++; setTrustError(null); };
  // A failed save belongs to one trust boundary; a new mode or node id asks afresh.
  // Polls hand over fresh status/pairing objects every tick, so compare the values:
  // the memo only notifies on a real change. A briefly missing node id keeps the last one.
  let lastNodeId: string | null = null;
  const trustBoundary = createMemo(() => {
    const id = props.nodeId()?.toLowerCase() ?? null;
    if (id) lastNodeId = id;
    return `${props.remote ? 'remote' : 'local'}.${lastNodeId ?? ''}`;
  });
  createEffect(on(trustBoundary, dropTrustError, { defer: true }));

  const submitRestore = async (event: Event) => {
    event.preventDefault();
    // A restore replaces the identity the failed acknowledgement was for.
    dropTrustError();
    // Read once, then clear immediately: the phrase lives in this component for the
    // duration of the call and nowhere else. The host forwards it to the node.
    const value = phrase();
    setPhrase('');
    if (!value.trim()) {
      setError(t('obEnterRecovery'));
      return;
    }
    setBusy(true);
    setError(null);
    // restoring() first so showIdentityGate stays true while ready is false.
    props.onRestoring(true);
    props.setRestoreError(null);
    try {
      const outcome = await props.source.identityRestore(value);
      // The whole phrase was typed: the words are in hand, as after the setup retype.
      markWordsSaved(outcome.node_id);
      setRestored(outcome.node_id);
      setShowRestore(false);
      props.setRestoreError(null);
    } catch (e) {
      const message = String(e);
      setError(message);
      // Keep IdentityGate visible while ready is false so the user can retry.
      props.setRestoreError(message);
    } finally {
      setBusy(false);
      props.onRestoring(false);
    }
  };

  const displayError = () => error() ?? props.restoreError();
  // A failed restore gets a summary that names the next step; the raw error stays behind Details.
  // A phrase the host already saved needs quit and reopen, not a second look at the phrase.
  const restoreSummary = () => {
    const raw = props.restoreError();
    if (raw === null || displayError() !== raw) return undefined;
    const kind = restoreFailureKind(raw);
    if (kind === 'saved') return t('obRestoreSavedReopen');
    if (kind === 'phrase') return t('obRestoreFailed');
    return undefined;
  };

  const technical = () => (
    <details class="node-details">
      <summary>{t('obTechnicalDetails')}</summary>
      <div class="node-id" title={props.nodeId() ?? ''}>
        {short(props.nodeId() ?? '')}
      </div>
    </details>
  );

  return (
    <div class="state ready">
      <Show when={busy()}>
        <DelayedSpinner />
        <div>{t('obRestartingRestored')}</div>
      </Show>
      {/* A box elsewhere is already shown as paired above: its trust text comes next, the technical row last. */}
      <Show when={!props.remote}>
        <div class="running">
          <div class="dot ok" />
          <div>{t('obNodeRunning')}</div>
        </div>
        {technical()}
      </Show>

      <Show
        when={!(props.phone && props.remote)}
        fallback={
          <section class="panel disclosure" data-gate="g6-remote-trust">
            <h2>{t('obPhoneTrustTitle')}</h2>
            <p>{t('obPhoneTrustLine')}</p>
            <p>{t('obPhoneTrustKeys')}</p>
          </section>
        }
      >
      <Show
        when={props.remote}
        fallback={
          <LocalTrustDisclosure data-gate="g6-local-trust" address="127.0.0.1" />
        }
      >
        <section class="panel disclosure" data-gate="g6-remote-trust">
          {/* The risk, once and in plain words, as a phone reads it. How the recovery phrase is handled is one tap away. */}
          <h2>{t('obPhoneTrustTitle')}</h2>
          <p data-remote-trust-short>{t('obPhoneTrustLine')}</p>
          <details class="node-details" data-remote-trust-more>
            <summary>{t('obLocalTrustDetails')}</summary>
            <p>{t('obTrustKeysStayElsewhere')}</p>
          </details>
          <Show when={mainnetBuild()}><p data-words-not-channels>{t('wordsNotChannels')}</p></Show>
        </section>
      </Show>
      </Show>

      <Show when={!props.bootstrap}>
      <button class="primary" data-trust-continue disabled={busy() || savingTrust()} onClick={async () => {
        setSavingTrust(true);
        setError(null);
        dropTrustError();
        const attempt = trustAttempt;
        try { await props.onContinue(); }
        catch (e) { if (attempt === trustAttempt) setTrustError(hostText(String(e))); }
        finally { setSavingTrust(false); }
      }}>
        {props.phone ? t('obPhoneTrustContinue') : t('obTrustContinue')}
      </button>
      </Show>
      {/* Right under the button it is about, not below the restore link. */}
      <Show when={trustError()}>
        <SoftError message={trustError()!} summary={t('obTrustSaveRetry')} />
      </Show>

      <Show when={restored()}>
        <p class="ok-note">{t('obIdentityRestored', short(restored()!))}</p>
      </Show>

      <Show when={props.canRestore}>
      <Show
        when={showRestore()}
        fallback={
          <button class="link" data-restore-open onClick={() => setShowRestore(true)}>
            {props.phone ? t('obPhoneRestore') : t('obRestoreIdentity')}</button>
        }
      >
        <form class="panel restore" onSubmit={submitRestore}>
          <label for="restore-phrase">{t('obRecoveryLabel')}</label>
          <input
            id="restore-phrase"
            type="password"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck={false}
            disabled={busy()}
            value={phrase()}
            onInput={(e) => setPhrase(e.currentTarget.value)}
          />
          <ScreenSeen />
          <p class="hint">
            {t('obRestoreHint')}</p>
          <p class="hint" data-phrase-brings-back>{t('obPhraseBringsBack')}</p>
          <p class="hint" data-never-restore-folder>{t('obNeverRestoreFolderNote')}</p>
          <div class="row">
            <button type="submit" class="primary" disabled={busy()}>
              {busy() ? t('obRestoring') : t('obRestore')}
            </button>
            <button
              type="button"
              class="link"
              disabled={busy()}
              onClick={() => {
                setPhrase('');
                setShowRestore(false);
                setError(null);
              }}
            >
              {t('obCancel')}</button>
          </div>
        </form>
      </Show>
      </Show>

      <Show when={displayError()}>
        <SoftError message={displayError()!} summary={restoreSummary()} />
      </Show>
      <Show when={props.remote}>{technical()}</Show>
    </div>
  );
}

/**
 * First-run funding: start the tier-`full` onboarding for an amount, show the deposit
 * address as text + QR, and poll `/onboarding/state` until the node reports it has
 * seen the funds.
 */
/**
 * The deposit panel. `gate`: recovery words and beta cap. Until the words are saved nothing is shown or asked for;
 * at the cap no new deposit is started and no address is asked for, but one already under way stays in view.
 */
export function Fund(props: { source: Source; ready: () => boolean; moneyBlocked?: () => boolean; gate?: () => FundingGate }) {
  const wordsHeld = () => props.gate?.().words === false;
  // The box names nobody it may have a channel with (or has not said): no new deposit and no address, only its line.
  const partnerHeld = () => props.gate?.().partnerHeld === true;
  const [fund, setFund] = createSignal<FundState | null | undefined>(undefined);
  // A deposit under way that itself fills the ceiling keeps its own panel: only other ways in are held.
  const underWay = () => !!fund() && !fund()!.funded;
  const capHeld = () => { const g = props.gate?.(); return g?.full === true && !(g.depositFull && underWay()); };
  const [address, setAddress] = createSignal<FundingAddress | null>(null);
  // Why the payments endpoint gave no address, so the owner is not left waiting.
  const [addressError, setAddressError] = createSignal<string | null>(null);
  // The most a new deposit may ask for under the ceiling, in sats; null without a ceiling.
  const roomSats = () => { const g = props.gate?.(); return g && g.capSats !== null && g.roomMsat !== null ? Math.floor(g.roomMsat / 1000) : null; };
  // The field starts at what fits; once typed in, it is the person's own number.
  const [typed, setTyped] = createSignal<string | null>(null);
  const amount = () => typed() ?? String(Math.min(DEFAULT_FUNDING_SATS, roomSats() ?? DEFAULT_FUNDING_SATS));
  // A typed amount above what is left is lowered, and said so before the deposit is started.
  const lowered = () => { const room = roomSats(); const asked = Number(amount()); return room !== null && room > 0 && Number.isInteger(asked) && asked > room ? room : null; };
  const [busy, setBusy] = createSignal(false);
  // `summary` is the plain sentence for a host failure; the raw text stays behind Details.
  const [error, setError] = createSignal<{ message: string; summary?: 'obFundStateFailed' } | null>(null);
  // Kept apart from a status-read failure, which must not replace it.
  const [startError, setStartError] = createSignal<{ message: string; summary: 'obFundStartFailed' } | null>(null);
  // The funding guard's own refusal (words, cap, balance unread), read fresh at the box: shown as its plain line.
  const [refused, setRefused] = createSignal<string | null>(null);
  // Why a deposit under way was not stopped: the guard's own line, or the host's failure.
  const [stopFailed, setStopFailed] = createSignal<{ line: string } | { message: string } | null>(null);
  // A rejection as text: a string as it is, an error object by its message, never "[object Object]".
  const errorText = (e: unknown) => (typeof e === 'string' ? e : asActionError(e).message);

  // On a slow node a read can outlast the 3 s poll. Only the newest read may write,
  // a poll tick is skipped while one is in flight, and nothing writes once the
  // panel is gone.
  let disposed = false;
  let latest = 0;
  let inFlight: Promise<void> | null = null;
  // Set after a successful start. The next null status does not undo that deposit.
  let holdStarted = false;
  // The interval stops once funded. A null held after that start still needs the
  // one confirming read, until a real status arrives or that next read is empty.
  let confirmHeld = false;
  const stale = (id: number) => disposed || id !== latest;

  const read = async () => {
    const id = ++latest;
    try {
      const said = await props.source.fundState();
      if (stale(id)) return;
      // A record that asks for nothing is no deposit: a stop asks the box for nothing (the host says so too).
      const state = said && !said.funded && !((said.funding_amount_sats_required ?? 0) > 0) ? null : said;
      // Right after a successful start the node can still report "not started".
      // Keep the deposit for that one null; a later null confirms it.
      if (state === null && holdStarted && fund()) {
        holdStarted = false;
        setError(null);
        confirmHeld = fund()!.funded;
        return;
      }
      holdStarted = false;
      confirmHeld = false;
      setFund(state);
      // A failed start stays until the owner tries again or a deposit is observed.
      // A status-read failure is separate, and any answer clears it.
      if (state !== null) setStartError(null);
      setError(null);
      // The onboarding record carries the address once started; fall back to the
      // payments endpoint if the node did not include one.
      if (state && !state.funding_address && !address() && !props.moneyBlocked?.() && !wordsHeld() && !capHeld() && !partnerHeld() && !sendNoMore()) {
        try {
          const fallback = await props.source.fundingAddress();
          if (stale(id)) return;
          setAddress(fallback);
          setAddressError(null);
          setRefused(null);
        } catch (e) {
          if (stale(id)) return;
          const words = fundingRefusal(e);
          if (words) { setRefused(words); setAddressError(null); return; }
          // The wallet backend may not expose one (only embedded LDK does); the
          // state address is primary, but say so instead of waiting forever.
          setAddressError(isMoneyNotReady(e) ? null : errorText(e));
        }
      }
    } catch (e) {
      if (stale(id)) return;
      setError({ message: errorText(e), summary: 'obFundStateFailed' });
    }
  };

  // A poll joins the read in flight. An explicit refresh reads afresh when the
  // node is ready, and that reply is newer than a poll still in flight.
  const refresh = (explicit = false): Promise<void> => {
    if (disposed || !props.ready()) return Promise.resolve();
    if (inFlight && !explicit) return inFlight;
    const run: Promise<void> = read().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };

  let timer: number | undefined;
  onMount(() => {
    void refresh();
    timer = window.setInterval(() => {
      if (!fund()?.funded || confirmHeld) void refresh();
    }, 3000);
  });
  onCleanup(() => {
    disposed = true;
    if (timer) window.clearInterval(timer);
  });

  const start = async (event: Event) => {
    event.preventDefault();
    if (props.moneyBlocked?.() || wordsHeld() || capHeld() || partnerHeld()) return;
    // Trying again retires the previous start failure, including a bad amount.
    setStartError(null);
    setRefused(null);
    const asked = Number(amount());
    if (!Number.isInteger(asked) || asked < 1 || asked > 4_294_967_295) {
      setError({ message: t('obWholeSats') });
      return;
    }
    const value = lowered() ?? asked;
    setBusy(true);
    setError(null);
    try {
      const started = await props.source.fundStart(value);
      // The panel may have closed while the node was starting the deposit.
      if (disposed) return;
      // A status read that began before this start must not overwrite it. refresh()
      // only bumps `latest` when it actually reads, and it does not read while the node is not ready.
      latest++;
      setFund(started);
      holdStarted = true;
      await refresh(true);
    } catch (e) {
      // The read still in flight must not clear this failure.
      latest++;
      if (disposed) return;
      const words = fundingRefusal(e);
      if (words) setRefused(words);
      else if (!isMoneyNotReady(e)) setStartError({ message: errorText(e), summary: 'obFundStartFailed' });
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  // The person sends no more. The box is asked to reach only what it holds (`fundingSource` reads that), so the
  // deposit waits for nothing and takes no room from the other ways in. One that asks for nothing is no deposit.
  const stop = async () => {
    if (busy()) return;
    setBusy(true);
    setStopFailed(null);
    try {
      const ended = await props.source.fundStart(0, undefined, true);
      if (disposed) return;
      // A status read that began before the stop must not put the old deposit back.
      latest++;
      holdStarted = false;
      setFund(ended.funding_amount_sats_required ? ended : null);
      await refresh(true);
    } catch (e) {
      latest++;
      if (disposed) return;
      const line = fundingRefusal(e);
      setStopFailed(line ? { line } : { message: errorText(e) });
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  // The interval above stops reading once the node reports funded, so a status
  // failure in that state must not promise an automatic retry. A null still
  // being confirmed after the start is the exception: that read does retry.
  const errorSummary = () => {
    const summary = error()?.summary;
    if (!summary) return undefined;
    return t(summary === 'obFundStateFailed' && fund()?.funded && !confirmHeld ? 'obFundStateStopped' : summary);
  };

  const depositAddress = () => (partnerHeld() ? null : fund()?.funding_address ?? address()?.address ?? null);
  const qr = createMemo(() => {
    const value = depositAddress();
    if (!value) return null;
    try {
      return qrSvg(value);
    } catch {
      return null; // never let the QR break the screen; the text address is the source of truth
    }
  });
  const required = () => fund()?.funding_amount_sats_required ?? 0;
  // The box counts a deposit by its whole balance, and its record is a few seconds behind: with a ceiling the
  // balance read is at hand, so what the box holds of the asked amount is said from the newer of the two.
  // That is what the box counts or will once coins on their way confirm, never an anchor reserve it does not count.
  const heldOfAsked = () => { const g = props.gate?.(); return g && g.capSats !== null && g.countedSats !== null && underWay() ? Math.min(required(), g.countedSats) : 0; };
  const received = () => Math.max(fund()?.funding_amount_sats_received ?? 0, heldOfAsked());
  // Beside the address of a deposit under way: an address takes any amount, so the most to send is said:
  // what the box still waits for (less coins on their way), and never above what is left under the ceiling.
  const mostToSend = () => {
    const g = props.gate?.();
    return g && g.capSats !== null && g.heldSats !== null && g.countedSats !== null && underWay()
      ? Math.max(0, Math.min(required() - g.countedSats, g.capSats - g.heldSats)) : 0;
  };
  // The box's own record says it has what was asked: nothing more is awaited. The page's count is not asked, as it
  // may hold an anchor reserve the box never counts; a stop is set at the box's own count, so it never makes it wait.
  const nothingMore = () => underWay() && (fund()!.funding_amount_sats_received ?? 0) >= required();
  // An address takes any amount. Under a ceiling it stands only beside a most to send above nothing.
  const sendNoMore = () => {
    if (!underWay()) return false;
    const g = props.gate?.();
    return !!g && g.capSats !== null && g.heldSats !== null && mostToSend() === 0;
  };
  // With a ceiling a deposit under way closes the other ways in, so it can be stopped. Without one it closes nothing.
  const canStop = () => underWay() && props.gate?.().capSats != null && !nothingMore() && !props.moneyBlocked?.();
  const progress = () => (required() > 0 ? Math.min(100, (received() / required()) * 100) : 0);

  return (
    <div class="state ready fund">
      <Show when={!wordsHeld()} fallback={<div class="panel"><WordsFirst nodeId={props.gate?.().nodeId ?? ''} /></div>}>
      <Show when={props.gate?.()}>{(g) => <CapLines gate={g()} />}</Show>
      {/* At the cap only new addresses stop: a deposit already under way keeps its address, progress and confirmation. */}
      <Show when={fund() !== undefined} fallback={<Show when={!error()}><DelayedSpinner label={t('waitFundWallet')} /></Show>}>
        <Show
          when={fund()}
          fallback={
            <Show when={!capHeld()}>
            <Show when={!partnerHeld()} fallback={<div class="panel"><NoPartner gate={props.gate!()} /></div>}>
            <form class="panel" onSubmit={start}>
              <h2>{t('obFundNode')}</h2>
              <Show when={stoppedHere(props.gate?.().nodeId)}>
                <p class="hint" role="status" data-fund-stopped-old>{t('fundStoppedOld')}</p>
              </Show>
              <p class="hint">
                {t('obChooseDeposit')}</p>
              <label for="amount">{t('obAmount')}</label>
              <div class="row">
                <input
                  id="amount"
                  type="number"
                  min="1"
                  step="1"
                  inputmode="numeric"
                  disabled={busy()}
                  value={amount()}
                  onInput={(e) => setTyped(e.currentTarget.value)}
                />
                <span class="unit">sats</span>
              </div>
              <button type="submit" class="primary money" data-fund-start disabled={busy() || props.moneyBlocked?.()}>
                {busy() ? t('obStarting') : t('obGetDepositAddress')}
              </button>
              <Show when={lowered()}>{(room) => <p class="hint" role="status" data-fund-cap-clamp>{t('fundCapClamp', capNumber(room()))}</p>}</Show>
            </form>
            </Show>
            </Show>
          }
        >
          <Show
            when={!fund()!.funded}
            fallback={
              <div class="panel funded">
                <h2>{t('obFundingSeen')}</h2>
                <TestMoneyMark />
                <p class="hint">
                  {t('obObservedAmount', fmtAmount(received() * 1000, 'down'))}{t('obFundingNext')}</p>
                <Show when={fund()!.funding_evidence}>
                  <p class="evidence">{t('obEvidence')}{' '}{fund()!.funding_evidence}</p>
                </Show>
              </div>
            }
          >
            <div class="panel">
              <h2>{t('obDepositNode')}</h2>
              {/* One line for the address: shown, failed, refused, or still coming. At the ceiling the ceiling line
                  above says it; while the status cannot be read, that failure below says it. */}
              <Switch>
                <Match when={partnerHeld()}>
                  <NoPartner gate={props.gate!()} />
                </Match>
                <Match when={sendNoMore()}>
                  <p class="hint" role="status" data-fund-send-nothing>{t('fundSendNothing')}</p>
                </Match>
                <Match when={depositAddress()}>
                  <Show when={qr()}>
                    <svg
                      class="qr"
                      viewBox={`0 0 ${qr()!.extent} ${qr()!.extent}`}
                      shape-rendering="crispEdges"
                      role="img"
                      aria-label={t('obDepositQr')}
                    >
                      <rect width={qr()!.extent} height={qr()!.extent} fill="#ffffff" />
                      <path d={qr()!.path} fill="#000000" />
                    </svg>
                  </Show>
                  <code class="address">{depositAddress()}</code>
                  <Show when={!capHeld()}>
                    <p class="hint">
                      {t('obSendOnChain')}<Show when={address()?.network}>{` (${address()!.network})`}</Show>{t('obAddressValid')}</p>
                  </Show>
                  <Show when={mostToSend()}>{(most) => <p class="hint" data-fund-cap-onchain>{t('fundCapOnchain', capNumber(most()))}</p>}</Show>
                </Match>
                <Match when={addressError()}>
                  <div data-deposit-error><SoftError message={addressError()!} summary={t('obNoDepositAddress')} /></div>
                </Match>
                <Match when={refused() && !capHeld()}>
                  <p class="hint" role="status" data-fund-refused>{refused()}</p>
                </Match>
                <Match when={!capHeld() && !error()}>
                  <p class="hint">{t('obWaitingAddress')}</p>
                </Match>
              </Switch>

              <div class="progress">
                <div class="bar">
                  <div class="fill" style={{ width: `${progress()}%` }} />
                </div>
                <div class="numbers">
                  <strong>{fmtAmount(received() * 1000, 'down')}</strong>{t('obOfAmountSeen', fmtAmount(required() * 1000, 'up'))}
                </div>
                <TestMoneyMark />
              </div>
              {/* Waiting for the deposit is true only with an address to send to, below the ceiling, and while the status reads. */}
              <Show when={depositAddress() && !capHeld() && !error() && !nothingMore() && !sendNoMore()}>
                <p class="hint">
                  {t('obWaitingDeposit')}</p>
              </Show>
              <Show when={canStop()}>
                <Show when={fund()!.coins_seen === true}>
                  <p class="hint" role="status" data-fund-coins-seen>{t('fundCoinsSeen')}</p>
                </Show>
                <button type="button" class="quiet" data-fund-stop disabled={busy()} onClick={() => void stop()}>{t(fund()!.coins_seen === true ? 'fundEnd' : 'fundStop')}</button>
                <Show when={stopFailed()}>{(why) => (
                  <Show when={'line' in why()} fallback={<SoftError message={(why() as { message: string }).message} summary={t('fundStopFailed')} />}>
                    <p class="hint" role="status" data-fund-stop-refused>{(why() as { line: string }).line}</p>
                  </Show>
                )}</Show>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
      </Show>


      {/* A refused or failed start sits under the form; at the ceiling the form and these give way to the ceiling line. */}
      <Show when={fund() === null && refused() && !capHeld()}>
        <p class="hint" role="status" data-fund-refused>{refused()}</p>
      </Show>
      <Show when={startError() && !capHeld()}>
        <SoftError message={startError()!.message} summary={t('obFundStartFailed')} />
      </Show>
      <Show when={error()}>
        <SoftError message={error()!.message} summary={errorSummary()} />
      </Show>
    </div>
  );
}

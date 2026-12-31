import { composingKey } from '../composingKey';
import { judgeArrivals, seenOf, type ThreadRow, type ThreadSeen } from './threadView';
import { CallCues, IncomingCallAlerts, OutgoingRingback } from './IncomingCallAlerts';
import { copyPlainText } from '../assistant/copy';
import { HelpDetailsCard, HelpLink, HelpPage } from './HelpPage';
import { helpBoxFacts, noteHelpBoxFacts, noteHelpOverview } from './helpFacts';
import brandMark from '../assets/bitsov-mark.png';
import { createMissedCalls } from './missedCalls';
import { createDoNotRing, createRepeatRings, foldMissed, WAITING_CARDS_SHOWN } from './doNotRing';
import { DoNotRingOn, DoNotRingSettings, linkDoNotRingToMenuBar } from './DoNotRingPanel';
import { onCaptureRelease, openCapture, releaseCaptures } from '../capture';
import { askedMicrophone, createMicOffer, MicOfferPanel } from './MicOffer';
import { createPhoneLayout, createPhoneNavigationGuard, PhoneTabs, type PhoneTab } from './PhoneShell';
import { MediaView } from './CallMedia';
import { CallVideoStage } from './CallVideoStage';
import { macSettingsButton, MicAccessNote } from './MicAccessNote';
import { CALL_CONTACT_DAY_MSAT, callFit, callHoldMsat, callHoldParts, type CallHoldParts, callWaitText, currentCallLimit, directChannelTo, knownCallLimit, ringBlockedByContactBudget, ringBudgetShort, ringBudgetText, RingBudgetNote, ringVelocityShort, type ReportedBounds } from './ringBudget';
import { callContinuity, callReadiness, freeReplies, holdRenewal } from './callCapabilities';
import { createMessageNotifications, NotificationSettings } from './messageNotifications';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { OwnerApprovalSheets } from './OwnerApprovalSheet';
import { FirstSpendSheet, type FirstSpendChoice } from './FirstSpendSheet';
import { createAmountDraft } from './amountDraft';
import { createChatDrafts, type ChatDrafts } from './chatDrafts';
import { t as tr, possessive, language, type CopyKey, languagePref, setLanguagePref, type LanguagePref } from '../i18n';
import { dataUrlOf, fitPicture, isPicture, megabytes, placeLine, type PlaceLine } from './photoFit';

/** A picture made ready here: whether it was made smaller, its one line about place data, its preview, and where it was chosen. */
type ChosenPhoto = { smaller: boolean; placeLine: PlaceLine; preview: string | null; place: string };
import { CallRepairs } from './CallRepairs';
import { checkFacts, PAYMENT_UNKNOWN_FINAL, type PaymentFacts, provenUnpaid, sendFacts } from './paymentOutcome';
import { HOST_APPROVE_CONTACT_FIRST, HOST_DELIVERED_BY_BOX, HOST_HOLDS, hostText, UPGRADE_FOR_ALL_IN } from './hostCopy';
import { AddDevice } from '../onboarding/AddDevice';
import { PairWords } from '../onboarding/PairWords';
import { CALL_STATE_WORD, OnCallPill } from './OnCallPill';
import { callPersonName, CallSheetHead } from './CallSheetHead';
import { CallRingingCost, callEndButtonKey } from './callWait';
import { CloseNotice, createCloseNotice } from './CloseNotice';
import { callToEndOnHide, createCallQuitGuard, missedOnHide } from './quitGuard';
import { QuitConfirm } from './QuitConfirm';
import { AmountWithExact } from './ExactAmount';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ConnectionCard, nextLastCall, type NodeAnswer, type StunSource, type TrackedCall } from './ConnectionCard';
import { watchSamples, type WatchSamples, type WatchUpdates } from './watches';
import { ASSISTANTS, type AssistantId } from './assistants';
import { PendingApproval } from '../onboarding/LockedNode';
import { PairingActivityProvider, usePairingActivity } from '../pairingActivity';
import { createMessageEntrance } from './messageEntrance';
import { LocalNodeSwitch } from '../onboarding/LocalNodeSwitch';
import { PairAnotherNode } from '../onboarding/PairAnotherNode';
import { cameraQrScannerAvailable, scanPairingLinkWithCamera } from '../cameraQrScanner';
import { appPlatform, deviceWord, isIpad, isMacOS, isMobilePlatform, keepsRunningOnClose } from '../platform';
import { DeviceList } from './DeviceList';
import { DeviceApprovals } from '../onboarding/DeviceApprovals';
import type { LiveStoreBackup } from '../onboarding/pairing';
import { approvalMemory, BreakerCard, breakerReason, OwnerApprovals, OwnerApprovalWait, type BreakerReason } from './OwnerApprovals';
import { directPath, limitRefusalText, payPath, type PayPath, unsignedOnOneApproval } from './payOnce';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_BREAKER_RESET, OWNER_DEVICE_FIRST_CONTACT_SELF, OWNER_DEVICE_LOCAL_INVITES, OWNER_DEVICE_LOCAL_SELF, RELATION_ENVELOPE_ID_CAPABILITY, refusalText, weeklyOffer, approveWhere, WEEKLY_BUDGET_TERMS, type ApproveWhere, type ApprovalRequest, type ApprovalView, type DeviceKeysView, type WeeklyOffer } from './ownerApproval';
import { touchSendFirstEnabled } from './touchSendFirst';
import { sendPromptReason } from './sendPrompt';
import { passFits, passFor, refusalBlocks, type DoorPass, type DoorRefusal } from './doorPass';
import { knockInSendEnabled } from './knockInSend';
import { isTestNetworkNode } from './testNetwork';
import { isTestMoney, mainnetBuild, mayBeRealMoney, setMoneyNetwork, TestMoneyMark } from './testMoney';
import { macAwakeText, pauseHoursText, WeeklyBudgetCard, type WeeklyActions } from './WeeklyBudget';
import { HubTrustInfo } from './HubTrust';
import { CopyVersions, VersionRows } from './BuildVersions';
import { pollingSource } from './polling';
import { deliveryPoller } from './deliveryPoll';
import { deliveryRecall } from './deliveryRecall';
import { lookAtClock } from './clockJump';
import { readSpendPreset, saveSpendPreset } from './prefs';
import { WelcomeHome } from './WelcomeHome';
import { pasteOnWelcomeEnabled } from './pasteOnWelcome';
import { ChainNotice } from './ChainNotice';
import { DelayedSkeletonRows, DelayedSpinner } from './DelayedSpinner';
import { StreamFrame, StreamNoteContext } from './StreamFrame';
import { isChainUnavailable, MONEY_NOT_READY, readinessLine, readinessSource } from './readiness';
import { PhoneChats, PhoneIntro } from './PhoneChats';
import { avatarHue, FactsSheet, InPhone, PhoneBar, PhoneTitle } from './phoneParts';
import { BoxPage, LanguagePage, LookPage, PhoneYou, RemoveBox, TechnicalRows, youParent, youTitle, type YouPage } from './PhoneYou';
import { keptCost, rememberCost, wholeCost } from './messageCosts';
import { createPhoneLink, PhoneLinkLine } from './phoneLink';
import { boxCause, boxCauseLine, causeNeedsReopen } from './boxCause';
import { BoxEndButton, boxEndLine, restarting, startHelps, type BoxEnd } from './boxEnd';
import { macSaysOffline } from './macOnline';
import { QuitButton } from './QuitButton';
import { capNumber, fundingGate, fundingSource, hubHere, partnerLine, rememberHub, setWordsElsewhere, wordsSaved, WORDS_NOT_SAVED, type FundingGate } from './fundingGate';
import { WordsFirst } from './FundingGateNote';
import { batch, createComputed, createEffect, createMemo, createResource, createSignal, createUniqueId, For, type JSX, Match, on, onCleanup, onMount, Show, Switch, untrack, useContext } from 'solid-js';
import { Dynamic, Portal } from 'solid-js/web';
import { HEAD_SPIN_TIMEOUT_MS, headChip, headStatus, headStatusShown, headStatusWord, type HeadStatus } from './threadHead';
import { createStore, produce, reconcile } from 'solid-js/store';
import { qrSvg } from '../qr';
import type { Proposal } from './ai';
import { AiTrack, createAiSession } from './AiTrack';
import { betaSpendLimitsEnabled } from './betaSpendLimits';
import { micLineFirst } from './micFirst';
import { amount as fmtAmount, shownTotal, estimatedSats, exactAmount, wholeSats, paidAmount, paidLineAfterRefusal, budgetNote, allIn, clock, day, dayWord, feeCeiling, routingFee, sats, satsWhole, satUnit, shortId, uptime, type Rounding } from './format';
import { ambiguousThousands, amountText, inPaymentBounds, MAX_PAYMENT_MSAT, MIN_PAYMENT_MSAT, parseAmount } from './amountInput';
import { Organism } from './BodyPanel';
import { NodeText, plainLine, SoftDetail, SoftError, SoftLine } from './SoftError';
import { inviteProblem } from './inviteProblem';
import { failedReason, softenError } from './userFacing';
import { hostPart, type HostLine } from '../textMark';
import { DiscoverPanel, FrontDoorEditor } from './Discover';
import { OperatorDetails } from './OperatorDetails';
import { PorchPanel } from './Porch';
import { ContactPanel } from './ContactPanel';
import { onEscape } from './escapeStack';
import { custodyBadge, CustodyBadgeView } from './custody';
import './payPanel.css';
import { CopyButton, NO_CHANNELS, OPEN_MARK, WalletPage, type WalletActions, type WalletTab } from './WalletPage';
import { StarterAutoRequest, starterReadFor } from './StarterBalance';
import { isStarterHub, setStarterHubId, starterHubId } from './starterHub';
import { starterChannels, starterWaitLine } from './starterWait';
import { plainDialFailure } from './dialFailure';
import { ownMacOff, OWN_MAC_OFF_LINES, type OwnMacOff } from './ownMacOff';
import { callAsks as callAsksFor } from './callAsks';
import { artifactActivity, logActivity, loggedActivity, menuSpendNow, openPaymentCards, openPayments, rememberUsable, sameBox, settleCard, spendNow, updatePayment, type LoggedActivity, type SpendNow } from './wallet';
import { INVOICE_PAYMENTS_TARGET, KEYSEND_PAYMENTS_TARGET, sendPrecheck } from './sendPrecheck';
import { bookRemaining, doorQuoteProblem, doorQuoteReader, firstContactWanted, gatedPay, leftToUse, liveGrantLeft, type GrantInput, meetMessageCost, messageCostMsat, messageSendPath, sendsViaBudget } from './sendPath';
import { mobileQrScannerAvailable, scanPairingLink } from '../pairingScanner';
import { answerCost, CALLEE_SIGNALS, calleeMost, callCost, callErrorLine, callPerPaymentMax, CALL_ANSWER, CALL_OFFER, createCallEngine, RECOVERY_CLOSING, type RingSetup, IDLE as CALL_IDLE, shownDropAt, shownPhase, isCallKind, signalCost, stunServer, type CallMedia, type CallView } from './call';
import { CallReportCopy } from './CallReportCopy';
import { createMeetingEngine, declineCost, inviteCost, joinCost, MAX_PARTICIPANTS, MEETING_IDLE, type LegState, type MeetingView, type ShownQuotes } from './meeting';
import { nodeRoutedAudio, nodeRoutedVideo, sealedAudio } from './callFlags';
import { AUDIO_PLAYOUT_DELAY_MS, createCallVideo, trackVideoSource, type VideoStatus } from './callVideo';
import { createNodeRoutedConnection, sealLabelScope, type SealState } from './nodeRoutedConnection';
import { callEndsAt, ENDS_SOON_MS, lastPaidMinute, minutesLeftToGoOn, pressAsk, pressMinutes, renewalMinutes, waitUntilPaid, type MinutesDeps, type MinutesView } from './callMinutes';
import { callEndLine, callTotalMsat, grantUsedHint } from './callEnd';
import { callLines, isCallControlMessage } from './callHistory';
import { hostCallSeal, hostMediaBridge, unavailableMediaBridge } from './mediaBridge';
import { createCallAudio } from './callAudio';
import { admitRoom, leaveRoom, localRoom, localRooms, newRoom, rememberRoom, ROOM_CAPABILITY, ROOM_PAGE, roomName, roomOf, sameRoom, sendRoom, type LegPlan, type LocalRoom } from './room';
import { NewRoomPanel, RoomThread, type RoomSend, type ThreadRead } from './RoomPanel';
import { attachmentOf, type Attachment, blobUrl, duration, FILE_MAX_BYTES, fileNameOf, isVoiceNote, type Recording, startRecording, VOICE_MAX_MS } from './voice';
import { bigEmojiCount, insertEmoji, loadRecent, nextRecent, pickerMove, saveRecent } from './emoji';
import { EmojiPicker } from './EmojiPicker';
import { initials, lastLine } from './trackPreview';
import { hostReadProblem, invoicePaymentHash, NOT_PAYABLE_NOTE, type NotPayable, payeeKnown, plainName, readChatInvoice, requestIn, shortPayee } from './bolt11';
import { provenKeyOf, setProvenKeys } from './provenKeys';
import { CopyInvoice, OwnRequestCard, OwnText, RequestCard, requestFinal } from './RequestCards';
import { boxNowMs, boxOffsetOf, type ChatRequest, createPaymentRecords, endAttempt, heldPayment, heldText, heldWhen, markTriedUnknown, noteAttemptFrom, payingNow, startAttempt, type PaymentRecords } from './paymentRecords';
import { safeImageMime, looksLikeSafeImageName, dataImageUrl } from './frontDoorMedia';
import { personCode } from './personCode';
import type { OpenInvite, InviteOwnAsk, InviteOwnDone, InviteOwnRequest, PaymentReceipt, PaymentRecord, FileSaveResult, InvoiceAmount, InvoiceView, VoiceBlob, OpList, OpView, OperationState, NodeGrantSummary, ParkedView } from './types';
import {
  doorCard,
  gateWords,
  homeostasis,
  membraneLive,
  membraneNode,
  membraneRefused,
  membraneSeed,
  metabolism,
  nodeMetabolism,
  nucleus,
  organismCaps,
  outboundKind,
  type MembraneEntry,
} from './body';
import type { PayWho, Source } from './source';
import {
  denom,
  setDenom,
  setStunPref,
  setStunOff,
  stunOff,
  effectiveStun,
  effectiveStunSource,
  setNodeStun,
  setThemePref,
  stunPref,
  themePref,
  type Denom,
  type ThemePref,
} from './prefs';
import { markVerified, petnameClash, petnameOf, petnameShownOf, petnameTakenByOther, reconcileKeyChange, setPetname, shortFingerprint, verifyState } from './petnames';
import { addRequest, addRequestToken, inviteText, pasteKind, readAddRequest, readInviteText, readOwnName, rememberOwnName, type AddRequestProblem } from './addRequest';
import { ACCEPT_WAIT_MS, meetState, quoteCost } from './meetState';
import { PersonCode } from './CodeToCompare';
import { addressKind, addressNote, addressRefusal, startAddress, usableAddress } from './inviteAddress';
import { recipientOffline, refusalLine, type Reach } from './offlineWords';
import { createTailscaleWatch, TailscaleHelp } from './TailscaleHelp';
import type { ContactReach } from './source';
import { anyInviteWaiting, decideKnownFrom, decideKnownLater, forgetInvite, invitePending, knownUndecided, markReached, nameInvitedContact, notReachedSinceInvite, rememberAccepted, rememberInvite, sentInviteName, takeJoined, type JoinSign } from './inviteJoin';
import { ownNames, selfNameClash, setOwnNames, setSelfNames, shownSelfName } from './selfName';
import { isPersonMuted } from './mutedPeople';
import {
  ADMISSION_MAX_MSAT,
  applyDelivery,
  applyLive,
  asActionError,
  peerNotReadyMessage,
  quoteProblemMessage,
  admissionCopy,
  undeliveredCopy,
  appRoomLeft,
  budgetStand,
  roomSkipFor,
  sendStopsAt,
  firstBudgetDefault,
  costToSend,
  deliveryFromReceipt,
  sentFileMessage,
  freshness,
  isBudgetStop,
  isOutgoing,
  isPorchKind,
  mergeMessages,
  needsApproval,
  nodePill,
  type PillStatus,
  peerName,
  peerKnownName,
  peerAvatarName,
  peerPlainName,
  paidRefusedLine,
  claimedName,
  sentMessage,
  spendLine,
  streamItems,
  type StreamItem,
  trackKey,
  trackOf,
  type BudgetStand as BudgetStandT,
  type Deliveries,
  type Threads,
  type Unread,
  priceBreakdown,
  messagePerPaymentMax,
  grantPaymentMax,
  firstContactSend,
  strangerName,
} from './state';
import type {
  CallQuote,
  AdmissionPrice,
  PrePaymentRefusals,
  OwnerContactApproval,
  FirstContactQuote,
  FundingAsk,
  FundingStatus,
  Introduction,
  Doorstep,
  SponsorKit,
  SponsorOwnerApproval,
  SponsorCandidate,
  SponsorStatus,
  ActionError,
  SendReceipt,
  Artifact,
  BudgetRow,
  BudgetView,
  BoxBudgetView,
  Delivery,
  DoorCard,
  EnergyRead,
  LinkState,
  Message,
  NodeOverview,
  Peer,
  PresetId,
  PriceQuote,
  PaymentQuote,
  Room,
  RoomQuote,
  SpendView,
  DeviceView,
  TrackRef,
  Undelivered,
  WalletOverview,
} from './types';

/** How often each panel re-reads while the shell is open. Peers and balance have no live event. */
const REFRESH_MS = { overview: 10_000, peers: 15_000, wallet: 20_000, rooms: 30_000, door: 30_000, energy: 30_000, membrane: 30_000, clock: 5_000, spend: 3_000 } as const;

type Props = {
  /** The host's own word: this app started the box on this computer and it still runs. Absent: not known. */
  boxStartedHere?: boolean;
  onWatchSamples?: (read: (() => WatchSamples) | null) => void;
  watchUpdates?: WatchUpdates;
  watchError?: string | null;
  /** This app runs its box on this Mac as the owner device (host `local_owner`). */
  localOwner?: boolean;
  remote?: boolean;
  /** This app runs no box on this computer, only connects to one elsewhere: this Mac is never offered in its place. */
  remoteOnly?: boolean;
  /** AuthMode::Local (rc7 fallback), independent of transport location. */
  localApproval?: boolean;
  spendScoped?: boolean;
  /** An Android or iOS build: no node of its own, so no local-node state in the pill. */
  phone?: boolean;
  /** The remote node's display label from its pairing link, if any. */
  hostedBy?: string | null;
  retryAfterSecs?: number | null;
  offline?: JSX.Element;
  /** When this box last answered (unix ms); null when not known. */
  lastSeen?: number | null;
  onReconnect?: () => Promise<void>;
  source: Source;
  /** Setup completed for this trust boundary: keep the shell mounted. */
  active: boolean;
  /** Transient connection readiness, independent of shell visibility. */
  live?: boolean;
  /** When the status read last reached the node, and its round trip (the connection card). */
  nodeAnswer?: NodeAnswer | null;
  /** One status read (the connection card's Check now); reuses one in flight. */
  onCheckNode?: () => Promise<void>;
  /** A Check now read is in flight (held in App). */
  checkingNode?: boolean;
  /** The node is locked (for the connection card's wording). */
  nodeLocked?: boolean;
  ready: boolean;
  /** The box this app started has ended by itself (the host saw its process go). */
  boxStopped?: boolean;
  /** What becomes of it: being started again, or why not. */
  boxEnd?: BoxEnd | null;
  onStartBox?: () => Promise<void>;
  /** The box on this computer's live stores and Time Machine (`NodeStatus.live_store_backup`). */
  liveStoreBackup?: LiveStoreBackup | null;
  error: string | null;
  /** The pill's own ready/error, debounced in App so one missed status read does not flip it. */
  pillStatus?: PillStatus;
  ownId: string | null;
  /** Typed and unsent text, held by the app so it outlives this shell; a shell alone holds its own. */
  drafts?: ChatDrafts;
  /** First-run content shown in the centre until `active`. */
  firstRun: JSX.Element;
  /** Receive / fund UI for the Wallet panel. */
  fund?: (source: Source, blocked: () => boolean, gate: () => FundingGate) => JSX.Element;
};

/** A draft the AI track prepared for one peer's composer. Applied once. */
export type Prefill = {
  seq: number;
  key: string;
  mode: 'message' | 'pay' | 'request';
  text: string;
  sats: number | null;
  /** Put back from an Unsent card: only into an empty box; the card ends when applied. */
  unsentId?: string;
};

/**
 * A composer's message box, as the send queue sees it. The queue gives text
 * back only into the same composer instance, on the same track, untouched
 * since the press; anything else becomes an Unsent card on its own track.
 */
export type SendBox = { id: number; key: () => string; revision: () => number; draft: () => string; setDraft: (text: string) => void; note: () => string | null; setNote: (text: string) => void };
/** Where a press was made: the composer instance and its revision then. */
export type PressedAt = { box: number; revision: number };
export type SendQueue = {
  /** One queue for the whole app, in press order, whichever composer pressed. */
  enqueue: (job: () => Promise<void>) => Promise<void>;
  /** A queued or approved message must not go out now (an earlier result is open). */
  held: () => boolean;
  /** Why a new press must wait (an unknown payment result, until checked), or null. */
  blocked: () => string | null;
  /** One settled message send: the hold, the text's way back, the note, the announcement. */
  settled: (r: Outcome<unknown>, track: TrackRef, text: string, at: PressedAt) => void;
  /** Its turn came while held: its bubble becomes "Waiting for payment check". */
  holdBack: (track: TrackRef, bubble: string, text: string) => void;
  /** Its turn came, but what it was approved for no longer holds: its bubble becomes a "Not sent" card with `reason`. */
  withdraw: (track: TrackRef, bubble: string, text: string, reason: string) => void;
  attach: (box: SendBox) => () => void;
  live: () => { text: string; seq: number };
};

/** Names each set of call buttons, so a Ring set-up shows only where it was pressed. */
let callButtonsSeq = 0;

/** The result of one action: its value, or why it did not happen. */
type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };

/**
 * What the conversation can do. Messages pay inside the owner's budget; every
 * other spending call is refused by the host outside the ten-minute window.
 */

export type Actions = {
  remote?: () => boolean;
  localApproval?: () => boolean;
  spendScoped?: () => boolean;
  moneyBlocked: () => boolean;
  /** The box is not reachable right now: what is held waits for the connection, not for payments. */
  linkDown?: () => boolean;
  /** The box's contacts list has them as connected. */
  connected?: (peer: string) => boolean;
  /** What is known about them now, for words about an earlier refusal (`offlineWords`). */
  reach?: (peer: string) => Reach;
  /** The request was made (open, or pending at the node), with the host's ids for it (#227). */
  approve: (callPeerOrBudget?: string | number) => Promise<ApprovalResult>;
  lock: () => Promise<void>;
  /** Withdraw the pending request at the node. */
  cancelSpend: () => Promise<void>;
  /** Withdraws the waiting node request; true only when the box answered that it is withdrawn. */
  withdrawSpend?: () => Promise<boolean>;
  /** Bumped each time the owner's Cancel request succeeds: waits bound to a node request end with it. */
  spendCancels: () => number;
  /** This Mac's Touch ID approvals, as last read. */
  device: () => DeviceView | null;
  /** The box runs on this computer and cannot approve with Touch ID: why, in the host's words (`ownMacOff`). */
  ownMacOff?: () => OwnMacOff | null;
  /** What the host says of this computer's own box after its start (`box_end`), and its one press. */
  boxEnd?: () => BoxEnd | null;
  startBox?: () => Promise<void>;
  appQuit?: () => Promise<void>;
  /** A key-change pause the box reported, unix ms; null without one. */
  approvalsPausedUntil?: () => number | null;
  registerDevice: () => Promise<void>;
  /** Touch ID approvals live in Settings → Node; other places link there. */
  openNodeSettings?: () => void;
  /** The Budget tab, where each contact's daily budget is changed. */
  openBudget?: () => void;
  /** Opens New with an invite for this person filled in (nothing is made until its own presses). */
  openInviteFor?: (peer: string) => void;
  /** The node approves spending and first contact from an enrolled owner device (owner_device_approval_v1). */
  ownerDeviceApproval?: () => boolean;
  cancelDevice: () => Promise<void>;
  /** One contact's envelope, signed with Touch ID. */
  approveContact: (peer: string, perActMsat: number | null) => Promise<TouchApproval>;
  /** The newest budget read applied (a stamp taken when the read started); see TouchApproval.readsFrom. */
  budgetReadApplied: () => number;
  /** An action's own response cleared the stamp and the read it started is still out: resolves when that read lands; else null. */
  followUpRead: () => Promise<void> | null;
  /** The contact the node last refused for having no envelope (`grant_no_envelope`). */
  noEnvelopeFor: () => string | null;
  /** This box refused this device's own approval: it can't take one over remote access,
   * or its device approvals are off. Held until the device status changes. */
  deviceApprovalRefused?: () => boolean;
  /**
   * Why a send to `peer` cannot start from this phone, or null. A phone paired
   * to a box (not the owner) whose token has no `spend`, with no node grant and
   * no live envelope for this contact, is refused by the box on every send, even
   * a free one, and it cannot approve spending itself over remote access.
   */
  sendGate?: (peer: string) => string | null;
  /**
   * Why a call cannot start from this phone, or null: the send gate's phone, or
   * (node-routed calls) no live grant to carry one. Call, Ring and the approval
   * sheet all wait on it: the phone cannot approve spending itself.
   */
  callGate?: () => string | null;
  /**
   * The box runs its own Lightning and has no channel at all, so nothing it sends can be paid.
   * A message stops at the press, before any approval is asked.
   */
  sendNoChannel?: () => boolean;
  /** Reads the wallet again, so `sendNoChannel` is the box's answer now and not a poll ago. */
  walletAgain?: () => Promise<unknown>;
  /** Opens the page that says what the box still lacks. The wallet is read again on the way. */
  seeMissing?: () => void;
  reconcile: () => Promise<Outcome<string>>;
  pendingRevision: () => number;
  /** The owner's one approval for a daily total (B2). */
  /** The host took the approval (open, or waiting at the node), with its ids (#227). */
  approveBudget: (ceilingMsat: number, preset: PresetId) => Promise<ApprovalResult>;
  setBudget: (target: string, room: boolean, limitMsat: number) => Promise<Outcome<unknown>>;
  pauseAll: () => Promise<void>;
  /** Payments resumed (or the resume waits at the node), with its ids (#227). */
  resume: () => Promise<ApprovalResult>;
  send: (t: TrackRef, text: string, maxMsat: number, firstContactMsat?: number, sendingId?: string) => Promise<Outcome<unknown>>;
  /** Puts a message in the stream as "Sending · up to N" before its send runs; `send` replaces it. */
  beginSending: (t: TrackRef, text: string, capMsat: number, waiting?: boolean | 'allowed') => string;
  /** Takes a "Sending" bubble away when its send never ran (nothing was dispatched); `send` does this itself otherwise. */
  dropSending: (t: TrackRef, id: string) => void;
  /**
   * A waiting bubble: `null` hands it to the send path (it becomes "Sending");
   * a reason ends it before anything was dispatched, kept whole as Unsent;
   * an empty reason drops it (its words went back to the box).
   */
  settleWaiting: (t: TrackRef, id: string, reason: string | null) => void;
  /** An Unsent card's text back into its own track's box (empty box only). */
  restoreUnsent: (t: TrackRef, id: string) => void;
  discardUnsent: (t: TrackRef, id: string) => void;
  /** The one app-level send queue (it outlives any composer). */
  queue: SendQueue;
  /** A message that did not go and paid nothing, kept whole on its track. */
  keepUnsent: (t: TrackRef, text: string, reason: string) => void;
  /** The words typed in each chat and not sent, kept above the composer (`chatDrafts.ts`). */
  drafts?: ChatDrafts;
  /**
   * Retry a paid, undelivered message through its own journal record. With
   * `approvedMsat`, the owner approved that price because admission may be due again.
   */
  retryDelivery: (t: TrackRef, artifactId: string, approvedMsat?: number) => Promise<Outcome<unknown>>;
  /** Stop retrying a paid, undelivered message. Dispatches nothing. */
  stopRetrying: (t: TrackRef | null, pendingId: string | null) => Promise<Outcome<string>>;
  /** The door card: a stranger's signed quote, or null when the node cannot give one. */
  doorQuote: (peer: string) => Promise<FirstContactQuote | null>;
  /** VITE_KNOCK_IN_SEND: dial a read card's node (pays nothing). An error message, or null when dialled. */
  dialDoor: (step: Doorstep) => Promise<string | null>;
  /** VITE_KNOCK_IN_SEND: the first send to this read card finished; price it live from now on. */
  doorOpened: (peer: string) => void;
  /** Opens Discover, where a contact's card link is read. */
  openDiscover: () => void;
  /** Whether this contact's read card still waits for its first send (not opened by any send yet). */
  doorPending: (peer: string) => boolean;
  /** A door total this contact's node refused before paying (msat), or null. Kept per contact for the app's life, not per open chat. */
  doorRefusedFor: (peer: string) => number | null;
  /** The refusal itself, with the sequence number a Try-again pass binds to. */
  doorRefusal: (peer: string) => DoorRefusal | null;
  /** Records (msat) or lifts (null) the refused door total for one contact. */
  setDoorRefused: (peer: string, msat: number | null) => void;
  ownerRequest: (peer: string, cap: number, budget: number) => Promise<Outcome<OwnerContactApproval | null>>;
  ownerStatus: (id: string, recipient?: string, maxMsat?: number) => Promise<Outcome<OwnerContactApproval>>;
  /** Our node already holds an E2EE session with this contact: it admitted them, so a new client needs no first-contact approval. */
  knownAtNode?: (peer: string) => boolean;
  /** Owner approval v1 (requester side): ask for an approval on the owner's other device, and read it back. */
  approvalRequest: (request: ApprovalRequest) => Promise<Outcome<ApprovalView>>;
  approvalStatus: (opId: string) => Promise<Outcome<ApprovalView>>;
  /**
   * Node #696: where spending waits on the box, ask for a weekly budget an
   * owner device approves once (this Mac itself when it is the box's only
   * owner device). Null keeps today's card.
   */
  weeklyOffer?: () => WeeklyOffer | null;
  /** This Mac on its own box could approve its own weekly budget, and nothing lets the app pay yet. */
  weeklyNeeded?: () => boolean;
  /** A Mac's own box whose weekly budget this Mac approves itself: that one approval covers every send, never a contact's. */
  weeklyBox?: () => boolean;
  /** Where this device's approval request can be approved (owner devices by name). */
  approveWhere?: () => ApproveWhere | null;
  weeklyAsk?: WeeklyActions['weeklyAsk'];
  weeklySelfApprove?: WeeklyActions['weeklySelfApprove'];
  weeklyPrompts?: WeeklyActions['weeklyPrompts'];
  weeklyOpen?: WeeklyActions['weeklyOpen'];
  /**
   * Node #818: the node takes the box's only owner device approving its own
   * first contact. Whether this request is one is the node's `self_approval`.
   */
  firstContactSelfOffered?: () => boolean;
  /** This device is known to be the box's only owner device (copy only; the node decides). */
  firstContactSelfLikely?: () => boolean;
  /** Called only from the composer's Send, with exactly the pressed contact and cap. */
  firstContactSelfApprove?: (opId: string, approvalMessage: string, recipient: string, maxMsat: number, budgetMsat?: number) => Promise<Outcome<OwnerContactApproval>>;
  /** The press behind a self approval in progress no longer stands (left, edited): the host posts nothing after this. */
  firstContactSelfWithdraw?: () => void;
  /** This Mac's own box lets a contact in with one Touch ID on a first message: the step for a file or a call is that message. */
  ownMacContactFirst?: () => boolean;
  /** After weeklyOpen: the console request it withdrew (`from`) and the request it made inside the budget (`to`). */
  weeklyHandoff?: () => { from: string; to: string } | null;
  /** The node offers device-approved breaker resets (sub-flag) on this remote pairing. */
  breakerResetOffered?: () => boolean;
  /** Re-read the budget and its grant (after a reset). */
  refreshBudget?: () => void;
  ownerCancel: (id: string) => Promise<void>;
  /** Create an invoice for an exact msat amount (never rounded here). */
  invoice: (t: TrackRef, msat: number, note: string) => Promise<Outcome<unknown>>;
  /** The host's read-only decode of an invoice: the only payee and amount shown. */
  readInvoice: (bolt11: string) => Promise<Outcome<InvoiceAmount>>;
  /** A new object each time a pending result was checked. */
  lastCheck: () => object | null;
  /** Read only: the box's own payment record for each of these invoices. */
  paymentRecords: (bolt11: string[]) => Promise<PaymentRecord[]>;
  /** `maxMsat`: the cap a review already showed, sent as is; without one, the all-in cap. */
  /** `payee`: the host's decode the review showed, so the Touch ID text can name a proven contact. */
  pay: (t: TrackRef, bolt11: string, msat: number, maxMsat?: number, payee?: string) => Promise<Outcome<PaymentReceipt>>;
  /** How a request is paid from here (payOnce.ts); absent keeps today's path. */
  payPath?: () => PayPath;
  /** The host holds an open spend record (its budget read says so); undefined until it says. */
  hostHolds?: () => boolean | undefined;
  /** Why a request cannot be paid from here, when `payPath` says it cannot. */
  payCannotText?: () => string;
  /** This app runs its box on this Mac (payOnce.ts): only what that box can do is offered. */
  oneMac?: () => boolean;
  keysend: (t: TrackRef, pubkey: string, msat: number, memo: string, maxMsat?: number) => Promise<Outcome<PaymentReceipt>>;
  /** A payment refused with no card, and its chat no longer on screen to say so: a card there after all. */
  paymentRefusedElsewhere: (t: TrackRef, error: ActionError) => void;
  file: (t: TrackRef, file: File, maxMsat: number, firstContactMsat?: number) => Promise<Outcome<unknown>>;
  /** Read-only: a playable URL for a voice note in the thread. Never pays. */
  voiceUrl: (messageId: string) => Promise<string>;
  /** Read-only: fetch a received file (refuses over 1.4 MB). */
  fileFetch: (messageId: string) => Promise<VoiceBlob>;
  /** Save a received file via the native dialog. Never auto-saves. */
  fileSave: (messageId: string) => Promise<FileSaveResult>;
  /** Read-only: what calling this contact costs. */
  callQuote: (peer: string) => Promise<Outcome<CallQuote>>;
  /** Place a call after the price was shown. */
  /**
   * Only for a Ring button's own click: that tap is the consent to a hold within the ceiling the
   * button showed, so the app may confirm such a hold itself. Anything else that ever places a
   * call (an assistant, a link, a notification) must not use this action.
   */
  placeCallByRing: (peer: string, media: CallMedia, quote: CallQuote, startedFrom?: string) => void | Promise<void>;
  /** Cancel the Ring set-up `id` (its call is not up yet): nothing is sent after it. Another set-up is left alone. */
  cancelPlacing?: (id?: number) => void;
  callActive: () => boolean;
  /** Read-only, display only: the current node grant for the call confirm's contact-budget line; null when unknown or stale. */
  callGrant?: () => NodeGrantSummary | null;
  /** Display only: without a grant for calls, what a Ring press leads to (`live`), or why it can only fail. Null when not known. */
  callAsks?: () => { words: string; live: boolean } | null;
  /** Display only: the call limit (minutes) this box pinned on a reservation earlier this session; null when not seen. */
  callLimitMinutes?: () => number | null;
  /** The same route reading the call engine uses: true on a known direct channel, false routed, null unknown. */
  callDirect?: (peer: string, quote: CallQuote) => boolean | null;
  /** Our node keeps an admitted call after its grant ends (`call_continuity_v1`). */
  callContinuity?: () => boolean;
  /** Read-only: the spend bounds the box reports (`spend_bounds_v1`), for sizing a call before Ring. */
  spendBounds?: () => ReportedBounds;
  /** When a contact's budget can hold a call again, after its one approval did not lift it (`contactUntil`); null otherwise. */
  contactUntil?: (peer: string, q: CallQuote) => number | null;
  /**
   * The engine's one Ring set-up (`RingSetup`), read by every call button (header, thread call back):
   * while it lives, no button starts another. `startedFrom` names the buttons that show "Calling…" and Cancel.
   */
  ringSetup?: () => RingSetup | null;
  /** A Ring confirm to open again for this contact after an approval; taken once by its call button. */
  ringAgainFor?: () => { peer: string; media: CallMedia } | null;
  ringAgainTaken?: () => void;
  /** Our node renews a call's hold as it goes on (`call_hold_renew_v1`): the first hold is not the whole call. */
  callHoldRenew?: () => boolean;
  /** The most minutes one call may last in all, where the app knows it. */
  callMostMinutes?: () => number | null;
  /** Why no call to this contact can start as things are, or null. */
  ringNever?: (peer: string, q: CallQuote | null) => string | null;
  /** The live weekly budget's own per-payment limit is below this call: what it allows and what the call can take. Ring asks for a new one. */
  weeklyShort?: (peer: string, q: CallQuote) => { allowsMsat: number; mostMsat: number } | null;
  /** What this app's own daily limit for a contact still lets a call take; null without one. */
  appLeftFor?: (peer: string) => number | null;
  /** What this app may still pay in all, today and this week; null before it is known. */
  appAllLeft?: () => number | null;
  /** Budget, on this contact's limit, with what a call of `mostMsat` needs filled in; null when the limit cannot usefully go up. */
  appLimitFor?: (peer: string, mostMsat: number) => (() => void) | null;
  callView?: () => CallView;
  /** Open the meeting planner with this contact picked. Pays nothing. */
  planMeeting: (peer: string) => void;
};

let artifactSeq = 0;

/** An artifact before it has an id; `at` defaults to now. Distributes over the union. */
type NewArtifact = Artifact extends infer A ? (A extends Artifact ? Omit<A, 'id' | 'at'> & { at?: number } : never) : never;

/** Chat list previews start this long after the contacts load (startup reads go first). */
const PREVIEW_DELAY_MS = 1500;
/** A price request their box refused for asking too often (HTTP 429) says when to ask
 *  again: that wait in ms, at most 30 s (10 s when it names none). Anything else: null. */
export const quoteRetryAfterMs = (error: unknown): number | null => {
  const text = String((error as { message?: unknown } | null)?.message ?? error);
  if (!/\(429\)/.test(text)) return null;
  const secs = /retry in (\d+) s/.exec(text);
  return Math.min(30, secs ? Number(secs[1]) : 10) * 1000;
};

/** How long "Later" on the weekly card holds at most: one week. */
const WEEKLY_LATER_MS = 7 * 86_400_000;

export function ControlCenter(props: Props) {
  /** "Ring ikke" on this device, and the limit on repeated calls from one person (UX-RT 467). */
  const doNotRing = createDoNotRing();
  const repeatRings = createRepeatRings();
  /** Asked only for incoming calls: the first ask of a call records it. */
  const repeatQuiet = (peer: string, callId: string) => repeatRings.quiet(peer, callId);
  const notifications = isTauri() ? createMessageNotifications({ mobile: isMobilePlatform(), ios: appPlatform() === 'ios', callsQuiet: () => doNotRing.on() }) : null;
  // The Mac menu-bar item (shown while the window is hidden) can turn it on for an hour, or end it.
  if (isTauri() && keepsRunningOnClose()) linkDoNotRingToMenuBar(doNotRing, { invoke: (cmd, args) => invoke(cmd, args), listen: (event, handler) => listen(event, handler) });
  const micOffer = createMicOffer({
    enabled: macSettingsButton(),
    getUserMedia: openCapture,
  });
  onMount(() => { void notifications?.checkPermission(); });
  onCleanup(() => notifications?.dispose());
  const phoneLayout = createPhoneLayout();
  const phoneShell = () => props.active && phoneLayout();
  /** Someone written to by card, for whom New opens with an invite filled in. */
  const [inviteFor, setInviteFor] = createSignal<string | null>(null);
  const [startJob, setStartJob] = createSignal<'added' | 'paste' | null>(null);
  const phoneGuard = createPhoneNavigationGuard(phoneShell);
  const [phoneTab, setPhoneTab] = createSignal<PhoneTab>('chats');
  let phoneList: HTMLElement | undefined;
  let phoneOpener: HTMLElement | null = null;
  const phoneBack = () => {
    setTrack(null);
    queueMicrotask(() => { if (phoneOpener?.isConnected) phoneOpener.focus(); else phoneList?.focus(); });
  };
  let callPanel: HTMLElement | undefined;
  const [now, setNow] = createSignal(Date.now());
  const [overview, setOverview] = createSignal<NodeOverview | null>(null);
  // Which contact is the starter hub, by the id the box's overview passes on (none: nobody is).
  createEffect(() => { const o = overview(); if (o) setStarterHubId(o.starter_hub_node_id); });
  const [overviewConfirmed, setOverviewConfirmed] = createSignal(false);
  const [readinessRefused, setReadinessRefused] = createSignal(false);
  const moneyBlocked = () => !live() || readinessRefused() || overview()?.money_ready === false;
  // The node's own STUN responder, if `/status` reports one (offered in Settings).
  const ownStun = createMemo<OwnStun | null>(() => {
    const o = overview();
    return o?.stun_port && o.stun_source === 'own'
      ? { port: o.stun_port, url: o.stun_url ?? null } : null;
  }, null, { equals: (a, b) => a?.port === b?.port && a?.url === b?.url });
  let overviewRevision = 0;
  const dropOverviewCapabilities = () => {
    if (!touchSendFirstEnabled()) return;
    overviewRevision += 1;
    setOverviewConfirmed(false);
  };
  const live = () => props.active && (props.live ?? (props.ready && !props.retryAfterSecs));
  const polling = pollingSource(() => props.source, live, () => props.remote === true);
  createEffect(() => { if (live()) polling.resume(); });
  onCleanup(polling.close);
  const readySource = readinessSource(() => polling.source, moneyBlocked, () => {
    overviewRevision += 1;
    if (touchSendFirstEnabled()) setOverviewConfirmed(false);
    setReadinessRefused(true);
    setOverview((old) => old ? { ...old, money_ready: false, readiness: null } : old);
  });
  // A paired device or sample data has no record of the box's recovery-words check:
  // only the device that ran the setup holds it (fundingGate.ts). Where the money may
  // be real, a box elsewhere is held too, and the person says it themselves.
  const wordsExempt = () => props.source.mode === 'sample' || (props.remote === true && isTestMoney());
  createEffect(() => setWordsElsewhere(props.remote === true));
  onCleanup(() => setWordsElsewhere(false));
  // Every funding call (address, deposit, starter ask, invoice) passes the channel-partner, words and beta-cap guards.
  const source = fundingSource(() => readySource, () => ({ nodeId: ownId(), exempt: wordsExempt(), wallet: walletKnown() && !errors.wallet ? wallet() : null }));
  // The owner's own public box name: a contact's self-chosen name may never pass for it (selfName.ts).
  // Read once each time the box comes up; a box without a front door simply has none.
  // A memo, so this runs when the link comes up, not on every live tick.
  const linkUp = createMemo(() => !!live());
  // The name belongs to one box. When the link comes up on ANOTHER box, the old box's name is cleared
  // before the read, so a read that fails (a box with no front door) leaves none, not the old one.
  // On the same box it stays until the read answers: a reconnect must not open a gap.
  let ownNamesBox = '';
  createEffect(on([linkUp, () => ownId()], ([up, id]) => {
    if (!up) return;
    const box = id.toLowerCase();
    if (box !== ownNamesBox) { setOwnNames([]); ownNamesBox = box; }
    void Promise.resolve().then(() => source.frontDoorMine()).then((c) => { if (ownNamesBox === box) setOwnNames([c?.profile?.display_name]); }).catch(() => {});
  }));
  const relationEnvelopeIdCapable = () => {
    if (!touchSendFirstEnabled()) return false;
    if (!overviewConfirmed() || !!errors.overview || !live()) return false;
    const o = overview();
    const current = props.ownId?.toLowerCase() ?? '';
    if (!o || !current || !o.node_id || o.node_id.toLowerCase() !== current) return false;
    // An onboarding flag: only on a node that reports a test network.
    if (!isTestNetworkNode(o.network)) return false;
    return o.capabilities?.includes(RELATION_ENVELOPE_ID_CAPABILITY) === true;
  };
  // The onboarding flags run only on a node whose own overview reports a test
  // network (src/control/testNetwork.ts); the build label alone is not enough.
  const onTestNetworkNode = () => isTestNetworkNode(starterReadFor(ownId(), overview()).network);
  // Test money or real money: only the box's own reported network, read for this box.
  createEffect(() => setMoneyNetwork(ownId(), starterReadFor(ownId(), overview()).network));
  onCleanup(() => setMoneyNetwork(null, null));
  const knockFold = () => knockInSendEnabled() && onTestNetworkNode();
  const reconnect = () => {
    if (touchSendFirstEnabled()) dropOverviewCapabilities();
    return props.onReconnect?.();
  };
  // Only owner-authenticated /status supplies the node's STUN URL and source.
  createEffect(() => {
    const o = overview();
    const url = o?.stun_url ?? '';
    setNodeStun(stunServer(url).length ? url : null, o?.stun_source ?? null);
  });
  onCleanup(() => setNodeStun(null));
  const [peers, setPeers] = createSignal<Peer[]>([]);
  /** The box whose answer the contact list is (its id when the read was asked). */
  const [peersFrom, setPeersFrom] = createSignal('');
  // Self-chosen names are read from the peer list, wherever a name is shown (selfName.ts).
  createEffect(() => setSelfNames(peers()));
  const [peersLoaded, setPeersLoaded] = createSignal(false);
  const [rooms, setRooms] = createSignal<Room[]>([]);
  const [recentCallPeers, setRecentCallPeers] = createSignal<string[]>([]);
  // Cache settled/in-flight reads for this shell/source. Reconnects and peer
  // refreshes reuse them; a live call replaces even a cached negative result.
  const callHistory = new Map<string, Promise<boolean>>();
  const callHistoryNewest = new Map<string, number>();
  const knownCallPeers = new Set<string>();
  const [callHistoryRevision, setCallHistoryRevision] = createSignal(0);
  const noteCallHistory = (id: string) => {
    knownCallPeers.add(id);
    callHistory.set(id, Promise.resolve(true));
    setRecentCallPeers(ids => ids.includes(id) ? ids : [...ids, id]);
  };
  const reconcileCallHistory = () => {
    // A fresh websocket does not replay missed messages. Recheck only history
    // newer than the last completed negative read; retain every positive result.
    for (const id of callHistory.keys()) if (!knownCallPeers.has(id)) callHistory.delete(id);
    setCallHistoryRevision(value => value + 1);
  };
  const peerHasCall = (id: string): Promise<boolean> => {
    const cached = callHistory.get(id);
    if (cached) return cached;
    const cutoff = callHistoryNewest.get(id);
    let newest = cutoff ?? -Infinity;
    const read = (async () => {
      let before: number | undefined;
      while (phoneShell() && live()) {
        const page = await source.messages(id, before);
        if (before === undefined) newest = Math.max(newest, ...page.map(m => m.timestamp));
        if (page.some(m => isCallKind(m.kind))) return true;
        const oldest = Math.min(...page.map(m => m.timestamp));
        if (!page.length || !Number.isFinite(oldest) || (cutoff !== undefined && oldest <= cutoff) || (before !== undefined && oldest >= before)) return false;
        before = oldest;
      }
      throw new Error(tr('caCallHistoryReadInterrupted'));
    })();
    callHistory.set(id, read);
    void read.then(hasCall => {
      if (callHistory.get(id) !== read) return;
      if (hasCall) knownCallPeers.add(id);
      else callHistoryNewest.set(id, newest);
    }, () => { if (callHistory.get(id) === read) callHistory.delete(id); });
    return read;
  };
  const [phoneCallPeers] = createResource(
    () => phoneShell() && live() ? { ids: peers().map(p => p.node_id.toLowerCase()), all: phoneTab() === 'calls', revision: callHistoryRevision() } : false,
    async ({ ids, all }) => {
      const found: string[] = [];
      for (const id of ids) {
        try { if (await peerHasCall(id)) found.push(id); }
        catch { /* Failed reads are retryable, never cached as no history. */ }
        // Startup only answers "has any call?". Enumerate the rest on demand.
        if (found.length && !all) break;
        if (!phoneShell() || !live()) break;
      }
      return found;
    },
  );
  const callPeers = createMemo(() => [...new Set([...(phoneCallPeers() ?? []), ...recentCallPeers()])]);
  const [members, setMembers] = createStore<Record<string, string[]>>({});
  let watchOverviewAt = 0;
  let watchWalletAt = 0;
  let paymentFailures = 0;
  const [wallet, setWallet] = createSignal<WalletOverview | null>(null);
  const [link, setLink] = createSignal<LinkState | null>(null);
  const seenEntrances = new Set<string>();
  const [threads, setThreads] = createStore<{ t: Threads; unread: Unread; fresh: Record<string, true> }>({ t: {}, unread: {}, fresh: {} });
  /**
   * Each chat's CURRENT history read (the latest attempt only): only a read that
   * succeeded may say "no messages"; a reopen or reconnect starts pending again.
   */
  const [threadRead, setThreadRead] = createStore<Record<string, ThreadRead>>({});
  const readRevision: Record<string, number> = {};
  let readSeq = 0;
  /** Runs one history read for `key`, recording pending → ok | failed for this attempt only. */
  /** Each chat's read error, for its current read only (never another chat's, never an older read's). */
  const [threadError, setThreadError] = createStore<Record<string, string | undefined>>({});
  const readThread = async <T,>(key: string, run: () => Promise<T>, apply: (v: T) => void) => {
    const rev = ++readSeq;
    readRevision[key] = rev;
    setThreadRead(key, 'pending');
    setThreadError(key, undefined);
    let value: T;
    try {
      value = await run();
    } catch (e) {
      // Only the current read may say it failed, and only it sets the error.
      if (readRevision[key] !== rev) return;
      const error = asActionError(e);
      setThreadRead(key, 'failed');
      setThreadError(key, error.code === 'not_ready' ? undefined : error.message);
      return;
    }
    // Messages an older read brought are still merged; only the current read sets the state.
    apply(value);
    if (readRevision[key] !== rev) return;
    setThreadRead(key, 'ok');
    setThreadError(key, undefined);
  };
  props.onWatchSamples?.(() => {
    const at = Date.now();
    return watchSamples({ ready: props.ready, locked: false,
      overview: at - watchOverviewAt <= 30_000 ? overview() : null,
      wallet: at - watchWalletAt <= 45_000 ? wallet() : null,
      unread: threads.unread, paymentFailures });
  });
  onCleanup(() => props.onWatchSamples?.(null));
  const [track, setTrack] = createSignal<TrackRef | null>(null);
  /**
   * The chat that is open, or was last: what the chat's page reads instead of `Show`'s own accessor, which raises once
   * the chat is closed. A press (Send) reads the page's properties outside any page, and some of those reads stay alive
   * after it; they wake when the chat goes, and one that raised there stopped the page half way taken down.
   */
  const openTrack = createMemo<TrackRef>((was) => track() ?? was, { kind: 'new' });
  // The app opens where it was left: the last person or room, not an empty chat.
  createEffect(() => {
    const t = track();
    const node = ownId();
    if ((t?.kind === 'peer' || t?.kind === 'bound') && node) writeLastTrack(node, t);
  });
  const [quote, setQuote] = createSignal<PriceQuote | null>(null);
  /** Why the price read failed, as it came: the words are worked out when they are shown. */
  const [quoteError, setQuoteError] = createSignal<{ error: unknown } | undefined>();
  let quoteRead = 0;
  const loadPrice = async (t: TrackRef) => {
    if (!track() || trackKey(track()!) !== trackKey(t)) return;
    const read = ++quoteRead;
    const asked = askNow();
    setQuote(null);
    setQuoteError(undefined);
    try {
      const q = await source.priceQuote((t as { id: string }).id);
      // An answer for a chat that was left, or for an older read, is old news: nothing is taken from it.
      if (read !== quoteRead || !track() || trackKey(track()!) !== trackKey(t)) return;
      if (recipientOffline(q.send_unavailable)) sawOffline(t, asked);
      setQuote(q);
    } catch (error) {
      if (read !== quoteRead || !track() || trackKey(track()!) !== trackKey(t)) return;
      setQuoteError({ error });
      if (recipientOffline(error)) sawOffline(t, asked);
    }
  };
  const [roomQuote, setRoomQuote] = createSignal<RoomQuote | null>(null);
  const [filePrice, setFilePrice] = createSignal<PaymentQuote | null>(null);
  const [spend, setSpend] = createSignal<SpendView | null>(null);
  const [device, setDevice] = createSignal<DeviceView | null>(null);
  const [noEnvelopeFor, setNoEnvelopeFor] = createSignal<string | null>(null);
  // The box refused this device's own approval for a reason another press can't change
  // (no remote route, or its device approvals are off). Asking again would only ask for
  // Face ID and fail the same way, so the press stops being an approval until the
  // device status changes (a new key, a lapse, a cancel, a fresh registration).
  const [deviceApprovalRefused, setDeviceApprovalRefused] = createSignal(false);
  const [spendCancels, setSpendCancels] = createSignal(0);
  const [budget, setBudgetValue] = createSignal<BudgetView | null>(null);
  /** The box whose answer the budget view is (its id when the read or action was asked): Help says it only for that box. */
  const [budgetFrom, setBudgetFrom] = createSignal('');
  let budgetRevision = 0;
  // Budget reads in start order; the stamp of the newest one applied (Touch ID approve & send freshness).
  let budgetReadSeq = 0;
  let noEnvelopeAfterRead = 0;
  const [budgetReadApplied, setBudgetReadApplied] = createSignal(0);
  // The budget read in flight, and the read count when an action's own response last cleared the stamp.
  let budgetInFlight: { stamp: number; done: Promise<void> } | null = null;
  let budgetResetAt = 0;
  /**
   * Every budget view that is not a fresh read (an action's own response:
   * approve, resume, pause, a row edit) clears the freshness stamp, so no
   * approve & send can be confirmed from it; loadBudget restamps right after.
   */
  const setBudget = (value: BudgetView, from: string) => {
    budgetRevision += 1;
    budgetResetAt = budgetReadSeq;
    batch(() => {
      setBudgetValue(value);
      setBudgetFrom(from.toLowerCase());
      setBudgetReadApplied(0);
    });
  };
  const [deliveries, setDeliveries] = createStore<Deliveries>({});
  /** What each send actually paid, by message id: a room echo carries one member's share only. */
  const [paid, setPaid] = createStore<Record<string, number>>({});
  const [allowances, setAllowances] = createStore<Record<string, { total_msat: number; max_routing_fee_msat: number; fee_paid_msat?: number; readmission_msat?: number }>>({});
  const [pendingRevision, setPendingRevision] = createSignal(0);
  const [reconciled, setReconciled] = createSignal(0);
  let paymentGeneration = 0;
  // A check or dismissal, from any card, that settled what a payment is. `pendingId`:
  // the record the host still holds for it, which only stopping retries or End releases.
  const [lastReconciliation, setLastReconciliation] = createSignal<Reconciliation | null>(null);
  const [lastCheck, setLastCheck] = createSignal<object | null>(null);
  // The host's one current paid-undelivered record, as its own last answer named it. Only a card for
  // this record holds new sends in the app; anything else lets Send reach the host, which decides.
  const [hostPending, setHostPending] = createSignal<string | null>(null);
  const [artifacts, setArtifacts] = createStore<Record<string, Artifact[]>>({});
  // Rooms (room.ts): what each room send did this session, by room id; the New room picker.
  const [roomSends, setRoomSends] = createStore<Record<string, RoomSend[]>>({});
  const [roomPlan, setRoomPlan] = createSignal(false);
  // Each bound room's thread read (`?room=`): the next page's cursor, and whether there is one.
  const [roomPages, setRoomPages] = createStore<Record<string, { before: number | null; more: boolean; loading: boolean; earlierFailed?: boolean }>>({});
  // An offline transition consumes undispatched retry approvals, even if their
  // request/status response arrives only after readiness has recovered.
  let retryApprovalRevision = 0;
  createEffect(on(moneyBlocked, (blocked) => {
    if (!blocked) return;
    retryApprovalRevision++;
    for (const key of Object.keys(artifacts)) {
      for (const a of artifacts[key] ?? []) {
        if (a.type === 'undelivered' && a.ownerApproval) {
          void source.firstContactCancel(a.ownerApproval.id).catch(() => {});
        }
      }
      setArtifacts(key, (old) => old.map((a) => a.type === 'undelivered'
        ? { ...a, ownerApproval: null, note: null } : a));
    }
  }));
  const [errors, setErrors] = createStore<Record<string, string | undefined>>({});
  // Areas whose last read found the box still getting ready: words, not an error, until a read succeeds.
  const [waiting, setWaiting] = createStore<Record<string, true | undefined>>({});
  const [contactApprovalError, setContactApprovalError] = createSignal<{ peer: string; message: string } | null>(null);
  let contactApprovalRevision = 0;
  const clearContactApprovalError = () => {
    ++contactApprovalRevision;
    setContactApprovalError(null);
  };
  // Invalidate in-flight failures too: returning to a chat must not revive them.
  createEffect(on(() => track() ? trackKey(track()!) : null, clearContactApprovalError));
  const approvalErrorFor = (t: TrackRef) => {
    const error = contactApprovalError();
    return t.kind === 'peer' && error?.peer === t.id.toLowerCase() ? error.message : undefined;
  };
  const [contextOpen, setContextOpen] = createSignal(false);
  /** Counts presses of "Write instead": the open chat's composer goes back to its message. */
  const [writeSeq, setWriteSeq] = createSignal(0);
  /** The full-screen Wallet page, on this tab; null when closed. */
  const [walletTab, setWalletTab] = createSignal<WalletTab | null>(null);
  let walletReturnFocus: HTMLElement | null = null;
  createEffect(on(() => walletTab() !== null, (open) => {
    if (!open) return;
    const opener = walletReturnFocus;
    onCleanup(onEscape(() => { if (!contextOpen()) closeWallet(); }));
    onCleanup(() => queueMicrotask(() => { if (opener?.isConnected) opener.focus(); }));
  }));
  const [settingsEl, setSettingsEl] = createSignal<HTMLElement | null>(null);
  let settingsReturnFocus: HTMLElement | null = null;
  createEffect(() => {
    const open = contextOpen();
    const panel = settingsEl();
    // Closed modal uses visibility:hidden (CSS) so its controls leave the tab order.
    if (open && panel) {
      settingsReturnFocus = document.activeElement as HTMLElement | null;
      queueMicrotask(() => panel.querySelector<HTMLElement>('[data-settings-close]')?.focus());
      onCleanup(onEscape(() => setContextOpen(false)));
    } else if (!open && settingsReturnFocus) {
      const back = settingsReturnFocus;
      settingsReturnFocus = null;
      queueMicrotask(() => back?.focus?.());
    }
  });
  /** K1: cards the owner continued from, by node id. Display only, never admission. */
  const [introduced, setIntroduced] = createStore<Record<string, Introduction>>({});
  /** Front-door Knocks: distinct from introductions so we never re-dial as introduce. */
  const [doorstep, setDoorstep] = createStore<Record<string, Doorstep>>({});
  /**
   * A newly read or knocked card replaces what was kept for that contact, it
   * is never merged in: a store merge would keep fields of the old card (a
   * read card's `pending`, its unknown first send) on a door the Knock opened.
   */
  const putDoorstep = (step: Doorstep) => {
    setDoorstep(step.node_id.toLowerCase(), reconcile(step));
  };
  // Refused door totals by contact (lower-cased id). Outside the composer, so
  // leaving the chat, or writing to someone else, never forgets a refusal.
  const [doorRefusals, setDoorRefusals] = createStore<Record<string, DoorRefusal | undefined>>({});
  /** Every stored refusal is a new one, even at the same total. */
  let doorRefusalSeq = 0;
  /**
   * Sends to a contact whose result was unknown, by operation id. If the node
   * later confirms one paid (a receipt, or its record after a check), the
   * contact was admitted: a refusal of an earlier first-message total no
   * longer says anything about their price.
   */
  const admittingOps = new Map<string, string>();
  /**
   * A message or file to a contact whose result is not known. Its operation
   * is remembered for that contact (and, for a read card's first send, on the
   * card). An uncertain error's id may name another contact's pending payment,
   * so it counts only when the record that later confirms it names this contact.
   */
  const noteUnknownTo = (t: TrackRef, r: Outcome<unknown>) => {
    if (r.ok || t.kind !== 'peer' || !r.error.operation_id || provenUnpaid(r.error.code)) return;
    const peer = t.id.toLowerCase();
    admittingOps.set(r.error.operation_id, peer);
    if (doorstep[peer]?.pending) setDoorstep(peer, 'unknown_op', r.error.operation_id);
  };
  /** The node confirmed `opId` paid, in a record that names `peer`. */
  const admittedBy = (opId: string, peer: string) => {
    if (admittingOps.get(opId) !== peer.toLowerCase()) return;
    admittingOps.delete(opId);
    setDoorRefusals(peer.toLowerCase(), undefined);
  };
  /** An introduction that finished while the owner was elsewhere: shown, never navigated to. */
  const [introNotice, setIntroNotice] = createSignal<Introduction | null>(null);
  const openIntroduced = (card: Introduction) => {
    setIntroNotice(null);
    setTrack({ kind: 'peer', id: card.node_id.toLowerCase() });
  };
  const openDoorstep = (card: Doorstep) => {
    setIntroNotice(null);
    setTrack({ kind: 'peer', id: card.node_id.toLowerCase() });
  };
  const [tab, setTab] = createSignal<YouPage>('body');
  /** A box this Mac runs and only this Mac can use (the host adds devices only to a remote box): words for that friend. */
  const ownMac = () => props.remote !== true && !isMobilePlatform() && isMacOS();
  // Help's lost-device cap: read when Help opens, on a phone or iPad only (see the Help match). A failed read is null: no sentence, never a guess.
  const [weeklyRead] = createResource(() => tab() === 'help' && isMobilePlatform(), () => source.weeklyFigure().catch(() => null));
  const weeklyFigure = () => (weeklyRead.error ? null : weeklyRead() ?? null);
  // The device list reads again when Settings opens again on Devices (switching to the tab
  // mounts it afresh), and after this device enrolled, left or added a device.
  const [deviceListSeq, setDeviceListSeq] = createSignal(0);
  const rereadDevices = () => setDeviceListSeq((n) => n + 1);
  createEffect(on(contextOpen, (open, was) => { if (open && was === false && untrack(tab) === 'devices') rereadDevices(); }));
  createEffect(on(() => `${device()?.state ?? ''}|${device()?.fingerprint ?? ''}|${device()?.owner_device_count ?? ''}`, rereadDevices, { defer: true }));
  const afterDeviceChange = <T,>(done: Promise<T>) => done.then((value) => { rereadDevices(); return value; });
  // Organism view (O1): readings the organs are drawn from, each with its age.
  const [openedAt, setOpenedAt] = createSignal(Date.now());
  const [membrane, setMembrane] = createSignal<MembraneEntry[]>([]);
  const [prePaymentRefusals, setPrePaymentRefusals] = createSignal<PrePaymentRefusals | null>(null);
  /** When the node's membrane ring and aggregates were last read successfully. */
  const [membraneReadAt, setMembraneReadAt] = createSignal<number | null>(null);
  const [energyAt, setEnergyAt] = createSignal<number | null>(null);
  const [budgetConfirmed, setBudgetConfirmed] = createSignal(false);
  const [grantUnknown, setGrantUnknown] = createSignal(false);
  const [budgetReadAt, setBudgetReadAt] = createSignal<number | null>(null);
  const [door, setDoor] = createSignal<{ msat: number; read_at: number } | null>(null);
  // O1 v2: the node's own energy read (N1) and gate decisions (N2), when advertised.
  const [nodeEnergy, setNodeEnergy] = createSignal<{ hour: EnergyRead; day: EnergyRead } | null>(null);
  const [energyReadAt, setEnergyReadAt] = createSignal<number | null>(null);
  const aiSession = createAiSession();
  const [prefill, setPrefill] = createSignal<Prefill | null>(null);
  let prefillSeq = 0;
  /** The AI track's proposal: open that peer's composer with it filled in. Nothing is sent. */
  const openDraft = (p: Proposal) => {
    const recipient = p.kind === 'message' ? p.recipient : p.peer;
    const key = trackKey({ kind: 'peer', id: recipient });
    setPrefill({
      seq: ++prefillSeq,
      key,
      mode: p.kind,
      text: p.kind === 'message' ? p.draft_text : p.kind === 'request' ? p.note : '',
      sats: p.kind === 'message' ? null : p.sats,
    });
    setTrack({ kind: 'peer', id: recipient });
  };

  const ownId = () => props.ownId ?? overview()?.node_id ?? '';
  const drafts = props.drafts ?? createChatDrafts();
  // Before anything is drawn for it: another box never shows words typed on the one before.
  createComputed(() => drafts.onBox(ownId()));
  // The hold belongs to one box and one device status: another box (one key can be
  // registered with several) or a new status asks again.
  const deviceStatusKey = createMemo(() => `${ownId().toLowerCase()}|${device()?.state ?? ''}|${device()?.fingerprint ?? ''}`);
  createEffect(on(deviceStatusKey, () => setDeviceApprovalRefused(false), { defer: true }));
  const missedCalls = createMissedCalls(ownId);
  const peerById = createMemo(() => new Map(peers().map((p) => [p.node_id.toLowerCase(), p])));
  const caps = createMemo(() => organismCaps(overview()), undefined, { equals: (a, b) => a.energy === b.energy && a.membrane === b.membrane });
  /** First contacts at the door this session (never added to peers), newest first. */
  const knocks = createMemo(() => {
    const seen = new Set<string>();
    return membrane()
      .filter((e): e is Extract<MembraneEntry, { verdict: 'admitted' }> => e.verdict === 'admitted' && e.first_contact && !peerById().has(e.sender))
      .filter((e) => !seen.has(e.sender) && !!seen.add(e.sender))
      .map((e) => e.sender);
  });
  /**
   * Someone this box invited reached it for the first time (they connected, wrote, or were
   * admitted at the door): say so once and keep them under the name typed on the invite.
   * The node sends no "invite accepted" event; this is the first sign the app gets.
   */
  // Every person who joined stays listed until dismissed or opened: one refresh may bring several.
  const [joinNotices, setJoinNotices] = createSignal<{ id: string; name: string }[]>([]);
  const dropJoinNotice = (id: string) => setJoinNotices((all) => all.filter((n) => n.id !== id));
  const noticeJoin = (key: string | null | undefined, sign: JoinSign = {}) => untrack(() => {
    const box = ownId();
    if (!box || !key || key.toLowerCase() === box.toLowerCase()) return;
    markReached(box, key);
    const hit = takeJoined(box, key, sign);
    if (!hit) return;
    const notice = { id: hit.key, name: nameInvitedContact(hit.key, hit.name) };
    setJoinNotices((all) => [...all.filter((n) => n.id !== notice.id), notice]);
  });
  createEffect(() => {
    for (const p of peers()) if (p.connected) noticeJoin(p.node_id, { connected: true });
    for (const e of membrane()) if (e.verdict === 'admitted') noticeJoin(e.sender, { at: e.at });
  });
  /** The contacts list is the box's current answer, not one kept from before a failed read. */
  const peersKnown = () => peersLoaded() && !errors.peers && props.ready;
  const connectedNow = (key: string) => peerById().get(key.trim().toLowerCase())?.connected === true;
  /**
   * An invite brought this person, and nothing says the box ever reached them: no
   * connection seen since, no session, no message either way. Without all of that,
   * they are only known to be offline.
   */
  const neverReached = (key: string): boolean => {
    const id = key.toLowerCase();
    const peer = peerById().get(id);
    return peersKnown() && !peer?.connected && peer?.session !== true
      && !(threads.t[trackKey({ kind: 'peer', id })]?.length) && notReachedSinceInvite(ownId(), id);
  };
  const reach = (key: string): Reach => ({ connected: peersKnown() && refusedSince()[key.toLowerCase()] === undefined && connectedNow(key), reached: !neverReached(key) });
  const openKey = () => (phoneShell() && phoneTab() !== 'chats') ? null : (track() ? trackKey(track()!) : null);
  /**
   * Desktop: someone is looking at the window (shown and in front). While nobody looks, the open
   * chat counts what arrives as unread, as any other chat does. Phones keep their own rules.
   */
  const lookingNow = () => isMobilePlatform() || (document.visibilityState === 'visible' && document.hasFocus());
  const [looking, setLooking] = createSignal(lookingNow());
  const lookAgain = () => setLooking(lookingNow());
  for (const [target, name] of [[window, 'focus'], [window, 'blur'], [document, 'visibilitychange']] as const) {
    target.addEventListener(name, lookAgain);
    onCleanup(() => target.removeEventListener(name, lookAgain));
  }
  /** The chat that is read as it arrives: the open one, while someone looks. */
  const readingKey = () => (looking() ? openKey() : null);
  /** The first message of each chat's current unread run. */
  const firstUnread = new Map<string, string>();
  /** The open chat's "N new" line: above the first message that arrived unread. */
  const [unreadFrom, setUnreadFrom] = createSignal<{ key: string; id: string; count: number } | null>(null);
  /** Marks a chat read; what was unread in it gets its "N new" line. */
  const readTrack = (key: string) => untrack(() => {
    const count = threads.unread[key] ?? 0;
    const first = firstUnread.get(key);
    firstUnread.delete(key);
    if (count > 0 && first) setUnreadFrom({ key, id: first, count });
    if (count !== 0) setThreads('unread', key, 0);
  });
  createEffect(on([openKey, looking], ([key, seen]) => {
    if (untrack(unreadFrom)?.key !== key) setUnreadFrom(null);
    if (key && seen) readTrack(key);
  }));
  // Missed calls count too, until they are seen in their chat: a missed call is something to come back to.
  const unreadTotal = createMemo(() => [...Object.values(threads.unread), ...Object.values(missedCalls.unread())].reduce((sum, n) => sum + (n > 0 ? n : 0), 0));
  createEffect(() => notifications?.badge(unreadTotal()));
  const readFocusedMissedCalls = () => {
    const key = openKey();
    if (key?.startsWith('peer:') && !contextOpen() && walletTab() === null) missedCalls.read(key.slice(5));
  };
  createEffect(on([openKey, contextOpen, walletTab], () => { if (document.hasFocus()) readFocusedMissedCalls(); }));
  window.addEventListener('focus', readFocusedMissedCalls);
  onCleanup(() => window.removeEventListener('focus', readFocusedMissedCalls));
  // Bumped whenever the owner leaves a chat: a retry approval answered after that never goes on to send.
  let viewGeneration = 0;
  createEffect(on(openKey, () => { viewGeneration++; }, { defer: true }));
  // Our own node checks room bindings (genome `room_binding_v1` on /status).
  const nodeRooms = () => overview()?.capabilities?.includes(ROOM_CAPABILITY) === true;
  /**
   * Room chats go to their room's thread (they stay in the member's 1:1
   * history, hidden there). A room is first remembered only once its id is
   * checked against its roster and salt. A left room, or a chat naming a
   * known room id with another roster, shows nowhere. `bump`: a live arrival is unread.
   */
  const foldRoom = (room: LocalRoom, m: Message, bump: boolean) => {
    if (room.left) return;
    const own = ownId();
    const key = trackKey({ kind: 'bound', id: room.id });
    const before = threads.t[key] ?? [];
    const known = before.find((x) => x.id === m.id);
    // A thread entry's copies outlive a copy-less echo of the same message.
    const next = known?.copies?.length && !m.copies?.length ? { ...m, copies: known.copies, recipient: known.recipient } : m;
    if (known && JSON.stringify(known) === JSON.stringify(next)) return;
    setThreads(produce((s) => {
      s.t[key] = mergeMessages(before, [next]);
      if (!known && bump && key !== readingKey() && !isOutgoing(m, own)) {
        if (!firstUnread.has(key)) firstUnread.set(key, m.id);
        s.unread[key] = (s.unread[key] ?? 0) + 1;
      }
    }));
  };
  const foldRooms = (messages: Message[], bump: boolean) => {
    for (const m of messages) {
      const chat = roomOf(m, ownId());
      if (!chat) continue;
      const known = localRoom(chat.room.id);
      if (known) {
        if (sameRoom(known, chat.room)) foldRoom(known, m, bump);
        continue;
      }
      void admitRoom(chat.room, m.timestamp).then((room) => { if (room) foldRoom(room, m, bump); });
    }
  };
  /** One page of a bound room's thread from the node: whole messages, older than `before`. */
  const loadRoomPage = (id: string, before: number | null) => {
    if (roomPages[id]?.loading) return;
    setRoomPages(id, { before, more: roomPages[id]?.more ?? false, loading: true });
    // The first page is the room's current read; an earlier page never changes what the room says about being empty.
    // A failed earlier page is this room's alone: it shows only here, and the next good read of this room clears it.
    const earlier = async <T,>(run: () => Promise<T>, apply: (v: T) => void) => {
      try {
        apply(await run());
      } catch (e) {
        if (asActionError(e).code !== 'not_ready') setRoomPages(id, 'earlierFailed', true);
      }
    };
    const read = <T,>(run: () => Promise<T>, apply: (v: T) => void) =>
      before === null ? readThread(trackKey({ kind: 'bound', id }), run, apply) : earlier(run, apply);
    if (before !== null) setRoomPages(id, 'earlierFailed', false);
    void read(() => source.roomThread(id, before ?? undefined, ROOM_PAGE), (page) => {
      foldRooms(page, false);
      const oldest = page.length ? Math.min(...page.map((m) => m.timestamp)) : before;
      setRoomPages(id, { before: oldest, more: page.length >= ROOM_PAGE, loading: false, earlierFailed: false });
    }).finally(() => setRoomPages(id, 'loading', false));
  };

  // `current`: false once a newer read of the same area has started; then this one changes nothing.
  const attempt = async <T,>(area: string, run: () => Promise<T>, apply: (v: T) => void, onError?: () => void, current?: () => boolean) => {
    try {
      const value = await run();
      if (current && !current()) return;
      apply(value);
      setErrors(area, undefined);
      setWaiting(area, undefined);
    } catch (e) {
      if (current && !current()) return;
      onError?.();
      // A box still getting ready is not a failure: it is said in words until a read succeeds.
      // Any other error replaces those words.
      const notReady = asActionError(e).code === 'not_ready';
      setWaiting(area, notReady ? true : undefined);
      setErrors(area, notReady ? undefined : typeof e === 'string' ? e : asActionError(e).message);
    }
  };
  const loadOverview = () => {
    // A box that has ended answers nothing, and whoever took its place is not asked.
    if (props.boxStopped) return Promise.resolve();
    const revision = ++overviewRevision;
    const expectedNode = touchSendFirstEnabled() ? (props.ownId?.toLowerCase() ?? '') : '';
    return attempt('overview', () => source.nodeOverview(), (value) => {
      if (revision !== overviewRevision) return;
      const recovering = (readinessRefused() || overview()?.money_ready === false) && value.money_ready !== false;
      watchOverviewAt = Date.now();
      setOverview(value);
      noteHelpOverview(value);
      setReadinessRefused(false);
      if (recovering) {
        void loadWallet(); void loadDoor(); void loadBudget();
        void attempt('quote', () => source.filePrice(), setFilePrice);
        const t = track();
        if (t?.kind === 'peer') void loadPrice(t);
        if (t?.kind === 'room') void attempt('quote', () => source.roomQuote(t.id), (q) => { if (track() && trackKey(track()!) === trackKey(t)) setRoomQuote(q); });
      }
      if (touchSendFirstEnabled()) {
        const currentNode = props.ownId?.toLowerCase() ?? '';
        setOverviewConfirmed(!!value.node_id && !!currentNode && value.node_id.toLowerCase() === expectedNode && value.node_id.toLowerCase() === currentNode);
      }
    }, () => {
      if (touchSendFirstEnabled() && revision === overviewRevision) setOverviewConfirmed(false);
    }, () => revision === overviewRevision);
  };
  // A contacts list and a refusal as offline each speak of the moment they were asked. One count
  // orders all those questions, so the answer to the newest question is the one that is told,
  // whatever order the answers come in.
  let questions = 0;
  const askNow = () => ++questions;
  let listAsked = 0;
  let refusalReadAt = 0;
  // Who was refused as offline since the list was asked for, and when that question was asked. Only
  // about that person: a refusal says nothing about anyone else.
  const [refusedSince, setRefusedSince] = createSignal<Record<string, number>>({});
  /** `asked` is `askNow()` from before the question: a list asked for later already knows better. */
  const sawOffline = (t: TrackRef, asked: number) => {
    if (t.kind !== 'peer' || asked < listAsked) return;
    const id = t.id.toLowerCase();
    setRefusedSince((all) => ({ ...all, [id]: Math.max(all[id] ?? 0, asked) }));
    // At most one extra read in five seconds: a read can lead to a quote that is refused again.
    // The regular read does the rest.
    if (Date.now() - refusalReadAt < 5000) return;
    refusalReadAt = Date.now();
    void loadPeers();
  };
  const loadPeers = (): Promise<void> => { const asked = askNow(); const from = untrack(ownId); return attempt('peers', () => source.peers(), (value) => {
    // An older read that answers late does not replace a newer list.
    if (asked < listAsked) return;
    listAsked = asked;
    // A contact that was on this box's list and no longer is: their unsent words go too.
    if (from && sameBox(from, ownId())) drafts.onContacts(value.map((p) => trackKey({ kind: 'peer', id: p.node_id })));
    setPeers(value);
    setProvenKeys(value);
    setPeersFrom(from.toLowerCase());
    decideKnownFrom(ownId(), value, asked);
    setRefusedSince((all) => (Object.keys(all).length === 0 ? all : Object.fromEntries(Object.entries(all).filter(([, at]) => at > asked))));
    setPeersLoaded(true);
    if (!track() && !phoneLayout()) openAtStart(value);
  }); };
  /**
   * Opens where the owner left off on this node: the saved person while they are
   * still a contact, or the saved room only once this node is known to take rooms.
   * Otherwise the first connected contact, as before.
   */
  const openAtStart = (list: Peer[]) => {
    const last = readLastTrack(ownId());
    // A saved room waits for the node's capabilities; a failed read counts as no rooms.
    if (last?.kind === 'bound' && overview() === null && !errors.overview) return;
    // The hub is no one to write to: never opened at start, even where the owner left off.
    if (last?.kind === 'peer' && !isStarterHub(last.id) && list.some((p) => p.node_id.toLowerCase() === last.id)) setTrack(startOpened = last);
    else if (last?.kind === 'bound' && nodeRooms() && localRooms().some((r) => r.id === last.id)) setTrack(last);
    else {
      // A starter hub is no one to write to: a box that only has that one opens on the first screen.
      const people = list.filter((p) => !isStarterHub(p));
      const first = people.find((p) => p.connected) ?? people[0];
      if (first) setTrack(startOpened = { kind: 'peer', id: first.node_id.toLowerCase() });
    }
  };
  /**
   * What the start opened by itself. The box's overview says which contact is the starter hub,
   * and may come after the start: a hub opened before then is left again, and the start chooses anew.
   */
  let startOpened: TrackRef | null = null;
  createEffect(on(starterHubId, () => {
    const t = track();
    if (!startOpened || t !== startOpened || t.kind !== 'peer' || !isStarterHub(t.id)) return;
    startOpened = null;
    setTrack(null);
    if (!phoneLayout()) untrack(() => openAtStart(peers()));
  }, { defer: true }));
  // A start that waited on the node's capabilities resolves once they arrive.
  createEffect(on([overview, () => errors.overview], ([o, failed]) => {
    if ((o || failed) && !track() && !phoneLayout() && peersLoaded()) untrack(() => openAtStart(peers()));
  }, { defer: true }));
  const loadRooms = () => attempt('rooms', () => source.rooms(), setRooms);
  // When, and at which box, the wallet was last read: a stored figure shows only with its time, and never for another box.
  const [walletRead, setWalletRead] = createSignal<{ box: string; at: number } | null>(null);
  const walletSeenAt = () => { const r = walletRead(); return !live() && r && sameBox(r.box, ownId()) ? r.at : null; };
  // Whether the last wallet read succeeded. A failed one (not_ready after a restart too) must not
  // drive the call gates below.
  const [walletKnown, setWalletKnown] = createSignal(false);
  // A box still getting ready drops the last figures read: no reader (the header balance,
  // direct-channel checks, the wallet views, the watch) can show an older balance meanwhile.
  // Only the newest wallet read counts: an older one that answers late, after a newer one found
  // the box getting ready, cannot put its figures back.
  let walletRevision = 0;
  // No channel listed, and no outbound reported: both must say so. A wallet that lists none but
  // reports outbound is not known to be empty.
  const listsNoChannel = (w: WalletOverview | null): boolean =>
    w !== null && Array.isArray(w.channels) && w.channels.length === 0 && w.lightning_outbound_msat === 0;
  // The box whose last wallet answer was "no channel". Kept while a later read fails: a wallet
  // that cannot be read after that answer is still no channel, until a read shows one.
  const [noChannelBox, setNoChannelBox] = createSignal<string | null>(null);
  const loadWallet = () => {
    const revision = ++walletRevision;
    const current = () => revision === walletRevision;
    const box = ownId();
    return attempt('wallet', () => source.wallet().catch((e: unknown) => {
      if (current() && asActionError(e).code === 'not_ready') setWallet(null);
      throw e;
    }), value => { watchWalletAt = Date.now(); if (sameBox(box, ownId())) { rememberUsable(value, box); rememberHub(box, value); } setWallet(value); setWalletRead({ box: box || ownId(), at: Date.now() }); setWalletKnown(true); setNoChannelBox(listsNoChannel(value) ? box ?? null : null); },
      () => setWalletKnown(false), current);
  };
  /** The figures belong to one box: when it is another box, or none, they go, and so does a read still under way. */
  const dropWallet = () => { walletRevision++; batch(() => { setWallet(null); setWalletRead(null); setWalletKnown(false); setErrors('wallet', undefined); setWaiting('wallet', undefined); }); };
  let walletBox = '';
  createComputed(on(ownId, (id) => {
    if (!id || sameBox(id, walletBox)) return;
    const changed = walletBox !== '';
    walletBox = id;
    if (!changed) return;
    dropWallet();
    // What was paid for a message is that box's word too: an old sum never stands at a message of the new one.
    batch(() => { setPaid(reconcile({})); setAllowances(reconcile({})); });
    if (untrack(live)) void loadWallet();
  }));
  // The connection was removed: the box still answers until the app is closed. Once it does not, nothing of it stays.
  const [boxRemoved, setBoxRemoved] = createSignal(false);
  createComputed(() => { if (boxRemoved() && !live()) dropWallet(); });
  // `asked`: the person was asked first and said yes (an app that runs no box forgets nothing without it).
  const removeBox = async (asked?: boolean) => { await source.remoteAccessForget(asked, ownId()); setBoxRemoved(true); };
  // A weekly budget open replaces the waiting request: a spending read that overlaps it can show the
  // replacement before the handoff names it, and a waiting message would take that for another request.
  let weeklyOpening = 0;
  let spendEpoch = 0;
  const loadSpend = () => {
    const epoch = spendEpoch;
    return attempt('spendPoll', () => source.spendStatus(), (value) => {
      // Started before or during a weekly open: dropped; the open's own answer (or the next read) is applied.
      if (weeklyOpening > 0 || epoch !== spendEpoch) return;
      applySpendRead(value);
    });
  };
  const applySpendRead = (value: SpendView) => {
    const resolved = spend()?.state !== 'open' && value.state === 'open';
    setSpend(value);
    if (resolved) { setErrors('spend', undefined); clearContactApprovalError(); }
  };
  // Never an error line of its own: without a device key the console path stays.
  const [deviceRead, setDeviceRead] = createSignal(false);
  const loadDevice = () => source.deviceKeyStatus().then(setDevice, () => setDevice(null)).then(() => { setDeviceRead(true); });
  // Owner approval (owner_device_approval_v1): this pairing may approve other
  // apps' requests when the node says so; never its own (the node excludes them).
  const [deviceKeys, setDeviceKeys] = createSignal<DeviceKeysView | null>(null);
  /** The box whose answer the device keys are. */
  const [deviceKeysFrom, setDeviceKeysFrom] = createSignal('');
  const [approvals, setApprovals] = createSignal<ApprovalView[]>([]);
  const approvalsCapable = () => props.remote === true && overview()?.capabilities?.includes(OWNER_DEVICE_APPROVAL) === true;
  const canApprove = () => approvalsCapable() && deviceKeys()?.device_approvals === 'enabled';
  /** Node #820: this app runs its own box (not remote) on a version that can take its own approvals locally. */
  const localSelfOffered = () => props.remote !== true && overview()?.capabilities?.includes(OWNER_DEVICE_APPROVAL) === true
    && overview()?.capabilities?.includes(OWNER_DEVICE_LOCAL_SELF) === true;
  /** ...and this start of the box took this app as its owner device: only the device-keys answer says so. */
  const localSelf = () => localSelfOffered() && deviceKeys()?.local_owner_device === true;
  /** This device's own key and the box's owner devices are read: remotely, or locally where the box can take self approvals. */
  const keysReadable = () => approvalsCapable() || localSelfOffered();
  /** Another owner device is enrolled: the box will not take this Mac's own approval of a payment (node: self_approval). */
  const notOnlyOwner = () => { const k = keysReadable() ? deviceKeys() : null; return typeof k?.owner_device_count === 'number' && k.owner_device_count > 1; };
  // A failed read is said, never shown as "nothing is waiting", and stale entries go.
  const [approvalsError, setApprovalsError] = createSignal<string | null>(null);
  // Kept outcomes outlive the Settings panel (Node → Body → Node), until Dismiss.
  const approvalsMemory = approvalMemory();
  /** Pending, and not this device's own first contact (node #818): only its Send press approves that. */
  const listed = (v: ApprovalView) => v.status === 'pending' && !(v.self_approval === true && v.request.kind === 'first_contact');
  /** A list read that failed in transport says so; a refusal says the node's reason. */
  const listError = (e: ActionError) => (e.code === 'node' ? tr('ownerApprovalReadError') : refusalText(e.code, e));
  const loadApprovals = async () => {
    if (!keysReadable()) { setDeviceKeys(null); setApprovals([]); setApprovalsError(null); return; }
    const from = untrack(ownId);
    const keys = await act(() => source.deviceKeys());
    // A failed discovery keeps what was known, but no entry may be acted on from it.
    if (!keys.ok) { setApprovalsError(listError(keys.error)); setApprovals([]); return; }
    setDeviceKeys(keys.value);
    setDeviceKeysFrom(from.toLowerCase());
    if (!canApprove()) { setApprovals([]); setApprovalsError(null); return; }
    const pending = await act(() => source.approvalsPending());
    if (pending.ok) { setApprovals(pending.value.filter(listed)); setApprovalsError(null); }
    else { setApprovalsError(listError(pending.error)); setApprovals([]); }
  };
  /** After an approve the host could not confirm: is the request still waiting at the node? */
  const recheckApproval = async (opId: string): Promise<'pending' | 'gone' | 'unknown'> => {
    const pending = await act(() => source.approvalsPending());
    if (!pending.ok) return 'unknown';
    setApprovals(pending.value.filter(listed));
    return pending.value.some((v) => v.op_id === opId && listed(v)) ? 'pending' : 'gone';
  };
  createEffect(on(keysReadable, (on) => { if (on) void loadApprovals(); else { setDeviceKeys(null); setApprovals([]); setApprovalsError(null); } }));
  // Spending now waits on the box: read the owner devices and any pause again,
  // so the weekly budget card (node #696) offers what is true now.
  createEffect(on(() => spend()?.pending?.op_id, (op) => { if (op && keysReadable()) void loadApprovals(); }, { defer: true }));
  const approveOwner = async (opId: string, message: string) => {
    const r = await act(() => source.approvalApprove(opId, message));
    void loadApprovals();
    return r;
  };
  const [weeklyHandoff, setWeeklyHandoff] = createSignal<{ from: string; to: string } | null>(null);
  /** Node #696: device approvals pause until then (unix ms) after an owner device change; null without a pause. */
  const approvalsPausedUntil = () => {
    const until = deviceKeys()?.owner_key_cooldown_until;
    return typeof until === 'number' && until * 1000 > boxNowMs(ownId(), now()) ? until * 1000 : null;
  };
  const approvalsWaiting = () => (canApprove() ? approvals().filter((v) => v.expires_at * 1000 > now()).length : 0);
  const loadBudget = () => {
    const revision = ++budgetRevision;
    const stamp = ++budgetReadSeq;
    const done = readBudget(revision, stamp, untrack(ownId));
    budgetInFlight = { stamp, done };
    void done.finally(() => { if (budgetInFlight?.done === done) budgetInFlight = null; });
    return done;
  };
  const readBudget = async (revision: number, stamp: number, from: string) => {
    try {
      const b = await source.budgetStatus();
      if (revision !== budgetRevision) return;
      if (budget()?.autopay.state !== 'open' && b.autopay.state === 'open') setErrors('budget', undefined);
      batch(() => {
        setBudget(b, from);
        setBudgetReadApplied(stamp);
        showParked(b.parked);
        const peer = noEnvelopeFor()?.toLowerCase();
        const grant = b.node_grant;
        if (peer && stamp > noEnvelopeAfterRead && grant && grant.expires_at_ms > Date.now() &&
            (grant.envelopes?.[peer] ?? 0) > Date.now()) setNoEnvelopeFor(null);
      });
      setBudgetReadAt(Date.now());
      setBudgetConfirmed(true);
      setGrantUnknown(false);
      setErrors('budgetPoll', undefined);
    } catch (e) {
      if (revision !== budgetRevision) return;
      setBudgetConfirmed(false);
      const error = asActionError(e);
      setGrantUnknown(error.code === 'grant_unknown');
      setErrors('budgetPoll', error.message);
    }
  };
  // Our own price with no peer: what a stranger pays at this node's door.
  const loadDoor = () => attempt('door', () => source.priceQuote(), (q) => setDoor({ msat: q.own_msat, read_at: Date.now() }));
  // N1: node-wide energy, 1 h and 24 h. A failed read keeps the last one, with its age.
  const loadEnergy = () =>
    caps().energy
      ? attempt('energy', () => Promise.all([source.energy('1h'), source.energy('24h')]), ([hour, day]) => {
          setNodeEnergy({ hour, day });
          setEnergyReadAt(Date.now());
        })
      : Promise.resolve();
  let energySoon: ReturnType<typeof setTimeout> | undefined;
  /** A live event moved energy: re-read shortly, once, however many arrive. */
  const energyAfterEvent = () => {
    if (!caps().energy || energySoon) return;
    energySoon = setTimeout(() => {
      energySoon = undefined;
      void loadEnergy();
    }, 1500);
  };

  /** Where a door card lives in the stream, and cards already placed (by membrane entry). */
  const doorsPlaced = new Set<number>();
  const placeDoor = (entry: MembraneEntry) => {
    if (doorsPlaced.has(entry.seq)) return;
    const d = doorCard(entry, door()?.msat ?? null);
    if (!d) return;
    doorsPlaced.add(entry.seq);
    const artifact: Artifact = { id: `door-${entry.seq}`, at: d.at, type: 'door', door: d.card };
    setArtifacts(d.track, (old) => [...(old ?? []), artifact]);
  };
  /** Fold into the membrane; entries it adds may also stand at the door in their track. */
  const foldMembrane = (fold: (log: MembraneEntry[]) => MembraneEntry[]) => {
    const before = membrane();
    const after = fold(before);
    if (after === before) return;
    setMembrane(after);
    const known = new Set(before.map((e) => e.seq));
    after.filter((e) => !known.has(e.seq)).forEach(placeDoor);
  };
  const contactSet = () => new Set(peerById().keys());
  // N2 events have a live feed; pre-payment aggregates require periodic reads.
  const loadMembrane = () =>
    caps().membrane ? attempt('membrane', () => source.membrane(50), (read) => {
      foldMembrane((log) => membraneSeed(log, read.events, { contacts: contactSet() }));
      setPrePaymentRefusals(read.pre_payment_refusals ?? null);
      setMembraneReadAt(read.read_at);
    }) : Promise.resolve();

  // Chat list previews for contacts not opened yet (after a restart, say): one history read each,
  // kept apart from the threads so nothing is claimed, merged or counted as unread. They are the
  // lowest priority: they wait until startup is done, go one at a time, and stay out of the two
  // shared read slots, so they never delay a price, budget or thread read.
  const [previews, setPreviews] = createStore<Record<string, { text: string; at: number } | null>>({});
  const previewAsked = new Set<string>();
  // Threads whose history has been read. A thread made only by live traffic (a file, a call
  // receipt, a room envelope) on a chat never opened is partial, so its preview is still read.
  const historyRead = new Set<string>();
  /** The newest text line of what is known: the thread here, or the preview read for a chat not opened yet; undefined while neither was read. */
  const newestLine = (key: string) => {
    const thread = threads.t[key] ? lastLine(threads.t[key]) : null;
    const preview = previews[key] ?? null;
    if (!thread && previews[key] === undefined && !threads.t[key] && key.startsWith('peer:')) return undefined;
    return !thread ? preview : !preview ? thread : preview.at > thread.at ? preview : thread;
  };
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  // One sweep at a time: a contact list refresh during a sweep asks the running one to go
  // round again, so the reads stay one after another.
  let sweeping = false;
  let sweepAgain = false;
  const readPreviews = async () => {
    if (sweeping) { sweepAgain = true; return; }
    sweeping = true;
    try {
      do {
        sweepAgain = false;
        for (const p of untrack(peers)) {
          const id = p.node_id.toLowerCase();
          const key = trackKey({ kind: 'peer', id });
          if (previewAsked.has(key) || historyRead.has(key) || !untrack(live)) continue;
          previewAsked.add(key);
          try { setPreviews(key, lastLine(await props.source.messages(id))); }
          catch { previewAsked.delete(key); }
        }
      } while (sweepAgain);
    } finally { sweeping = false; }
  };
  const schedulePreviews = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void readPreviews(), PREVIEW_DELAY_MS);
  };
  createEffect(on(peers, schedulePreviews));
  // Back after a gap: messages may have arrived meanwhile, and only the open chat reloads
  // itself. What was read before the gap no longer counts as read, so every other row asks again.
  // Two kinds of gap end here: the node becoming ready again, and the live socket opening again
  // while the node stayed ready (the link handler below calls this for that one).
  // Counts the gaps. A history read asked before the latest gap may answer after it: what it
  // brings is from before the gap, so it must not mark its chat as read again (see loadThread).
  let gaps = 0;
  const previewsAfterGap = () => {
    gaps += 1;
    previewAsked.clear();
    historyRead.clear();
    schedulePreviews();
  };
  const previewLink = createMemo(() => !!live());
  createEffect(on(previewLink, (up, was) => {
    if (!up || was !== false) return;
    previewsAfterGap();
  }));
  onCleanup(() => clearTimeout(previewTimer));
  const loadThread = (t: TrackRef) => {
    if (t.kind === 'bound') {
      // The node's room thread: both directions, our copies of one message as one entry.
      loadRoomPage(t.id, null);
      return;
    }
    if (t.kind !== 'peer' && t.kind !== 'room') return;
    const key = trackKey(t);
    const askedInGap = gaps;
    void readThread(key, () => source.messages(t.id), (page) => {
      // History can already hold a message still sending here: its bubble claims it, as for the live echo.
      // Read only counts if no gap came between asking and the answer: otherwise the row asks again.
      if (askedInGap === gaps) historyRead.add(key); else schedulePreviews();
      for (const m of page) claimEcho(m, t.kind === 'room' ? t.id : null);
      setThreads('t', key, (old) => mergeMessages(old ?? [], page));
      if (t.kind === 'peer') {
        foldRooms(page, false);
        if (page.some(m => isCallKind(m.kind))) noteCallHistory(t.id.toLowerCase());
      }
      // After the thread, so a restored send whose message is already here is not shown twice.
      loadOps(t);
      setEnergyAt(Date.now());
    });
  };

  const clockTimer = setInterval(() => setNow(Date.now()), REFRESH_MS.clock);
  let timers: ReturnType<typeof setTimeout>[] = [];
  let unlisten: (() => void) | undefined;
  // Bumped on every stop so a subscription that resolves late is closed at once.
  let generation = 0;
  const deliveryChecks = deliveryPoller({
    read: (operationId, messageId) => source.messageDelivery(operationId, messageId),
    connected: () => link() === 'open',
    active: live,
    // The host's read answers "rejected" only for the box's own `failed_paid` state: paid,
    // then refused for good (`read_message_delivery`). That is proof of payment.
    apply: event => {
      const next = applyDelivery(deliveries, event, event.status === 'rejected');
      if (next !== deliveries) setDeliveries(event.message_id, next[event.message_id]);
    },
  });
  // After a restart, or once a send's own watch has ended, the open chat asks the box again
  // about its newest own messages without a final mark (read only; see deliveryRecall).
  const deliveryRecheck = deliveryRecall({
    ops: (peer) => source.opList(peer),
    read: (operationId, messageId) => source.messageDelivery(operationId, messageId),
    active: live,
    own: (peer) => {
      const me = ownId().toLowerCase();
      return (threads.t[trackKey({ kind: 'peer', id: peer })] ?? []).filter((m) => m.sender.toLowerCase() === me).map((m) => m.id).reverse();
    },
    final: (id) => ['accepted', 'delivered', 'rejected'].includes(deliveries[id]?.status ?? ''),
    // As the watch above: the box's read answers "rejected" only for paid, then refused for good.
    apply: event => {
      const next = applyDelivery(deliveries, event, event.status === 'rejected');
      if (next !== deliveries) setDeliveries(event.message_id, next[event.message_id]);
    },
  });
  // One owner: the chat open now, on this box, while the link is up. Another chat, none
  // (phone back), a room or a lost link ends it.
  const recallChat = createMemo(() => {
    const t = track();
    return t?.kind === 'peer' && live() ? `${ownId().toLowerCase()}|${t.id.toLowerCase()}` : null;
  });
  createEffect(on(recallChat, (key) => {
    if (key) deliveryRecheck.start(key.slice(key.indexOf('|') + 1)); else deliveryRecheck.stop();
  }));
  onCleanup(() => deliveryRecheck.stop());
  const stop = () => {
    deliveryChecks.stop();
    generation += 1;
    polling.stop();
    if (touchSendFirstEnabled()) dropOverviewCapabilities();
    budgetRevision += 1;
    setBudgetConfirmed(false);
    timers.forEach(clearTimeout);
    timers = [];
    unlisten?.();
    unlisten = undefined;
  };

  // Drop confirmed overview capabilities on any connection or node change so a
  // pre-switch or pre-reconnect read can never bind a later approval.
  const liveMemo = createMemo(live);
  const overviewScope = createMemo(() => `${props.ownId?.toLowerCase() ?? ''}|${props.remote === true ? '1' : '0'}`);
  const sourceMemo = createMemo(() => props.source);
  createEffect(on(liveMemo, (isLive) => {
    if (touchSendFirstEnabled() && !isLive) dropOverviewCapabilities();
  }, { defer: true }));
  createEffect(on(
    [overviewScope, sourceMemo],
    () => {
      if (!touchSendFirstEnabled()) return;
      dropOverviewCapabilities();
      if (live()) void loadOverview();
    },
    { defer: true },
  ));

  // Memoised: the host poll hands App a fresh status object every 1.5 s, and
  // the subscription must restart only when `active` actually flips.
  const active = createMemo(() => props.active);
  createEffect(
    on(active, (active) => {
        stop();
        if (!active) return;
        const mine = generation;
        setOpenedAt(Date.now());
        void loadOverview();
        void loadDoor();
        void loadPeers();
        void loadRooms();
        void loadWallet();
        void loadSpend().then(() => { if (mine === generation && live()) return loadBudget(); });
        void loadDevice();
        // Keep timer phases through cooldowns. Skip ticks while paused rather
        // than restarting the initial load sequence when the link recovers.
        const polls: [() => Promise<unknown>, number][] = [
          [loadDevice, REFRESH_MS.peers], [loadOverview, REFRESH_MS.overview], [loadApprovals, REFRESH_MS.overview],
          [loadPeers, REFRESH_MS.peers], [loadWallet, REFRESH_MS.wallet],
          [loadRooms, REFRESH_MS.rooms], [loadDoor, REFRESH_MS.door],
          [loadEnergy, REFRESH_MS.energy], [loadMembrane, REFRESH_MS.membrane],
          [() => loadSpend().then(() => { if (mine === generation && live()) return loadBudget(); }), REFRESH_MS.spend],
        ];
        polls.forEach(([read, period], index) => {
          let reading = false;
          const tick = () => {
            if (mine !== generation) return;
            if (live() && !reading) {
              reading = true;
              void read().finally(() => { reading = false; });
            }
            timers[index] = setTimeout(tick, period);
          };
          timers[index] = setTimeout(tick, period - index * 175);
        });
        source
          .onLive((event) => {
            if (event.type === 'link') {
              if (mine !== generation) return;
              const prevLink = link();
              if (event.state === 'open' && prevLink !== null && prevLink !== 'open') { reconcileCallHistory(); void readHeldTruth(); }
              if (event.state === 'open' && prevLink !== 'open') deliveryChecks.catchUp();
              setLink(event.state);
              if (event.state !== 'open') {
                if (touchSendFirstEnabled()) dropOverviewCapabilities();
                budgetRevision += 1;
                setBudgetConfirmed(false);
              } else if (live()) {
                if (touchSendFirstEnabled() && prevLink !== null && prevLink !== 'open') void loadOverview();
                void loadSpend().then(() => { if (mine === generation && live()) return loadBudget(); });
              }
              // Back after a gap: re-read the open track so nothing is missed.
              if (event.state === 'open' && live() && track()) loadThread(track()!);
              // The other rows: a message that came while the socket was down reached no live event.
              // A first open counts too: the first preview read can be older than the socket.
              if (event.state === 'open' && prevLink !== 'open' && live()) previewsAfterGap();
              if (event.state === 'open' && live() && caps().membrane) void loadMembrane();
              return;
            }
            if (event.type === 'membrane') {
              foldMembrane((log) => membraneNode(log, event.event, { contacts: contactSet() }));
              if (event.event.verdict === 'admitted') energyAfterEvent();
              return;
            }
            if (event.type === 'message') noticeJoin(event.message.sender);
            if (event.type === 'message' && isPorchKind(event.message.kind)) return;
            // Call signals ring or steer the call; they are not chat.
            if (event.type === 'message' && isCallKind(event.message.kind)) {
              const other = event.message.sender.toLowerCase() === ownId().toLowerCase() ? event.message.recipient : event.message.sender;
              noteCallHistory(other.toLowerCase());
              // Each engine takes only its own: meeting legs carry a roster.
              void calls.receive(event.message, ownId());
              // Meetings are app-to-app WebRTC mesh: hidden and unreachable in M6 builds.
              if (routedCalls) return;
              const beforeMeeting = meetingView();
              // receive admits offers synchronously, before its first await. Snapshot this
              // event's transition now so an ignored signal cannot claim a later invitation.
              void meetings.receive(event.message, ownId());
              const invited = meetingView();
              if (invited.phase === 'invited' && invited.id && (beforeMeeting.phase !== 'invited' || beforeMeeting.id !== invited.id)) {
                notifications?.call(invited.id, callNotifyName(event.message.sender), () => meetingView().phase === 'invited' && meetingView().id === invited.id);
              }
              return;
            }
            if (event.type === 'message' || event.type === 'delivery') {
              foldMembrane((log) =>
                membraneLive(log, event, { ownId: ownId(), contacts: contactSet(), threads: threads.t, nowMs: Date.now(), nodeMembrane: caps().membrane }),
              );
            }
            if (event.type === 'message') {
              const m = event.message;
              const chat = roomOf(m, ownId());
              const about = chat ? { kind: 'bound' as const, id: chat.room.id } : trackOf(m, event.room_id, ownId());
              notifications?.message(m, ownId(), nameOf(m.sender), about ? () => {
                setWalletTab(null); setContextOpen(false); setPhoneTab('chats'); setTrack(about);
              } : undefined);
              setEnergyAt(Date.now());
              energyAfterEvent();
            }
            if (event.type === 'delivery') {
              if (event.status === 'delivered' || event.status === 'rejected') deliveryChecks.confirm(event.message_id);
              const next = applyDelivery(deliveries, event);
              if (next !== deliveries) setDeliveries(event.message_id, next[event.message_id]);
              return;
            }
            // Our own message echoed before its receipt: the bubble still sending
            // claims it, so one send never shows twice.
            const echoed = event.type === 'message' && claimEcho(event.message, event.room_id);
            if (event.type === 'message' && roomOf(event.message, ownId())) {
              // A room chat: unread in its room, kept (hidden) in the member's 1:1 history.
              const m = event.message;
              const peer = (isOutgoing(m, ownId()) ? m.recipient : m.sender).toLowerCase();
              setThreads('t', trackKey({ kind: 'peer', id: peer }), (old) => mergeMessages(old ?? [], [m]));
              if (!echoed) setThreads('fresh', m.id, true);
              foldRooms([m], true);
              return;
            }
            const next = applyLive(threads.t, threads.unread, readingKey(), event, ownId());
            if (!next.key) return;
            if ((next.unread[next.key] ?? 0) > (threads.unread[next.key] ?? 0) && !firstUnread.has(next.key) && event.type === 'message') firstUnread.set(next.key, event.message.id);
            setThreads(
              produce((s) => {
                s.t = next.threads;
                s.unread = next.unread;
                if (event.type === 'message' && !echoed) s.fresh[event.message.id] = true;
              }),
            );
          })
          .then((off) => {
            if (mine !== generation) {
              off();
              return null;
            }
            unlisten = off;
            hearPaySettled();
            // The link state comes from the host's socket, replayed on the channel
            // just subscribed: the bridge usually opened before this shell mounted.
            return source.liveLink();
          })
          .catch((e) => setErrors('live', String(e)));
    }),
  );

  // The node says what it can report (`/status`): start reading N1 / N2 when it does.
  createEffect(on(() => props.active && caps().energy, (on) => void (on && loadEnergy()), { defer: false }));
  createEffect(on(() => props.active && caps().membrane, (on) => void (on && loadMembrane()), { defer: false }));

  // Opening a track: load history, quote its cost. Its unread count is cleared by the effect
  // above, and only once someone looks: a chat picked at a background start stays unread.
  createEffect(
    on(track, (t) => {
      if (!t || !props.active) return;
      quoteRead++;
      setQuote(null);
      setQuoteError(undefined);
      setRoomQuote(null);
      loadThread(t);
      if (t.kind === 'peer') {
        void loadPrice(t);
        if (filePrice() === null) void attempt('quote', () => source.filePrice(), setFilePrice);
      }
      if (t.kind === 'room') {
        void attempt('quote', () => source.roomQuote(t.id), (q) => {
          if (track() && trackKey(track()!) === trackKey(t)) setRoomQuote(q);
        });
        void attempt('members', () => source.roomMembers(t.id), (m) => setMembers(t.id, m));
      }
      setContextOpen(false);
    }),
  );

  onCleanup(() => {
    clearInterval(clockTimer);
    clearTimeout(energySoon);
    stop();
  });

  // ---- actions ------------------------------------------------------------

  const addArtifact = (t: TrackRef, artifact: NewArtifact) => {
    const key = trackKey(t);
    const full = { id: `local-${artifactSeq++}`, at: artifact.at ?? Date.now(), ...artifact } as Artifact;
    setArtifacts(key, (old) => [...(old ?? []), full]);
    return full.id;
  };
  /**
   * A parked record the host names that this page has no card for (after a restart): its card,
   * from the host's read. The host keeps no words, so it offers Stop retrying, not Deliver again.
   * A card made this way goes once the host no longer names its record.
   */
  const showParked = (parked: ParkedView[] | undefined) => {
    if (!parked) return;
    const named = new Set(parked.map((p) => p.id));
    for (const key of Object.keys(artifacts)) {
      if ((artifacts[key] ?? []).some((a) => a.type === 'undelivered' && a.fromHost && !named.has(a.pendingId ?? ''))) {
        setArtifacts(key, (old) => (old ?? []).filter((a) => !(a.type === 'undelivered' && a.fromHost && !named.has(a.pendingId ?? ''))));
      }
    }
    // A card whose record the host names as parked says the others can still be written to.
    for (const key of Object.keys(artifacts)) {
      if ((artifacts[key] ?? []).some((a) => a.type === 'undelivered' && !a.parked !== !named.has(a.pendingId ?? ''))) {
        setArtifacts(key, (old) => (old ?? []).map((a) => a.type === 'undelivered' && !a.parked !== !named.has(a.pendingId ?? '')
          ? { ...a, parked: named.has(a.pendingId ?? '') ? true as const : undefined } : a));
      }
    }
    for (const p of parked) {
      if (Object.values(artifacts).some((list) => (list ?? []).some((a) => a.type === 'undelivered' && a.pendingId === p.id))) continue;
      addArtifact({ kind: 'peer', id: p.peer }, { type: 'undelivered', text: '', paid: { paid_msat: p.paid_msat, retry: false }, note: null, admission: null, pendingId: p.id, fromHost: true, parked: true });
    }
  };
  const dropArtifact = (t: TrackRef, id: string) => {
    sendingSince.delete(id);
    setArtifacts(trackKey(t), (old) => (old ?? []).filter((x) => x.id !== id));
  };
  /**
   * An outgoing live message that matches a bubble still sending (same track,
   * same text, the earliest pressed without a leg to that recipient yet) is that
   * send's echo. Sends go out strictly in press order, so the earliest is right.
   * A message already known (a replay) is never claimed.
   */
  const claimEcho = (m: Message, roomId: string | null): boolean => {
    if (!isOutgoing(m, ownId())) return false;
    const to = m.recipient.toLowerCase();
    const key = roomId ? trackKey({ kind: 'room', id: roomId.toLowerCase() }) : trackKey({ kind: 'peer', id: to });
    if ((threads.t[key] ?? []).some((x) => x.id === m.id) || (threads.t[trackKey({ kind: 'peer', id: to })] ?? []).some((x) => x.id === m.id)) return false;
    const list = artifacts[key] ?? [];
    if (list.some((a) => a.type === 'sending' && a.echoes?.some((e) => e.id === m.id))) return true;
    // Only a message written around or after the press (any node clock skew allowed for).
    const owner = list.find((a) => a.type === 'sending' && a.text === m.plaintext && m.timestamp >= a.at - ECHO_SKEW_MS && !(a.echoes ?? []).some((e) => e.to === to));
    if (!owner) return false;
    setArtifacts(key, (old) => (old ?? []).map((a) => (a.id === owner.id && a.type === 'sending' ? { ...a, echoes: [...(a.echoes ?? []), { id: m.id, to }] } : a)));
    return true;
  };

  /** At a peer receipt: frees `messageId` from other bubbles; returns this bubble's echoes that were not it. */
  const settleEchoes = (t: TrackRef, bubbleId: string, messageId: string): Message[] => {
    const key = trackKey(t);
    const list = artifacts[key] ?? [];
    const mine = list.find((a) => a.id === bubbleId);
    const wrong = mine?.type === 'sending' ? (mine.echoes ?? []).filter((e) => e.id !== messageId).map((e) => e.id) : [];
    setArtifacts(key, (old) => (old ?? []).map((a) => (a.type === 'sending' && a.id !== bubbleId && a.echoes?.some((e) => e.id === messageId)
      ? { ...a, echoes: a.echoes.filter((e) => e.id !== messageId) } : a)));
    const known = threads.t[key] ?? [];
    return wrong.flatMap((id) => known.filter((m) => m.id === id));
  };
  /** A released echo: another bubble with the same words may take it, else it shows as itself. */
  const reclaimEcho = (t: TrackRef, m: Message) => {
    const key = trackKey(t);
    const to = m.recipient.toLowerCase();
    const owner = (artifacts[key] ?? []).find((a) => a.type === 'sending' && a.text === m.plaintext && m.timestamp >= a.at - ECHO_SKEW_MS && !(a.echoes ?? []).some((e) => e.to === to));
    if (owner) setArtifacts(key, (old) => (old ?? []).map((a) => (a.id === owner.id && a.type === 'sending' ? { ...a, echoes: [...(a.echoes ?? []), { id: m.id, to }] } : a)));
  };
  /**
   * The operation a card names. A failed card's id is only *linked*: the host
   * names the operation an error is about, which may be another one (its
   * pending fence), so it never identifies, deletes or relabels that card as sent.
   */
  /** A pending read card ends when the operation it waits on is the one confirmed. */
  const endCard = (peer: string, opId: string) => {
    const key = peer.toLowerCase();
    const step = doorstep[key];
    if (step?.pending && step.unknown_op === opId) setDoorstep(key, { ...step, pending: false, unknown_op: undefined });
  };
  const opOf = (a: Artifact): string | undefined =>
    a.type === 'failed' ? a.error.operation_id : a.type === 'undelivered' ? a.operationId : a.type === 'restored' ? a.op.op_id : undefined;
  /** Operations a receipt confirmed: an op list snapshot never brings them back as open. */
  const confirmedOps = new Set<string>();
  /**
   * The one step every successful receipt takes (send, approved send, retry
   * delivery, file): remembered as confirmed, and a card restored for that same
   * operation gives way to it. Failed cards are only linked, never removed here.
   */
  const confirmOperation = (t: TrackRef, opId: string | undefined, messageId: string) => {
    if (!opId) return;
    confirmedOps.add(opId);
    if (t.kind === 'peer') admittedBy(opId, t.id);
    // A receipt for the send whose result was unknown: its card's door is open.
    if (t.kind === 'peer') endCard(t.id, opId);
    setArtifacts(trackKey(t), (old) => (old ?? [])
      .filter((a) => a.type !== 'restored' || a.op.op_id !== opId)
      // A failed card linked to it keeps its words; its cached money claim (e.g. "not paid") is superseded by the receipt.
      .map((a) => (a.type === 'failed' && a.error.operation_id === opId ? { ...a, op: undefined, confirmedBy: messageId } : a)));
  };
  /**
   * The host's op list for a peer: each card about an operation learns the
   * host's record of it; a message send still open with no card here (the app
   * restarted, the reply was lost) comes back as a restored card. Read only.
   */
  const foldOps = (t: TrackRef, list: OpList) => {
    if (t.kind !== 'peer') return;
    const key = trackKey(t);
    // A read card whose first send's result was unknown: the node's record of
    // that very operation (by id, never by clock) says whether it went through.
    const step = doorstep[t.id.toLowerCase()];
    const own = (o: OpView) => o.peer.toLowerCase() === t.id.toLowerCase();
    if (step?.pending && step.unknown_op && list.operations.some((o) => own(o) && o.op_id === step.unknown_op && DOOR_OPEN_OP.has(o.state))) {
      endCard(t.id, step.unknown_op);
    }
    for (const o of list.operations) if (DOOR_OPEN_OP.has(o.state)) admittedBy(o.op_id, o.peer);
    // A snapshot may predate a receipt: a confirmed operation is never shown as open again.
    const byId = new Map(list.operations.filter((o) => o.peer.toLowerCase() === t.id.toLowerCase() && !confirmedOps.has(o.op_id)).map((o) => [o.op_id, o]));
    const known = new Set((threads.t[key] ?? []).map((m) => m.id));
    setArtifacts(key, (old) => {
      const cur = old ?? [];
      const seen = new Set(cur.map(opOf).filter(Boolean));
      const next = cur.map((a) => {
        const op = byId.get(opOf(a) ?? '');
        if (!op) return a;
        if (a.type === 'failed') return a.confirmedBy ? a : { ...a, op };
        if (a.type === 'restored') return { ...a, op };
        return a;
      });
      // A bubble still sending here is an op the host has open with no id on our side yet: restore nothing
      // until it settles (its receipt or error then names its op, and a later read sees the rest).
      if (cur.some((a) => a.type === 'sending')) return next;
      const fresh = [...byId.values()].filter((o) => o.kind === 'message' && RESTORE_OP.has(o.state) && !seen.has(o.op_id) && !(o.message_id && known.has(o.message_id)));
      // Oldest first, after everything already here: the host keeps no time for them.
      const at = Date.now();
      return [...next, ...fresh.reverse().map((op, i) => ({ id: `op-${op.op_id}`, at: at + i, type: 'restored' as const, op }))];
    });
  };
  const loadOps = (t: TrackRef) => {
    if (t.kind !== 'peer') return;
    // All peers: the host's pending fence is global, so any open op may later name another send's refusal.
    // A failed read establishes nothing: the cards stay as they are.
    // The same read also names the box's operation of each own message: handed to the open chat's
    // recall, which takes it only if this is still the chat open now.
    void source.opList().then((list) => { foldOps(t, list); deliveryRecheck.offer(t.id, list); }, () => deliveryRecheck.offer(t.id, null));
  };

  // The send queue: app-level, so navigation (another chat, Discover,
  // Settings) never loses a message, a press order or a hold. Composers only
  // press into it and read from it.
  let sendChain: Promise<void> = Promise.resolve();
  let queued = 0;
  // An unknown result: nothing new goes out until a pending check answers.
  const [checkFirst, setCheckFirst] = createSignal(false);
  // Paid but not delivered (or refused for good): the messages already queued
  // behind it wait; once the queue is empty a new press goes to the host.
  let queueHold = false;
  // Why the queue holds, said on each message it keeps back.
  let holdWhy = tr('caNotSentNothingPaidAnEarlierPaymentSResult');
  // Only a pending check lifts "check first"; a released undelivered record lifts the paid hold.
  createEffect(on(reconciled, () => { setCheckFirst(false); queueHold = false; }, { defer: true }));
  createEffect(on(pendingRevision, () => { queueHold = false; }, { defer: true }));
  let box: SendBox | null = null;
  const [sendLive, setSendLive] = createSignal({ text: '', seq: 0 });
  // Clear, then say it: a repeat of the same words is announced again.
  const announce = (text: string) => {
    setSendLive((l) => ({ text: '', seq: l.seq + 1 }));
    setTimeout(() => setSendLive((l) => ({ ...l, text })), 0);
  };
  const queue: SendQueue = {
    enqueue: (job) => {
      queued++;
      const run = sendChain.then(job).finally(() => { if (--queued === 0) queueHold = false; });
      sendChain = run.catch(() => {});
      return run;
    },
    held: () => untrack(checkFirst) || queueHold,
    blocked: () => (checkFirst() ? tr('caAPaymentResultIsNotKnownYetNothingWas') : null),
    settled: (r, t, text, at) => {
      // Only a code proven unpaid is "refused" (words back, resend offered); anything else is held as unknown.
      const outcome = r.ok ? 'sent' : provenUnpaid(r.error.code) ? 'refused' : paidUndelivered(r) || r.error.code === 'failed_paid' ? 'paid' : 'unknown';
      if (outcome === 'unknown') { setCheckFirst(true); holdWhy = tr('caNotSentNothingPaidAnEarlierPaymentSResult'); }
      if (outcome === 'paid') {
        queueHold = true;
        if (!untrack(checkFirst)) holdWhy = paidUndelivered(r)
          ? tr('caNotSentNothingPaidAnEarlierMessageWasPaid')
          : tr('caNotSentNothingPaidAnEarlierMessageWasPaid515');
      }
      const here = box && box.key() === trackKey(t) ? box : null;
      if (!r.ok && outcome === 'refused') {
        // Back in the box only where it was typed: the same composer, untouched since the press.
        if (here && here.id === at.box && here.revision() === at.revision && !here.draft()) {
          here.setDraft(text);
          // A hold the host refused with: pressing Send again cannot help, so no invitation to.
          if (!here.note()) here.setNote(tr(heldRefusal(r.error.message) ? 'caNotSentHeldBackInTheBox' : 'caNotSentYourMessageIsBackInTheBox'));
        } else {
          addArtifact(t, { type: 'unsent', text, why: 'refused', reason: r.error.message, error: r.error });
          if (here && !here.note()) here.setNote(tr('caNotSentNothingWasPaidTheMessageIsKept'));
        }
      }
      if (here && outcome === 'unknown') here.setNote(tr('caThePaymentResultIsNotKnownYetCheckPending'));
      announce(outcome === 'sent' ? tr('caMessageSent') : outcome === 'paid' ? (paidUndelivered(r) ? tr('caPaidNotDelivered') : tr('caPaidRefusedByTheirNode')) : outcome === 'unknown' ? tr('caMessagePaymentResultUnknown') : tr('caMessageNotSent'));
    },
    holdBack: (t, bubble, text) => {
      batch(() => {
        dropArtifact(t, bubble);
        addArtifact(t, { type: 'unsent', text, why: 'held', reason: untrack(checkFirst) ? tr('caNotSentNothingPaidAnEarlierPaymentSResult') : holdWhy });
      });
      announce(untrack(checkFirst) ? tr('caMessageHeldAnEarlierPaymentIsNotCheckedYet') : tr('caMessageHeldAnEarlierMessageWasPaidButNot'));
    },
    withdraw: (t, bubble, text, reason) => {
      // Checked before anything was dispatched: nothing was paid.
      batch(() => {
        dropArtifact(t, bubble);
        addArtifact(t, { type: 'unsent', text, why: 'refused', reason });
      });
      announce(tr('caMessageNotSent'));
    },
    attach: (b) => {
      box = b;
      return () => { if (box === b) box = null; };
    },
    live: sendLive,
  };
  // A payment logged while not final: read its outcome from the box's book (read-only),
  // and move its row forward once that is known. Never back, never on open or unknown.
  // Only reads: source.paymentOutcome is the one call to the box here (no send, no pay, no reconcile).
  const checkPaymentOutcomes = async () => {
    // A row and its chat card are one payment: whichever is still open is checked, and both move together.
    const ids = new Set([...openPayments(loggedActivity()).map((a) => a.pendingId!), ...openPaymentCards(Object.values(artifacts).flatMap((l) => l ?? []))]);
    const boxAtStart = sourceMemo();
    for (const id of ids) {
      if (sourceMemo() !== boxAtStart) return;
      const r = await act(() => source.paymentOutcome(id));
      // A box changed while asking: its answer is about the old box, and moves nothing.
      if (!r.ok || sourceMemo() !== boxAtStart) continue;
      updatePayment(id, r.value.status);
      for (const key of Object.keys(artifacts)) {
        if (!(artifacts[key] ?? []).some((a) => settleCard(a, id, r.value.status))) continue;
        setArtifacts(key, (old) => (old ?? []).map((a) => settleCard(a, id, r.value.status) ?? a));
      }
    }
  };
  // The Wallet's history of payments and invoices made here (the node lists neither).
  createEffect(() => {
    const entries: LoggedActivity[] = [];
    for (const [key, list] of Object.entries(artifacts)) {
      const who = key.startsWith('peer:') || key.startsWith('room:') ? key.slice(5) : null;
      for (const a of list ?? []) {
        const entry = artifactActivity(a, who);
        if (entry) entries.push(entry);
      }
    }
    untrack(() => logActivity(entries));
  });

  let settingsBusy = () => false;
  let walletBusy = () => false;
  const [pairingBlockingActions, setPairingBlockingActions] = createSignal(0);
  usePairingActivity(() => pairingBlockingActions() > 0 || contextOpen() || walletTab() !== null ||
    spend()?.state === 'pending' || device()?.state === 'pending' || !!budget()?.waiting_for_owner);
  /** A phone pairing, not the owner: it cannot approve spending itself. */
  const phonePairing = () => props.phone === true && props.remote === true && props.localApproval !== true;
  /** What a send's authority rests on; a refusal holds until one of these changes. */
  const sendAuthorityKey = () => JSON.stringify([props.spendScoped === true, budget()?.node_grant ?? null]);
  const [sendRefusedAt, setSendRefusedAt] = createSignal<string | null>(null);
  // A new token or grant ends the hold: the next press asks the box again.
  createEffect(() => { const key = sendAuthorityKey(); if (untrack(sendRefusedAt) !== null && untrack(sendRefusedAt) !== key) setSendRefusedAt(null); });
  // With no peer (a room, a call to come) only a token `spend` or a grant can let it go.
  const sendGate = (peer?: string): string | null => {
    if (!phonePairing()) return null;
    if (sendRefusedAt() !== null && sendRefusedAt() === sendAuthorityKey()) return tr('phoneSendNeedsSpendApproval');
    if (props.spendScoped === true) return null;
    const grant = budget()?.node_grant ?? null;
    // A contact envelope is carried by a grant, so a grant alone already lets the send go.
    const envelopeLive = peer !== undefined && (grant?.envelopes?.[peer.toLowerCase()] ?? 0) > Date.now();
    if (grant !== null || envelopeLive) return null;
    return tr('phoneSendNeedsSpendApproval');
  };
  /** Run one action (`about`: the person it goes to). An approval error re-reads the window; the caller shows the rest. */
  /**
   * On this Mac's own box, where a first message to a contact asks this Mac's Touch ID once
   * (`firstContactSelfOffered`), a file, a Retry delivery or a call to a contact the box has not
   * let in yet is not "for the node's owner, at the node": that is this person, and the step
   * that works is a message to them first. A box at home keeps its words.
   */
  // Only where that message really is one Touch ID here: this Mac is the box's only owner device.
  const ownMacContactFirst = () => props.remote !== true && props.phone !== true && actions.firstContactSelfOffered?.() === true
    && actions.firstContactSelfLikely?.() === true;
  // Matched on the host's own answer, before it is put in the app's language: the host gives
  // this refusal no code of its own (`owner_only` is shared), only its fixed English sentence.
  const ownMacContactWords = (raw: unknown, error: ActionError): ActionError => {
    // "Set up biometric approvals again" is no way back on this Mac's own box: what is true, and no cure named.
    if (error.code === 'device_invalid' && props.localOwner === true && props.remote !== true) {
      void loadDevice();
      return { ...error, message: `${tr('ownMacKeyGone')} ${tr('ownMacKeyGoneStep')}` };
    }
    const host = raw && typeof raw === 'object' ? raw as { code?: unknown; message?: unknown } : null;
    return host?.code === 'owner_only' && host.message === HOST_APPROVE_CONTACT_FIRST && ownMacContactFirst()
      ? { ...error, message: tr('ownMacContactMessageFirst') }
      : error;
  };
  const act = async <T,>(run: () => Promise<T>, about?: TrackRef): Promise<Outcome<T>> => {
    const asked = askNow();
    setPairingBlockingActions(n => n + 1);
    try {
      return { ok: true, value: await run() };
    } catch (e) {
      const error = ownMacContactWords(e, asActionError(e));
      // Sent to them, so it is news about them whatever chat is open now: a card about it stays in theirs.
      if (about && recipientOffline(error)) sawOffline(about, asked);
      if (needsApproval(error) || error.code === 'spend_refused' || error.code === 'grant_ended') void loadSpend();
      // Only the box's own refusal holds Send. spend_locked is this app's local approval
      // (closed or changed mid-send); approving again changes nothing in the hold key, so
      // holding on it would leave the phone on "approve spending" until a restart.
      if (phonePairing() && error.code === 'spend_refused') setSendRefusedAt(sendAuthorityKey());
      return { ok: false, error };
    } finally { setPairingBlockingActions(n => n - 1); }
  };
  /** A message the node took: show it in the thread with what it paid. */
  const sentOne = (t: TrackRef, receipt: SendReceipt, text: string, entrance = true) => {
    confirmOperation(t, receipt.operation_id, receipt.message_id);
    // A message reached them (a send, a Retry delivery, a room leg): their door
    // is open, so a read card for them no longer waits for its first send.
    if (t.kind === 'peer' && doorstep[t.id.toLowerCase()]?.pending) setDoorstep(t.id.toLowerCase(), 'pending', false);
    setPaid(receipt.message_id, receipt.amount_msat);
    rememberCost(ownId(), receipt.message_id, receipt);
    setAllowances(receipt.message_id, {
      total_msat: receipt.total_msat ?? receipt.amount_msat + (receipt.readmission_msat ?? 0) + (receipt.max_routing_fee_msat ?? 0),
      max_routing_fee_msat: receipt.max_routing_fee_msat ?? 0,
      fee_paid_msat: receipt.fee_paid_msat,
      ...(receipt.readmission_msat ? { readmission_msat: receipt.readmission_msat } : {}),
    });
    if (!deliveries[receipt.message_id]) setDeliveries(receipt.message_id, deliveryFromReceipt(receipt));
    if (receipt.operation_id && ['sent', 'queued'].includes(deliveries[receipt.message_id]?.status))
      deliveryChecks.watch(receipt.operation_id, receipt.message_id);
    const sent = sentMessage(receipt, ownId(), text);
    if (entrance) setThreads('fresh', receipt.message_id, true);
    setThreads('t', trackKey(t), (old) => mergeMessages(old ?? [], [sent]));
    foldRooms([sent], false);
  };

  /**
   * One room chat: each confirmed leg in turn through the ordinary 1:1 send
   * (its budget, window, journal and exactly-once rules), capped at the price
   * the owner confirmed for that member. A paid leg that was not delivered
   * waits in that member's chat, where its only safe retry lives.
   */
  const roomSend = async (room: LocalRoom, legs: LegPlan[], plaintext: string, text: string) => {
    const outcomes = await sendRoom(legs, plaintext, async (peer, body, maxMsat) => {
      const t: TrackRef = { kind: 'peer', id: peer };
      paymentGeneration++;
      const r = await act(() => source.send(peer, false, body, maxMsat), t);
      void loadBudget();
      if (r.ok) sentOne(t, r.value, body);
      else if (r.error.code === 'payment_settled_undelivered' && r.error.undelivered) {
        addArtifact(t, { type: 'undelivered', text: body, paid: r.error.undelivered, note: null, admission: null, pendingId: r.error.pending_id ?? null });
        if (r.error.pending_id) setHostPending(r.error.pending_id);
      }
      return r;
    });
    setRoomSends(room.id, (old) => [...(old ?? []), { at: Date.now(), text, outcomes }]);
    void loadWallet();
    return outcomes;
  };
  /**
   * The box was read and has no channel at all, so nothing it sends can be paid. Channels that
   * exist but are not active yet (reconnecting after a restart) do not count, and an unknown read
   * never blocks.
   */
  const boxNoChannel = (): boolean => walletKnown() && !errors.wallet && listsNoChannel(wallet());
  /** A call's hold has nothing to sit on then (the node holds a call on one active channel's outbound): Ring waits. */
  const callNoChannel = (): boolean => nodeRoutedAudio() && boxNoChannel();
  /**
   * A message stops at the press then. Only where the box runs its own Lightning: another kind
   * of wallet lists no channels at all and pays all the same, so its empty list says nothing.
   * After the box said "no channel", a read that fails leaves that answer standing: the press
   * still stops, and no approval is asked, until a read shows a channel.
   */
  const sendNoChannel = (): boolean => {
    if (overview()?.lightning_backend !== 'ldk') return false;
    if (boxNoChannel()) return true;
    return (!walletKnown() || !!errors.wallet) && sameBox(noChannelBox(), ownId());
  };
  // "No channel" is the wallet's last read, up to a poll old. A chat opened then asks the box again,
  // so a first channel that came meanwhile is known before anything is typed.
  createEffect(on(() => { const t = track(); return t && (t.kind === 'peer' || t.kind === 'room') ? trackKey(t) : null; },
    (open) => { if (open && untrack(sendNoChannel)) void loadWallet(); }, { defer: true }));
  const callGate = (): string | null => {
    if (phonePairing()) {
      // `no_grant` is callReadiness's first check, so continuity and the minute limit cannot change it.
      const readiness = callReadiness({ grant: budget()?.node_grant ?? null, now: Date.now(), continuity: false });
      const noGrant = nodeRoutedAudio() && !readiness.ready && readiness.reason === 'no_grant';
      if (sendGate() !== null || noGrant) return tr('phoneCallNeedsSpendApproval');
    }
    return callNoChannel() ? tr('callNoChannelYet') : null;
  };
  // The phone still rings (receive), but every answer, a free one too, is refused by the box
  // (node pin fresh_paired_phone_cannot_send_even_a_free_message): Answer waits, and Decline only stops it here.
  // A paid answer from a box with no channel cannot be paid, the same rule as Ring. A free answer
  // (both nodes take free replies) needs no channel, so it is never held here. A decline is a paid
  // hangup too, so the card offers Dismiss, which sends nothing and stops the ring here.
  const answerGate = (peer: string | null | undefined): string | null => {
    if (phonePairing() && sendGate() !== null) return tr('phoneAnswerNeedsSpendApproval');
    const free = !!peer && freeReplies(overview()?.capabilities, peerById().get(peer.toLowerCase()));
    return !free && callNoChannel() ? tr('callNoChannelAnswer') : null;
  };
  /** A budget open for autopay, or the owner's ten-minute window: the app may pay now. */
  const roomCanSpend = () => {
    const b = budget();
    if (b?.paused) return false;
    return (!!b && !b.waiting_for_owner && b.autopay.state === 'open') || spendLine(spend(), now()).open;
  };
  /**
   * This Mac on its own box can approve its own weekly budget (node #820) and
   * nothing lets the app pay yet: no open budget, window or live grant. The
   * card is offered once after setup, stays under Budget, and the first Send
   * says so in one line instead of failing.
   */
  /** This Mac signs invites for its own box (node #821). */
  const ownInvites = () => localSelf() && device()?.state === 'registered' && overview()?.capabilities?.includes(OWNER_DEVICE_LOCAL_INVITES) === true;
  /** Known not to: the box lacks it, or this Mac is not its owner device. While that is being read, neither way is offered. */
  const oldInvites = () => {
    const o = overview();
    if (!o || ownInvites()) return false;
    if (o.capabilities?.includes(OWNER_DEVICE_LOCAL_INVITES) !== true) return true;
    if (props.remote === true) return false; // Said by invitesOnTheBoxOnly.
    if (!localSelfOffered()) return true;
    return deviceRead() && (device()?.state !== 'registered' || deviceKeys() !== null || approvalsError() !== null);
  };
  /** The box takes invites only from the app on its own computer, and this app reaches the box over the link. */
  const invitesOnTheBoxOnly = () => props.remote === true && overview()?.capabilities?.includes(OWNER_DEVICE_LOCAL_INVITES) === true;
  const weeklyBox = () => localSelf() && weeklyOffer(overview()?.capabilities, deviceKeys(), device()?.state === 'registered', now())?.self === true;
  const weeklyNeeded = () => {
    if (!localSelf() || roomCanSpend()) return false;
    if (!weeklyBox()) return false;
    const g = budget()?.node_grant;
    return !(g && g.expires_at_ms > now() && g.remaining_msat > 0);
  };
  /** Someone to write to, or an invitation out: before that an amount for messages has no reason yet, and it is
   *  asked for where the first friend is met. */
  const hasSomeone = () => peers().some((p) => !isStarterHub(p)) || anyInviteWaiting(ownId(), now());
  // "Later" holds for the week it was pressed in: it ends with the next approval the box reports,
  // and after seven days at most. An older app's mark ("1") had no week: the card is offered once more.
  const weeklyLaterKey = () => `bitsov.weeklyLater.${(props.ownId ?? '').toLowerCase()}`;
  const [weeklyLaterAt, setWeeklyLaterAt] = createSignal<number | null>(null);
  // The grant "Later" was pressed under (its end time, the box's own figure), or none: that grant,
  // spent or not, is never the next week.
  const [weeklyLaterGrant, setWeeklyLaterGrant] = createSignal<number | null>(null);
  createEffect(on(() => props.ownId, () => {
    try {
      const v = JSON.parse(localStorage.getItem(weeklyLaterKey()) ?? 'null') as { at?: unknown; grant?: unknown } | null;
      const ok = v && typeof v === 'object' && Number.isSafeInteger(v.at);
      setWeeklyLaterAt(ok ? v.at as number : null);
      setWeeklyLaterGrant(ok && Number.isSafeInteger(v.grant) ? v.grant as number : null);
    } catch { setWeeklyLaterAt(null); setWeeklyLaterGrant(null); }
  }));
  const weeklyLater = () => {
    const at = weeklyLaterAt();
    // `now` ticks behind the press by up to a second: a press just made counts as now.
    return at !== null && now() - at < WEEKLY_LATER_MS;
  };
  const dropWeeklyLater = () => {
    try { localStorage.removeItem(weeklyLaterKey()); } catch { /* the signal still ends it here */ }
    setWeeklyLaterAt(null);
    setWeeklyLaterGrant(null);
  };
  createEffect(() => {
    const g = budget()?.node_grant;
    // A new week was approved since (another grant, live, with money left): its card is offered again
    // when that week ends. The grant "Later" was pressed under never counts, spent or not.
    if (weeklyLaterAt() !== null && g && g.expires_at_ms > now() && g.remaining_msat > 0 && g.expires_at_ms !== weeklyLaterGrant()) untrack(dropWeeklyLater);
  });
  const putWeeklyOff = () => {
    const at = Date.now();
    const grant = budget()?.node_grant?.expires_at_ms ?? null;
    try { localStorage.setItem(weeklyLaterKey(), JSON.stringify({ at, grant })); } catch { /* kept for this session only */ }
    setWeeklyLaterAt(at);
    setWeeklyLaterGrant(grant);
  };
  /** Why the app may not pay now: never set up, paused, or set up but its approval is not open. */
  const roomSpendBlock = (): 'unset' | 'paused' | 'closed' | null => {
    if (roomCanSpend()) return null;
    const b = budget();
    if (b?.paused) return 'paused';
    return b || spend()?.state === 'expired' ? 'closed' : 'unset';
  };
  /** Through the budget alone, a member it would refuse before paying is skipped here. */
  const roomBudgetSkip = (peer: string, msat: number): string | null => {
    const b = budget();
    if (!b || spendLine(spend(), now()).open) return null;
    switch (roomSkipFor(budgetStand(b, peer, false, msat))) {
      case 'first': return tr('caNoBudgetForThemYetMessageThemOnceIn');
      // Their first message costs more than the most a budget for them may be: skipped, not charged.
      case 'first_short': return tr('firstShortButton');
      case 'contact_used': return tr('caTheirBudgetIsUsedUpForTodayNotCharged');
      default: return null;
    }
  };
  const createRoom = async (picks: string[]) => {
    const room = rememberRoom(await newRoom(ownId(), picks));
    setRoomPlan(false);
    if (room) setTrack({ kind: 'bound', id: room.id });
  };
  /**
   * A direct payment whose result is not proven either way holds every paid send,
   * as a message's or a file's does: nothing more goes from this app until a
   * pending check answers, so a second press never meets the host's refusal.
   */
  const holdIfOpen = (r: Outcome<PaymentReceipt>) => {
    const open = r.ok
      ? r.value.status !== 'settled' && r.value.status !== 'failed'
      : !provenUnpaid(r.error.code) && !paidUndelivered(r) && r.error.code !== 'failed_paid';
    if (open) setCheckFirst(true);
  };
  /** A failed action that is not an approval or budget question stays in the track as a record. */
  const recordFailure = <T,>(t: TrackRef, action: string, unsure: string, outcome: Outcome<T>, text?: string, payment?: true): Outcome<T> => {
    // The host named its current record (a paid send it now waits on, or the one that refused this send).
    if (!outcome.ok && ['payment_settled_undelivered', 'undelivered_pending'].includes(outcome.error.code) && outcome.error.pending_id) setHostPending(outcome.error.pending_id);
    // A send that did not cross (price, setpoint) is also a membrane reading. A
    // price refusal stands at their door in the track instead of a failure row.
    if (!outcome.ok) foldMembrane((log) => membraneRefused(log, outcome.error, trackKey(t), Date.now()));
    // A message whose outcome is not proven unpaid always keeps a card with its words (`text`), whatever its code.
    const keeps = text !== undefined;
    if (!outcome.ok && (keeps || (payment ? paymentRefusalHasCard(outcome.error) : refusalHasCard(outcome.error)))) {
      addArtifact(t, { type: 'failed', action: failureHeading(outcome.error.code, action, unsure), error: outcome.error, ...(text !== undefined ? { text } : {}), ...(payment ? { payment } : {}) });
    }
    return outcome;
  };

  // Calls: media is peer to peer in this webview; each signal is one paid send.
  const [callView, setCallView] = createSignal<CallView>(CALL_IDLE);
  // Only ever set on a build with sealing on. Null: the plain label.
  const [callSeal, setCallSeal] = createSignal<SealState | null>(null);
  const [callWords, setCallWords] = createSignal<string[] | null>(null);
  // Each connection gets its own label setter; only the newest may change the label.
  const nextSealLabel = sealLabelScope((state, words) => {
    setCallSeal(state);
    setCallWords(words ?? null);
  });
  // This session, never stored: the call limit (`max_call_minutes`) the box's latest `/status`
  // reports, else the one it last pinned on one of our reservations (older nodes). The
  // contact-budget line in the call confirm and the pre-Ring hold check use it; while it is
  // unknown neither does anything and the node stays the authority.
  const [seenCallLimit, setSeenCallLimit] = createSignal<{ node: string; minutes: number } | null>(null);
  createEffect(() => {
    const minutes = knownCallLimit(callView().minutes?.reservation?.max_call_minutes);
    const node = ownId();
    if (node && minutes !== null) setSeenCallLimit({ node, minutes });
  });
  const callLimitMinutes = () => currentCallLimit(ownId(), overview(), seenCallLimit());
  /** The most minutes one call may last in all, where the app knows it. */
  const callMostMinutes = () => overview()?.max_renewed_call_minutes ?? null;
  /** Whether a call goes on past its first hold by itself: not in the beta, nor where that hold is already all a call may last. */
  const callRenews = () => !betaSpendLimitsEnabled() && holdRenewal(overview()?.capabilities)
    && !(callMostMinutes() !== null && (callLimitMinutes() ?? 0) >= callMostMinutes()!);
  // One route reading for the call engine, the Ring gate and the note: true on a known direct channel, false routed, null unknown.
  const callDirect = (peer: string, q: CallQuote) => directChannelTo(peerById().get(peer.toLowerCase()), wallet()?.channels ?? null, q);
  /** The node grant as the call confirm shows it; null when unknown or stale. */
  const shownCallGrant = () => grantUnknown() || (budget() !== null && (!budgetConfirmed() || !!errors.budgetPoll)) ? null : budget()?.node_grant ?? null;
  const callAsks = (): { words: string; live: boolean } | null => callAsksFor({
    remote: props.remote === true || phonePairing(),
    linkDown: !live(),
    moneyBlocked: moneyBlocked(),
    gate: callGate(),
    budgetRead: !!budget() && !grantUnknown() && budgetConfirmed(),
    paused: !!budget()?.paused,
    roomCanSpend: roomCanSpend(),
    ownMacOff: actions.ownMacOff?.() ?? null,
    weeklyNeeded: weeklyNeeded(),
    spendUnavailable: spend()?.state === 'unavailable',
  }, (key) => tr(key as Parameters<typeof tr>[0]));
  /**
   * Why no call to this contact can start as things are, or null: the box sets aside more minutes for
   * one call than a call may last here, or an open budget approval has no budget for this contact at
   * all (the host then asks for a first message; a call never opens one).
   */
  const ringNever = (peer: string, q: CallQuote | null): string | null => {
    if (!nodeRoutedAudio()) return null;
    const day = budget()?.max_daily_msat;
    const takes = q ? callHoldParts(q, callLimitMinutes(), callDirect(peer, q))?.mostMsat : undefined;
    if (day !== undefined && takes !== undefined && takes > day) return tr('callAboveDay', fmtAmount(takes, 'up'), fmtAmount(day, 'down'));
    const week = q && weeklyShort(peer, q);
    if (week && !canRenewFor(week.mostMsat)) return tr('callWeeklyTooSmall', fmtAmount(week.allowsMsat, 'down'), fmtAmount(week.mostMsat, 'up'));
    const [limit, most, b] = [callLimitMinutes(), callMostMinutes(), budget()];
    if (limit !== null && most !== null && limit > most) return tr('callBoxTooLong', String(limit), String(most));
    const row = b?.rows.find((r) => !r.room && r.target.toLowerCase() === peer.toLowerCase());
    return b && !b.paused && b.autopay.state === 'open' && row?.limit_msat == null ? tr('callNeedsMessageFirst', peerPlainName(peer)) : null;
  };
  const contactRow = (peer: string) => budget()?.rows.find((r) => !r.room && r.target.toLowerCase() === peer.toLowerCase());
  const accountedOf = (row: BudgetRow) => row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0);
  /** What this app's own rolling-day limit for a contact still lets a call take; null without one. */
  const appLeftFor = (peer: string): number | null => {
    const row = contactRow(peer);
    return row?.limit_msat == null ? null : Math.max(0, row.limit_msat - accountedOf(row));
  };
  /** What this app may still pay in all, today and this week, whoever it goes to; null before the budget is read. */
  const appAllLeft = (): number | null => {
    const b = budget();
    if (!b) return null;
    const day = b.ceiling_msat - (b.accounted_msat ?? b.spent_msat + b.unsettled_msat);
    return Math.max(0, Math.min(day, b.week_msat === undefined ? Infinity : b.week_msat - (b.week_accounted_msat ?? 0)));
  };
  /** Budget opens on this contact with this figure in its field; nothing changes before Save. */
  const [budgetEdit, setBudgetEdit] = createSignal<{ target: string; msat: number } | null>(null);
  const appLimitFor = (peer: string, mostMsat: number): (() => void) | null => {
    const [b, row] = [budget(), contactRow(peer)];
    if (!b || row?.limit_msat == null) return null;
    const needs = Math.ceil((accountedOf(row) + mostMsat) / 1000) * 1000;
    const msat = Math.min(needs, CALL_CONTACT_DAY_MSAT, b.ceiling_msat, b.spend_bounds?.daily_max_msat ?? Infinity);
    return msat > row.limit_msat ? () => { setBudgetEdit({ target: row.target, msat }); actions.openBudget?.(); } : null;
  };
  /**
   * Inside a live weekly budget the box takes a whole call (its hold and its offer) as one payment,
   * at most the figure that was signed. An approval the owner wrote beside it allows its own.
   */
  const weeklyShort = (peer: string, q: CallQuote): { allowsMsat: number; mostMsat: number } | null => {
    const [allowsMsat, g] = [budget()?.box_budget?.per_call_max_msat, shownCallGrant()];
    if (!nodeRoutedAudio() || allowsMsat === undefined || (g && g.per_call_max_msat > allowsMsat)) return null;
    const mostMsat = callHoldParts(q, callLimitMinutes(), callDirect(peer, q))?.mostMsat ?? 0;
    return mostMsat > allowsMsat ? { allowsMsat, mostMsat } : null;
  };
  /** A new weekly budget can be asked for here, and what this app asks for holds such a call. */
  const canRenewFor = (mostMsat: number) => {
    const offer = weeklyCard(actions)?.offer;
    return !!offer && !offer.quiet && !offer.pausedUntilMs && (offer.asked?.per_call_max_msat ?? 0) >= mostMsat;
  };
  /**
   * Why Ring would be refused before anything is reserved, or null. Every way of placing
   * a call (the header's confirm, Call again, a missed call, a banner) goes through
   * `ringCall`, which asks this first: the call at the box's own limit does not fit what
   * the box takes now (`callFit`, said with when it will), then the node's 10-minute
   * spending window. The confirm shows the same words.
   */
  const ringRefusal = (peer: string, q: CallQuote): string | null => {
    const never = ringNever(peer, q);
    if (never !== null) return never;
    const grant = shownCallGrant();
    const limit = callLimitMinutes();
    const now = Date.now();
    const fit = nodeRoutedAudio() ? callFit(q, limit, grant, budget()?.spend_bounds, now, callDirect(peer, q), contactUntil(peer, q)) : null;
    if (fit && fit.untilMs !== null) return callWaitText(fit, peerPlainName(peer));
    return ringVelocityShort(grant, q, limit, now) ? tr('caCallVelocityBeforeRing') : null;
  };
  /**
   * What is left for this contact may not hold the call (a contact met by card keeps its
   * first-contact budget in the window it was approved in). Ring then asks one approval
   * sized for this call, here, instead of a refusal after the press.
   */
  const contactShortFor = (peer: string, q: CallQuote) =>
    nodeRoutedAudio() && ringBudgetShort(shownCallGrant(), peer, q, callLimitMinutes(), Date.now(), callDirect(peer, q)) !== null;
  /**
   * The one approval for a contact's budget was already asked on this same approval (the
   * grant ending at the same time) and the budget still cannot hold the call: when that
   * approval ends, a new one starts with room for it. Ring then says that instead of asking
   * the same approval again, so a press never loops. Null otherwise.
   */
  const [contactLiftTried, setContactLiftTried] = createSignal<ReadonlyMap<string, number>>(new Map());
  const contactUntil = (peer: string, q: CallQuote): number | null => {
    const grant = shownCallGrant();
    const tried = contactLiftTried().get(peer.toLowerCase());
    // While the request is still with the box, Ring shows it waiting (the approval card), not a time.
    if (spend()?.pending) return null;
    return grant && tried === grant.expires_at_ms && contactShortFor(peer, q) ? grant.expires_at_ms : null;
  };
  /** The approval the Ring press asked was the contact lift, for this contact and approval; null for any other. */
  const [liftAsked, setLiftAsked] = createSignal<{ peer: string; grantEnds: number } | null>(null);
  /** What the last Ring press chose (contact and media): its confirm comes back as that, after an approval. */
  const [ringPress, setRingPress] = createSignal<{ peer: string; media: CallMedia } | null>(null);
  /** This approval is the contact lift: for this contact, on the approval in force now. */
  const markLiftAsked = (peer: string) => {
    const grant = shownCallGrant();
    setLiftAsked(grant ? { peer: peer.toLowerCase(), grantEnds: grant.expires_at_ms } : null);
  };
  const rememberPress = (peer: string, media: CallMedia) => setRingPress({ peer, media });
  /** The one place a call is placed by Ring. */
  const ringCall = (peer: string, media: CallMedia, q: CallQuote, startedFrom?: string) => {
    if (moneyBlocked() || ringRefusal(peer, q) !== null) return;
    const week = weeklyShort(peer, q);
    if (week) {
      openCallApproval();
      setCallApprovalPeer(peer);
      setCallRenew(week);
      rememberPress(peer, media);
      return;
    }
    if (contactShortFor(peer, q)) {
      const fit = callFit(q, callLimitMinutes(), shownCallGrant(), budget()?.spend_bounds, Date.now(), callDirect(peer, q));
      openCallApproval();
      setCallApprovalPeer(peer);
      setCallApprovalMost(fit?.mostMsat ?? null);
      markLiftAsked(peer);
      rememberPress(peer, media);
      return;
    }
    rememberPress(peer, media);
    return calls.place(peer, media, q, true, startedFrom ?? null);
  };
  /** After an approval: the Ring confirm for this contact opens again (`CallButtons`), as the press chose it, never a call by itself. */
  const [ringAgain, setRingAgain] = createSignal<{ peer: string; media: CallMedia } | null>(null);
  /** The engine's one Ring set-up, as it publishes it (`onSetup`); the page never sets or clears it. */
  const [ringSetup, setRingSetup] = createSignal<RingSetup | null>(null);
  // Another contact opened: the press made for the one before is dropped, and its confirm never comes back.
  createEffect(on(() => { const t = track(); return t?.kind === 'peer' ? t.id.toLowerCase() : null; }, (open) => {
    if (ringPress() && ringPress()!.peer.toLowerCase() !== open) setRingPress(null);
    if (ringAgain() && ringAgain()!.peer.toLowerCase() !== open) setRingAgain(null);
  }, { defer: true }));
  const [waitingCalls, setWaitingCalls] = createSignal<CallView[]>([]);
  const waitingPanels = new Map<string, HTMLElement>();
  const isIncoming = (peer: string, id: string) => [callView(), ...waitingCalls()].some(v => v.peer === peer && v.callId === id && v.phase === 'incoming' && !v.silenced);
  /** The most answering costs, as each ringing call's card shows it (none on a free reply or before its price is read). */
  const shownCeilings = new Map<string, number | null>();
  /** `undefined`: the card is still reading it; `null`: the card shows no figure (free reply, or no price could be read). */
  // Keyed by caller and call id, as calls are told apart: two callers may use the same call id.
  const shownCeiling = (peer: string, callId: string, msat: number | null | undefined) => {
    const key = `${peer}:${callId}`;
    if (msat === undefined) shownCeilings.delete(key); else shownCeilings.set(key, msat);
  };
  /** For a call's banner: the card's figure at the moment the banner is sent, or nothing. */
  const shownCeilingOf = (peer: string, callId: string) => (): string | null | undefined => {
    const key = `${peer}:${callId}`;
    if (!shownCeilings.has(key)) return undefined;
    const msat = shownCeilings.get(key);
    return msat == null ? null : fmtAmount(msat, 'up');
  };
  const revealIncoming = (id: string, peer: string) => {
    setWalletTab(null); setContextOpen(false); setPhoneTab('chats');
    setTrack({ kind: 'peer', id: peer });
    // A call behind "more waiting" has no card yet: show them all, so the press lands on that call.
    const key = `${peer}:${id}`;
    if (!waitingPanels.has(key) && waitingCalls().some((v) => v.peer === peer && v.callId === id)) setShowAllWaiting(true);
    queueMicrotask(() => (waitingPanels.get(key) ?? callPanel)?.focus());
  };
  const [callStreams, setCallStreams] = createSignal<{ local: MediaStream | null; remote: MediaStream | null }>({ local: null, remote: null });
  const [callApproval, setCallApproval] = createSignal(false);
  const [callApprovalPeer, setCallApprovalPeer] = createSignal<string>();
  /** The true most of the call the approval is asked for (beta: a contact budget too small for it); null when none. */
  const [callApprovalMost, setCallApprovalMost] = createSignal<number | null>(null);
  /** The approval is a new weekly budget: the live one's per-payment limit is below the call; null otherwise. */
  const [callRenew, setCallRenew] = createSignal<{ allowsMsat: number; mostMsat: number } | null>(null);
  const [callBudgetRequest, setCallBudgetRequest] = createSignal<{ peer: string; opId: string } | null>(null);
  const callBudgetPending = () => {
    const request = callBudgetRequest();
    return request !== null && request.peer === callApprovalPeer() && request.opId === spend()?.pending?.op_id;
  };
  let callApprovalRevision = 0;
  const clearCallApprovalPeer = () => {
    callApprovalRevision++;
    setCallApprovalPeer(undefined);
    setLiftAsked(null);
    setCallRenew(null);
  };
  const [callApproving, setCallApproving] = createSignal(false);
  const [callBudgetSats, setCallBudgetSats] = createSignal<string | null>(null);
  const callBudgetMsat = () => {
    const sats = Number(callBudgetSats());
    return Number.isSafeInteger(sats) && sats > 0 && sats <= 100_000 ? sats * 1000 : undefined;
  };
  const canStillAnswer = () => [callView(), ...waitingCalls()].some(view => view.phase === 'incoming');
  const answerCallEnded = () => callBudgetSats() === null && callView().phase === 'ended' && !callView().outgoing && !canStillAnswer();
  let callApprovalFrom: string | null = null;
  const closeCallApproval = (refocus = true) => {
    const key = callApprovalFrom;
    callApprovalFrom = null;
    clearCallApprovalPeer();
    setCallApprovalMost(null);
    setCallBudgetSats(null);
    if (!callApproval()) return;
    setCallApproval(false);
    if (refocus) queueMicrotask(() => {
      const panel = (key && waitingPanels.get(key)) || callPanel;
      if (panel?.isConnected) (panel.querySelector<HTMLElement>('[data-call-accept]:not(:disabled)') ?? panel).focus();
    });
  };
  /** Approved for a call this app was about to place: back to that contact's Ring confirm. */
  const closeCallApprovalToRing = () => {
    const peer = callApprovalPeer();
    const placing = callApprovalFrom === null && ['idle', 'ended'].includes(callView().phase);
    const press = ringPress();
    const again = peer && placing && press && press.peer.toLowerCase() === peer.toLowerCase() ? press : null;
    closeCallApproval(!again);
    setRingPress(null);
    // The confirm comes back as the press chose it (audio or video); a press dropped by changing contact, never.
    if (again) setRingAgain({ peer: again.peer, media: again.media });
  };
  const openCallApproval = (key: string | null = null) => {
    callApprovalFrom = key;
    clearCallApprovalPeer();
    setCallApprovalMost(null);
    setCallBudgetSats(null);
    setCallApproval(true);
    queueMicrotask(() => (callPanel?.querySelector<HTMLElement>('[data-call-approve]') ?? callPanel)?.focus());
  };
  // The call card floats at the bottom right; while it shows, it sits above the open chat's composer,
  // so hang-up (or Approve) is never painted over Send, + or the microphone.
  const callCardShown = createMemo(() => callView().phase !== 'idle' || callApproval());
  createEffect(() => { if (callCardShown()) onCleanup(keepCallCardOverComposer()); });
  const callBudgetCovered = () => {
    const requested = callBudgetMsat();
    const grant = budget()?.node_grant;
    return requested !== undefined && !!grant && grant.expires_at_ms > Date.now()
      && grant.remaining_msat >= requested;
  };
  // A replacement can finish while the original spend window remains open.
  createEffect(on(() => [spendLine(spend(), now()).open, spend()?.pending?.op_id] as const, ([open, pending], previous) => {
    if (open && !pending && previous && (!previous[0] || !!previous[1])) closeCallApprovalToRing();
  }));
  // The weekly budget approved on this Mac from the call's card: straight back to Ring.
  // Not deferred: it compares with the value before, which a deferred effect is not told at first.
  createEffect(on(weeklyNeeded, (need, was) => {
    if (was && !need && callApproval() && callApprovalPeer()) closeCallApprovalToRing();
  }));
  createEffect(() => {
    const [renew, allows] = [callRenew(), budget()?.box_budget?.per_call_max_msat];
    if (renew && allows !== undefined && allows >= renew.mostMsat) untrack(closeCallApprovalToRing);
  });
  const showCallBudgetRequest = (amountMsat: number | null) => {
    callApprovalFrom = null;
    clearCallApprovalPeer();
    setCallBudgetSats(amountMsat === null ? null : String(Math.ceil(amountMsat / 1000)));
    setCallApproval(amountMsat !== null);
  };
  const callApprovalBlocked = () => moneyBlocked() || callApproving() || callBudgetCovered()
    || (callBudgetSats() !== null && callBudgetMsat() === undefined);
  const approveCallSpending = async (): Promise<ApprovalResult> => {
    const skipped: ApprovalResult = { ok: false, requestId: null, grantedOp: null, bindable: false, waiting: false };
    if (callBudgetCovered()) { closeCallApproval(); return skipped; }
    if (callApprovalBlocked()) return skipped;
    setCallApproving(true);
    try {
      const peer = callBudgetMsat() === undefined ? callApprovalPeer() : null;
      const before = shownCallGrant()?.expires_at_ms ?? null;
      // Only the contact lift Ring asked, for this contact on this approval, counts as tried.
      const lift = liftAsked();
      const result = await actions.approve(callBudgetMsat() ?? callApprovalPeer());
      // Asked once for this contact on this approval: if the same approval is still the one
      // in force once the request is over, Ring says when it ends instead of asking again.
      if (peer && before !== null && result.ok && lift && lift.peer === peer.toLowerCase() && lift.grantEnds === before) {
        setContactLiftTried(m => new Map(m).set(peer.toLowerCase(), before));
      }
      if (result.ok && spendLine(spend(), now()).open && !spend()?.pending) closeCallApprovalToRing();
      return result;
    } finally { setCallApproving(false); }
  };
  // M6 A1: the node is the cell. Call audio goes app -> own node -> peer node
  // -> peer app through the host-owned media socket; app-to-app WebRTC media
  // is unreachable while the flag is on (its code stays for the lab profile).
  const routedCalls = nodeRoutedAudio();
  // Node-routed video: off unless the build says otherwise. It goes the same way as the audio.
  const routedVideo = nodeRoutedVideo();
  const [callVideoCanvas, setCallVideoCanvas] = createSignal<HTMLCanvasElement | null>(null);
  const [callVideoStatus, setCallVideoStatus] = createSignal<VideoStatus | null>(null);
  // M6 A2: the caller pays the call's minutes (one kind-404 block per 60 s,
  // drawn from the reservation its node made with the offer) from the
  // callee's answer on; both sides read the node's call status. The host
  // keeps the minutes agreed before Ring (sent with the offer), checks the
  // node's hold against them (`call_hold`, hanging up above them) and pays no
  // minute before the owner confirmed that hold. The node admits the media
  // socket only once the first minute is paid, so the adapter waits for that
  // (`admitted`) instead of paying on media open.
  const callMinutes: MinutesDeps | undefined = routedCalls ? {
    status: (peer, callId) => act(() => source.callStatus(peer, callId)),
    hold: (peer, callId, confirmReservedMsat) => act(() => source.callHold(peer, callId, confirmReservedMsat)),
    goOn: (peer, callId, minutes) => act(() => source.callGoOn(peer, callId, minutes)),
    pay: async (peer, callId, seq) => {
      const r = await act(() => source.callBlock(peer, callId, seq));
      if (!r.ok && (needsApproval(r.error) || r.error.code === 'spend_refused')) setCallApproval(true);
      void loadBudget();
      void loadWallet();
      return r;
    },
  } : undefined;
  /** The box this shell last knew; a moment with none (a new sign-in) does not change it. */
  const lastBox = createMemo((last: string) => ownId().toLowerCase() || last, '');
  /** An offer or an answer never leaves while no box is known: the app may be on its way to another one. */
  const noBoxNow = (kind: number): ActionError | null => ((kind === CALL_OFFER || kind === CALL_ANSWER) && lastBox() !== '' && ownId() === ''
    ? { code: 'not_dispatched', message: tr('caSetupStoppedNothingPaid') } : null);
  const calls = createCallEngine({
    onSetup: (setup) => setRingSetup(setup),
    // Called only once a call ends, after the shell has mounted and nameOf exists.
    nameOf: (id) => nameOf(id),
    onBudgetNeeded: showCallBudgetRequest,
    moneyConnecting: () => spendNow(wallet(), moneyBlocked() || !!errors.wallet, ownId()) === 'connecting',
    routed: routedCalls,
    routedVideo,
    minutes: callMinutes,
    audioSession: appPlatform() === 'ios' ? (live) => invoke<void>('call_audio_session', { live }) : undefined,
    // A locked or backgrounded phone silences the microphone while the call would go on being paid.
    stopWhenSilenced: isMobilePlatform(),
    closeAdmission: (operationId, peer, callId) => source.closeCallAdmission(operationId, peer, callId),
    authorize: async (peer, cancelled) => {
      // Placing a call (the only ask with a peer) from a phone that cannot spend never gets the
      // approval sheet: it cannot approve it here. Answer and reconnects ask as before.
      if (peer !== undefined && callGate() !== null) return false;
      clearCallApprovalPeer();
      const revision = callApprovalRevision;
      setCallBudgetSats(null);
      const pairing = await act(() => source.pairingStatus());
      // Cancelled while the box answered: nothing is asked or shown for that ring. When it gave way to a
      // call ringing here, the answer still shows the ordinary approval (for no contact), so that call can be taken.
      if (cancelled?.()) {
        if (!canStillAnswer()) return false;
        peer = undefined;
      }
      if (!pairing.ok) {
        if (revision === callApprovalRevision) {
          setCallApprovalPeer(routedCalls ? peer : undefined);
        }
        setErrors('spend', pairing.error.message);
        setCallApproval(true);
        return false;
      }
      const allowed = (pairing.value.state === 'fallback' ||
        (pairing.value.state === 'paired' && pairing.value.scopes.includes('spend'))) && roomCanSpend();
      if (revision === callApprovalRevision) setCallApprovalPeer(!allowed && routedCalls ? peer : undefined);
      setCallApproval(!allowed);
      return allowed;
    },
    grant: () => budget()?.node_grant ?? null,
    callLimitMinutes,
    callMostMinutes,
    // A direct channel peer only when the node reported their Lightning key and the wallet lists an
    // active channel to it; otherwise unknown, and the pre-Ring check uses the routed hold.
    directChannel: (peer, q) => callDirect(peer, q),
    // Only by the exact names our node and the caller's node advertise; an older node lists neither.
    callContinuity: () => callContinuity(overview()?.capabilities),
    // The beta agrees no renewal before Ring: the call ends at its agreed time unless the owner presses to go on.
    holdRenew: callRenews,
    freeReply: (peer) => freeReplies(overview()?.capabilities, peerById().get(peer.toLowerCase())),
    sendFree: async (peer, kind, plaintext) => {
      const none = noBoxNow(kind);
      return none ? { ok: false, error: none } : act(() => source.callFreeReply(peer, kind, plaintext));
    },
    quote: (peer) => act(() => source.callQuote(peer), { kind: 'peer', id: peer }),
    signal: async (peer, kind, plaintext, maxMsat, minutes, maxHangupMsat, told) => {
      const none = noBoxNow(kind);
      if (none) return { ok: false, error: none };
      const r = await act(() => source.callSignal(peer, kind, plaintext, maxMsat, minutes, maxHangupMsat, told));
      // Their box has not opened for a call from this one: said with their name, in the call's own words.
      if (!r.ok && r.error.code === 'call_not_admitted') return { ok: false, error: { ...r.error, message: tr('callNotOpened', peerPlainName(peer)) } };
      if (!r.ok && (needsApproval(r.error) || r.error.code === 'grant_ended' || r.error.code === 'spend_refused' || /token lacks.*spend|403/i.test(r.error.message))) setCallApproval(true);
      void loadBudget();
      void loadWallet();
      return r;
    },
    // Marked as asked, with the system's answer, so the microphone offer does not come again after a call.
    getUserMedia: (c) => askedMicrophone(openCapture, c),
    peerConnection: routedCalls
      ? () => createNodeRoutedConnection({
          callId: () => callView().callId,
          peer: () => callView().peer,
          bridge: isTauri() ? hostMediaBridge() : unavailableMediaBridge(),
          audio: (stream, transport, onFatal) => createCallAudio({ stream, transport, onError: onFatal,
            // Phones: a microphone the OS silenced counts towards ending the call. A computer only says it.
            onSilence: (silent: boolean) => calls.micSilent(silent) }),
          video: routedVideo ? {
            build: (transport, track) => {
              if (callView().media !== 'video') return null;
              const canvas = document.createElement('canvas');
              const callId = callView().callId;
              setCallVideoCanvas(canvas);
              setCallVideoStatus(null);
              // Only this call's engine speaks for the card: a late status from an earlier call is dropped.
              const onStatus = (status: VideoStatus) => {
                if (callVideoCanvas() === canvas && callView().callId === callId) setCallVideoStatus(status);
              };
              return createCallVideo({ transport, canvas, source: track ? trackVideoSource(track) : null, onStatus, audioDelayMs: () => AUDIO_PLAYOUT_DELAY_MS });
            },
            camera: (engine, track) => engine.setSource(track ? trackVideoSource(track) : null),
          } : undefined,
          admitted: callMinutes ? (callId, peer, closed) => waitUntilPaid(callMinutes.status, peer, callId, () => Date.now(), closed) : undefined,
          // A media session that closed for good ends its call, so no further minute is paid.
          onSession: (event) => { if (event.state === 'closed') calls.mediaClosed(event.callId, { refused: event.refused === true }); },
          // The literal flag lets a build without it drop the seal code entirely.
          ...(import.meta.env.VITE_CALL_SEAL === 'sealed' && sealedAudio() && isTauri() ? { seal: hostCallSeal(), onSeal: nextSealLabel() } : {}),
        })
      : (config) => new RTCPeerConnection(config),
    now: () => Date.now(),
    onView: view => {
      if (view.callId !== callView().callId || view.phase === 'idle' || view.phase === 'ended') {
        nextSealLabel();
        // The picture and its status belong to one call: none of it carries into the next.
        setCallVideoCanvas(null);
        setCallVideoStatus(null);
      }
      if (view.phase === 'incoming') clearCallApprovalPeer();
      setCallView(view);
      // Phones: the countdown for leaving the app is said where the owner now is, once per countdown.
      const stopping = callStoppingId(view);
      if (stopping) notifications?.callStopping(stopping, () => callStoppingLive(callView(), stopping, Date.now()));
      notifications?.callSettled();
      // Mac: two minutes before the held time ends, one banner while the window is away (the card and the pill say it too).
      const ends = view.outgoing && view.phase === 'live' && view.minutes && !view.minutes.renews ? callEndsAt(view.minutes) : null;
      if (ends !== null && view.callId && view.peer && view.minutes?.reservation && ends - Date.now() <= ENDS_SOON_MS && ends > Date.now()) {
        const id = view.callId, peer = view.peer;
        notifications?.callEndsSoon(`${id}:${view.minutes.reservation.max_call_minutes}`, callNameOf(peer), () => callView().callId === id && callView().phase === 'live', () => {
          setWalletTab(null); setContextOpen(false); setPhoneTab('chats');
          setTrack({ kind: 'peer', id: peer.toLowerCase() });
          queueMicrotask(() => callPanel?.focus());
        });
      }
      if (view.phase === 'incoming' && !view.silenced && view.callId && view.peer && !repeatQuiet(view.peer, view.callId)) notifications?.call(`${view.peer}:${view.callId}`, callNotifyName(view.peer), () => isIncoming(view.peer!, view.callId!), () => revealIncoming(view.callId!, view.peer!), shownCeilingOf(view.peer, view.callId));
    },
    onMissed: call => {
      missedCalls.add(call, openKey() === `peer:${call.peer}` && document.hasFocus() && !contextOpen() && walletTab() === null);
      if (!repeatQuiet(call.peer, call.callId)) notifications?.missedCall(`${call.peer}:${call.callId}`, callNameOf(call.peer));
    },
    onWaiting: views => {
      setWaitingCalls(views);
      notifications?.callSettled();
      for (const view of views) if (view.phase === 'incoming' && !view.silenced && view.callId && view.peer && !repeatQuiet(view.peer, view.callId)) {
        notifications?.call(`${view.peer}:${view.callId}`, callNotifyName(view.peer), () => isIncoming(view.peer!, view.callId!), () => revealIncoming(view.callId!, view.peer!), shownCeilingOf(view.peer, view.callId));
      }
    },
    onStreams: (local, remote) => setCallStreams({ local, remote }),
    // STUN comes only from the owner's preference or their node's status.
    iceServers: () => stunServer(effectiveStun()),
    busy: () => meetingOn(),
    // H2: the host ends our admission (one paid hangup, or none if the offer was never paid).
    endCall: async (callId) => {
      const r = await act(() => source.opEndCall(callId));
      void loadBudget();
      void loadWallet();
      return r;
    },
    stuckCall: async (peer, opId) => {
      const list = await act(() => source.opList(peer));
      if (!list.ok) return null;
      const open = list.value.operations.filter((o) => (o.kind === 'call_offer' || o.kind === 'call_recovery') && o.call_id);
      return (opId ? open.find((o) => o.op_id === opId) : open[0])?.call_id ?? null;
    },
    provenUnpaid: (code) => provenUnpaid(code),
  });
  // The latest call and its route (candidate types only), kept after the call for the connection card.
  // A call counts once it was placed, or answered here: whether it went live, and its route once the stats name one.
  // A call refused before it had an id (their node takes no calls, the grant is too small) is the latest call too.
  const [lastCall, setLastCall] = createSignal<TrackedCall | null>(null);
  createEffect(() => {
    const v = callView(); setLastCall((prev) => nextLastCall(prev, v));
    if (v.callId && v.peer) setRecentCallPeers(ids => ids.includes(v.peer!.toLowerCase()) ? ids : [...ids, v.peer!.toLowerCase()]);
  });
  const stunSource = (): StunSource => (stunOff() ? 'off' : effectiveStunSource() === 'own' ? 'node' : effectiveStunSource() === 'configured' ? 'custom' : overview() ? 'none' : 'checking');
  // Closing the window ends the call here without paying; only Hang up pays.
  onCleanup(() => calls.endLocal());
  // The lid was closed over a ring: over by the clock, though its timer has not run.
  onCleanup(lookAtClock(() => calls.endStaleRings()));
  if (isMobilePlatform()) {
    const visibility = () => calls.setBackgrounded(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', visibility);
    visibility();
    onCleanup(() => document.removeEventListener('visibilitychange', visibility));
  }

  // Meetings: up to 4 people, one ordinary paid 1:1 call per pair (meeting.ts).
  const [meetingView, setMeetingView] = createSignal<MeetingView>(MEETING_IDLE);
  const [meetingStreams, setMeetingStreams] = createSignal<{ local: MediaStream | null; remote: Record<string, MediaStream> }>({ local: null, remote: {} });
  const [meetingPlan, setMeetingPlan] = createSignal<string[] | null>(null);
  const meetingOn = () => meetingView().phase === 'invited' || meetingView().phase === 'active';
  // Our own node takes meeting legs (genome `call_meeting_v1` on /status).
  const nodeMeets = () => overview()?.capabilities?.includes('call_meeting_v1') === true;
  const meetings = createMeetingEngine({
    quote: (peer) => act(() => source.callQuote(peer), { kind: 'peer', id: peer }),
    signal: async (peer, kind, plaintext, maxMsat, minutes, maxHangupMsat) => {
      const none = noBoxNow(kind);
      if (none) return { ok: false, error: none };
      const r = await act(() => source.callSignal(peer, kind, plaintext, maxMsat, minutes, maxHangupMsat));
      if (!r.ok && r.error.code === 'call_not_admitted') return { ok: false, error: { ...r.error, message: tr('callNotOpened', peerPlainName(peer)) } };
      void loadBudget();
      void loadWallet();
      return r;
    },
    // Marked as asked, with the system's answer, so the microphone offer does not come again after a call.
    getUserMedia: (c) => askedMicrophone(openCapture, c),
    peerConnection: (config) => new RTCPeerConnection(config),
    ownId: () => ownId(),
    canMeet: (peer) => nodeMeets() && peerById().get(peer.toLowerCase())?.meetings === true,
    onView: setMeetingView,
    onStreams: (local, remote) => setMeetingStreams({ local, remote }),
    iceServers: () => stunServer(effectiveStun()),
    busy: () => !['idle', 'ended'].includes(callView().phase),
    provenUnpaid: (code) => provenUnpaid(code),
  });
  onCleanup(() => meetings.endLocal());
  // The box ended, also while it is being started again. The host has ended the paid minutes with it; here every
  // call and meeting ends at once, saying why: one that runs, one still being set up (no microphone opens after
  // this, a late one is stopped) and one that only rings, which nobody could answer through a box that is gone.
  const boxGone = createMemo(() => props.boxStopped === true || restarting(props.boxEnd));
  createEffect(on(boxGone, (gone) => {
    if (!gone) return;
    calls.boxStopped();
    meetings.endLocal(tr('caCallEndBoxStopped'));
  }));
  // The page is locked or goes: whatever else holds the microphone or camera ends with it.
  onCleanup(releaseCaptures);
  // Another box was chosen: a call or meeting still being set up on the last one ends, in every state until it
  // runs. No microphone opens, a late one is stopped, and nothing more is sent or paid.
  const cancelSetups = () => { calls.cancelSetup(); meetings.cancelSetup(); };
  // While no box is known the last one stands: back on the same one, what was being set up is still its own.
  createEffect(on(lastBox, (_box, before) => { if (before) cancelSetups(); }));
  /** Who the meeting that is on (or rings) is with, for the question before it ends. */
  const meetingWith = () => (meetingOn() ? roomName(meetingView().roster.filter((id) => id !== ownId().toLowerCase()).map(callNameOf)) : null);

  // Voice notes: one object URL per message, revoked when the shell goes.
  // A just-sent clip plays from its own bytes; a received one is read once.
  const voiceUrls = new Map<string, Promise<string>>();
  onCleanup(() => voiceUrls.forEach((u) => void u.then(URL.revokeObjectURL, () => undefined)));
  let spendRequestRevision = 0;
  let spendRequestsInFlight = 0;
  // Overlapping approval actions can return the same node request without creating it.
  const requestSpendApproval = async <T,>(run: () => Promise<T>) => {
    const startedAlone = spendRequestsInFlight === 0;
    const revision = ++spendRequestRevision;
    spendRequestsInFlight += 1;
    try {
      const result = await act(run);
      return { result, uncontested: startedAlone && revision === spendRequestRevision };
    } finally { spendRequestsInFlight -= 1; }
  };
  // The host answered that the record to retry or stop is gone, while this app still holds
  // sends on a paid message. The code alone never ends that hold: the app returns the same
  // code itself, without asking the host, when a card has nothing to retry or approve. So
  // this is called only on the host's own answer, and it only asks: the pending check ends
  // the hold when the host says its record is cleared, and keeps it otherwise.
  const recheckHoldWhenGone = (r: Outcome<unknown>) => {
    if (!r.ok && r.error.code === 'retry_unavailable' && hostPending() !== null) void actions.reconcile();
  };
  /** What a check answered, by hand or by the host itself: the cards, the hold and the reads follow it. */
  const afterCheck = (r: Outcome<string>): Outcome<string> => {
    const facts = checkFacts(r);
    // The box's final "unknown" for the payment the host held: kept as unknown, never offered again as unpaid.
    if (!r.ok && r.error.code === PAYMENT_UNKNOWN_FINAL && props.ownId) markTriedUnknown(props.ownId);
    setLastCheck({});
    // Known either way, or the host let go of its record (the box's final "unknown").
    if (facts.paymentKnown || facts.fenceCleared) {
      if (facts.fenceCleared) setReconciled((v) => v + 1);
      setLastReconciliation({ ...facts, text: r.ok ? r.value : r.error.message, pendingId: r.ok ? null : r.error.pending_id ?? null });
      // The check cleared the host's record (e.g. a lost Deliver again that did arrive): the app hold ends too.
      if (facts.fenceCleared) setHostPending(null);
      else if (!r.ok && r.error.pending_id) setHostPending(r.error.pending_id);
      void loadBudget();
      void loadWallet();
    }
    // The check may have settled an open operation: re-read the host's record
    // for this chat (which also ends a read card whose first send it was), and
    // its thread, where a settled send now shows.
    const here = track();
    if (here) { loadOps(here); loadThread(here); }
    return r;
  };
  // The host's own check of this Mac's open payment by one approval (pay_once_watch):
  // the same as a press on Check, so messages, Ring and the card are free without one.
  /** Every Deliver again card of one host record, wherever it is. */
  /** A refusal by a saved paid message's hold (host words or translated): Send again cannot help. */
  const heldRefusal = (message: string) => HOST_HOLDS.some((held) => ['en', 'da'].some((lang) => message === hostText(held, lang)));
  /** The host's word that the box delivered a paid message by itself (in the host's own words, or translated). */
  const arrivedWord = (value: string) => ['en', 'da'].some((lang) => value === hostText(HOST_DELIVERED_BY_BOX, lang));
  /** Its cards end. `arrived`: the box delivered it by itself, so a short line says so where a card was. */
  const dropUndeliveredCards = (pendingId: string, arrived = false) => {
    for (const key of Object.keys(artifacts)) {
      if ((artifacts[key] ?? []).some((x) => x.type === 'undelivered' && x.pendingId === pendingId)) {
        setArtifacts(key, (old) => (old ?? []).filter((x) => !(x.type === 'undelivered' && x.pendingId === pendingId)));
        if (arrived && key.startsWith('peer:')) {
          addArtifact({ kind: 'peer', id: key.slice('peer:'.length) }, { type: 'failed', action: tr('caDeliveredByBox'), error: { code: 'undelivered_pending', message: tr('caDeliveredByBoxLine') }, calm: true });
        }
      }
    }
  };
  // Subscribed once, after the live channel is: that one stays the shell's first listener.
  let offPaySettled: (() => void) | undefined;
  let paySettledAsked = false;
  let shellGone = false;
  const hearPaySettled = () => {
    if (paySettledAsked || shellGone) return;
    paySettledAsked = true;
    void source.onPaySettled?.((said) => {
      const { pending_id: ended, node_id: boxOf, ...r } = said;
      // Another box's record: this page's cards and hold are not about it.
      if (boxOf && ownId() && boxOf.toLowerCase() !== ownId()!.toLowerCase()) return;
      void checkPaymentOutcomes();
      // About a record other than the one this page holds (an older send's late word):
      // it ends only that record's cards; the hold of the newer one stays.
      const held = hostPending();
      if (ended && held !== null && held !== ended) {
        if (r.ok) dropUndeliveredCards(ended, arrivedWord(r.value));
        return;
      }
      // The page holds without knowing which record (a send whose answer was lost). The host
      // says which record it holds (read only): none, and the word ends the page's hold as a press
      // on Check would; this one, and the word is the page's own (a paid, undelivered send gets its
      // line); another, newer one, and nothing changes here.
      if (ended && held === null && checkFirst()) {
        if (r.ok) dropUndeliveredCards(ended, arrivedWord(r.value));
        const revision = pendingRevision();
        void hostOpenRecord().then((open) => {
          if (shellGone || open === undefined || pendingRevision() !== revision || hostPending() !== null || !checkFirst()) return;
          if (open === null && !r.ok) { void readHeldTruth(); const here = track(); if (here) { loadOps(here); loadThread(here); } return; }
          if (open === null || open === ended) afterCheck(r);
        });
        return;
      }
      afterCheck(r);
      // Ended (the box delivered a paid message by itself, or settled the send): its cards end too.
      if (r.ok && ended) dropUndeliveredCards(ended, arrivedWord(r.value));
    }).then((off) => {
      if (shellGone) { off(); return; }
      offPaySettled = off;
      // The host asks at once at its start: its answer may have come before this stood.
      void readHeldTruth();
    }, () => { paySettledAsked = false; });
  };
  /**
   * An answer the page may have missed (before it listened, or while the box was away):
   * read the truth again, read only. The hold ends only when the host itself says it holds
   * no record and nothing else changed meanwhile; then the book is read for the cards it
   * held. Nothing is checked, sent or paid, and nothing is said.
   */
  /** A parked record holds only its own contact: a message to another one is not held by it. */
  const heldHere = (t: TrackRef, w: PaidWaiting | null): PaidWaiting | null => {
    const held = hostPending();
    if (!w || t.kind !== 'peer' || held === null || !(budget()?.parked ?? []).some((p) => p.id === held)) return w;
    return w.peer.toLowerCase() === t.id.toLowerCase() ? { ...w, parked: true } : null;
  };
  /**
   * Any other parked record of this contact (after a restart, or the older of two waiting
   * friends): Send is held here as for the page's own record, from its card. Others stay free.
   */
  const parkedWaiting = (t: TrackRef): PaidWaiting | null => {
    if (t.kind !== 'peer') return null;
    const p = (budget()?.parked ?? []).find((r) => r.peer.toLowerCase() === t.id.toLowerCase() && r.id !== hostPending());
    if (!p) return null;
    const w = paidWaitingOf(artifacts, p.id);
    return w && w.peer.toLowerCase() === t.id.toLowerCase() ? { ...w, parked: true } : null;
  };
  /** The host's open record from a budget read begun now or later: its id, null for none, undefined when not known. */
  const hostOpenRecord = async (): Promise<string | null | undefined> => {
    const from = budgetReadSeq;
    await loadBudget();
    while (budgetInFlight) await budgetInFlight.done;
    return budgetReadApplied() > from ? budget()?.open_record : undefined;
  };
  const readHeldTruth = async () => {
    const before = { held: hostPending(), first: checkFirst(), revision: pendingRevision() };
    const from = budgetReadSeq;
    await loadBudget();
    // Another part of the page may have started a newer read, which takes over: wait for it.
    while (budgetInFlight) await budgetInFlight.done;
    const view = budget();
    // Judged only from a read begun here or later, never from the view before it.
    // An older host does not say (undefined); a record still open keeps the hold.
    if (shellGone || budgetReadApplied() <= from || !view || view.open_record !== null) return;
    // Parked, the record still holds its own contact: its cards and the hold stay.
    if (before.held && view.parked?.some((p) => p.id === before.held)) return;
    if (before.held === null && !before.first) return;
    if (hostPending() !== before.held || checkFirst() !== before.first || pendingRevision() !== before.revision) return;
    batch(() => {
      setReconciled((v) => v + 1);
      setHostPending(null);
      // Its Deliver again cards name a record the host no longer holds.
      if (before.held) dropUndeliveredCards(before.held);
    });
    // The record this page held ended without a word to it: the book may now know its payment.
    void checkPaymentOutcomes();
  };
  onCleanup(() => { shellGone = true; offPaySettled?.(); });
  const actions: Actions = {
    approvalsPausedUntil: () => approvalsPausedUntil(),
    ownMacOff: () => ownMacOff({ remote: props.remote === true, localOwner: props.localOwner === true, startedHere: props.boxStartedHere, device: device(), spending: roomCanSpend() && !spend()?.pending }),
    boxEnd: () => props.boxEnd ?? null,
    startBox: () => startBox(),
    appQuit: () => source.appQuit(),
    remote: () => props.remote === true,
    localApproval: () => props.localApproval === true,
    spendScoped: () => props.spendScoped === true,
    moneyBlocked,
    linkDown: () => !live(),
    connected: connectedNow,
    reach,
    callQuote: (peer) => act(() => source.callQuote(peer), { kind: 'peer', id: peer }),
    placeCallByRing: (peer, media, quote, startedFrom) => ringCall(peer, media, quote, startedFrom),
    cancelPlacing: (id) => calls.cancelPlacing(id),
    callView,
    callActive: () => !['idle', 'ended'].includes(callView().phase) || meetingOn(),
    callLimitMinutes,
    callDirect: (peer, q) => callDirect(peer, q),
    callContinuity: () => callContinuity(overview()?.capabilities),
    // The same answer the call engine goes by (`holdRenew`): no renewals in the beta, so its card never says them.
    callHoldRenew: callRenews,
    callMostMinutes,
    ringNever,
    weeklyShort,
    appLeftFor,
    appAllLeft,
    appLimitFor,
    callGrant: shownCallGrant,
    callAsks: () => callAsks(),
    spendBounds: () => budget()?.spend_bounds ?? null,
    contactUntil: (peer, q) => contactUntil(peer, q),
    ringAgainFor: () => ringAgain(),
    ringAgainTaken: () => setRingAgain(null),
    ringSetup: () => ringSetup(),
    // Opens the planner; the contact is pre-picked only if their node takes meetings.
    planMeeting: (peer) => {
      if (meetingOn() || routedCalls) return;
      const id = peer.toLowerCase();
      setMeetingPlan(nodeMeets() && peerById().get(id)?.meetings === true ? [id] : []);
    },
    voiceUrl: (messageId) => {
      let url = voiceUrls.get(messageId);
      if (!url) {
        url = source.voiceNote(messageId).then((b) => blobUrl(b.data_b64, b.mime_type));
        url.catch(() => voiceUrls.delete(messageId));
        voiceUrls.set(messageId, url);
      }
      return url;
    },
    fileFetch: (messageId) => source.fileFetch(messageId),
    fileSave: (messageId) => source.fileSave(messageId),
    approve: async (callPeerOrBudget) => {
      clearContactApprovalError();
      setErrors('spend', undefined);
      const callPeer = typeof callPeerOrBudget === 'string' ? callPeerOrBudget : undefined;
      let observedBefore = false;
      let pendingBefore: string | undefined;
      const { result: r, uncontested } = await requestSpendApproval(async () => {
        if (callPeer) {
          const before = await act(() => source.spendStatus());
          observedBefore = before.ok;
          if (before.ok) pendingBefore = before.value.pending?.op_id;
        }
        return source.spendRequest(callPeerOrBudget);
      });
      if (r.ok) {
        const pending = r.value.state === 'pending' ? r.value.pending : null;
        if (pending?.op_id !== callBudgetRequest()?.opId) {
          setCallBudgetRequest(callPeer && pending && observedBefore && uncontested && pending.op_id !== pendingBefore
            ? { peer: callPeer, opId: pending.op_id } : null);
        }
        setSpend(r.value);
      }
      else setErrors('spend', r.error.message);
      return approvalResult(r);
    },
    lock: async () => {
      clearContactApprovalError();
      setErrors('spend', undefined);
      const r = await act(() => source.spendLock());
      if (r.ok) setSpend(r.value);
    },
    withdrawSpend: async () => {
      const r = await act(() => source.spendCancel());
      if (r.ok) {
        setSpendCancels((n) => n + 1);
        setSpend(r.value);
      }
      void loadBudget();
      return r.ok;
    },
    cancelSpend: async () => {
      clearContactApprovalError();
      setErrors('spend', undefined);
      const r = await act(() => source.spendCancel());
      if (r.ok) {
        // The cancel first, so the waits it ends say why, then the view.
        setSpendCancels((n) => n + 1);
        setSpend(r.value);
      }
      else setErrors('spend', r.error.message);
      void loadBudget();
    },
    spendCancels,
    device,
    ownerDeviceApproval: () => overview()?.capabilities?.includes(OWNER_DEVICE_APPROVAL) === true,
    openNodeSettings: () => {
      setTab('devices');
      setContextOpen(true);
    },
    openBudget: () => {
      setTab('budget');
      setContextOpen(true);
    },
    openInviteFor: (peer: string) => {
      // The same as pasting their request, with the name they give themselves if the app has one.
      const id = peer.toLowerCase();
      setInviteFor(addRequestToken(id, doorstep[id]?.display_name ?? peerById().get(id)?.label ?? ''));
      const next = { kind: 'new' } as const;
      if (phoneShell()) openPhoneTrack(next); else setTrack(next);
    },
    registerDevice: async () => {
      clearContactApprovalError();
      setErrors('spend', undefined);
      const r = await act(() => source.deviceKeyRegister());
      if (r.ok) {
        setDevice(r.value);
        setErrors('spend', undefined);
      } else setErrors('spend', r.error.message);
    },
    cancelDevice: async () => {
      const r = await act(() => source.deviceKeyCancel());
      if (r.ok) setDevice(r.value);
    },
    noEnvelopeFor,
    deviceApprovalRefused,
    sendGate,
    callGate,
    sendNoChannel,
    walletAgain: () => loadWallet(),
    seeMissing: () => openWallet('receive'),
    approveContact: async (peer, perActMsat) => {
      clearContactApprovalError();
      const revision = contactApprovalRevision;
      const { result: r } = await requestSpendApproval(() => source.relationApprove(peer, null, perActMsat));
      if (r.ok) {
        setBudgetConfirmed(false);
        setSpend(r.value);
        if (noEnvelopeFor() === peer) setNoEnvelopeFor(null);
      } else {
        if (revision === contactApprovalRevision) setContactApprovalError({
          peer: peer.toLowerCase(),
          message: r.error.code === 'device_remote_unsupported' ? tr('relationApprovalRemoteUnsupported') : r.error.message,
        });
        if (r.error.code === 'device_invalid') void loadDevice();
        if (r.error.code === 'device_remote_unsupported' || r.error.code === 'device_approvals_off') setDeviceApprovalRefused(true);
      }
      // The read started next is the first one after this approval returned.
      const readsFrom = budgetReadSeq + 1;
      void loadBudget();
      return {
        ok: r.ok,
        envelopeId: r.ok ? r.value.envelope_id ?? null : null,
        readsFrom,
        remoteUnsupported: !r.ok && r.error.code === 'device_remote_unsupported',
      };
    },
    budgetReadApplied,
    followUpRead: () => (budgetReadApplied() === 0 && budgetInFlight && budgetInFlight.stamp > budgetResetAt ? budgetInFlight.done : null),
    pendingRevision,
    reconcile: async () => {
      const generation = paymentGeneration;
      const revision = pendingRevision();
      const r = await act(() => source.spendReconcile());
      // Whatever the check answered, the book may now know a payment logged here.
      void checkPaymentOutcomes();
      // A delayed check of an older slot cannot clear a newer payment in any
      // card, including through Reconcile's local onChecked callback.
      if (generation !== paymentGeneration || revision !== pendingRevision()) {
        return { ok: false, error: { code: 'spend_unknown', message: tr('caANewerPaymentStartedCheckPendingResultAgain') } };
      }
      return afterCheck(r);
    },    approveBudget: async (ceilingMsat, preset) => {
      clearContactApprovalError();
      setErrors('budget', undefined);
      const from = untrack(ownId);
      const { result: r } = await requestSpendApproval(() => source.budgetApprove(ceilingMsat, preset));
      if (r.ok) {
        setBudget(r.value, from);
        setErrors('budget', undefined);
      } else setErrors('budget', r.error.message);
      // A paired node asks its owner: the pending request shows from the spend view.
      void loadSpend();
      // The read started next is the first one after this approval returned (approve & send freshness).
      const readsFrom = budgetReadSeq + 1;
      void loadBudget();
      return { ...approvalResult(r), readsFrom };
    },
    setBudget: async (target, room, limitMsat) => {
      clearContactApprovalError();
      const from = untrack(ownId);
      const r = await act(() => source.budgetSet(target, room, limitMsat));
      if (r.ok) {
        setBudget(r.value, from);
        // The response is not a fresh read: start one at once (a queued approve & send waits for it).
        void loadBudget();
      }
      return r;
    },
    pauseAll: async () => {
      clearContactApprovalError();
      setErrors('budget', undefined);
      const from = untrack(ownId);
      const r = await act(() => source.budgetPause());
      if (r.ok) setBudget(r.value, from);
      else setErrors('budget', r.error.message);
      void loadSpend();
    },
    resume: async () => {
      clearContactApprovalError();
      setErrors('budget', undefined);
      const from = untrack(ownId);
      const { result: r } = await requestSpendApproval(() => source.budgetResume());
      if (r.ok) {
        setBudget(r.value, from);
        setErrors('budget', undefined);
      } else setErrors('budget', r.error.message);
      void loadSpend();
      const readsFrom = budgetReadSeq + 1;
      void loadBudget();
      return { ...approvalResult(r), readsFrom };
    },
    doorQuote: (peer) => {
      const asked = askNow();
      return source.firstContactQuote(peer).catch((error) => { if (recipientOffline(error)) sawOffline({ kind: 'peer', id: peer }, asked); throw error; });
    },
    dialDoor: async (step) => {
      try {
        await source.frontDoorOpen(step.link, false);
        return null;
      } catch (e) {
        // Said plainly, for message and file alike: see plainDialFailure.
        return plainDialFailure(e);
      }
    },
    openDiscover: () => setTrack({ kind: 'discover' }),
    doorPending: (peer) => doorstep[peer.toLowerCase()]?.pending === true,
    doorOpened: (peer) => { if (doorstep[peer.toLowerCase()]?.pending) setDoorstep(peer.toLowerCase(), 'pending', false); },
    doorRefusedFor: (peer) => doorRefusals[peer.toLowerCase()]?.msat ?? null,
    doorRefusal: (peer) => doorRefusals[peer.toLowerCase()] ?? null,
    setDoorRefused: (peer, msat) => setDoorRefusals(peer.toLowerCase(), msat === null ? undefined : { msat, seq: ++doorRefusalSeq }),
    ownerRequest: (peer, cap, budget) => act(() => source.firstContactRequest(peer, cap, budget)),
    ownerStatus: (id, recipient, maxMsat) => act(() => maxMsat === undefined ? source.firstContactStatus(id, recipient) : source.firstContactStatus(id, recipient, maxMsat)),
    knownAtNode: (peer) => peerById().get(peer.toLowerCase())?.session === true,
    approvalRequest: (request) => act(() => source.approvalRequest(request)),
    approvalStatus: (opId) => act(() => source.approvalStatus(opId)),
    weeklyOffer: () => {
      // #983: an own box's owner keys are readable here too (keysReadable), not only a remote app's.
      const offer = weeklyOffer(overview()?.capabilities, keysReadable() ? deviceKeys() : null, device()?.state === 'registered', boxNowMs(ownId(), now()), budget()?.spend_bounds);
      // The box runs on this Mac: its pause also needs the Mac on and awake.
      return offer && props.localOwner === true && props.remote !== true ? { ...offer, onThisMac: true } : offer;
    },
    weeklyNeeded,
    // The box takes this Mac's own approval of a payment only while it is the box's one owner device.
    // A parked record holds payments too.
    hostHolds: () => { const r = budget()?.open_record; return r === undefined ? undefined : r !== null || (budget()?.parked?.length ?? 0) > 0; },
    payPath: () => { const p = payPath(overview()?.capabilities, props.localOwner === true && props.remote !== true); return p === 'one_approval' && notOnlyOwner() ? 'cannot' : p; },
    payCannotText: () => (notOnlyOwner() ? tr('payCannotNotOnlyOwner') : tr('payCannotYet')),
    oneMac: () => props.localOwner === true && props.remote !== true,
    weeklyBox,
    approveWhere: () => approveWhere(approvalsCapable() ? deviceKeys() : null, device()?.fingerprint ?? null, boxNowMs(ownId(), now())),
    // Never asked on an old report (the box did not answer its terms just now): the card shows no button then.
    // Asks exactly what the card shows at the press; never on an old report (the card shows no button then).
    weeklyAsk: (terms) => budget()?.spend_bounds?.old === true
      ? Promise.resolve({ ok: false as const, error: { code: 'box_quiet' as const, message: tr('weeklyBoxQuiet') } })
      : act(() => source.approvalRequest({ kind: 'weekly_budget', terms: { ...terms } })),
    weeklySelfApprove: (opId, message) => act(() => source.weeklySelfApprove(opId, message)),
    weeklyPrompts: () => (source.approvalPrompts ? source.approvalPrompts('weekly_budget') : Promise.resolve(true)),
    firstContactSelfOffered: () => {
      const caps = overview()?.capabilities;
      // Remotely over its tunnel; on its own box only where this start of the box takes it locally (node #820).
      return caps?.includes(OWNER_DEVICE_APPROVAL) === true && caps.includes(OWNER_DEVICE_FIRST_CONTACT_SELF)
        && (props.remote === true || localSelf());
    },
    firstContactSelfLikely: () => {
      const keys = keysReadable() ? deviceKeys() : null;
      return keys?.device_approvals === 'enabled' && keys.owner_device_count === 1 && device()?.state === 'registered';
    },
    firstContactSelfApprove: (opId, message, recipient, maxMsat, budgetMsat) => act(() => source.firstContactSelfApprove(opId, message, recipient, maxMsat, budgetMsat)),
    firstContactSelfWithdraw: () => { void source.firstContactSelfWithdraw().catch(() => undefined); },
    ownMacContactFirst: () => ownMacContactFirst(),
    weeklyHandoff,
    weeklyOpen: async () => {
      setErrors('spend', undefined);
      const from = spend()?.pending?.op_id ?? null;
      weeklyOpening += 1;
      spendEpoch += 1;
      let r: Outcome<SpendView>;
      try {
        r = await act(() => source.weeklyOpen());
      } finally {
        weeklyOpening -= 1;
        spendEpoch += 1;
      }
      // One update: a message waiting on the withdrawn request moves to its replacement before it sees the new view.
      if (r.ok) batch(() => {
        const to = r.value.request_id ?? null;
        setWeeklyHandoff(from && to && from !== to ? { from, to } : null);
        setSpend(r.value);
      });
      else void loadSpend();
      void loadBudget();
      void loadApprovals();
      return r;
    },
    breakerResetOffered: () => props.remote === true && overview()?.capabilities?.includes(OWNER_DEVICE_BREAKER_RESET) === true,
    refreshBudget: () => void loadBudget(),
    ownerCancel: (id) => source.firstContactCancel(id).catch(() => {}),
    beginSending: (t, text, capMsat, waiting) => addArtifact(t, {
      type: 'sending', text, capMsat, ...(waiting ? { waiting: true as const } : {}), ...(waiting === 'allowed' ? { waitWord: 'allowed' as const } : {}),
      ...(t.kind === 'room' ? { memberCaps: Object.fromEntries((roomQuote()?.members ?? []).map((m) => [m.node_id, m.msat])) } : {}),
    }),
    dropSending: (t, id) => {
      if ((artifacts[trackKey(t)] ?? []).find((x) => x.id === id)?.type === 'sending') dropArtifact(t, id);
    },
    keepUnsent: (t, text, reason) => { addArtifact(t, { type: 'unsent', text, why: 'refused', reason }); },
    settleWaiting: (t, id, reason) => {
      const a = (artifacts[trackKey(t)] ?? []).find((x) => x.id === id);
      if (a?.type !== 'sending' || !a.waiting) return;
      if (reason === null) {
        setArtifacts(trackKey(t), (old) => (old ?? []).map((x) => (x.id === id && x.type === 'sending' ? { ...x, waiting: undefined } : x)));
        return;
      }
      // Never handed to the send path: nothing was dispatched, so "nothing paid" is true here.
      // An empty reason: its words went back to the box, so no card is kept.
      batch(() => {
        dropArtifact(t, id);
        if (reason) addArtifact(t, { type: 'unsent', text: a.text, why: 'refused', reason });
      });
    },
    restoreUnsent: (t, id) => {
      const a = (artifacts[trackKey(t)] ?? []).find((x) => x.id === id);
      // An Unsent card, or a failed one whose payment the host has since proven unpaid. Never an open or paid one.
      const text = a?.type === 'unsent' ? a.text : a && restorableFailed(a) ? a.text : undefined;
      if (text === undefined) return;
      setPrefill({ seq: ++prefillSeq, key: trackKey(t), mode: 'message', text, sats: null, unsentId: id });
    },
    discardUnsent: (t, id) => dropArtifact(t, id),
    drafts,
    queue,
    send: async (t, text, maxMsat, firstContactMsat, pendingBubble) => {
      if (t.kind !== 'peer' && t.kind !== 'room') return { ok: false, error: { code: 'invalid', message: tr('caNothingToSendTo') } };
      // Optimistic: the message shows at once as "Sending · up to N"; the
      // settled message (or its failure card) replaces it below.
      const sendingId = pendingBubble ?? addArtifact(t, { type: 'sending', text, capMsat: maxMsat });
      // A room's member caps are the ones quoted at the press, even after a queue wait.
      const pressed = (artifacts[trackKey(t)] ?? []).find((a) => a.id === sendingId);
      const memberCaps = pressed?.type === 'sending' && pressed.memberCaps
        ? pressed.memberCaps
        : Object.fromEntries((roomQuote()?.members ?? []).map((m) => [m.node_id, m.msat]));
      paymentGeneration++;
      const settled = await act(() => source.send(t.id, t.kind === 'room', text, maxMsat, t.kind === 'room' ? memberCaps : undefined, firstContactMsat), t);
      const r = settled;
      noteUnknownTo(t, r);
      // Classified by error code only. An error's operation_id is a link: the
      // host reuses an id for a resend over a resumable record, and names its
      // pending fence's op, so an id never proves that nothing was dispatched.
      // A refusal remains authoritative until a read started afterward proves
      // this contact's envelope live (including approval on another device).
      if (!r.ok && r.error.code === 'grant_no_envelope' && t.kind === 'peer') {
        noEnvelopeAfterRead = budgetReadSeq;
        setNoEnvelopeFor(t.id);
      }
      // The tally moved, or a budget rule stopped the send: either way, re-read it.
      if (r.ok || isBudgetStop(r.error) || ['spend_unknown', 'payment_unknown', 'failed_paid', 'payment_settled_undelivered'].includes(r.error.code)) void loadBudget();
      if (!r.ok && r.error.code === 'payment_settled_undelivered' && r.error.undelivered) {
        // Paid, not delivered: the draft moves here, with the only safe way to resend it.
        const undelivered = r.error.undelivered;
        batch(() => {
          dropArtifact(t, sendingId);
          addArtifact(t, { type: 'undelivered', text, paid: undelivered, note: null, admission: null, pendingId: r.error.pending_id ?? null, ...(r.error.operation_id ? { operationId: r.error.operation_id } : {}) });
        });
        if (r.error.pending_id) setHostPending(r.error.pending_id);
        return r;
      }
      if (!r.ok && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) {
        if (t.kind === 'peer') void loadPrice(t);
        else void attempt('quote', () => source.roomQuote(t.id), (q) => {
          if (track() && trackKey(track()!) === trackKey(t)) setRoomQuote(q);
        });
      }
      return batch(() => {
        // The receipt names this send's message: echoes claimed by another
        // bubble give it back, and echoes this bubble claimed that are not it
        // are released (they were someone else's same words).
        const released = r.ok && t.kind === 'peer' ? settleEchoes(t, sendingId, r.value.message_id) : [];
        dropArtifact(t, sendingId);
        // The bubble was already on screen: the settled message takes its place without a second entrance.
        if (r.ok) sentOne(t, r.value, text, false);
        for (const m of released) reclaimEcho(t, m);
        // Unknown or partly paid: the failure card keeps the whole text, with no resend.
        return recordFailure(t, !r.ok && r.error.code === 'room_partial' ? tr('caRoomSendIncomplete') : !r.ok && r.error.code === 'room_none_reached' ? tr('caRoomNoneReached') : tr('caMessageNotSent535'), tr('failedNotSureSent'), r, !r.ok && !provenUnpaid(r.error.code) ? text : undefined);
      });
    },
    retryDelivery: async (t, artifactId, approvedMsat) => {
      if (moneyBlocked()) return { ok: false, error: { code: 'not_ready', message: MONEY_NOT_READY } };
      const submittedApprovalRevision = retryApprovalRevision;
      const submittedView = viewGeneration;
      const key = trackKey(t);
      const a = (artifacts[key] ?? []).find((x) => x.id === artifactId);
      if (t.kind !== 'peer' || a?.type !== 'undelivered' || !a.paid.retry) {
        return { ok: false, error: { code: 'retry_unavailable', message: tr('caNothingToRetry') } };
      }
      // Only the price the card shows can be approved.
      if (approvedMsat !== undefined && approvedMsat !== a.admission?.total_msat) {
        return { ok: false, error: { code: 'retry_unavailable', message: tr('caNothingToApprove') } };
      }
      const text = a.text;
      const update = (next: Partial<Extract<Artifact, { type: 'undelivered' }>> | null) =>
        setArtifacts(key, (old) => (old ?? []).flatMap((x) => (x.id !== artifactId ? [x] : next ? [{ ...x, ...next } as Artifact] : [])));
      const current = () => !moneyBlocked() && submittedApprovalRevision === retryApprovalRevision && submittedView === viewGeneration && (artifacts[key] ?? []).some((x) => x.id === artifactId && x.type === 'undelivered' && x.pendingId === a.pendingId);
      const waiting: Outcome<unknown> = { ok: false, error: { code: 'owner_only', message: tr('caApproveThisRetryAtYourNodeThenCheckApproval') } };
      if (approvedMsat !== undefined) {
        const ownerApproval = a.ownerApproval;
        if (ownerApproval) {
          const ready = await act(() => source.firstContactStatus(ownerApproval.id));
          if (!current()) return waiting;
          if (!ready.ok) {
            void source.firstContactCancel(ownerApproval.id).catch(() => {});
            update({ ownerApproval: null, note: ready.error.message });
            return ready;
          }
          if (!ready.value.ready) return waiting;
        } else if (ownMacContactFirst()) {
          // This Mac's own box: no request for "the node's owner, at the node"; a message first is the way.
          const words: Outcome<unknown> = { ok: false, error: { code: 'owner_only', message: tr('ownMacContactMessageFirst') } };
          update({ note: words.error.message });
          return words;
        } else {
          const request = await act(() => source.firstContactRequest(t.id, approvedMsat));
          if (!current()) {
            if (request.ok && request.value) void source.firstContactCancel(request.value.id).catch(() => {});
            return waiting;
          }
          if (!request.ok) { update({ note: request.error.message }); return request; }
          if (request.value) {
            update({ ownerApproval: request.value, note: waiting.error.message });
            return waiting;
          }
        }
      }
      update({ ownerApproval: null });
      const r = await act(() => source.retry(t.id, text, approvedMsat), t);
      void loadBudget();
      const withoutDue = ({ message_due_msat: _, ...rest }: Undelivered) => rest;
      if (r.ok) {
        setPendingRevision((v) => v + 1);
        if (a.pendingId && a.pendingId === hostPending()) setHostPending(null);
        update(null);
        sentOne(t, r.value, text);
      } else if (r.error.code === 'payment_settled_undelivered' && r.error.undelivered) {
        const paid = r.error.undelivered;
        setHostPending(r.error.pending_id ?? a.pendingId ?? hostPending());
        update({ paid, admission: null, pendingId: r.error.pending_id ?? a.pendingId, note: tr('caStillNotDeliveredPaidForThisMessageSoFar', sats(paid.paid_msat, 'up'), satUnit(paid.paid_msat, 'up')) });
      } else if (r.error.code === 'not_ready') {
        // The paid card stays retryable; a chain refusal names only this attempt.
        update({ ownerApproval: null, note: isChainUnavailable(r.error) ? tr('chainUnavailableRetry') : null });
      } else if (r.error.code === 'retry_needs_admission') {
        // Stopped before paying: the price to approve, when the node could tell.
        update({ paid: withoutDue(a.paid), admission: r.error.admission ?? null, note: r.error.message });
      } else {
        // A refusal before dispatch (approval, price) keeps the retry; anything else ends it.
        // A refused approved price is spent: Retry delivery asks for the current one.
        // Only a code proven unpaid keeps Retry delivery: any other (e.g. budget_unreadable after a paid
        // retry, app.rs refine_retry_fee) may have paid, so retrying from here could pay again.
        const ends = r.error.code === 'retry_unavailable' || !provenUnpaid(r.error.code);
        update({ paid: { ...withoutDue(a.paid), retry: !ends }, note: r.error.message, admission: r.error.code === 'price_cap_exceeded' ? null : a.admission });
        recheckHoldWhenGone(r);
      }
      return r;
    },
    stopRetrying: async (t, pendingId) => {
      // Only the record this card (or the pending check) showed: never another one.
      if (!pendingId) return { ok: false, error: { code: 'retry_unavailable', message: tr('caCheckThePendingResultFirst') } };
      // What its card says was paid: the result is said in sats, not the host's msat.
      const paidOf = Object.values(artifacts).flatMap((list) => list ?? [])
        .find((a): a is Extract<Artifact, { type: 'undelivered' }> => a.type === 'undelivered' && a.pendingId === pendingId)?.paid.paid_msat;
      const r = await act(() => props.source.dismissUndelivered(pendingId));
      void loadBudget();
      recheckHoldWhenGone(r);
      if (r.ok) {
        const said = paidOf !== undefined ? tr('caStoppedRetryingPaid', satsText(paidOf)) : r.value;
        setPendingRevision((v) => v + 1);
        setReconciled((v) => v + 1);
        setLastReconciliation({ paymentKnown: true, fenceCleared: true, text: said, pendingId: null });
        // The page's record, only if it was this one: another parked record still holds its contact.
        if (hostPending() === pendingId) setHostPending(null);
        // Every card for that record ends, wherever it was stopped from.
        for (const key of Object.keys(artifacts)) {
          for (const a of artifacts[key] ?? []) {
            if (a.type === 'undelivered' && a.pendingId === pendingId && a.ownerApproval) {
              void props.source.firstContactCancel(a.ownerApproval.id).catch(() => {});
            }
          }
          if ((artifacts[key] ?? []).some((x) => x.type === 'undelivered' && x.pendingId === pendingId)) {
            setArtifacts(key, (old) => (old ?? []).filter((x) => !(x.type === 'undelivered' && x.pendingId === pendingId)));
          }
        }
        if (t) addArtifact(t, { type: 'failed', action: tr('caStoppedRetrying'), error: { code: 'undelivered_pending', message: said } });
      }
      return r;
    },
    invoice: async (t, msat, note) => {
      const r = await act(() => source.invoiceCreate(msat, note));
      if (r.ok) addArtifact(t, { type: 'invoice', invoice: r.value });
      return r;
    },
    readInvoice: (bolt11) => act(() => source.invoiceAmount(bolt11)),
    lastCheck,
    paymentRecords: (bolt11) => source.paymentRecords(bolt11),
    pay: async (t, bolt11, msat, maxMsat, payee) => {
      // On the box's own Mac a request is paid by one approval for exactly it,
      // or not at all: never through a spend window that cannot pay it.
      const path = actions.payPath?.() ?? 'window';
      if (path === 'cannot') return { ok: false, error: { code: 'pay_once_unavailable', message: actions.payCannotText?.() ?? tr('payCannotYet') } };
      paymentGeneration++;
      const box = props.ownId;
      const hash = invoicePaymentHash(bolt11);
      // Before it leaves: a restart in the middle never offers this request again as unpaid.
      const expiresAtMs = requestIn(bolt11)?.expiresAtMs;
      const attempt = hash && box ? startAttempt(box, hash, undefined, typeof expiresAtMs === 'number' ? { msat, expiresAtMs, mostMsat: maxMsat ?? allIn(msat) } : undefined) : null;
      // Until the answer is on the page, its card says calmly that it is being paid.
      const answered = hash && box ? payingNow(box, hash) : () => {};
      try {
        const payOnce = source.payOnce;
        const who = payWho(t, payee ?? null);
        let r = await act(() => path === 'one_approval' && payOnce ? payOnce(bolt11, msat, maxMsat ?? allIn(msat), who) : source.pay(bolt11, msat, maxMsat ?? allIn(msat)));
        // The box's key was replaced recently: the app's own words, with when paying opens again if the box says.
        if (!r.ok && r.error.code === 'approval_key_cooldown') r = { ok: false, error: { ...r.error, message: await keyChangedText(() => source.deviceKeys(), boxNowMs(box), actions.oneMac?.() === true) } };
        // An earlier payment with no final result holds this one back: what it was, and until when.
        if (!r.ok && path === 'one_approval' && r.error.code === 'pay_refused' && r.error.reason === 'payment_unresolved' && box) r = { ok: false, error: { ...r.error, message: heldRefusalText(box, hash, r.error) } };
        // One of the box's limits: how much it is, when the box reports it.
        const limit = !r.ok && r.error.code === 'pay_refused' ? limitRefusalText(r.error.reason, budget()?.spend_bounds) : null;
        if (!r.ok && limit) r = { ok: false, error: { ...r.error, message: limit } };
        // Not final yet: the box's own word on from when it can end as unknown.
        if (r.ok && typeof r.value.unknown_from_ms === 'number' && hash && box && attempt) noteAttemptFrom(box, hash, attempt, r.value.unknown_from_ms);
        // Proof about this attempt only: another window's try at the same request keeps its own mark.
        // On one approval, Touch ID that never signed also proves this attempt unpaid: nothing was saved or sent.
        // A window's `pay_refused` is the box's word that an earlier try at this request paid, or may have: this try
        // is unpaid and holds nothing, but the request keeps its mark, so its card never offers to pay it again.
        const unpaid = (code: string) => (provenUnpaid(code) && !(path === 'window' && code === 'pay_refused')) || (path === 'one_approval' && unsignedOnOneApproval(code));
        if (hash && box && attempt) endAttempt(box, hash, attempt, !r.ok && r.error.code === PAYMENT_UNKNOWN_FINAL ? 'unknown' : (r.ok ? r.value.status === 'failed' : unpaid(r.error.code)) ? 'not_paid' : 'open');
        void loadBudget();
        if (r.ok) {
          addArtifact(t, { type: 'payment', receipt: r.value, invoice: bolt11, at: r.value.paid_at_ms });
          void loadWallet();
        }
        if (r.ok && r.value.status === 'failed') paymentFailures++;
        holdIfOpen(r);
        return recordFailure(t, tr('caPaymentNotSent'), tr('failedNotSurePaymentSent'), r, undefined, true);
      } finally { answered(); }
    },
    keysend: async (t, pubkey, msat, memo, maxMsat) => {
      paymentGeneration++;
      const r = await act(() => source.keysend(pubkey, msat, memo.trim() || null, maxMsat ?? allIn(msat)));
      void loadBudget();
      if (r.ok) {
        addArtifact(t, { type: 'payment', receipt: r.value, at: r.value.paid_at_ms });
        void loadWallet();
      }
      if (r.ok && r.value.status === 'failed') paymentFailures++;
      holdIfOpen(r);
      return recordFailure(t, tr('caPaymentNotSent'), tr('failedNotSurePaymentSent'), r, undefined, true);
    },
    paymentRefusedElsewhere: (t, error) => addArtifact(t, { type: 'failed', action: failureHeading(error.code, tr('caPaymentNotSent'), tr('failedNotSurePaymentSent')), error: { ...error, message: paymentRefusalLine(error) }, payment: true }),
    file: async (t, file, maxMsat, firstContactMsat) => {
      if (t.kind !== 'peer') return { ok: false, error: { code: 'invalid', message: tr('caFilesGoToOnePeerAtATime') } };
      const data = await readBase64(file).catch(() => null);
      if (data === null) return { ok: false, error: { code: 'invalid', message: tr('caTheFileCouldNotBeRead') } };
      paymentGeneration++;
      const r = await act(() => source.fileSend(t.id, file.name, file.type, data, maxMsat, firstContactMsat), t);
      void loadBudget();
      void loadWallet();
      if (!r.ok && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) void attempt('quote', () => source.filePrice(), setFilePrice);
      noteUnknownTo(t, r);
      // A file's unknown result holds the queue as a message's does: nothing paid
      // goes from this app, the same file included, until a pending check answers.
      // The host's spend record refuses another paid send meanwhile; this keeps the
      // app from offering one. After a restart that record answers with an unknown
      // code, which sets this hold again.
      if (!r.ok && !provenUnpaid(r.error.code) && !paidUndelivered(r) && r.error.code !== 'failed_paid') setCheckFirst(true);
      if (r.ok) {
        confirmOperation(t, r.value.operation_id, r.value.message_id);
        if (isVoiceNote(200, file.name)) voiceUrls.set(r.value.message_id, Promise.resolve(URL.createObjectURL(file)));
        setPaid(r.value.message_id, r.value.amount_msat);
        rememberCost(ownId(), r.value.message_id, r.value);
        setAllowances(r.value.message_id, { total_msat: r.value.total_msat ?? r.value.amount_msat + (r.value.max_routing_fee_msat ?? 0), max_routing_fee_msat: r.value.max_routing_fee_msat ?? 0, fee_paid_msat: r.value.fee_paid_msat, readmission_msat: r.value.readmission_msat });
        if (!deliveries[r.value.message_id]) setDeliveries(r.value.message_id, deliveryFromReceipt(r.value));
        setThreads('fresh', r.value.message_id, true);
        setThreads('t', trackKey(t), (old) => mergeMessages(old ?? [], [sentFileMessage(r.value, ownId())]));
      }
      return recordFailure(t, tr('caFileNotSent'), tr('failedNotSureFileSent'), r);
    },
  };

  const pill = () => {
    const held = props.pillStatus;
    return nodePill({
      remote: props.remote, phone: props.phone, stopped: props.boxStopped, restarting: restarting(props.boxEnd), retryAfterSecs: props.retryAfterSecs,
      ready: held ? held.ready : props.ready, error: held ? held.error : props.error,
      quiet: held?.quiet, statusChecked: !!held,
      overview: overview(), link: link(), nowMs: now(),
    });
  };

  const trackName = (t: TrackRef): string => {
    if (t.kind === 'peer') return peerName(peerById().get(t.id), t.id);
    if (t.kind === 'room') return rooms().find((r) => r.id.toLowerCase() === t.id)?.name ?? tr('caRoom');
    if (t.kind === 'bound') return boundName(t.id);
    if (t.kind === 'ai') return 'AI';
    if (t.kind === 'assistant') return ASSISTANTS[t.id].name;
    if (t.kind === 'discover') return tr('uiBrowse');
    if (t.kind === 'porch') return tr('uiPorch');
    return tr('caStartSomething');
  };
  const nameOf = (id: string) => (id.toLowerCase() === ownId().toLowerCase() ? tr('uiYou') : peerName(peerById().get(id.toLowerCase()), id));
  /** Calls name a person as the owner does, or Unknown contact: no id in a call alert, notification or card. */
  const callNameOf = (id: string) => callPersonName(id).name;
  /** Ringtones the owner quieted with Escape on this device, by peer and call id (display and sound only). */
  const [quietRings, setQuietRings] = createSignal<ReadonlySet<string>>(new Set());
  const ringQuiet = (id: string) => quietRings().has(id);
  const setQuietRing = (id: string) => setQuietRings(prev => new Set(prev).add(id));
  /** Why a ringing call is quiet before anyone pressed anything: "Ring ikke", or the same person just rang. */
  const quietWhy = (peer: string | null, callId: string | null): 'dnd' | 'repeat' | null =>
    !peer || !callId ? null : repeatQuiet(peer, callId) ? 'repeat' : doNotRing.on() ? 'dnd' : null;
  /** The ringtone for one call (`peer:callId`): quieted by hand, by "Ring ikke", or as a repeat. */
  const ringtoneQuiet = (id: string) => {
    const at = id.indexOf(':');
    return ringQuiet(id) || quietWhy(id.slice(0, at), id.slice(at + 1)) !== null;
  };
  const [showAllWaiting, setShowAllWaiting] = createSignal(false);
  // Closing the window during a live call asks first (desktop only). Confirming closes
  // exactly as an unguarded close does: the call drops here, nothing is paid to end it.
  // On the Mac the window hides instead of closing and the box runs on; the
  // guard decides every close there, and a call that is ringing, connecting,
  // live or reconnecting asks first (End, then hide).
  const keepRunning = isTauri() && keepsRunningOnClose();
  const closeNotice = createCloseNotice(() => notifications?.permission() === 'granted' && !notifications.muted());
  const quitGuard = createCallQuitGuard(
    () => {
      const v = callView();
      const meeting = keepRunning || meetingView().phase === 'active' ? meetingWith() : null;
      if (meeting !== null) return { key: `meeting:${meetingView().id}`, name: meeting };
      const call = keepRunning ? callToEndOnHide(v, waitingCalls()) : v.phase === 'live' || v.phase === 'reconnecting' ? v : null;
      return call?.peer ? { key: `${call.peer}:${call.callId}`, name: callNameOf(call.peer) } : null;
    },
    () => (isTauri() && !isMobilePlatform() ? getCurrentWindow() : null),
    () => (keepRunning ? { hide: () => closeNotice.hide(), endCall: async () => {
      // The microphone and camera are off, and every ring is stopped, before this returns. The hangups that
      // tell the others go on by themselves: the window does not wait for a box that answers late.
      const meeting = meetingOn();
      meetings.endForClose();
      void calls.endForClose(meeting).catch(() => { /* End reports on the call card. */ });
    } } : null),
  );
  /** Resolve only an unambiguous mapping reported by the node. */
  const channelName = (pubkey: string) => {
    const matches = peers().filter((p) => p.ln_pubkey?.toLowerCase() === pubkey.toLowerCase());
    return matches.length === 1 ? nameOf(matches[0].node_id) : nameOf(pubkey);
  };
  /** A room is named by its other members, the owner's own names for them first: two names, then a count. */
  const boundName = (id: string) => {
    const own = ownId().toLowerCase();
    const others = (localRoom(id)?.roster ?? []).filter((p) => p !== own);
    const ownNamed = others.filter((p) => petnameOf(p));
    return roomName([...ownNamed, ...others.filter((p) => !petnameOf(p))].map((p) => peerKnownName(peerById().get(p), p)));
  };
  const trackKeyName = (key: string) => {
    const [kind, id] = key.split(':');
    if (kind === 'bound') return boundName(id ?? '');
    return kind === 'room' ? rooms().find((r) => r.id.toLowerCase() === id)?.name ?? tr('caRoom') : nameOf(id ?? key);
  };
  // The overview panel says what was paid, spent and refused: every name in it is the plain money name.
  const moneyNameOf = (id: string) => moneyName(nameOf, id);
  const moneyTrackKeyName = (key: string) => (key.startsWith('peer:') ? moneyNameOf(key.slice(5)) : trackKeyName(key));
  const roomContacts = () => peers().map((p) => ({
    id: p.node_id.toLowerCase(), name: peerName(p, p.node_id),
    contact: true, connected: p.connected, rooms: p.rooms === true, session: p.session === true,
  }));
  // The Wallet pays only through the composer's own actions; its receipts go to the `wallet` key.
  const WALLET: TrackRef = { kind: 'wallet' };
  const walletActions: WalletActions = {
    approvalsPausedUntil: () => approvalsPausedUntil(),
    readInvoice: (bolt11) => actions.readInvoice(bolt11),
    pay: (bolt11, msat, maxMsat) => actions.pay(WALLET, bolt11, msat, maxMsat),
    keysend: (pubkey, msat, memo, maxMsat) => actions.keysend(WALLET, pubkey, msat, memo, maxMsat),
    invoice: (msat, note) => actions.invoice(WALLET, msat, note),
    approve: async () => { await actions.approve(); },
    payPath: () => actions.payPath?.() ?? 'window',
    oneMac: () => actions.oneMac?.() === true,
  };
  const openWallet = (tab: WalletTab = 'activity') => {
    // Settings is replaced by Wallet; its hidden controls cannot receive focus on return.
    walletReturnFocus = contextOpen() ? settingsReturnFocus : document.activeElement as HTMLElement | null;
    setContextOpen(false);
    setWalletTab(tab);
    if (phoneShell()) setPhoneTab('wallet');
    void loadWallet();
    void checkPaymentOutcomes();
  };

  const openPhoneSettings = (page: ReturnType<typeof tab>) => { if (phoneGuard.check() || walletBusy()) return; setTab(page); setContextOpen(true); };
  /** The gear: the settings where they are on this device. The chat stays open under its tab. */
  const openSettings = () => { if (phoneShell()) selectPhoneTab('you'); else setContextOpen(true); };
  const selectPhoneTab = (next: PhoneTab) => {
    if (phoneGuard.check() || walletBusy() || pairingBlockingActions() > 0) return;
    if (next === 'chats' && phoneTab() === 'chats') phoneBack();
    if (next === 'wallet') { if (walletTab() === null) openWallet(); }
    else { setWalletTab(null); setPhoneTab(next); }
  };
  const openPhoneTrack = (next: TrackRef) => {
    phoneOpener = document.activeElement as HTMLElement | null;
    setPhoneTab('chats'); setTrack(next);
    // The conversation's heading, for a screen reader: a focused Back would wear a ring nobody asked for.
    queueMicrotask(() => { const h = document.querySelector<HTMLElement>('.track-head h1'); h?.setAttribute('tabindex', '-1'); h?.focus(); });
  };
  const closeWallet = () => { setWalletTab(null); if (phoneShell()) setPhoneTab('chats'); };
  const fundGate = () => fundingGate(ownId(), wallet(), wordsExempt());


  // VITE_PASTE_ON_WELCOME: a link read on the start screen, handed to Browse once.
  const [welcomeLink, setWelcomeLink] = createSignal<string | null>(null);
  const welcomeHome = () => <WelcomeHome overview={overview()} moneyBlocked={moneyBlocked()} walletReady={wallet() !== null && !errors.wallet}
      onShare={() => { setTab('frontdoor'); setContextOpen(true); }}
      onMeet={(way) => { setStartJob(way); setTrack({ kind: 'new' }); }}
      onAddContact={() => setTrack({ kind: 'discover' })}
      onReadCard={pasteOnWelcomeEnabled() && onTestNetworkNode() ? (link) => { setWelcomeLink(link); setTrack({ kind: 'discover' }); } : undefined}
      onAddSats={() => openWallet('receive')} invitesOnTheBoxOnly={invitesOnTheBoxOnly()}
      fundHeld={walletKnown() && !errors.wallet && fundGate().partnerHeld ? partnerLine(fundGate().partner) : null} />;

  // Desktop: the money notice floats over the message list (StreamFrame) when there is one, and
  // sits in the column otherwise (start view, welcome, loading).
  // One line for the one cause, and a button only where a press ends it.
  const cause = () => boxCause({ stopped: props.boxStopped, end: props.boxEnd, live: live(), remote: props.remote, ready: props.ready, retryAfterSecs: props.retryAfterSecs, overview: overview() });
  const startBox = () => props.onStartBox?.() ?? source.boxStartAgain();
  const moneyNotice = () => <p class="hint money-notice" data-money-notice data-cause={cause()} role="status">{boxCauseLine(cause(), props.remote, props.boxEnd, macSaysOffline())}
    <Show when={causeNeedsReopen(cause(), props.remote)}><Show when={cause() === 'stopped'} fallback={<QuitButton onQuit={() => source.appQuit()} />}>
      <BoxEndButton end={props.boxEnd} onStart={startBox} onQuit={() => source.appQuit()} /></Show></Show></p>;
  // A phone says it in one place, beside the page's title; what cannot be sent now is said where it is written.
  const linkState = createPhoneLink({ shown: phoneShell, pill, answering: () => live() && !pill().stuck, paused: () => overview()?.money_ready === false, paired: () => !props.phone || props.remote === true });
  const phoneLine = (inChat = false) => <PhoneLinkLine inChat={inChat} state={linkState()} pill={pill()} cause={boxCauseLine(cause(), props.remote, props.boxEnd, macSaysOffline())}
    lastSeen={props.lastSeen} retryAfterSecs={props.retryAfterSecs} onRetry={() => props.onReconnect?.()} />;
  /** What this device may approve for the box, and what waits for it. */
  const ownerDevicePart = () => <>
    {/* Node #696: after an owner device was added or removed, approvals pause; said once, plainly. */}
    <Show when={approvalsCapable() && approvalsPausedUntil()}>
      {(until) => <p class="spend-line" data-approvals-paused><span class="dot warn" /> <span class="line-text">{tr('weeklyPaused', pauseHoursText(until(), boxNowMs(ownId(), now())))}{macAwakeText(props.localOwner === true && props.remote !== true)}</span></p>}
    </Show>
    {/* A discovery error shows on its own, even when the very first read failed. */}
    <Show when={canApprove() || (approvalsCapable() && approvalsError() !== null)}>
      <OwnerApprovals
        onReview={!isMobilePlatform() ? id => { approvalsMemory.reviewOpener = settingsReturnFocus; approvalsMemory.setReview(id); setContextOpen(false); } : undefined}
        approvals={approvals()}
        error={approvalsError()}
        recheck={recheckApproval}
        memory={approvalsMemory}
        now={now()}
        mobile={isMobilePlatform()}
        nameOf={(id) => { const p = peerById().get(id.toLowerCase()); return p ? peerName(p, p.node_id) : null; }}
        approve={approveOwner}
      />
    </Show>
    <DeviceApprovals
      device={actions.device()}
      joinDevice={input => source.joinDevice(input)}
      remote={props.remote === true}
      mobile={isMobilePlatform()}
      showRegistered={!phoneShell()}
      onRegister={async () => { const r = await act(() => source.deviceKeyRegister()); if (r.ok) setDevice(r.value); else throw r.error.message; }}
      onCancel={async () => { const r = await act(() => source.deviceKeyCancel()); if (r.ok) setDevice(r.value); else throw r.error.message; }}
    />
  </>;
  /** Another box in place of this one, behind the person's own confirmation. */
  const pairAnother = () => props.remote ? <PairAnotherNode
    currentNodeId={() => overview()?.node_id ?? props.ownId}
    currentHostedBy={() => props.hostedBy}
    onPreview={link => source.remoteAccessPreview(link)}
    onReplace={link => source.remoteAccessReplace(link)}
    onScan={mobileQrScannerAvailable() ? scanPairingLink : cameraQrScannerAvailable() ? scanPairingLinkWithCamera : undefined}
    mobile={isMobilePlatform()}
    phone={isMobilePlatform()}
    remoteOnly={props.remoteOnly}
  /> : undefined;
  const [streamFrames, setStreamFrames] = createSignal(0);
  const streamNote = { show: () => moneyBlocked() && !phoneShell(), note: moneyNotice, frame: (d: 1 | -1) => setStreamFrames((n) => n + d) };

  // The Help text's lines for this box, in fixed words only (`helpFacts`): the week's approval, a payment
  // whose outcome is open, and how many contacts are connected now. Tied to this box's id.
  // Each fact carries the id of the box that gave its read (`helpBoxFacts`): Help says it only for the box connected now.
  createEffect(() => noteHelpBoxFacts(helpBoxFacts({
    budget: budget(), budgetFrom: budgetFrom(),
    stale: grantUnknown() || (budget() !== null && (!budgetConfirmed() || !!errors.budgetPoll)),
    deviceApprovals: deviceKeys()?.device_approvals, keysFrom: deviceKeysFrom(), deviceRefused: deviceApprovalRefused(),
    contacts: peersKnown() ? peers() : null, contactsFrom: peersFrom(), nowMs: now(),
  })));
  onCleanup(() => noteHelpBoxFacts(null));

  return (
    <div class="cc" data-phone-shell={phoneShell() ? "true" : undefined} data-phone-in-chat={phoneShell() && phoneTab() === 'chats' && track() !== null ? 'true' : undefined} classList={{ 'no-context': !props.active }} data-mode={source.mode}
      data-swipe-call={!['idle', 'ended'].includes(callView().phase) || !['idle', 'ended'].includes(meetingView().phase)}>
      <Show when={props.active && !isMobilePlatform()}>
        <OwnerApprovalSheets approvals={approvals()} error={approvalsError()} now={now()}
          memory={approvalsMemory} approve={approveOwner} recheck={recheckApproval}
          blocked={contextOpen() || walletTab() !== null}
          onNotificationReview={() => {
            // Select the request without unmounting an in-flight action or owner ceremony.
            // The sheet waits behind the panel until the owner leaves it.
            if (settingsBusy() || walletBusy() || pairingBlockingActions() > 0 || approvalsMemory.busy() !== null ||
                spend()?.state === 'pending' || device()?.state === 'pending' || budget()?.waiting_for_owner || props.checkingNode) return;
            setContextOpen(false); setWalletTab(null);
          }} />
      </Show>
      <Show when={phoneShell()}>
        <header class="phone-status" data-phone-status inert={contextOpen() || phoneGuard.blocked()}>
          <OnCallPill view={callView()} onReturn={() => {
            setWalletTab(null); setPhoneTab('chats');
            if (callView().peer) setTrack({ kind: 'peer', id: callView().peer!.toLowerCase() });
            queueMicrotask(() => callPanel?.focus());
          }} />
        </header>
      </Show>
      <Dynamic component={phoneShell() ? PhoneChats : Rail}
        link={phoneLine()}
        first={<CallRepairs source={source} refreshKey={callView().error} blocked={moneyBlocked()}
          onEnded={() => { void loadBudget(); void loadWallet(); }} />}
        DoorAdd={DoorAddContact}
        hidden={phoneShell() && (phoneTab() !== 'chats' || track() !== null)}
        listRef={(el: HTMLElement) => { phoneList = el; }}
        callView={callView()}
        onReturnToCall={() => {
          const peer = callView().peer;
          setWalletTab(null);
          setContextOpen(false);
          if (peer) setTrack({ kind: 'peer', id: peer.toLowerCase() });
          queueMicrotask(() => callPanel?.focus());
        }}
        pill={pill()}
        active={props.active}
        sample={source.mode === 'sample'}
        peers={peers()}
        peersPending={!peersLoaded()}
        peersError={errors.peers}
        peersErrorInMain={!phoneShell() && !track() && !peersLoaded() && walletTab() === null}
        onReconnect={async () => { await reconnect(); await loadPeers(); }}
        rooms={rooms()}
        nodeRooms={nodeRooms()}
        nodeKnown={overview() !== null}
        boundRooms={localRooms()}
        boundName={boundName}
        onNewRoom={() => setRoomPlan(true)}
        knocks={knocks()}
        nameOf={nameOf}
        lastOf={newestLine}
        unread={Object.entries(missedCalls.unread()).reduce((all, [key, count]) => ({ ...all, [key]: (all[key] ?? 0) + count }), { ...threads.unread })}
        openKey={openKey()}
        ownId={ownId()}
        onOpen={(next) => phoneShell() ? openPhoneTrack(next) : setTrack(next)}
        onProfile={() => {
          setTab('body');
          setContextOpen(true);
        }}
        onNode={() => {
          setTab('node');
          setContextOpen(true);
        }}
        onWallet={() => openWallet()}
        spendableSats={menuSpendNow(wallet() ?? null, moneyBlocked() || !!errors.wallet, !!queue.blocked(), ownId())}
        approvalsWaiting={approvalsWaiting()}
        onApprovals={() => { setTab('node'); setContextOpen(true); }}
        behind={walletTab() !== null || contextOpen()}
      />

      <Show when={props.active} fallback={<section class="track">{props.firstRun}</section>}>
        <InPhone.Provider value={phoneShell}>
        <StreamNoteContext.Provider value={streamNote}>
        <section class="track" aria-label={tr('caTrack')} hidden={phoneShell() && (phoneTab() !== 'chats' || track() === null)} inert={walletTab() !== null || contextOpen()}>
          <Show when={track()}>
            <Show when={phoneShell()} fallback={<button type="button" class="link ios-back" data-ios-back="thread" onClick={phoneBack}>{tr('uiBack')}</button>}>
              {/* The phone's nav bar: a chevron alone, with its word for a screen reader. */}
              <button type="button" class="ios-back phone-back" data-ios-back="thread" aria-label={tr('uiBack')} onClick={phoneBack}>
                <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
                <span class="sr-only">{tr('uiBack')}</span>
              </button>
            </Show>
          </Show>
          <Show when={!phoneShell()}>
            {props.offline}
            {/* The chain source is a Settings → Node fact, never a banner over the chat or a call. */}
            <CallRepairs source={source} refreshKey={callView().error} blocked={moneyBlocked()}
              onEnded={() => { void loadBudget(); void loadWallet(); }} />
          </Show>
          {/* Mac: the microphone once, at a calm moment after the first contact, never in the middle of a ring. */}
          <Show when={props.active && !contextOpen() && walletTab() === null}>
            <MicOfferPanel offer={micOffer} due={micOffer.due(peers().length,
              callView().phase === 'idle' && waitingCalls().length === 0 && !(notifications?.offerOnMac() ?? false))} />
          </Show>
          <Show when={notifications && props.active && !contextOpen() && walletTab() === null}>
            {/* Mac: once at first run (it can be skipped), and when a call needs the OS. Phones: after the first real incoming message, never at launch. */}
            <Show when={(notifications!.calls && (callView().phase !== 'idle' || waitingCalls().length > 0)) || notifications!.offerOnMac() || notifications!.offerOnPhone()}><NotificationSettings notifications={notifications!} offer /></Show>
          </Show>
          <CloseNotice notice={closeNotice} />
          <DoNotRingOn doNotRing={doNotRing} />
          <Show when={moneyBlocked() && !phoneShell() && streamFrames() === 0}>
            <div class="money-notice-float">{moneyNotice()}</div>
          </Show>
          <For each={joinNotices()}>
            {(n) => (
              <p class="ok-note intro-notice" data-join-notice={n.id} role="status">
                <span data-join-notice-line>{tr('inviteJoined', n.name)}</span>{' '}
                <button type="button" class="link" data-join-notice-open onClick={() => { dropJoinNotice(n.id); setTrack({ kind: 'peer', id: n.id }); }}>
                  {tr('caOpenConversation')}</button>{' '}
                <button type="button" class="link" data-join-notice-dismiss onClick={() => dropJoinNotice(n.id)}>
                  {tr('ownerApprovalDismiss')}</button>
              </p>
            )}
          </For>
          <Show when={introNotice()}>
            {(n) => (
              <p class="ok-note intro-notice" data-intro-notice={n().node_id} role="status">
                {tr('caConnectedTo')}{' '}<span class="name" title={n().node_id} data-intro-notice-name>{strangerName(n().node_id)}</span>{' '}{tr('caFromTheirIntroductionNothingWasPaid')}{' '}
                <button type="button" class="link" data-intro-notice-open onClick={() => openIntroduced(n())}>
                  {tr('caOpenConversation')}</button>{' '}
                <button type="button" class="link" onClick={() => setIntroNotice(null)}>
                  {tr('ownerApprovalDismiss')}</button>
              </p>
            )}
          </Show>
          {/* While the call's approval shows the weekly card, it is not shown twice; nor over a meeting: there the same card stands under the line that needs it. */}
          <Show when={weeklyNeeded() && !weeklyLater() && !callApproval() && track()?.kind !== 'new' && hasSomeone() ? weeklyCard(actions) : null}>
            {(w) => (
              <div class="weekly-home" data-weekly-home>
                <WeeklyBudgetCard offer={w().offer} actions={w().actions} now={now()}
                  stays={<p class="hint" data-weekly-later-where>{tr('weeklyLaterWhere')}{' '}
                    <button type="button" class="link" data-weekly-later onClick={putWeeklyOff}>{tr('weeklyLater')}</button></p>} />
              </div>
            )}
          </Show>
          <Show when={track()} fallback={
            <Show when={peersLoaded()} fallback={
              <div class="empty-track">
                <Show when={errors.peers} fallback={<DelayedSpinner label={tr('waitContacts')} />}>
                  <SoftError message={errors.peers!} summary={tr('caCouldNotLoadContacts')} onReconnect={async () => { await reconnect(); await loadPeers(); }} />
                </Show>
              </div>
            }>{welcomeHome()}</Show>
          }>
            {(_open) => { const t = openTrack; return (
              <Switch>
                <Match when={t().kind === 'ai'}>
                  <AiTrack
                    source={source}
                    session={aiSession}
                    peers={peers()}
                    now={now()}
                    onPrefill={openDraft}
                    onContext={openSettings}
                    head={(title, sub) => <TrackHead title={title} sub={sub} onContext={openSettings} />}
                  />
                </Match>
                <Match when={t().kind === 'assistant'}>
                  <Show when={t().kind === 'assistant' ? (t() as { id: AssistantId }).id : undefined} keyed>
                    {(id) => <AiTrack
                      source={source}
                      session={createAiSession()}
                      assistant={id}
                      watchUpdate={props.watchUpdates?.[id]}
                      watchError={props.watchError}
                      peers={peers()}
                      now={now()}
                      onPrefill={() => {}}
                      onContext={openSettings}
                      head={(title, sub) => <TrackHead title={title} sub={sub} onContext={openSettings} />}
                    />}
                  </Show>
                </Match>
                <Match when={t().kind === 'new'}>
                  <NewTrack
                    inviteFor={inviteFor()}
                    onInviteForTaken={() => setInviteFor(null)}
                    blockedWhy={!moneyBlocked() ? null : !live() ? 'meetWaitBox' : overview()?.readiness?.state === 'synchronizing' ? 'meetWaitBitcoin' : 'meetWaitReady'}
                    startJob={startJob()}
                    onCards={() => setTrack({ kind: 'discover' })}
                    onStartJobTaken={() => setStartJob(null)}
                    oldInvites={oldInvites()}
                    budgetCard={() => <Show when={weeklyCard(actions)} fallback={
                      <button type="button" class="primary soft money" data-meet-approve-spend onClick={() => void actions.approve()}>{tr('uiApproveSpending')}</button>
                    }>{(w) => <WeeklyBudgetCard offer={w().offer} actions={w().actions} now={now()} />}</Show>}
                    fundGate={fundGate()}
                    nodeRooms={nodeRooms()}
                    moneyBlocked={moneyBlocked()}
                    ownId={ownId()}
                    remote={props.remote === true}
                    ownInvites={ownInvites()}
                    invitesOnTheBoxOnly={invitesOnTheBoxOnly()}
                    connectedNow={connectedNow}
                    peersKnown={peersKnown()}
                    contacts={() => (peersLoaded() ? peerById() : null)}
                    askNow={askNow}
                    onAccepted={() => void loadPeers()}
                    payNow={() => ({
                      // The largest single active channel: a message is one payment, and a split is not promised.
                      funds: walletKnown() && !errors.wallet && !moneyBlocked() && wallet() ? Math.max(0, ...wallet()!.channels.filter((c) => c.active).map((c) => c.local_balance_msat)) : null,
                      approved: roomCanSpend() && sendGate() === null,
                      // The way Send would pay one message to them, and what is left that way (`messageSendPath`);
                      // a phone that cannot spend is refused whatever the way.
                      // A first contact is priced by their door quote, as Send decides it (`firstContactWanted`).
                      firstContact: (peer: string) => firstContactWanted(budget(), peer, false, false, false, true),
                      pay: (peer: string, cost: number | null) => gatedPay(sendGate(peer) === null, messageSendPath({
                        budget: budget(), target: peer, room: false, costMsat: cost, nowMs: Math.max(now(), Date.now()),
                        budgetStale: grantUnknown() || (budget() !== null && (!budgetConfirmed() || !!errors.budgetPoll)),
                        spendPending: spend()?.state === 'pending', noEnvelopeFor: noEnvelopeFor(), readmit: false, message: true,
                        windowOpen: spendLine(spend(), now()).open,
                        touchable: device()?.state === 'registered' && !deviceApprovalRefused(),
                      })),
                    })}
                    onWrite={(id) => setTrack({ kind: 'peer', id: id.toLowerCase() })}
                    source={source}
                    spend={spend()}
                    now={now()}
                    actions={actions}
                    spendError={errors.spend ?? errors.spendPoll}
                    onContext={openSettings}
                    onIntroduced={(card, follow) => {
                      setIntroduced(card.node_id.toLowerCase(), card);
                      // The originating form decides whether its instance and
                      // state still match the Continue that started this work.
                      if (follow && untrack(track)?.kind === 'new') openIntroduced(card);
                      else setIntroNotice(card);
                    }}
                  />
                </Match>
                <Match when={t().kind === 'discover'}>
                  <DiscoverPanel
                    source={source}
                    now={now()}
                    initialLink={welcomeLink() ?? undefined}
                    onInitialLinkTaken={() => setWelcomeLink(null)}
                    onKnocked={(card) => {
                      const step: Doorstep = {
                        node_id: card.node_id,
                        network: card.network,
                        endpoint: card.endpoint,
                        reach: card.reach,
                        admission_msat: card.prices.admission_msat,
                        message_msat: card.prices.message_msat,
                        issued_at: card.issued_at,
                        expires_at: card.expires_at,
                        link: card.link,
                        // Knocked: their door is open, nothing waits on a first send.
                        pending: false,
                      };
                      putDoorstep(step);
                      openDoorstep(step);
                    }}
                    onRead={knockFold() ? (card) => {
                      // Read, not dialled: the first "Approve & send" dials, approves and sends.
                      const step: Doorstep = {
                        node_id: card.node_id,
                        network: card.network,
                        endpoint: card.endpoint,
                        reach: card.reach,
                        admission_msat: card.prices.admission_msat,
                        message_msat: card.prices.message_msat,
                        issued_at: card.issued_at,
                        expires_at: card.expires_at,
                        link: card.link,
                        pending: true,
                        display_name: card.profile.display_name,
                      };
                      putDoorstep(step);
                      openDoorstep(step);
                    } : undefined}
                  />
                </Match>
                <Match when={t().kind === 'bound' ? localRoom((t() as { id: string }).id) : undefined}>
                  {(room) => (
                    <RoomThread
                      room={room()}
                      ownId={ownId()}
                      drafts={drafts}
                      name={boundName(room().id)}
                      nameOf={nameOf}
                      messages={threads.t[trackKey(t())] ?? []}
                      deliveries={deliveries}
                      earlier={roomPages[room().id]?.more === true}
                      loadingEarlier={roomPages[room().id]?.loading === true}
                      earlierFailed={roomPages[room().id]?.earlierFailed === true}
                      read={threadRead[trackKey(t())] ?? 'pending'}
                      error={threadError[trackKey(t())]}
                      onEarlier={() => loadRoomPage(room().id, roomPages[room().id]?.before ?? null)}
                      sends={roomSends[room().id] ?? []}
                      fresh={threads.fresh}
                    seenEntrances={seenEntrances}
                      info={(peer) => roomContacts().find((c) => c.id === peer)}
                      quote={(peer) => source.priceQuote(peer).catch(() => null)}
                      budgetSkip={roomBudgetSkip}
                      moneyBlocked={moneyBlocked()}
                      // A phone that cannot spend is refused on every leg: Send waits with the phone gate's words,
                      // not an approval this phone cannot give.
                      canSpend={roomCanSpend() && sendGate() === null}
                      spendGate={<Show when={sendGate()} fallback={<SpendBar spend={spend()} error={errors.spend ?? errors.spendPoll} now={now()} actions={actions} />}>
                        {(words) => <p class="hint" role="status" data-room-phone-gate>{words()}</p>}
                      </Show>}
                      now={now()}
                      send={(legs, plaintext, text) => roomSend(room(), legs, plaintext, text)}
                      onLeave={() => {
                        const left = trackKey({ kind: 'bound', id: room().id });
                        leaveRoom(room().id);
                        setTrack(null);
                        drafts.forget(left);
                      }}
                      onContext={openSettings}
                    />
                  )}
                </Match>
                <Match when={t().kind === 'porch'}>
                  <PorchPanel
                    source={source}
                    now={now()}
                    peers={peers()}
                    nodeReads={overview()?.capabilities?.some((c) => c === 'porch_quote_v1' || c === 'porch_read_v1') === true}
                    known={overview() !== null && (peersLoaded() || !!errors.peers)}
                    peersFailed={!!errors.peers}
                    moneyBlocked={moneyBlocked()}
                    spend={spend()}
                    spendGate={<SpendBar spend={spend()} error={errors.spend ?? errors.spendPoll} now={now()} actions={actions} />}
                    nameOf={nameOf}
                  />
                </Match>
                <Match when={t().kind === 'peer' || t().kind === 'room'}>
                  <Conversation
                    nodeRooms={nodeRooms()}
                    moneyBlocked={moneyBlocked()}
                    linkDown={!live()}
                    phoneLine={phoneLine(true)}
                    track={t()}
                    name={trackName(t())}
                    peer={t().kind === 'peer' ? peerById().get((t() as { id: string }).id) : undefined}
                    introduced={t().kind === 'peer' ? introduced[(t() as { id: string }).id] : undefined}
                    doorstep={t().kind === 'peer' ? doorstep[(t() as { id: string }).id] : undefined}
                    members={t().kind === 'room' ? members[(t() as { id: string }).id] ?? null : null}
                    messages={threads.t[trackKey(t())] ?? []}
                    artifacts={[...(artifacts[trackKey(t())] ?? []), ...foldMissed(missedCalls.records().filter(r => t().kind === 'peer' && `peer:${r.peer}` === trackKey(t())))]}
                    paidWaiting={heldHere(t(), paidWaitingOf(artifacts, hostPending())) ?? parkedWaiting(t())}
                    noChannel={wallet()?.channels.length === 0}
                    spendableSats={spendNow(wallet(), moneyBlocked() || !!errors.wallet, ownId())}
                    fresh={threads.fresh}
                    unreadFrom={(() => { const u = unreadFrom(); return u && u.key === trackKey(t()) ? u : null; })()}
                    seenEntrances={seenEntrances}
                    deliveries={deliveries}
                    paid={paid}
                    allowances={allowances}
                    ownId={ownId()}
                    homeNetwork={overview()?.network ?? null}
                    ownLightningKey={overview()?.lightning_node_pubkey ?? null}
                    nameOf={nameOf}
                    quote={quote()}
                    quoteError={quoteError()}
                    refreshPrice={() => void loadPrice(t())}
                    roomQuote={roomQuote()}
                    filePrice={filePrice()}
                    spend={spend()}
                    spendError={errors.spend ?? errors.spendPoll}
                    budget={budget()}
                    budgetError={errors.budget ?? errors.budgetPoll}
                    approvalError={approvalErrorFor(t())}
                    budgetStale={grantUnknown() || (budget() !== null && (!budgetConfirmed() || !!errors.budgetPoll))}
                    relationEnvelopeIdCapable={relationEnvelopeIdCapable()}
                    knockFold={knockFold()}
                    actions={actions}
                    now={now()}
                    error={threadError[trackKey(t())]}
                    read={threadRead[trackKey(t())] ?? 'pending'}
                    onReconnect={async () => { await reconnect(); await loadThread(t()); }}
                    prefill={prefill()}
                    onPrefillUsed={() => setPrefill(null)}
                    writeSeq={writeSeq()}
                    onContext={openSettings}
                  />
                </Match>
              </Switch>
            ); }}
          </Show>
        </section>
        </StreamNoteContext.Provider>
        </InPhone.Provider>
      </Show>

      <Show when={phoneShell()}>
        <Show when={phoneTab() === 'you'}>
          <section class="phone-page" data-phone-you inert={contextOpen()} aria-label={tr('uiYou')}>
            <PhoneYou link={phoneLine()} state={linkState()} id={ownId()} name={ownNames()[0] ?? null} approvals={approvalsWaiting()}
              sound={notifications ? notifications.permission() === 'granted' && !notifications.muted() : null} open={openPhoneSettings} onOpen={openPhoneTrack} />
          </section>
        </Show>
        <Show when={phoneTab() === 'calls'}>
          <section class="phone-page" data-phone-calls inert={contextOpen()} aria-label={tr('phoneCalls')}>
            <PhoneTitle title={tr('phoneCalls')} link={phoneLine()} />
            <For each={callPeers()}>{id => <button class="phone-more-row" onClick={() => openPhoneTrack({ kind: 'peer', id })}>
              <span class="name">{nameOf(id)}</span><span class="meta">{tr('phoneOpenChat')}</span>
            </button>}</For>
          </section>
        </Show>
        <PhoneTabs selected={phoneTab()} calls={callPeers().length > 0} onSelect={selectPhoneTab} behind={contextOpen() || phoneGuard.blocked()} />
      </Show>

      {/* Profile / settings: Body, Node, Wallet, Budget and display prefs. Always
          mounted so existing tests can open tabs; closed until the avatar is pressed. */}
      <div
        class="settings-scrim"
        classList={{ open: contextOpen() }}
        data-settings-open={contextOpen() ? 'true' : 'false'}
        onClick={() => setContextOpen(false)}
      />
      <PairingActivityProvider onActivity={active => { settingsBusy = active; }}>
      <aside
        ref={setSettingsEl}
        class="context settings-modal"
        classList={{ open: contextOpen() }}
        aria-label={tr('uiProfileAndSettings')}
        aria-hidden={contextOpen() ? 'false' : 'true'}
        aria-modal={contextOpen() ? true : undefined}
        role="dialog"
        data-settings
        data-swipe-approval={contextOpen() && ['budget', 'devices'].includes(tab())}
      >
        <Show when={!phoneShell()} fallback={
          <PhoneBar title={youTitle(tab())} route={youParent(tab()) ? 'settings-page' : 'settings'} onBack={() => { const up = youParent(tab()); if (up) setTab(up); else setContextOpen(false); }} />}>
        <div class="row settings-head">
          <Show when={tab() !== 'body'}><button type="button" class="link ios-back" data-ios-back="settings-page" onClick={() => setTab('body')}>{tr('uiBack')}</button></Show>
          <div class="tabs" role="tablist" style={{ flex: 1 }}>
            <button role="tab" aria-selected={tab() === 'general'} data-tab="general" onClick={() => { setTab('general'); setContextOpen(true); }}>{tr('uiGeneral')}</button>
            <button role="tab" aria-selected={tab() === 'body'} data-tab="body" onClick={() => { setTab('body'); setContextOpen(true); }}>{tr('uiBody')}</button>
            <button role="tab" aria-selected={tab() === 'node'} data-tab="node" onClick={() => { setTab('node'); setContextOpen(true); }}>{tr('uiNode')}</button>
            <button role="tab" aria-selected={tab() === 'devices'} data-tab="devices" onClick={() => { setTab('devices'); setContextOpen(true); }}>{tr('uiDevices')}</button>
            <button role="tab" aria-selected={tab() === 'wallet'} data-tab="wallet" onClick={() => { setTab('wallet'); setContextOpen(true); }}>{tr('uiWallet')}</button>
            <button role="tab" aria-selected={tab() === 'budget'} data-tab="budget" onClick={() => { setTab('budget'); setContextOpen(true); }}>{tr('uiBudget')}</button>
            <button role="tab" aria-selected={tab() === 'frontdoor'} data-tab="frontdoor" onClick={() => { setTab('frontdoor'); setContextOpen(true); }}>{tr('uiProfile')}</button>
            <button role="tab" aria-selected={tab() === 'help'} data-tab="help" onClick={() => { setTab('help'); setContextOpen(true); }}>{tr('helpTitle')}</button>
          </div>
          <button class="quiet context-toggle" data-settings-close data-ios-back="settings" onClick={() => setContextOpen(false)} aria-label={tr('uiCloseSettings')}>{tr('uiClose')}</button>
        </div>
        </Show>
        <Switch>
          {/* The weekly figure is this pairing's own: on a phone or iPad it is what that device could spend if lost. On a
              computer it is not the phone's, so no cap sentence shows there. */}
          <Match when={tab() === 'help'}><HelpPage onDevices={() => { setTab('devices'); setContextOpen(true); }} weeklyMsat={weeklyFigure()} localBox={props.remote !== true && !isMobilePlatform()} liveStoreBackup={isMacOS() ? props.liveStoreBackup ?? null : null} ownMac={ownMac()} /></Match>
          <Match when={tab() === 'language'}><LanguagePage /></Match>
          <Match when={tab() === 'look'}><LookPage /></Match>
          <Match when={tab() === 'privacy'}><div class="panel"><CallSettings own={ownStun()} /></div></Match>
          <Match when={tab() === 'sound'}>
            <Show when={notifications}>{n => <NotificationSettings notifications={n()} />}</Show>
            <DoNotRingSettings doNotRing={doNotRing} />
          </Match>
          <Match when={tab() === 'general'}>
            <SettingsDisplay own={ownStun()} />
            <Show when={notifications}>{n => <NotificationSettings notifications={n()} />}</Show>
            <DoNotRingSettings doNotRing={doNotRing} />
          </Match>
          <Match when={tab() === 'body'}>
            <Organism
              readiness={readinessLine(overview(), now())}
              sample={source.mode === 'sample'}
              now={now()}
              openedAt={openedAt()}
              link={link()}
              down={!!props.error || (overview() !== null && freshness(overview()!.read_at, now()).stale)}
              metabolism={nodeEnergy() ? nodeMetabolism(nodeEnergy()!.hour, nodeEnergy()!.day) : metabolism(threads.t, ownId(), now(), paid)}
              energyAt={energyAt()}
              energyReadAt={energyReadAt()}
              membrane={membrane()}
              nodeMembrane={caps().membrane}
              membraneReadAt={membraneReadAt()}
              prePaymentRefusals={caps().membrane ? prePaymentRefusals() : null}
              membraneError={errors.membrane}
              door={door()}
              doorError={errors.door}
              homeostasis={homeostasis(budget())}
              budgetReadAt={budgetReadAt()}
              nucleus={nucleus(props.ownId, overview())}
              nameOfTrack={moneyTrackKeyName}
              nameOf={moneyNameOf}
              onSetpoints={() => setTab('budget')}
              onPauseAll={() => void actions.pauseAll()}
              pauseLine={ownMac()}
              resumeBlocked={moneyBlocked()}
              onResume={() => void actions.resume()}
              ownMacOff={actions.ownMacOff?.() ?? null}
            />
          </Match>
          <Match when={tab() === 'node' && phoneShell()}>
            <BoxPage hostedBy={props.hostedBy ?? null} state={linkState()} stateText={pill().text} open={openPhoneSettings}
              devices={{ loadPaired: () => source.pairedDevices(), load: () => source.deviceKeys(), ownFingerprint: () => device()?.fingerprint ?? null, reread: deviceListSeq }}
              silent={{ lastSeen: props.lastSeen, retryAfterSecs: props.retryAfterSecs, onRetry: () => props.onReconnect?.() }} />
            {ownerDevicePart()}
          </Match>
          <Match when={tab() === 'change'}><div class="panel">{pairAnother()}</div></Match>
          <Match when={tab() === 'node' || tab() === 'technical'}>
            <Show when={phoneShell()}><TechnicalRows open={openPhoneSettings} /></Show>
            <NodePanel hub={hubHere(walletKnown() && !errors.wallet ? wallet() : null)} connection={<ConnectionCard remote={props.remote === true} link={link()} live={live()} locked={props.nodeLocked} answer={props.nodeAnswer ?? null}
              stun={stunSource()} lastCall={lastCall() && { connected: lastCall()!.connected, route: lastCall()!.route }} onCheck={props.onCheckNode} checking={props.checkingNode} />} deviceApprovals={phoneShell() ? undefined : ownerDevicePart()} ownMac={ownMac()} remoteOnly={props.remoteOnly} onForgetRemote={props.remote && !phoneShell() ? removeBox : undefined} pairAnother={phoneShell() ? undefined : pairAnother()} stuck={pill().stuck ? (props.boxStopped ? 'stopped' : props.remote ? 'remote' : 'local') : null} onQuit={() => source.appQuit()} boxEnd={props.boxEnd} onStartBox={startBox} overview={overview()} link={link()} peers={peers()} peersKnown={peersLoaded() && !errors.peers} now={now()} error={props.error ?? errors.overview ?? errors.peers} waiting={waiting.overview} onReconnect={async () => { await reconnect(); await loadOverview(); await loadPeers(); }} />
            <Show when={phoneShell() && props.remote}><RemoveBox onRemove={() => removeBox(true)} /></Show>
          </Match>
          <Match when={tab() === 'devices'}>
            {/* The host offers Add a device only to a remote node (add_device::supported checks remote mode). */}
            {/* The app for real bitcoin offers no second device: no phone can join such a box, and a second Mac is not proven here. */}
            <Show when={!mainnetBuild()}><AddDevice api={input => afterDeviceChange(source.addDevice(input))} mobile={isMobilePlatform()} local={props.remote !== true} /></Show>
            <DeviceApprovals device={actions.device()} remote={props.remote === true} mobile={isMobilePlatform()} showRegistered
              joinDevice={input => afterDeviceChange(source.joinDevice(input))}
              onRegister={async () => setDevice(await source.deviceKeyRegister())}
              onCancel={async () => setDevice(await source.deviceKeyCancel())} />
            <DeviceList loadPaired={() => source.pairedDevices()} load={() => source.deviceKeys()} ownFingerprint={() => device()?.fingerprint ?? null} kind={!isMobilePlatform() ? 'computer' : isIpad() ? 'tablet' : 'phone'} reread={deviceListSeq} />
          </Match>
          <Match when={tab() === 'wallet'}>
            <button type="button" class="primary soft" data-open-wallet-page onClick={() => openWallet()}>{tr('caOpenWallet')}</button>
            <WalletPanel ownId={ownId()} moneyBlocked={moneyBlocked()} wallet={wallet()} error={errors.wallet} waiting={waiting.wallet} onReconnect={async () => { await reconnect(); await loadWallet(); }} fund={props.fund?.(source, moneyBlocked, fundGate)} />
          </Match>
          <Match when={tab() === 'budget'}>
            <BudgetPanel
              budget={budget()}
              error={errors.budget ?? errors.budgetPoll}
              now={now()}
              nameOf={(id, room) => (room ? rooms().find((r) => r.id.toLowerCase() === id)?.name ?? tr('caRoom') : nameOf(id))}
              actions={actions}
              pauseLine={ownMac()}
              edit={budgetEdit()}
              onEditTaken={() => setBudgetEdit(null)}
            />
          </Match>
          <Match when={tab() === 'frontdoor'}>
            <FrontDoorEditor source={source} now={now()} />
          </Match>
        </Switch>
      </aside>
      </PairingActivityProvider>
      <span class="sr-only" role="status" aria-live="polite" data-send-live data-send-live-seq={sendLive().seq}>{sendLive().text}</span>
      <IncomingCallAlerts view={callView()} waiting={waitingCalls()} nameOf={callNameOf} quiet={ringtoneQuiet} />
      <OutgoingRingback view={callView()} />
      <CallCues view={callView()} />
      <div class="waiting-calls" data-waiting-calls>
        {/* A cap on waiting cards: the rest wait behind one line, and take their place as cards go. */}
        <For each={waitingCalls().slice(0, showAllWaiting() ? undefined : WAITING_CARDS_SHOWN).map(v => `${v.peer}:${v.callId}`)}>{key => {
          onCleanup(() => waitingPanels.delete(key));
          const view = () => waitingCalls().find(v => `${v.peer}:${v.callId}` === key)!;
          return <CallPanel waiting answerBlocked={!['idle', 'ended'].includes(callView().phase) || meetingOn() || callView().pendingCount > 0 || callView().unknownCount > 0 || (!!callView().close && callView().close!.status !== 'closed')} view={view()} payment={null} approval={null} approvalOpen={false}
            spendingReady={roomCanSpend()} spendBlock={roomSpendBlock()} approveSpending={() => openCallApproval(key)}
            panelRef={el => { waitingPanels.set(key, el); }} shownCeiling={shownCeiling}
            blocked={moneyBlocked()} streams={{ local: null, remote: null }} nameOf={nameOf} quote={actions.callQuote}
            answerGate={answerGate(view().peer)} quietWhy={view().phase === 'incoming' ? quietWhy(view().peer, view().callId) : null}
            accept={(shown) => { if (moneyBlocked() || roomSpendBlock() === 'paused' || answerGate(view().peer)) return; void calls.acceptWaiting(key, shown); }} decline={(shown) => void calls.declineWaiting(key, shown)} ignore={() => calls.ignoreWaiting(key)} dismiss={() => calls.dismissWaiting(key)}
            hangup={() => {}} mute={() => {}} camera={() => {}} closeAgain={() => {}} endStuck={() => {}} callAgain={() => {}} />;
        }}</For>
        <Show when={!showAllWaiting() && waitingCalls().length > WAITING_CARDS_SHOWN}>
          <p class="hint" role="status" data-waiting-more>
            {tr(waitingCalls().length - WAITING_CARDS_SHOWN === 1 ? 'waitingMore' : 'waitingMorePlural', waitingCalls().length - WAITING_CARDS_SHOWN)}{' '}
            <button type="button" class="link" onClick={() => setShowAllWaiting(true)}>{tr('waitingShowAll')}</button>
          </p>
        </Show>
      </div>
      <CallPanel
        panelRef={el => { callPanel = el; }}
        shownCeiling={shownCeiling}
        quietRing={() => { const v = callView(); if (v.phase === 'incoming' && v.callId && v.peer) setQuietRing(`${v.peer}:${v.callId}`); }}
        ringQuiet={(() => { const v = callView(); return !!v.callId && !!v.peer && ringQuiet(`${v.peer}:${v.callId}`); })()}
        quietWhy={callView().phase === 'incoming' && !callView().outgoing ? quietWhy(callView().peer, callView().callId) : null}
        doNotRingHour={() => doNotRing.set('hour')}
        spendingReady={roomCanSpend()} spendBlock={roomSpendBlock()} approveSpending={openCallApproval}
        boxBudget={budget()?.box_budget ?? null}
        openCallSettings={() => { setTab(phoneShell() ? 'privacy' : 'general'); setContextOpen(true); }}
        approvalOpen={callApproval()}
        approval={<Show when={callApproval()}>
          <div data-call-approval>
            {/* A box on this Mac that cannot approve: its own card says why and what to do; nothing here asks it again. */}
            <Show when={!actions.ownMacOff?.()}>
            <strong>{tr(canStillAnswer() || answerCallEnded() ? 'caApproveSpendingBeforeAnswering' : 'caApproveSpendingBeforeCalling')}</strong>
            {/* One reason: a placed call that waits on the weekly budget or its contact's budget says that alone. */}
            <Show when={canStillAnswer() || answerCallEnded() || !(weeklyNeeded() || callRenew() || (callApprovalPeer() && callApprovalMost() !== null))}>
              <p class="hint">{tr(answerCallEnded() ? 'caApproveAfterEndedCall' : 'caSpendingNeedsApprovalAfterApprovalPressCallOrAccept')}</p>
            </Show>
            {/* One approval sized for the call, with its true most: the contact's own budget cannot hold it. */}
            <Show when={callApprovalPeer() && callApprovalMost() !== null ? callApprovalMost() : null}>
              {(most) => <p class="hint" data-call-approval-most={most()}>{tr('callApproveOnce', peerPlainName(callApprovalPeer()!), fmtAmount(most(), 'up'))} <TestMoneyMark /></p>}
            </Show>
            </Show>
            <Show when={callApprovalPeer() && spend()?.state === 'pending' && spend()?.pending && !callBudgetPending()}>
              <p class="hint" data-call-pending-budget-hint>{tr('caPendingRequestMayNotCoverCall')}</p>
            </Show>
            {/* On a Mac's own box with no weekly budget yet the call is paid from one: its card, not a console request. */}
            <Show when={weeklyNeeded() || callRenew() ? weeklyCard(actions) : null} fallback={<>
            <SpendBar spend={spend()} error={errors.spend ?? errors.spendPoll} now={now()} actions={{ ...actions, moneyBlocked: callApprovalBlocked, approve: approveCallSpending }} requestBudgetMsat={callBudgetMsat()} stays={tr(answerCallEnded() ? 'caApproveAfterEndedCall' : 'caNothingIsPaidUntilYouPressCallOrAccept')} />
            <Show when={!actions.ownMacOff?.() && !spend()?.pending && spend()?.state !== 'pending' && spend()?.state !== 'unavailable'}>
              <Show when={callBudgetSats() !== null}>
                <label>{tr('caBudgetToRequestSats')}
                  <input type="number" min="1" max="100000" step="1" data-call-budget-sats value={callBudgetSats() ?? ''} disabled={callApproving()} onInput={e => setCallBudgetSats(e.currentTarget.value)} />
                </label>
                <p class="hint">{tr('caLargerBudgetNeedsOwner')}</p>
              </Show>
              <button type="button" class="soft" data-call-approve data-call-budget-request={callBudgetSats() !== null ? '' : undefined} disabled={callApprovalBlocked()} onClick={() => void approveCallSpending()}>{tr(callBudgetSats() !== null ? 'caAskBiggerBudget' : 'uiApproveSpending')}</button>
            </Show>
            </>}>
              {(w) => <div data-call-weekly>
                <p class="hint" data-call-weekly-line>{callRenew() ? tr('callWeeklyRenewHere', fmtAmount(callRenew()!.allowsMsat, 'down'), fmtAmount(callRenew()!.mostMsat, 'up')) : tr('weeklyFirstCall')}</p>
                <WeeklyBudgetCard offer={w().offer} actions={w().actions} now={now()} />
              </div>}
            </Show>
            <button type="button" class="soft" onClick={() => closeCallApproval()}>{tr('uiClose')}</button>
          </div>
        </Show>}
        payment={<Show when={callView().callId} keyed>{(callId) =>
          <InCallPay
            callId={callId} view={callView()} nameOf={nameOf} reconciliation={lastReconciliation()}
            lightningId={peerById().get(callView().peer?.toLowerCase() ?? '')?.ln_pubkey ?? null}
            blocked={moneyBlocked() || grantUnknown() || (budget() !== null && (!budgetConfirmed() || !!errors.budgetPoll)) || !!budget()?.paused}
            pending={callView().pendingCount > 0 || (budget()?.unsettled_msat ?? 0) > 0 || queue.blocked() !== null}
            spend={spend()} spendError={errors.spend ?? errors.spendPoll} now={now()} actions={actions}
            entry={!routedCalls}
          />
        }</Show>}
        blocked={moneyBlocked()}
        routed={routedCalls}
        seal={callSeal()}
        words={callWords()}
        view={callView()}
        streams={callStreams()}
        videoCanvas={routedVideo ? callVideoCanvas() : null}
        videoStatus={routedVideo ? callVideoStatus() : null}
        nameOf={nameOf}
        quote={actions.callQuote} reach={reach}
        answerGate={answerGate(callView().peer)}
        accept={(shown) => { if (moneyBlocked() || roomSpendBlock() === 'paused' || answerGate(callView().peer)) return; void calls.accept(shown); }}
        decline={(shown) => void calls.decline(shown)}
        ignore={() => calls.ignore()}
        refuse={() => void calls.refuse()}
        freeReply={callView().phase === 'incoming' && !!callView().peer && freeReplies(overview()?.capabilities, peerById().get(callView().peer!.toLowerCase()))}
        hangup={() => void calls.hangup()}
        mute={() => calls.toggleMute()}
        camera={() => void calls.toggleCamera()}
        dismiss={() => { closeCallApproval(); calls.dismiss(); }}
        closeAgain={() => void calls.closeAgain()}
        endStuck={() => void calls.endStuck()}
        callAgain={(peer, media, quote) => { if (callGate() === null) ringCall(peer, media, quote); }}
        ringShort={(peer, quote) => ringRefusal(peer, quote)}
        writeInstead={(peer) => { closeCallApproval(); calls.dismiss(); setWalletTab(null); setContextOpen(false); if (phoneShell()) setPhoneTab('chats'); openPeerKeepingDraft(track(), peer, setTrack); setWriteSeq((n) => n + 1); queueMicrotask(() => document.querySelector<HTMLTextAreaElement>('[data-message-draft]:not(:disabled)')?.focus()); }}
        callGate={callGate()}
        confirmMinutes={() => { if (!moneyBlocked()) void calls.confirmMinutes(); }}
        // Only where the box can make a call longer (`call_hold_renew_v1`): elsewhere there is no button that cannot work.
        goOnMinutes={holdRenewal(overview()?.capabilities) ? () => { if (!moneyBlocked()) void calls.goOnMinutes(); } : undefined}
      />
      <Show when={quitGuard.asking()}>
        {(name) => <QuitConfirm name={name()} keepRunning={keepRunning} others={missedOnHide(callView(), waitingCalls(), meetingOn()).length} onStay={() => quitGuard.stay()} onClose={() => quitGuard.quit()} />}
      </Show>
      <Show when={!routedCalls}>
      <MeetingPanel
        view={meetingView()}
        streams={meetingStreams()}
        plan={meetingPlan()}
        contacts={peers().map((p) => ({ id: p.node_id.toLowerCase(), name: peerName(p, p.node_id), meetings: p.meetings === true, connected: p.connected }))}
        nodeMeets={nodeMeets()}
        ownId={ownId()}
        blocked={moneyBlocked()}
        nameOf={nameOf}
        quote={actions.callQuote}
        setPlan={setMeetingPlan}
        invite={(ids, media, quotes) => { setMeetingPlan(null); void meetings.invite(ids, media, quotes); }}
        join={(quotes) => void meetings.join(quotes)}
        decline={(quotes) => void meetings.decline(quotes)}
        leave={() => void meetings.leave()}
        mute={() => meetings.toggleMute()}
        camera={() => void meetings.toggleCamera()}
        dismiss={() => meetings.dismiss()}
      />
      </Show>
      <Show when={roomPlan() && props.active}>
        <NewRoomPanel contacts={roomContacts()} contactsPending={!peersLoaded()} contactsError={!!errors.peers} nodeRooms={nodeRooms()} onCreate={(picks) => void createRoom(picks)} onCancel={() => setRoomPlan(false)} />
      </Show>
      <Show when={props.active}>
        <StarterAutoRequest
          nodeId={ownId()}
          network={starterReadFor(ownId(), overview()).network}
          capabilities={starterReadFor(ownId(), overview()).capabilities}
          channels={starterChannels(walletKnown() && !errors.wallet ? wallet() : null)}
          api={{ current: () => source.starterCurrent(ownId()), request: id => source.starterRequest(ownId(), id) }}
        />
      </Show>
      <Show when={props.active && walletTab()}>
        {(tab) => (
          <PairingActivityProvider onActivity={active => { walletBusy = active; }}>
          <WalletPage
            homeNetwork={overview()?.network ?? null}
            ownLightningKey={overview()?.lightning_node_pubkey ?? null}
            tab={tab()}
            onTab={setWalletTab}
            onClose={closeWallet}
            fundGate={fundGate()}
            embedded={phoneShell()}
            phoneLine={phoneLine()}
            seenAt={walletSeenAt()}
            wallet={wallet()}
            starter={{ nodeId: ownId(), ...starterReadFor(ownId(), overview()),
              api: { current: () => source.starterCurrent(ownId()), request: id => source.starterRequest(ownId(), id) } }}
            pendingResult={<Reconcile actions={actions} hasPending={(budget()?.unsettled_msat ?? 0) > 0 || queue.blocked() !== null} />}
            walletError={errors.wallet}
            walletWaiting={waiting.wallet}
            moneyBlocked={moneyBlocked()}
            paymentHold={queue.blocked() ? tr('payHoldUnknown') : null}
            paymentOpen={!!queue.blocked() || (budget()?.unsettled_msat ?? 0) > 0}
            spendHeld={!!queue.blocked()}
            spend={spend()}
            budget={budget()}
            spendGate={<SpendBar spend={spend()} error={errors.spend ?? errors.spendPoll} now={now()} actions={actions} />}
            now={now()}
            ownId={ownId()}
            histories={[...peers().map((p) => p.node_id.toLowerCase()), ...rooms().map((r) => r.id.toLowerCase())]}
            historiesPending={!peersLoaded() && !errors.peers}
            historiesIncomplete={!!errors.peers}
            threadMessages={Object.values(threads.t).flat()}
            nameOf={(id) => rooms().find((r) => r.id.toLowerCase() === id.toLowerCase())?.name ?? channelName(id)}
            actions={walletActions}
            reads={{ fundingAddress: () => source.fundingAddress(), invoiceStatus: (b) => source.invoiceStatus(b), messages: (id) => source.messages(id) }}
            onRefresh={() => void loadWallet()}
            onReconnect={async () => { await reconnect(); await loadWallet(); }}
            custody={overview()?.custody_mode}
            reportedCustody={overview()?.reported_custody_mode}
          />
          </PairingActivityProvider>
        )}
      </Show>
    </div>
  );
}

/** Standard base64 of a file's bytes, for the host's `file_send`. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** The node's own STUN responder, as `/status` reports it. */
type OwnStun = { port: number; url: string | null };

/**
 * The owner's STUN server for calls. With none, calls use
 * host candidates only and connect on the same network. A STUN server learns
 * your public address each time you place or accept a call. When the node
 * reports its own responder or a configured server, calls use that by default.
 */
function CallSettings(props: { own: OwnStun | null }) {
  const [draft, setDraft] = createSignal(stunPref());
  const [error, setError] = createSignal<string | null>(null);
  const ownUrl = () => {
    const url = props.own?.url ?? '';
    return stunServer(url).length ? url : null;
  };
  const save = () => {
    const v = draft().trim();
    if (v && stunServer(v).length === 0) {
      setError(tr('extraUseStunHostOrStunHostPortTURN'));
      return;
    }
    setError(null);
    // Saving an empty field returns to the node's reported default.
    setStunPref(v);
  };
  /** What calls actually use, with the status source kept for honest labels. */
  const using = () => effectiveStun();
  return (
    <section data-call-settings>
      <h3>{tr('extraCalls')}</h3>
      <p class="hint" data-stun-note data-stun-using={using() ? effectiveStunSource() === 'own' ? 'own' : stunPref() ? 'other' : 'configured' : stunOff() ? 'off' : 'none'}>
        {using()
          ? effectiveStunSource() === 'own'
            ? tr('extraCallsAskYourOwnNodeForYourPublic', using(), stunPref() ? '' : tr('extraThisIsTheDefault'))
            : chosenStunLabel()
          : stunOff()
            ? tr('extraSTUNIsTurnedOffCallsContactNoThird')
            : tr('extraNoSTUNServerCallsContactNoThirdParty')}
      </p>
      {/* With a helper, nothing more can be done for strict networks yet; without one, choosing one is the way. */}
      <p class="hint" data-call-relay-limit>{using() ? tr('extraThereIsNoRelayYetSomeNetworksStrict') : tr('extraCallHelperGetsThroughMostNetworks')}</p>
      <Show when={ownUrl() && using() !== ownUrl()}>
        <div class="row">
          <button type="button" class="soft" data-stun-own onClick={() => { setDraft(ownUrl()!); setError(null); }}>
            {tr('extraUseMyNode')}{ownUrl()})
          </button>
        </div>
        <Show when={draft().trim() === ownUrl()}>
          <p class="hint" data-stun-own-confirm>{tr('extraPressSaveToUseYourNodeItThen')}</p>
        </Show>
      </Show>
      <Show when={props.own && !ownUrl()}>
        <p class="hint" data-stun-own-hint>
          {tr('extraYourNodeAnswersSTUNOnUDPPortBut', props.own!.port, props.own!.port)}
        </p>
      </Show>
      <div class="row">
        <input data-stun-input placeholder="stun:host:3478" value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} aria-label={tr('extraSTUNServerForCallsOptional')} />
        <button type="button" class="soft" data-stun-save onClick={save}>{tr('extraSave')}</button>
        <Show when={using()}>
          <button type="button" class="soft" data-stun-clear onClick={() => { setDraft(''); setStunOff(); setError(null); }}>{tr('extraTurnOff')}</button>
        </Show>
      </div>
      <Show when={error()}>
        <p class="hint" role="alert" data-stun-error>{error()}</p>
      </Show>
    </section>
  );
}

function SettingsDisplay(props: { own: OwnStun | null }) {
  const themes: { id: ThemePref; label: string }[] = [
    { id: 'system', get label() { return tr('uiSystem'); } },
    { id: 'light', get label() { return tr('uiLight'); } },
    { id: 'dark', get label() { return tr('uiDark'); } },
  ];
  const denoms: { id: Denom; label: string }[] = [
    { id: 'sats', get label() { return tr('uiSats'); } },
    { id: 'btc', get label() { return tr('uiBTC'); } },
  ];
  return (
    <div class="panel settings-display" data-panel="display">
      <h2>{tr('uiDisplay')}</h2>
      <h3>{tr('uiTheme')}</h3>
      <div class="modes soft" role="radiogroup" aria-label={tr('uiTheme')} data-theme-toggle>
        <For each={themes}>
          {(t) => (
            <button
              type="button"
              role="radio"
              aria-checked={themePref() === t.id}
              data-theme-option={t.id}
              onClick={() => setThemePref(t.id)}
            >
              {t.label}
            </button>
          )}
        </For>
      </div>
      <h3>{tr('language')}</h3>
      <select data-language-pref aria-label={tr('language')} value={languagePref()} onChange={e => setLanguagePref(e.currentTarget.value as LanguagePref)}>
        <option value="system">{tr('uiSystem')}</option>
        <option value="da">Dansk</option>
        <option value="en">English</option>
      </select>
      <h3>{tr('uiAmounts')}</h3>
      <div class="modes soft" role="radiogroup" aria-label={tr('uiDenomination')} data-denom-toggle>
        <For each={denoms}>
          {(d) => (
            <button
              type="button"
              role="radio"
              aria-checked={denom() === d.id}
              data-denom-option={d.id}
              onClick={() => setDenom(d.id)}
            >
              {d.label}
            </button>
          )}
        </For>
      </div>
      <p class="hint">{tr('uiBalancesAndCostsUseThisUnitEverywhereYour')}</p>
      <CallSettings own={props.own} />
    </div>
  );
}

// ---- rail -----------------------------------------------------------------

function Rail(props: {
  callView: CallView;
  onReturnToCall: () => void;
  pill: ReturnType<typeof nodePill>;
  active: boolean;
  sample: boolean;
  peers: Peer[];
  peersPending?: boolean;
  /** The main pane is already saying the contacts could not be read. */
  peersErrorInMain?: boolean;
  /** The node has answered, so what it does not offer is known. */
  nodeKnown?: boolean;
  peersError?: string;
  onReconnect?: () => Promise<void>;
  rooms: Room[];
  /** Our node checks room bindings: bound rooms and "New room" replace the coming-soon line. */
  nodeRooms: boolean;
  boundRooms: LocalRoom[];
  boundName: (id: string) => string;
  onNewRoom: () => void;
  /** First contacts admitted by payment this session. Not contacts, and not added. */
  knocks: string[];
  nameOf: (id: string) => string;
  unread: Unread;
  openKey: string | null;
  ownId: string | null;
  onOpen: (t: TrackRef) => void;
  /** The status pill opens Settings → Node. */
  onNode?: () => void;
  onProfile: () => void;
  onWallet: () => void;
  /** The Wallet page headline's spendable sats, or null: never the node's legacy total. */
  spendableSats: SpendNow;
  /** A contact row's newest text line and its time (text only, never an amount). */
  lastOf?: (key: string) => { text: string; at: number } | null | undefined;
  /** Owner approvals this device may give, waiting now (0 hides the badge and the menu entry). */
  approvalsWaiting?: number;
  onApprovals?: () => void;
  /** Under the full-screen Wallet: out of reach. */
  behind: boolean;
}) {
  // The avatar menu: Wallet, or Profile and settings.
  const [menuOpen, setMenuOpen] = createSignal(false);
  let avatar: HTMLButtonElement | undefined;
  // Focus goes back to the avatar first, so closing what opens returns there.
  const choose = (open: () => void) => {
    setMenuOpen(false);
    avatar?.focus();
    open();
  };
  createEffect(() => {
    if (!menuOpen()) return;
    // Escape closes and puts focus back on You; opening moves focus to the first item.
    queueMicrotask(() => document.querySelector<HTMLElement>('[data-avatar-menu] [role="menuitem"]')?.focus());
    onCleanup(onEscape(() => { setMenuOpen(false); avatar?.focus(); }));
  });
  // Advanced starts folded; it unfolds (and stays as the owner leaves it) when what is open lives there.
  let advanced: HTMLDetailsElement | undefined;
  createEffect(() => {
    const key = props.openKey ?? '';
    if (advanced && (key === 'ai' || key === 'porch' || key.startsWith('assistant:'))) advanced.open = true;
  });
  // Today: the time; earlier: the day, as other messengers' chat lists do.
  const when = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? clock(at) : day(at));
  // The starter hub (by its configured id) with no name of the owner's: named in the owner's language, not by its label.
  const hubRow = (p: Peer) => isStarterHub(p) && !petnameOf(p.node_id);
  const item = (t: TrackRef, name: string | (() => string), meta?: JSX.Element, sub?: () => string | null, row?: boolean, avatar?: () => string, mark?: () => string | null) => {
    const key = trackKey(t);
    const shown = () => (typeof name === 'function' ? name() : name);
    const last = () => (row ? props.lastOf?.(key) ?? null : null);
    return (
      <button
        class="track-link"
        classList={{ 'track-row': !!row }}
        data-track={key}
        aria-current={props.openKey === key}
        disabled={!props.active}
        onClick={() => props.onOpen(t)}
      >
        <Show when={row}><span class="track-avatar" aria-hidden="true" data-track-avatar>{initials(avatar ? avatar() : shown())}</span></Show>
        <span class="track-text">
          {/* The mark on a self-chosen name is its own element, before the name and outside the name's
              ellipsis, so a narrow list or a long name can never cut it off. */}
          <Show when={mark?.()}>{(m) => <span class="track-self-mark" data-track-self-mark>{m()}</span>}</Show>
          <span class="name">{shown()}<Show when={sub?.()}>{(s) => <span class="track-claimed" data-track-claimed>{s()}</span>}</Show></span>
          <Show when={t.kind === 'peer' && isPersonMuted(t.id)}><span class="track-muted hint" data-track-muted>{tr('caMutedPerson')}</span></Show>
          <Show when={last()}>{(l) => <span class="track-last" data-track-last>
            <span class="track-last-text">{l().text}</span>
            <time class="track-last-time" data-track-last-time>{when(l().at)}</time>
          </span>}</Show>
        </span>
        <Show when={(props.unread[key] ?? 0) > 0} fallback={meta}>
          <span class="badge" aria-label={tr('uiNew', props.unread[key])}>{props.unread[key]}</span>
        </Show>
      </button>
    );
  };

  return (
    <nav class="rail" classList={{ 'rail-setup': !props.active }} aria-label={tr('uiTracks')} inert={props.behind}>
      <div class="mark" role="img" aria-label={tr('uiBrandName')} data-brand-mark>
        <img src={brandMark} alt="" width="32" height="32" />
      </div>
      <OnCallPill view={props.callView} onReturn={props.onReturnToCall} />
      <button class="node-pill" title={tr('uiOpenNodeSettings', props.pill.text)} aria-haspopup="dialog" data-pill={props.pill.tone} onClick={() => (props.onNode ?? props.onProfile)()} disabled={!props.active}>
        <span class={`dot ${props.pill.tone}`} classList={{ live: props.pill.live }} />
        <span class="what">{props.pill.text}</span>
        <Show when={props.active}>
          {/* Contact counts are in node settings; they are not node-readiness steps. */}
          {/* Says "this opens something" without adding words to the status. */}
          <svg class="pill-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </Show>
      </button>

      <div class="track-group">
        <h2>{tr('uiContacts')}</h2>
        <Show when={props.active} fallback={<p class="track-empty">{tr('uiAvailableAfterSetup')}</p>}>
          <Show when={props.peersError && !props.peersErrorInMain}>
            <SoftError message={props.peersError!} summary={tr('caCouldNotLoadContacts')} onReconnect={props.onReconnect} />
          </Show>
          <For each={props.peers} fallback={
            <Show when={!props.peersPending && !props.peersError} fallback={
              <Show when={props.peersPending && !props.peersError}><DelayedSkeletonRows /></Show>
            }><p class="track-empty">{tr('uiNoContactsYet')}</p></Show>
          }>
            {(p) =>
              item({ kind: 'peer', id: p.node_id.toLowerCase() }, () => { if (hubRow(p)) return tr('contactStarterHub'); const self = shownSelfName(p.node_id, p.label); return self ? tr('contactSelfQuoted', self) : peerName(p, p.node_id); }, <span class={`dot ${p.connected ? 'ok' : ''}`} title={p.connected ? tr('uiConnected') : tr('uiOffline')} />,
                // The self-chosen name is the title now (quoted, marked); a hidden one says why here.
                () => !hubRow(p) && !petnameOf(p.node_id) && selfNameClash(p.node_id, p.label) ? tr('contactSelfNameHidden') : null, true, () => hubRow(p) ? tr('contactStarterHub') : peerAvatarName(p, p.node_id),
                () => (!hubRow(p) && shownSelfName(p.node_id, p.label) ? tr('contactSelfMark') : null))
            }
          </For>
          {/* Here, not under Advanced, so it stays reachable when a build leaves Advanced out. */}
          <button
            class="track-link"
            data-track="add"
            aria-current={props.openKey === 'new' || props.openKey === 'discover'}
            onClick={() => props.onOpen({ kind: 'new' })}
          >
            <span class="name">+ {tr('railAddFromCard')}</span>
          </button>
        </Show>
      </div>

      <div class="track-group" data-rooms-soon={props.active && props.nodeRooms ? undefined : ''}>
        <h2>{tr('uiRooms')}</h2>
        <Show
          when={props.active && props.nodeRooms}
          fallback={
            <p class="track-empty" data-rooms-coming-soon>
              {!props.active ? tr('uiRoomAvailabilityIsCheckedAfterSetup') : props.nodeKnown === false ? tr('caRoomsAfterBoxAnswers') : tr('uiThisNodeDoesNotSupportRoomsYet')}
            </p>
          }
        >
          <For each={props.boundRooms}>
            {(r) => item({ kind: 'bound', id: r.id }, () => props.boundName(r.id), <span class="meta">{r.roster.length}</span>)}
          </For>
          <button class="track-link new-track" data-room-new onClick={() => props.onNewRoom()}>
            {tr('uiNewRoom')}
          </button>
        </Show>
        <Show when={showLegacyRoomsUi && props.active && props.rooms.length > 0}>
          <For each={props.rooms}>
            {(r) => item({ kind: 'room', id: r.id.toLowerCase() }, r.name)}
          </For>
        </Show>
      </div>

      <Show when={props.active && props.knocks.length > 0}>
        <div class="track-group" data-door-group>
          <h2>{tr('uiAtYourDoor')}</h2>
          <For each={props.knocks}>
            {(id) => (
              <div class="door-row" data-door-row={id}>
                <button
                  class="track-link knock"
                  data-door-track={`peer:${id}`}
                  aria-current={props.openKey === `peer:${id}`}
                  title={tr('uiPaidYourDoorPriceNotAContact')}
                  onClick={() => props.onOpen({ kind: 'peer', id })}
                >
                  <span class="name" title={id} data-door-track-name>{strangerName(id)}</span>
                  <Show when={(props.unread[`peer:${id}`] ?? 0) > 0} fallback={<span class="meta">{tr('uiPaid')}</span>}>
                    <span class="badge">{props.unread[`peer:${id}`]}</span>
                  </Show>
                </button>
                <DoorAddContact id={id} />
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Helpers and public pages are for later: folded away so the first view is people and rooms.
          A build with VITE_RAIL_ADVANCED=off (beta) leaves the fold out. */}
      <Show when={import.meta.env.VITE_RAIL_ADVANCED !== 'off' && import.meta.env.VITE_RAIL_ADVANCED !== '0'}>
      <details class="track-group rail-advanced" data-rail-advanced ref={advanced}>
        <summary>{tr('railAdvanced')}</summary>
        <div class="track-group" data-assistants>
          <h2>{tr('railHelpers')}</h2>
          <Show when={props.active}>
            <For each={Object.entries(ASSISTANTS) as [AssistantId, typeof ASSISTANTS[AssistantId]][]}>
              {([id, assistant]) => item({ kind: 'assistant', id }, assistant.name, <span class="meta">{tr('railViewOnly')}</span>)}
            </For>
          </Show>
          <Show when={props.active}>{item({ kind: 'ai' }, () => tr('railAskYourBox'), <span class="meta">{tr('railOnYourBox')}</span>)}</Show>
        </div>

        <div class="track-group">
          <h2>{tr('railExplore')}</h2>
          <Show when={props.active}>
            <button
              class="track-link"
              data-track="porch"
              aria-current={props.openKey === 'porch'}
              onClick={() => props.onOpen({ kind: 'porch' })}
            >
              <span class="name">{tr('railPublicPages')}</span>
              <span class="meta">{tr('railMayCost')}</span>
            </button>
          </Show>
        </div>
      </details>
      </Show>

      <div class="rail-foot">
        <Show when={props.active}>
          <button class="track-link new-track" data-track="new" aria-label={tr('uiNew58')} aria-current={props.openKey === 'new'} onClick={() => props.onOpen({ kind: 'new' })}>
            {tr('uiNew59')}
          </button>
        </Show>
        <Show when={props.sample}>
          <span class="mode-tag" data-sample>{tr('uiSampleDataNoNode')}</span>
        </Show>
        <div class="avatar-menu-wrap">
          <Show when={menuOpen()}>
            <div class="avatar-scrim" onClick={() => setMenuOpen(false)} />
            <div class="avatar-menu" role="menu" aria-label={tr('uiYou')} data-avatar-menu>
              <button type="button" role="menuitem" class="avatar-menu-item wallet" data-open-wallet onClick={() => choose(props.onWallet)}>
                <span class="name">{tr('uiWallet')}</span>
                <Show when={typeof props.spendableSats === 'number'}>
                  <TestMoneyMark />
                  <span class="meta sats" data-avatar-balance>{fmtAmount((props.spendableSats as number) * 1000, 'down', true)}</span>
                </Show>
                <Show when={props.spendableSats === 'connecting'}><span class="meta" data-avatar-connecting>{tr('walletConnectingShort')}</span></Show>
              </button>
              <Show when={(props.approvalsWaiting ?? 0) > 0 && props.onApprovals}>
                <button type="button" role="menuitem" class="avatar-menu-item" data-open-approvals onClick={() => choose(props.onApprovals!)}>
                  <span class="name">{tr('uiApprovalsWaiting')}</span>
                  <span class="meta" data-approvals-count>{props.approvalsWaiting}</span>
                </button>
              </Show>
              <button type="button" role="menuitem" class="avatar-menu-item" data-open-settings onClick={() => choose(props.onProfile)}>
                <span class="name">{tr('uiProfileAndSettings')}</span>
              </button>
            </div>
          </Show>
          <button
            ref={avatar}
            type="button"
            class="profile-avatar"
            data-profile
            disabled={!props.active}
            aria-label={tr('uiYouWalletProfileAndSettings')}
            aria-haspopup="menu"
            aria-expanded={menuOpen()}
            title={tr('uiWalletProfileAndSettings')}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span class="avatar-mark" aria-hidden="true">BS</span>
            <span class="avatar-label">{tr('uiYou')}</span>
            <Show when={(props.approvalsWaiting ?? 0) > 0}>
              <span class="approvals-badge" data-approvals-badge aria-label={tr('uiApprovalWaiting', props.approvalsWaiting ?? 0, props.approvalsWaiting === 1 ? '' : tr('pluralApprovalSuffix'))}>{props.approvalsWaiting}</span>
            </Show>
          </button>
        </div>
      </div>
    </nav>
  );
}

// ---- tracks ---------------------------------------------------------------

const LAST_TRACK_KEY = 'bitsov.lastTrack';

/** The last opened person or room on this node, kept on this device only. */
function readLastTrack(node: string): TrackRef | null {
  if (!node) return null;
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LAST_TRACK_KEY) ?? 'null');
    if (!v || typeof v !== 'object') return null;
    const { node: savedFor, kind, id } = v as { node?: unknown; kind?: unknown; id?: unknown };
    if (typeof savedFor !== 'string' || savedFor.toLowerCase() !== node.toLowerCase()) return null;
    if ((kind === 'peer' || kind === 'bound') && typeof id === 'string' && id) return { kind, id: kind === 'peer' ? id.toLowerCase() : id };
  } catch { /* private mode or a damaged value */ }
  return null;
}

function writeLastTrack(node: string, t: TrackRef & { id: string }) {
  try { localStorage.setItem(LAST_TRACK_KEY, JSON.stringify({ node, kind: t.kind, id: t.id })); } catch { /* private mode */ }
}

function TrackHead(props: {
  title: string;
  /** Whose chat: the avatar's colour follows the key. */
  person?: string;
  sub?: JSX.Element;
  extra?: JSX.Element;
  onContext: () => void;
  onContact?: () => void;
  verified?: boolean;
  keyChanged?: boolean;
  /** The title names a step just opened: focus lands on it, so a screen reader says where they are. */
  step?: boolean;
  /** Where a chat puts its rate, status and refresh: right after the name, which truncates first. */
  metaRef?: (el: HTMLElement) => void;
  /** The title as a screen reader says it, where it is written in short. */
  spoken?: string;
  /** A phone's second line: only what is wrong with the box. */
  line?: JSX.Element;
}) {
  const phone = useContext(InPhone);
  const spoken = () => props.spoken ?? props.title;
  return (
    <header class="track-head">
      <Show
        when={props.onContact}
        fallback={<h1 data-meet-title={props.step ? '' : undefined} tabindex={props.step ? -1 : undefined}>{props.title}</h1>}
      >
        <span class="head-avatar" style={{ '--hue': avatarHue(props.person ?? '') }} aria-hidden="true">{initials(props.title.split(' · ')[0].replace(/^~|[“”]/g, ''))}</span>
        <button
          type="button"
          class="track-title-btn"
          data-contact-open
          onClick={() => props.onContact?.()}
          aria-label={props.keyChanged
            ? `${tr('uiContact', spoken())}, ${tr('uiKeyChanged')}`
            : props.verified
              ? `${tr('uiContact', spoken())}, ${tr('uiVerified')}`
              : tr('uiContact', spoken())}
        >
          <h1>{props.title}</h1>
          <Show when={props.keyChanged}>
            <span class="contact-pill warn" data-contact-pill="key-changed">{tr('uiKeyChanged')}</span>
          </Show>
          <Show when={props.verified && !props.keyChanged}>
            <span class="contact-pill ok" data-contact-pill="verified">{tr('uiVerified')}</span>
          </Show>
        </button>
      </Show>
      <Show when={phone()}>{props.line}</Show>
      <Show when={!phone() && props.metaRef}><div class="thread-meta" data-thread-meta ref={(el) => props.metaRef?.(el)} /></Show>
      <div class="sub">{props.sub}</div>
      {props.extra}
      {/* A phone has its settings under You: a chat's bar holds the person and the call. */}
      <Show when={!phone()}>
      <button
        type="button"
        class="quiet context-toggle icon-btn"
        onClick={() => props.onContext()}
        title={tr('uiSettings')}
        aria-label={tr('uiSettings')}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        <span class="sr-only">{tr('uiSettings')}</span>
      </button>
      </Show>
    </header>
  );
}

function Bolt() {
  return (
    <svg class="bolt" viewBox="0 0 9 12" aria-hidden="true">
      <path d="M5.5 0 0 7h3.5L3 12l6-7.5H5.2z" />
    </svg>
  );
}

function Conversation(props: {
  nodeRooms: boolean;
  moneyBlocked: boolean;
  /** The box itself is unreachable (not only payments not ready): names a dropped send's reason. */
  linkDown?: boolean;
  track: TrackRef;
  name: string;
  peer: Peer | undefined;
  /** K1: the verified card this conversation was opened from, if any. */
  introduced?: Introduction;
  /** Front-door Knock marker — not an Introduction. */
  doorstep?: Doorstep;
  members: string[] | null;
  messages: Message[];
  artifacts: Artifact[];
  /** A paid message (to any contact) that has not arrived: the host sends nothing new until it does or is stopped. */
  paidWaiting?: PaidWaiting | null;
  /** The wallet was read and has no channel: nobody could pay an invoice made now. */
  noChannel?: boolean;
  /** Lightning spendable now, whole sats; null when not known. The pay card checks it before its review. */
  spendableSats?: SpendNow;
  fresh: Record<string, true>;
  /** What arrived unread before the chat was looked at: "N new" above the first of it. */
  unreadFrom?: { id: string; count: number } | null;
  seenEntrances: Set<string>;
  deliveries: Deliveries;
  paid: Record<string, number>;
  allowances: Record<string, { total_msat: number; max_routing_fee_msat: number; fee_paid_msat?: number; readmission_msat?: number }>;
  ownId: string;
  /** This node's Bitcoin network, when the host knows it. */
  homeNetwork: string | null;
  ownLightningKey?: string | null;
  nameOf: (id: string) => string;
  quote: PriceQuote | null;
  quoteError?: { error: unknown };
  refreshPrice: () => void;
  roomQuote: RoomQuote | null;
  filePrice: PaymentQuote | null;
  spend: SpendView | null;
  spendError: string | undefined;
  budget: BudgetView | null;
  budgetError: string | undefined;
  approvalError?: string;
  budgetStale: boolean;
  relationEnvelopeIdCapable: boolean;
  /** VITE_KNOCK_IN_SEND on a node that reports a test network. */
  knockFold: boolean;
  actions: Actions;
  now: number;
  error: string | undefined;
  /** This chat's current history read: only `ok` may say it is empty. */
  read: ThreadRead;
  onReconnect: () => void;
  prefill: Prefill | null;
  onPrefillUsed: () => void;
  /** Goes up by one when the owner asks to write here instead: see the composer. */
  writeSeq?: number;
  onContext: () => void;
  /** A phone's one line about the box, for the bar. */
  phoneLine?: JSX.Element;
}) {
  /** We have a budget line for them: we paid them before. The only contact status said in an empty chat. */
  // The name the lines about prices use: the name you gave the contact, else a plain "New contact".
  const moneyWho = () => (props.track.kind === 'peer' ? peerPlainName(props.track.id) : props.name);
  // Why the composer offers "Check pending result": cards here whose payment
  // result is open, an approval waiting, or amounts the node still holds as
  // unsettled. The host's check reads only the app's own pending record, so it
  // can answer "No pending spend" while any of these still stands.
  const pendingCards = () => props.artifacts.filter(
    (a) =>
      a.type === 'undelivered' ||
      (a.type === 'restored' && ['dispatching', 'unknown', 'paid', 'paid_undelivered'].includes(a.op.state)) ||
      (a.type === 'failed' &&
        ['spend_unknown', 'payment_unknown', 'failed_paid', 'payment_settled_undelivered'].includes(a.error.code))
  );
  /** Changes whenever anything behind that offer changes: a folded check comes back for anything new. */
  const pendingKey = () => JSON.stringify([pendingCards().map((a) => a.id), props.spend?.pending?.op_id ?? Boolean(props.spend?.pending), props.budget?.unsettled_msat ?? 0]);
  const knownContact = () => {
    const t = props.track;
    return t.kind === 'peer' && (props.budget?.rows ?? []).some((r) => !r.room && r.target.toLowerCase() === t.id.toLowerCase());
  };
  let stream: HTMLDivElement | undefined;
  // A request card's Pay: hands the invoice to the composer's Pay review. Never pays.
  const [payRequest, setPayRequest] = createSignal<{ seq: number; bolt11: string } | null>(null);
  let payRequestSeq = 0;
  const [contactOpen, setContactOpen] = createSignal(false);
  createEffect(() => {
    if (props.track.kind === 'peer') reconcileKeyChange(props.track.id);
  });
  const peerVerify = () => {
    if (props.track.kind !== 'peer') return { verified: false, keyChanged: false };
    const st = verifyState(props.track.id);
    return { verified: st === 'verified', keyChanged: st === 'key-changed' };
  };
  // The payment requests in this chat, both ways, and what the box's own record says of each.
  const requests = createMemo((): ChatRequest[] => {
    if (props.track.kind !== 'peer') return [];
    const out = new Map<string, ChatRequest>();
    const add = (text: string | null, own: boolean) => {
      const read = readChatInvoice(text, 0, props.homeNetwork);
      if (read?.ok) out.set(read.invoice.paymentHash, { bolt11: read.invoice.bolt11, hash: read.invoice.paymentHash, own, expiresAtMs: read.invoice.expiresAtMs });
    };
    for (const m of props.messages) if (m.kind !== 200) add(m.plaintext, isOutgoing(m, props.ownId));
    for (const a of props.artifacts) if (a.type === 'invoice') add(a.invoice.bolt11, true);
    return [...out.values()];
  });
  const records = createPaymentRecords({
    box: () => props.ownId,
    requests,
    read: (bolt11) => props.actions.paymentRecords(bolt11),
    live: () => !props.moneyBlocked,
    changed: () => props.artifacts.filter((a) => a.type === 'payment' || (a.type === 'failed' && a.payment)).length,
    checked: () => props.actions.lastCheck(),
  });
  // Invoice payments made in this thread since the app started: the box's own replies, by payment hash.
  const paidInvoices = createMemo(() => {
    const out = new Map<string, { status: PaymentStatus; at: number }>();
    for (const a of props.artifacts) {
      if (a.type !== 'payment' || !a.invoice) continue;
      const hash = invoicePaymentHash(a.invoice);
      if (hash && out.get(hash)?.status !== 'settled') out.set(hash, { status: a.receipt.status, at: a.receipt.paid_at_ms });
    }
    return out;
  });
  const cost = () =>
    costToSend(props.track, props.quote, {
      name: props.track.kind === 'peer' ? moneyWho() : undefined,
      room: props.roomQuote,
      nowMs: props.now,
    });
  // Protocol payloads belong to their own views, not the chat stream (a call's minute blocks included,
  // and any older app's `{"call_id":…}` receipt): each call is one system line instead.
  const items = createMemo(() => {
    const own = props.messages.filter((m) => !isPorchKind(m.kind) && !(props.track.kind === 'peer' && roomOf(m, props.ownId)));
    const missed = new Set(props.artifacts.flatMap((a) => a.type === 'missed-call' ? a.callIds ?? [a.id.slice(a.id.lastIndexOf(':') + 1)] : []));
    const lines = props.track.kind === 'peer' ? callLines(own, (callId) => missed.has(callId)) : [];
    // Sent as a message, a request is that message's card: the one it was made on gives way.
    const sent = new Set(own.flatMap((m) => (isOutgoing(m, props.ownId) ? [invoicePaymentHash(m.plaintext ?? '')] : [])).filter((h) => h !== null));
    const artifacts = props.artifacts.filter((a) => a.type !== 'invoice' || !sent.has(invoicePaymentHash(a.invoice.bolt11) ?? ''));
    return streamItems(own.filter((m) => !isCallControlMessage(m)), [...artifacts, ...lines]);
  });
  // Solid's For keys by identity. Primitive ids keep rows mounted when reads replace objects.
  const keyedItems = createMemo(() => new Map(items().map((item) => [
    item.type === 'message' ? `message:${item.message.id}` : `artifact:${item.artifact.id}`, item,
  ])));

  /**
   * Back to a chat with unread messages: it starts at its "N new" line and stays there while
   * history loads and more arrive, until the person scrolls or sends. Then it follows the bottom.
   */
  let holdAt: string | null = null;
  const release = () => { holdAt = null; };
  /** The thread's own scroll (never scrollIntoView, which can pan the whole webview). */
  const toUnread = (id: string): boolean => {
    const line = stream?.querySelector<HTMLElement>(`[data-unread-divider="${CSS.escape(id)}"]`);
    if (!stream || !line) return false;
    stream.scrollTo?.({ top: Math.max(0, line.getBoundingClientRect().top - stream.getBoundingClientRect().top + stream.scrollTop) });
    return true;
  };
  /**
   * The thread follows the newest only while the person is there: the view was near the end at its
   * last scroll (measured then, never after a new row is drawn), the thread was just opened, or the
   * person sent something. Reading older messages, the view stays exactly where it is: new rows
   * below do not move it, and a row above that changes height is made up for, so the row read
   * stays put. Messages from others that arrive below are counted for the "↓ N new" pill.
   */
  let following = true;
  /**
   * The place read, at the last scroll: the message or card first in view, then the ones after it in
   * view, each with its distance from the stream's top. Never a day line or a "N new" line, which
   * older history can take away; if the row read goes, the next one still shown keeps the place.
   */
  let anchor: { key: string; top: number }[] | null = null;
  const [below, setBelow] = createSignal(0);
  const [farUp, setFarUp] = createSignal(false);
  /** A row's own element: the message or card, after its day and "N new" lines. */
  const rowElement = (key: string): Element | null => {
    const holder = stream?.querySelector(`[data-row-key="${CSS.escape(key)}"]`);
    return holder?.lastElementChild ?? null;
  };
  const placeInView = (): { key: string; top: number }[] | null => {
    if (!stream) return null;
    const top = stream.getBoundingClientRect().top;
    const bottom = top + stream.clientHeight;
    const place: { key: string; top: number }[] = [];
    for (const holder of stream.querySelectorAll<HTMLElement>('[data-row-key]')) {
      const el = holder.lastElementChild;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom <= top) continue;
      if (place.length > 0 && r.top >= bottom) break;
      place.push({ key: holder.dataset.rowKey!, top: r.top - top });
    }
    return place.length > 0 ? place : null;
  };
  /** On the stream's own scroll event: where the view is now. */
  const measure = () => {
    if (!stream) return;
    const left = stream.scrollHeight - stream.scrollTop - stream.clientHeight;
    following = left <= THREAD_NEAR_END_PX;
    setFarUp(left > Math.max(stream.clientHeight, THREAD_NEAR_END_PX));
    if (following) setBelow(0);
    anchor = following ? null : placeInView();
  };
  const toEnd = () => {
    following = true; anchor = null;
    setBelow(0); setFarUp(false);
    stream?.scrollTo?.({ top: stream.scrollHeight });
  };
  /** After rows were added or changed size: follow the end, hold the "N new" line, or keep the row read in place. */
  const settle = () => {
    if (!stream) return;
    if (holdAt !== null && toUnread(holdAt)) return;
    if (following) { stream.scrollTo?.({ top: stream.scrollHeight }); return; }
    for (const at of anchor ?? []) {
      const el = rowElement(at.key);
      if (!el) continue;
      const moved = el.getBoundingClientRect().top - stream.getBoundingClientRect().top - at.top;
      if (Math.abs(moved) >= 1) stream.scrollTop += moved;
      return;
    }
  };
  createEffect(on(() => props.messages.length + props.artifacts.length, () => queueMicrotask(settle)));
  // A card changing state, a clock line, a picture loading: a row's height changes without a new row.
  // Watched afresh for each chat opened here.
  createEffect(on(() => trackKey(props.track), () => {
    const column = stream?.firstElementChild;
    if (typeof ResizeObserver !== 'function' || !column) return;
    const ro = new ResizeObserver(() => settle());
    ro.observe(column);
    onCleanup(() => ro.disconnect());
  }));
  // What arrived since the last look: one rule decides whether the view moves and what is counted
  // (`judgeArrivals`, src/control/threadView.ts).
  let counted: { track: string; seen: ThreadSeen } | null = null;
  createEffect(on([() => trackKey(props.track), items], ([track, list]) => {
    const rows: ThreadRow[] = list.map((row) => {
      if (row.type === 'message') {
        return { key: `message:${row.message.id}`, kind: 'message', id: row.message.id, own: isOutgoing(row.message, props.ownId), text: row.message.plaintext ?? '' };
      }
      const a = row.artifact;
      return a.type === 'sending'
        ? { key: `artifact:${a.id}`, kind: 'sending', text: a.text, echoes: (a.echoes ?? []).map((e) => e.id) }
        : { key: `artifact:${a.id}`, kind: 'other' };
    });
    if (counted?.track !== track) {
      // Another thread opened: it starts at its end (or its "N new" line), nothing counted.
      if (counted) { following = true; anchor = null; setBelow(0); setFarUp(false); }
    } else {
      const verdict = judgeArrivals(counted.seen, rows, { following, place: (anchor ?? []).map((at) => at.key) });
      // Sent from another device of theirs: back to the newest, where it shows, letting go of the "N new" line.
      if (verdict.follow) { release(); following = true; anchor = null; setBelow(0); setFarUp(false); }
      else if (verdict.count > 0) setBelow((n) => n + verdict.count);
    }
    counted = { track, seen: seenOf(rows) };
  }));
  createEffect(on(() => props.unreadFrom?.id ?? null, (id) => {
    holdAt = id;
    if (id) queueMicrotask(() => { if (holdAt === id) toUnread(id); });
  }));
  /** The person sent something to the chat shown: back to the newest, where it shows. A send that goes
   * later to another chat (one waiting in line) moves nothing here. */
  const sentBySelf = (t: TrackRef) => { if (trackKey(t) !== trackKey(props.track)) return; release(); toEnd(); };
  const heldActions = createMemo<Actions>(() => ({
    ...props.actions,
    send: (...args) => { sentBySelf(args[0]); return props.actions.send(...args); },
    file: (...args) => { sentBySelf(args[0]); return props.actions.file(...args); },
  }));
  /** Only the person's own scrolling lets go of the line; a press on the scrollbar lands on the stream itself. */
  const scrolledByPerson = (e: Event) => { if (e.type !== 'pointerdown' || e.target === stream) release(); };

  const callGateId = createUniqueId();
  const phone = useContext(InPhone);
  /** On a phone a name the person chose is written ~name here as in Chats; the line in the chat says so in words. */
  const phoneName = () => {
    const self = phone() && props.track.kind === 'peer' ? shownSelfName(props.track.id, props.peer?.label) : null;
    return self ? `~${self}` : null;
  };
  // The rate, status and refresh the composer puts beside the name.
  const [metaSlot, setMetaSlot] = createSignal<HTMLElement>();
  const sub = () =>
    props.track.kind === 'peer' ? undefined : (
      <span class="id">
        {props.members === null ? tr('chatReadingMembers') : tr('chatMembers', props.members.length, tr(props.nodeRooms ? 'chatLegacyRoom' : 'chatRoomsUnavailable'))}
      </span>
    );

  return (
    <>
      <TrackHead
        person={'id' in props.track ? props.track.id : undefined}
        title={phoneName() ?? props.name}
        spoken={phoneName() ? tr('phoneSelfNamedSpoken', phoneName()!.slice(1)) : undefined}
        line={props.phoneLine}
        sub={sub()}
        metaRef={setMetaSlot}
        extra={
          <Show when={props.track.kind === 'peer' && props.peer ? props.track.id : null}>
            {(peer) => <CallButtons peer={peer()} name={peerPlainName(peer())} blocked={props.moneyBlocked} actions={props.actions} offline={props.peer?.connected === false} gateId={callGateId} />}
          </Show>
        }
        onContext={props.onContext}
        onContact={props.track.kind === 'peer' && props.peer ? () => setContactOpen(true) : undefined}
        verified={peerVerify().verified}
        keyChanged={peerVerify().keyChanged}
      />
      {/* Under the header, not in its one-line row: on a phone the sentence would push the buttons off. */}
      <Show when={props.track.kind === 'peer' && props.peer ? props.actions.callGate?.() ?? null : null}>
        {(words) => <p class="hint call-gate-line" role="status" id={callGateId} data-call-phone-gate>{words()}</p>}
      </Show>
      <Show when={props.track.kind === 'peer' && props.peer ? props.peer : null}>
        {(p) => (
          <ContactPanel
            open={contactOpen()}
            peer={p()}
            doorName={null}
            onClose={() => setContactOpen(false)}
          />
        )}
      </Show>
      {/* A node still getting ready can refuse a history read without error text, even with cached messages. */}
      <Show when={props.read === 'failed' && !props.error}>
        <p class="hint thread-read-status" role="status" data-thread-not-read>{tr('caChatNotReadYet')}</p>
      </Show>
      <StreamFrame>
      <div class="stream" ref={stream} data-stream onScroll={measure} onWheel={scrolledByPerson} onTouchMove={scrolledByPerson} onKeyDown={scrolledByPerson} onPointerDown={scrolledByPerson}>
        <div class="chat-column">
        <Show when={props.track.kind === 'peer' && props.peer && !petnameOf(props.track.id) ? props.peer : null}>
          {(p) => (<Show when={!phone()} fallback={<PhoneIntro peer={p()} onName={() => setContactOpen(true)} />}>
            <div class="day" data-add-name>
              {/* A name they claim is shown apart and marked; it becomes their name only on your tap. */}
              <Show when={claimedName(p())} fallback={<p>{tr('contactNoName')}</p>}>
                {(c) => (
                  <p data-claimed-name>
                    {tr('contactCallsThemselves', c())}{' '}
                    <Show when={!petnameTakenByOther(p().node_id, c()) && !selfNameClash(p().node_id, p().label)} fallback={<span class="hint" style={{ color: "var(--warn)" }} data-claimed-clash role="note">{tr('contactNameClash')}</span>}>
                      <button type="button" class="link" data-use-claimed onClick={() => setPetname(p().node_id, c())}>{tr('contactUseThisName')}</button>
                    </Show>
                  </p>
                )}
              </Show>
              <button type="button" class="link" data-add-name-open onClick={() => setContactOpen(true)}>{tr('contactAddName')}</button>
            </div>
          </Show>)}
        </Show>
        <Show when={props.introduced}>
          {(c) => (
            <p class="day" data-introduced={c().node_id}>
              {tr('chatIntroduction', moneyWho(), fmtAmount(allIn(c().admission_msat), 'up'), feeCeiling(routingFee(c().admission_msat)), fmtAmount(allIn(c().message_msat), 'up'), feeCeiling(routingFee(c().message_msat)))}
            </p>
          )}
        </Show>
        <Show when={props.doorstep}>
          {(c) => (
            <p class="day" data-doorstep={c().node_id}>
              <Show when={c().pending && c().display_name}>
                <strong class="doorstep-name" data-doorstep-name>{tr('doorstepNameOnCard', c().display_name!)}</strong>{' '}
                <code>{shortId(c().node_id)}</code>{' '}
              </Show>
              {tr('chatDoorstep', moneyWho(), fmtAmount(allIn(c().admission_msat), 'up'), fmtAmount(allIn(c().message_msat), 'up'))}
            </p>
          )}
        </Show>
        <Show when={props.track.kind === 'room'}>
          <p class="day" data-room-day-notice>
            {tr(props.nodeRooms ? 'chatLegacyNotice' : 'chatUnsupportedRoom')} {tr('chatLegacyMembers')}
          </p>
        </Show>
        <For
          each={[...keyedItems().keys()]}
          fallback={
            // Unknown stays unknown: while the history is being read nothing is said, and a failed
            // read shows a separate notice. Only a read that came back empty says "no messages".
            <Show when={props.read === 'ok'} fallback={<Switch>
              <Match when={props.read === 'pending'}><div class="empty-track" data-thread-loading><DelayedSpinner label={tr('waitMessages')} /></div></Match>
            </Switch>}>
              <div class="empty-track" data-thread-empty={props.track.kind === 'room' ? 'room' : knownContact() ? 'known' : 'unknown'}>
                <h2>{tr('chatEmpty')}</h2>
                <Show when={props.track.kind === 'room'}>
                  <p class="hint">
                    {tr(props.nodeRooms ? 'chatLegacyNotice' : 'chatUnsupportedRoom')} {tr('chatLegacyPayment')}
                  </p>
                </Show>
                {/* Only a budget line (we have paid them before) is said; whether they would need a first
                    contact is the node's to say, on the door card, never guessed here. */}
                <Show when={props.track.kind === 'peer' && knownContact()}>
                  <p class="hint">{tr('chatEachMessage', moneyWho())}</p>
                </Show>
              </div>
            </Show>
          }
        >
          {(key, i) => {
            const item = () => keyedItems().get(key)!;
            const message = () => { const row = item(); return row.type === 'message' ? row.message : null; };
            const artifact = () => { const row = item(); return row.type === 'artifact' ? row.artifact : null; };
            const prev = () => items()[i() - 1];
            const newDay = () => !prev() || day(prev()!.at) !== day(item().at);
            // On a phone, what one person writes in a row stands together: the bubbles close, and only the last has the corner.
            const joins = (a: StreamItem | undefined, b: StreamItem | undefined) => !!a && !!b && bubbleSide(a, props.ownId) !== null
              && bubbleSide(a, props.ownId) === bubbleSide(b, props.ownId) && day(a.at) === day(b.at);
            const goesOn = () => joins(prev(), item()) && !(props.unreadFrom && message()?.id === props.unreadFrom.id);
            const followed = () => joins(item(), items()[i() + 1]);
            return (
              // One holder per row (laid out as if it were not there): the view keeps its place by these keys.
              <div class="row-holder" classList={{ 'goes-on': goesOn(), followed: followed() }} data-row-key={key}>
                <Show when={newDay()}>
                  <p class="day">{phone() ? capital(dayWord(item().at)) : day(item().at)}</p>
                </Show>
                <Show when={props.unreadFrom && message()?.id === props.unreadFrom.id ? props.unreadFrom : null}>
                  {(u) => <p class="day" data-unread-divider={u().id}>{tr('uiNew', u().count)}</p>}
                </Show>
                <Switch>
                  <Match when={message()}>
                    {(m) => (
                      <MessageView
                        ownId={props.ownId}
                        m={m()}
                        out={isOutgoing(m(), props.ownId)}
                        room={props.track.kind === 'room'}
                        fresh={!!props.fresh[m().id]}
                        seenEntrances={props.seenEntrances}
                        delivery={props.deliveries[m().id]}
                        paid={props.paid[m().id]}
                        allowance={props.allowances[m().id]}
                        nameOf={props.nameOf}
                        now={props.now}
                        homeNetwork={props.homeNetwork}
                        moneyBlocked={props.moneyBlocked}
                        onPay={props.track.kind === 'peer' ? (bolt11) => setPayRequest({ seq: ++payRequestSeq, bolt11 }) : undefined}
                        readInvoice={props.track.kind === 'peer' ? props.actions.readInvoice : undefined}
                        paidInvoices={paidInvoices()}
                        payCannot={props.actions.payPath?.() === 'cannot'}
                        payCannotWhy={props.actions.payCannotText?.()}
                        payOnceOnly={props.actions.payPath?.() === 'one_approval'}
                        payHolds={props.actions.payPath?.() === 'one_approval' && props.actions.hostHolds?.() !== false}
                        records={records}
                        callActions={props.actions}
                        voiceUrl={props.actions.voiceUrl}
                        fileFetch={props.actions.fileFetch}
                        fileSave={props.actions.fileSave}
                      />
                    )}
                  </Match>
                  <Match when={artifact()}>
                    {(a) => <ArtifactView records={records} now={props.now} to={props.track.kind === 'peer' ? props.track.id : null} callActions={props.actions} moneyBlocked={props.moneyBlocked} a={a()} peer={props.track.kind === 'peer' ? props.track.id : null} nameOf={props.nameOf} offlineOf={(id) => props.peer?.node_id === id && props.peer.connected === false} delivery={a().type === 'file' ? props.deliveries[(a() as { receipt: { message_id: string } }).receipt.message_id] : undefined} onRetry={(id, approved) => props.actions.retryDelivery(props.track, id, approved)} onStop={(pendingId) => props.actions.stopRetrying(props.track, pendingId)} onRestore={(id) => props.actions.restoreUnsent(props.track, id)} onDiscard={(id) => props.actions.discardUnsent(props.track, id)} />}
                  </Match>
                </Switch>
              </div>
            );
          }}
        </For>
        <Show when={props.error}>
          <SoftError message={props.error!} onReconnect={props.onReconnect} />
        </Show>
        </div>
      </div>
      </StreamFrame>
      {/* Its own row between the thread and the composer, so it never covers a card's button or the
          composer; it never takes focus by itself. */}
      <Show when={below() > 0 || farUp()}>
        <div class="thread-newer-row" data-thread-newer-row>
          <button
            type="button"
            class="thread-newer"
            data-thread-newer={below()}
            aria-label={below() > 0 ? undefined : tr('threadToNewest')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { release(); toEnd(); }}
          >
            <span aria-hidden="true">↓</span>
            <Show when={below() > 0}>{' '}{below() === 1 ? tr('threadNewOne') : tr('threadNewMany', below())}</Show>
          </button>
        </div>
      </Show>

      <Composer
        admissionResume={props.artifacts.flatMap((a) => a.type === 'restored' ? [a.op] : a.type === 'failed' && !a.confirmedBy && a.op ? [a.op] : [])
          .find((op) => op.state === 'admission_resumable' && props.track.kind === 'peer' && op.peer === props.track.id)}
        ownId={props.ownId}
        homeNetwork={props.homeNetwork}
        ownLightningKey={props.ownLightningKey ?? null}
        moneyBlocked={props.moneyBlocked}
        linkDown={props.linkDown}
        track={props.track}
        name={props.name}
        cost={cost()}
        quote={props.quote}
        quoteError={props.quoteError}
        refreshPrice={props.refreshPrice}
        roomQuote={props.roomQuote}
        filePrice={props.filePrice}
        // Admission is per direction: messages they sent us do not open their
        // door for ours. A first contact is our first outgoing message.
        firstContact={props.track.kind === 'peer' && !props.messages.some((m) => isOutgoing(m, props.ownId))}
        pendingDoor={props.knockFold && props.doorstep?.pending ? props.doorstep : null}
        spend={props.spend}
        spendError={props.spendError}
        budget={props.budget}
        budgetError={props.budgetError}
        approvalError={props.approvalError}
        budgetStale={props.budgetStale}
        relationEnvelopeIdCapable={props.relationEnvelopeIdCapable}
        actions={heldActions()}
        nameOf={props.nameOf}
        now={props.now}
        prefill={props.prefill}
        onPrefillUsed={props.onPrefillUsed}
        writeSeq={props.writeSeq}
        payRequest={payRequest()}
        paidWaiting={props.paidWaiting ?? null}
        noChannel={props.noChannel}
        spendableSats={props.spendableSats ?? null}
        hasPending={pendingCards().length > 0 || Boolean(props.spend?.pending) || Boolean(props.budget && props.budget.unsettled_msat > 0)}
        pendingKey={pendingKey()}
        headSlot={metaSlot()}
        peerConnected={props.track.kind === 'peer' ? props.peer?.connected : undefined}
      />
    </>
  );
}

/**
 * Payee line. The contact is named only when the payee is the Lightning key
 * the box proved for them (`provenKeys.ts`); a key they merely claim is never
 * read. Another proven key: the bill is not theirs. None: said once, plainly.
 * The payee is only ever the host's decode (`InvoiceAmount.payee`).
 */
function PayeeLine(props: { payee: string; peer: string; name: string; direct?: boolean }) {
  // A typed id is no bill: named only on a match, else said plainly.
  const v = () => {
    const k = payeeKnown(props.payee, provenKeyOf(props.peer), props.name);
    return props.direct && k.kind !== 'theirs' ? { ...k, kind: 'direct' as const } : k;
  };
  // Named only as Touch ID will name them: the owner's own plain name for the contact (payWho).
  // A name two contacts share carries a piece of the key, so it is no plain name: only the key is said.
  const said = () => plainName(petnameShownOf(props.peer));
  return (
    <span class="payee" classList={{ unverified: v().kind === 'not_theirs' }} data-payee={v().kind} title={props.payee}>
      {v().kind === 'theirs' ? (said() ? tr('payeeTheirs', said()!, shortPayee(props.payee)) : tr('payeeTheirsKey', shortPayee(props.payee)))
        : v().kind === 'not_theirs' ? tr('payeeNotTheirs', possessive(v().name))
        : v().kind === 'direct' ? tr('payeeDirect', shortPayee(props.payee))
        : tr('payeeNoName', shortPayee(props.payee))}
    </span>
  );
}

/**
 * What the host is told for the Touch ID text: the app's language, and the
 * contact with the owner's own name for them only when the box proved the
 * payee is theirs. The host checks the proof again itself.
 */
function payWho(t: TrackRef, payee: string | null): PayWho {
  const lang = language() === 'da' ? 'da' : 'en';
  if (t.kind !== 'peer' || !payee) return { lang };
  const name = plainName(petnameShownOf(t.id));
  return name && payeeKnown(payee, provenKeyOf(t.id), name).kind === 'theirs' ? { lang, contact: t.id, name } : { lang };
}

type PaymentStatus = Extract<Artifact, { type: 'payment' }>['receipt']['status'];

/** Whose bubble a row is, to join the ones that stand together: a person, or null for a card. */
function bubbleSide(row: StreamItem, ownId: string): string | null {
  if (row.type === 'message') return isOutgoing(row.message, ownId) ? 'own' : row.message.sender;
  return row.artifact.type === 'sending' || row.artifact.type === 'unsent' ? 'own' : null;
}

function MessageView(props: {
  /** The box this chat is on. */
  ownId: string;
  m: Message;
  out: boolean;
  room: boolean;
  fresh: boolean;
  seenEntrances: Set<string>;
  delivery: Delivery | undefined;
  paid: number | undefined;
  allowance?: { total_msat: number; max_routing_fee_msat: number; fee_paid_msat?: number; readmission_msat?: number };
  nameOf: (id: string) => string;
  now?: number;
  homeNetwork?: string | null;
  moneyBlocked?: boolean;
  /** Present in a peer thread: a received invoice may be paid from its card. */
  onPay?: (bolt11: string) => void;
  /** The host's decode; a card shows only what it returns. */
  readInvoice?: (bolt11: string) => Promise<Outcome<InvoiceAmount>>;
  /** This thread's invoice payments since the app started, by payment hash. */
  paidInvoices?: Map<string, { status: string; at: number }>;
  /** This box cannot pay a request at all: request cards offer no Pay, only the code for another wallet. */
  payCannot?: boolean;
  payCannotWhy?: string;
  /** The box takes each request once, also after a failed payment (the same one-payment approval). */
  payOnceOnly?: boolean;
  /** A payment with no answer holds back the others (the box's one-payment approval). */
  payHolds?: boolean;
  /** The box's own payment record for the requests in this thread. */
  records?: PaymentRecords;
  callActions?: Actions;
  voiceUrl?: (messageId: string) => Promise<string>;
  fileFetch?: (messageId: string) => Promise<VoiceBlob>;
  fileSave?: (messageId: string) => Promise<FileSaveResult>;
}) {
  const entrance = createMessageEntrance(props.m.id, props.fresh, props.seenEntrances);
  const amount = () => (props.paid ?? props.m.payment_amount_msat ?? 0) + (props.allowance?.readmission_msat ?? 0);
  const paidLabel = () => paidAmount(amount(), props.allowance?.fee_paid_msat);
  const [costShown, setCostShown] = createSignal(false);
  // The exact amount beside a rounded one, once the owner asked to see the cost.
  const paidExact = () => {
    const fee = props.allowance?.fee_paid_msat;
    const total = amount() + (fee !== undefined && Number.isSafeInteger(fee) && fee >= 0 ? fee : 0);
    return denom() === 'sats' && Number.isSafeInteger(total) && wholeSats(total, 'up').rounded ? tr('amountExactly', exactAmount(total)) : null;
  };
  // Only a received chat message in a peer thread can be a request card.
  const request = createMemo(() =>
    props.out || props.room || !props.onPay || props.m.kind === 200
      ? null
      // Expiry aside (`0`): an expired request keeps its card, which says so or that it was paid.
      : readChatInvoice(props.m.plaintext, 0, props.homeNetwork ?? null),
  );
  // A request the owner sent: its own card, whatever became of it; never its text.
  const ownRequest = createMemo(() => (props.out && !props.room && props.m.kind !== 200 ? requestIn(props.m.plaintext) : null));
  // The shape filter passed: ask the host. Nothing is shown as payable until it answers.
  const [hostRead] = createResource(
    () => {
      const r = request();
      return r?.ok && props.readInvoice ? r.invoice.bolt11 : null;
    },
    (bolt11) => props.readInvoice!(bolt11),
  );
  const hostVerdict = (): { ok: true; inv: InvoiceAmount } | { ok: false; reason: NotPayable } | null => {
    const r = request();
    if (!r?.ok) return null;
    const read = hostRead.loading ? undefined : hostRead();
    if (read === undefined) return null;
    if (!read.ok) return { ok: false, reason: 'invalid' };
    const problem = hostReadProblem(read.value, 0, props.homeNetwork ?? null);
    return problem ? { ok: false, reason: problem } : { ok: true, inv: read.value };
  };
  const payable = () => {
    const v = hostVerdict();
    return v?.ok ? v.inv : null;
  };
  const notPayable = () => {
    const r = request();
    if (r && !r.ok) return r.reason;
    const v = hostVerdict();
    return v && !v.ok ? v.reason : null;
  };
  // A message of only 1-3 emoji shows them large, without a bubble.
  const bigEmoji = () => (props.m.kind === 200 || attachmentOf(props.m.plaintext) ? 0 : bigEmojiCount(props.m.plaintext));
  // On a phone the time and the mark stand in the bubble's own corner, and only under what has no bubble.
  const phone = useContext(InPhone);
  const carded = () => payable() !== null || ownRequest() !== null;
  /** All this message cost its owner: only a whole, proven sum. Null says nothing. */
  const costAll = () => props.out ? wholeCost({ amount_msat: props.paid ?? props.m.payment_amount_msat, ...props.allowance }) ?? keptCost(props.ownId, props.m.id) : null;
  const [factsOpen, setFactsOpen] = createSignal(false);
  const time = () => <BubbleTime at={props.m.timestamp} delivery={props.out ? props.delivery : undefined} cost={costAll()} onOpen={() => setFactsOpen(true)} />;
  /** The words that say who a received message is from: a name they chose themselves is written with ~. */
  const from = () => petnameShownOf(props.m.sender) ?? (shownSelfName(props.m.sender) ? `~${shownSelfName(props.m.sender)}` : props.nameOf(props.m.sender));
  const facts = () => {
    const at = props.m.timestamp, status = props.delivery?.status, known = props.paid !== undefined || props.m.payment_amount_msat != null;
    const today = new Date(at).toDateString() === new Date().toDateString();
    const sum = (msat: number, round: Rounding) => ({ value: msat === 0 ? tr('factsFree') : fmtAmount(msat, round),
      exact: denom() === 'sats' && wholeSats(msat, round).rounded ? tr('amountExactly', exactAmount(msat)) : null });
    const again = props.out ? props.allowance?.readmission_msat : undefined;
    return [
      { name: tr('factsSent'), value: today ? clock(at) : `${capital(dayWord(at))} ${clock(at)}`, data: 'sent' },
      ...(props.out && status ? [status === 'accepted' || status === 'delivered' ? { name: tr('factsArrived'), value: tr('factsYes'), data: 'arrived' } : { name: tr('factsStatus'), value: DELIVERY_TEXT[status], data: 'status' }] : []),
      ...(!known && costAll() === null ? [] : props.out
        ? [costAll() !== null ? { name: tr('factsYouPaid'), ...sum(costAll()!, 'up'), data: 'paid' } : { name: tr('factsYouPaid'), value: tr('factsPlusFee', fmtAmount(amount(), 'up')), data: 'paid' }]
        : [{ name: tr('factsYouGot'), ...sum(amount(), 'down'), data: 'got' }]),
      ...(again ? [{ name: tr('factsReadmission'), ...sum(again, 'up'), data: 'readmission' }] : []),
    ];
  };
  /** Pressing the bubble opens its facts; a link, a player or marked text inside it keeps the press. */
  // Listened for on the bubble itself (`on:click`): a phone turns a tap into a click only where the thing pressed, or something
  // around it, listens; a listener on the document counts for nothing, and the finger would press in vain.
  const pressed = (e: MouseEvent) => {
    if (!phone() || carded() || (e.target as Element).closest('button, a, input, summary, audio, video')) return;
    // Words marked in this bubble keep the press; words marked anywhere else (the message field) do not.
    const marked = window.getSelection();
    if (marked?.toString() && (e.currentTarget as Element).contains(marked.anchorNode)) return;
    setFactsOpen(true);
  };
  return (
    <article class={`msg ${props.out ? 'out' : 'in'}`} classList={{ fresh: entrance.fresh() }} onAnimationEnd={entrance.finish} data-message={props.m.id}>
      <Show when={!props.out && props.room}>
        <span class="who">{props.nameOf(props.m.sender)}</span>
      </Show>
      <Show
        when={payable()}
        fallback={<Show when={ownRequest()} fallback={
          <div class="bubble" classList={{ file: props.m.kind === 200, 'big-emoji': bigEmoji() > 0 }} data-kind={props.m.kind} data-big-emoji={bigEmoji() || undefined} on:click={pressed}>
            <Show when={props.m.kind === 200} fallback={
              <Show when={attachmentOf(props.m.plaintext)} fallback={request()?.ok && hostVerdict() === null ? tr('chatRequestPreview') : props.m.plaintext ?? tr('extraEncryptedContentNotAvailableOnThisDevice')}>
                {(a) => <AttachmentCard attachment={a()} />}
              </Show>
            }>
              <Show
                when={!props.out && props.fileFetch && props.fileSave}
                fallback={
                  <Show when={props.voiceUrl && isVoiceNote(props.m.kind, props.m.plaintext)} fallback={<span class="file-name">{fileNameOf(props.m.plaintext) ?? tr('extraFile')}</span>}>
                    <VoiceNote id={props.m.id} name={fileNameOf(props.m.plaintext) ?? tr('fileNoun')} load={props.voiceUrl!} />
                  </Show>
                }
              >
                <ReceivedFile
                  id={props.m.id}
                  name={fileNameOf(props.m.plaintext) ?? tr('extraFile')}
                  sizeHint={attachmentOf(props.m.plaintext)?.size}
                  voice={isVoiceNote(props.m.kind, props.m.plaintext) ? props.voiceUrl : undefined}
                  loadFile={props.fileFetch!}
                  save={props.fileSave!}
                />
              </Show>
            </Show>
            <Show when={phone() && !bigEmoji()}>{time()}</Show>
          </div>
        }>
          {(r) => <OwnRequestCard msat={r().msat} purpose={r().purpose} expiresAtMs={r().expiresAtMs} hash={r().paymentHash} to={props.m.recipient} now={props.now ?? Date.now()} records={props.records} />}
        </Show>}
      >
        {(inv) => <RequestCard inv={inv()} name={moneyName(props.nameOf, props.m.sender)} now={props.now ?? Date.now()} blocked={!!props.moneyBlocked}
          records={props.records} session={props.paidInvoices?.get(inv().payment_hash)} onPay={props.onPay!} cannotPay={props.payCannot} cannotWhy={props.payCannotWhy} onceOnly={props.payOnceOnly} holdsOthers={props.payHolds}
          payee={<PayeeLine payee={inv().payee} peer={props.m.sender} name={moneyName(props.nameOf, props.m.sender)} />}
          check={<Show when={props.callActions}>{(acts) => <Reconcile actions={acts()} hasPending />}</Show>} />}
      </Show>
      <Show when={notPayable()}>
        {(reason) => <p class="hint request-note" data-request-plain={reason()}>{NOT_PAYABLE_NOTE[reason()]}</p>}
      </Show>
      <Show when={factsOpen()}>
        <FactsSheet title={props.out ? tr('factsYours') : tr('factsFrom', from())} text={carded() || props.m.kind === 200 || attachmentOf(props.m.plaintext) ? null : props.m.plaintext} facts={facts()} onClose={() => setFactsOpen(false)} />
      </Show>
      <Show when={!phone() || carded() || bigEmoji()}>
      <div class="stamp">
        <Show when={!phone() && (props.paid !== undefined || props.m.payment_amount_msat != null)}>
          {/* A sent message's cost is one tap away, not printed under every bubble. */}
          <Show
            when={props.out}
            fallback={
              <span class="sats-meta" title={tr('extraToYou', fmtAmount(amount(), 'down'))}>
                <Bolt />
                <span class="sats"><AmountWithExact msat={amount()} round="down" nowrap /></span>
              </span>
            }
          >
            <button
              type="button"
              class="sats-meta cost-toggle"
              data-message-cost={costShown() ? 'shown' : 'hidden'}
              title={paidLabel()}
              aria-label={costShown() ? paidLabel() : tr('uiShowMessageCost')}
              aria-expanded={costShown()}
              onClick={() => setCostShown(v => !v)}
            >
              <Bolt />
              <Show when={costShown()}><span class="money-text">{paidLabel()}{paidExact() ? ` · ${paidExact()}` : ''}</span></Show>
            </button>
          </Show>
          {/* Like the paid line, the admission-again part shows only when the sender opens the cost. */}
          <Show when={props.out && costShown() && props.allowance?.readmission_msat}>
            <span data-readmission-paid>{tr('extraInclAdmissionAgain')} {sats(props.allowance!.readmission_msat!, 'up')} {satUnit(props.allowance!.readmission_msat!, 'up')}</span>
          </Show>
        </Show>
        <Show when={!phone()} fallback={time()}>
          <span>{clock(props.m.timestamp)}</span>
          <Show when={props.out && props.delivery}>
            <DeliveryMark d={props.delivery!} />
          </Show>
        </Show>
      </div>
      </Show>
      <Show when={props.out}>
        {/* The same payment the cost toggle counts: this session's receipt, else the box's history record. */}
        <RefusedNote d={props.delivery} paidMsat={props.paid ?? props.m.payment_amount_msat ?? undefined} peer={props.room ? null : props.m.recipient} />
      </Show>
    </article>
  );
}

function CallNetworkNote(props: { onOpenSettings?: () => void }) {
  const phone = isMobilePlatform;
  return <Show when={!effectiveStun()}>
    <p class="hint call-network-note" data-call-network-note>
      {tr('uiCallsMayNotConnectAcrossNetworksYet')} {stunOff() ? tr('uiSTUNIsTurnedOff') : tr('uiNoSTUNServerIsSet')} {tr(phone() ? 'uiChooseOneInYouPrivacy' : 'uiChooseOneInSettingsGeneralCalls')}
      <Show when={props.onOpenSettings}>
        {' '}<button type="button" class="link" data-call-settings-link onClick={() => props.onOpenSettings!()}>{tr('uiOpenCallSettings')}</button>
      </Show>
    </p>
  </Show>;
}

/** The chosen server's address, with the same IP disclosure wherever calls show it. */
const chosenStunLabel = () => tr('extraCallsAskForYourPublicAddressSoThat', effectiveStun().replace(/^stun:/i, ''));
const callStunLabel = () => effectiveStun()
  ? effectiveStunSource() === 'own' ? tr('uiUsesTheSTUNServerToFindARoute', effectiveStun()) : chosenStunLabel()
  : stunOff() ? tr('uiSTUNIsTurnedOffSoCallsConnectOnly') : tr('uiNoSTUNServerIsSetSoCallsConnect');

/**
 * Call and video buttons. The price is read (never paid) first and shown on
 * the button: offer + hangup, with room for one fresh admission on recovery.
 */
function CallButtons(props: { peer: string; name: string; blocked: boolean; actions: Actions; callbackMedia?: CallMedia; offline?: boolean; gateId?: string }) {
  const [quote, setQuote] = createSignal<CallQuote | null>(null);
  // The failed read and the plain line for one the app has no words for: said when shown.
  const [failure, setFailure] = createSignal<{ error: unknown; plain: CopyKey } | null>(null);
  const why = () => { const f = failure(); return f && (quoteProblemMessage(f.error, props.name, props.actions.reach?.(props.peer)) ?? tr(f.plain)); };
  const [refreshing, setRefreshing] = createSignal(false);
  // Only the latest read counts: one begun while they were offline can answer after the one begun when they came back.
  let dialogRead = 0;
  // An unconnected contact's node gives no live call price: read it again when they are back.
  const peerNow = createMemo(() => props.peer);
  const offlineNow = createMemo(() => props.offline);
  createEffect(on([peerNow, offlineNow], ([peer]) => {
    const read = ++dialogRead;
    onCleanup(() => { dialogRead++; });
    setRefreshing(false);
    setQuote(null);
    setFailure(null);
    void props.actions.callQuote(peer).then((r) => {
      if (props.peer !== peer || read !== dialogRead) return;
      if (r.ok) setQuote(r.value);
      // Never the host's own text: the app's words for what it knows, else one plain line.
      else setFailure({ error: r.error, plain: 'caPriceCannotBeReadNow' });
    });
  }));
  const cost = () => {
    const q = quote();
    return q && callCost(q) !== null ? 2 * callCost(q)! : null;
  };
  // M6: a node-routed call is placed only with the callee's per-minute price to agree to,
  // and only from a session whose node keeps a reservation for its minutes.
  const noMinutePrice = () => nodeRoutedAudio() && cost() !== null && ((quote()?.block_msat ?? null) === null || (quote()?.reservation_max_msat ?? null) === null);
  const noMinutesPaid = () => nodeRoutedAudio() && cost() !== null && !noMinutePrice() && quote()?.minutes_payable !== true;
  /** A phone that cannot spend: Call and Ring wait with the reason, whatever the price. */
  const phoneGate = () => props.actions.callGate?.() ?? null;
  // One visible line under the row (a phone has no hover for the title); each held button points to it.
  // The thread shows the line under its header (gateId given); a missed call's Call back shows it here.
  const gateId = props.gateId ?? createUniqueId();
  // A failed price read is said the same way: one visible line, which the held buttons point to.
  const whyId = createUniqueId();
  // An offline contact's one reason is that they are offline; an unread price is not said beside it.
  const whyShown = () => (phoneGate() === null && !props.blocked && armed() === null && !(props.offline && buttonOff()) ? why() : null);
  const gateDescribed = () => (phoneGate() !== null ? gateId : whyShown() !== null ? whyId : undefined);
  const off = () => phoneGate() !== null || props.blocked || cost() === null || props.actions.callActive() || noMinutePrice() || noMinutesPaid();
  // The beta's one true cost line, the same words as the card, for the button's name and tooltip.
  const oneCost = () => {
    const f = betaSpendLimitsEnabled() && quote()?.block_msat != null ? fit() : null;
    return f ? tr('callCostOne', fmtAmount(quote()!.block_msat!, 'up'), fmtAmount(f.mostMsat, 'up'), String(f.minutes)) : null;
  };
  const title = () =>
    phoneGate() ?? (props.blocked ? tr(props.actions.linkDown?.() ? 'callWaitsForConnection' : 'callWaitsForPayments') : null) ?? (props.offline && buttonOff() ? offWhy() : null) ?? why() ?? oneCost() ?? (noMinutePrice() ? tr('caMinutesNoPrice') : noMinutesPaid() ? tr('caMinutesOwnerSession') : quote() && cost() === null ? (props.offline ? tr('caContactOfflineCannotRing', props.name) : tr('uiSNodeDoesNotTakeCallsYet', possessive(props.name))) : cost() !== null
      // A node-routed call pays each minute through the node: say that price, never "not billed".
      ? (nodeRoutedAudio() && quote()!.block_msat != null
        ? tr('uiUpToToRingNodeRouted', fmtAmount(cost()!, 'up'), fmtAmount(quote()!.offer_msat! + quote()!.offer_max_routing_fee_msat, 'up'), feeCeiling(quote()!.offer_max_routing_fee_msat), fmtAmount(signalCost(quote()!), 'up'), fmtAmount(callCost(quote()!)!, 'up'), tr('uiCallMinutePrice', fmtAmount(quote()!.block_msat!, 'up'), fmtAmount(quote()!.block_max_routing_fee_msat ?? 0, 'up')), callStunLabel())
        : tr('uiUpToToRingTheirCallPricePlus', fmtAmount(cost()!, 'up'), fmtAmount(quote()!.offer_msat! + quote()!.offer_max_routing_fee_msat, 'up'), feeCeiling(quote()!.offer_max_routing_fee_msat), fmtAmount(signalCost(quote()!), 'up'), fmtAmount(callCost(quote()!)!, 'up'), callStunLabel()))
      : tr('uiReadingTheirCallPrice'));
  // A screen reader hears the button's name, not its title: a node-routed call says its minute price there too,
  // as one ceiling that includes the minute's routing allowance.
  const minuteSpoken = () => (nodeRoutedAudio() && quote()?.block_msat != null ? tr('uiCallAMinute', fmtAmount(quote()!.block_msat! + (quote()!.block_max_routing_fee_msat ?? 0), 'up')) : '');
  const priceReady = () => !refreshing() && why() === null;
  // A price read is under way: the confirm opens (or stays open) and says so; Ring waits.
  const fetching = () => refreshing() || (quote() === null && why() === null);
  // The header buttons only ask, so they open the confirm while the price is still on its way.
  // An offline contact cannot be rung whatever the price, so that stays shut.
  const buttonOff = () => phoneGate() !== null || props.blocked || props.actions.callActive() || (fetching() ? props.offline === true : off());
  // The Ring button's own click: the one place that marks a call as placed by Ring.
  // The node's 10-minute spending window cannot take even this call's least hold: said before Ring, and Ring waits.
  const velocity = () => priceReady() && ringVelocityShort(props.actions.callGrant?.() ?? null, quote(), props.actions.callLimitMinutes?.() ?? null, Date.now());
  // A call this contact's budget may not hold asks one approval sized for it when Ring is pressed (`ringCall`).
  const routeDirect = () => { const q = quote(); return q ? props.actions.callDirect?.(props.peer, q) ?? null : null; };
  const contactShort = () => priceReady() && nodeRoutedAudio() && ringBudgetShort(props.actions.callGrant?.() ?? null, props.peer, quote(), props.actions.callLimitMinutes?.() ?? null, Date.now(), routeDirect()) !== null;
  // The call at the box's own limit, sized against what the box takes now; one that does not fit says when it will.
  const fit = () => {
    const q = quote();
    return priceReady() && nodeRoutedAudio() && q ? callFit(q, props.actions.callLimitMinutes?.() ?? null, props.actions.callGrant?.() ?? null, props.actions.spendBounds?.() ?? null, Date.now(), routeDirect(), props.actions.contactUntil?.(props.peer, q) ?? null) : null;
  };
  const waits = () => { const f = fit(); return f && f.untilMs !== null ? f : null; };
  /** No grant can carry a call: what the press leads to, said on the card; one that can only fail has no Ring to press. */
  const asks = () => {
    const r = callReadiness({ grant: props.actions.callGrant?.() ?? null, now: Date.now(), continuity: props.actions.callContinuity?.() === true, limitMinutes: props.actions.callLimitMinutes?.() ?? null, mostMinutes: props.actions.callMostMinutes?.() ?? null });
    return nodeRoutedAudio() && !r.ready && r.reason === 'no_grant' ? props.actions.callAsks?.() ?? null : null;
  };
  /** Known now, so there is no Ring to press: the reason, said on the card. */
  const never = () => props.actions.ringNever?.(props.peer, quote()) ?? null;
  const weekShort = () => (priceReady() && quote() ? props.actions.weeklyShort?.(props.peer, quote()!) ?? null : null);
  const cannotRing = () => asks()?.live === false || never() !== null;
  /** The app's own limit for this contact ends the call before its time. */
  const appShort = () => {
    const [left, f] = [props.actions.appLeftFor?.(props.peer) ?? null, fit()];
    return left !== null && f !== null && left < f.mostMsat ? left : null;
  };
  /** The app's own limit on everything it pays ends the call first: sooner than the contact's own. */
  const allShort = () => {
    const [left, f] = [props.actions.appAllLeft?.() ?? null, fit()];
    return left !== null && f !== null && left < f.mostMsat && left < (appShort() ?? Infinity) ? left : null;
  };
  // Offline: the phone icon still answers a press, with why and what to do, instead of doing nothing.
  const offlineOnly = () => props.offline === true && phoneGate() === null && !props.blocked && !props.actions.callActive();
  const [offlineSaid, setOfflineSaid] = createSignal(false);
  /**
   * A switched-off call button: the one true reason, for its label (a screen reader hears no
   * price for a call that cannot be placed). Null while the button works.
   */
  const offWhy = (): string | null => {
    if (!buttonOff() || props.actions.callActive()) return null;
    if (phoneGate() !== null) return phoneGate();
    if (props.blocked) return tr(props.actions.linkDown?.() ? 'callWaitsForConnection' : 'callWaitsForPayments');
    if (props.offline) return tr('caContactOfflineCannotRing', props.name);
    return why() ?? (noMinutePrice() ? tr('caMinutesNoPrice') : noMinutesPaid() ? tr('caMinutesOwnerSession')
      : quote() && cost() === null ? tr('uiSNodeDoesNotTakeCallsYet', possessive(props.name)) : null);
  };
  // From the Ring press until the call's own card is up (the box may take a moment to answer):
  // the call stays in view with Cancel. Nothing is said about payment before it is known.
  // Tied to its own Ring press: an attempt that ends (or was cancelled) clears only itself, never the next one.
  // Shared by every call button, so none starts a second one; only the button that started it shows it.
  // The engine's one Ring set-up: these buttons show its "Calling…" and Cancel only when the press was theirs.
  const me = `call-buttons-${++callButtonsSeq}`;
  const placing = (): RingSetup | null => props.actions.ringSetup?.() ?? null;
  const placingShown = () => placing()?.startedFrom === me;
  createEffect(on([() => props.peer, () => props.offline], () => setOfflineSaid(false), { defer: true }));
  const place = (media: CallMedia) => { const q = quote(); if (q && !off() && priceReady()) return props.actions.placeCallByRing(props.peer, media, q, me); };
  // Leaving this contact while its Ring still waits (before the call's own card) ends that attempt,
  // by the same one way as Cancel: nothing of it comes late on another contact's page.
  const leavePlacing = () => { const s = placing(); if (s && s.startedFrom === me) props.actions.cancelPlacing?.(s.id); };
  createEffect(on(() => props.peer, leavePlacing, { defer: true }));
  onCleanup(leavePlacing);
  /** Ring pressed: in view at once, until the call's card (or an approval, or a refusal) takes over. */
  const placeInView = (media: CallMedia) => {
    // While a set-up lives, a press starts nothing and changes nothing (the engine refuses it as well).
    if (placing()) return;
    void place(media);
  };
  // A call pays and rings someone, so one tap only asks: the call/video button
  // opens a small confirm with the price, and Ring places it. A mis-tap on the
  // header costs nothing.
  const [armed, setArmed] = createSignal<CallMedia | null>(null);
  let ringBtn: HTMLButtonElement | undefined;
  let wrap: HTMLDivElement | undefined;
  // Only another contact closes the confirm. A missed-call row hands its peer through a record
  // that is replaced when it is marked read (the click that opens the confirm can do that, by
  // focusing the window); the same peer again must not close what that click opened.
  createEffect(on(peerNow, () => setArmed(null), { defer: true }));
  // Never closes by itself while the price is fetched: only Cancel, outside, Escape, or a read that rules the call out.
  createEffect(() => { if (buttonOff()) setArmed(null); });
  const arm = (media: CallMedia) => {
    // While an attempt is placing: no confirm, nothing changed (its Cancel is the way out).
    if (placing()) return;
    if (buttonOff() && offlineOnly()) { setOfflineSaid(true); return; }
    if (buttonOff()) return;
    if (armed() === media) { disarm(false); return; }
    setArmed(media);
    if (nodeRoutedAudio()) {
      // Re-read the minutes consent for each opening, including after a node restart.
      const read = ++dialogRead;
      setRefreshing(true);
      setFailure(null);
      void props.actions.callQuote(props.peer).then((r) => {
        if (read !== dialogRead) return;
        if (r.ok) setQuote(r.value);
        // A price read pays nothing: the confirm says so, in the app's words.
        else setFailure({ error: r.error, plain: 'caCallPriceUnreadNothingPaid' });
        setRefreshing(false);
        queueMicrotask(() => { if (read === dialogRead && armed()) ringBtn?.focus(); });
      });
    } else queueMicrotask(() => ringBtn?.focus());
  };
  const disarm = (refocus = true) => {
    const media = armed();
    // Cancel drops only this opening's own re-read. The first price read is not
    // the dialog's: it keeps going, so a reopened confirm gets its price.
    if (refreshing()) dialogRead++;
    setRefreshing(false);
    setArmed(null);
    if (refocus && media) wrap?.querySelector<HTMLButtonElement>(`[data-call="${media}"]`)?.focus();
  };
  // Back from an approval asked for this contact's call: the Ring confirm opens again, once.
  createEffect(() => {
    const again = props.actions.ringAgainFor?.();
    if (props.callbackMedia || !again || again.peer !== props.peer) return;
    props.actions.ringAgainTaken?.();
    if (armed() !== again.media) arm(again.media);
  });
  createEffect(() => {
    if (!armed()) return;
    // Anything else pressed or focused (the contact name, settings, You, the
    // composer) dismisses the confirm: it must never sit, Ring enabled, over
    // another sheet or modal.
    const onOutside = (e: Event) => {
      const t = e.target as Node | null;
      if (t && wrap?.contains(t)) return;
      disarm(false);
    };
    for (const type of ['pointerdown', 'click', 'focusin']) document.addEventListener(type, onOutside, true);
    onCleanup(onEscape(() => disarm()));
    onCleanup(() => {
      for (const type of ['pointerdown', 'click', 'focusin']) document.removeEventListener(type, onOutside, true);
    });
  });
  const confirmHeading = (media: CallMedia) => tr(media === 'video' ? 'callConfirmVideo' : 'callConfirmAudio', props.name);
  // The cost lines carry their own Details on a node-routed call with a price: the route line goes in there.
  const costShown = () => priceReady() && !cannotRing() && nodeRoutedAudio() && quote()?.block_msat != null;
  const stunLine = () => <p class="hint" data-call-stun-source>{callStunLabel()}</p>;
  return (
    <>
    <div class="call-buttons" data-call-buttons ref={wrap}>
      <button type="button" class={props.callbackMedia ? "soft call-button" : "soft call-button icon-btn"} data-call={props.callbackMedia ?? 'audio'} data-call-back={props.callbackMedia ? '' : undefined} data-call-offline={offlineOnly() && buttonOff() ? '' : undefined} aria-disabled={offlineOnly() && buttonOff() ? 'true' : undefined} disabled={(buttonOff() && !offlineOnly()) || placing() !== null} aria-describedby={gateDescribed()} title={title()} aria-label={props.callbackMedia ? (cost() !== null ? tr('incomingCallBackCost', fmtAmount(cost()!, 'up')) + minuteSpoken() : tr('incomingCallBack')) : offWhy() ? `${tr('uiCall95', props.name, '')}. ${offWhy()}` : oneCost() ? `${tr('uiCall95', props.name, '')}. ${oneCost()}` : tr('uiCall95', props.name, cost() !== null ? tr('uiUpTo', fmtAmount(cost()!, 'up')) + minuteSpoken() : '')} aria-haspopup="dialog" aria-expanded={armed() === (props.callbackMedia ?? 'audio')} onClick={() => arm(props.callbackMedia ?? 'audio')}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" /></svg>
        <Show when={props.callbackMedia}>{tr('incomingCallBack')}</Show>
      </button>
      {/* Node-routed video, when this build has it: the same price and the same path as the audio. */}
      <Show when={!props.callbackMedia && nodeRoutedVideo()}>
      <button type="button" class="soft call-button icon-btn" data-call="video" disabled={buttonOff() || placing() !== null} aria-describedby={gateDescribed()} title={title()} aria-haspopup="dialog" aria-expanded={armed() === 'video'} onClick={() => arm('video')} aria-label={tr('uiVideoCall')}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="12" height="12" rx="2" /><path d="m15 10 6-3v10l-6-3z" /></svg>
      </button>
      </Show>
      {/* Video and meetings are app-to-app media: hidden while calls are node-routed (M6). */}
      <Show when={!props.callbackMedia && !nodeRoutedAudio()}>
      <button type="button" class="soft call-button icon-btn" data-call="video" disabled={buttonOff() || placing() !== null} aria-describedby={gateDescribed()} title={title()} aria-haspopup="dialog" aria-expanded={armed() === 'video'} onClick={() => arm('video')} aria-label={tr('uiVideoCall98', props.name, cost() !== null ? tr('uiUpTo', fmtAmount(cost()!, 'up')) : '')}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="12" height="12" rx="2" /><path d="m15 10 6-3v10l-6-3z" /></svg>
      </button>
      <button type="button" class="soft call-button icon-btn quiet" data-call="meeting" disabled={off()} aria-describedby={gateDescribed()} title={tr('uiStartAMeetingWithAndUpToMore', props.name, MAX_PARTICIPANTS - 2)} aria-label={tr('uiStartAMeetingWith', props.name)} onClick={() => props.actions.planMeeting(props.peer)}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0 1 12 0" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14a5 5 0 0 1 4 5" /></svg>
      </button>
      </Show>
      <Show when={armed()}>
        {(media) => (
          <div class="call-confirm" role="dialog" aria-label={confirmHeading(media())} data-call-confirm-box={media()}
            // A missed call's Call back opens under its row in the thread: keep the whole confirm in
            // view with the thread's own scroll (as the "N new" line does), also when its price and
            // lines arrive or the thread follows its bottom, until the person scrolls it themselves.
            ref={(el) => {
              if (!props.callbackMedia || typeof ResizeObserver === 'undefined') return;
              let stream: HTMLElement | null = null;
              let person = false;
              const fit = () => {
                if (person || !stream || !el.isConnected || getComputedStyle(el).position === 'fixed') return;
                const box = el.getBoundingClientRect(), view = stream.getBoundingClientRect();
                const down = Math.min(box.bottom - view.bottom, box.top - view.top);
                if (down > 0) stream.scrollTo?.({ top: stream.scrollTop + down });
              };
              const byPerson = () => { person = true; };
              const later = () => requestAnimationFrame(fit);
              const seen = new ResizeObserver(() => {
                if (!stream && (stream = el.closest<HTMLElement>('.stream'))) {
                  for (const type of ['wheel', 'touchmove', 'keydown']) stream.addEventListener(type, byPerson, { passive: true });
                  stream.addEventListener('scroll', later, { passive: true });
                }
                fit();
              });
              seen.observe(el);
              onCleanup(() => {
                seen.disconnect();
                for (const type of ['wheel', 'touchmove', 'keydown']) stream?.removeEventListener(type, byPerson);
                stream?.removeEventListener('scroll', later);
              });
            }}
            onKeyDown={(e) => {
              // Tab and Shift-Tab stay inside the confirm and wrap, as in the other sheets: focus starts
              // on Ring, the last control, and leaving the box closes it, so Cancel was out of reach.
              // Each step is made here, since WebKit's own Tab order can skip buttons.
              if (e.key !== 'Tab') return;
              const controls = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary, a[href]')];
              e.preventDefault();
              if (controls.length === 0) return;
              const at = controls.indexOf(document.activeElement as HTMLElement);
              const next = at < 0 ? (e.shiftKey ? controls.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + controls.length) % controls.length;
              controls[next].focus();
            }}>
            <p class="call-confirm-text">
              <strong>{confirmHeading(media())}</strong>
              {/* A node-routed call with a minute price says it all in its one cost line below. */}
              <Show when={priceReady() && cost() !== null && !(nodeRoutedAudio() && quote()?.block_msat != null && quote()?.reservation_max_msat != null)}>{' '}<TestMoneyMark /> <span class="hint">{tr('uiUpTo105')} {fmtAmount(cost()!, 'up')}{tr('uiNothingIsPaidUntilYouPressRing')}</span></Show>
            </p>
            <Show when={!priceReady() || fetching()}><p class="hint" role="status" data-call-fetching={fetching() ? '' : undefined}>{why() ?? tr('callFetchingPrice')}</p></Show>
            <Show when={nodeRoutedAudio()}>
              <CallReadyLine asks={asks()} grant={props.actions.callGrant?.() ?? null} continuity={props.actions.callContinuity?.() === true} limitMinutes={props.actions.callLimitMinutes?.() ?? null} mostMinutes={props.actions.callMostMinutes?.() ?? null} />
            </Show>
            <Show when={priceReady() && never()}>{(w) => <p class="hint" role="status" data-call-never>{w()}</p>}</Show>
            <Show when={priceReady() && !cannotRing() && nodeRoutedAudio() && quote()?.block_msat != null ? quote() : null}>{(q) => <>
              <MinutesConsent quote={q()} ringMsat={cost()} limitMinutes={props.actions.callLimitMinutes?.() ?? null} renews={props.actions.callHoldRenew?.() === true} mostMinutes={props.actions.callMostMinutes?.() ?? null}
                oneLine={betaSpendLimitsEnabled() || fit()?.minutes === props.actions.callMostMinutes?.() ? fit() : null} more={stunLine} />
              <Show when={allShort() !== null}><p class="hint" role="note" data-call-app-left={allShort()!}>{tr('callAppLeftShort', fmtAmount(allShort()!, 'down'))}</p></Show>
              <Show when={appShort() !== null && allShort() === null}><p class="hint" role="note" data-call-app-limit={appShort()!}>{tr('callAppLimitShort', props.name, fmtAmount(appShort()!, 'down'))}
                <Show when={props.actions.appLimitFor?.(props.peer, fit()!.mostMsat)}>{(go) => <>{' '}<button type="button" class="link" data-call-app-limit-change onClick={() => go()()}>{tr('callAppLimitChange')}</button></>}</Show>
              </p></Show>
              <Show when={weekShort()}>{(w) => <p class="hint" role="note" data-call-weekly-renew>{tr('callWeeklyRenew', fmtAmount(w().allowsMsat, 'down'), fmtAmount(w().mostMsat, 'up'))}</p>}</Show>
              <Show when={contactShort() && !waits() && !weekShort()}><p class="hint" role="note" data-call-contact-approve>{tr('callContactApproveFirst', props.name)}</p></Show>
            </>}</Show>
            <Show when={waits()} fallback={<Show when={velocity()}><p class="hint" role="status" data-call-velocity>{tr('caCallVelocityBeforeRing')}</p></Show>}>
              {(w) => <p class="hint" role="status" data-call-wait={w().why ?? ''}>{callWaitText(w(), props.name)}</p>}
            </Show>
            <Show when={priceReady() && !waits() && !cannotRing() && micLineFirst()}><p class="hint" data-call-mic-first>{tr('callMicFirst')}</p></Show>
            {/* The route finder's address is technical: only under Details, the cost's own when the card has one, so it shows one Details. */}
            <Show when={!costShown()}>
              <details class="quiet-detail" data-call-stun-detail>
                <summary>{tr('uiDetails')}</summary>
                {stunLine()}
              </details>
            </Show>
            <div class="call-confirm-actions">
              <button type="button" class="soft" data-call-confirm-cancel onClick={() => disarm()}>{tr('uiCancel')}</button>
              {/* A call that does not fit yet has no Ring to press: the line above says when it will. */}
              <Show when={!waits() && !cannotRing()}>
                <button ref={ringBtn} type="button" class="primary soft money" data-call-confirm={media()} disabled={off() || !priceReady() || velocity()} onClick={() => { if (off() || !priceReady() || velocity() || waits() || cannotRing()) return; const m = media(); setArmed(null); placeInView(m); }}>{tr('uiRing')}</button>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
    {/* Once, under the contact's own row: the call-back button on an ended call adds none. */}
    <Show when={!props.gateId ? phoneGate() : null}>
      {(words) => <p class="hint" role="status" id={gateId} data-call-phone-gate>{words()}</p>}
    </Show>
    <Show when={placingShown()}>
      <div class="call-confirm" role="status" aria-live="polite" data-call-placing>
        <p class="call-confirm-text"><strong>{tr('callPlacing', props.name)}</strong></p>
        <div class="call-confirm-actions">
          <button type="button" class="soft" data-call-placing-cancel onClick={() => { const s = placing(); if (s) props.actions.cancelPlacing?.(s.id); }}>{tr('uiCancel')}</button>
        </div>
      </div>
    </Show>
    <Show when={offlineSaid() && offlineOnly()}>
      <p class="hint" role="status" data-call-offline-why>{tr('callOfflineWhy', props.name, possessive(props.name))}</p>
    </Show>
    {/* Why the price could not be read: visible, since a phone has no hover for the title. */}
    <Show when={whyShown()}>
      {(words) => <p class="hint" role="status" id={whyId} data-call-why>{words()}</p>}
    </Show>
    </>
  );
}

/** Not ready for calls without a live grant that can carry one (`callReadiness`); never ready from a capability alone.
 *  Ready says nothing: the card's Ring is the sign, so the line shows only when it has a reason to give. */
function CallReadyLine(props: { asks: { words: string } | null; grant: NodeGrantSummary | null; continuity: boolean; limitMinutes: number | null; mostMinutes: number | null }) {
  const readiness = () => callReadiness({ grant: props.grant, now: Date.now(), continuity: props.continuity, limitMinutes: props.limitMinutes, mostMinutes: props.mostMinutes });
  const text = () => {
    const r = readiness();
    if (r.ready) return null;
    return r.reason === 'window_short' ? tr('caCallNotReadyWindowShort', r.minutesLeft)
      : r.reason === 'call_limit' ? tr('caCallNotReadyCallLimit') : props.asks?.words ?? tr('caCallNotReadyNoGrant');
  };
  return <Show when={text()}>{(t) => <p class="hint" role="status" data-call-ready="not-ready">{t()}</p>}</Show>;
}

/** What the card says about the far picture, when there is something to say. */
function videoStatusLine(status: VideoStatus | null | undefined): string | null {
  if (!status) return null;
  if (status.failed) return tr('caVideoUnavailable');
  if (status.peerVideo === false) return tr('caVideoPeerNoVideo');
  if (status.sendingPaused || status.peerPaused) return tr('caVideoPaused');
  if (!status.peerCamera) return tr('caVideoPeerCameraOff');
  return null;
}

/**
 * M6 consent before Ring: the callee's per-minute price and the most any node
 * may hold (240 minutes). The caller's node's own limit (`max_call_minutes`)
 * shows on its reservation once it rings, for the owner to confirm.
 */
/** How long the hold lasts, read from the hold itself: the most held divided by one minute's ceiling (price and routing). */
function holdLength(q: CallQuote, most: number | null = null): string {
  const minute = (q.block_msat ?? 0) + (q.block_max_routing_fee_msat ?? 0);
  // Never past the most a call may last: that hold also has room for the closing hangup.
  return callLength(minute > 0 ? Math.min(Math.floor((q.reservation_max_msat ?? 0) / minute), most ?? Infinity) : 0);
}
function callLength(minutes: number): string {
  if (minutes > 0 && minutes % 60 === 0) return minutes === 60 ? tr('callLimitHour') : tr('callLimitHours', String(minutes / 60));
  return tr('callLimitMinutes', String(minutes));
}

function MinutesConsent(props: { quote: CallQuote; ringMsat?: number | null; limitMinutes?: number | null; mostMinutes?: number | null; renews?: boolean; oneLine?: { minutes: number; mostMsat: number; parts: CallHoldParts } | null; more?: () => JSX.Element }) {
  /** The most a call may last here, where the host sized the hold to it; a hold for four hours is said as that. */
  const most = () => ((props.quote.reservation_max_msat ?? 0) < 240 * ((props.quote.block_msat ?? 0) + (props.quote.block_max_routing_fee_msat ?? 0)) ? props.mostMinutes ?? null : null);
  // What a call takes on this box: its call limit's minutes (price and routing) plus the ring.
  // This is what the call's approval is sized to, said as "at most" before Ring.
  // The first hold on this box, one figure with "at most X for N minutes" (`callFit`'s most): the
  // minutes at their whole ceiling, the offer and the closing hangup (`callHoldMsat`).
  const onThisBox = () => {
    const minutes = knownCallLimit(props.limitMinutes);
    if (minutes === null || props.ringMsat == null || props.quote.block_msat == null) return null;
    const msat = props.oneLine?.minutes === minutes ? props.oneLine.mostMsat : callHoldMsat(props.quote, minutes);
    return msat === null ? null : { minutes, msat };
  };
  // One line, per minute first. "At most" is the whole call's ceiling as the host binds it:
  // the ring (offer and hangup, with recovery: `ringMsat`) plus the consent's most held for the
  // minutes (`max_hold_msat` = `reservation_max_msat`), which renewals never raise.
  const whole = () => props.ringMsat != null && props.quote.reservation_max_msat != null ? props.ringMsat + props.quote.reservation_max_msat : null;
  // `more`: other lines for the card's one Details (the route), when no outer Details holds them.
  const rules = (more?: () => JSX.Element) => (
    <>
      <p class="hint" data-call-minute-price>{tr('uiCallMinutePrice', fmtAmount(props.quote.block_msat!, 'up'), fmtAmount(props.quote.block_max_routing_fee_msat ?? 0, 'up'))}</p>
      <Show when={props.quote.reservation_max_msat != null}>
        {/* The short promise up front; the full rules (limits, 4 hours) stay one tap away, word for word. */}
        <p class="hint" data-call-reservation-max>{tr('uiCallReservationShort', fmtAmount(props.quote.reservation_max_msat!, 'up'))}</p>
        <details class="quiet-detail" data-call-reservation-detail>
          <summary>{tr('uiDetails')}</summary>
          <p class="hint">{tr('uiCallReservationMax', fmtAmount(props.quote.reservation_max_msat!, 'up'), most() ? tr('callHoldMostHere', callLength(most()!)) : tr('callHoldMostAny'))}</p>
          {more?.()}
        </details>
      </Show>
      <Show when={props.quote.reservation_max_msat == null && more}>
        {(m) => <details class="quiet-detail" data-call-cost-detail><summary>{tr('uiDetails')}</summary>{m()()}</details>}
      </Show>
    </>
  );
  // No renewal agreed (the beta): the call lasts the box's own limit, so its true most is that one
  // line (`callFit`: price and routing for every minute, the offer and one closing); the rest under Details.
  const one = () => props.oneLine ?? null;
  return (<>
    <TestMoneyMark />
    <Show when={!one()} fallback={<>
      <p class="call-cost-line" data-call-cost-one={one()!.mostMsat}>{tr('callCostOne', fmtAmount(props.quote.block_msat!, 'up'), fmtAmount(one()!.mostMsat, 'up'), String(one()!.minutes))}</p>
      <Show when={isMobilePlatform()}><p class="hint" data-call-leave-note="before">{tr('callLeaveEndsHold')}</p></Show>
      <details class="quiet-detail" data-call-cost-detail>
        <summary>{tr('uiDetails')}</summary>
        {/* The parts of the line above, on its own price basis (routed, or a direct channel with no routing). */}
        <p class="hint" data-call-cost-parts data-call-cost-ring={one()!.parts.ringMsat} data-call-cost-routing={one()!.parts.routingMsat}>
          {one()!.parts.routingMsat > 0
            ? tr('callCostParts', fmtAmount(one()!.parts.routingMsat, 'up'), fmtAmount(one()!.parts.ringMsat, 'up'), String(one()!.minutes))
            : tr('callCostPartsDirect', fmtAmount(one()!.parts.ringMsat, 'up'), String(one()!.minutes))}
        </p>
        {rules()}
        {props.more?.()}
      </details>
    </>}>
    <Show when={whole()} fallback={rules(props.more)}>
      {(w) => (
        <>
          <p class="call-cost-line" data-call-cost-line={w()}>
            {/* Each minute's quoted routing allowance stays on the visible line: the minute price alone would understate a minute. */}
            {tr('callCostLine', (props.quote.block_max_routing_fee_msat ?? 0) > 0
              ? tr('callCostMinuteFee', fmtAmount(props.quote.block_msat!, 'up'), fmtAmount(props.quote.block_max_routing_fee_msat!, 'up'))
              : tr('callCostMinute', fmtAmount(props.quote.block_msat!, 'up')), fmtAmount(w(), 'up'), fmtAmount(props.ringMsat!, 'up'), holdLength(props.quote, most()))}
          </p>
          {/* A box that renews the hold lets the call go on past its call limit, up to the most above:
              there the box's figure is only the first hold's, and says so. */}
          <Show when={onThisBox()}>{(b) => <p class="hint" data-call-box-ceiling={b().msat} data-call-box-first={props.renews ? '' : undefined}>
            {props.renews ? tr('callBoxFirstHold', String(b().minutes), fmtAmount(b().msat, 'up'), fmtAmount(w(), 'up')) : tr('callBoxCeiling', String(b().minutes), fmtAmount(b().msat, 'up'))}
          </p>}</Show>
          <Show when={isMobilePlatform()}><p class="hint" data-call-leave-note="before">{tr('callLeaveEndsHold')}</p></Show>
          <details class="quiet-detail" data-call-cost-detail>
            <summary>{tr('uiDetails')}</summary>
            {rules()}
            {props.more?.()}
          </details>
        </>
      )}
    </Show>
    </Show>
  </>);
}

/** Refusals of a press to go on that pass by themselves: the press is offered again. */
const GO_ON_AGAIN = new Set(['grant_velocity', 'grant_rate_limited']);

/** Why the box did not make the call longer, as the middle of one sentence, from the host's code. */
function goOnRefusalWhy(code: string | null, name: string, box?: BoxBudgetView | null): string {
  switch (code) {
    case 'grant_recipient': case 'grant_no_envelope': return tr('callGoOnWhyContact', name);
    // The box's own day or week: said as such. A used approval inside a live weekly budget names
    // the day or week that has no room left, else the approval (`grantUsedHint` says what to do).
    case 'box_day_used': return tr('callGoOnWhyDay');
    case 'box_week_used': return tr('callGoOnWhyWeek');
    case 'grant_exhausted':
      if (box && box.week_left_msat < 1_000) return tr('callGoOnWhyWeek');
      if (box && box.day_left_msat < 1_000) return tr('callGoOnWhyDay');
      return tr('callGoOnWhyBudget');
    case 'grant_per_call': return tr('callGoOnWhyBudget');
    case 'grant_ended': return tr('callGoOnWhyApproval');
    case 'grant_velocity': case 'grant_rate_limited': return tr('callGoOnWhyFast');
    case 'call_renew_spending_closed': return tr('callGoOnWhyPaused');
    case 'call_total_cap': return tr('callGoOnWhyBoxCap');
    case 'call_liquidity_insufficient': case 'call_liquidity_unavailable': return tr('callGoOnWhyChannel');
    case 'call_renew_unsupported': return tr('callGoOnWhyUnsupported');
    case 'call_renew_past_agreed': return tr('callGoOnWhyAgreed');
    default: return tr('callGoOnWhyBox');
  }
}

/** A paste that holds a picture or file. WebKit often leaves `files` empty and lists it only under `items`. */
function pastesFile(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if ((data.files?.length ?? 0) > 0) return true;
  return [...(data.items ?? [])].some((item) => item.kind === 'file');
}

/**
 * M6: the running cost of an outgoing node-routed call, and its summary once
 * it ended. Every amount is the node's (its reservation on the call status);
 * a node without a reservation is described by its block receipts, "up to".
 */
function CallMinutesLine(props: { minutes: MinutesView; ended: boolean; confirm?: () => void; goOn?: () => void; inTotal?: boolean; name?: string; boxBudget?: BoxBudgetView | null }) {
  const m = () => props.minutes;
  const hold = () => m().reservation;
  // No renewal agreed before Ring (the beta): from two minutes before the held time ends, one line that
  // ticks to the second and, where the box can renew, one press to go on for that time again, with its
  // most. Nothing is paid past the held time without the press; nothing renews by itself.
  const endsAt = createMemo(() => (props.ended || m().renews ? null : callEndsAt(m())));
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (endsAt() === null) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(tick));
  });
  /** Milliseconds left in the held time, in the last two minutes only. */
  const soon = () => {
    const at = endsAt();
    if (at === null) return null;
    const left = at - now();
    return left <= ENDS_SOON_MS ? Math.max(0, left) : null;
  };
  /** m:ss, rounded up to the second, so the last second shows 0:01, never 0:00 while it runs. */
  const mss = (left: number) => duration(Math.ceil(left / 1000) * 1000);
  const goOnOffer = () => {
    const h = hold();
    // At the end itself (0:00) the node closes the call: no press is offered there.
    if (!props.goOn || props.ended || m().renews || !m().confirmed || m().stop || !h || h.closed || !soon()) return null;
    // The box renews only within the last two unpaid minutes; a lost answer leaves the end as agreed, with no second ask.
    if (h.max_call_minutes - m().blocks > 2 || m().goOnAnswer === 'unknown') return null;
    // A refusal that passes by itself (the breaker) may be pressed again; any other keeps the agreed end.
    const refusal = m().goOnAnswer === 'refused' ? m().goOnRefusal?.code ?? null : null;
    if (m().goOnAnswer === 'refused' && !(refusal && GO_ON_AGAIN.has(refusal))) return null;
    const adds = pressMinutes(h, pressAsk(m()), m().boxMostMinutes);
    // The last press this box can take (the call reaches the most minutes a call may last): said before it.
    return adds > 0 ? { adds, msat: adds * (h.per_block_msat + h.per_block_fee_msat), last: adds >= minutesLeftToGoOn(h, m().boxMostMinutes) } : null;
  };
  /** At the most minutes a call may last: no button, one true line instead. */
  const atCap = () => {
    const h = hold();
    return !!props.goOn && !props.ended && !m().renews && m().confirmed && !m().stop && !!h && !h.closed && soon() !== null && minutesLeftToGoOn(h, m().boxMostMinutes) === 0;
  };
  const refusedWhy = () => goOnRefusalWhy(m().goOnRefusal?.code ?? null, props.name ?? '', props.boxBudget);
  const goOnLine = () => (
    <>
      <Show when={soon() !== null ? { at: soon()! } : null}>
        {(s) => { const left = () => s().at; return (
          <div data-call-go-on>
            <p class="hint" role="timer" aria-live="off" data-call-ends-in={Math.ceil(left() / 1000)}>{tr('callEndsIn', mss(left()))}</p>
            <Show when={goOnOffer()}>
              {(o) => <>
                <Show when={o().last}><p class="hint" data-call-go-on-last>{tr('callGoOnLastTime')}</p></Show>
                <button type="button" class="primary money" data-call-go-on-press data-call-go-on-line={o().msat} data-call-go-on-minutes={o().adds} disabled={m().goingOn === true} onClick={() => props.goOn?.()}>{tr('callGoOnFor', String(o().adds), fmtAmount(o().msat, 'up'))}</button>
              </>}
            </Show>
            <Show when={atCap()}><p class="hint" role="status" data-call-go-on-cap>{tr('callGoOnAtCap')}</p></Show>
            <Show when={m().goOnAnswer === 'refused' && endsAt()}>
              {(at) => <>
                <p class="hint" role="status" data-call-go-on-refused={m().goOnRefusal?.code ?? ''}>{tr('callGoOnNot', refusedWhy(), clock(at()))}</p>
                {/* A used approval inside a live weekly budget: what to do next, as at a call's end. */}
                <Show when={m().goOnRefusal?.code === 'grant_exhausted' && props.boxBudget}>
                  <p class="hint" data-call-go-on-next>{grantUsedHint(props.boxBudget)}</p>
                </Show>
              </>}
            </Show>
            <Show when={m().goOnAnswer === 'unknown' && endsAt()}>
              {(at) => <p class="hint" role="status" data-call-go-on-unknown={m().goOnRefusal?.code ?? ''}>{tr(m().goOnRefusal?.code === 'call_go_on_pending' ? 'callGoOnPending' : 'callGoOnLost', clock(at()))}</p>}
            </Show>
          </div>
        ); }}
      </Show>
      {/* After the press: the new end and the most the minutes can cost in all (the hold; the offer was paid before), until the next two minutes. */}
      <Show when={soon() === null && m().goOnAnswer === 'gone_on' && endsAt() !== null && hold() ? { at: endsAt()!, most: hold()!.reserved_msat } : null}>
        {(g) => <p class="hint" role="status" data-call-gone-on>{tr('callGoneOnUntil', clock(g().at), fmtAmount(g().most, 'up'))}</p>}
      </Show>
    </>
  );
  return (
    <>
    {goOnLine()}
    <Switch>
      {/* The node's exact hold, under its own call limit: no minute is paid before the owner confirms it. */}
      <Match when={!props.ended && !m().confirmed && !m().stop && hold() && !hold()!.closed ? hold() : null}>
        {(h) => (
          <div data-call-minutes="confirm">
            <p class="hint" data-call-hold>{tr('uiMinutesHold', fmtAmount(h().reserved_msat, 'up'), String(h().max_call_minutes), fmtAmount(h().per_block_msat, 'up'), fmtAmount(h().per_block_fee_msat, 'up'))}</p>
            {/* What the host's renewal of this hold adds: the agreed minutes at its pinned price, within the most agreed before Ring. */}
            <Show when={m().renews && renewalMinutes(h(), m().renewMinutes ?? null, m().reservationMaxMsat, m().boxMostMinutes)}>
              {(adds) => <p class="hint" data-call-hold-renews>{tr('uiMinutesRenews', String(h().max_call_minutes), String(adds()), callLength(m().boxMostMinutes ?? 240))}</p>}
            </Show>
            <Show when={props.confirm && !m().autoConfirming}>
              {/* The call only connects once the hold is confirmed: say so next to the button, in plain words. */}
              <p class="hint" aria-live="polite" data-call-hold-needed>{tr('uiMinutesConfirmNeeded')}</p>
              <button type="button" class="primary money" data-call-minutes-confirm disabled={m().confirming} onClick={() => props.confirm?.()}>{tr('uiMinutesConfirmHold')}</button>
            </Show>
            <Show when={m().holdError}><p class="hint" role="status" data-call-hold-error>{m().holdError}</p></Show>
          </div>
        )}
      </Match>
      <Match when={props.ended && hold()}>
        {(h) => (
          // In the call's one total, the minutes' cost is not said again here: only what the node holds or released.
          <Show when={h().closed} fallback={<p class="hint" data-call-minutes="held">{props.inTotal ? tr('uiMinutesSummaryHeldOnly', fmtAmount(h().remaining_msat, 'up')) : tr('uiMinutesSummaryHeld', fmtAmount(h().spent_msat, 'up'), fmtAmount(h().remaining_msat, 'up'))}</p>}>
            <p class="hint" data-call-minutes="released">{props.inTotal ? tr('uiMinutesSummaryReleasedOnly', fmtAmount(h().released_msat, 'down')) : tr('uiMinutesSummaryReleased', fmtAmount(h().spent_msat, 'up'), fmtAmount(h().released_msat, 'down'))}</p>
          </Show>
        )}
      </Match>
      <Match when={props.ended && m().receiptsMsat > 0 && props.inTotal}>{null}</Match>
      <Match when={props.ended && m().receiptsMsat > 0}>
        <p class="hint" data-call-minutes="receipts">{tr('uiMinutesSummaryNoReservation', fmtAmount(m().receiptsMsat, 'up'))}</p>
      </Match>
      <Match when={props.ended}>{null}</Match>
      <Match when={hold()}>
        {(h) => (
          <>
            <p class="hint" data-call-minutes="running">
              {m().blocks > 0 || h().spent_msat > 0
                ? tr('uiMinutesRunning', fmtAmount(h().per_block_msat, 'up'), fmtAmount(h().per_block_fee_msat, 'up'), fmtAmount(h().spent_msat, 'up'), fmtAmount(h().remaining_msat, 'up'))
                : tr('uiMinutesReserved', fmtAmount(h().reserved_msat, 'up'))}
              <Show when={m().paying}>{' '}{tr('uiMinutesPaying')}</Show>
            </p>
            {/* The last paid minute is running (the node's call limit, or the hold's end): said before the call ends. */}
            <Show when={!m().stop && lastPaidMinute(m()) && soon() === null}>
              <p class="hint" role="status" data-call-time-warning>{tr('uiCallTimeLastMinute', String(m().blocks))}</p>
            </Show>
          </>
        )}
      </Match>
      <Match when={m().receiptsMsat > 0}>
        <p class="hint" data-call-minutes="running">{tr('uiMinutesNoReservation', fmtAmount(m().agreedBlockMsat, 'up'), fmtAmount(m().receiptsMsat, 'up'))}</p>
      </Match>
      <Match when={m().reservationMaxMsat !== null}>
        <p class="hint" data-call-minutes="reserving">{tr('uiMinutesReserving', fmtAmount(m().reservationMaxMsat!, 'up'))}</p>
      </Match>
    </Switch>
    </>
  );
}

/** The route label's words. They claim only what this call's key exchange has shown. */
/**
 * Phones only: leaving the app ends the call (see SILENCED_GRACE_MS). Said from the first
 * moment of a call until it ends, and not while the countdown's own line is showing.
 * While it rings, leaving does not end the call by that rule (it runs from the answer on),
 * so the line there only asks to keep the app open. From the answer on, that leaving ends
 * the call is said by the call sheet's own keep-open hint, not here; this adds only what
 * happens to money set aside, when this call has any. The box frees what is not used, not
 * at once, so the line never says "at once".
 */
export function callLeaveNote(v: CallView, phone: boolean): string | null {
  if (!phone || v.stopped) return null;
  if (['incoming', 'calling', 'ringing'].includes(v.phase)) return tr('callKeepOpen');
  if (!['connecting', 'live', 'reconnecting'].includes(v.phase)) return null;
  const held = !!v.minutes && (v.minutes.reservation !== null || (v.minutes.reservationMaxMsat ?? 0) > 0);
  return held ? tr('callLeaveHoldFreed') : null;
}

/**
 * The id of the countdown that started because the app left the screen, or null: one id per
 * countdown (its end time is part of it), so the notification is said once for each.
 */
export function callStoppingId(v: CallView): string | null {
  const s = v.stopped;
  return s && s.cause === 'background' && s.endsAt !== null && v.callId && v.peer ? `${v.peer}:${v.callId}:${s.endsAt}` : null;
}

/** Whether countdown `id` is still the one running at `nowMs`: the same call, the same leaving, and time left. */
export function callStoppingLive(v: CallView, id: string, nowMs: number): boolean {
  return callStoppingId(v) === id && v.stopped!.endsAt! > nowMs;
}

function sealLabel(state: SealState | null) {
  switch (state) {
    case 'setting_up': return 'caCallSealSettingUp' as const;
    case 'sealed': return 'caCallSealed' as const;
    case 'not_sealed': return 'caCallNotSealed' as const;
    default: return 'caNodeRoutedCallLabel' as const;
  }
}

/** The call card: incoming (accept/decline with price), ringing, live (mute, camera, duration, hang up), ended. */
/**
 * An ended call that she placed and nobody answered (no answer, declined, busy, never connected) can offer
 * "Write instead". The press closes the card, so it is offered only where Close itself is free to: not while a payment
 * of the call is still settling or unknown (the card's money line is read first), and not for a call the box is still closing.
 */
export function callWriteInstead(v: CallView): boolean {
  return v.phase === 'ended' && v.outgoing && v.liveAt === null && v.peer !== null && v.callId !== null && callCardSettled(v);
}

/**
 * Nothing of this call is still open: no payment settling or of unknown result, no call still open at the node,
 * the node's end confirmed (or never needed), no minute still being paid (`minutes.paying`), no minute payment
 * still unknown (`lostMinute` or `undeliveredMinute`, including after settle has cleared the hold), no hold
 * confirmation still with the host (`minutes.confirming`), and no hold still open or with money left in it
 * (`remaining_msat`, including once the node has marked the hold closed).
 */
export function callCardSettled(c: CallView): boolean {
  if (c.pendingCount > 0 || c.unknownCount > 0 || c.stuck) return false;
  if (c.close && c.close.status !== 'closed') return false;
  const minutes = c.minutes;
  if (minutes?.paying || minutes?.lostMinute || minutes?.undeliveredMinute || minutes?.confirming) return false;
  const hold = minutes?.reservation;
  if (hold && (!hold.closed || hold.remaining_msat > 0)) return false;
  return true;
}

/**
 * Goes to a person's chat. A chat that is already the one open is left as it is: opening it anew would build
 * its message field again and drop what she had typed there.
 */
export function openPeerKeepingDraft(current: TrackRef | null, peer: string, open: (next: TrackRef) => void): void {
  const id = peer.toLowerCase();
  if (current?.kind === 'peer' && current.id.toLowerCase() === id) return;
  open({ kind: 'peer', id });
}

export function CallPanel(props: {
  waiting?: boolean;
  /** This pairing's live weekly budget at the box (its day and week left): a used-up approval is then said as the box's day or week, or as Call again. */
  boxBudget?: BoxBudgetView | null;
  /** Reports the most answering costs as this card shows it, so a banner can say the same figure. */
  shownCeiling?: (peer: string, callId: string, msat: number | null | undefined) => void;
  answerBlocked?: boolean;
  /** A phone that cannot spend: Answer waits with these words, and Decline only stops the ring here. */
  answerGate?: string | null;
  /** Test-only: the app never passes it and reads the platform itself, the same check as the keep-open hint. */
  phone?: boolean;
  payment: JSX.Element;
  panelRef: (el: HTMLElement) => void;
  approvalOpen: boolean;
  approval: JSX.Element;
  spendingReady?: boolean;
  /** Why spending is not open, so the ringing card says the true reason. */
  spendBlock?: 'unset' | 'paused' | 'closed' | null;
  approveSpending?: () => void;
  blocked: boolean;
  /** M6: audio goes through both nodes; no direct connection, STUN or recovery notes. */
  routed?: boolean;
  seal?: SealState | null;
  words?: string[] | null;
  view: CallView;
  streams: { local: MediaStream | null; remote: MediaStream | null };
  /** Node-routed video: where the far picture is drawn, and what to say about it. */
  videoCanvas?: HTMLCanvasElement | null;
  videoStatus?: VideoStatus | null;
  nameOf: (id: string) => string;
  quote: (peer: string) => Promise<Outcome<CallQuote>>;
  /** `shown` is null only for a free answer (`freeReply`), which no price bounds. */
  accept: (shown: CallQuote | null) => void;
  decline: (shown: CallQuote) => void;
  /** Stop ringing here: nothing sent or paid. */
  ignore: () => void;
  /** Decline: the free declined hangup when both nodes take free replies, else the local Ignore. */
  refuse?: () => void;
  /** Our node and this caller's node both take free replies: Decline tells them, and Accept answers, at no cost. */
  freeReply?: boolean;
  hangup: () => void;
  mute: () => void;
  camera: () => void;
  dismiss: () => void;
  /** H2: ask the host again to end this call's admission. */
  closeAgain: () => void;
  /** H2: end the earlier call the host still holds open to this contact. */
  endStuck: () => void;
  callAgain: (peer: string, media: CallMedia, quote: CallQuote) => void;
  /** What is known about them now (`offlineWords`). */
  reach?: (peer: string) => Reach;
  /** Why "Call again" cannot ring with this price right now (the 10-minute spending window), or null. */
  ringShort?: (peer: string, quote: CallQuote) => string | null;
  /** Close this ended card and go to that chat's text field. Sends nothing. */
  writeInstead?: (peer: string) => void;
  /** A phone that cannot spend: Call again and Ring wait with this sentence (placing would be refused). */
  callGate?: string | null;
  /** M6 A2: confirm the node's hold for this outgoing call before its first minute is paid. */
  confirmMinutes?: () => void;
  goOnMinutes?: () => void;
  /** Opens the page where the call helper is chosen: Settings → General, on a phone You → Privacy. */
  openCallSettings?: () => void;
  /** The main card only: Escape quiets the ringtone of a ringing call, or closes a fully settled ended card. It never answers, pays or hangs up. */
  quietRing?: () => void;
  /** This incoming call's ringtone was quieted on this device (display only). */
  ringQuiet?: boolean;
  /** Why this call rings quietly without a press: "Ring ikke" is on, or the same person just rang. */
  quietWhy?: 'dnd' | 'repeat' | null;
  /** The main card only: turn on "Ring ikke" for an hour, from a ring that was just quieted. */
  doNotRingHour?: () => void;
}) {
  const [tick, setTick] = createSignal(Date.now());
  const nameId = createUniqueId();
  const answerGateId = createUniqueId();
  const statusId = createUniqueId();
  /** The price on Accept and Decline: a press pays at most this, and neither works without it. */
  const [shown, setShown] = createSignal<CallQuote | null>(null);
  const [noPrice, setNoPrice] = createSignal(false);
  const [again, setAgain] = createSignal<CallQuote | null>(null);
  const [againFailure, setAgainError] = createSignal<string | { error: unknown; peer: string } | null>(null);
  /** A failed read in words, from what is known now. */
  const againError = (): string | null => {
    const f = againFailure();
    if (f === null || typeof f === 'string') return f;
    return quoteProblemMessage(f.error, props.nameOf(f.peer), props.reach?.(f.peer)) ?? tr('caCallPriceUnreadNothingPaid');
  };
  createEffect(on(() => props.view.callId, () => { setAgain(null); setAgainError(null); }));
  const againGateId = createUniqueId();
  const offerAgain = async () => {
    const call = props.view.callId;
    const peer = props.view.peer;
    if (!peer) return;
    const q = await props.quote(peer);
    if (props.view.callId !== call || props.view.phase !== 'ended') return;
    if (q.ok && callCost(q.value) !== null && props.routed && ((q.value.block_msat ?? null) === null || (q.value.reservation_max_msat ?? null) === null)) setAgainError(tr('caMinutesNoPrice'));
    else if (q.ok && callCost(q.value) !== null && props.routed && q.value.minutes_payable !== true) setAgainError(tr('caMinutesOwnerSession'));
    else if (q.ok && callCost(q.value) !== null) {
      // Said before Ring, which would be refused for spending speed; never a looser check.
      const short = props.ringShort?.(peer, q.value) ?? null;
      if (short !== null) setAgainError(short);
      else setAgain(q.value);
    }
    else setAgainError(q.ok ? tr('uiTheirNodeDoesNotTakeCallsYet') : { error: q.error, peer });
  };
  let panel: HTMLElement | undefined;
  createEffect(on(() => props.view.phase === 'incoming' ? props.view.callId : null, (callId) => {
    if (!callId) return;
    queueMicrotask(() => {
      // Off the screen first: a waiting card already gone has no view left to read.
      if (panel?.isConnected && props.view.phase === 'incoming' && props.view.callId === callId) panel.focus();
    });
  }));
  createEffect(() => {
    // Also count down a phone call's stop while it is still connecting.
    if (!['live', 'reconnecting'].includes(props.view.phase) && !(props.view.stopped && props.view.stopped.endsAt !== null)) return;
    setTick(Date.now());
    const t = setInterval(() => setTick(Date.now()), 1000);
    onCleanup(() => clearInterval(t));
  });
  createEffect(on(() => (props.view.phase === 'incoming' ? props.view.callId : null), (callId) => {
    setShown(null);
    setNoPrice(false);
    const peer = props.view.peer;
    if (callId && peer) void props.quote(peer).then((r) => {
      // A waiting card can be gone by now, and its view with it.
      if ((props.view as CallView | undefined)?.callId !== callId) return;
      if (r.ok && answerCost(r.value) !== null) setShown(r.value);
      else setNoPrice(true);
    });
  }));
  const v = () => props.view;
  /** The most answering costs, as the ringing card says it; null when it says no figure. */
  const answerCeiling = () => v().phase === 'incoming' && !props.freeReply && shown() ? answerCost(shown()!) : null;
  /** What taking this call can cost in all, as the engine hands it to the host with the answer. */
  const takeMost = () => calleeMost(shown(), props.freeReply === true);
  /** As above for a banner: the figure, `null` once the card is known to show none, `undefined` while it reads. */
  const bannerCeiling = (): number | null | undefined => {
    if (v().phase !== 'incoming') return undefined;
    if (props.freeReply) return null;
    const most = answerCeiling();
    if (most !== null) return most;
    return noPrice() ? null : undefined;
  };
  createEffect(() => { const id = v().callId; const peer = v().peer; const most = bannerCeiling(); if (id && peer) props.shownCeiling?.(peer, id, most); });
  /** The owner's own name for them, or Unknown contact: never a remote claim or an id on the card. */
  const person = () => callPersonName(v().peer);
  const who = () => person().name;
  const endLine = () => callEndLine(v(), who());
  /**
   * An ended card Escape may close: nothing settling or of unknown result, no call still open at the node,
   * the node's end confirmed (or never needed), no minute still being paid (`minutes.paying`), no minute
   * payment still unknown (`lostMinute` or `undeliveredMinute`, including after settle has cleared the hold),
   * no hold confirmation still with the host (`minutes.confirming`, including once settle has cleared the hold),
   * and no hold still open or with money left in it (`remaining_msat`, including once the node has marked the hold closed).
   * Otherwise only Close or End that call.
   */
  const escapeMayClose = () => callCardSettled(v());
  // Escape on the main card: a ringing call goes quiet (the card stays, both buttons still work);
  // an ended card closes once it is fully settled. Calling, connecting and live calls ignore it.
  createEffect(() => {
    if (!props.quietRing) return;
    const phase = v().phase;
    if (props.approvalOpen) return;
    // It sounds until quieted by hand, by "Ring ikke" or as a repeat: a sheet with the focus gives it Escape only then.
    if (phase === 'incoming' && !v().silenced) onCleanup(onEscape(() => props.quietRing?.(), () => !props.ringQuiet && !props.quietWhy));
    else if (phase === 'ended' && escapeMayClose()) onCleanup(onEscape(() => props.dismiss()));
  });
  /** What the card shows: interrupted node-routed media reads as Reconnecting (display only; the engine stays live). */
  const cardPhase = () => shownPhase(v());
  /** Before the call is answered: Calling, Ringing or Connecting. */
  const preLive = () => ['calling', 'ringing', 'connecting'].includes(v().phase);
  /** The node's hold waits for the owner's confirm (the first case of CallMinutesLine): it stays on the card. */
  const holdNeedsConfirm = () => {
    const m = v().minutes;
    return !!m && !m.confirmed && !m.stop && !!m.reservation && !m.reservation.closed;
  };
  /** The M6 paid-minutes line is on the card (same condition as its render below). */
  const minutesShown = () => !!(props.routed && v().outgoing && v().minutes);
  /** After the call: a minutes line is on the card (as `CallMinutesLine` renders one), so the signal summary may point to it. */
  const minutesLineEnded = () => {
    const m = v().minutes;
    return minutesShown() && !!m && (m.reservation !== null || m.receiptsMsat > 0);
  };
  /**
   * After the call, with nothing of unknown outcome: the signals and the minutes are said as one "up to" total.
   * A minute still being paid, or whose payment is unknown or undelivered, is in no figure of it: no total then.
   */
  const minuteUnresolved = () => {
    const m = v().minutes;
    return !!m && (m.paying || m.lostMinute || m.undeliveredMinute || m.stop?.code === 'payment_unknown');
  };
  /** A minute whose payment result is open (in flight, lost or unknown): the most cautious line wins over an undelivered one. */
  const minuteOpen = () => {
    const m = v().minutes;
    return !!m && (m.paying || m.lostMinute || m.stop?.code === 'payment_unknown');
  };
  /**
   * What was paid for certain: the receipts' prices, plus an undelivered minute's settled price when the host reported it
   * (only a paid-not-delivered answer records it, so it stays settled money however that minute is resolved later).
   */
  const paidFloor = () => (v().paidFloorMsat ?? 0) + (v().minutes?.undeliveredPaidMsat ?? 0);
  const totalShown = () => v().phase === 'ended' && minutesLineEnded() && v().unknownCount === 0 && !minuteUnresolved() && callTotalMsat(v()) > 0;
  /**
   * The ended call can cost nothing more, on positive evidence only: no signal payment in flight or unknown,
   * the host confirmed it ended every admission (`closed`; not yet started, closing, refused or unknown never count),
   * and any minutes hold is closed at the node with nothing left in it (unresolved minute payments stay in `remaining_msat`).
   * Without that evidence (a peer-closed call, minutes with no reservation) the card says nothing rather than too much.
   */
  const nothingMore = () => {
    const c = v();
    if (c.phase !== 'ended' || c.callId === null || c.stuck || c.pendingCount > 0 || c.unknownCount > 0) return false;
    if (c.close?.status !== 'closed') return false;
    const m = c.minutes;
    if (!m) return true;
    const hold = m.reservation;
    return !m.paying && !!hold && hold.closed && hold.remaining_msat === 0;
  };
  return (
    <Show when={v().phase !== 'idle' || props.approvalOpen}>
      <aside ref={el => { panel = el; props.panelRef(el); }} tabindex="-1" class="call-panel" data-call-panel={cardPhase()} data-call-main={props.quietRing ? '' : undefined} data-call-approval-open={props.approvalOpen ? '' : undefined} role="dialog"
        aria-label={props.approvalOpen ? tr('uiCallSpendingApproval') : undefined}
        aria-labelledby={props.approvalOpen ? undefined : nameId}
        aria-describedby={props.approvalOpen ? undefined : statusId}>
        <Show when={!props.approvalOpen || v().phase !== 'idle'}>
          <CallSheetHead view={v()} name={who()} known={person().known} initials={person().initials} nameId={nameId} statusId={statusId} now={tick()} />
        </Show>
        <Show when={v().phase === 'incoming' && !v().silenced}>
          <Switch>
            <Match when={props.quietWhy === 'dnd'}><p class="hint" role="status" data-call-ring-quiet>{tr('callRingQuietDoNotRing')}</p></Match>
            <Match when={props.quietWhy === 'repeat'}><p class="hint" role="status" data-call-ring-quiet>{tr('callRingQuietRepeat', who())}</p></Match>
            <Match when={props.ringQuiet}><p class="hint" role="status" data-call-ring-quiet>{tr('callRingSilenced')}</p></Match>
          </Switch>
        </Show>
        <Show when={props.waiting && props.answerBlocked && v().phase === 'incoming'}><p class="hint">{tr('incomingWaiting')}</p></Show>
        <Show when={noPrice() && !props.freeReply && v().phase === 'incoming'}><p class="hint" role="status" data-call-answer-price>{tr('caCallAnswerNoPrice')}</p></Show>
        {/* Who pays, and the most the whole call can cost the one who takes it, in one line outside Details. Never "free": a free
            answer still leaves a hangup and a reconnect to pay. The host holds every paid signal of the call to this figure. */}
        <Show when={v().phase === 'incoming' && !v().silenced}>
          <Show when={takeMost()} fallback={<Show when={props.freeReply && noPrice()}><p class="hint" data-call-answer-says>{tr('callWhoPaysUnread', who())}</p></Show>}>
            {(m) => <div><p class="hint" data-call-answer-says>{tr('callWhoPays', who(), fmtAmount(m(), 'up'))}</p><TestMoneyMark /></div>}
          </Show>
        </Show>
        {/* Decline is free: a free reply that tells them when both nodes take one, else the local ignore whose ring runs out by itself. */}
        <Show when={v().phase === 'incoming' && !v().silenced}>
          <p class="hint" data-call-decline-note>{tr(props.freeReply ? 'caCallDeclineToldNote' : 'caCallDeclineFreeNote')}</p>
        </Show>
        {/* Spending is agreed when the device is paired. If it is not open now, the ringing card says why in plain words:
            never set up, paused, or set up but not approved right now. The way to approve sits in the card's one Details,
            after Answer and Decline, never a spending form over the ringing card. Approving cannot lift a pause, so a paused
            card offers none. */}
        {/* Answer was pressed and the system is asking for the microphone: said, so the card is not just "connecting". */}
        <Show when={v().phase === 'connecting' && v().micWait}>
          <p class="hint" role="status" data-call-mic-wait>{tr('callMicWait')}</p>
        </Show>
        {/* The microphone was refused while it still rings: where to allow it, then Answer again (or Decline). */}
        <Show when={v().phase === 'incoming' && v().mediaDenied}>
          <MicAccessNote media={v().media} />
        </Show>
        <Show when={v().phase === 'incoming' && props.spendingReady === false}>
          <p class="hint" role="status" data-call-spend-needed>
            {tr(props.spendBlock === 'paused' ? 'callSpendingPaused' : props.spendBlock === 'closed' ? 'caAnswerNeedsSpendingApproval' : 'callNotSetUp')}
          </p>
        </Show>
        {props.approval}
        {/* No surprise camera: before Accept, a video call says the camera comes on, and how to turn it off. */}
        <Show when={v().phase === 'incoming' && v().media === 'video'}>
          <p class="hint" data-call-camera-notice>{tr('uiIncomingVideoCameraNote')}</p>
        </Show>
        {/* Across networks a call needs a STUN server: said where it matters, while a call is being set up or has failed to connect. */}
        <Show when={!props.routed && (['calling', 'ringing', 'connecting'].includes(v().phase) || (v().phase === 'ended' && (v().reason === 'failed' || v().reason === 'timeout')))}>
          <CallNetworkNote onOpenSettings={props.openCallSettings} />
        </Show>
        {/* While reconnecting: what is happening, and when the call ends if it does not come back (display only). */}
        <Show when={cardPhase() === 'reconnecting'}>
          <p class="hint" role="status" data-call-reconnecting>
            {tr('uiConnectionLostReconnecting')}
            <Show when={shownDropAt(v()) !== null}>{' '}{tr('uiIfItIsnTBackIn')} <span data-call-drop-in>{Math.max(0, Math.ceil((shownDropAt(v())! - tick()) / 1000))}</span> {tr('uiSTheCallEnds')}</Show>
            <Show when={v().recoveryUsedBefore}>{' '}{tr('uiThisCallAlreadyUsedItsOneRecoveryWaiting')}</Show>
          </p>
        </Show>
        <Show when={v().media === 'video' && (v().phase === 'live' || v().phase === 'connecting' || v().phase === 'reconnecting')}>
          <CallVideoStage
            panel={() => panel}
            cameraOff={!v().camera}
            remote={<Show when={props.videoCanvas} fallback={<MediaView stream={props.streams.remote} video muted={false} kind="remote" />}>
              {(canvas) => { canvas().classList.add('call-video', 'remote'); canvas().dataset.callMedia = 'remote'; return <>{canvas()}</>; }}
            </Show>}
            self={<>
              <MediaView stream={props.streams.local} video muted kind="local" />
              <span class="call-self-label" data-call-self-label>{v().camera ? tr('uiYou') : `${tr('uiYou')} · ${tr('uiCallSelfCameraOff')}`}</span>
            </>}
          />
        </Show>
        <Show when={props.routed && v().media === 'video' && videoStatusLine(props.videoStatus)}>
          {(line) => <p class="hint" role="status" data-call-video-status>{line()}</p>}
        </Show>
        <Show when={v().media === 'audio'}>
          <MediaView stream={props.streams.remote} video={false} muted={false} kind="remote" />
        </Show>
        {/* One mark for what this call cost or costs, wherever its lines stand on the card. */}
        <Show when={v().paidMsat > 0 || v().pendingMsat > 0 || v().unknownMsat > 0 || minutesShown()}><TestMoneyMark /></Show>
        {/* The host reports each signal's ceiling, not settled fees: after the call, "up to" is the honest total. */}
        <Show when={v().phase === 'ended'} fallback={
          <Show when={v().paidMsat > 0 && !minutesShown() && !preLive()}>
            <p class="hint" data-call-paid>{tr('uiSignalCostCap')} {fmtAmount(v().paidMsat, 'up')} {tr('uiIncludesMaximumRoutingFeesSettledAmountMayBe')}</p>
          </Show>
        }>
          <Switch>
            {/* A minute's payment result is not known: no cost is known. Only what is certain is said, as a floor. */}
            <Match when={minuteOpen()}>
              <p class="hint" data-call-paid="unknown">{paidFloor() > 0
                ? tr('uiCallCostUnknownAtLeast', fmtAmount(paidFloor(), 'down'))
                : tr('uiCallCostUnknown')}</p>
            </Match>
            {/* Only an undelivered minute is open: it was paid (known money), its delivery is not confirmed. */}
            <Match when={minuteUnresolved()}>
              <p class="hint" data-call-paid="undelivered">{paidFloor() > 0
                ? tr('uiCallCostUndeliveredAtLeast', fmtAmount(paidFloor(), 'down'))
                : tr('uiCallCostUndelivered')}</p>
            </Match>
            {/* Something is still in flight: never "paid nothing" (or a final total) until it settles. */}
            <Match when={totalShown() && v().pendingCount > 0}>
              <p class="hint" data-call-paid="pending">{tr('uiCallTotalSettling', fmtAmount(callTotalMsat(v()), 'up'))}</p>
            </Match>
            <Match when={totalShown()}>
              <p class="hint" data-call-paid="settled">{tr('uiCallTotalSettled', fmtAmount(callTotalMsat(v()), 'up'))}</p>
            </Match>
            <Match when={v().pendingCount > 0}>
              <p class="hint" data-call-paid="pending">
                {v().paidMsat > 0 ? tr('uiThisCallPaidUpToSoFar', fmtAmount(v().paidMsat, 'up')) : ''}
                {v().unknownCount > 0 ? tr('uiCheckPendingResult', v().unknownCount === 1 ? tr('uiOneSignalSResultIsNotKnownYet') : tr('uiSignalsResultsAreNotKnownYet', v().unknownCount)) : ''}
                {v().pendingCount === 1 ? tr('uiAPaymentForThisCallIsStillSettling') : tr('uiPaymentsForThisCallAreStillSettling', v().pendingCount)}{tr('uiUpTo126')} {fmtAmount(v().pendingMsat, 'up')}{tr('uiTheTotalUpdatesWhen')} {v().pendingCount === 1 ? tr('uiItFinishes') : tr('uiTheyFinish')}{minutesLineEnded() ? tr('uiMinutesCountedApart') : tr('uiMediaWasNotBilled')}
              </p>
            </Match>
            <Match when={v().unknownCount > 0}>
              <p class="hint" data-call-paid="unknown">
                {v().paidMsat > 0 ? tr('uiThisCallPaidUpTo', fmtAmount(v().paidMsat, 'up')) : tr('uiNoPaymentFromThisCallIsConfirmed')}{' '}
                {v().unknownCount === 1 ? tr('uiOneSignalSResultIsNotKnownYet') : tr('uiSignalsResultsAreNotKnownYet', v().unknownCount)} {tr('uiUpTo133')} {fmtAmount(v().paidMsat + v().unknownMsat, 'up')} {tr('uiInAllIf')} {v().unknownCount === 1 ? tr('itPronoun') : tr('theyPronoun')} {minutesLineEnded() ? tr('uiWentThroughCheckPendingResultMinutesApart') : tr('uiWentThroughCheckPendingResultMediaWasNot')}
              </p>
            </Match>
            <Match when={v().paidMsat > 0}>
              <p class="hint" data-call-paid="settled">{tr('uiThisCallPaidUpTo136')} {fmtAmount(v().paidMsat, 'up')}{minutesLineEnded() ? tr('uiEachSignalSPricePlusItsRoutingFeeMinutesApart') : tr('uiEachSignalSPricePlusItsRoutingFee')}</p>
            </Match>
            {/* A call that started (it has an id) and paid nothing; pre-flight refusals already say "Nothing was paid". */}
            <Match when={v().callId !== null}>
              <p class="hint" data-call-paid="nothing">{tr('uiThisCallPaidNothing')}</p>
            </Match>
          </Switch>
        </Show>
        <Show when={v().phase === 'ended' ? v().connection : null}>
          {(connection) => <p class="hint" data-call-connection>{tr('uiConnection')} {connection().local === 'srflx' ? 'srflx(STUN)' : connection().local} {tr('uiLocal140')} {connection().remote === 'srflx' ? 'srflx(STUN)' : connection().remote} {tr('uiRemote')}</p>}
        </Show>
        <Show when={v().phase === 'ended' && v().mediaDenied}>
          <MicAccessNote media={v().media} />
        </Show>
        <Show when={v().phase === 'ended' && !v().mediaDenied}>
          {/* The plain, cause-specific line is the status under the name; the host's or node's own words only under Details. */}
          <Show when={endLine().detail}>
            {(detail) => <details class="quiet-detail" data-call-end-detail>
              <summary>{tr('uiDetails')}</summary>
              <p class="hint">{detail()}</p>
            </details>}
          </Show>
          <Show when={!v().stuck ? v().minutes?.stop?.limit : null}>
            {(limit) => <p class="hint" data-call-budget-limit={limit().code}>
              {hostText(limit().message)}{' '}
              {limit().code === 'budget_exhausted' ? tr('caCallContactBudgetSettings')
                // The app for real bitcoin has a fixed day and no control for it: the host's line says so, and when it opens.
                : limit().code === 'ceiling_exhausted' ? (limit().opens_at_ms ? tr('caCallWeekLimitAgain') : mainnetBuild() ? '' : tr('caCallTotalBudgetSettings'))
                // "Call again" only when the host said when the week opens (its message then names the time).
                : limit().code === 'week_exhausted' ? (limit().opens_at_ms ? `${tr('caCallWeekLimitWait')} ${tr('caCallWeekLimitAgain')}` : tr('caCallWeekLimitWait'))
                : limit().code === 'grant_exhausted' ? grantUsedHint(props.boxBudget) : ''}
            </p>}
          </Show>
          <Show when={v().reason === 'failed' && !props.routed}>
            {/* A connectivity failure only ('failed': the connection closed, was lost, or never connected); no relay exists yet. No money claim here. */}
            <p class="hint" data-call-no-relay>{tr('uiSomeNetworksNeedARelayToConnectA')}</p>
          </Show>
        </Show>
        <Show when={v().phase === 'ended' && v().close && (v().close!.status !== 'closed' || !!v().close!.message) ? v().close : null}>
          {(close) => (<>
            <p class={close().status === 'refused' || close().status === 'unknown' ? 'err-note' : 'hint'} role={close().status === 'closing' ? 'status' : 'alert'} data-call-close={close().status}>
              {close().status === 'closing' ? tr('uiEndingTheCallAtYourNode') : softenError(close().message ?? '').summary}
            </p>
            {/* What the box said, when the line above is not its own words: under Details. */}
            <Show when={close().status !== 'closing'}><SoftDetail message={close().message} data="call-close" /></Show>
          </>)}
        </Show>
        {/* Display only: the browser reports no network. Recovery itself stays ICE-driven. */}
        <Show when={v().offline && v().phase !== 'ended' && v().phase !== 'idle'}>
          <p class="hint" role="status" data-call-offline>{tr('uiYouAreOfflineTheCallReconnectsByItself')}</p>
        </Show>
        {/* Phones: a call lives only while the app is in view. Said up front; the countdown below replaces it. */}
        <Show when={isMobilePlatform() && !v().stopped && (v().phase === 'connecting' || v().phase === 'live' || v().phase === 'reconnecting')}>
          <p class="hint" data-call-keep-open>{tr('caCallKeepOpenHint')}</p>
        </Show>
        {/* Phones, right under it: while it rings, that the app must stay open; once answered, what happens to money set aside
            if the call ends that way. The line above already says that leaving ends the call. */}
        <Show when={callLeaveNote(v(), props.phone ?? isMobilePlatform())}>
          {(text) => <p class="hint" data-call-leave-note>{text()}</p>}
        </Show>
        {/* Phones: the call is out of view or its microphone is silenced, and ends unless that clears; or it ended for that. */}
        <Show when={v().stopped}>
          {(stop) => (
            <p class="err-note" role={stop().endsAt === null ? 'alert' : 'status'} data-call-stopped={stop().cause}>
              {stop().endsAt === null
                ? tr(stop().cause === 'background' ? 'caCallStoppedBackground' : 'caCallStoppedMicrophone')
                : tr(stop().cause === 'background' ? 'caCallStoppingBackground' : 'caCallStoppingMicrophone', Math.max(0, Math.ceil((stop().endsAt! - tick()) / 1000)))}
            </p>
          )}
        </Show>
        <Show when={v().phase !== 'ended' && v().error && !(v().phase === 'incoming' && v().mediaDenied)}>
          {/* Only a recovery that could not start is framed as one (the call still waits); any other error (a camera, say) as it is. */}
          {/* Through softenError like any refusal: the host's words with no Danish go under Details. */}
          <p class="hint" data-call-error>{softenError(callErrorLine(v())).summary}</p>
          <SoftDetail message={callErrorLine(v())} data="call-error" />
        </Show>
        {/* M6: the call's paid minutes, from the node's own figures; after the call, what was paid and released.
            Before it is answered the running figures wait under Details, unless the node's hold needs the owner's confirm now. */}
        <Show when={props.routed && v().outgoing && v().minutes && (!preLive() || holdNeedsConfirm()) ? v().minutes : null}>
          {(m) => <CallMinutesLine minutes={m()} ended={v().phase === 'ended'} confirm={props.confirmMinutes} goOn={props.goOnMinutes} inTotal={totalShown()} name={v().peer ? props.nameOf(v().peer!) : ''} boxBudget={props.boxBudget} />}
        </Show>
        {/* Said only once nothing about this call can still be paid: every payment settled, the host closed it, and any minutes hold is settled. */}
        <Show when={nothingMore()}>
          <p class="hint" data-call-nothing-more>{tr('uiCallNothingMore')}</p>
        </Show>
        {props.payment}
        {/* M6 P3: after the call, the app's own record of it, to copy next to the node journal. Display only. */}
        <CallReportCopy view={v()} routed={!!props.routed} />
        {/* Said in words, not only by the pressed look: what the other person gets while the microphone or camera is off. */}
        <Show when={v().phase === 'live' || v().phase === 'connecting' || v().phase === 'reconnecting'}>
          <Show when={v().muted}><p class="hint" role="status" data-call-mic-off>{tr('uiMicOffNote')}</p></Show>
          {/* Not a quiet room: ten seconds of exact nothing, as from a wrong or unplugged microphone. */}
          <Show when={v().micSilent && !v().muted && shownPhase(v()) === 'live'}><p class="hint" role="status" data-call-mic-silent>{tr('callMicSilent')}{isMacOS() ? ` ${tr('callMicSilentMac')}` : ''}</p></Show>
          <Show when={v().media === 'video' && !v().camera}><p class="hint" role="status" data-call-camera-off>{tr('uiCameraOffNote')}</p></Show>
        </Show>
        <div class="call-actions">
          <Switch>
            <Match when={v().phase === 'incoming'}>
              {/* No price on either button: a paid Accept stays bounded by the quote read for it (`shown`); a free one needs none. Decline is free. */}
              <button type="button" class="primary soft money call-answer" data-call-accept aria-describedby={props.answerGate ? answerGateId : undefined} disabled={!!props.answerGate || props.blocked || props.answerBlocked || props.spendBlock === 'paused' || props.view.silenced || (!props.freeReply && !shown())} onClick={() => { const q = shown(); if (q || props.freeReply) props.accept(q); }}>{tr('uiAccept')}</button>
              {/* A phone that cannot spend could send no decline either: Dismiss stops the ring here, sends nothing,
                  and the caller's ring runs out to No answer. */}
              <Show when={props.answerGate} fallback={
                <button type="button" class="danger soft call-decline" data-call-decline data-call-ignore disabled={props.view.silenced} onClick={() => (props.refuse ?? props.ignore)()}>{tr('uiDecline')}</button>
              }>
                <button type="button" class="soft call-decline" data-call-decline data-call-ignore data-call-dismiss-local disabled={props.view.silenced} onClick={() => props.ignore()}>{tr('phoneCallDismiss')}</button>
              </Show>
              {/* The main card, a ring that sounds: Stop the sound is Escape for a mouse (the card stays, nothing is
                  answered or paid). Once quiet: "Ring ikke" for an hour, for the calls after this one. */}
              <Show when={props.quietRing && !v().silenced && !props.quietWhy}>
                <Show when={props.ringQuiet} fallback={<button type="button" class="soft" data-call-stop-sound onClick={() => props.quietRing?.()}>{tr('callStopSound')}</button>}>
                  <Show when={props.doNotRingHour}><button type="button" class="link" data-call-do-not-ring-hour onClick={() => props.doNotRingHour?.()}>{tr('callDoNotRingHour')}</button></Show>
                </Show>
              </Show>
            </Match>
            <Match when={v().phase === 'ended'}>
              <Show when={v().stuck}>
                <button type="button" class="soft money" data-call-end-stuck onClick={() => props.endStuck()}>{tr('uiEndThatCall')}</button>
              </Show>
              <Show when={v().close?.status === 'refused' && !v().stuck}>
                <button type="button" class="soft money" data-call-close-retry onClick={() => props.closeAgain()}>{tr('uiTryEndingItAgain')}</button>
              </Show>
              {/* Every ended call can be called again (same priced confirm), once nothing of it is still open or settling.
                  Not a call whose caller's held time ran out: it was their money, and the end line says they can call again. */}
              <Show when={!(v().calleeTimeUp && !v().outgoing) && v().callId !== null && v().peer !== null && (v().outgoing ? v().close?.status === 'closed' : (v().close === null || v().close!.status === 'closed')) && !v().stuck && v().pendingCount === 0 && v().unknownCount === 0}>
                <Show when={again()} fallback={<button type="button" class="soft" data-call-again disabled={props.blocked || !!props.callGate} aria-describedby={props.callGate ? againGateId : undefined} onClick={() => { if (!props.callGate) void offerAgain(); }}>{tr('uiCallAgain')}</button>}>
                  {(q) => <>
                    <Show when={props.routed && q().block_msat != null}><MinutesConsent quote={q()} /></Show>
                    {/* The same words as the first call's question, before the Ring that sets the money aside. */}
                    <Show when={(props.phone ?? isMobilePlatform()) && props.routed && q().block_msat != null && (q().reservation_max_msat ?? 0) > 0}><p class="hint" data-call-leave-note="before">{tr('callLeaveEndsHold')}</p></Show>
                    <button type="button" class="primary money" data-call-again-confirm disabled={props.blocked || !!props.callGate} aria-describedby={props.callGate ? againGateId : undefined} onClick={() => props.callAgain(v().peer!, v().media, q())}>{tr('uiRingUpTo')} {fmtAmount(2 * callCost(q())!, 'up')}</button>
                  </>}
                </Show>
                <Show when={againError()}><p class="hint" role="status">{againError()}</p></Show>
                <Show when={props.callGate}>{(words) => <p class="hint" role="status" id={againGateId} data-call-again-gate>{words()}</p>}</Show>
              </Show>
              {/* A call nobody answered: the next move is a message. The card lies over the text field, so the press closes it
                  (as Close would: nothing of the call is settling or unknown here) and goes to the field. It sends and pays nothing. */}
              <Show when={props.writeInstead && callWriteInstead(v())}>
                <button type="button" class="soft" data-call-write-instead onClick={() => props.writeInstead!(v().peer!)}>{tr('uiCallWriteInstead')}</button>
              </Show>
              <button type="button" class="soft" data-call-dismiss disabled={v().pendingCount > 0} title={v().pendingCount > 0 ? tr('uiClosesOnceThePaymentHasSettled') : undefined} onClick={() => props.dismiss()}>{tr('uiClose')}</button>
            </Match>
            <Match when={v().phase !== 'idle'}>
              <Show when={v().phase === 'live' || v().phase === 'connecting' || v().phase === 'reconnecting'}>
                <button type="button" class="soft" data-call-mute data-muted={v().muted ? '' : undefined} onClick={() => props.mute()}>{tr(v().muted ? 'uiUnmute' : 'uiMute')}</button>
                <Show when={v().media === 'video'}>
                  <button type="button" class="soft" data-call-camera aria-pressed={v().camera} onClick={() => props.camera()}>{tr('uiCamera')}</button>
                </Show>
              </Show>
              <button type="button" class="danger soft" data-call-hangup onClick={() => props.hangup()}>
                {v().recoveryError === RECOVERY_CLOSING ? tr('uiEndCall') : tr(callEndButtonKey(v()))}
              </button>
            </Match>
          </Switch>
        </div>
        <Show when={v().phase === 'incoming' ? props.answerGate : null}>
          {(words) => <p class="hint" role="status" id={answerGateId} data-call-answer-gate>{words()}</p>}
        </Show>
        {/* While it rings: Cancel, and what that costs (display only; the most Cancel can cost, when known). */}
        <CallRingingCost view={v()} routed={!!props.routed} />
        {/* M6: the honest label for a node-routed call, from ringing until it ends. It stays visible until the apps encrypt end to end. */}
        <Show when={props.routed && v().phase !== 'idle' && v().phase !== 'ended'}>
          {/* A video call says the boxes can see it too; a build with sealing on has no video, so its label is unchanged. */}
          <p class="hint" data-call-route="node" data-call-seal={props.seal ?? undefined}>{props.seal == null && v().media === 'video' ? tr('caNodeRoutedVideoLabel') : tr(sealLabel(props.seal ?? null))}</p>
          <Show when={import.meta.env.VITE_CALL_SEAL === 'sealed' && props.seal === 'sealed' && props.words?.length === 4 && props.words}>
            {(words) => <div data-call-words>
              <PairWords words={words()} />
              <p class="hint">{tr('caCallCompareWords')}</p>
            </div>}
          </Show>
        </Show>
        {/* A short card while the call lasts: the longer notes wait behind Details (display only; same texts and amounts). */}
        <Show when={v().phase !== 'ended' && (!props.routed || v().phase !== 'idle')}>
          <details class="quiet-detail" data-call-details>
            <summary>{tr('uiDetails')}</summary>
            {/* Spending not open on a ringing card: how to set it up or approve it, in this one Details (none for a pause). */}
            <Show when={v().phase === 'incoming' && props.spendingReady === false && props.spendBlock !== 'paused'}>
              <div data-call-setup-detail>
                <Show when={props.spendBlock !== 'closed'}><p class="hint">{tr('caAnswerNeedsSpendingApproval')}</p></Show>
                <button type="button" class="link" data-call-spend-approve disabled={props.blocked || v().silenced} onClick={() => props.approveSpending?.()}>{tr(props.spendBlock === 'closed' ? 'uiApproveSpending' : 'callSetUp')}</button>
              </div>
            </Show>
            {/* What answering can cost this owner, in words: the answer, their own hangup, and only a reconnect beyond that (each one signal, all-in).
                The whole of it is kept one tap away here; the card itself says only the answer's own figure. */}
            {/* Who this is when they are not a contact: the start of their key, for a deliberate check. */}
            <Show when={!person().known ? v().peer : null}>{(peer) => <p class="hint" data-call-unknown-key>{tr('callUnknownContactKey', shortFingerprint(peer()))}</p>}</Show>
            <Show when={answerCeiling()}>{(m) => <p class="hint" data-call-answer-cost>{tr('caCallAnswerCostNote', fmtAmount(m(), 'up'), fmtAmount(m() * CALLEE_SIGNALS, 'up'))}</p>}</Show>
            {/* The minutes stay one tap away until the call is answered. */}
            <Show when={props.routed && v().outgoing && v().minutes && preLive() && !holdNeedsConfirm() ? v().minutes : null}>
              {(m) => <CallMinutesLine minutes={m()} ended={false} confirm={props.confirmMinutes} goOn={props.goOnMinutes} name={v().peer ? props.nameOf(v().peer!) : ''} boxBudget={props.boxBudget} />}
            </Show>
            {/* Not on the ended card: it promises a recovery that can no longer happen. */}
            <Show when={!props.routed}>
              <p class="hint" data-call-recovery-note>{tr('uiTheConnectionMayRecoverOnItsOwnA')}</p>
            </Show>
            {/* With the paid minutes as the cost line, or before the call is answered, the signal cap is the detail.
                The caller's minutes are paid: never "media is not billed" next to them. */}
            <Show when={v().paidMsat > 0 && (minutesShown() || preLive())}>
              <p class="hint" data-call-paid>{tr('uiSignalCostCap')} {fmtAmount(v().paidMsat, 'up')} {tr(minutesShown() ? 'uiIncludesMaximumRoutingFeesMinutesApart' : 'uiIncludesMaximumRoutingFeesSettledAmountMayBe')}</p>
            </Show>
            <Show when={v().connection}>
              {(connection) => <p class="hint" data-call-connection>{tr('uiConnection')} {connection().local === 'srflx' ? 'srflx(STUN)' : connection().local} {tr('uiLocal140')} {connection().remote === 'srflx' ? 'srflx(STUN)' : connection().remote} {tr('uiRemote')}</p>}
            </Show>
          </details>
        </Show>
      </aside>
    </Show>
  );
}

const LEG_STATE: Record<LegState, string> = {
  get waiting() { return tr('caWaiting'); }, get placing() { return tr('caPreparing'); }, get ringing() { return tr('callRinging'); }, get incoming() { return tr('caRingingYou'); }, get connecting() { return tr('callConnecting'); }, get live() { return tr('callLive'); }, get reconnecting() { return tr('callReconnecting'); }, get ended() { return tr('caEnded'); }, get nolink() { return tr('caNoLink'); },
};

/**
 * Meetings: the planner (pick up to 3 contacts, all-in price before anyone is
 * rung), the invite card (join price), and the meeting itself (one tile per
 * other participant; a missing pair shows "No link" and the rest goes on).
 */
function MeetingPanel(props: {
  view: MeetingView;
  streams: { local: MediaStream | null; remote: Record<string, MediaStream> };
  plan: string[] | null;
  contacts: { id: string; name: string; meetings: boolean; connected: boolean }[];
  /** Our own node takes meeting legs. */
  nodeMeets: boolean;
  ownId: string;
  /** Money is not ready: nobody can be invited. */
  blocked: boolean;
  nameOf: (id: string) => string;
  quote: (peer: string) => Promise<Outcome<CallQuote>>;
  setPlan: (ids: string[] | null) => void;
  /** `quotes` are exactly the prices shown: the engine never pays above them. */
  invite: (ids: string[], media: CallMedia, quotes: ShownQuotes) => void;
  join: (quotes: ShownQuotes) => void;
  decline: (quotes: ShownQuotes) => void;
  leave: () => void;
  mute: () => void;
  camera: () => void;
  dismiss: () => void;
}) {
  // Read-only call quotes, read afresh each time the planner or an invite card
  // opens. What is shown is what binds: the engine pays at most these.
  // `undefined` = still reading, `null` = no call price.
  const [quotes, setQuotes] = createStore<Record<string, CallQuote | null | undefined>>({});
  let generation = 0;
  const refresh = (ids: string[]) => {
    const g = ++generation;
    setQuotes(reconcile(Object.fromEntries(ids.map((id) => [id, undefined]))));
    ids.forEach((id) => void props.quote(id).then((r) => { if (g === generation) setQuotes(id, r.ok ? r.value : null); }));
  };
  const planning = () => props.plan !== null && (props.view.phase === 'idle' || props.view.phase === 'ended');
  createEffect(on(planning, (open) => { if (open) refresh(props.contacts.map((c) => c.id)); }));
  // The planner is a dialog: focus moves in when it opens, and Escape cancels it (nobody is rung).
  // Keyed on the open/closed boolean only: toggling a participant changes the plan
  // but must not re-run this and pull focus away from the checkbox just pressed.
  const planOpen = createMemo(planning);
  createEffect(on(planOpen, (open) => {
    if (!open) return;
    queueMicrotask(() => document.querySelector<HTMLElement>('[data-meeting-panel="planning"] input:not(:disabled), [data-meeting-panel="planning"] [data-meeting-cancel]')?.focus());
    // Only while it is the top layer: Escape in Settings opened over it closes Settings, not the plan.
    onCleanup(onEscape(() => props.setPlan(null)));
  }));
  createEffect(on(() => (props.view.phase === 'invited' ? props.view.id : null), (id) => {
    if (id) refresh(untrack(() => props.view.roster).filter((x) => x !== props.ownId.toLowerCase()));
  }));
  const shown = (ids: string[]): ShownQuotes => Object.fromEntries(ids.map((id) => [id, quotes[id] ?? null]));
  const priced = (id: string) => { const q = quotes[id]; return !!q && callCost(q) !== null; };
  const contact = (id: string) => props.contacts.find((c) => c.id === id);
  // Only a connected contact whose node advertises meetings is ever rung with a leg.
  const meets = (id: string) => props.nodeMeets && contact(id)?.meetings === true;
  const pickable = (id: string) => !props.blocked && meets(id) && priced(id);
  const toggle = (id: string) => {
    const plan = props.plan ?? [];
    props.setPlan(plan.includes(id) ? plan.filter((x) => x !== id) : plan.length < MAX_PARTICIPANTS - 1 ? [...plan, id] : plan);
  };
  const planCost = () => (props.plan?.length && !props.blocked && props.plan.every(meets) ? inviteCost(props.plan.map((id) => quotes[id] ?? null)) : null);
  const joinPrice = () => joinCost(props.view.roster, props.ownId.toLowerCase(), shown(props.view.roster));
  const declinePrice = () => declineCost(props.view, shown(props.view.legs.map((l) => l.peer)));
  const price = (m: number | null) => (m === null ? '' : ` · ${sats(m, 'up')} ${satUnit(m, 'up')}`);
  const v = () => props.view;
  const host = () => (v().roster[0] ? props.nameOf(v().roster[0]) : '');
  const others = () => v().roster.slice(1).filter((id) => id !== props.ownId.toLowerCase()).map(props.nameOf).join(', ');
  return (
    <>
      <Show when={planning()}>
        <aside class="call-panel meeting-panel" data-meeting-panel="planning" role="dialog" aria-label={tr('caPlanAMeeting')}>
          <header><strong>{tr('caMeeting')}</strong><span class="who">{tr('caYouAndUpTo')}{' '}{MAX_PARTICIPANTS - 1}{' '}{tr('caContacts')}</span></header>
          <ul class="meeting-legs">
            <For each={props.contacts}>
              {(c) => (
                <li>
                  <label>
                    <input type="checkbox" data-meeting-pick={c.id} checked={props.plan?.includes(c.id) ?? false}
                      disabled={!pickable(c.id) || (!(props.plan?.includes(c.id)) && (props.plan?.length ?? 0) >= MAX_PARTICIPANTS - 1)}
                      onChange={() => toggle(c.id)} />
                    <span classList={{ muted: !pickable(c.id) }}>{c.name}</span>
                  </label>
                  <Switch>
                    <Match when={props.nodeMeets && !c.connected}><span class="hint" data-meeting-pick-note={c.id}>{' '}{tr('caNotConnected')}</span></Match>
                    <Match when={props.nodeMeets && !c.meetings}><span class="hint" data-meeting-pick-note={c.id}>{' '}{tr('caNeedsUpdate')}</span></Match>
                    <Match when={quotes[c.id] === undefined}><span class="hint" data-meeting-pick-note={c.id}>{' '}{tr('roomReadingPrice')}</span></Match>
                    <Match when={!priced(c.id)}><span class="hint" data-meeting-pick-note={c.id}>{' '}{tr('caDoesNotTakeCalls')}</span></Match>
                  </Switch>
                </li>
              )}
            </For>
          </ul>
          <Show when={!props.nodeMeets}><p class="hint" data-meeting-node-update>{tr('caYourNodeNeedsAnUpdateBeforeItCanHold590')}</p></Show>
          <Show when={props.blocked}><p class="hint" data-meeting-blocked>{tr('caPaymentsAreNotReadyYetSoNobodyCanBe')}</p></Show>
          <p class="hint" data-meeting-note>{tr('caYouRingEachPersonYouPickTheirCallPrice')}</p>
          <TestMoneyMark />
          <div class="call-actions">
            <button type="button" class="primary soft money" data-meeting-invite disabled={planCost() === null} onClick={() => props.invite(props.plan!, 'audio', shown(props.plan!))}
              aria-label={tr('caInviteExtra500', planCost() !== null ? tr('uiUpTo', fmtAmount(planCost()!, 'up')) : '')}>
              {tr('caInvite')}{price(planCost())}
            </button>
            <button type="button" class="soft" data-meeting-invite-video disabled={planCost() === null} onClick={() => props.invite(props.plan!, 'video', shown(props.plan!))}
              aria-label={tr('caVideoInvite', planCost() !== null ? tr('uiUpTo', fmtAmount(planCost()!, 'up')) : '')}>
              {tr('caVideoInvite597')}{price(planCost())}
            </button>
            <button type="button" class="soft" data-meeting-cancel onClick={() => props.setPlan(null)}>{tr('cancel')}</button>
          </div>
        </aside>
      </Show>
      <Show when={v().phase !== 'idle' && !planning()}>
        <aside class="call-panel meeting-panel" data-meeting-panel={v().phase} role="dialog" aria-label={tr('caMeetingPhase', tr(({ idle: 'caMeetingIdle', invited: 'caMeetingInvited', active: 'caMeetingActive', ended: 'caMeetingEndedPhase' } as const)[v().phase]))}>
          <header>
            <TestMoneyMark />
            <strong data-meeting-title>{v().phase === 'invited' ? tr('caMeetingInvite') : v().phase === 'ended' ? tr('caMeetingEnded') : tr('caMeetingPeople', v().roster.length)}</strong>
            <span class="who">{v().phase === 'invited' ? tr('caInvitesYouWith', host(), others() || tr('caNobodyElse')) : ''}</span>
          </header>
          <Show when={v().phase === 'active' || (v().phase === 'ended' && v().legs.length > 0)}>
            <ul class="meeting-legs">
              <For each={v().legs}>
                {(l) => (
                  <li data-meeting-leg={l.peer} data-leg-state={l.state}>
                    <strong>{props.nameOf(l.peer)}</strong> <span class="hint">{LEG_STATE[l.state]}{l.error && (l.state === 'nolink' || l.state === 'ended') ? ` · ${l.error}` : ''}</span>
                    <MediaView stream={props.streams.remote[l.peer] ?? null} video={v().media === 'video'} muted={false} kind="remote" />
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={v().phase === 'invited'}>
            <p class="hint" data-meeting-ignore>{tr('caIgnoreItNothingIsPaidAndTheInviteEnds')}</p>
          </Show>
          {/* Receipts carry each signal's ceiling, not settled fees: "up to" is the honest total. */}
          <Switch>
            {/* Something is still in flight: never "paid nothing" (or a final total) until it settles. */}
            <Match when={v().pendingCount > 0}>
              <p class="hint" data-meeting-paid="pending">
                {v().paidMsat > 0 ? tr('caPaidUpToSoFarForThisMeetingS', fmtAmount(v().paidMsat, 'up')) : ''}
                {v().unknownCount > 0 ? tr('uiCheckPendingResult', v().unknownCount === 1 ? tr('uiOneSignalSResultIsNotKnownYet') : tr('uiSignalsResultsAreNotKnownYet', v().unknownCount)) : ''}
                {v().pendingCount === 1 ? tr('caAPaymentForThisMeetingIsStillSettling') : tr('caPaymentsForThisMeetingAreStillSettling', v().pendingCount)}{tr('uiUpTo126')}{' '}{fmtAmount(v().pendingMsat, 'up')}{tr('uiTheTotalUpdatesWhen')}{' '}{v().pendingCount === 1 ? tr('uiItFinishes') : tr('uiTheyFinish')}{tr('caMediaIsNotBilled')}</p>
            </Match>
            <Match when={v().unknownCount > 0}>
              <p class="hint" data-meeting-paid="unknown">
                {v().paidMsat > 0 ? tr('caPaidUpToForThisMeetingSSignals', fmtAmount(v().paidMsat, 'up')) : tr('caNoPaymentForThisMeetingIsConfirmed')}{' '}
                {v().unknownCount === 1 ? tr('uiOneSignalSResultIsNotKnownYet') : tr('uiSignalsResultsAreNotKnownYet', v().unknownCount)}{' '}{tr('uiUpTo133')}{' '}{fmtAmount(v().paidMsat + v().unknownMsat, 'up')}{' '}{tr('uiInAllIf')}{' '}{v().unknownCount === 1 ? tr('itPronoun') : tr('theyPronoun')}{' '}{tr('caWentThroughCheckPendingResultMediaIsNotBilled')}</p>
            </Match>
            <Match when={v().paidMsat > 0}>
              <p class="hint" data-meeting-paid="settled">{tr('caPaidUpTo')}{' '}{fmtAmount(v().paidMsat, 'up')}{' '}{tr('caForThisMeetingSSignalsEachSignalSPrice')}</p>
            </Match>
            <Match when={v().phase === 'ended'}>
              <p class="hint" data-meeting-paid="nothing">{tr('caThisMeetingPaidNothing')}</p>
            </Match>
          </Switch>
          <Show when={v().phase === 'ended' && v().error}>
            <p class="hint" data-meeting-ended>{v().error}</p>
          </Show>
          <div class="call-actions">
            <Switch>
              <Match when={v().phase === 'invited'}>
                <button type="button" class="primary soft money" data-meeting-join disabled={props.blocked || joinPrice() === null} onClick={() => props.join(shown(v().roster))}
                  aria-label={tr('caJoinExtra506', joinPrice() !== null ? tr('uiUpTo', fmtAmount(joinPrice()!, 'up')) : '')}>
                  {tr('caJoin')}{price(joinPrice())}
                </button>
                <button type="button" class="soft" data-meeting-decline disabled={props.blocked || declinePrice() === null} onClick={() => props.decline(shown(v().roster))}
                  aria-label={tr('caDecline', declinePrice() !== null ? tr('uiUpTo', fmtAmount(declinePrice()!, 'up')) : '')}>
                  {tr('uiDecline')}{declinePrice() !== null ? tr('caUpTo', sats(declinePrice()!, 'up'), satUnit(declinePrice()!, 'up')) : ''}
                </button>
              </Match>
              <Match when={v().phase === 'active'}>
                <button type="button" class="soft" data-meeting-mute data-muted={v().muted ? '' : undefined} onClick={() => props.mute()}>{tr(v().muted ? 'uiUnmute' : 'uiMute')}</button>
                <Show when={v().media === 'video'}>
                  <button type="button" class="soft" data-meeting-camera aria-pressed={v().camera} onClick={() => props.camera()}>{tr('uiCamera')}</button>
                </Show>
                <button type="button" class="danger soft" data-meeting-leave onClick={() => props.leave()}>{tr('roomLeave')}</button>
              </Match>
              <Match when={v().phase === 'ended'}>
                <button type="button" class="soft" data-meeting-dismiss disabled={v().pendingCount > 0} title={v().pendingCount > 0 ? tr('uiClosesOnceThePaymentHasSettled') : undefined} onClick={() => props.dismiss()}>{tr('uiClose')}</button>
              </Match>
            </Switch>
          </div>
        </aside>
      </Show>
    </>
  );
}

/** Inline player for a voice note. Loads on first tap (read-only), then plays in place. */
/** Host error for a message whose file is not audio (act.rs NOT_A_VOICE_NOTE). */
const NOT_A_VOICE_NOTE = 'not a voice note';
const FILE_TOO_LARGE = 'file over 1.4 MB';
/** The response passed the read limit; the file's own size is unknown (act.rs). */
const FILE_RESPONSE_TOO_LARGE = 'response too large to load safely';
const FILE_NOT_STORED = 'not stored';

/** One native save dialog across all bubbles (host also guards). */
let saveDialogOpen = false;

type FileMeta = { filename: string; mime_type: string; size_bytes: number };

/** A received kind-200 file: size/type, optional safe image preview, Save via native dialog. */
function ReceivedFile(props: {
  id: string;
  name: string;
  voice?: (messageId: string) => Promise<string>;
  loadFile: (messageId: string) => Promise<VoiceBlob>;
  save: (messageId: string) => Promise<FileSaveResult>;
  /** Size read from the message's own payload, shown until the host says more. */
  sizeHint?: number;
}) {
  const [meta, setMeta] = createSignal<FileMeta | null>(null);
  const [err, setErr] = createSignal<'gone' | 'large' | 'response' | 'save' | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [saved, setSaved] = createSignal(false);
  const [preview, setPreview] = createSignal<string | null>(null);

  /** Fetch only for a likely safe image preview — never for voice, never for every bubble. */
  const loadPreview = async () => {
    if (props.voice || meta() || err() || preview()) return;
    if (!looksLikeSafeImageName(props.name)) return;
    setBusy(true);
    try {
      const blob = await props.loadFile(props.id);
      setMeta({ filename: blob.filename, mime_type: blob.mime_type, size_bytes: blob.size_bytes });
      const mime = safeImageMime(blob.mime_type);
      if (mime) setPreview(dataImageUrl(blob.data_b64, mime));
    } catch (e) {
      const s = String(e);
      if (s.includes(FILE_TOO_LARGE)) setErr('large');
      else if (s.includes(FILE_RESPONSE_TOO_LARGE)) setErr('response');
      else if (s.includes(FILE_NOT_STORED)) setErr('gone');
      // Other preview failures leave Save available.
    } finally {
      setBusy(false);
    }
  };

  onMount(() => { void loadPreview(); });

  const onSave = async () => {
    if (err() === 'large' || err() === 'response' || err() === 'gone' || busy() || saveDialogOpen) return;
    saveDialogOpen = true;
    setBusy(true);
    try {
      const r = await props.save(props.id);
      if (r.saved) {
        setSaved(true);
        setMeta({ filename: r.filename, mime_type: r.mime_type, size_bytes: r.size_bytes });
        if (err() === 'save') setErr(null);
      }
    } catch (e) {
      const s = String(e);
      if (s.includes(FILE_TOO_LARGE)) setErr('large');
      else if (s.includes(FILE_RESPONSE_TOO_LARGE)) setErr('response');
      else if (s.includes(FILE_NOT_STORED)) setErr('gone');
      else setErr('save');
    } finally {
      setBusy(false);
      saveDialogOpen = false;
    }
  };

  return (
    <div class="received-file" data-received-file={props.id}>
      <Show when={props.voice}>
        <VoiceNote id={props.id} name={props.name} load={props.voice!} />
      </Show>
      <Show when={!props.voice}>
        <span class="file-name" data-file-name>{props.name}</span>
      </Show>
      <Show when={preview()}>
        <img class="file-preview" data-file-preview src={preview()!} alt="" />
      </Show>
      <p class="file-meta" data-file-meta>
        <Show when={err() === 'large' || err() === 'response'} fallback={
          <Show when={meta()} fallback={busy() ? '…' : props.sizeHint !== undefined ? kb(props.sizeHint) : ''}>
            {(b) => <>{kb(b().size_bytes)} · {shortMime(b().mime_type)}</>}
          </Show>
        }>
          {err() === 'large' ? tr('caOver14MBNotSaved') : tr('caResponseTooLargeNotSaved')}</Show>
        <Show when={err() === 'gone'}>{' '}{tr('caNotStored')}</Show>
        <Show when={err() === 'save'}>{' '}{tr('caCouldNotSave')}</Show>
      </p>
      <Show when={err() !== 'large' && err() !== 'response' && err() !== 'gone'}>
        <button type="button" class="link" data-file-save disabled={busy() || saved()} onClick={() => void onSave()}>
          {saved() ? tr('caSaved641') : busy() ? '…' : tr('extraSave')}
        </button>
        {/* iOS saves with no dialog, into the app's folder in Files: say where. */}
        <Show when={saved() && appPlatform() === 'ios'}>{' '}<span class="hint" data-file-saved-where>{tr('caSavedInFiles')}</span></Show>
      </Show>
    </div>
  );
}

/**
 * A file that came as text (base64, a data: URI or a file record): a card with
 * its name and size and Save, never the payload itself. Save stays on this device.
 */
function AttachmentCard(props: { attachment: Attachment }) {
  const isImage = () => safeImageMime(props.attachment.mime ?? '') !== null;
  const name = () => props.attachment.name ?? (isImage() ? tr('fileImage') : tr('extraFile'));
  const [url, setUrl] = createSignal<string | null>(null);
  onCleanup(() => { const u = url(); if (u) URL.revokeObjectURL(u); });
  const onSave = (e: MouseEvent) => {
    if (url()) return;
    try {
      const bin = atob(props.attachment.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      // Always plain bytes: a sender-chosen type (text/html, image/svg+xml) would let the
      // webview render the file with this app's origin instead of saving it.
      const u = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      setUrl(u);
      (e.currentTarget as HTMLAnchorElement).href = u;
    } catch {
      e.preventDefault();
    }
  };
  return (
    <div class="received-file" data-attachment-card>
      <span class="file-name" data-attachment-name>{name()}</span>
      <p class="file-meta"><span data-attachment-size>{kb(props.attachment.size)}</span></p>
      <a class="link" data-attachment-save href={url() ?? '#'} download={name()} onClick={onSave}>{tr('extraSave')}</a>
    </div>
  );
}

function shortMime(mime: string): string {
  const m = mime.toLowerCase().split(';')[0]!.trim();
  if (m.startsWith('image/')) return m.slice(6) || tr('caImageExtra517');
  if (m.startsWith('audio/')) return m.slice(6) || tr('caAudio');
  if (m.startsWith('text/')) return m.slice(5) || tr('caText');
  if (m === 'application/pdf') return 'pdf';
  if (m === 'application/octet-stream') return tr('fileNoun');
  return m || tr('fileNoun');
}

function VoiceNote(props: { id: string; name: string; load: (messageId: string) => Promise<string> }) {
  const [url, setUrl] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  // Why it cannot play: the file is gone, too large, or not audio despite its name.
  const [missing, setMissing] = createSignal<'gone' | 'large' | 'response' | 'not_audio' | null>(null);
  // A read that failed for any other reason can simply be tried again.
  const [failed, setFailed] = createSignal(false);
  const open = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setUrl(await props.load(props.id));
    } catch (e) {
      const s = String(e);
      if (s.includes(NOT_A_VOICE_NOTE)) setMissing('not_audio');
      else if (s.includes(FILE_TOO_LARGE)) setMissing('large');
      else if (s.includes(FILE_RESPONSE_TOO_LARGE)) setMissing('response');
      else if (s.includes(FILE_NOT_STORED)) setMissing('gone');
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span class="voice-note" data-voice-note={props.id}>
      <Show
        when={url()}
        fallback={
          <button type="button" class="voice-play" data-voice-play disabled={busy() || missing() !== null} onClick={() => void open()}>
            {missing() === 'not_audio'
              ? tr('caFileNotAudioNotPlayed', props.name)
              : missing() === 'large' ? tr('caVoiceNoteOver14MB')
              : missing() === 'response' ? tr('caVoiceNoteResponseTooLarge')
              : missing() === 'gone' ? tr('caVoiceNoteNotStoredOnThisDevice') : busy() ? tr('chatLoading') : failed() ? tr('caVoiceNoteTryAgain') : tr('caVoiceNote')}
          </button>
        }
      >
        <audio controls autoplay preload="auto" src={url()!} data-voice-audio />
      </Show>
    </span>
  );
}

/**
 * A failed paid action's heading says what is known about the money, never more:
 * "not sent" only when the code proves nothing was dispatched. A room's partial
 * send keeps its own heading; it names what happened to each part.
 */
/**
 * The box refused because an earlier payment has no final result: the app's
 * words, with that payment's amount when it was made here, and when the box can
 * stop waiting for it when both its invoice and the box's clock are known.
 */
export function heldRefusalText(box: string, except: string | null | undefined, said: { operation_id?: string; opens_at_ms?: number }): string {
  // A box that names the open payment's time (`unknown_from`) also says whether
  // it is this app's (`open_op_id`); an older box says neither.
  const tells = typeof said.opens_at_ms === 'number';
  const held = !tells || said.operation_id ? heldPayment(box, except ?? undefined) : null;
  const offset = boxOffsetOf(box);
  // The box refused, so this Mac holds no open record of its own: only payments wait.
  return heldText(held?.msat ?? null, heldWhen(said.opens_at_ms ?? held?.fromBoxMs, held?.expiresAtMs, offset), false);
}

/** A payment refused after a recent key change, with the end of the pause when the box gives it; never a guessed time. */
export async function keyChangedText(read: () => Promise<DeviceKeysView>, boxNowMs = Date.now(), onThisMac = false): Promise<string> {
  const until = await read().then((k) => k?.self_approval_cooldown_until, () => null);
  return typeof until === 'number' && Number.isFinite(until) && until > 0
    ? tr('payKeyChanged', pauseHoursText(until * 1000, boxNowMs), macAwakeText(onThisMac))
    : tr('payKeyChangedNoDate', macAwakeText(onThisMac));
}

/** Refusals the chat keeps no card for: an approval, a budget rule, a moved price or a box not ready is said where the owner acts. */
const refusalHasCard = (e: ActionError) =>
  isChainUnavailable(e) || (e.code !== 'not_ready' && !needsApproval(e) && !isBudgetStop(e) && outboundKind(e) !== 'price' && e.code !== 'readmission_capped' && e.code !== 'readmission_quoted');
/** A direct payment: anything not proven unpaid always has its card, with "Don't pay again" and the check. So no card means proven unpaid. */
export const paymentRefusalHasCard = (e: ActionError) => !provenUnpaid(e.code) || refusalHasCard(e);

/** A proven-unpaid refusal with no card, as one plain line: first that nothing was paid, then why. */
export function paymentRefusalLine(e: ActionError): string {
  if (outboundKind(e) === 'price') return tr('payNothingPriceMoved');
  if (e.code === 'not_ready') return tr('payNothingBoxStarting');
  if (needsApproval(e)) return tr('payNothingApproveAgain');
  // It may be paid from before, so only its own words.
  if (e.reason === 'payment_records_unreadable' || e.reason === 'payment_invoice_used') return e.message;
  return /nothing was paid|intet (blev|er) betalt/i.test(e.message) ? e.message : `${tr('payNothingPaid')} ${e.message}`;
}

export function failureHeading(code: ActionError['code'], notSent: string, unsure: string): string {
  if (code === 'room_partial' || provenUnpaid(code)) return notSent;
  if (code === 'failed_paid') return FAILURE_LABEL.failed_paid!;
  if (sendFacts(code).paymentKnown) return tr('caPaidNotDelivered');
  // Anything else, an unknown code included: the money may have moved.
  return unsure;
}

/**
 * A send whose money is not settled either way, named on its card. Never "not sent".
 * These lines name no button: the bar that holds "Check pending result" is not drawn while the
 * budget is being checked or for a send that costs nothing, so a line pointing at it could point at nothing.
 */
const FAILURE_LABEL: Partial<Record<ActionError['code'], string>> = {
  get failed_paid() { return tr('caPaidRefusedByTheirNode649'); },
  get room_none_reached() { return tr('caRoomNoneReached'); },
};

const DELIVERY_TEXT: Record<Delivery['status'], string> = {
  get accepted() { return tr('chatDelivered'); },
  get sent() { return tr('extraSent'); },
  get queued() { return tr('chatQueued'); },
  get delivered() { return tr('chatDelivered'); },
  get rejected() { return tr('chatRejected'); },
};

/** A paid message still sending after this long says so (and not to send it again). A UI cue, not a result. */
export const STILL_SENDING_MS = 10_000;
/** A thread whose view is this close to its end follows new messages; further up it stays put. */
export const THREAD_NEAR_END_PX = 120;
/** When each bubble was first seen sending, by its id; an entry goes when its bubble does. */
const sendingSince = new Map<string, number>();
/** How many bubbles' send times are kept (for the pin that a finished bubble leaves none behind). */
export const sendingSinceSize = () => sendingSince.size;

/**
 * Single ✓ when acked/delivered; other states keep one short word. The recipient box's own
 * text is never part of it: {@link RefusedNote} keeps that behind Details.
 * Tapping the ✓ says it in words ("Delivered"), as a sighted user cannot read the label.
 */
function DeliveryMark(props: { d: Delivery }) {
  const tick = () => props.d.status === 'accepted' || props.d.status === 'delivered';
  const [said, setSaid] = createSignal(false);
  const label = () => DELIVERY_TEXT[props.d.status];
  const toggle = (e: Event) => { if (!tick()) return; e.stopPropagation(); setSaid((v) => !v); };
  return (
    <span class="delivery" data-delivery={props.d.status} title={label()} aria-label={label()}
      role={tick() ? 'button' : undefined} tabIndex={tick() ? 0 : undefined} aria-expanded={tick() ? said() : undefined}
      onClick={toggle}
      onKeyDown={(e) => { if (tick() && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(e); } }}>
      <Show when={tick() && said()}><span class="delivery-word" data-delivery-word>{label()}</span></Show>
      <Show when={!tick()}>{label()}</Show>
    </span>
  );
}

/** A phone's mark at the end of a bubble: on its way, sent, arrived, or refused, each with its word for a screen reader. */
function BubbleMark(props: { status: Delivery['status'] | 'sending' }) {
  const word = () => props.status === 'sending' ? tr('chatSending') : DELIVERY_TEXT[props.status];
  const arrived = () => props.status === 'accepted' || props.status === 'delivered';
  return <span class="bubble-mark" classList={{ refused: props.status === 'rejected' }} data-delivery={props.status}>
    <svg viewBox="0 0 17 12" aria-hidden="true">
      <Switch>
        <Match when={arrived()}><path d="M1 6.5 4.3 10 10.3 2M7.6 9.2l.8.8L15 2" /></Match>
        <Match when={props.status === 'sent'}><path d="M4 6.5 7.3 10 13.3 2" /></Match>
        <Match when={props.status === 'rejected'}><circle cx="8.5" cy="6" r="5" /><path d="M8.5 3.3v3.2M8.5 8.6v.1" /></Match>
        <Match when={true}><circle cx="8.5" cy="6" r="5" /><path d="M8.5 3.4V6l1.8 1.1" /></Match>
      </Switch>
    </svg>
    <span class="sr-only">{word()}</span>
  </span>;
}

/**
 * The time in the bubble's corner on a phone, and for one's own message its mark and what it cost, when that is
 * known whole. It is the button that opens the message's facts; the bubble around it takes the same press.
 */
function BubbleTime(props: { at: number; delivery?: Delivery; sending?: boolean; cost?: number | null; onOpen: () => void }) {
  return <button type="button" class="bubble-time" data-message-facts aria-haspopup="dialog" onClick={() => props.onOpen()}>
    {/* A proven 0 is known: it cost nothing. Only an unknown sum says nothing. */}
    <Show when={props.cost != null}><span data-message-paid={props.cost!}>{props.cost === 0 ? tr('factsFree') : fmtAmount(props.cost!, 'up', true)}{' · '}</span></Show>
    <span>{clock(props.at)}</span>
    <Show when={props.sending ? 'sending' as const : props.delivery?.status}>{(s) => <BubbleMark status={s()} />}</Show>
    <span class="sr-only">{tr('factsOpen')}</span>
  </button>;
}

/**
 * Under a message their box refused: one plain line when the payment is proven
 * ({@link paidRefusedLine}), and the box's own text only behind Details.
 */
function RefusedNote(props: { d: Delivery | undefined; paidMsat: number | undefined; peer: string | null }) {
  const line = () => paidRefusedLine(props.d, props.paidMsat, props.peer);
  return (
    <Show when={props.d?.status === 'rejected' && (line() || props.d.reason)}>
      <div class="hint delivery-refused" data-delivery-refused={line() ? 'paid' : 'unproven'}>
        <Show when={line()}>{(l) => <span data-paid-refused>{l()}</span>}</Show>
        <Show when={props.d?.reason}>
          {(reason) => (
            <details class="quiet-detail" data-refused-detail>
              <summary>{tr('uiDetails')}</summary>
              <p class="hint">{reason()}</p>
            </details>
          )}
        </Show>
      </div>
    </Show>
  );
}

/**
 * The membrane in the stream. A stranger who paid to reach you, a verified sender
 * refused at your door, or your send refused at theirs. Stated as facts; no
 * button that would admit, add or pay.
 */
/** The name a call notification shows: the owner's own name for them, else none, so it reads "Someone". */
export const callNotifyName = (id: string) => { const p = callPersonName(id); return p.known || p.selfNamed ? p.name : ''; };

function DoorView(props: { card: DoorCard; at: number; nameOf: (id: string) => string }) {
  const c = props.card;
  // A price someone must pay rounds up; money that reached you rounds down,
  // with its exact amount one tap away.
  const amt = (msat: number, round: Rounding) => round === 'down'
    ? <span class="sats"><AmountWithExact msat={msat} round="down" nowrap /></span>
    : <><span class="sats">{sats(msat, round, true)}</span> {satUnit(msat, round)}</>;
  return (
    <div class="door-card" data-door={`${c.side}-${c.verdict}`} data-code={c.side === 'out' ? c.code : undefined} classList={{ refused: c.verdict === 'refused' }} role="note">
      <p class="door-rule">
        <span>{clock(props.at)}{' '}{tr('caDoor')}</span>
      </p>
      <Switch>
        <Match when={c.side === 'in' && c.verdict === 'admitted' && (c as Extract<DoorCard, { verdict: 'admitted' }>)}>
          {(x) => (
            <>
              <p class="door-head">
                <span class="name" data-door-sender>{strangerName(x().sender)}</span>{' '}{tr('uiPaid')}{' '}<Show when={x().paid_msat !== null} fallback={tr('caYourPriceLower')}>{amt(x().paid_msat!, 'down')}</Show>{' '}{tr('caToReachYou')}</p>
              <p class="door-proof">{tr('caSettledRecipientBoundSingleUse')}</p>
              <p class="door-note">{tr('caNotAContactAndNotAddedNothingIsKept')}</p>
              {/* Their key is technical: only under Details. */}
              <details class="quiet-detail" data-door-sender-detail>
                <summary>{tr('uiDetails')}</summary>
                <code class="id">{x().sender}</code>
              </details>
            </>
          )}
        </Match>
        <Match when={c.side === 'in' && c.verdict === 'refused' && (c as Extract<DoorCard, { side: 'in'; verdict: 'refused' }>)}>
          {(x) => (
            <>
              <p class="door-head">
                {tr('caRefusedAtYourDoor')}{' '}{gateWords(x().code)}
              </p>
              <p class="door-proof">
                <Show when={x().required_msat !== null}>{tr('caNeeded656')}{' '}{amt(x().required_msat!, 'up')}</Show>
                <Show when={x().required_msat !== null && x().paid_msat !== null}> · </Show>
                <Show when={x().paid_msat !== null}>{tr('uiPaid')}{' '}{amt(x().paid_msat!, 'down')}</Show>
              </p>
              <p class="door-note">{tr('caSignedBy')}{' '}{props.nameOf(x().sender)}{tr('caNothingWasStoredOrDelivered')}</p>
            </>
          )}
        </Match>
        <Match when={c.side === 'out' && (c as Extract<DoorCard, { side: 'out' }>)}>
          {(x) => (
            <>
              <Show
                when={x().code === 'readmission_capped'}
                fallback={
                  <>
                    <p class="door-head">{tr('caNotSentTheirPriceIsAboveYourCap')}</p>
                    <p class="door-proof">{x().detail}</p>
                    <p class="door-note">{tr('caNothingWasPaidReopenTheTrackToReadTheir')}</p>
                  </>
                }
              >
                <p class="door-head">{tr('caNotSentTheyAskForAdmissionAgain')}</p>
                <p class="door-proof">{x().detail}</p>
              </Show>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

const capital = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

function ArtifactView(props: { records?: PaymentRecords; now?: number; /** The contact a request made here is for, by id. */ to?: string | null; callActions?: Actions; moneyBlocked: boolean; a: Artifact; /** The person this thread is with; null in a room. */ peer?: string | null; delivery?: Delivery; nameOf: (id: string) => string; /** The same offline signal the header call buttons get, so Call back re-reads the price when they are back. */ offlineOf?: (id: string) => boolean; onRetry?: (id: string, approvedMsat?: number) => Promise<unknown>; onStop?: (pendingId: string | null) => Promise<unknown>; onRestore?: (id: string) => void; onDiscard?: (id: string) => void }) {
  const words = (error: ActionError) => {
    const now = reachNow();
    return now ? refusalLine(error, now, peerPlainName(props.peer!)) : error.message;
  };
  const reachNow = () => (props.peer ? props.callActions?.reach?.(props.peer) : undefined);
  const phone = useContext(InPhone);
  /** An offline refusal of a person who is connected again: the words can go back and be sent. */
  const backNow = (error: ActionError | undefined) => !!error && recipientOffline(error) && reachNow()?.connected === true;
  return (
    <Switch>
      <Match when={props.a.type === 'call-line' && props.a}>
        {(a) => {
          const line = () => a() as Extract<Artifact, { type: 'call-line' }>;
          return <p class="hint call-line" data-call-line={line().callId}>
            {tr(line().media === 'video' ? 'caCallLineVideo' : 'caCallLineAudio')}
            <Show when={line().minutes !== null}>{' · '}{tr('caCallLineMinutes', line().minutes!)}</Show>
            {' · '}<time datetime={new Date(line().at).toISOString()}>{clock(line().at)}</time>
          </p>;
        }}
      </Match>
      <Match when={props.a.type === 'missed-call' && props.a}>
        {a => {
          const call = () => a() as Extract<Artifact, { type: 'missed-call' }>;
          return <article class="msg in" data-missed-call={call().id}>
            <div class="bubble">{(call().count ?? 1) > 1
              ? tr(call().media === 'video' ? 'incomingMissedVideoTimes' : 'incomingMissedAudioTimes', call().count!)
              : tr(call().media === 'video' ? 'incomingMissedVideo' : 'incomingMissedAudio')}</div>
            <time class="stamp" datetime={new Date(call().at).toISOString()}>{clock(call().at)}</time>
            <Show when={props.callActions}>{actions => <CallButtons peer={call().peer} name={peerPlainName(call().peer)}
              blocked={props.moneyBlocked} actions={actions()} callbackMedia={call().media} offline={props.offlineOf?.(call().peer) ?? false} />}</Show>
          </article>;
        }}
      </Match>
      <Match when={props.a.type === 'unsent' && props.a}>
        {(a) => {
          const u = () => a() as Extract<Artifact, { type: 'unsent' }>;
          return (
            <article class="msg out unsent" data-unsent={u().why}>
              <div class="bubble"><OwnText text={u().text} /></div>
              <div class="stamp">
                <span class="sats" data-unsent-reason>{/* An offline refusal says itself that nothing was sent or paid. */}
                  {u().why === 'held' ? tr('chatWaitingForPaymentCheck') : u().error?.recipient_offline ? '' : tr('chatNotSentNothingPaid')}{plainLine(u().error ? words(u().error!) : u().reason)}</span>
              </div>
              <NodeText message={u().reason} />
              <div class="unsent-actions">
                <button type="button" class="link" data-unsent-restore onClick={() => props.onRestore?.(u().id)}>{tr(backNow(u().error) ? 'offlinePutBackToSend' : 'chatPutBackInTheBox')}</button>
                <button type="button" class="link" data-unsent-discard onClick={() => props.onDiscard?.(u().id)}>{tr('chatDiscard')}</button>
              </div>
            </article>
          );
        }}
      </Match>
      <Match when={props.a.type === 'sending' && props.a}>
        {(a) => {
          const m = () => a() as Extract<Artifact, { type: 'sending' }>;
          // Still sending after STILL_SENDING_MS: say so, and not to send again. Counted from when
          // this bubble was first seen sending (not waiting), so a re-render cannot restart it. The
          // bubble is replaced by its result or card, which ends the count: never after a result.
          const [still, setStill] = createSignal(false);
          const [open, setOpen] = createSignal(false);
          const cap = () => <span class="sats" classList={{ 'sr-only': phone() && !m().waiting }} data-sending-cap={m().capMsat}>{m().waiting ? (m().waitWord === 'allowed' ? tr('chatSendsWhenAllowed') : tr('chatSendsWhenApproved')) : tr('chatSending')} {tr('chatUpTo')} {fmtAmount(m().capMsat, 'up', true)}</span>;
          // A bubble only ever leaves waiting (never returns to it), so the line starts hidden once.
          createEffect(on(() => [m().id, !!m().waiting] as const, ([id, waiting]) => {
            if (waiting) return;
            const started = sendingSince.get(id) ?? Date.now();
            sendingSince.set(id, started);
            const timer = setTimeout(() => setStill(true), Math.max(0, started + STILL_SENDING_MS - Date.now()));
            onCleanup(() => clearTimeout(timer));
          }));
          return (
            <article class="msg out sending" data-sending={m().waiting ? 'waiting' : ''} aria-busy="true">
              <div class="bubble"><OwnText text={m().text} /><Show when={phone()}><BubbleTime at={m().at} sending onOpen={() => setOpen(true)} /></Show></div>
              <Show when={open()}>
                <FactsSheet title={tr('factsYours')} text={m().text} onClose={() => setOpen(false)}
                  facts={[{ name: tr('factsStatus'), value: tr('chatSending'), data: 'status' }, { name: tr('factsCostsAtMost'), value: fmtAmount(m().capMsat, 'up'), data: 'cap' }]} />
              </Show>
              <Show when={phone() && !m().waiting} fallback={<div class="stamp">{cap()}</div>}>{cap()}</Show>
              <Show when={still()}><p class="hint" role="status" data-still-sending>{tr('chatStillSending')}</p></Show>
            </article>
          );
        }}
      </Match>
      <Match when={props.a.type === 'invoice' && props.a}>
        {(a) => {
          const inv = () => (a() as Extract<Artifact, { type: 'invoice' }>).invoice;
          const qr = createMemo(() => {
            try {
              return qrSvg(inv().bolt11.toUpperCase());
            } catch {
              return null;
            }
          });
          return (
            <div class="artifact out" data-artifact="invoice">
              <OwnRequestCard msat={inv().amount_msat} purpose={inv().note} expiresAtMs={inv().expires_at_ms} hash={invoicePaymentHash(inv().bolt11)} to={props.to ?? null} now={props.now ?? Date.now()} records={props.records}>
              <Show when={qr()}>
                <svg class="qr" viewBox={`0 0 ${qr()!.extent} ${qr()!.extent}`} shape-rendering="crispEdges" role="img" aria-label={tr('chatInvoiceAsAQRCode')}>
                  <rect width={qr()!.extent} height={qr()!.extent} fill="#ffffff" />
                  <path d={qr()!.path} fill="#000000" />
                </svg>
              </Show>
              <CopyInvoice bolt11={inv().bolt11} />
              </OwnRequestCard>
            </div>
          );
        }}
      </Match>
      <Match when={props.a.type === 'payment' && props.a}>
        {(a) => {
          const r = () => (a() as Extract<Artifact, { type: 'payment' }>).receipt;
          return (
            <div class="artifact out payment-line" data-artifact="payment" data-status={r().status} data-pay-method={r().method}>
              <span class="stamp">
                <Bolt />
                <Show
                  when={r().status !== 'failed'}
                  fallback={<span class="err-note">{tr('chatPaymentOf')} <span class="sats">{sats(r().amount_msat, 'up', true)}</span> {satUnit(r().amount_msat, 'up')} {tr('chatFailed')}</span>}
                >
                  {/* Never "Paid" or "sent" while the result is open: say so, and not to pay again. */}
                  <Show
                    when={r().status === 'settled'}
                    fallback={
                      <span data-pay-unknown>
                        <span class="pay-open-mark" aria-hidden="true">{OPEN_MARK}</span> <span class="sats">{sats(r().amount_msat, 'up', true)}</span> {satUnit(r().amount_msat, 'up')} · {tr('chatPaymentUnknownDontPayAgain')}
                        {/* The app's book learns the outcome only when it is checked: the check is here, on the card. */}
                        <Show when={props.callActions}>{(acts) => <Reconcile actions={acts()} hasPending />}</Show>
                      </span>
                    }
                  >
                    <Show
                      when={r().method === 'keysend'}
                      fallback={<span data-pay-settled>{tr('chatYouSent')} <span class="sats">{sats(r().amount_msat, 'up', true)}</span> {satUnit(r().amount_msat, 'up')}</span>}
                    >
                      <span data-pay-settled><span class="sats">{sats(r().amount_msat, 'up', true)}</span> {satUnit(r().amount_msat, 'up')} · {tr('chatPaidToIdYouEntered')}</span>
                    </Show>
                  </Show>
                </Show>
                <TestMoneyMark />
                <span class="hint">{clock(r().paid_at_ms)}</span>
              </span>
            </div>
          );
        }}
      </Match>
      <Match when={props.a.type === 'file' && props.a}>
        {(a) => {
          const r = () => (a() as Extract<Artifact, { type: 'file' }>).receipt;
          return (
            <div class="artifact out" data-artifact="file">
              <span class="kind">{tr('extraFile')}</span>
              <span class="file-name">{r().filename} <span class="hint">{kb(r().size_bytes)}</span></span>
              <span class="stamp">
                <Bolt />
                <span class="sats">{sats((r().total_msat ?? r().amount_msat + (r().max_routing_fee_msat ?? 0)), 'up', true)}</span>
                <span>{satUnit((r().total_msat ?? r().amount_msat + (r().max_routing_fee_msat ?? 0)), 'up')} {tr('chatAllInCeiling')}{feeCeiling(r().max_routing_fee_msat ?? 0)}) · {clock(r().sent_at_ms)}</span>
                <Show when={props.delivery}>
                  <DeliveryMark d={props.delivery!} />
                </Show>
              </span>
              <RefusedNote d={props.delivery} paidMsat={r().amount_msat} peer={r().recipient} />
            </div>
          );
        }}
      </Match>
      <Match when={props.a.type === 'door' && props.a}>
        {(a) => <DoorView card={(a() as Extract<Artifact, { type: 'door' }>).door} at={a().at} nameOf={props.nameOf} />}
      </Match>
      <Match when={props.a.type === 'failed' && props.a}>
        {(a) => {
          const f = () => a() as Extract<Artifact, { type: 'failed' }>;
          const unknown = () => !provenUnpaid(f().error.code) && f().error.code !== 'payment_settled_undelivered' && f().error.code !== 'failed_paid' && !f().confirmedBy && (!f().op || OPEN_OP.has(f().op!.state));
          const needsCheck = () => ((f().text !== undefined || f().payment === true) && unknown()) || (!f().confirmedBy && !!f().op && ['paid', 'paid_undelivered'].includes(f().op!.state));
          return (
            <div class="artifact out" classList={{ failed: !f().calm }} data-artifact="failed" data-code={f().error.code} data-calm={f().calm ? '' : undefined}>
              <span class="kind">{f().action}</span>
              <FailedReason message={words(f().error)} />
              {/* A payment whose result is not proven either way: do not pay again. */}
              <Show when={f().payment && unknown()}>
                <span class="hint" data-pay-unknown>{tr('chatPaymentUnknownDontPayAgain')}</span>
              </Show>
              <Show when={f().text !== undefined}>
                {/* The whole message stays readable here; no resend while the payment result is open. */}
                <blockquote class="failed-text" data-failed-text><OwnText text={f().text!} /></blockquote>
                <Show when={unknown()}>
                  <span class="hint" data-failed-check>{tr('chatCheckPendingResultBeforeSendingItAgain')}</span>
                </Show>
              </Show>
              <Show when={!restorableFailed(f()) && !f().confirmedBy && f().op && !OPEN_OP.has(f().op!.state) && f().op}>
                {(op) => <span class="hint" data-failed-op={op().state}>{opStateText(op(), tr('chatThisAppSRecordOfThePaymentNamed'))}</span>}
              </Show>
              {/* Keep the answer mounted when the host settles this card's operation. */}
              <Show when={props.callActions} keyed>{(actions) => <Reconcile actions={actions} hasPending={needsCheck()} />}</Show>
              {/* Proven unpaid since: the words may go back to the field. It never sends and pays nothing; Send asks again. */}
              <Show when={restorableFailed(f())}>
                <span class="hint" data-failed-unpaid>{tr('chatNotSentNothingWasPaid')}</span>
                <div class="unsent-actions">
                  <button type="button" class="link" data-failed-restore onClick={() => props.onRestore?.(f().id)}>{tr('chatPutBackInTheBox')}</button>
                </div>
              </Show>
              <Show when={f().confirmedBy}>
                <span class="hint" data-failed-confirmed={f().confirmedBy}>{tr('chatThePaymentNamedHereNowHasAReceipt')}</span>
              </Show>
            </div>
          );
        }}
      </Match>
      <Match when={props.a.type === 'restored' && props.a}>
        {(a) => {
          const op = () => (a() as Extract<Artifact, { type: 'restored' }>).op;
          return (
            <div class="artifact out failed" data-artifact="restored" data-op-state={op().state}>
              <span class="kind">{tr('chatMessageSentBeforeThisAppRestarted')}</span>
              <span>{tr('uiUpTo105')} {sats(op().cap_msat, 'up')} {satUnit(op().cap_msat, 'up')}{tr('chatThisAppKeepsNoCopyOfTheWords')}</span>
              <span class="hint" data-restored-state>{opStateText(op())}</span>
              <Show when={props.callActions} keyed>{(actions) => <Reconcile actions={actions} hasPending={['dispatching', 'unknown', 'paid', 'paid_undelivered'].includes(op().state)} />}</Show>
            </div>
          );
        }}
      </Match>
      <Match when={props.a.type === 'undelivered' && props.a}>
        {(a) => <UndeliveredView moneyBlocked={props.moneyBlocked} a={a() as Extract<Artifact, { type: 'undelivered' }>} onRetry={props.onRetry} onStop={props.onStop} />}
      </Match>
    </Switch>
  );
}

/**
 * Why an action failed, in plain words. Raw host text sits behind Details;
 * money text (paid, refused, an amount in sats) always shows whole.
 */
function FailedReason(props: { message: string }) {
  const soft = () => {
    const m = props.message;
    return failedReason(m, tr('caFailedReasonCheckNode'));
  };
  return (
    <div class="failed-reason" data-failed-reason>
      <span data-soft-summary>{soft().summary}</span>
      <Show when={soft().detail}>
        {(d) => (
          <details class="quiet-detail" data-soft-detail>
            <summary>{tr('uiDetails')}</summary>
            <p class="hint">{d()}</p>
          </details>
        )}
      </Show>
    </div>
  );
}

/**
 * Paid, not delivered: the amount, what not to do, and the one safe retry.
 * When admission may be due again, the retry waits for the owner to approve
 * the shown price; stopping retries releases the message without paying more.
 */
function UndeliveredView(props: {
  moneyBlocked: boolean;
  a: Extract<Artifact, { type: 'undelivered' }>;
  onRetry?: (id: string, approvedMsat?: number) => Promise<unknown>;
  onStop?: (pendingId: string | null) => Promise<unknown>;
}) {
  const [busy, setBusy] = createSignal(false);
  usePairingActivity(() => busy() || !!props.a.ownerApproval);
  const copy = () => undeliveredCopy(props.a.paid);
  const showingAsk = () => Boolean(props.a.paid.retry && props.onRetry && props.a.admission);
  const run = async (f: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    await f();
    setBusy(false);
  };
  return (
    <div class="artifact out failed" data-artifact="undelivered" data-paid-msat={props.a.paid.paid_msat}>
      <span class="kind">{copy().title}</span>
      <span data-undelivered-line>{copy().body}</span>
      <Show when={!showingAsk() ? copy().messageDue : undefined}>
        {(line) => <span class="hint" data-undelivered-message-due>{line()}</span>}
      </Show>
      <Show when={props.a.fromHost}>
        <span class="hint" data-undelivered-from-host>{tr('undeliveredFromHostNote')}</span>
      </Show>
      <Show when={props.a.parked}>
        <span class="hint" data-undelivered-others-free>{tr('paidWaitingOthersFree')}</span>
      </Show>
      <details class="quiet-detail" data-undelivered-detail>
        <summary>{tr('uiDetails')}</summary>
        <p>{copy().detail}</p>
      </details>
      <Show when={props.a.paid.retry && props.onRetry}>
        <Show
          when={props.a.admission}
          fallback={
            <button type="button" class="link" data-retry-delivery disabled={props.moneyBlocked || busy()} onClick={() => void run(() => props.onRetry!(props.a.id))}>
              {busy() ? tr('caRetrying') : tr('caRetryDelivery')}
            </button>
          }
        >
          {(adm) => (
            <>
              <p class="hint" data-admission-price={adm().total_msat} data-admission-line>{admissionCopy(adm()).body}</p>
              <details class="quiet-detail" data-admission-detail>
                <summary>{tr('uiDetails')}</summary>
                <p>{admissionCopy(adm()).detail}</p>
              </details>
              <button type="button" class="link" data-retry-approve disabled={props.moneyBlocked || busy()} onClick={() => void run(() => props.onRetry!(props.a.id, adm().total_msat))}>
                {busy() ? tr('caChecking') : props.a.ownerApproval ? tr('caCheckApprovalAndRetry') : admissionCopy(adm()).action}
              </button>
            </>
          )}
        </Show>
      </Show>
      <Show when={props.onStop}>
        <button type="button" class="link" data-stop-retrying disabled={busy()} onClick={() => void run(() => props.onStop!(props.a.pendingId))}>
          {tr('uiStopRetrying')}</button>
        {/* What stopping does to the money, before the tap: the paid amount stays paid. */}
        <p class="hint" data-stop-retrying-means>{tr('uiStopRetryingMeans', `${sats(props.a.paid.paid_msat, 'up')} ${satUnit(props.a.paid.paid_msat, 'up')}`)}</p>
      </Show>
      <Show when={props.a.ownerApproval}>
        {(approval) => <div data-retry-owner><p>{tr('caApproveAtYourNodeThenCheck')}</p><OperatorDetails><code class="address">{approval().owner_command}</code></OperatorDetails></div>}
      </Show>
      <Show when={props.a.note}>
        <p class="hint" data-retry-note>{props.a.note}</p>
      </Show>
    </div>
  );
}

/**
 * What an approval action's own result says (#227). `requestId`: the node
 * request it made or continued; `grantedOp`: the grant op of the window this
 * very call armed. Only these bind an Approve & send; nothing observed later
 * does. `bindable`: the host reports these ids at all (absent on older hosts).
 */
export type ApprovalResult = { ok: boolean; requestId: string | null; grantedOp: string | null; bindable: boolean; waiting: boolean; readsFrom?: number };
/**
 * A Touch ID contact approval. `envelopeId`: the node envelope the action
 * itself returned (relation_envelope_id_v1); null without one. `readsFrom`:
 * only budget reads stamped at or after this started after the approval
 * returned, so only they can confirm or replace that envelope.
 */
export type TouchApproval = { ok: boolean; envelopeId: string | null; readsFrom: number; remoteUnsupported?: boolean };
const approvalResult = (r: Outcome<SpendView | BudgetView>): ApprovalResult => r.ok
  ? {
      ok: true, requestId: r.value.request_id ?? null, grantedOp: r.value.granted_op ?? null, bindable: 'granted_op' in r.value,
      // Taken, but still waiting for the owner at the node (a budget request, or a pending spend request).
      waiting: 'waiting_for_owner' in r.value ? r.value.waiting_for_owner === true : (r.value as SpendView).state === 'pending',
    }
  : { ok: false, requestId: null, grantedOp: null, bindable: false, waiting: false };

/** How long an Approve & send press waits for its approval before it ends unsent. */
const CONTINUE_MS = 10 * 60_000;
/** The draft was paid for: it now lives on the undelivered card, not in the composer. */
const paidUndelivered = (r: Outcome<unknown>) => !r.ok && r.error.code === 'payment_settled_undelivered';
/** Outcomes where sats may have moved or the result is not known: never "try again". */
/** Each composer instance's id: text goes back only into the instance it was typed in. */
let composerSeq = 0;
/** How far before a press a node timestamp may be and still be that send's echo (clock skew). */
const ECHO_SKEW_MS = 120_000;
/** Op states whose result the host has not established. */
const OPEN_OP = new Set<OperationState>(['dispatching', 'unknown']);
/**
 * A failed message card whose words may go back to the field: its payment is proven unpaid by the host's own
 * record (`unpaid`), no receipt names it, and its words are kept. Never while open, never once anything is paid.
 */
export function restorableFailed(a: Artifact): a is Extract<Artifact, { type: 'failed' }> & { text: string } {
  return a.type === 'failed' && a.text !== undefined && !a.confirmedBy && a.op?.state === 'unpaid';
}
/** Op states the host still treats as unfinished: restored after a restart, each said as it is. */
/** Operation states in which the first-contact payment went through: their door is open. */
const DOOR_OPEN_OP = new Set<OperationState>(['paid', 'paid_undelivered', 'settled']);
const RESTORE_OP = new Set<OperationState>(['dispatching', 'unknown', 'paid', 'paid_undelivered', 'admission_resumable']);
/**
 * The host's record of an operation, in accounting terms only (`paid_msat`
 * absent: amount not known). `settled` also covers a paid message whose
 * retries were stopped, so it never says "sent" or "delivered".
 */
export function opStateText(op: OpView, subject = tr('caThisAppSRecord')): string {
  const paid = op.paid_msat === null ? tr('caAnUnknownAmount') : `${sats(op.paid_msat, 'up')} ${satUnit(op.paid_msat, 'up')}`;
  switch (op.state) {
    case 'dispatching': case 'unknown': return tr('caTheResultIsNotKnownYetCheckPendingResult', subject);
    case 'admission_resumable': return tr('caAdmissionPaidMessageNotSentSendTheSameMessage', subject, paid);
    case 'unpaid': return tr('caNotPaidNothingLeftYourWalletForIt', subject);
    case 'paid': return tr('caPaidDeliveryNotConfirmedYetCheckPendingResult', subject, paid);
    case 'paid_undelivered': return tr('caPaidNotDeliveredCheckPendingResultToRetryDelivery', subject, paid);
    case 'failed_paid': return tr('caPaidTheirNodeRefusedIt', subject, paid);
    case 'settled': return tr('caPaidFinishedDeliveryIsNotConfirmedHere', subject, paid);
    case 'closed': return tr('caClosed', subject);
    default: return tr('caCouldNotBeRead', subject);
  }
}

const kb = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`);

/** `sats` or `BTC`: the unit typed amounts are read in. */
const unitName = () => (denom() === 'btc' ? 'BTC' : 'sats');

/** Amount first: one big field in the chosen denomination. Refuses, never rounds, a finer amount. */
function AmountField(props: { data: 'pay' | 'request'; label: string; value: string; onInput: (v: string) => void; cleared?: boolean }) {
  /** Why the typed amount cannot be used, before any review. */
  const problem = (): string | null => {
    if (props.value.trim() === '') return null;
    if (ambiguousThousands(props.value, denom())) return tr('amountUseSpaces');
    const msat = parseAmount(props.value, denom());
    if (msat === null) return tr('uiUseDigitsAndOneDotAtMostDecimals', denom() === 'btc' ? 11 : 3);
    return inPaymentBounds(msat) ? null : tr('uiBetweenAnd', fmtAmount(MIN_PAYMENT_MSAT, 'up'), fmtAmount(MAX_PAYMENT_MSAT, 'up'));
  };
  const invalid = () => problem() !== null;
  return (
    <>
      <label class="amount-field" classList={{ invalid: invalid() }}>
        <input
          ref={(el) => queueMicrotask(() => el.isConnected && el.focus())}
          data-pay-amount={props.data === 'pay' ? '' : undefined}
          data-request-amount={props.data === 'request' ? '' : undefined}
          class="amount-input"
          inputmode="decimal"
          autocomplete="off"
          placeholder="0"
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          aria-label={tr('uiIn', props.label, unitName())}
          aria-invalid={invalid()}
        />
        <span class="amount-unit">{unitName()}</span>
      </label>
      <TestMoneyMark />
      <Show when={props.cleared}><p class="hint" role="status" data-amount-cleared>{tr('amountDraftCleared')}</p></Show>
      <Show when={invalid()}>
        <p class="hint" data-amount-invalid>{problem()}</p>
      </Show>
    </>
  );
}

type Reconciliation = PaymentFacts & { text: string; pendingId: string | null };

/** A direct payment owned by one call card; never enters the call engine. */
function InCallPay(props: {
  callId: string;
  reconciliation: Reconciliation | null;
  view: CallView;
  nameOf: (id: string) => string;
  lightningId: string | null;
  blocked: boolean;
  pending: boolean;
  spend: SpendView | null;
  spendError: string | undefined;
  now: number;
  actions: Actions;
  /** False on a node-routed call: no Pay button on the short call card. Receipts and the pending check stay. */
  entry?: boolean;
}) {
  // The keyed parent remounts for a new call. A late receipt stays with this call.
  const peer = props.view.peer!;
  const [expanded, setExpanded] = createSignal(false);
  const [amount, setAmount, amountCleared] = createAmountDraft({ clearOnUnitChange: true });
  const [busy, setBusy] = createSignal(false);
  const [approving, setApproving] = createSignal(false);
  const [result, setResult] = createSignal<{ state: 'sent' | 'failed' | 'unknown' | 'checked'; text: string | HostLine; /** The host's whole refusal: the box's own part of it goes under Details. */ error?: string } | null>(null);
  const destination = createMemo(() => props.lightningId && /^(02|03)[0-9a-f]{64}$/i.test(props.lightningId) ? props.lightningId.toLowerCase() : null);
  const live = () => props.view.callId === props.callId && props.view.peer === peer && props.view.phase === 'live';
  const open = () => spendLine(props.spend, props.now).open;
  const msat = () => {
    const parsed = parseAmount(amount(), denom());
    return parsed !== null && inPaymentBounds(parsed) ? parsed : null;
  };
  // A payment of this app whose result is still open holds this one too, as it holds every paid send.
  const blocked = () => props.blocked || props.pending || busy() || result()?.state === 'unknown' || props.actions.queue.blocked() !== null;
  // A successful check from wallet/chat has the same authority as this card's
  // check. Only a new check clears an existing unknown; old checks cannot clear
  // a later payment, and a failed check never changes this signal.
  createEffect(on(() => props.reconciliation, checked => {
    if (checked?.fenceCleared && result()?.state === 'unknown') setResult({ state: 'checked', text: checked.text });
  }, { defer: true }));
  usePairingActivity(() => expanded() || busy() || approving());
  // Their hangup ended the call while a minute was being paid, and nothing was
  // ended at the host for it: its pending record holds every paid action. The
  // same check as the link below runs once by itself. The line and an action stay
  // until the host has let go of that record. End answers for itself.
  const [minuteSettled, setMinuteSettled] = createSignal(false);
  // The pending record to stop retrying: the check found the minute paid, not delivered.
  const [minuteStopId, setMinuteStopId] = createSignal<string | null>(null);
  const minuteOpen = () => props.view.callId === props.callId && props.view.phase === 'ended'
    && (props.view.minutes?.lostMinute === true || props.view.minutes?.undeliveredMinute === true) && !minuteSettled()
    && (props.view.close === null || props.view.close.status === 'refused');
  // The record a check on this card showed, else the one the host named when the minute came back undelivered.
  const minuteStop = () => minuteStopId() ?? props.view.minutes?.undeliveredPendingId ?? null;
  // The line asks to stop retrying only when that action is on the card.
  const minuteUndelivered = () => minuteStop() !== null;
  const minuteClosed = (text: string) => {
    if (!minuteOpen()) return;
    setMinuteSettled(true);
    setResult({ state: 'checked', text });
  };
  // The call's view updates about once a second after it ends; this runs for one
  // of those only. A failed check stays failed until the owner asks again.
  let minuteCheckStarted = false;
  createEffect(() => {
    if (!minuteOpen() || minuteCheckStarted) return;
    minuteCheckStarted = true;
    void props.actions.reconcile();
  });
  // Any card's check or dismissal counts here. The line goes only when the host has
  // let go of the record: a payment known and still held keeps it, with its action.
  // Only a record shown while the line is up is this minute's: one checked or
  // stopped earlier in the call never is.
  createEffect(on(() => props.reconciliation, (checked) => {
    if (checked?.fenceCleared) {
      setMinuteStopId(null);
      minuteClosed(checked.text);
    } else if (checked?.pendingId && minuteOpen()) setMinuteStopId(checked.pendingId);
  }, { defer: true }));
  createEffect(on(props.actions.pendingRevision, () => setMinuteStopId(null), { defer: true }));
  // A new unit or mapping requires a new amount; never reinterpret a visible draft.
  createEffect(on(destination, () => setAmount(''), { defer: true }));
  createEffect(() => { if (!live()) { setExpanded(false); setAmount(''); } });
  const pay = async () => {
    const dest = destination();
    const value = msat();
    if (!live() || !expanded() || blocked() || !open() || !dest || value === null) return;
    // Consume the displayed amount synchronously, before the host can yield.
    setBusy(true);
    setExpanded(false);
    setAmount('');
    setResult(null);
    try {
      const r = await props.actions.keysend({ kind: 'peer', id: peer }, dest, value, '');
      if (r.ok) {
        setResult(r.value.status === 'settled'
          ? { state: 'sent', text: tr('uiSentTo', fmtAmount(r.value.amount_msat, 'up'), moneyName(props.nameOf, peer)) }
          : r.value.status === 'failed'
            ? { state: 'failed', text: tr('uiPaymentOfFailedNoAmountOrRoutingFee', fmtAmount(r.value.amount_msat, 'up')) }
            : { state: 'unknown', text: tr('uiPaymentInProgressSettlementIsNotConfirmedCheck') });
      } else {
        setResult(provenUnpaid(r.error.code)
          ? { state: 'failed', text: tr('uiPaymentNotSent', hostPart(plainLine(r.error.message))), error: r.error.message }
          : { state: 'unknown', text: tr('uiPaymentOutcomeUnknownCheckPendingResultBeforePaying', hostPart(plainLine(r.error.message))), error: r.error.message });
      }
    } catch {
      setResult({ state: 'unknown', text: tr('uiPaymentOutcomeUnknownCheckPendingResultBeforePaying169') });
    } finally { setBusy(false); }
  };
  return <section class="in-call-pay" data-in-call-pay aria-label={tr('uiDirectPaymentDuringCall')}>
    <Show when={live() && props.entry !== false}>
      <button type="button" class="soft money" data-call-pay aria-expanded={expanded()} disabled={blocked() || !destination()} onClick={() => setExpanded(!expanded())}>{tr('uiPay')}</button>
      <Show when={!destination()}><p class="hint">{tr('uiTheirLightningPaymentAddressIsUnavailableYourNode')}</p></Show>
      <Show when={props.pending}><p class="hint">{tr('uiCheckPendingResultBeforePaying')}</p></Show>
      <Show when={expanded()}>
        <div class="pay-flow">
          <strong>{tr('uiPay')} {moneyName(props.nameOf, peer)}</strong>
          <p class="hint">{tr('uiDirectPaymentToTheirNodeSReportedLightning')}</p>
          <AmountField data="pay" label={tr('uiAmountToPay', moneyName(props.nameOf, peer))} value={amount()} onInput={setAmount} cleared={amountCleared()} />
          <Show when={msat() !== null}>
            <dl class="pay-review">
              <dt>{tr('uiAmount')}</dt><dd>{fmtAmount(msat()!, 'up')}</dd>
              <dt>{tr('uiNetworkFee')}</dt><dd data-call-pay-fee>{tr('uiUpTo178')} {fmtAmount(routingFee(msat()!), 'up')}</dd>
              <dt>{tr('uiTotalAtMost')}</dt><dd data-call-pay-total>{shownTotal(allIn(msat()!), [msat()!, routingFee(msat()!)])}</dd>
            </dl>
          </Show>
          <SpendBar spend={props.spend} error={props.spendError} now={props.now} actions={props.actions} hasPending={props.pending} stays={tr('uiYourAmountStaysHereAfterApprovalPressConfirm')} />
          <Show when={!open() && props.spend?.state !== 'pending' && props.spend?.state !== 'unavailable'}>
            <button type="button" class="soft" data-call-pay-approve disabled={blocked() || approving()} onClick={async () => {
              if (blocked() || approving()) return;
              setApproving(true);
              try { await props.actions.approve(); } finally { setApproving(false); }
            }}>{tr('uiApproveSpending')}</button>
          </Show>
          <button type="button" class="primary soft money" data-call-pay-confirm disabled={blocked() || !live() || !open() || !destination() || msat() === null} onClick={() => void pay()}>{tr('uiConfirmAndPay')}</button>
          <button type="button" class="link" onClick={() => setExpanded(false)}>{tr('uiCancel')}</button>
        </div>
      </Show>
    </Show>
    <Show when={busy()}><p class="hint" role="status" data-call-pay-status="sending">{tr('uiSendingPayment')}</p></Show>
    <Show when={result()}>{(r) => <><p class={r().state === 'failed' ? 'err-note' : 'hint'} role="status" data-call-pay-status={r().state}><SoftLine text={r().text} /></p><SoftDetail message={r().text} data="call-pay" /></>}</Show>
    <Show when={result()?.error}>{(error) => <NodeText message={error()} />}</Show>
    <Show when={minuteOpen()}><p class="err-note" role="alert" data-call-lost-minute>{tr(minuteUndelivered() ? 'caUndeliveredMinuteWarning' : 'caLostMinuteWarning')}</p></Show>
    {/* While a call is being placed its own offer is on its way, not in doubt: the check waits until it rings. */}
    <Show when={(props.pending && !(props.view.outgoing && (props.view.phase === 'calling' || props.view.phase === 'connecting'))) || result()?.state === 'unknown' || minuteOpen()}>
      <Reconcile actions={props.actions} hasPending={!(minuteOpen() && minuteStop())} stopId={minuteOpen() ? minuteStop() : null} onGone={minuteClosed} onChecked={(text) => {
        if (result()?.state === 'unknown') setResult({ state: 'checked', text });
      }} />
    </Show>
  </section>;
}

type Mode = 'message' | 'pay' | 'request' | 'file';
/** An invoice review: only the host's decode, paid as its canonical string. */
const invoiceReview = (read: InvoiceAmount): PayReview => ({ kind: 'invoice', bolt11: read.bolt11, msat: read.amount_msat, payee: read.payee, description: read.description ?? null });

type PayReview =
  | { kind: 'invoice'; bolt11: string; msat: number; payee: string; description?: string | null }
  | { kind: 'keysend'; pubkey: string; msat: number; memo: string };

/**
 * The + menu and the emoji picker are drawn fixed, outside the composer's scroll box, so a
 * tall composer keeps scrolling while either is open and neither is clipped by it. Each sits
 * above its button inside the visual viewport and follows the button while the composer,
 * the chat or the viewport moves. While the button is scrolled out of the composer, the
 * overlay waits at the composer's edge. With `clear`, it sits above that element as well (the
 * emoji picker stays above the whole message bar, so the field and Send are never under it when
 * the bar wraps onto two lines). Placement only: it never sends, pays or approves.
 */
/** The least height an overlay above the field stays usable at: its search row and a few rows. */
const OVERLAY_MIN_ROOM = 180;
/** The same least height in root text heights, so it grows with larger text. */
const OVERLAY_MIN_ROWS_REM = 8;

function followAnchor(pop: HTMLElement, anchor: HTMLElement, align: 'start' | 'end', clear?: HTMLElement): () => void {
  const gap = 8, edge = 8;
  const place = () => {
    if (!pop.isConnected || !anchor.isConnected) return;
    const root = document.documentElement;
    const layoutH = root.clientHeight || window.innerHeight, layoutW = root.clientWidth || window.innerWidth;
    const vv = window.visualViewport;
    const viewTop = Math.max(0, vv?.offsetTop ?? 0), viewLeft = Math.max(0, vv?.offsetLeft ?? 0);
    const viewBottom = Math.min(layoutH, viewTop + (vv?.height ?? layoutH));
    const viewRight = Math.min(layoutW, viewLeft + (vv?.width ?? layoutW));
    const a = anchor.getBoundingClientRect();
    const above = clear?.isConnected ? Math.min(a.top, clear.getBoundingClientRect().top) : a.top;
    const box = anchor.closest('.composer')?.getBoundingClientRect();
    const top = Math.min(box ? Math.min(Math.max(above, box.top), box.bottom) : above, viewBottom);
    // Not over the chat's own bar (name, price, Call) while room for a usable overlay is left
    // under it (a search row and a few rows of choices), even with a money line by the field on
    // the smallest phone; with very large text it is not, and the overlay may reach over the bar
    // instead of shrinking to nothing.
    const head = anchor.closest('.track')?.querySelector(':scope > .track-head')?.getBoundingClientRect();
    // The least usable height grows with the text: a search row and a few rows of choices at this size.
    const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
    const usable = Math.min(0.4 * layoutH, Math.max(OVERLAY_MIN_ROOM, OVERLAY_MIN_ROWS_REM * rem));
    const ceiling = head && top - gap - edge - head.bottom >= usable ? Math.max(viewTop, head.bottom) : viewTop;
    pop.style.setProperty('--overlay-room', `${Math.max(0, top - gap - ceiling - edge)}px`);
    pop.style.bottom = `${layoutH - (top - gap)}px`;
    const w = pop.offsetWidth;
    const want = align === 'start' ? a.left : a.right - w;
    pop.style.left = `${Math.max(viewLeft + edge, Math.min(want, viewRight - edge - w))}px`;
  };
  place();
  const vv = window.visualViewport;
  document.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('resize', place);
  vv?.addEventListener('resize', place);
  vv?.addEventListener('scroll', place);
  const composer = anchor.closest('.composer');
  const ro = typeof ResizeObserver === 'function' && composer ? new ResizeObserver(place) : null;
  if (ro && composer) ro.observe(composer);
  return () => {
    document.removeEventListener('scroll', place, { capture: true });
    window.removeEventListener('resize', place);
    vv?.removeEventListener('resize', place);
    vv?.removeEventListener('scroll', place);
    ro?.disconnect();
    for (const name of ['--overlay-room', 'bottom', 'left']) pop.style.removeProperty(name);
  };
}

/**
 * While the call card shows: how far up from the bottom of the window the open chat's composer
 * starts, as `--call-composer-clear` on the page (0 with no composer), so the card's CSS can sit
 * above it. Read again when the window or its visible part (resize, keyboard pan), the composer
 * or the open chat changes.
 */
export function keepCallCardOverComposer(): () => void {
  const root = document.documentElement;
  let frame = 0;
  let watched: Element | null = null;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
  const measure = () => {
    frame = 0;
    const composer = [...document.querySelectorAll('section.track .composer')].find((el) => el.getClientRects().length > 0) ?? null;
    if (composer !== watched) {
      if (watched) ro?.unobserve(watched);
      if (composer) ro?.observe(composer);
      watched = composer;
    }
    const layoutH = root.clientHeight || window.innerHeight;
    const clear = composer ? Math.max(0, Math.ceil(layoutH - composer.getBoundingClientRect().top)) : 0;
    root.style.setProperty('--call-composer-clear', `${clear}px`);
  };
  function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
  measure();
  // A chat opened, closed or switched swaps or hides the composer: read again once per frame at most.
  const mo = new MutationObserver(schedule);
  mo.observe(document.querySelector('.cc') ?? document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] });
  const vv = window.visualViewport;
  window.addEventListener('resize', schedule);
  vv?.addEventListener('resize', schedule);
  // A keyboard focus pan moves the composer without resizing anything: read again on viewport scroll too.
  vv?.addEventListener('scroll', schedule);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    mo.disconnect();
    ro?.disconnect();
    window.removeEventListener('resize', schedule);
    vv?.removeEventListener('resize', schedule);
    vv?.removeEventListener('scroll', schedule);
    root.style.removeProperty('--call-composer-clear');
  };
}

/** A paid message that has not arrived. While it waits, the host sends nothing new (spend_unknown). */
export type PaidWaiting = {
  peer: string; cardId: string; retry: boolean;
  /** The approval price the card shows (the part still due, fees included); Deliver again approves exactly this. */
  approveMsat: number | null;
  /** The message itself is still due (first contact): Deliver again pays nothing and then shows the full price. */
  messageDueMsat: number | null;
  /** More than one card could be the host's one record: no name, no button. */
  ambiguous: boolean;
  /** Parked: it holds only this contact, so the others can still be written to. */
  parked?: true;
};
/**
 * The first paid, undelivered message in any 1:1 chat, from a card this app got from the host's own
 * answer (the same record that refuses new sends). A card restored from the operation history after a
 * restart does not hold here: the host still refuses there, and its words are a follow-up.
 */
/**
 * The name for a contact wherever it stands beside an amount (a payment request, a payment, a
 * call's price, a spending limit): the owner's own name for them, else "New contact"; "You" stays
 * "You". Never the contact's self-chosen name, which is the other side's text.
 */
export function moneyName(nameOf: (id: string) => string | null, id: string): string {
  return nameOf(id) === tr('uiYou') ? tr('uiYou') : peerPlainName(id);
}

export function paidWaitingOf(all: Record<string, Artifact[] | undefined>, current: string | null): PaidWaiting | null {
  // Only the host's current record holds: a stale card (another id, or none once the host cleared it)
  // never blocks Send, so the host's own answer decides and Deliver again / Stop never name a dead id.
  if (!current) return null;
  const found: PaidWaiting[] = [];
  for (const [key, list] of Object.entries(all)) {
    if (!key.startsWith('peer:')) continue;
    const peer = key.slice('peer:'.length);
    for (const a of list ?? []) {
      if (a.type === 'undelivered' && a.pendingId === current) {
        const due = a.paid.message_due_msat;
        found.push({ peer, cardId: a.id, retry: a.paid.retry && !a.ownerApproval, approveMsat: a.admission?.total_msat ?? null,
          messageDueMsat: due !== undefined && due > 0 ? due : null, ambiguous: false });
      } else if (a.type === 'failed' && !a.confirmedBy && a.error.code === 'payment_settled_undelivered' && a.error.pending_id === current && (!a.op || a.op.state === 'paid_undelivered')) {
        found.push({ peer, cardId: a.id, retry: false, approveMsat: null, messageDueMsat: null, ambiguous: false });
      }
    }
  }
  if (found.length === 0) return null;
  return found.length === 1 ? found[0] : { ...found[0], retry: false, ambiguous: true };
}
/**
 * Why Send did not go: a paid message has not arrived. Words follow the node's retry flag;
 * Deliver again is the only button. There is no "send as new": the host would refuse it.
 */
function PaidWaitingNote(props: { waiting: PaidWaiting; waitingName: string; here: boolean; hereName: string; blocked: boolean; onDeliver: () => void }) {
  const w = () => props.waiting;
  // "Pays nothing" only when nothing is due; otherwise the part still due, or an ask before paying.
  const free = () => w().retry && w().approveMsat === null && w().messageDueMsat === null;
  const deliverLabel = () => free() ? tr('paidWaitingDeliver')
    : w().approveMsat !== null ? tr('paidWaitingDeliverDue', satsText(w().approveMsat!))
    : tr('paidWaitingDeliverAsk', satsText(w().messageDueMsat!));
  const line = () => w().ambiguous ? tr('paidWaitingSeveral')
    : `${props.here ? tr('paidWaitingHere', props.waitingName) : tr('paidWaitingOther', props.waitingName, props.hereName)} ${
      !w().retry ? tr(w().parked ? 'paidWaitingParked' : 'paidWaitingCheck', props.waitingName) : free() ? tr('paidWaitingRetry') : tr('paidWaitingRetryDue')}${
      w().parked ? ` ${tr('paidWaitingOthersFree')}` : ''}`;
  return (
    <div class="err-note" role="status" data-paid-waiting={w().ambiguous ? 'several' : props.here ? 'here' : 'other'}>
      <p data-paid-waiting-line>{line()}</p>
      <Show when={w().retry && !w().ambiguous}>
        <div class="form-actions">
          <button type="button" class="primary soft" data-paid-waiting-deliver disabled={props.blocked} onClick={() => props.onDeliver()}>{deliverLabel()}</button>
        </div>
      </Show>
    </div>
  );
}
const satsText = (msat: number) => `${sats(msat, 'up')} ${satUnit(msat, 'up')}`;
/** Emoji per row in the picker's grid (styles.css .emoji-grid). */
const EMOJI_COLUMNS = 8;

function Composer(props: {
  admissionResume?: OpView;
  ownId: string;
  /** The box's own network and Lightning key, for the checks before a review. */
  homeNetwork?: string | null;
  ownLightningKey?: string | null;
  moneyBlocked: boolean;
  linkDown?: boolean;
  track: TrackRef;
  name: string;
  cost: ReturnType<typeof costToSend>;
  quote: PriceQuote | null;
  quoteError?: { error: unknown };
  refreshPrice: () => void;
  roomQuote: RoomQuote | null;
  filePrice: PaymentQuote | null;
  firstContact: boolean;
  /** VITE_KNOCK_IN_SEND: a read card not dialled yet. */
  pendingDoor?: Doorstep | null;
  spend: SpendView | null;
  spendError: string | undefined;
  budget?: BudgetView | null;
  budgetError?: string;
  approvalError?: string;
  budgetStale?: boolean;
  relationEnvelopeIdCapable?: boolean;
  actions: Actions;
  nameOf: (id: string) => string;
  now: number;
  prefill?: Prefill | null;
  onPrefillUsed?: () => void;
  /** Goes up by one when the owner asks to write here instead: the message bar comes back with its words. */
  writeSeq?: number;
  /** A request card's Pay: prefill this invoice and show its review. Never pays. */
  payRequest?: { seq: number; bolt11: string } | null;
  hasPending?: boolean;
  /** What `hasPending` stands on: the composer's check folds away after "nothing pending" until this changes. */
  pendingKey?: string;
  /** The thread header's slot: the rate chip, status, refresh and ⓘ go there, not under the input. */
  headSlot?: HTMLElement;
  /** The node's own word on this contact's link: true, false, or not known. */
  peerConnected?: boolean;
  paidWaiting?: PaidWaiting | null;
  /** The wallet was read and has no channel: nobody could pay an invoice made now. */
  noChannel?: boolean;
  /** Lightning spendable now, whole sats; null when not known. The pay card checks it before its review. */
  spendableSats?: SpendNow;
}) {
  const [mode, setMode] = createSignal<Mode>('message');
  // UX-RT 27 item 1: the host refuses a new paid send while a paid message has not arrived.
  // Say that in words, with Deliver again as the way out; never offer to send as new.
  const [waitShown, setWaitShown] = createSignal(false);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [firstSpendOpen, setFirstSpendOpen] = createSignal(false);
  const sendReasonId = createUniqueId();
  // B2: the owner's pick of starting preset, and of a first contact's budget.
  const [presetPick, setPresetPick] = createSignal<PresetId | null>(readSpendPreset(props.ownId));
  // The message text lives above this composer, by chat: another chat shows its own words, and the ones left wait there.
  const drafts = props.actions.drafts ?? createChatDrafts();
  const chat = () => trackKey(props.track);
  const draft = () => drafts.text(chat());
  const setDraft = (text: string) => drafts.setText(untrack(chat), text);
  // The assistant's mark: on a message it stays with its text; on an amount it ends with the composer's fields.
  const [fieldsByAi, setFieldsByAi] = createSignal(false);
  const drafted = () => (mode() === 'message' ? drafts.byAi(chat()) : fieldsByAi());
  const setDrafted = (byAi: boolean) => (untrack(mode) === 'message' ? drafts.setByAi(untrack(chat), byAi) : setFieldsByAi(byAi));
  const [paidLine, setPaidLine] = createSignal<string | null>(null);
  const [raisedFrom, setRaisedFrom] = createSignal<number | null>(null);
  createEffect(on(draft, (text) => { if (text.trim()) setPaidLine(null); }));
  const [busy, setBusy] = createSignal(false);
  /**
   * A picture or file was pasted into the message box, where it cannot go yet: kept with the
   * chat it was pasted in (`trackKey`). This composer is reused from chat to chat, so a change
   * of chat clears it, and it shows only in that chat, in a message, where + can send a file.
   */
  const [pasteNoteIn, setPasteNoteIn] = createSignal<string | null>(null);
  const setPasteNote = (on: boolean) => setPasteNoteIn(on ? trackKey(props.track) : null);
  const pasteNote = () => pasteNoteIn() !== null && pasteNoteIn() === trackKey(props.track)
    && mode() === 'message' && modes().includes('file');
  createEffect(on(() => trackKey(props.track), () => setPasteNoteIn(null), { defer: true }));
  /**
   * The box has no channel, and every message is a payment (`costToSend`: at least the smallest
   * one): the press on Send stops, and no approval is asked for a message that must fail. Where
   * the app itself is fetching the first channel (its line stands below), the press is left as it was.
   */
  const noChannelStop = () => mode() === 'message' && props.actions.sendNoChannel?.() === true
    && starterWaitLine(props.ownId) === null;
  // Said in the chat where Send was pressed, for as long as it is true there.
  const [noChannelIn, setNoChannelIn] = createSignal<string | null>(null);
  const noChannelSaid = () => noChannelIn() !== null && noChannelIn() === trackKey(props.track) && noChannelStop();
  createEffect(on(() => trackKey(props.track), () => setNoChannelIn(null), { defer: true }));
  // The line answers one press. Once the stop has ended (a channel came), it is over: a box that
  // later has no channel again says it at the next press, never by itself under what was sent.
  createEffect(() => { if (!noChannelStop()) setNoChannelIn(null); });
  // A refusal is kept as it came, so its words follow what is known when they are shown.
  const [noteSaid, setNote] = createSignal<string | ActionError | null>(null);
  const note = (): string | null => {
    const said = noteSaid();
    if (said === null || typeof said === 'string') return said;
    const now = reachNow();
    return now ? refusalLine(said, now, moneyWho()) : said.message;
  };
  // A request the ceiling lowered: the sats it now asks for.
  const [lowered, setLowered] = createSignal<number | null>(null);
  // A request refused for an unsaved recovery phrase: the same line, note and button as Receive.
  const [wordsHeld, setWordsHeld] = createSignal(false);
  const [weeklyHere, setWeeklyHere] = createSignal(false);
  // Calm, not an error: Send is the one thing left, or a chosen picture is being made ready.
  const noteCalm = () => noteSaid() === tr('weeklyApprovedPressSend') || noteSaid() === tr('photoPreparing');
  // The weekly budget asked for here is approved and open: its card goes, and the one thing left
  // to press is Send (the words stayed in the field). Said once, in the field's own note.
  createEffect(on(() => weeklyHere() && props.actions.weeklyNeeded?.() === false, (done) => {
    if (!done) return;
    setWeeklyHere(false);
    setNote(tr('weeklyApprovedPressSend'));
  }, { defer: true }));
  // pay
  const [payKind, setPayKind] = createSignal<'invoice' | 'keysend'>('invoice');
  const [bolt11, setBolt11] = createSignal('');
  // The host's decode of the pasted invoice: its amount, payee and canonical form.
  const [invoiceRead, setInvoiceRead] = createSignal<InvoiceAmount | null>(null);
  const invoiceMsat = () => invoiceRead()?.amount_msat ?? null;
  const [pubkey, setPubkey] = createSignal('');
  const [amount, setAmount, amountCleared] = createAmountDraft();
  const [memo, setMemo] = createSignal('');
  /** The typed amount as exact msat in the current denomination, or null when not exact or outside 1 sat to 1 BTC. */
  const amountMsat = () => {
    const msat = parseAmount(amount(), denom());
    return msat !== null && inPaymentBounds(msat) ? msat : null;
  };
  // The one confirm step: exactly what Pay will send, frozen when shown.
  // Any edit, mode, track or denomination change drops it; nothing is paid
  // until its own button is pressed.
  const [review, setReview] = createSignal<PayReview | null>(null);
  const [paying, setPaying] = createSignal<{ msat: number; track: string } | null>(null);
  // The invoice a request card handed over: its review opens once its amount is read.
  let reviewWhenRead: string | null = null;
  // The invoice just created here, offered to send in chat as an ordinary message.
  const [created, setCreated] = createSignal<InvoiceView | null>(null);
  // file
  // The file that goes and, when it is a picture made ready here, what was found about it: one
  // value with one setter, so the picture's facts never outlive (or outlast) its file.
  const [chosen, setChosen] = createSignal<{ file: File; photo: ChosenPhoto | null } | null>(null);
  const file = () => chosen()?.file ?? null;
  const photo = () => chosen()?.photo ?? null;
  const setFile = (f: File | null, p: ChosenPhoto | null = null) => setChosen(f ? { file: f, photo: p } : null);
  /** The box and contact a picture is prepared for: its result lands only there. */
  const photoPlace = () => `${props.ownId}\n${trackKey(props.track)}`;
  /** A file goes only where it was prepared; a file that is not a prepared picture has no place. */
  const photoHere = (f: File | null) => { const c = untrack(chosen); return !c?.photo || c.file !== f || c.photo.place === untrack(photoPlace); };
  let photoPending = false;
  let fileInput: HTMLInputElement | undefined;
  let draftInput: HTMLTextAreaElement | undefined;
  const [emojiOpen, setEmojiOpen] = createSignal(false);
  // Recently picked emoji, kept only on this device.
  const [recentEmoji, setRecentEmoji] = createSignal<string[]>(loadRecent());
  let plusBtn: HTMLButtonElement | undefined;
  let plusMenu: HTMLDivElement | undefined;
  let emojiBtn: HTMLButtonElement | undefined;
  // On a phone the bar is one row: +, the field, then the microphone until there are words, and Send after that.
  // The emoji picker opens from +, whose button it then stands above.
  const phone = useContext(InPhone);
  const words = () => draft().trim() !== '';
  const micShown = () => !room() && (!phone() || !words() || recording() !== null);
  const sendShown = () => !phone() || room() || words();
  /** A phone's + holds the emoji too. A room can only be written to, so there is no +: the emoji button stands in its place. */
  const emojiInMenu = () => phone() && !room();
  // The phone's field grows with the words, up to six lines; then it scrolls (the stylesheet's max-height).
  createEffect(on([draft, phone], ([, on]) => {
    const el = draftInput;
    if (!el || !on) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight + 2}px`;
  }));
  let emojiPicker: HTMLDivElement | undefined;
  createEffect(() => {
    if (!emojiOpen()) return;
    const anchor = phone() ? plusBtn : emojiBtn;
    if (emojiPicker && anchor) onCleanup(followAnchor(emojiPicker, anchor, 'start', anchor.closest<HTMLElement>('[data-composer-bar]') ?? undefined));
    // Opening moves focus into the picker without scrolling, since it is already placed where it
    // can be seen: on a computer to the search, so typing finds an emoji at once; on a touch
    // screen to the grid's one tab stop, so no on-screen keyboard comes up by itself.
    const typing = typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    queueMicrotask(() => emojiPicker?.querySelector<HTMLElement>(typing ? '[data-emoji-search]' : '[data-emoji-pick][tabindex="0"], [data-emoji-recent][tabindex="0"]')?.focus({ preventScroll: true }));
    // Escape closes it and goes back to the draft, text and caret as they were (after the last
    // pick, if any). Only a draft that cannot take focus sends it to the emoji button instead.
    const draftEl = draftInput;
    const before = draftEl ? { start: draftEl.selectionStart, end: draftEl.selectionEnd } : null;
    onCleanup(onEscape(() => {
      setEmojiOpen(false);
      const el = draftInput;
      if (!el || el.disabled) { (phone() ? plusBtn : emojiBtn)?.focus(); return; }
      const picked = pendingCaret !== null;
      el.focus({ preventScroll: true });
      if (!picked && before) el.setSelectionRange(Math.min(before.start, el.value.length), Math.min(before.end, el.value.length));
    }));
    // The picker stays open for several picks; a tap anywhere else (the draft, Send) closes it.
    const outside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      // Its own button puts it away with the click. On a phone that is +, whose next press opens its menu.
      if (target && (emojiPicker?.contains(target) || emojiBtn?.contains(target) || (emojiInMenu() && plusBtn?.contains(target)))) return;
      setEmojiOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    onCleanup(() => document.removeEventListener('pointerdown', outside, true));
  });
  // Where the next pick goes while focus is in the picker. Set on the draft only once it has
  // focus again: WebKit moves focus into a textarea on setSelectionRange, which would pull
  // focus out of the picker after every pick.
  let pendingCaret: number | null = null;
  const pickEmoji = (e: string, from: 'recent' | 'grid') => {
    const el = draftInput;
    const start = pendingCaret ?? el?.selectionStart ?? draft().length;
    const end = pendingCaret ?? el?.selectionEnd ?? start;
    const { next, caret } = insertEmoji(draft(), e, start, end);
    composerRevision++; withdrawSelf();
    setDraft(next);
    pendingCaret = caret;
    const recent = nextRecent(recentEmoji(), e);
    setRecentEmoji(recent);
    saveRecent(recent);
    // Focus stays in the picker for the next pick. Reordering the recent row can move the
    // pressed button out of the document and blur it, so focus goes back to that emoji's
    // button where it now is.
    const attr = from === 'recent' ? 'data-emoji-recent' : 'data-emoji-pick';
    queueMicrotask(() => {
      if (!emojiPicker || emojiPicker.contains(document.activeElement)) return;
      emojiPicker.querySelector<HTMLElement>(`[${attr}="${e}"]`)?.focus({ preventScroll: true });
    });
  };
  /**
   * Arrow keys move between emoji (recent first, then the grid), Up and Down to the emoji
   * drawn above or below, Home and End to the first and last. Enter or Space picks, as on any button.
   */
  const movePickerFocus = (e: KeyboardEvent) => {
    if (!emojiPicker || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const all = [...emojiPicker.querySelectorAll<HTMLButtonElement>('[data-emoji-recent], [data-emoji-pick]')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    // Rows are read from where the buttons are drawn; without layout (or before it), the picker's 8.
    const cells = all.map((b) => {
      const r = b.getBoundingClientRect();
      return { section: b.closest('[data-emoji-section]')?.getAttribute('data-emoji-section') ?? 'grid', top: r.top, left: r.left, width: r.width, height: r.height };
    });
    e.preventDefault();
    all[pickerMove(cells, at, e.key, EMOJI_COLUMNS)].focus();
  };
  const placePendingCaret = (el: HTMLTextAreaElement) => {
    if (pendingCaret === null) return;
    const at = Math.min(pendingCaret, el.value.length);
    pendingCaret = null;
    el.setSelectionRange(at, at);
  };
  // voice note: recorded here, then sent exactly like a chosen file
  const [recording, setRecording] = createSignal<{ rec: Recording; startedAt: number } | null>(null);
  const [recordedMs, setRecordedMs] = createSignal(0);
  const [starting, setStarting] = createSignal(false);
  const voiceFile = () => {
    const f = file();
    return f && isVoiceNote(200, f.name) ? f : null;
  };
  const voicePreview = createMemo(() => {
    const f = voiceFile();
    if (!f) return null;
    const url = URL.createObjectURL(f);
    onCleanup(() => URL.revokeObjectURL(url));
    return url;
  });
  // Bumped when the track changes or the composer goes away: a microphone
  // prompt answered after that must not start recording for another contact.
  let voiceGeneration = 0;
  // Bumped by the owner's own attachment edits (a pick, Remove, Close). A clip
  // that finishes after one of them must not replace or reopen that choice.
  // Attach's own switch to the file panel is not an edit.
  let attachmentEdit = 0;
  const dropRecording = () => {
    voiceGeneration++;
    const r = untrack(recording);
    setRecording(null);
    r?.rec.cancel();
  };
  onCleanup(dropRecording);
  // Another contact, room or box: a picture still being prepared (or a prepared one) belongs to
  // the place it was chosen for, so its late result is dropped and nothing of it stays here.
  createEffect(on(photoPlace, () => {
    attachmentEdit++;
    if (untrack(photo)) { setFile(null); if (fileInput) fileInput.value = ''; }
    if (photoPending) { photoPending = false; setNote(null); }
  }, { defer: true }));
  // Leaving the window stops an active recording (clip stays as an unsent
  // preview). If the mic prompt is still open (`starting`), bump generation so
  // a late grant does not start capture while the user is not looking. Do not
  // bump merely because recording is null — stopRecording clears it before
  // awaiting onstop, and blur+visibilitychange would then drop the clip.
  const onLeave = () => {
    if (untrack(recording)) {
      void stopRecording();
    } else if (untrack(starting)) {
      voiceGeneration++;
    }
  };
  const onVisibility = () => { if (document.visibilityState === 'hidden') onLeave(); };
  window.addEventListener('blur', onLeave);
  document.addEventListener('visibilitychange', onVisibility);
  // Said by the app itself too, where the window hides: a hidden page is not always told.
  onCleanup(onCaptureRelease(onLeave));
  onCleanup(() => {
    window.removeEventListener('blur', onLeave);
    document.removeEventListener('visibilitychange', onVisibility);
  });
  createEffect(() => {
    const r = recording();
    if (!r) return;
    const tick = setInterval(() => setRecordedMs(Date.now() - r.startedAt), 250);
    onCleanup(() => clearInterval(tick));
  });
  const stopRecording = async () => {
    const r = untrack(recording);
    if (!r) return;
    // Capture before await: a track switch bumps voiceGeneration and must not
    // land this clip as the new track's unsent preview.
    const generation = voiceGeneration;
    const edit = attachmentEdit;
    setRecording(null);
    const clip = await r.rec.stop();
    if (generation !== voiceGeneration || edit !== attachmentEdit) return;
    composerRevision++; withdrawSelf();
    if (!clip) {
      setNote(tr('uiNothingWasRecorded'));
      return;
    }
    if (clip.size > FILE_MAX_BYTES) {
      setNote(tr('uiThatClipIsOver14MBToo'));
      return;
    }
    if (fileInput) fileInput.value = '';
    setFile(clip);
    // Never over an open payment: the clip waits, and shows when the pay panel closes.
    if (untrack(mode) !== 'pay') setMode('file');
  };
  const startVoice = async () => {
    if (untrack(recording) || untrack(starting)) return;
    setNote(null);
    setStarting(true);
    const generation = voiceGeneration;
    try {
      const rec = await startRecording(() => void stopRecording());
      if (generation !== voiceGeneration) {
        // The track changed (or the composer closed) while the prompt was open.
        rec.cancel();
        return;
      }
      setRecordedMs(0);
      setRecording({ rec, startedAt: Date.now() });
    } catch (e) {
      if (generation === voiceGeneration) setNote(e instanceof Error ? e.message : tr('uiThisWindowCannotRecordAudio'));
    } finally {
      setStarting(false);
    }
  };
  // Inputs and navigation remain usable during a send. Only the submitted
  // revision may be cleared by its completion (including track A -> B -> A).
  let composerRevision = 0;
  /** False once this composer is gone: an awaited step after a press never acts on a disposed view. */
  let alive = true;
  onCleanup(() => { alive = false; });
  // Optimistic messages go out one after another, in the order pressed: a
  // second Send while the first is in flight queues behind it instead of
  // being ignored. Each keeps the ceiling it was pressed on.
  // The app-level queue holds press order, holds and the way back for text;
  // this composer only presses into it and lends it its box.
  const queue = props.actions.queue;
  const boxId = ++composerSeq;
  onCleanup(queue.attach({ id: boxId, key: () => trackKey(props.track), revision: () => composerRevision, draft, setDraft, note, setNote }));
  const pressedAt = (revision: number): PressedAt => ({ box: boxId, revision });
  // Going offline invalidates undispatched approvals, not unchanged inputs
  // belonging to an operation that already reached the host and succeeds.
  let approvalRevision = 0;
  // `recipient`: approved on the owner's other device (owner_device_approval_v1);
  // the wait is for the node's first-contact grant (single use, ≤ 120 s).
  const [ownerWait, setOwnerWait] = createSignal<{ approval: OwnerContactApproval; revision: number; send: () => Promise<void>; recipient?: string; message?: { track: TrackRef; text: string } } | null>(null);
  // Owner approval v1: the request is out; the owner's other device approves it.
  const [deviceWait, setDeviceWait] = createSignal<{ view: ApprovalView; revision: number; peer: string; cap: number; budget?: number; send: () => Promise<void>; message?: { track: TrackRef; text: string } } | null>(null);
  const contactWaiting = () => ownerWait() !== null || deviceWait() !== null;
  // A tripped spend breaker: from the last refused send, else the grant's standing pause.
  const [breakerFromSend, setBreakerFromSend] = createSignal<BreakerReason | null>(null);
  const breaker = (): BreakerReason | null => breakerFromSend() ?? (props.budget?.node_grant?.breakers?.paused ? 'grant_paused' : null);
  const noteBreaker = (r: Outcome<unknown>) => setBreakerFromSend(r.ok ? null : breakerReason(r.error.code));
  usePairingActivity(() => busy() || paying() !== null || review() !== null || contactWaiting());
  /** A first-contact message whose approval request is still being made (no wait object yet). */
  let requesting: { track: TrackRef; text: string } | null = null;
  /** Bumped when the owner leaves: every approval continuation checks it after each await and stops. */
  let leaveGeneration = 0;
  /** A self approval (node #818) is being made for the press in progress. */
  let selfInFlight = false;
  /** Anything that ends that press (leave, edit, a money stop) tells the host at once, so it posts nothing. */
  const withdrawSelf = () => {
    if (!selfInFlight) return;
    selfInFlight = false;
    props.actions.firstContactSelfWithdraw?.();
  };
  /** Armed by this device after its press had already ended: the next Send of a message to the same
   *  contact with the same limits uses it (no second approval); nothing sends by itself. */
  let selfArmed: { peer: string; cap: number; budget: number | undefined; until: number; contact?: number } | null = null;
  /** `leaving`: the owner moved away (another chat, another page); the waiting text is kept on its chat. */
  const cancelOwner = (leaving = false) => {
    if (leaving) leaveGeneration++;
    withdrawSelf();
    const pending = untrack(ownerWait);
    const device = untrack(deviceWait);
    const asking = requesting;
    requesting = null;
    setOwnerWait(null);
    // A device request has no cancel at the node: stop waiting here; it expires by itself.
    setDeviceWait(null);
    if (pending && !pending.recipient) void props.actions.ownerCancel(pending.approval.id);
    const message = pending?.message ?? device?.message ?? asking;
    // Its card keeps the words from here: never on a card and in the field too.
    if (leaving && message && untrack(() => drafts.text(trackKey(message.track))) === message.text) drafts.forget(trackKey(message.track));
    if (leaving && message) props.actions.keepUnsent(message.track, message.text, tr('uiYouLeftBeforeTheOwnerApprovedThisFirst'));
  };
  /** Approved on the other device: wait for the node's grant for this recipient, then send at once. */
  const deviceApproved = (w: NonNullable<ReturnType<typeof deviceWait>>, view: ApprovalView) => {
    setDeviceWait(null);
    if (!view.grant_op) {
      setOwnerExpired(true);
      setNote(tr('uiContactApprovalExpiredNothingWasSentAskAgain'));
      return;
    }
    setOwnerWait({
      approval: {
        id: view.grant_op,
        request: { client_id: view.client_id, grant_op_id: view.grant_op, recipient: w.peer, max_total_msat: w.cap, contact_budget_msat: w.budget ?? 0 },
        owner_command: '',
        approval_window_secs: 120,
        ready: false,
        expires_at_ms: Date.now() + 120_000,
      },
      revision: w.revision,
      send: w.send,
      recipient: w.peer,
      ...(w.message ? { message: w.message } : {}),
    });
  };
  // The box owner may approve at the box console instead of on the other device
  // (`konsensus approve first-contact --op <budget op>`). Watch for that grant
  // too, for exactly this contact and cap; the node still consumes it once.
  createEffect(() => {
    const w = deviceWait();
    if (!w) return;
    let stopped = false;
    let polling = false;
    const timer = window.setInterval(async () => {
      if (stopped || polling) return;
      polling = true;
      const r = await props.actions.ownerStatus('', w.peer, w.cap);
      polling = false;
      if (stopped || deviceWait() !== w || !r.ok || !r.value.ready) return;
      // The host now holds that grant for this exact send; it goes as approved.
      setDeviceWait(null);
      await w.send();
    }, 2000);
    onCleanup(() => { stopped = true; window.clearInterval(timer); });
  });
  /**
   * What the chat just left does not keep: an invoice made here and put in the field by "Send in
   * chat" is no typed text, and an empty field the assistant opened has nothing to mark.
   */
  const leaveField = (left: string) => {
    const inv = untrack(created);
    const text = untrack(() => drafts.text(left));
    if (text === '' || text === inv?.bolt11) drafts.forget(left);
  };
  onCleanup(() => { cancelOwner(true); leaveField(shownChat); });
  createEffect(() => { if (props.moneyBlocked) { approvalRevision++; withdrawSelf(); cancelOwner(); } });
  const [ownerCountdown, setOwnerCountdown] = createSignal(0);
  const [ownerExpired, setOwnerExpired] = createSignal(false);
  createEffect(() => {
    const pending = ownerWait();
    if (!pending) return;
    const remote = pending.approval.approval_window_secs !== undefined;
    let deadline = pending.approval.expires_at_ms;
    let delay = 1000;
    let nextPoll = Date.now() + delay;
    let polling = false;
    const expire = () => {
      cancelOwner();
      setOwnerExpired(true);
      setNote(tr('uiContactApprovalExpiredNothingWasSentGetA'));
    };
    const tick = async () => {
      if (ownerWait() !== pending) return;
      setOwnerCountdown(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
      if (remote && Date.now() >= deadline) { expire(); return; }
      if (polling || Date.now() < nextPoll) return;
      polling = true;
      const result = await props.actions.ownerStatus(pending.approval.id, pending.recipient);
      polling = false;
      if (ownerWait() !== pending) return;
      if (composerRevision !== pending.revision) { cancelOwner(); return; }
      if (remote && Date.now() >= deadline) { expire(); return; }
      if (!result.ok) {
        if (result.error.code === 'owner_contact_expired') { expire(); return; }
        cancelOwner();
        setNote(result.error.message);
      } else {
        deadline = Math.min(deadline, result.value.expires_at_ms);
        if (remote && Date.now() >= deadline) { expire(); return; }
        if (result.value.ready) {
          setOwnerWait(null);
          // Approved: from here it is a queued send like any other (its own
          // bubble, the box free, the same hold), in turn behind earlier ones.
          await pending.send();
        } else {
          // A device-approved grant is valid briefly: keep checking every second.
          delay = remote && !pending.recipient ? Math.min(delay * 2, 10000) : 1000;
          nextPoll = Date.now() + delay;
        }
      }
    };
    setOwnerCountdown(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    const timer = setInterval(() => void tick(), 1000);
    onCleanup(() => clearInterval(timer));
  });
  // Budget refreshes replace the object every three seconds. Only an actual
  // authority/mode change invalidates a pending owner request.
  const ownerContext = createMemo(() => `${mode()}:${props.budget?.paused ?? false}`);
  createEffect(on(ownerContext, () => { composerRevision++; withdrawSelf(); cancelOwner(); }, { defer: true }));

  const room = () => props.track.kind === 'room';
  const modes = (): Mode[] => (room() ? ['message'] : ['message', 'pay', 'request', 'file']);
  /** The chat this composer last stood in, once its own effects have run. */
  let shownChat = untrack(chat);
  // A new track starts in message mode with a clean composer; only the words typed there are kept.
  createEffect(
    on(
      () => trackKey(props.track),
      (now) => {
        cancelOwner(true);
        leaveField(shownChat);
        shownChat = now;
        setOwnerExpired(false);
        setBreakerFromSend(null);
        composerRevision++; withdrawSelf();
        setMode('message');
        setNote(null);
        // The paid-waiting words answered a Send in the chat that was left.
        setWaitShown(false);
        setPaidLine(null);
        setRaisedFrom(null);
        // A quote already read for the chat just opened is its own: keep it, or its
        // read would start again (and a Send pressed on it would wait for that).
        if (untrack(door)?.peer !== target()) setDoor(null);
        dropRecording();
        setFile(null);
        if (fileInput) fileInput.value = '';
        setBolt11('');
        setInvoiceRead(null);
        reviewWhenRead = null;
        setCreated(null);
        setPubkey('');
        setAmount('');
        setMemo('');
        setFieldsByAi(false);
      },
      { defer: true },
    ),
  );
  createEffect(on([mode, payKind, bolt11, invoiceRead, pubkey, amount, memo, denom, () => trackKey(props.track)], () => setReview(null), { defer: true }));
  // A draft from the AI track: fill this composer once. Sending is still the
  // owner's press, with the cost shown and the spend approval unchanged.
  createEffect(
    on(
      () => [props.prefill?.seq, trackKey(props.track)] as const,
      () => {
        const p = props.prefill;
        // AI drafts are for one peer; an Unsent card can be in a room too.
        if (!p || p.key !== trackKey(props.track) || (room() && !p.unsentId)) return;
        if (p.unsentId && (draft().trim() || mode() !== 'message')) {
          // Never over a newer message: the Unsent card stays until the box is free.
          setNote(tr('uiSendOrClearTheMessageInTheBox'));
          props.onPrefillUsed?.();
          return;
        }
        if (!p.unsentId && p.mode === 'message' && draft().trim() && draft() !== p.text) {
          // Nor does the assistant's text replace words that waited in this chat.
          setNote(tr('uiSendOrClearFirst'));
          props.onPrefillUsed?.();
          return;
        }
        cancelOwner();
        setOwnerExpired(false);
        composerRevision++; withdrawSelf();
        setMode(p.mode);
        // Put back from a card: say where the words went, and that Send asks for the price again.
        setNote(p.unsentId ? tr('chatBackInTheMessageField') : null);
        if (p.mode === 'message') setDraft(p.text);
        const draftAmount = p.sats === null ? '' : amountText(Math.round(p.sats * 1000), denom());
        if (p.mode === 'pay') {
          setPayKind('keysend');
          setAmount(draftAmount);
          setMemo('');
        }
        if (p.mode === 'request') {
          setAmount(draftAmount);
          setMemo(p.text);
        }
        // Put back from an Unsent card: the owner's own words, not the assistant's.
        setDrafted(!p.unsentId);
        if (p.unsentId) props.actions.discardUnsent(props.track, p.unsentId);
        props.onPrefillUsed?.();
      },
    ),
  );

  // "Write instead" on a call nobody answered: Pay, Request or Attach closes back to the message bar, which
  // keeps its words. Like choosing another panel in the menu, what was filled in there stays for a return.
  createEffect(
    on(
      () => props.writeSeq,
      () => {
        if (mode() === 'message') return;
        composerRevision++; withdrawSelf();
        setMode('message');
        setNote(null);
      },
      { defer: true },
    ),
  );

  // A request card's Pay: the Pay composer with that invoice. Its review opens
  // when the host has read the amount; paying is still the review's confirm.
  createEffect(
    on(
      () => props.payRequest?.seq,
      () => {
        const p = props.payRequest;
        if (!p || room()) return;
        cancelOwner();
        setOwnerExpired(false);
        composerRevision++; withdrawSelf();
        setNote(null);
        setMode('pay');
        setPayKind('invoice');
        reviewWhenRead = p.bolt11;
        // Re-set even when unchanged, so the amount is read (and reviewed) again.
        setBolt11('');
        setBolt11(p.bolt11);
      },
      { defer: true },
    ),
  );

  const line = () => spendLine(props.spend, props.now);
  const spends = () => mode() !== 'request';
  /**
   * How this pay press pays (payOnce.ts): on the box's own Mac a request is
   * paid by one Touch ID for exactly it, or cannot be paid yet. Messages, files
   * and node payments keep the spend window.
   */
  const payWay = (): PayPath => (mode() !== 'pay' ? 'window'
    : payKind() === 'invoice' ? props.actions.payPath?.() ?? 'window'
    : directPath(props.actions.oneMac?.() === true));
  /** Why this pay press cannot pay from here, in one plain line. */
  const cannotLine = () => (payKind() === 'keysend' ? tr('payDirectCannotYet') : props.actions.payCannotText?.() ?? tr('payCannotYet'));
  /** A spend window must be opened before this press can spend. */
  const windowClosed = () => !line().open && payWay() === 'window';
  const target = () => (props.track as { id: string }).id;
  // The name every sentence about money in the composer uses: the name you gave the contact, else a plain
  // "New contact"; never the contact's self-chosen name. A room keeps its room name.
  const moneyWho = () => (props.track.kind === 'peer' ? peerPlainName(target()) : props.name);
  /** An invoice's description, said as its payee's own words: "<name> writes: …". */
  const payeeWrites = (payee: string, words: string) => {
    const v = payeeKnown(payee, props.track.kind === 'peer' ? provenKeyOf(target()) : null, moneyWho());
    // The same name the payee line and Touch ID say, or none.
    const said = v.kind === 'theirs' ? plainName(petnameShownOf(target())) : null;
    return tr('payPayeeWrites', said ?? tr('payThePayee'), words.trim());
  };
  /** One contact, and this Mac approves with Touch ID. */
  const touchable = () => spends() && !room() && props.actions.device()?.state === 'registered' && props.actions.deviceApprovalRefused?.() !== true;
  /** A phone that cannot spend: every send from it is refused, so Send waits with the reason. */
  // A press that would be this phone's own Face ID contact approval is not a send: the gate
  // stands aside for exactly that press, which is how a phone with no grant gets one.
  const phoneGate = () => (spends() && !room() && !needsTouch() ? props.actions.sendGate?.(target()) ?? null : null);
  /** The first message to someone new, from a phone that cannot spend: its price is said once, inside the reason. */
  const gatedFirst = () => phoneGate() !== null && doorWanted();
  const budget = () => props.budget ?? null;
  /** The book's rolling limits apply even when a separate spending window supplies authority. */
  const appBudgetRemaining = () => bookRemaining(budget(), target(), room());
  /** The current node grant covers this contact and the displayed send ceiling (`liveGrantLeft`, as the meet page reads it). */
  const grantInput = (): GrantInput => ({
    budget: budget(), target: target(), room: room(), costMsat: shown().msat, nowMs: Math.max(props.now, Date.now()),
    budgetStale: !!props.budgetStale, spendPending: props.spend?.state === 'pending', noEnvelopeFor: props.actions.noEnvelopeFor(),
    readmit: readmit(), message: mode() === 'message',
  });
  const liveGrantRemaining = (): number | null => liveGrantLeft(grantInput());
  // A door total the node refused before paying: never sent again as the cap.
  // Held by the Shell per contact, so it outlives this composer and other chats.
  const refusedFor = (peer: string) => props.actions.doorRefusedFor(peer);
  /**
   * The one decision that refuses a press before anything else, Touch ID included: its words, or null.
   * Label, title, disabled and submit all read it, so they can never disagree.
   */
  const pressRefused = (): string | null => (viaBudget() && sendStopsAt(stand(), true) ? tr('firstShortButton') : null);
  /** The next tap here needs a new contact approval, not an already live grant. */
  const needsTouch = () =>
    // A contact approval is a messaging approval: it never pays a request (F4).
    mode() !== 'pay' &&
    // On a Mac with its own box the weekly budget is the one approval (owner decision): never a contact's too,
    // before it is approved (its card comes instead) or after (the next Send sends).
    props.actions.weeklyNeeded?.() !== true && props.actions.weeklyBox?.() !== true &&
    touchable() && !budget()?.paused && props.spend?.state !== 'pending' && liveGrantRemaining() === null &&
    // A higher door total after a refusal is never sent on the old approval: a fresh Touch ID.
    (refusedFor(target()) !== null || !(line().open || ((mode() === 'message' || mode() === 'file') && budget()?.autopay.state === 'open')) ||
      props.actions.noEnvelopeFor()?.toLowerCase() === target().toLowerCase() ||
      !!budget()?.node_grant?.envelopes && (budget()!.node_grant!.envelopes![target().toLowerCase()] ?? 0) <= Math.max(props.now, Date.now()));
  /**
   * Messages go through the budget unless the owner opened the ten-minute
   * window by hand with no budget approval, or the host has no budget to show.
   */
  const viaBudget = () =>
    // Messages and files share budget / window rules; pay & request stay manual. The one decision: `sendsViaBudget`.
    (mode() === 'message' || mode() === 'file') && sendsViaBudget(budget(), line().open, touchable() && liveGrantRemaining() !== null);
  // A known contact the node would not re-admit from the budget after a
  // reconnect (its grant does not budget them yet): the door card, once more.
  const [readmitFor, setReadmitFor] = createSignal<string | null>(null);
  /** The box will not take this answer whatever is approved (a session exists, the door is over the message limit): who to ask for an invitation. */
  const [askInviteFor, setAskInviteFor] = createSignal<string | null>(null);
  const [askInviteCopied, setAskInviteCopied] = createSignal<'ok' | 'fail' | null>(null);
  const readmit = () => !room() && readmitFor() === target();
  // Genome quoted_readmission_v1: after a reconnect or restart the contact
  // asks for admission again and the node kept their signed quote. The
  // owner sees it here, inside the all-in cost, and sends
  // once more at that price (the same message keeps its operation).
  const [readmitQuote, setReadmitQuote] = createSignal<{ peer: string; price: AdmissionPrice } | null>(null);
  // Whatever the mode: Send in chat shows (and caps) a message from Request.
  const readmitPrice = (): AdmissionPrice | null => {
    const q = readmitQuote();
    return q && !room() && q.peer === target() ? q.price : null;
  };
  // Is this send a first contact? While the budget decides, exactly when it
  // has no line for this peer, whatever the thread holds: inbound history
  // does not open their door for us (merge-gate finding 7). Otherwise, when
  // we have never sent to them. (A cost-free stand: `shown` depends on this.)
  const doorWanted = () => firstContactWanted(budget(), target(), room(), readmit(), !!props.admissionResume, props.firstContact);
  // Build flag VITE_TOUCH_SEND_FIRST (default off): first-message Touch ID on
  // a node whose confirmed overview names relation_envelope_id_v1, before any
  // grant exists yet.
  const touchFirstBindable = () => {
    if (!touchSendFirstEnabled()) return false;
    const b = budget();
    return !props.budgetStale && !!b && b.node_grant == null && props.relationEnvelopeIdCapable === true;
  };
  // A resume replaces a held charge. Only the host knows its fee allowance,
  // so let it check the replacement against the book rather than counting
  // the full cap twice here. Approval, pause and grant gates still apply.
  /** What the next press costs, as the budget stands it against. */
  const standCost = () => (mode() === 'message' && props.admissionResume ? 0 : shown().msat);
  const stand = () => budgetStand(budget(), target(), room(), standCost(), readmit(), mode() === 'message');
  /** The budget a first Send gives this contact, with no picker (null when it is not a first Send). */
  const firstDefault = (): number | null => {
    const st = stand();
    return st.kind === 'first' ? firstBudgetDefault(st, budget(), standCost()) : null;
  };
  // Message mode only: the door quote prices a chat message, not a file (a file to a
  // stranger is priced by its own path), so a chosen file never reads it here. And only
  // when they have shared no price: a contact whose price is known keeps its flow, where
  // the sheet reads the door quote when it opens.
  const composed = () => mode() === 'message' && draft().trim() !== '' && props.quote?.peer_msat === null;
  /** The budget pays by itself now (open, not paused, not waiting for the owner): it decides every send. */
  const budgetPays = () => { const b = budget(); return !!b && b.autopay.state === 'open' && !b.paused && !b.waiting_for_owner; };
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    if (props.moneyBlocked) { setDoor(null); return; }
    // A card read but not dialled (VITE_KNOCK_IN_SEND): its signed prices are
    // the quote the owner approves; "Approve & send" dials first, and the node
    // refuses before paying if their live price is over this total.
    const card = cardPriced();
    if (card) {
      if (untrack(door)?.peer === target() && untrack(door)?.quote) return;
      setDoor({ peer: target(), quote: cardQuote(card) });
      return;
    }
    // A contact not yet admitted is priced by their door quote (admission +
    // message + fee ceiling) whenever the next press approves or sends: a
    // Touch ID approval, the open spend window, or the first-spend sheet.
    // Otherwise the approval and the cap would be the bare message price,
    // which the admission does not fit, and the node refuses every send.
    // A phone that cannot spend never reaches the sheet (the gate stops Send first), so
    // its reason reads the quote here; reading a quote approves and pays nothing.
    // A typed message reads it too: without it a stranger whose price table never
    // arrived (no session yet) has no price, Send stays disabled, and the sheet that
    // would read it can never open. Reading it asks their box for its price (their node
    // signs a quote); it approves, opens and pays nothing.
    // While the budget pays by itself, every first contact (`firstContactWanted`) reads it, whatever
    // the stand: one its budget cannot hold (`first_short`) is stood against their door total too, so
    // the page says the true price, door included.
    if (room() || !doorWanted() || (mode() !== 'message' && mode() !== 'file') || !(budgetPays() || (stand().kind === 'off' && (firstSpendOpen() || needsTouch() || line().open || liveGrantRemaining() !== null || phoneGate() !== null || composed())))) return;
    const peer = target();
    // Read again whenever the door is cleared (Retry, an expiry), whatever else changed.
    if (door()?.peer === peer) return;
    const request = { peer, quote: null, loading: true };
    setDoor(request);
    if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined; }
    // Their box answers one price request per 10 s from us. A refusal for that reason
    // says when to ask again: wait that long (at most 30 s) and ask once more, still
    // showing the price as loading. Asking pays and reserves nothing. A second refusal,
    // or any other error, ends here; Retry clears the door and asks again.
    const read = (again: boolean) => void props.actions.doorQuote(peer).then((quote) => {
      if (untrack(door) === request) setDoor({ peer, quote });
    }).catch((error) => {
      if (untrack(door) !== request) return;
      const wait = again ? null : quoteRetryAfterMs(error);
      if (wait === null) { setDoor({ peer, quote: null, error }); return; }
      retryTimer = setTimeout(() => { retryTimer = undefined; if (untrack(door) === request) read(true); }, wait);
    });
    read(false);
  });
  // The chat closing or the view going away during that wait asks nothing more.
  onCleanup(() => { if (retryTimer !== undefined) clearTimeout(retryTimer); });
  // A door quote read after the refusal that asks for less than the refused
  // total is new terms from their node: the refusal no longer applies. The
  // same or a higher total keeps it (blocked, or a fresh Touch ID).
  createEffect(() => {
    const d = door();
    const refused = d ? refusedFor(d.peer) : null;
    if (d && refused !== null && d.quote && Number.isSafeInteger(d.quote.total_msat) && d.quote.total_msat < refused) props.actions.setDoorRefused(d.peer, null);
  });
  // "Try again at this total": a one-shot pass for one contact, one exact total
  // and one Send press. It never clears the stored refusal, so the queue and
  // every retry still see it; only this composer's own pre-check is lifted, for
  // the press that takes it. The press still goes the normal way.
  const [doorPass, setDoorPass] = createSignal<DoorPass | null>(null);
  const passFitsHere = (peer: string, total: number) => passFits(doorPass(), peer, total, props.actions.doorRefusal(peer));
  /** Used up by the press that asks for it, whatever happens to that press. */
  /** The refusal this press's pass lifts (its sequence number), or null. */
  const takePass = (peer: string, cap: number): number | null => {
    const pass = untrack(doorPass);
    const fits = untrack(() => passFitsHere(peer, cap));
    setDoorPass(null);
    return fits && pass ? pass.seq : null;
  };
  // Another contact, or a quote at any other total: the pass is void.
  createEffect(() => {
    const p = doorPass();
    if (!p) return;
    const d = door();
    const refusal = props.actions.doorRefusal(p.peer);
    if (target().toLowerCase() !== p.peer || (d?.quote && d.quote.total_msat !== p.total) || refusal?.seq !== p.seq) setDoorPass(null);
  });
  /** The fresh door quote this contact refused before, when no pass is live for it. */
  const refusedHere = () => {
    const d = doorWanted() ? door() : null;
    const q = d && !d.loading ? d.quote : null;
    if (!q || !Number.isSafeInteger(q.total_msat) || q.total_msat <= 0 || q.expires_at * 1000 <= props.now) return null;
    const refused = refusedFor(target());
    return refused !== null && q.total_msat <= refused && !passFitsHere(target(), q.total_msat) ? { peer: target(), total: q.total_msat } : null;
  };
  const needsFirstSpend = () => viaBudget() && stand().kind === 'off' && !needsTouch();
  createEffect(() => { if (!needsFirstSpend()) setFirstSpendOpen(false); });
  createEffect(on(() => trackKey(props.track), () => setFirstSpendOpen(false), { defer: true }));
  createEffect(on(mode, () => setFirstSpendOpen(false), { defer: true }));
  const presetChosen = () => {
    const b = budget();
    const id = presetPick() ?? b?.preset ?? 'careful';
    return b?.presets.find((p) => p.id === id) ?? b?.presets[0] ?? null;
  };
  const blocked = (): string | null => {
    if (room() && props.roomQuote && props.roomQuote.unreachable.length > 0) {
      const names = props.roomQuote.unreachable.map(props.nameOf).join(', ');
      return tr('uiNotEveryMemberIsAConnectedPeerYour', names);
    }
    return null;
  };

  // Read the invoice amount as it is pasted: the cost is shown before paying.
  createEffect(
    on(bolt11, (text) => {
      setInvoiceRead(null);
      const value = text.trim();
      if (!value) return;
      void props.actions.readInvoice(value).then((r) => {
        if (bolt11().trim() !== value) return;
        const fromCard = reviewWhenRead === value;
        reviewWhenRead = null;
        if (r.ok) {
          setInvoiceRead(r.value);
          setNote(null);
          // Same as pressing Pay: the review, with the host's reading of the invoice.
          if (fromCard && mode() === 'pay' && payKind() === 'invoice' && !props.moneyBlocked && !windowClosed() && !busy()) {
            setReview(invoiceReview(r.value));
          }
        } else setNote(r.error.message);
      });
    }),
  );

  // The door card (genome first_contact_grant_v1): before a first paid message
  // to a stranger, read the stranger's own signed quote once. Its total is the
  // cap the owner confirms; the node pays that very invoice. A missing or
  // expired first-contact quote disables Send and offers a read-only retry.
  const [door, setDoor] = createSignal<{ peer: string; quote: FirstContactQuote | null; loading?: boolean; error?: unknown } | null>(null);
  const pendingDoor = (): Doorstep | null => {
    const d = props.pendingDoor;
    return d && !room() && props.track.kind === 'peer' && d.node_id.toLowerCase() === target().toLowerCase() ? d : null;
  };
  /**
   * A read card prices the message by its signed quote only for a contact who
   * still pays the door. Someone already written to keeps the live price; the
   * press still dials the card first.
   */
  const cardPriced = (): Doorstep | null => (doorWanted() ? pendingDoor() : null);
  /**
   * A read card not dialled yet (VITE_KNOCK_IN_SEND): every send path dials it
   * here, right before the send, after recipient, text and cap are frozen, so
   * an edit during the dial can never ride on this press. A failed dial is a
   * send that never left: nothing is paid and the message comes back.
   */
  const dialFirst = async (t: TrackRef, card: Doorstep | null | undefined, dial: Actions['dialDoor']): Promise<ActionError | null> => {
    if (!card || t.kind !== 'peer' || card.node_id.toLowerCase() !== t.id.toLowerCase()) return null;
    // A send queued behind the first one: that send opened their door while
    // this one waited, so dialling the card again is needless (and may fail,
    // or hit an expired card). Asked of the app, not this chat, at send time.
    if (!props.actions.doorPending(card.node_id)) return null;
    const failed = await dial(card);
    return failed === null ? null : { code: 'not_dispatched', message: failed };
  };
  /**
   * Checked again right before a message is dispatched, not only at the press:
   * a message queued behind a send that was refused must not go out at a cap
   * their node already refused. Never dispatched, never dialled: it comes back
   * unsent. (A file's cap includes the file price, so a refusal never blocks it.)
   */
  /** `lifted`: the refusal this very press took a "Try again" pass for (its sequence number). */
  const refusedAtSend = (peer: string, cap: number, lifted: number | null = null): ActionError | null => {
    return refusalBlocks(props.actions.doorRefusal(peer), cap, lifted) ? { code: 'not_dispatched', message: tr('uiFirstContactRefusedAtThisTotal') } : null;
  };
  /** The card and dial action as they are at the press: the send may run after this chat is gone. */
  const dialAtPress = () => untrack(() => ({ card: props.pendingDoor, dial: props.actions.dialDoor }));
  const doorQuote = (): FirstContactQuote | null => {
    const d = door();
    return d && !room() && d.peer === target() ? d.quote : null;
  };
  /**
   * The stranger's signed quote for this chat, valid but past its expiry at
   * `now`: Send reads it again before anything is approved or paid. Never a
   * read card's quote (only a new card brings fresh prices).
   */
  const doorLapsed = (now: number) => {
    const d = doorWanted() && !cardPriced() ? door() : null;
    const q = d && !d.loading && d.peer === target() && !room() ? d.quote : null;
    return !!q && Number.isSafeInteger(q.total_msat) && q.total_msat > 0 && q.expires_at * 1000 <= now;
  };

  /**
   * The conversation quote's refusal in plain words. Host text, paths and
   * status codes never show under the composer: a refusal the app has no
   * words for says the price can't be read, and its detail stays behind ⓘ.
   */
  /** The ordinary request to be added: the other person pastes it whole. */
  const askInviteText = () => addRequest(props.ownId, readOwnName(props.ownId) ?? ownNames()[0]);
  const reachNow = () => (room() ? undefined : props.actions.reach?.(target()));
  const sendUnavailableLine = (reason: string): string => {
    const known = quoteProblemMessage(reason, moneyWho(), reachNow());
    if (known) return known;
    // A fixed host line with its own Danish row (`hostCopy`): the app's words, not the host's.
    if (reason === UPGRADE_FOR_ALL_IN) return tr('uiPriceUnavailable', hostText(UPGRADE_FOR_ALL_IN));
    return tr('caPriceCannotBeReadNow');
  };
  /** Only for a refusal shown as the generic line: the host's own words, folded behind ⓘ. */
  const priceDetail = (): string | null => {
    const reason = props.quote?.send_unavailable;
    if (!reason || room() || cardPriced() || priceProblem() !== tr('caPriceCannotBeReadNow')) return null;
    return reason;
  };
  const priceProblem = (): string | null => {
    if (props.admissionResume && mode() === 'message') return null;
    if (ownerExpired()) return tr('uiContactApprovalExpiredGetAFreshQuote');
    if (!room() && !cardPriced()) {
      // Priced live, but the send would dial this expired card first.
      if (cardExpired()) return tr('uiTheirCardHasExpired');
      if (props.quoteError) return quoteProblemMessage(props.quoteError.error, moneyWho(), reachNow()) ?? tr('caPriceCannotBeReadNow');
      if (!props.quote) return tr('uiPriceLoading');
      if (props.quote.send_unavailable) return sendUnavailableLine(props.quote.send_unavailable);
    }
    if (readmitPrice()) return Number.isSafeInteger(readmitPrice()!.total_msat) && readmitPrice()!.total_msat > 0 ? null : tr('uiPriceUnavailableInvalidPrice');
    if (room()) return props.cost ? null : tr('uiPriceLoading');
    if (doorWanted() && door()) {
      const d = door()!;
      if (d.loading) return tr('uiPriceLoading');
      // The page after an accept says the very same (`doorQuoteProblem`).
      const unread = doorQuoteProblem(d, moneyWho(), reachNow());
      if (unread || !d.quote) return unread ?? tr('uiPriceUnavailableFirstContactQuoteUnavailable');
      // An expired quote is read again when Send is pressed (doorLapsed), with no
      // line of its own; a read card's own quote cannot be read again.
      if (d.quote.expires_at * 1000 <= props.now && cardPriced()) return tr('uiTheirCardHasExpired');
      const refused = refusedFor(target());
      if (refused !== null && d.quote.total_msat <= refused && !passFitsHere(target(), d.quote.total_msat)) return tr('uiFirstContactRefusedAtThisTotal');
      return null;
    }
    // A read card is priced only by its own signed quote, never by a live price read.
    if (cardPriced()) return tr('uiPriceLoading');
    const q = props.quote!;
    if (q.peer_msat === null) return tr('uiPriceUnavailablePeerHasNotSharedAPrice');
    if (!Number.isSafeInteger(q.peer_msat) || q.peer_msat < 0) return tr('uiPriceUnavailableInvalidPeerPrice');
    if (q.peer_stale) return tr('uiPriceUnavailablePeerPriceIsStale');
    if (!Number.isSafeInteger(q.max_routing_fee_msat) || q.max_routing_fee_msat! < 0)
      return tr('uiPriceUnavailableRoutingFeeAllowanceMissing');
    if (!props.cost || !Number.isSafeInteger(props.cost.msat)) return tr('uiPriceUnavailableInvalidPrice');
    return null;
  };
  const paymentResult = (result: Outcome<unknown>) => {
    if (!result.ok) {
      const line = paidLineAfterRefusal(result.error);
      if (line) setPaidLine(line);
      return;
    }
    const receipt = result.value as SendReceipt;
    setPaidLine(paidAmount(receipt.amount_msat + (receipt.readmission_msat ?? 0), receipt.fee_paid_msat));
  };
  // Display only: the parts of the ceiling when they provably add up to it.
  const breakdown = () =>
    mode() !== 'message' || props.admissionResume || room() || doorWanted() || readmitPrice() || paidLine() || priceProblem()
      ? null
      : priceBreakdown(props.quote, messageShown().msat);
  const priceLine = () => {
    if (!draft().trim() || gatedFirst()) return null;
    if (paidLine()) return paidLine();
    if (priceProblem()) return priceProblem();
    const cap = messageShown().msat;
    if (cap === null) return tr('uiPriceLoading');
    if (readmitPrice() || (raisedFrom() !== null && cap > raisedFrom()!)) return tr('uiPriceWentUpToSend', fmtAmount(cap, 'up'));
    return tr('uiUpToIncludesMaxRoutingFee', fmtAmount(cap, 'up'));
  };

  /** The first message's ceiling while gated, in whole sats rounded up, only from a fresh, valid quote: stale or unknown says nothing. */
  const gatedFirstTotal = (): string | null => {
    if (!gatedFirst() || readmitPrice() || priceProblem() || props.budgetStale || doorLapsed(props.now)) return null;
    const q = doorQuote();
    if (!q) return null;
    // The tightest true ceiling, never "about": up to 6 sats already covers 5,001 msat.
    if (denom() === 'btc') return fmtAmount(q.total_msat, 'up');
    const whole = wholeSats(q.total_msat, 'up').sats;
    return `${satsWhole(whole)} ${whole === 1 ? 'sat' : 'sats'}`;
  };

  /** The first message's all-in ceiling from a fresh quote, in sight by the field; none while a price problem or the reply line says it. */
  const firstMessageMax = (): { msat: number; text: string } | null => {
    // Gated: the reason under the field already carries this one price.
    if (room() || readmit() || gatedFirst() || priceProblem() || !doorWanted()) return null;
    const q = doorQuote();
    if (!q || !Number.isSafeInteger(q.total_msat) || q.total_msat <= 0 || doorLapsed(props.now)) return null;
    return { msat: q.total_msat, text: shownTotal(q.total_msat, [q.admission_msat, q.message_msat, q.max_routing_fee_msat ?? 0]) };
  };
  /**
   * The most this press can cost, in sight by the field, when the header's price does not tell it: a
   * first contact always; otherwise only when the ceiling is above the price by more than the ordinary
   * fee ceiling (which stays behind ⓘ). Not while the reply line or a price problem says it.
   */
  const pressMax = (): { msat: number; text: string; first: boolean } | null => {
    // Said for a message being written: an empty field promises nothing.
    if (!draft().trim()) return null;
    const first = firstMessageMax();
    if (first) return { ...first, first: true };
    if (room() || readmit() || gatedFirst() || priceProblem() || mode() !== 'message') return null;
    const cap = messageShown().msat;
    const c = props.cost;
    if (cap === null || !c || !props.quote) return null;
    const fee = props.quote.max_routing_fee_msat ?? 0;
    const price = Math.max(0, c.msat - fee);
    if (cap - price <= fee) return null;
    return { msat: cap, text: fmtAmount(cap, 'up'), first: false };
  };
  const [priceOpen, setPriceOpen] = createSignal(false);
  /** What the ceiling over Send is made of, as the header's ⓘ says it on a computer: only parts the box named. */
  const priceFacts = () => {
    const cap = pressCost()!, door = doorParts(), b = breakdown();
    const line = (name: string, msat: number, data: string) => ({ name, value: exactAmount(msat), data });
    return [
      ...(door ? [line(tr('priceSheetDoor'), door.admission_msat, 'door'), line(tr('priceSheetMessage'), door.message_msat, 'message'), line(tr('uiRoutingFeeAtMost'), door.max_routing_fee_msat ?? 0, 'fee')] : []),
      ...(!door && b ? [line(tr('priceSheetMessage'), b.priceMsat, 'message'), line(tr('uiRoutingFeeAtMost'), b.routingMsat, 'fee')] : []),
      line(tr('uiYouPayAtMost'), cap, 'cap'),
    ];
  };
  const priceNotes = (): string | null => {
    const left = leftToUse(grantInput(), props.spendableSats);
    return left === null ? null : tr('priceSheetLeft', fmtAmount(left, 'down'));
  };
  /** On a phone: the most this press can cost, over Send, for every message that is paid for. The same number the send is capped at. */
  const pressCost = (): number | null => {
    if (!phone() || mode() !== 'message' || !draft().trim() || props.moneyBlocked || phoneGate() !== null || priceNeedsAction() || priceProblem()) return null;
    if (doorWanted() && !readmitPrice()) return firstMessageMax()?.msat ?? null;
    const cap = messageShown().msat;
    return cap !== null && Number.isSafeInteger(cap) && cap > 0 ? cap : null;
  };
  const firstContactCostLine = (): string | null => {
    // Gated: no itemised line and no price problem; the reason carries the one price.
    if (gatedFirst()) return null;
    if (!doorWanted() || (!door() && !readmitPrice())) return null;
    const q = readmitPrice() ?? doorQuote();
    if (priceProblem()) return priceProblem();
    if (!q) return tr('firstSpendCostLoading');
    return tr('firstSpendCost', fmtAmount(q.admission_msat, 'up'), fmtAmount(q.message_msat, 'up'),
      fmtAmount(q.max_routing_fee_msat ?? 0, 'up'), shownTotal(q.total_msat, [q.admission_msat, q.message_msat, q.max_routing_fee_msat ?? 0]));
  };

  /**
   * A read card past its expiry: its signed prices are gone, and only a new
   * card from them brings fresh ones. Any card still waiting for its first
   * send, however the message is priced: someone already written to keeps the
   * live price, but the send would still dial this card, and fail.
   */
  const cardExpired = () => {
    const card = pendingDoor();
    return !!card && card.expires_at * 1000 <= props.now;
  };
  const retryPrice = () => {
    if (doorWanted() && door()) setDoor(null);
    props.refreshPrice();
  };

  // A price refused because they were offline says nothing once they are connected: read it again.
  // A memo: a contacts read that changes nothing must not read the price again.
  const targetConnected = createMemo(() => !room() && props.actions.connected?.(target()) === true);
  createEffect(on(targetConnected, (connected) => {
    if (connected && [props.quoteError?.error, props.quote?.send_unavailable, door()?.error].some(recipientOffline)) retryPrice();
  }, { defer: true }));

  /** What this mode costs, shown before the button is pressed. */
  /** What one message costs here, whatever the current mode (Send in chat uses it too). */
  const messageShown = (): { msat: number | null; estimate: boolean; basis: string } => {
    const resume = props.admissionResume;
    const problem = priceProblem();
    const again = readmitPrice();
    // The figure itself is the one function the page after an accept also uses (`messageCostMsat`).
    const msat = messageCostMsat({
      resumeCapMsat: resume ? resume.cap_msat : null, problem: !resume && problem !== null, readmitTotalMsat: again ? again.total_msat : null,
      doorWanted: doorWanted(), doorQuote: doorWanted() ? doorQuote() : null, plainMsat: props.cost?.msat ?? null,
    });
    if (resume) return { msat, estimate: false, basis: tr('uiOriginalCapIncludingAdmissionAlreadyPaidOnlyThe') };
    if (problem) return { msat, estimate: false, basis: problem };
    if (again) {
      return {
        msat,
        estimate: false,
        basis: tr('uiAsksForAdmissionAgainThenForThisMessage', moneyWho(), sats(again.admission_msat, 'up'), satUnit(again.admission_msat, 'up'), fmtAmount(again.message_msat, 'up'), feeCeiling(again.max_routing_fee_msat ?? 0)),
      };
    }
    const q = doorWanted() ? doorQuote() : null;
    if (q) {
      return {
        msat,
        estimate: false,
        basis: tr('uiSOwnQuoteToOpenTheirDoorThen', moneyWho(), fmtAmount(q.admission_msat, 'up'), fmtAmount(q.message_msat, 'up'), feeCeiling(q.max_routing_fee_msat ?? 0)),
      };
    }
    const c = props.cost;
    if (!c) return { msat: null, estimate: false, basis: room() ? tr('uiReadingEachMemberSPrice') : tr('uiReadingTheirPrice') };
    const basis = doorWanted()
      ? tr('uiFirstContactAdmissionMustFitThisCeilingOtherwise', c.basis)
      : c.basis;
    return { msat, estimate: c.estimate, basis };
  };

  const shown = (): { msat: number | null; estimate: boolean; basis: string } => {
    switch (mode()) {
      case 'message':
        return messageShown();
      case 'pay':
        if (payKind() === 'invoice') {
          return invoiceMsat() === null
            ? { msat: null, estimate: false, basis: tr('uiPasteAnInvoiceToSeeWhatItAsks') }
            : { msat: allIn(invoiceMsat()!), estimate: false, basis: tr('uiIncludes', feeCeiling(routingFee(invoiceMsat()!))) };
        }
        return amountMsat() === null
          ? { msat: null, estimate: false, basis: tr('uiEnterAnAmount') }
          : { msat: allIn(amountMsat()!), estimate: false, basis: tr('uiIncludes', feeCeiling(routingFee(amountMsat()!))) };
      case 'request':
        return { msat: 0, estimate: false, basis: tr('uiReceivingIsFree') };
      case 'file':
        return props.filePrice === null
          ? { msat: null, estimate: false, basis: tr('uiReadingTheFilePrice') }
          : { msat: props.filePrice.total_msat, estimate: false, basis: tr('uiFilePricePlus', feeCeiling(props.filePrice.max_routing_fee_msat)) };
    }
  };

  /** `text`: an Approve & send continuing with the words in its bubble (the box may be empty or newer). */
  const ready = (text?: string): boolean => {
    if (blocked()) return false;
    switch (mode()) {
      case 'message':
        return (text ?? draft()).trim().length > 0 && messageShown().msat !== null;
      case 'pay':
        return (payKind() === 'invoice' ? invoiceMsat() !== null : pubkey().trim().length > 0 && amountMsat() !== null) && payPrecheck() === null;
      case 'request':
        return !props.noChannel && amountMsat() !== null;
      case 'file':
        return file() !== null && props.filePrice !== null;
    }
  };

  /** The cost on the button. A file's figure is a ceiling: its price plus the most routing can cost. */
  const labelPrice = () => {
    const s = shown();
    if (s.msat === null) return '';
    const figure = `${estimatedSats(s.msat, s.estimate, 'up')} ${satUnit(s.msat, 'up')}`;
    return ` · ${mode() === 'file' ? tr('uiFileUpTo', figure) : figure}`;
  };

  const touchLabel = () => touchSendFirstEnabled() && canContinue('touch')
    ? (isMobilePlatform() ? tr('uiApproveSendBiometrics') : tr('uiApproveSendTouchId'))
    : (isMobilePlatform() ? tr('uiApproveWithBiometrics') : tr('uiApproveWithTouchID'));

  const label = () => {
    if (paying()) return tr('uiPaying');
    const refused = pressRefused();
    if (refused) return refused;
    if (deviceWait()) return tr('uiWaitingForYourOtherDevice');
    if (ownerWait()) return tr('uiWaitingForContactApproval');
    // The press stops at the box's missing channel: never the name of an approval it will not ask.
    if (noChannelStop()) return tr('uiSend');
    if (needsTouch()) {
      return touchLabel();
    }
    if (viaBudget()) {
      const price = labelPrice();
      switch (stand().kind) {
        case 'paused': return tr('uiResumePayments');
        case 'waiting': return tr('uiWaitingForApproval');
        // The press only allows payments (a preset): say so, as the message button does.
        case 'off': return tr('uiSend');
        case 'first': return tr('uiSendFirst', mode() === 'file' ? tr('fileNoun') : tr('messageNoun'), price);
        case 'contact_used':
        case 'total_used': return tr('uiBudgetUsedUp');
        case 'first_short': return tr('firstShortButton');
        case 'grant_limited': return tr('uiNodeGrantLimit');
        default: return tr('uiSend230', price);
      }
    }
    if (spends() && windowClosed()) {
      if (props.spend?.state === 'pending') return tr('uiWaitingForApproval');
      if (props.spend?.state === 'unavailable') return tr('uiSpendingUnavailable');
      return canContinue('grant') ? tr('uiApproveSend') : tr('uiSend');
    }
    const price = labelPrice();
    return { message: tr('uiSend'), pay: tr('uiPay'), request: tr('uiCreateInvoice'), file: tr('uiSendFile') }[mode()] + (mode() === 'request' ? '' : price);
  };

  /** The Send button's text, title and accessible name: what this press does. */
  const sendTitle = () => {
    // A press that is refused says so first, never the Touch ID it will not ask.
    const refused = pressRefused();
    if (refused) return refused;
    if (noChannelStop()) return tr('uiSend');
    if (props.budgetStale) return tr('uiSend');
    if (liveGrantRemaining() !== null) return tr('uiSend');
    if (!needsTouch() && !viaBudget() && spends() && windowClosed() && props.spend?.state !== 'pending' && props.spend?.state !== 'unavailable' && canContinue('grant')) {
      return tr('uiApproveSend');
    }
    if (needsTouch()) return touchLabel();
    // A budget press only approves or resumes; it sends nothing.
    if (viaBudget() && (mode() === 'message' || mode() === 'file')) {
      const k = stand().kind;
      if (k === 'paused') return tr('uiResumePayments');
      if (k === 'off') return tr('uiSend');
    }
    return tr('uiSend');
  };
  /** On a phone a press that only sends is an arrow; one that approves, resumes or is refused keeps its words. */
  const sendArrow = () => phone() && sendTitle() === tr('uiSend');
  /** Pay / Request / File panels close back to the single message bar. */
  /** The file went: back to the message box, ready to type. A failed send never comes here, so it keeps its file. */
  const fileGone = () => {
    attachmentEdit++;
    setFile(null);
    if (fileInput) fileInput.value = '';
    setMode('message');
    // The Send button just pressed is gone. Not on a phone, where focus would open the keyboard unasked.
    if (!isMobilePlatform()) queueMicrotask(() => draftInput?.focus());
  };
  const closePanel = () => {
    if (mode() === 'pay') { closePay(); return; }
    attachmentEdit++;
    composerRevision++; withdrawSelf();
    if (mode() === 'file') {
      setFile(null);
      if (fileInput) fileInput.value = '';
    }
    setMode('message');
    setNote(null);
  };

  // ---- the pay panel's place on the screen ------------------------------------
  // While it is open the message box is out of sight with its words kept (payPanel.css).
  // Display and focus only: nothing here reads a price, checks a limit or pays.
  let composerForm: HTMLFormElement | undefined;
  let payTitle: HTMLElement | undefined;
  let reviewBox: HTMLElement | undefined;
  const reviewId = createUniqueId();
  const payOpen = () => mode() === 'pay';
  /** Back to what the panel stood in front of: a voice note finished meanwhile, else the message box. */
  const closePay = () => {
    composerRevision++; withdrawSelf();
    const clip = voiceFile() !== null;
    setMode(clip ? 'file' : 'message');
    setNote(null);
    // On a phone the + button, not the draft: focus there would open the keyboard unasked.
    queueMicrotask(() => (clip ? composerForm?.querySelector<HTMLElement>('[data-composer-panel="file"] [data-composer-close]')
      : isMobilePlatform() ? plusBtn : draftInput)?.focus({ preventScroll: true }));
  };
  createEffect(on(payOpen, (open) => {
    if (!open) return;
    // Its Stop button goes with the message box, so a recording never runs on unseen.
    onLeave();
    queueMicrotask(() => (isMobilePlatform() ? payTitle
      : composerForm?.querySelector<HTMLElement>('[data-pay-invoice], [data-pay-amount]') ?? payTitle)?.focus({ preventScroll: true }));
  }, { defer: true }));
  // The review opens where Pay was pressed, so the second press of a double click or double
  // tap would land on Confirm: a press that begins this soon after it opened does not count.
  const REVIEW_SETTLE_MS = 500;
  let reviewShownAt = 0;
  let pressedEarly = false;
  createEffect(on(() => review() !== null, (open) => {
    if (open) {
      reviewShownAt = performance.now();
      // The review itself, never its button: a screen reader reads who and how much first.
      queueMicrotask(() => {
        // From its first line, wherever the fields were scrolled to.
        const body = reviewBox?.closest('[data-pay-body]');
        if (body) body.scrollTop = 0;
        reviewBox?.focus({ preventScroll: true });
      });
      return;
    }
    refocusPay();
  }, { defer: true }));
  /** Focus back in the panel, only when the control that had it is gone. */
  const refocusPay = () => queueMicrotask(() => {
    if (!alive || !payOpen() || (document.activeElement && document.activeElement !== document.body)) return;
    const again = composerForm?.querySelector<HTMLButtonElement>('[data-composer-panel="pay"] [data-send]');
    (again && !again.disabled ? again : payTitle)?.focus({ preventScroll: true });
  });
  // A payment on its way says so at once, and after STILL_SENDING_MS not to pay again. Never a result.
  const [stillPaying, setStillPaying] = createSignal(false);
  createEffect(on(paying, (now) => {
    setStillPaying(false);
    if (!now) return;
    const timer = setTimeout(() => setStillPaying(true), STILL_SENDING_MS);
    onCleanup(() => clearTimeout(timer));
  }, { defer: true }));
  const payingHere = () => { const p = paying(); return p && p.track === trackKey(props.track) ? p : null; };
  // Opening, reviewing and closing are one short movement of the panel's top edge.
  const payShape = () => (payOpen() ? (review() ? 'review' : 'edit') : 'closed');
  const PAY_MOVE_MS = 160;
  let shapeBefore = { height: 0, track: '' };
  let moving: Animation | undefined;
  createComputed(on(payShape, () => { shapeBefore = { height: composerForm?.offsetHeight ?? 0, track: shapeBefore.track }; }, { defer: true }));
  createEffect(on(payShape, () => {
    const el = composerForm;
    const track = trackKey(props.track);
    const sameChat = shapeBefore.track === '' || shapeBefore.track === track;
    shapeBefore.track = track;
    moving?.cancel();
    moving = undefined;
    if (!el?.animate || !sameChat || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)) return;
    const [from, to] = [shapeBefore.height, el.offsetHeight];
    if (!from || Math.abs(from - to) < 2) return;
    const limit = to > from ? 'maxHeight' : 'minHeight';
    el.dataset.moving = '';
    const run = el.animate([{ [limit]: `${from}px` }, { [limit]: `${to}px` }], { duration: PAY_MOVE_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    moving = run;
    const settled = () => { if (moving === run || moving === undefined) delete el.dataset.moving; };
    run.onfinish = settled;
    run.oncancel = settled;
  }, { defer: true }));
  createEffect(on(mode, () => setMenuOpen(false), { defer: true }));
  createEffect(() => {
    if (!menuOpen()) return;
    const onDoc = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('.composer-plus-wrap')) setMenuOpen(false);
    };
    if (plusMenu && plusBtn) onCleanup(followAnchor(plusMenu, plusBtn, 'end'));
    // Escape closes the Pay / Request / Attach menu and returns focus to +.
    queueMicrotask(() => plusMenu?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }));
    document.addEventListener('click', onDoc);
    onCleanup(onEscape(() => { setMenuOpen(false); plusBtn?.focus(); }));
    onCleanup(() => document.removeEventListener('click', onDoc));
  });

  /**
   * Approve & send: a press that has to ask for an approval first puts the
   * words in a bubble that waits for it ("Sends when approved · up to N") and
   * frees the box. When the approval clears, that bubble goes through the
   * ordinary send path once, at the price on the button that was pressed.
   * Until it is handed over (`taken`), nothing was dispatched, so any end
   * (not approved, left, price moved, offline, expired) is a true "not sent,
   * nothing paid" Unsent card with its words.
   */
  /**
   * `kind`: the one approval this press asked for; `approved`: that approval's
   * own action succeeded (set before busy clears); `grantOp`: for the node
   * grant, the pending request it waits on. Consent ends with that approval:
   * its refusal, cancel, lapse or replacement drops it; another approval
   * never satisfies it.
   */
  /** The spending request ('grant') and a Touch ID contact approval bound to its envelope ('touch') continue (see canContinue). */
  type ApprovalKind = 'grant' | 'touch' | 'budget';
  /**
   * Bound ONLY to what the approval action itself returned. `key`: the grant
   * op G of the window that very call armed (hand-off when the open view's
   * granted_op === G). `requestId`: the node request R it made or continued
   * (hand-off when the open view's armed_by_request === R; its grant op is an
   * independent node value). `keySeen`: that window was observed open.
   * Touch ID: `envelope` is the envelope id E its relation_approve returned
   * (hand-off when a fresh grant read names E for this contact); `readsFrom`
   * the first budget read that started after it; `keySeen`: E was seen live.
   */
  type Pressed = { bubble: string; track: TrackRef; text: string; msat: number; until: number; taken: boolean; kind: ApprovalKind; approved: boolean; key: string | null; requestId: string | null; keySeen: boolean; requestSeen: boolean; envelope: string | null; readsFrom: number; cancelled: boolean; cancelReason: string | null; doorPass: number | null };
  const [consent, setConsent] = createSignal<Pressed | null>(null);
  /** The host names the grant of an open window (#227): only then can grant, preset and resume continue. */
  const bindable = () => props.spend != null && 'granted_op' in props.spend;
  /**
   * Touch ID binds only where the host names each contact's node envelope
   * (relation_envelope_id_v1): decided before the tap, on a confirmed read.
   */
  const touchBindable = () => !props.budgetStale && (!!budget()?.node_grant?.envelope_id_by_recipient || touchFirstBindable());
  /** A budget press binds only where the host names the request that armed autopay (armed_by_request): decided before the tap. */
  const budgetBindable = () => { const b = budget(); return !props.budgetStale && !!b && 'armed_by_request' in b; };
  /**
   * Approve & send only where a node identity binds the approval: the spending
   * request (its request id or the grant op its call returned), or a Touch ID
   * contact approval (the envelope id it returned). Touch ID without envelope
   * ids, and preset/resume (a budget grant arms autopay, not the spend window),
   * keep the plain flow: approve, then press Send.
   */
  const canContinue = (kind: ApprovalKind) => mode() === 'message' && !!draft().trim() && shown().msat !== null && consent() === null &&
    (kind === 'touch' ? touchBindable() : kind === 'budget' ? budgetBindable() : bindable());
  /**
   * The plain flow after an approval that does not continue: the draft stays;
   * say what is next. Taken but still waiting for the owner at the node: say
   * so, and "Approved" only once it completes (below).
   */
  const [approvalPending, setApprovalPending] = createSignal(false);
  const approvedPlain = (ok: boolean, waiting = false) => {
    // A chosen file waits for the next press just as a typed message does.
    if (!ok || !untrack(() => (mode() === 'message' ? draft().trim() !== '' : mode() === 'file' && file() !== null))) return;
    if (waiting) { setApprovalPending(true); setNote(tr('uiWaitingForYourApprovalAtTheNode')); return; }
    setNote(tr('uiApprovedPressSendToSendIt'));
  };
  createEffect(() => {
    if (!approvalPending()) return;
    const k = stand().kind;
    if (k === 'ok' || k === 'first') { setApprovalPending(false); setNote(tr('uiApprovedPressSendToSendIt')); }
    // Completed into a limit (contact or daily total used, node grant limit), or turned off again: the
    // waiting note ends; the budget line under the composer explains the limit.
    else if (k !== 'waiting') { setApprovalPending(false); setNote(null); }
  });
  const startWaiting = (kind: ApprovalKind) => {
    if (!untrack(() => canContinue(kind))) return;
    const text = draft();
    const msat = shown().msat!;
    const bubble = props.actions.beginSending(props.track, text, msat, kind === 'budget' ? 'allowed' : true);
    setDraft('');
    setDrafted(false);
    // The press that waits for its approval takes the pass now; it goes with that message only.
    const doorPass = takePass(untrack(target), msat);
    setConsent({ bubble, track: props.track, text, msat, until: Date.now() + CONTINUE_MS, taken: false, kind, approved: false, key: null, requestId: null, keySeen: false, requestSeen: false, envelope: null, readsFrom: 0, cancelled: false, cancelReason: null, doorPass });
  };
  const dropConsent = (reason: string) => {
    const c = untrack(consent);
    if (!c) return;
    setConsent(null);
    props.actions.settleWaiting(c.track, c.bubble, reason);
  };
  /**
   * Approved, but nothing binds this message to the window that opened: the
   * plain flow, at once. The words go back to the box when it is free in their
   * chat, else they stay as an Unsent card. Nothing is sent.
   */
  const backToPlain = (reason = tr('uiApprovedPressSendToSendIt238'), noteText: string | null = tr('uiApprovedPressSendToSendIt')) => {
    const c = untrack(consent);
    if (!c) return;
    setConsent(null);
    if (trackKey(untrack(() => props.track)) === trackKey(c.track) && !untrack(draft)) {
      props.actions.settleWaiting(c.track, c.bubble, '');
      setDraft(c.text);
      // The owner's own words, back in the box: never marked as an assistant's draft.
      setDrafted(false);
      if (noteText !== null) setNote(noteText);
    } else props.actions.settleWaiting(c.track, c.bubble, reason);
  };
  const approvalCleared = () => !needsTouch() && (viaBudget() ? stand().kind === 'ok' || stand().kind === 'first' : !spends() || !windowClosed());
  /**
   * The approval action answered (before busy clears, so nothing continues on
   * another approval first). Refused: the wait ends. Touch ID: its contact
   * approval is what clears it. Grant / preset / resume: bound only to the
   * grant op that call returned; a request without one waits for the window
   * and then goes back to the plain flow; neither: the plain flow at once.
   */
  const afterApproval = (r: boolean | ApprovalResult) => {
    const c = untrack(consent);
    if (!c) return;
    const ok = typeof r === 'boolean' ? r : r.ok;
    if (!ok) { dropConsent(tr('uiItWasNotApproved')); return; }
    if (typeof r === 'boolean') { backToPlain(); return; }
    if (!r.bindable || (r.grantedOp === null && r.requestId === null)) { backToPlain(); return; }
    setConsent({ ...c, approved: true, key: r.grantedOp, requestId: r.requestId });
  };
  /**
   * The Touch ID action answered (before busy clears). Refused or cancelled:
   * the wait ends. No envelope id: nothing binds the message, the plain flow
   * at once. Else bound only to the envelope id E this very call returned.
   */
  const afterTouch = (r: TouchApproval, started: Pressed | null) => {
    const c = untrack(consent);
    // Only the wait this tap started: one that already ended is never bound again.
    if (!c || c !== started) return;
    if (!r.ok) { dropConsent(tr('uiItWasNotApproved')); return; }
    if (!r.envelopeId) { backToPlain(); return; }
    setConsent({ ...c, approved: true, envelope: r.envelopeId, readsFrom: r.readsFrom });
  };
  const LAPSED = () => tr('uiTheApprovalWasCancelledOrLapsedBeforeIt');
  const TOUCH_AGAIN = () => tr('uiItNeedsAgainPressSendToAsk', isMobilePlatform() ? tr('uiBiometricApproval') : tr('uiTouchID'));
  const BUDGET_AGAIN = () => tr('uiPaymentsNeedApprovingAgainPressSendToAsk');
  const BUDGET_SHORT = () => tr('uiAllowedButYourBudgetDoesNotCoverThis');
  const PRICE_MOVED = () => tr('uiTheMessagePriceChangedBeforeItWasSent');
  /** The budget stand for an approved message at the price it was approved at (whatever the composer's mode now). */
  const standFor = (p: Pressed) => budgetStand(budget(), (p.track as { id: string }).id, p.track.kind === 'room', p.msat, p.track.kind !== 'room' && readmit()).kind;
  /**
   * Does this grant read cover one message at `msat` for `peer`? Per call, the
   * whole grant, and the contact's own remainder when named. The host omits a
   * contact from recipient_left_msat_by_recipient when the grant sets no
   * per-recipient cap for it, so a missing entry means no per-recipient limit.
   */
  const touchCovers = (g: NodeGrantSummary, peer: string, msat: number) => {
    const left = g.recipient_left_msat_by_recipient;
    return messagePerPaymentMax(g) >= msat && g.remaining_msat >= msat && (!left || !(peer in left) || left[peer] >= msat);
  };
  /**
   * The envelope this Touch ID approval returned is live now, on a fresh read:
   * the grant itself not expired, the contact's id exactly E (lower-cased key),
   * its envelope not ended, and the price covered. Checked when it is seen, at
   * hand-off, and again right before a queued send is dispatched.
   */
  const touchLive = (p: Pressed) => {
    // A read known to be stale (a failed refresh keeps the old grant) proves nothing.
    if (props.budgetStale || props.actions.device()?.state !== 'registered' || props.actions.budgetReadApplied() < p.readsFrom) return false;
    const g = budget()?.node_grant;
    const peer = (p.track as { id: string }).id.toLowerCase();
    const now = Date.now();
    const until = g?.envelopes?.[peer];
    return !!g && g.expires_at_ms > now && g.envelope_id_by_recipient?.[peer] === p.envelope && !!until && until > now && touchCovers(g, peer, p.msat);
  };
  /**
   * Touch ID consent, on fresh reads only (started after the approval
   * returned), with the contact's key looked up lower-cased and exact: its
   * envelope id is E and live → seen (and it must cover the price). Before E
   * was seen, another id, a null (legacy/unknown) or no entry at all is stale:
   * it needs Touch ID again. After E was seen, any read without it live
   * (another id, none, expired) → lapsed, even if E shows again later. No
   * envelope ids at all any more: no binding, the plain flow.
   */
  createEffect(() => {
    const c = consent();
    if (!c || c.kind !== 'touch') return;
    // Before the approval answers too: once this Mac's approvals stop, the wait ends for good.
    if (props.actions.device()?.state !== 'registered') { dropConsent(tr('uiStoppedBeforeItWentThrough', isMobilePlatform() ? tr('uiBiometricApprovalsOnThis', deviceWord() === 'phone' ? tr('phone') : deviceWord()) : tr('uiTouchIDApprovalsOnThisMac'))); return; }
    if (!c.approved) return;
    if (props.actions.budgetReadApplied() < c.readsFrom) return;
    const g = budget()?.node_grant ?? null;
    if (!g) { dropConsent(c.keySeen ? LAPSED() : TOUCH_AGAIN()); return; }
    const ids = g.envelope_id_by_recipient;
    if (!ids) { backToPlain(); return; }
    const peer = (c.track as { id: string }).id.toLowerCase();
    const until = g.envelopes?.[peer];
    const now = Math.max(props.now, Date.now());
    if (g.expires_at_ms <= now || ids[peer] !== c.envelope || !until || until <= now) { dropConsent(c.keySeen ? LAPSED() : TOUCH_AGAIN()); return; }
    if (!touchCovers(g, peer, c.msat)) { dropConsent(TOUCH_AGAIN()); return; }
    if (!c.keySeen) setConsent({ ...c, keySeen: true });
  });
  /**
   * The budget press answered (before busy clears). Refused: the wait ends.
   * No node request R: nothing names what will arm autopay (an immediate arm
   * included), the plain flow at once. Else bound only to R, as this very
   * call returned it.
   */
  const afterBudget = (r: ApprovalResult, started: Pressed | null) => {
    const c = untrack(consent);
    if (!c || c !== started) return;
    if (!r.ok) { dropConsent(tr('uiItWasNotApproved')); return; }
    if (r.requestId === null) { backToPlain(); return; }
    setConsent({ ...c, approved: true, requestId: r.requestId, readsFrom: r.readsFrom ?? Number.MAX_SAFE_INTEGER });
  };
  /**
   * Autopay is open because R armed it (armed_by_request === R, the one
   * stable id: the grant op changes under autopay), not past its end, and not
   * paused, on a fresh read that is not known stale.
   */
  const budgetLive = (p: Pressed, b: BudgetView | null, now: number) =>
    !props.budgetStale && props.actions.budgetReadApplied() >= p.readsFrom && !!b && !b.paused &&
    b.autopay.state === 'open' && b.armed_by_request === p.requestId && b.autopay.open_until_ms != null && b.autopay.open_until_ms > now;
  /**
   * The owner approved a weekly budget on the card of R (node #696): the host
   * withdrew R and asked once more inside the budget. That one replacement
   * request, named by the host, continues R; nothing else does.
   */
  const weeklyContinues = (c: Pressed) => {
    const handoff = props.actions.weeklyHandoff?.();
    if (c.key !== null || !handoff || handoff.from !== c.requestId) return false;
    setConsent({ ...c, requestId: handoff.to });
    return true;
  };
  /**
   * Budget consent, on fresh reads only: autopay armed by R → seen. Open but
   * armed some other way (another request, an immediate or local arm, none),
   * paused, or a pending request other than R → lapsed. R pending (or the
   * owner asked) → waiting; after that, neither → lapsed; so is losing R after
   * it was seen. No armed_by_request field any more: the plain flow.
   */
  createEffect(() => {
    const c = consent();
    if (!c || c.kind !== 'budget' || !c.approved) return;
    if (weeklyContinues(c)) return;
    if (props.budgetStale || props.actions.budgetReadApplied() < c.readsFrom) return;
    const b = budget();
    if (!b) return;
    if (!('armed_by_request' in b)) { backToPlain(); return; }
    const now = Math.max(props.now, Date.now());
    if (budgetLive(c, b, now)) {
      // Allowed, but this message is over a limit the budget sets: it is not sent.
      const k = untrack(stand).kind;
      if (k === 'contact_used' || k === 'total_used' || k === 'first_short' || k === 'grant_limited') { dropConsent(BUDGET_SHORT()); return; }
      if (!c.keySeen) setConsent({ ...c, keySeen: true });
      return;
    }
    if (c.keySeen || b.paused || b.autopay.state === 'open') { dropConsent(LAPSED()); return; }
    const sp = props.spend;
    const pendingOp = sp?.state === 'pending' ? sp.pending?.op_id ?? null : null;
    if (pendingOp !== null && pendingOp !== c.requestId) { dropConsent(LAPSED()); return; }
    if (b.waiting_for_owner || pendingOp === c.requestId) { if (!c.requestSeen) setConsent({ ...c, requestSeen: true }); return; }
    // The call returned R, so a fresh read that shows neither R waiting nor R live means it was cancelled or lapsed.
    dropConsent(LAPSED());
  });
  // The approval it waits on was cancelled, lapsed or replaced: the consent ends with it.
  createEffect(() => {
    const c = consent();
    if (!c || !c.approved || c.kind !== 'grant') return;
    if (weeklyContinues(c)) return;
    const sp = props.spend;
    const open = sp?.state === 'open';
    const granted = open ? sp!.granted_op ?? null : null;
    if (c.key !== null) {
      // Bound to the grant its own call armed: another grant, or the window closing after it was seen, ends it.
      if (open && granted !== null && granted !== c.key) { dropConsent(LAPSED()); return; }
      if (open && granted === c.key) { if (!c.keySeen) setConsent({ ...c, keySeen: true }); return; }
      if (c.keySeen) dropConsent(LAPSED());
      return;
    }
    // Bound to its node request R: the window that request's completion armed (armed_by_request === R).
    if (open) {
      // A host that cannot say which request armed a window: no proof, the plain flow.
      if (!('armed_by_request' in sp!)) { backToPlain(); return; }
      if (sp!.armed_by_request === c.requestId) { if (!c.keySeen) setConsent({ ...c, keySeen: true }); return; }
      // Another request (or an immediate approval) opened this window: R's did not.
      dropConsent(LAPSED());
      return;
    }
    if (c.keySeen) { dropConsent(LAPSED()); return; }
    if (sp?.state === 'pending') {
      if (sp.pending?.op_id && sp.pending.op_id !== c.requestId) { dropConsent(LAPSED()); return; }
      if (!c.requestSeen) setConsent({ ...c, requestSeen: true });
      return;
    }
    // Closed after its request was seen pending: it lapsed or was cancelled. Before that, the view may
    // still be the one from before the request (a budget approval refreshes spending afterwards): wait.
    if (c.requestSeen) dropConsent(LAPSED());
  });
  createEffect(on(() => messageShown().msat, (msat) => {
    const c = untrack(consent);
    // Another chat's price is not this message's: leaving is said as leaving (below).
    if (c && trackKey(props.track) === trackKey(c.track) && msat !== c.msat) dropConsent(tr('uiThePriceChangedWhileItWaitedForApproval'));
  }, { defer: true }));
  createEffect(on(() => trackKey(props.track), () => { cancelHanded(); dropConsent(tr('uiYouLeftThisChatBeforeItWasApproved')); }, { defer: true }));
  // The reason follows the link: a box that is unreachable, or one that is up with payments not ready (D7, 15 Dec).
  createEffect(() => { if (props.moneyBlocked) dropConsent(tr(props.linkDown ? 'uiBoxWentOfflineBeforeItWasApproved' : 'uiYourNodeWentOfflineBeforeItWasApproved')); });
  createEffect(on(consent, (c) => {
    if (!c) return;
    const timer = setTimeout(() => { if (untrack(consent) === c) dropConsent(tr('uiItWasNotApprovedWithin10Minutes')); }, Math.max(0, c.until - Date.now()));
    onCleanup(() => clearTimeout(timer));
  }));
  onCleanup(() => { cancelHanded(); dropConsent(tr('uiYouLeftBeforeItWasApproved')); });
  // Its own approval succeeded and cleared: the waiting bubble goes once, through
  // the ordinary path. Transient guards (busy, a stale budget read, a contact
  // wait) keep it waiting rather than ending it.
  createEffect(() => {
    const c = consent();
    if (!c || !c.approved || busy() || contactWaiting() || props.budgetStale || props.moneyBlocked || !approvalCleared()) return;
    if (c.kind === 'touch') {
      // Only the envelope its own Touch ID call returned, live and covering the price, on a fresh read.
      void props.now;
      if (!c.keySeen || !touchLive(c)) return;
    } else if (c.kind === 'budget') {
      // Only autopay armed by its own request R, live on a fresh read; the stand must take this message as it is.
      if (!c.keySeen || !budgetLive(c, budget(), Math.max(props.now, Date.now()))) return;
      const k = stand().kind;
      if (k === 'first') {
        // A first contact needs its own approval: the words go back to the box, with the reason.
        backToPlain();
        setNote(tr('uiThisFirstContactNeedsItsOwnApprovalPress'));
        return;
      }
      if (k !== 'ok') { dropConsent(LAPSED()); return; }
    } else {
      // Only the window its own approval armed (its grant op G, or its request R).
      const sp = props.spend;
      if (sp?.state !== 'open') return;
      if (c.key !== null ? sp.granted_op !== c.key : !(c.requestId !== null && 'armed_by_request' in sp && sp.armed_by_request === c.requestId)) return;
    }
    if (Date.now() >= c.until) { dropConsent(tr('uiItWasNotApprovedWithin10Minutes')); return; }
    setConsent(null);
    void (async () => {
      await submit(c.msat, c);
      if (!c.taken) props.actions.settleWaiting(c.track, c.bubble, untrack(note) ?? tr('uiItCouldNotBeSentAfterTheApproval'));
    })();
  });
  /**
   * Approve & send continuations handed to the send queue and not dispatched
   * yet. The queue outlives this chat, so each stays watched until its turn
   * (below), and re-checks right before it (stillBound). Leaving the chat
   * cancels it; so does any revocation seen meanwhile, for good.
   */
  const [handed, setHanded] = createSignal<Pressed[]>([]);
  const cancel = (p: Pressed, reason: string) => {
    if (p.cancelled) return;
    p.cancelled = true;
    p.cancelReason = reason;
  };
  function cancelHanded() {
    untrack(handed).forEach((p) => cancel(p, tr('uiYouLeftThisChatBeforeItWasSent')));
    setHanded([]);
  }
  /**
   * Sticky: once a handed continuation sees what it was approved for revoked
   * or lapsed, it is cancelled for good; a later read showing it again does
   * not revive it. Touch ID: approvals on this Mac stopping, or a fresh, not
   * stale read whose grant expired or whose contact entry is missing, another
   * id, or ended. Spending request: its window closing, or another G/R.
   */
  /** The spending window its own approval armed (G or R) is still open, and not past its end. */
  const windowStill = (p: Pressed, sp: SpendView | null | undefined, now: number) =>
    sp?.state === 'open' && sp.open_until_ms != null && sp.open_until_ms > now &&
    (p.key !== null ? sp.granted_op === p.key : p.requestId !== null && 'armed_by_request' in sp && sp.armed_by_request === p.requestId);
  createEffect(() => {
    const list = handed();
    if (!list.length) return;
    const now = Math.max(props.now, Date.now());
    const sp = props.spend;
    const deviceOn = props.actions.device()?.state === 'registered';
    const fresh = !props.budgetStale;
    const g = budget()?.node_grant ?? null;
    const here = props.track ? trackKey(props.track) : null;
    const price = messageShown().msat;
    const gone = list.filter((p) => {
      if (p.cancelled) return true;
      // The price it was approved at is not this contact's price any more: never sent at the old one.
      if (here === trackKey(p.track) && price !== null && price !== p.msat) { cancel(p, PRICE_MOVED()); return true; }
      if (p.kind === 'touch') {
        if (!deviceOn) { cancel(p, tr('uiStoppedBeforeItWentThrough', isMobilePlatform() ? tr('uiBiometricApprovalsOnThis', deviceWord() === 'phone' ? tr('phone') : deviceWord()) : tr('uiTouchIDApprovalsOnThisMac'))); return true; }
        if (!fresh || props.actions.budgetReadApplied() < p.readsFrom) return false;
        const peer = (p.track as { id: string }).id.toLowerCase();
        const until = g?.envelopes?.[peer];
        if (!g || g.expires_at_ms <= now || g.envelope_id_by_recipient?.[peer] !== p.envelope || !until || until <= now) { cancel(p, LAPSED()); return true; }
        return false;
      }
      if (p.kind === 'budget') {
        if (!fresh || props.actions.budgetReadApplied() < p.readsFrom) return false;
        if (!budgetLive(p, budget(), now)) { cancel(p, LAPSED()); return true; }
        // Allowed by its own R, but this message is over (or waiting on) a budget limit: not sent, even if it recovers later.
        if (here === trackKey(p.track) && standFor(p) !== 'ok') { cancel(p, BUDGET_SHORT()); return true; }
        return false;
      }
      if (!windowStill(p, sp, now)) { cancel(p, LAPSED()); return true; }
      return false;
    });
    if (gone.length) setHanded(list.filter((p) => !gone.includes(p)));
  });
  /**
   * The owner cancelled the node request: every wait bound to a node request
   * (a budget press's R, a spending request's R or G) ends for good, whether
   * still waiting or handed to the queue; a read that later shows it armed
   * never sends it. Touch ID waits, and anything already dispatched, are not
   * touched.
   */
  createEffect(on(props.actions.spendCancels, () => {
    const CANCELLED = tr('uiYouCancelledTheRequestNothingWasSent');
    const byRequest = (p: Pressed) => p.kind === 'budget' || p.kind === 'grant';
    const c = untrack(consent);
    if (c && byRequest(c)) dropConsent(CANCELLED);
    const list = untrack(handed);
    list.filter(byRequest).forEach((p) => cancel(p, CANCELLED));
    setHanded(list.filter((p) => !byRequest(p)));
  }, { defer: true }));
  /**
   * Its turn came just after an action's own budget response cleared the
   * freshness stamp, while the read that action started is still out: hold
   * the turn until that read lands (at most 10 s), then check as usual. A
   * stale or failed read still withdraws it (stillBound).
   */
  const followUp = async (p: Pressed) => {
    if (p.kind !== 'touch' && p.kind !== 'budget') return;
    const read = untrack(props.actions.followUpRead);
    if (read) await Promise.race([read, new Promise((r) => setTimeout(r, 10_000))]);
  };
  /** Why a handed-off approve & send must not go now (it becomes a Not sent card), or null. */
  const stillBound = (p: Pressed): string | null => untrack(() => {
    setHanded((list) => list.filter((x) => x !== p));
    if (p.cancelled) return p.cancelReason ?? tr('uiYouLeftThisChatBeforeItWasSent');
    if (trackKey(props.track) !== trackKey(p.track)) return tr('uiYouLeftThisChatBeforeItWasSent');
    if (props.moneyBlocked) return tr(props.linkDown ? 'uiBoxWentOfflineBeforeItWasSent' : 'uiYourNodeWentOfflineBeforeItWasSent');
    if (Date.now() >= p.until) return tr('uiItWasNotApprovedWithin10Minutes');
    // A budget read known to be stale proves nothing, for either kind.
    if (props.budgetStale) return p.kind === 'touch' ? TOUCH_AGAIN() : p.kind === 'budget' ? BUDGET_AGAIN() : tr('uiSpendingNeedsApprovingAgainPressSendToAsk');
    // Only at the price it was approved at (null: the price is being read again, so it is not confirmed).
    if (messageShown().msat !== p.msat) return PRICE_MOVED();
    if (p.kind === 'touch') return touchLive(p) ? null : TOUCH_AGAIN();
    if (p.kind === 'budget') return !budgetLive(p, budget(), Date.now()) ? LAPSED() : standFor(p) !== 'ok' ? BUDGET_SHORT() : null;
    return windowStill(p, props.spend, Date.now()) ? null : LAPSED();
  });
  /** The bubble a send uses: the waiting one it continues (handed over now), else a new one. */
  const bubbleFor = (t: TrackRef, text: string, cap: number, pressed: Pressed | null) => {
    if (!pressed) return props.actions.beginSending(t, text, cap);
    pressed.taken = true;
    setHanded((list) => [...list, pressed]);
    props.actions.settleWaiting(pressed.track, pressed.bubble, null);
    return pressed.bubble;
  };

  /**
   * `shownMsat`: the message price the owner saw on the button they pressed
   * (Send in chat). If the price is not that any more, nothing is sent: the
   * new price shows on Send, which needs another press. `pressed`: an
   * Approve & send continuing after its approval (its words are in its bubble).
   */
  const submit = async (shownMsat?: number | null, pressed: Pressed | null = null, budgetChoice?: FirstSpendChoice) => {
    setPasteNote(false);
    if (!pressed && consent() && mode() === 'message' && !approvalCleared()) {
      setNote(tr('uiAMessageIsAlreadyWaitingForApprovalIn'));
      return;
    }
    if (!pressed && mode() === 'message' && !draft().trim()) return;
    if (phoneGate()) return;
    // This box cannot pay a request yet: said before the press, and nothing is asked.
    if (payWay() === 'cannot') { setNote(cannotLine()); return; }
    if (props.moneyBlocked || (spends() && props.budgetStale) || busy() || contactWaiting()) return;
    // No channel: the press ends here, before anything is approved or sent. The box is asked once
    // more first, since the last read may be older than its first channel. Whatever it answers,
    // this press goes no further, and it never ends without a word.
    if (!pressed && noChannelStop()) {
      const at = trackKey(props.track);
      setBusy(true);
      try { await props.actions.walletAgain?.(); } catch { /* the last answer stands */ } finally { setBusy(false); }
      if (!alive || trackKey(props.track) !== at) return;
      // Still no channel, or the box could not be asked and its last answer stands.
      if (noChannelStop()) { setNote(null); setNoChannelIn(at); }
      // A channel came meanwhile, and Send now says what the next press does (its price, or the
      // approval it asks). This press saw neither, so nothing is sent on it, and that is said.
      else setNote(tr('uiTheMessagePriceChangedSinceYouPressedNothing'));
      return;
    }
    if (mode() === 'message' && !readmitPrice() && doorLapsed(Math.max(Date.now(), props.now))) {
      // Their quote expired: read it again, quietly, before anything is approved
      // or paid. This press goes on only as the very operation it was pressed
      // on (same contact, mode, words, file, approval and composer revision) and
      // only at the same ceiling it showed. Anything else stops it quietly: the
      // composer keeps what the owner has now, and a new price (higher or lower)
      // waits for a fresh press.
      const before = door()!;
      const seen = before.quote!.total_msat;
      const atPress = untrack(() => ({
        revision: composerRevision, approvalRevision, track: trackKey(props.track), mode: mode(), text: pressed ? pressed.text : draft(), file: file(),
      }));
      const samePress = () => alive && untrack(() => composerRevision === atPress.revision && approvalRevision === atPress.approvalRevision
        && trackKey(props.track) === atPress.track && mode() === atPress.mode && file() === atPress.file
        && (pressed ? pressed.text : draft()) === atPress.text);
      setBusy(true);
      let fresh: FirstContactQuote | null = null;
      let error: unknown;
      try {
        fresh = await props.actions.doorQuote(before.peer);
      } catch (e) {
        error = e;
      }
      if (!alive) return;
      setBusy(false);
      // The chat moved on, or another read replaced this quote: this press stops here.
      if (untrack(door) !== before || untrack(target) !== before.peer) return;
      // No fresh quote: the usual "unavailable" line and its Retry; nothing is sent.
      setDoor({ peer: before.peer, quote: fresh, error });
      if (!fresh || fresh.expires_at * 1000 <= Date.now()) return;
      if (!Number.isSafeInteger(fresh.total_msat) || fresh.total_msat > seen) { setRaisedFrom(seen); return; }
      // Another ceiling than the one pressed (lower too): shown, and it waits for a fresh press.
      if (fresh.total_msat !== seen) return;
      // Edited, switched, another file or mode, or gone: not what was pressed.
      if (!samePress()) return;
      return submit(shownMsat, pressed, budgetChoice);
    }
    if (mode() === 'message' && priceProblem()) { setNote(priceProblem()); return; }
    // An unknown payment result: the text stays in the box until it is checked.
    const wait = mode() === 'message' || mode() === 'file' ? queue.blocked() : mode() === 'pay' && queue.blocked() ? tr('payHoldUnknown') : null;
    if (wait) { setNote(wait); return; }
    if (!pressed && (mode() === 'message' || mode() === 'file') && props.paidWaiting) {
      setNote(null);
      setWaitShown(true);
      return;
    }
    setWaitShown(false);
    setNote(null);
    if (shownMsat !== undefined && (mode() !== 'message' || shown().msat !== shownMsat)) {
      setNote(tr('uiTheMessagePriceChangedSinceYouPressedNothing'));
      return;
    }
    // On a Mac's own box with no weekly budget yet: one line and its card,
    // never an envelope or a failed send. The words stay; nothing is sent.
    if (!room() && (mode() === 'message' || mode() === 'file') && props.actions.weeklyNeeded?.()) {
      setWeeklyHere(true);
      // The card below is the one thing said: its heading, the amounts and one button.
      return;
    }
    if (budgetChoice && !needsFirstSpend()) return;
    if (!pressed && needsFirstSpend() && !budgetChoice) {
      if (!ready()) return;
      setFirstSpendOpen(true);
      return;
    }
    // Touch ID is never asked for a message the day's limit cannot hold: its line says so by the field.
    if (pressRefused()) return;
    if (needsTouch()) {
      if (pressed) { setNote(TOUCH_AGAIN()); return; }
      // Where the host names each contact's envelope, the message waits in its
      // bubble and goes once that very envelope is live (approve & send);
      // otherwise this contact is approved and the draft stays (plain flow).
      const msat = shown().msat;
      const continuing = canContinue('touch');
      if (continuing) startWaiting('touch');
      const started = continuing ? untrack(consent) : null;
      setBusy(true);
      const approved = await props.actions.approveContact(target(), msat);
      if (continuing) {
        if (touchSendFirstEnabled() && !approved.ok && approved.remoteUnsupported) {
          if (untrack(consent) === started) backToPlain(tr('relationApprovalRemoteUnsupported'), null);
        } else afterTouch(approved, started);
      }
      setBusy(false);
      if (!continuing) approvedPlain(approved.ok);
      return;
    }
    if (viaBudget()) {
      const st = stand();
      if (st.kind === 'paused' || st.kind === 'off') {
        if (pressed) { setNote(BUDGET_AGAIN()); return; }
        // The one approval (or resume). Where the host names the request that
        // arms autopay, the message waits in its bubble and goes once that very
        // request armed it (approve & send); otherwise the draft stays (plain).
        const asks = st.kind === 'paused' || budgetChoice !== undefined;
        const continuing = asks && canContinue('budget');
        if (continuing) startWaiting('budget');
        const started = continuing ? untrack(consent) : null;
        setBusy(true);
        let approved: ApprovalResult = { ok: false, requestId: null, grantedOp: null, bindable: false, waiting: false };
        if (st.kind === 'paused') approved = await props.actions.resume();
        else if (budgetChoice) approved = await props.actions.approveBudget(budgetChoice.ceiling_msat, budgetChoice.id);
        if (continuing) afterBudget(approved, started);
        setBusy(false);
        if (!continuing) approvedPlain(approved.ok, approved.waiting);
        return;
      }
      if (st.kind !== 'first' && st.kind !== 'ok') return;
      if (!ready(pressed?.text)) {
        // A press before the price is known must not look like a send: the draft
        // stays, and the owner sees why nothing moved (real-window step 10).
        setNote((pressed ? pressed.text : draft()).trim() ? tr('uiTheMessagePriceIsNotReadyYetNothing') : tr('uiTypeAMessageFirst'));
        return;
      }
      setBusy(true);
      const submittedRevision = composerRevision;
      const submittedApprovalRevision = approvalRevision;
      const submittedPeer = target();
      const submittedTrack = props.track;
      const submittedText = pressed ? pressed.text : draft();
      const submittedFile = file();
      const submittedMode = mode();
      const submittedDoor = doorWanted();
      const cap = shown().msat!;
      // This press's pass (taken at the press, or by the press that waited for its approval).
      let passed: number | null = submittedMode === 'message' ? (pressed ? pressed.doorPass : takePass(submittedPeer, cap)) : null;
      if (submittedMode === 'message') { setPaidLine(null); setRaisedFrom(null); }
      const first = st.kind === 'first' ? firstBudgetDefault(st, budget(), cap) : undefined;
      const atPress = dialAtPress();
      const dispatch = async (bubble?: string) => {
      // A message is in the stream as "Sending…" (its bubble) by now; the box
      // was freed when it became a send and is never touched from here.
      if (submittedMode === 'message' && bubble && queue.held()) { passed = null; queue.holdBack(submittedTrack, bubble, submittedText); return; }
      if (submittedMode === 'message' && bubble && pressed) await followUp(pressed);
      // Dial a read card first (pays nothing). The approval stays watched while
      // it runs, and is checked again after it: leaving the chat or a replaced
      // approval meanwhile stops it here, before anything is sent or paid.
      // Checked again after the dial: a refusal another press stored meanwhile counts too.
      const unreachable = (submittedMode === 'message' ? refusedAtSend(submittedPeer, cap, passed) : null)
        ?? await dialFirst(submittedTrack, atPress.card, atPress.dial)
        ?? (submittedMode === 'message' ? refusedAtSend(submittedPeer, cap, passed) : null);
      const unbound = submittedMode === 'message' && bubble && pressed ? stillBound(pressed) : null;
      if (unbound) { queue.withdraw(submittedTrack, bubble!, submittedText, unbound); return; }
      // The dial failed, so send never runs and never replaces the bubble: take it away
      // here, or "Sending" stays forever and holds back restoring the host's open ops.
      if (unreachable && bubble) props.actions.dropSending(submittedTrack, bubble);
      const r = unreachable ? { ok: false as const, error: unreachable }
        : submittedMode === 'file'
        ? await props.actions.file(submittedTrack, submittedFile!, cap, first)
        : await props.actions.send(submittedTrack, submittedText, cap, first, bubble);
      const unchanged = composerRevision === submittedRevision;
      noteBreaker(r);
      if (unchanged && submittedMode === 'message') {
        paymentResult(r);
        if (!r.ok && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) { setRaisedFrom(cap); setReadmitQuote(null); }
      }
      if (r.ok && readmitQuote()?.peer === submittedPeer) setReadmitQuote(null);
      if (!r.ok && r.error.code === 'readmission_quoted' && r.error.admission) setReadmitQuote({ peer: submittedPeer, price: r.error.admission });
      if (r.ok) props.actions.doorOpened(submittedPeer);
      if (r.ok) props.actions.setDoorRefused(submittedPeer, null);
      if (r.ok && askInviteFor() === submittedPeer) setAskInviteFor(null);
      if (r.ok && readmitFor() === submittedPeer) setReadmitFor(null);
      // Keyed by the peer submitted at the press, not the open track: a switch
      // while the send is out still records the refusal for that contact.
      else if (!r.ok && submittedDoor && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) {
        // The stranger's price moved: ask for their signed quote again, and
        // never send a message at the refused cap a second time. A file's cap
        // includes the file price, so its refusal says nothing about a message.
        if (submittedMode === 'message') props.actions.setDoorRefused(submittedPeer, cap);
        if (untrack(door)?.peer === submittedPeer) setDoor(null);
        props.actions.doorOpened(submittedPeer);
      } else if (!r.ok && r.error.code === 'reply_not_admitted') {
        // No approval is offered: the box would refuse it.
        setReadmitFor(null);
        setAskInviteFor(submittedPeer);
        setAskInviteCopied(null);
      } else if (!r.ok && r.error.code === 'grant_readmission') {
        if (target() === submittedPeer) setDoor(null);
        setReadmitFor(submittedPeer);
      }
      // An optimistic message cleared the box at the press; whatever is there now is newer.
      // A file paid for and then refused leaves the box too: one press never pays for it twice.
      const paidFile = submittedMode === 'file' && !r.ok && r.error.code === 'failed_paid';
      if ((r.ok || paidUndelivered(r) || paidFile) && composerRevision === submittedRevision && !bubble) {
        if (submittedMode === 'file') {
          fileGone();
        } else {
          setDraft('');
          setDrafted(false);
        }
      } else if (!r.ok && unchanged && r.error.code === 'owner_contact_expired') {
        setOwnerExpired(true);
        setNote(r.error.message);
      } else if (!r.ok && unchanged && (isBudgetStop(r.error) || ['owner_only', 'owner_contact_unavailable'].includes(r.error.code))) setNote(r.error.message);
      // A file whose card could not be dialled never reached the file send, so no
      // card says why: say it here. The file stays chosen for another try.
      else if (!r.ok && unchanged && submittedMode === 'file' && unreachable) setNote(r.error);
      if (submittedMode === 'message') queue.settled(r, submittedTrack, submittedText, pressedAt(submittedRevision));
      };
      // The owner approved (at the node or on another device): the press becomes
      // a send now. The box still holds exactly this text (any edit cancelled the wait).
      const approvedSend = async () => {
        if (submittedMode !== 'message') { setBusy(true); try { await queue.enqueue(() => dispatch()); } finally { setBusy(false); } return; }
        const bubble = props.actions.beginSending(submittedTrack, submittedText, cap);
        setDraft('');
        setDrafted(false);
        // An earlier result is open: approved, but it waits for the check; never sent on its own.
        if (queue.held()) { queue.holdBack(submittedTrack, bubble, submittedText); return; }
        await queue.enqueue(() => dispatch(bubble));
      };
      const waitingText = submittedMode === 'message' ? { message: { track: submittedTrack, text: submittedText } } : {};
      // A contact our node already admitted (it holds their session) is no first
      // contact at the node: no owner approval, only this app's own contact budget.
      // A re-admission still asks, and the node still refuses anything unapproved.
      const admitted = first !== undefined && !room() && !readmit() && props.actions.knownAtNode?.(submittedPeer) === true;
      // Capability-gated, not remote-gated, on purpose: the node's local router
      // mounts request + status, so a pairing on this Mac may ask too (approving
      // is remote-only and happens on another owner device).
      // Node #818: the box's only owner device approves its own first contact
      // when the owner presses Send. Only this press does; nothing else calls it.
      // A message only: a file keeps the wait for an approval made elsewhere.
      const selfFirst = submittedMode === 'message' && props.actions.ownerDeviceApproval?.() === true
        && props.actions.firstContactSelfOffered?.() === true && props.actions.firstContactSelfApprove !== undefined;
      if (pressed && first !== undefined && !room() && !admitted) {
        // A first contact needs its own approval: an Approve & send does not chain into a second one.
        // Where this device approves it itself, the next press of Send is that approval.
        setNote(selfFirst && props.actions.firstContactSelfLikely?.() === true ? tr('uiFirstContactPressSendAgain') : tr('uiThisFirstContactNeedsItsOwnApprovalPress'));
        setBusy(false);
        return;
      }
      if (first !== undefined && !room() && !admitted && props.actions.ownerDeviceApproval?.()) {
        // This device already armed exactly this contact and these limits for a press that then
        // ended (left, edited): this press sends under it, with no second approval.
        const kept = selfArmed;
        if (kept && kept.until <= Date.now()) selfArmed = null;
        if (selfFirst && kept && kept.until > Date.now() && kept.peer === submittedPeer && kept.cap === cap && kept.budget === (first || undefined)) {
          selfArmed = null;
          setBusy(false);
          await approvedSend();
          return;
        }
        // This Mac's own box: a file (no Send press of a message) would wait for "your other
        // device", which does not exist. Nothing is asked of the box; the step that works is said.
        if (submittedMode !== 'message' && props.actions.ownMacContactFirst?.() === true) {
          setNote(tr('ownMacContactMessageFirst'));
          setBusy(false);
          return;
        }
        // Owner approval v1: the owner approves on their other device instead of at the node.
        // Captured before the await: leaving while the request is out keeps the text on its chat.
        requesting = waitingText.message ?? null;
        const asked = leaveGeneration;
        const request = await props.actions.approvalRequest({ kind: 'first_contact', terms: { recipient: submittedPeer, max_total_msat: cap, ...(first ? { budget_msat: first } : {}) } });
        requesting = null;
        // Left while it was out: the text is already kept on its chat; nothing goes on from here.
        if (asked !== leaveGeneration) { setBusy(false); return; }
        if (composerRevision !== submittedRevision || approvalRevision !== submittedApprovalRevision || props.moneyBlocked) {
          setBusy(false);
          return;
        }
        if (!request.ok) {
          setNote(refusalText(request.error.code, { reason: request.error.reason, remaining_msat: request.error.remaining_msat }));
          setBusy(false);
          return;
        }
        if (selfFirst && request.value.self_approval === true && request.value.request.kind === 'first_contact') {
          // The node says this device is the box's only owner device: this
          // press of Send is the owner's yes. The host signs exactly these
          // terms, arms the node's one-use grant, and the message goes now.
          requesting = waitingText.message ?? null;
          selfInFlight = true;
          const approved = await props.actions.firstContactSelfApprove!(request.value.op_id, request.value.approval_message, submittedPeer, cap, first || undefined);
          selfInFlight = false;
          requesting = null;
          if (asked !== leaveGeneration || composerRevision !== submittedRevision || approvalRevision !== submittedApprovalRevision || props.moneyBlocked) {
            // The press ended while the approval was made. Usually the host heard it first and armed
            // nothing; if the post was already out, the armed grant waits for the next Send.
            if (approved.ok && approved.value.ready) {
              selfArmed = { peer: submittedPeer, cap, budget: first || undefined, until: approved.value.expires_at_ms };
            }
            setBusy(false);
            return;
          }
          if (!approved.ok || !approved.value.ready) {
            // One plain line, never the node's own words.
            setNote(!approved.ok && approved.error.code === 'approval_key_cooldown' ? tr('uiFirstContactSelfLater') : tr('uiFirstContactSelfRefused'));
            setBusy(false);
            return;
          }
          setBusy(false);
          await approvedSend();
          return;
        }
        setDeviceWait({ view: request.value, revision: submittedRevision, peer: submittedPeer, cap, budget: first, send: approvedSend, ...waitingText });
        setBusy(false);
        return;
      }
      if (first !== undefined && !room() && !admitted) {
        requesting = waitingText.message ?? null;
        const asked = leaveGeneration;
        const request = await props.actions.ownerRequest(submittedPeer, cap, first);
        requesting = null;
        if (asked !== leaveGeneration) {
          // Left while it was out (the text is kept on its chat): withdraw the request; never send, even on a null answer.
          if (request.ok && request.value) void props.actions.ownerCancel(request.value.id);
          setBusy(false);
          return;
        }
        if (composerRevision !== submittedRevision || approvalRevision !== submittedApprovalRevision || props.moneyBlocked) {
          if (request.ok && request.value) void props.actions.ownerCancel(request.value.id);
          setBusy(false);
          return;
        }
        if (!request.ok) {
          setNote(request.error.message);
          setBusy(false);
          return;
        }
        if (request.value) {
          setOwnerWait({
            approval: request.value,
            revision: submittedRevision,
            ...waitingText,
            send: approvedSend,
          });
          setBusy(false);
          return;
        }
      }
      if (submittedMode === 'message') {
        // At the press: the bubble goes into the stream and the composer is
        // free for the next message; the send itself waits its turn.
        const bubble = bubbleFor(submittedTrack, submittedText, cap, pressed);
        if (!pressed) {
          setDraft('');
          setDrafted(false);
        }
        setBusy(false);
        await queue.enqueue(() => dispatch(bubble));
        return;
      }
      await dispatch();
      setBusy(false);
      return;
    }
    if (spends() && windowClosed()) {
      if (pressed) { setNote(tr('uiSpendingNeedsApprovingAgainPressSendToAsk')); return; }
      // The one tap asks the node for a spending window. Where the host names the
      // request or the grant it armed, the message then goes once (Approve & send).
      startWaiting('grant');
      setBusy(true);
      const approved = await props.actions.approve();
      afterApproval(approved);
      setBusy(false);
      return;
    }
    if (!ready(pressed?.text)) {
      setNote(
        mode() === 'message' && (pressed ? pressed.text : draft()).trim()
          ? tr('uiTheMessagePriceIsNotReadyYetNothing')
          : mode() === 'request' && props.noChannel ? NO_CHANNELS() : tr('uiNothingWasSentYetFinishTheFieldsFirst'),
      );
      return;
    }
    if (mode() === 'pay') {
      // Pay never pays from here: it shows the review, and only its confirm pays.
      setReview(
        payKind() === 'invoice'
          ? invoiceReview(invoiceRead()!)
          : { kind: 'keysend', pubkey: pubkey().trim(), msat: amountMsat()!, memo: memo() },
      );
      return;
    }
    setBusy(true);
    const t = props.track;
    const submittedRevision = composerRevision;
    const unchanged = () => composerRevision === submittedRevision;
    // As in the budget path: whether this send pays a door, and to whom, is
    // fixed at the press, whatever track is open when the answer comes.
    const peer = target();
    const pressDoor = doorWanted();
    let r: Awaited<ReturnType<Actions['send']>>;
    switch (mode()) {
      case 'message': {
        setPaidLine(null);
        setRaisedFrom(null);
        const cap = shown().msat!;
        const text = pressed ? pressed.text : draft();
        // A first message to someone new, with no daily budget open: where this device is the
        // box's only owner device and the box takes its approval (over the tunnel, or locally on
        // its own Mac, node #820), this press is that approval, and the message goes under it.
        let firstMsat: number | undefined;
        // A reply can need it too: on a price_open box, answering someone who wrote first can
        // cost their entry fee (the box refused it as a first contact, `readmit`). Same approval.
        const selfPlain = !room() && pressDoor && (readmit() || props.actions.knownAtNode?.(peer) !== true)
          && props.actions.ownerDeviceApproval?.() === true && props.actions.firstContactSelfOffered?.() === true
          && props.actions.firstContactSelfLikely?.() === true && props.actions.firstContactSelfApprove !== undefined;
        if (selfPlain) {
          const kept = selfArmed;
          if (kept && kept.until <= Date.now()) selfArmed = null;
          if (kept && kept.until > Date.now() && kept.peer === peer && kept.cap === cap && kept.budget === undefined && kept.contact !== undefined) {
            // Armed for an earlier press of this very send that then ended: used now, no second approval.
            selfArmed = null;
            firstMsat = kept.contact;
          } else {
            // An Approve & send never chains into this approval: it is its own press.
            if (pressed) { setNote(tr('uiFirstContactPressSendAgain')); setBusy(false); return; }
            const asked = leaveGeneration;
            const askedApproval = approvalRevision;
            const ended = () => asked !== leaveGeneration || !unchanged() || approvalRevision !== askedApproval || props.moneyBlocked;
            requesting = { track: t, text };
            const request = await props.actions.approvalRequest({ kind: 'first_contact', terms: { recipient: peer, max_total_msat: cap } });
            requesting = null;
            if (ended()) { setBusy(false); return; }
            if (!request.ok) {
              setNote(refusalText(request.error.code, { reason: request.error.reason, remaining_msat: request.error.remaining_msat }));
              setBusy(false);
              return;
            }
            if (request.value.self_approval !== true || request.value.request.kind !== 'first_contact') {
              setNote(tr('uiThisFirstContactNeedsItsOwnApprovalPress'));
              setBusy(false);
              return;
            }
            requesting = { track: t, text };
            selfInFlight = true;
            const approved = await props.actions.firstContactSelfApprove!(request.value.op_id, request.value.approval_message, peer, cap, undefined);
            selfInFlight = false;
            requesting = null;
            if (ended()) {
              // As in the budget path: armed after the press ended, it waits for the next Send.
              if (approved.ok && approved.value.ready) {
                selfArmed = { peer, cap, budget: undefined, until: approved.value.expires_at_ms, contact: approved.value.request.contact_budget_msat };
              }
              setBusy(false);
              return;
            }
            if (!approved.ok || !approved.value.ready) {
              setNote(!approved.ok && approved.error.code === 'approval_key_cooldown' ? tr('uiFirstContactSelfLater') : tr('uiFirstContactSelfRefused'));
              setBusy(false);
              return;
            }
            firstMsat = approved.value.request.contact_budget_msat;
          }
        }
        // As in the budget path: this press's pass, never a held message's.
        let passed: number | null = pressed ? pressed.doorPass : takePass(peer, cap);
        // Optimistic, as in the budget path: the bubble now, the send in turn.
        const bubble = bubbleFor(t, text, cap, pressed);
        if (!pressed) {
          setDraft('');
          setDrafted(false);
        }
        setBusy(false);
        const atPress = dialAtPress();
        const go = async () => {
          if (queue.held()) { passed = null; queue.holdBack(t, bubble, text); return; }
          if (pressed) await followUp(pressed);
          // As in the budget path: dial, then check the approval again, then send.
          // Checked again after the dial: a refusal another press stored meanwhile counts too.
          const unreachable = refusedAtSend(peer, cap, passed) ?? await dialFirst(t, atPress.card, atPress.dial) ?? refusedAtSend(peer, cap, passed);
          const unbound = pressed ? stillBound(pressed) : null;
          if (unbound) { queue.withdraw(t, bubble, text, unbound); return; }
          // As in the budget path: a failed dial never reaches send, which would take the bubble away.
          if (unreachable) props.actions.dropSending(t, bubble);
          const r = unreachable ? { ok: false as const, error: unreachable } : await props.actions.send(t, text, cap, firstMsat, bubble);
          noteBreaker(r);
          if (unchanged()) {
            paymentResult(r);
            if (!r.ok && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) { setRaisedFrom(cap); setReadmitQuote(null); }
          }
          if (r.ok && readmitQuote()?.peer === peer) setReadmitQuote(null);
          if (r.ok) props.actions.doorOpened(peer);
          if (r.ok) props.actions.setDoorRefused(peer, null);
          if (!r.ok && r.error.code === 'readmission_quoted' && r.error.admission) setReadmitQuote({ peer, price: r.error.admission });
          else if (!r.ok && r.error.code === 'reply_not_admitted') {
            // No approval is offered: the box would refuse it. One plain line and a ready message to send them;
            // the words come back once, by queue.settled below, as in the budget path.
            setReadmitFor(null);
            setAskInviteFor(peer);
            setAskInviteCopied(null);
          }
          else if (!r.ok && r.error.code === 'grant_readmission') {
            // The box wants this contact's door paid first (a reply on a price_open box, or a
            // reconnect): its quote shows, the words come back, and the next press approves it.
            if (target() === peer) setDoor(null);
            setReadmitFor(peer);
          }
          else if (!r.ok && pressDoor && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) {
            // A contact not yet admitted refused this total before paying: read
            // their quote again; this cap is never sent again.
            props.actions.setDoorRefused(peer, cap);
            if (untrack(door)?.peer === peer) setDoor(null);
            props.actions.doorOpened(peer);
          }
          if (!r.ok && unchanged() && isBudgetStop(r.error)) setNote(r.error.message);
          queue.settled(r, t, text, pressedAt(submittedRevision));
        };
        await queue.enqueue(go);
        return;
      }
      case 'pay':
        return;
      case 'request': {
        const asked = amountMsat()!;
        setLowered(null);
        r = await props.actions.invoice(t, asked, memo());
        if (r.ok && unchanged()) {
          setAmount('');
          setMemo('');
          setCreated(r.value as InvoiceView);
          // The ceiling lowered it: say so, once, plainly.
          const made = (r.value as InvoiceView).amount_msat;
          if (made < asked) setLowered(Math.floor(made / 1000));
        } else if (!r.ok && unchanged() && r.error.code === WORDS_NOT_SAVED) setWordsHeld(true);
        else if (!r.ok && unchanged()) setNote(r.error.message);
        break;
      }
      case 'file':
        {
          const frozenFile = file()!;
          const frozenCap = shown().msat!;
          // Once more where it goes: a picture prepared for another box or contact never goes here.
          if (!photoHere(frozenFile)) {
            setFile(null); if (fileInput) fileInput.value = '';
            setNote(tr('photoChooseAgain'));
            break;
          }
          const atPress = dialAtPress();
          const unreachable = await dialFirst(t, atPress.card, atPress.dial);
          r = unreachable ? { ok: false as const, error: unreachable } : await props.actions.file(t, frozenFile, frozenCap);
          // The file reached them: their card is dialled for good, as after a message.
          if (r.ok && atPress.card && t.kind === 'peer') props.actions.doorOpened(t.id);
        }
        if (r.ok) {
          props.actions.doorOpened(peer);
          // The file reached them, so they are admitted: a message refusal from
          // before says nothing about their price now (as on the budget path).
          props.actions.setDoorRefused(peer, null);
        } else if (pressDoor && ['price_changed', 'price_cap_exceeded'].includes(r.error.code)) {
          // Their door price moved: read their quote again. A file's cap
          // includes the file price, so its refusal never blocks a message.
          if (untrack(door)?.peer === peer) setDoor(null);
          props.actions.doorOpened(peer);
        }
        // Delivered, or paid for and not delivered or refused after payment: the file
        // leaves the box, so one press never pays for it twice.
        if ((r.ok || paidUndelivered(r) || r.error.code === 'failed_paid') && unchanged()) fileGone();
        else if (!r.ok && unchanged() && isBudgetStop(r.error)) setNote(r.error.message);
        // Its card could not be dialled: nothing was sent, and no card says so. The file stays chosen.
        else if (!r.ok && unchanged() && r.error.code === 'not_dispatched') setNote(r.error);
        break;
    }
    setBusy(false);
  };

  /** The confirm tap: pays exactly the reviewed amount through the same host command. */
  const confirmPay = async () => {
    const rv = review();
    if (!rv || props.moneyBlocked || props.budgetStale || busy() || windowClosed() || payWay() === 'cannot' || queue.blocked() || payPrecheck() !== null) return;
    if (notTheirs() && !anyway()) return;
    // Consumed at dispatch: a review pays at most once, whatever happens to
    // the draft while the host answers. Paying again needs a new review.
    setReview(null);
    setNote(null);
    setBusy(true);
    const t = props.track;
    setPaying({ msat: allIn(rv.msat), track: trackKey(t) });
    const submittedRevision = composerRevision;
    const r = await (rv.kind === 'invoice'
      ? props.actions.pay(t, rv.bolt11, rv.msat, undefined, rv.payee)
      : props.actions.keysend(t, rv.pubkey, rv.msat, rv.memo)
    ).finally(() => setPaying(null));
    // Settled, and nothing was changed here since the press: this panel is done, on a Mac as on a phone.
    const done = r.ok && r.value.status === 'settled' && composerRevision === submittedRevision;
    if (composerRevision === submittedRevision) {
      if (r.ok) {
        setBolt11('');
        setAmount('');
        setMemo('');
      }
    }
    setBusy(false);
    // Every result is said, whatever was edited meanwhile: by its card in the chat, or by one
    // line here when it has none (always a payment proven unpaid).
    const here = alive && trackKey(props.track) === trackKey(t);
    if (r.ok || paymentRefusalHasCard(r.error)) {
      // On a phone the panel covers the chat: step aside, so that card is seen.
      // What was typed for a payment that did not go through stays for a return.
      if (here && payOpen() && (done || composerForm?.closest('[data-phone-shell="true"]'))) closePay();
      else if (here) refocusPay();
    } else if (here) {
      setNote(paymentRefusalLine(r.error));
      refocusPay();
    } else props.actions.paymentRefusedElsewhere(t, r.error);
  };
  /**
   * Send in chat: the created invoice as an ordinary message, through the
   * Send button's own path (its price, budget and approvals). The draft shows
   * exactly what is sent; if an approval comes first, it waits there.
   */
  const sendInChat = async () => {
    const inv = created();
    if (!inv || props.moneyBlocked || busy() || contactWaiting()) return;
    // The price on the pressed button is the only price this press may pay.
    const pressedMsat = messageShown().msat;
    setMode('message');
    setDraft(inv.bolt11);
    setDrafted(false);
    await submit(pressedMsat);
    if (untrack(draft) === '') setCreated(null);
  };
  const chatPrice = () => {
    const c = messageShown();
    return c.msat === null ? '' : ` · ${estimatedSats(c.msat, c.estimate, 'up')} ${satUnit(c.msat, 'up')}`;
  };

  /**
   * Every limit the app already knows, checked before the review and again on
   * its Confirm: the first that fails says why, and nothing is pressed into a
   * refusal the app could have known.
   */
  /** The box proved another Lightning key for this contact than the one this bill pays. */
  const notTheirs = () => {
    const rv = review();
    return rv?.kind === 'invoice' && props.track.kind === 'peer' && payeeKnown(rv.payee, provenKeyOf(target()), moneyWho()).kind === 'not_theirs';
  };
  // "Pay anyway" holds for this one review only.
  const [anyway, setAnyway] = createSignal(false);
  createEffect(on(review, () => setAnyway(false)));
  /** Asking for more than this box could pay at once: the friend's box probably cannot either. */
  const requestAboveBound = () => {
    if (mode() !== 'request' || props.track.kind !== 'peer') return null;
    const b = props.budget?.spend_bounds;
    const msat = amountMsat();
    if (!b?.reported || msat === null || allIn(msat) <= b.per_payment_max_msat) return null;
    // The largest whole-sat amount whose fee still fits the bound: what the payer can be asked for.
    let lo = 0, hi = Math.floor(b.per_payment_max_msat / 1000);
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (allIn(mid * 1000) <= b.per_payment_max_msat) lo = mid; else hi = mid - 1; }
    return { msat: lo * 1000 };
  };
  const payPrecheck = () => {
    if (mode() !== 'pay') return null;
    const rv = review();
    const kind = rv?.kind ?? payKind();
    const msat = rv ? rv.msat : kind === 'invoice' ? invoiceMsat() : pubkey().trim() ? amountMsat() : null;
    if (msat === null) return null;
    const inv = invoiceRead();
    return sendPrecheck({
      ready: !props.moneyBlocked && !queue.blocked(),
      cooldown: false,
      cooldownUntilMs: props.actions.approvalsPausedUntil?.() ?? null,
      allInMsat: allIn(msat),
      spendableSats: props.spendableSats ?? null,
      budget: props.budget ?? null,
      target: kind === 'invoice' ? INVOICE_PAYMENTS_TARGET : KEYSEND_PAYMENTS_TARGET,
      nowMs: props.now,
      invoiceOk: kind !== 'invoice' || !inv || inv.expires_at_ms > props.now,
      oneApproval: payWay() === 'one_approval',
      bill: kind === 'invoice' ? (rv?.kind === 'invoice' ? { network: inv?.network ?? '', payee: rv.payee } : inv) : null,
      homeNetwork: props.homeNetwork ?? null,
      ownLightningKey: props.ownLightningKey ?? null,
    });
  };
  // Not ready and an unknown result already have their own words.
  // While one is on its way, what it holds back is not a reason against it.
  const payPrecheckLine = () => { const p = paying() ? null : payPrecheck(); return p && p.code !== 'not_ready' ? p : null; };

  // A closed spending window, money going offline or an open payment result withdraws the review.
  createEffect(() => { if (props.moneyBlocked || props.budgetStale || windowClosed() || queue.blocked()) setReview(null); });

  const disabled = () =>
    phoneGate() !== null || payWay() === 'cannot' || (mode() === 'message' && !draft().trim()) || (mode() === 'file' && !file()) || props.moneyBlocked || (spends() && !!props.budgetStale) || busy() || contactWaiting() || (mode() === 'message' && priceProblem() !== null) ||
    // A file to a read card dials that card first, as a message does: an expired one stops it too.
    (mode() === 'file' && cardExpired()) ||
    // A payment result is not known yet: a file never goes until it is checked.
    ((mode() === 'file' || mode() === 'pay') && queue.blocked() !== null) ||
    // A first message its budget cannot hold stays off with Touch ID ahead too (`pressRefused`).
    pressRefused() !== null ||
    // With no channel the press itself says why, so Send stays on for it.
    (noChannelStop() || needsTouch() ? false : viaBudget()
      ? sendStopsAt(stand(), false) || ((stand().kind === 'first' || stand().kind === 'ok' || stand().kind === 'off') && !ready())
      : spends() && windowClosed()
      ? props.spend?.state === 'pending' || props.spend?.state === 'unavailable' || props.spend === null
      : !ready());

  const disabledReason = (): string | null => {
    if (!disabled()) return null;
    if (mode() === 'message' && !draft().trim()) return tr('uiTypeAMessageFirst');
    if (mode() === 'file' && !file()) return tr('uiChooseAFileFor', props.name);
    if (mode() === 'file' && cardExpired()) return tr('uiTheirCardHasExpired');
    if (mode() === 'file' && queue.blocked()) return queue.blocked();
    if (phoneGate()) return gatedFirstTotal() ? `${phoneGate()} ${tr('phoneSendFirstMessagePrice', moneyWho(), gatedFirstTotal()!)}` : phoneGate();
    if (mode() === 'pay' && queue.blocked()) return tr('payHoldUnknown');
    if (payWay() === 'cannot') return cannotLine();
    if (props.moneyBlocked) return tr(props.linkDown ? 'sendBoxAway' : 'firstSpendOffline');
    if (spends() && props.budgetStale) return tr('firstSpendChecking');
    if (busy()) return tr('firstSpendBusy');
    if (contactWaiting()) return tr('uiWaitingForContactApproval');
    if (mode() === 'message' && priceProblem()) return priceProblem();
    if (blocked()) return blocked();
    if (mode() === 'request' && props.noChannel) return NO_CHANNELS();
    if (viaBudget()) {
      switch (stand().kind) {
        case 'waiting': return tr('uiWaitingForApproval');
        case 'contact_used':
        case 'total_used': return tr('uiBudgetUsedUp');
        case 'first_short': return tr('firstShortButton');
        case 'grant_limited': return tr('uiNodeGrantLimit');
        case 'unknown': return tr('firstSpendChecking');
      }
    }
    if (spends() && windowClosed() && !viaBudget()) {
      if (props.spend?.state === 'pending') return tr('uiWaitingForApproval');
      if (!props.spend || props.spend.state === 'unavailable') return tr('uiSpendingUnavailable');
    }
    if (mode() === 'message' && !draft().trim()) return tr('uiTypeAMessageFirst');
    // A known limit is said over the button (payPrecheckLine): everything is filled in.
    if (mode() === 'pay' && payPrecheckLine()) return null;
    return tr('firstSpendCompleteForm');
  };

  // ---- the thread header's meta: rate chip, status, refresh, ⓘ ---------------
  /** A refusal or problem with the price, never "loading": the header shows it behind ⓘ. */
  const headProblem = (): string | null => {
    const p = priceProblem();
    return p && p !== tr('uiPriceLoading') ? p : null;
  };
  const headLoading = () => priceProblem() === tr('uiPriceLoading');
  /**
   * The recipient's node refused as offline, and no contacts list read since has them connected:
   * the newest of the two is told, the same as the line behind ⓘ says (`offlineWords`).
   */
  const headOffline = () =>
    !room() && [props.quoteError?.error, props.quote?.send_unavailable, door()?.error].some(recipientOffline) && reachNow()?.connected !== true;
  // A room's members each have their own reachability, which the header does not know: it never
  // claims online for a room, and shows its member count (in the chip) instead.
  const status = (): HeadStatus => room()
    ? (props.linkDown ? 'connecting' : 'unknown')
    : headStatus({ linkDown: !!props.linkDown, connected: props.peerConnected, offline: headOffline() });
  /** The all-in ceiling Send caps at: the first line behind ⓘ, never the chip. Display only. */
  const ceilingMsat = () => (headProblem() || headLoading() ? null : messageShown().msat);
  /** The door's two parts for a first contact (or a readmission): what it takes to reach them, then per message. */
  const doorParts = () => (headProblem() || headLoading() ? null : readmitPrice() ?? (doorWanted() ? doorQuote() : null));
  /**
   * The chip: the contact's own price per message, without the network fee.
   * A first contact's message part; a room's member prices summed. Display
   * only: what Send caps at and pays is the ceiling, unchanged.
   */
  const chipMsat = (): number | null => {
    if (ceilingMsat() === null) return null;
    const door = doorParts();
    if (door) return door.message_msat;
    if (room()) {
      const r = props.roomQuote;
      return r ? r.members.reduce((sum, m) => sum + m.msat, 0) : null;
    }
    // A resume's cap also holds the admission already paid and the fee allowance: that is the
    // ceiling behind ⓘ. The chip stays their price per message, as for any other message.
    const c = props.cost;
    if (!c || !props.quote) return null;
    return Math.max(0, c.msat - (props.quote.max_routing_fee_msat ?? 0));
  };
  const chipText = () => headChip(chipMsat(), messageShown().estimate, room() ? props.roomQuote?.members.length : undefined);
  const chipTitle = () => headProblem() ?? (ceilingMsat() !== null ? tr('headCeiling', headChip(ceilingMsat(), false)) : tr('headPriceUnknown'));
  // The ⓘ panel closes on Escape (one layer at a time) and on a tap outside it.
  const [headOpen, setHeadOpen] = createSignal(false);
  let headInfo: HTMLDetailsElement | undefined;
  const closeHead = () => { if (headInfo) headInfo.open = false; setHeadOpen(false); };
  createEffect(() => {
    if (!headOpen()) return;
    onCleanup(onEscape(() => { closeHead(); headInfo?.querySelector('summary')?.focus(); }));
    const outside = (e: PointerEvent) => { if (headInfo && e.target instanceof Node && !headInfo.contains(e.target)) closeHead(); };
    document.addEventListener('pointerdown', outside, true);
    onCleanup(() => document.removeEventListener('pointerdown', outside, true));
  });
  /**
   * The refresh spins while our box connects or the price is read, for at most
   * HEAD_SPIN_TIMEOUT_MS: then it stops and is the retry mark, and a tap starts
   * another round.
   */
  const wantsSpin = () => !!props.linkDown || headLoading();
  const [spinStalled, setSpinStalled] = createSignal(false);
  const [spinRound, setSpinRound] = createSignal(0);
  createEffect(on([wantsSpin, spinRound], ([want]) => {
    setSpinStalled(false);
    if (!want) return;
    const timer = setTimeout(() => setSpinStalled(true), HEAD_SPIN_TIMEOUT_MS);
    onCleanup(() => clearTimeout(timer));
  }));
  const spinning = () => wantsSpin() && !spinStalled();
  const refreshTap = () => {
    if (spinStalled()) setSpinRound((n) => n + 1);
    retryPrice();
  };
  /** A line under the price that asks something of the owner now: it stays in sight there. */
  const priceNeedsAction = () =>
    paidLine() !== null || readmitPrice() !== null || refusedHere() !== null || (priceProblem() !== null && cardExpired()) ||
    (raisedFrom() !== null && (messageShown().msat ?? 0) > raisedFrom()!);
  /**
   * Why Send is off, in sight as one short line once there is something to send. Not said
   * twice: a price problem is the header's (its status, its mark and ⓘ), a phone that cannot
   * spend keeps its own words (`data-send-gate-line`), and a send already under way is its
   * bubble. In the normal case (Send on) nothing is said under the input.
   */
  const reasonInSight = () => {
    if (!draft().trim()) return false;
    const r = disabledReason();
    if (r === null || phoneGate() !== null || busy()) return false;
    // A phone's bar has no price line: a price that cannot be read is said here, with the way to read it again.
    if (phone()) return !headLoading() || spinStalled();
    return !(priceProblem() !== null && r === priceProblem());
  };
  /** A room says nothing of a status it does not know: its chip already names the members. */
  const roomQuiet = () => room() && status() === 'unknown';
  const gateInSight = () => (mode() === 'message' && draft().trim() && disabled() && disabledReason()?.startsWith(phoneGate() ?? '\u0000') ? phoneGate() : null);
  const headMeta = () => (
    <>
      <details class="composer-info head-info" data-composer-info ref={(el) => { headInfo = el; }} onToggle={(e) => setHeadOpen(e.currentTarget.open)}>
        <summary
          aria-label={tr('headStatusDetails', roomQuiet() ? chipText() : headStatusWord(status()), chipTitle())}
          title={chipTitle()}
          classList={{ problem: mode() === 'message' && headProblem() !== null }}
        >
          <span class="head-chip" classList={{ unknown: chipMsat() === null }} data-head-chip>{chipText()}</span>
          <Show when={!roomQuiet()}>
            <span class="head-status" data-head-status={status()}>
              <Show when={status() !== 'unknown'}>
                <span class={`dot ${status() === 'online' ? 'ok' : status() === 'connecting' ? 'warn' : ''}`} aria-hidden="true" />
              </Show>
              <span class="head-status-word">{headStatusShown(status())}</span>
            </span>
          </Show>
          <span class="head-info-mark" aria-hidden="true">ⓘ</span>
        </summary>
        <div class="head-panel">
          <Show when={mode() === 'message' && ceilingMsat() !== null}>
            <p class="head-ceiling" data-head-ceiling>{tr('headCeiling', headChip(ceilingMsat(), false))}</p>
          </Show>
          <Show when={mode() === 'message' && doorParts()}>
            {(d) => <p class="hint" data-head-door-price>{tr('headDoorPrice', fmtAmount(d().admission_msat, 'up'), fmtAmount(d().message_msat, 'up'))}</p>}
          </Show>
          <Show when={mode() === 'message' && headProblem()}>{(p) => <p class="head-problem" data-head-problem>{p()}</p>}</Show>
          <Show when={mode() === 'message' && priceDetail()}>{(detail) => <p class="hint" data-price-detail>{detail()}</p>}</Show>
          <Show when={mode() === 'message' && firstContactCostLine() && firstContactCostLine() !== headProblem() ? firstContactCostLine() : null}>
            {(line) => <p class="hint" data-head-first-contact-cost>{line()}</p>}
          </Show>
          <Show when={breakdown()}>
            {(b) => (
              <>
                <dl class="price-breakdown" data-price-breakdown>
                  <dt>{tr('uiNamedPrice', possessive(moneyWho()))}</dt>
                  {/* Exact amounts in this breakdown, so the parts visibly add up to the ceiling. */}
                  <dd>{exactAmount(b().priceMsat)}</dd>
                  <dt>{tr('uiRoutingFeeAtMost')}</dt>
                  <dd>{exactAmount(b().routingMsat)}</dd>
                  <dt class="total">{tr('uiYouPayAtMost')}</dt>
                  <dd class="total">{exactAmount(b().ceilingMsat)}</dd>
                </dl>
                <p class="hint price-note">
                  {tr('uiACeilingNotAChargeTheAmountActually')}
                  <Show when={b().routingMsat >= b().priceMsat}> {tr('uiRoutingCanCostMoreThanTheMessageItself')}</Show>
                </p>
              </>
            )}
          </Show>
          <Show when={mode() === 'message' || mode() === 'file'}>
            <div class="composer-bar cost-only">
              <div class="cost" data-cost>
                <span class="label">{tr('uiCostToSend')}</span>
                <Show when={shown().msat !== null} fallback={<span class="sats">…</span>}>
                  <span class="sats" data-cost-msat={shown().msat!}>
                    {estimatedSats(shown().msat!, !!shown().estimate, 'up', true)}
                    <span class="unit">{satUnit(shown().msat!, 'up')}</span>
                  </span>
                </Show>
                <span class="basis" title={shown().basis}>{shown().basis}</span>
              </div>
            </div>
          </Show>
          <Show when={mode() === 'pay'}>
            <p data-budget-payment><strong>{tr('uiPaymentRules')}</strong> {tr('uiAppInvoicePaymentsAndKeysendReservePrincipalPlus')}</p>
          </Show>
          <Show when={mode() === 'file'}>
            <p data-budget-file><strong>{tr('uiFileSpendRules')}</strong> {tr('uiFilesReservePrincipalPlusTheNetworkFeeCeiling')}</p>
          </Show>
          <Show when={mode() === 'message' && liveGrantRemaining() !== null}>
            <p class="hint" data-send-budget>{tr(budget()?.autopay.state === 'open' ? 'sendBudgetRemaining' : 'caNodeGrantSeparateLimits', fmtAmount(liveGrantRemaining()!, 'down'))}</p>
            <Show when={budget()?.autopay.state !== 'open' ? appBudgetRemaining() : null}>
              {(left) => <p class="hint" data-send-app-budget>{left().contact === null
                ? tr('caAppTotalRemaining', fmtAmount(left().total, 'down'))
                : tr('caAppContactRemaining', fmtAmount(left().contact!, 'down'), fmtAmount(left().total, 'down'), tr(room() ? 'uiThisRoom' : 'caThisContact'))}</p>}
            </Show>
          </Show>
        </div>
      </details>
      <button
        type="button"
        class="quiet icon-btn head-refresh"
        classList={{ spinning: spinning() }}
        data-head-refresh
        data-price-retry={(headProblem() && !cardExpired()) || spinStalled() ? '' : undefined}
        aria-busy={spinning() ? 'true' : 'false'}
        aria-label={spinning() ? tr('headReadingPrice') : tr('headRefreshPrice')}
        title={spinning() ? tr('headReadingPrice') : tr('headRefreshPrice')}
        disabled={busy() || spinning()}
        onClick={refreshTap}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 11a8 8 0 1 0-2.34 5.66" />
          <path d="M20 4v7h-7" />
        </svg>
      </button>
    </>
  );

  /**
   * Enter is held down in a field of this form other than the message box: the emoji
   * search, a payment's node ID or note, a request's note. A browser may submit the form
   * from it (implicit submission), also while a character is being composed, and that
   * must never send. The message box sends from its own keydown, never through the form.
   * Any other key, a pointer, the key coming up or focus leaving clears it.
   */
  let fieldEnter = false;
  const noteFieldEnter = (e: KeyboardEvent) => {
    const at = e.target as Element | null;
    // A composing key counts too: some input methods confirm with a key that is not named Enter.
    const enter = e.key === 'Enter' || composingKey(e);
    fieldEnter = enter && !!at && at !== draftInput && !!at.matches?.('input, select, textarea');
  };

  // The budget a pending owner request carries moved: that request no longer stands.
  createEffect(on(firstDefault, (now, before) => {
    if (now !== null && before !== null && before !== undefined && now !== before) { composerRevision++; withdrawSelf(); cancelOwner(); }
  }));

  return (
    <form
      ref={(el) => {
        composerForm = el;
        // Seen before any field's own handler, which may stop it (the emoji search does).
        el.addEventListener('keydown', noteFieldEnter, true);
        el.addEventListener('keyup', () => { fieldEnter = false; }, true);
        el.addEventListener('pointerdown', () => { fieldEnter = false; }, true);
        el.addEventListener('focusout', () => { fieldEnter = false; }, true);
      }}
      class="composer"
      data-composer
      data-pay-step={payOpen() ? payShape() : undefined}
      data-swipe-approval={!!consent() || !!contactWaiting()}
      data-mode={mode()}
      onInput={() => { cancelOwner(); composerRevision++; withdrawSelf(); setPaidLine(null); setWaitShown(false); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat && !e.shiftKey && !composingKey(e)) e.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        // Only the Send button submits. The browser's own Enter in another field here
        // (composing or not) is never a press of Send.
        if (fieldEnter) return;
        void submit();
      }}
    >
      <input
        ref={(el) => { fileInput = el; }}
        type="file"
        class="sr-only"
        tabindex="-1"
        data-file-input
        onChange={(e) => {
          attachmentEdit++;
          composerRevision++; withdrawSelf();
          const picked = e.currentTarget.files?.[0] ?? null;
          // A picture is made to fit and cleared of place data first (photoFit); the bytes that
          // come out are the ones priced, approved and sent. Another choice starts over.
          if (picked && isPicture(picked)) {
            const edit = attachmentEdit;
            const place = photoPlace();
            const input = e.currentTarget;
            // Still the very choice, for the very box and contact it was made for.
            const current = () => edit === attachmentEdit && place === untrack(photoPlace);
            setFile(null);
            setNote(tr('photoPreparing'));
            photoPending = true;
            void fitPicture(picked).then(async (fit) => {
              if (!current()) return;
              photoPending = false;
              if (fit.kind === 'refused') {
                input.value = '';
                setNote(`${tr(fit.why === 'too_many_pixels' ? 'photoTooManyPixels' : fit.why === 'failed' ? 'photoNotMadeReady' : 'uiThatFileIsOver14MB', picked.name)} ${tr('photoTip')}`);
                return;
              }
              const ready = fit.kind === 'not_picture' ? picked : fit.file;
              if (ready.size > FILE_MAX_BYTES) {
                input.value = '';
                setNote(tr('uiThatFileIsOver14MB', picked.name));
                return;
              }
              photoPending = true;
              const preview = fit.kind === 'not_picture' || !fit.preview ? null : await dataUrlOf(ready).catch(() => null);
              if (!current()) return;
              photoPending = false;
              composerRevision++; withdrawSelf();
              setNote(null);
              setFile(ready, fit.kind === 'not_picture' ? null : { smaller: fit.kind === 'smaller', placeLine: placeLine(fit), preview, place });
            }, () => {
              if (!current()) return;
              photoPending = false;
              input.value = '';
              setNote(`${tr('uiThatFileIsOver14MB', picked.name)} ${tr('photoTip')}`);
            });
            return;
          }
          // Said at once, before any price or Send: this file can never go.
          if (picked && picked.size > FILE_MAX_BYTES) {
            e.currentTarget.value = '';
            setFile(null);
            setNote(tr('uiThatFileIsOver14MB', picked.name));
            return;
          }
          setNote(null);
          setFile(picked);
        }}
        aria-label={tr('uiFileToSend')}
      />

      <Switch>
        <Match when={mode() === 'file'}>
          <div class="composer-panel file-panel" data-composer-panel="file">
            <div class="panel-head">
              <strong>{voiceFile() ? tr('uiSendAVoiceNote') : tr('uiSendAFile')}</strong>
              <button type="button" class="link" data-composer-close aria-label={tr('uiClose')} onClick={closePanel}>✕</button>
            </div>
            <div class="composer-main file-row">
              <button
                type="button"
                class="attach soft icon-btn"
                data-file-choose
                aria-label={tr('uiChooseAFile')}
                title={tr('uiChooseAFile')}
                onClick={() => fileInput?.click()}
              >
                +
              </button>
              <div class="file-chip" data-file-chip>
                <Show when={file()} fallback={<span class="hint">{recording() ? tr('uiRecordingUpTo', duration(recording()?.rec.limitMs ?? VOICE_MAX_MS)) : tr('uiChooseAFileFor', props.name)}</span>}>
                  {(f) => (
                    <Show when={voicePreview()} fallback={
                      <Show when={photo()} fallback={<span class="file-name">{f().name}</span>}>
                        {(p) => (
                          <span class="photo-chip" data-photo-chip>
                            <Show when={p().preview}>{(src) => <img class="photo-preview" src={src()} alt={tr('photoPreview')} data-photo-preview />}</Show>
                            <span class="file-name">{f().name}</span>
                            <Show when={p().smaller}><span class="hint" data-photo-smaller>{tr('photoMadeSmaller', megabytes(f().size, language()))}</span></Show>
                            {/* Every picture that goes says one of these (photoFit `placeLine`). */}
                            <span class="hint" data-photo-place={p().placeLine}>{tr(p().placeLine)}</span>
                          </span>
                        )}
                      </Show>
                    }>
                      <audio controls src={voicePreview()!} data-voice-preview aria-label={tr('uiVoiceNotePreview')} />
                    </Show>
                  )}
                </Show>
                <button type="button" class="link" onClick={closePanel}>
                  {tr('uiRemove')}
                </button>
                {/* The price shows here in every state, approval pending or not, as it does under the message bar. */}
                <span class="hint" data-file-price={mode() === 'file' && shown().msat !== null ? shown().msat! : undefined}>
                  {shown().msat !== null ? tr('uiUpToIncludesMaxRoutingFee', fmtAmount(shown().msat!, 'up')) : shown().basis} {tr('uiFilesUpTo14MB')}
                </span>
                {/* As under the message bar: an expired card is replaced by a new one from them, never retried. */}
                <Show when={cardExpired()}>
                  <span class="hint" data-file-card-expired>{tr('uiTheirCardHasExpired')}</span>
                  <button type="button" class="link" data-read-new-card disabled={busy()} onClick={() => props.actions.openDiscover()}>{tr('uiReadANewCard')}</button>
                </Show>
              </div>
              <button type="submit" class="primary soft money" disabled={disabled()} data-send title={label()} aria-label={label()}>
                {label()}
              </button>
            </div>
          </div>
        </Match>
        <Match when={mode() === 'pay'}>
          <div class="fields pay-flow composer-panel" data-composer-panel="pay">
            {/* Everything to read or fill in scrolls here; the buttons under it never move out of sight. */}
            <div class="pay-body" data-pay-body>
              <div class="panel-head">
                <strong ref={(el) => { payTitle = el; }} tabindex="-1">{tr('uiPay')} {moneyWho()}</strong>
                <button type="button" class="link" data-composer-close aria-label={tr('uiDone')} onClick={closePanel}>{tr('uiDone')}</button>
              </div>
              {/* Out of sight during the review, which Back leaves. */}
              <div class="fields pay-edit">
                <div class="modes soft small" role="tablist" aria-label={tr('uiHowToPay')}>
                  <button type="button" role="tab" aria-selected={payKind() === 'invoice'} onClick={() => { if (payKind() === 'invoice') return; composerRevision++; withdrawSelf(); setPayKind('invoice'); }}>{tr('uiInvoice')}</button>
                  <button type="button" role="tab" aria-selected={payKind() === 'keysend'} onClick={() => { if (payKind() === 'keysend') return; composerRevision++; withdrawSelf(); setPayKind('keysend'); }}>{tr('uiDirect')}</button>
                </div>
                <Show
                  when={payKind() === 'invoice'}
                  fallback={
                    <>
                      <AmountField data="pay" label={tr('uiAmountToPay283')} value={amount()} onInput={setAmount} cleared={amountCleared()} />
                      <input data-pay-pubkey placeholder={tr('uiTheirLightningNodeID')} value={pubkey()} onInput={(e) => setPubkey(e.currentTarget.value)} aria-label={tr('uiLightningNodePubkey')} />
                      <input data-pay-note placeholder={tr('uiNoteOptional')} value={memo()} onInput={(e) => setMemo(e.currentTarget.value)} aria-label={tr('uiNote')} />
                    </>
                  }
                >
                  <div class="amount-field shown" data-pay-invoice-amount={invoiceMsat() ?? ''}>
                    <span class="amount-value">{invoiceMsat() === null ? '0' : sats(invoiceMsat()!, 'up')}</span>
                    <span class="amount-unit">{invoiceMsat() === null ? unitName() : satUnit(invoiceMsat()!, 'up')}</span>
                  </div>
                  <TestMoneyMark />
                  <textarea data-pay-invoice rows={2} placeholder={tr('uiPasteAnInvoiceFrom', moneyWho())} value={bolt11()} onInput={(e) => setBolt11(e.currentTarget.value)} aria-label={tr('uiLightningInvoice')} />
                </Show>
              </div>
              <Show when={review()}>
                {(rv) => {
                  // Whoever sent or pasted the invoice need not be who it pays, and a typed pubkey is not bound to this chat's contact either.
                  const payee = () => { const r = rv(); return r.kind === 'invoice' ? r.payee : r.pubkey.toLowerCase(); };
                  return (
                    <div class="pay-review" ref={(el) => { reviewBox = el; }} tabindex="-1" role="group" aria-labelledby={`${reviewId}-title`} aria-describedby={`${reviewId}-payee ${reviewId}-sums${rv().kind === 'keysend' && (rv() as { memo: string }).memo.trim() ? ` ${reviewId}-note` : ''}`}
                      data-pay-review data-review-msat={rv().msat} data-review-max-msat={allIn(rv().msat)}>
                      <p class="pay-review-title" id={`${reviewId}-title`}>{rv().kind === 'invoice' ? tr('uiPayThisLightningInvoice') : tr('uiPayALightningNodeDirectly')}</p>
                      <div class="pay-review-payee">
                        <span id={`${reviewId}-payee`}><PayeeLine payee={payee()} peer={target()} name={moneyWho()} direct={rv().kind !== 'invoice'} /></span>
                        <CopyButton text={payee()} label={tr('payCopyId')} />
                      </div>
                      {/* The payee's own words, said as theirs: never part of what Touch ID confirms. */}
                      <Show when={rv().kind === 'invoice' && (rv() as { description?: string | null }).description?.trim()}>
                        {(d) => <p class="hint" data-review-description>{payeeWrites(payee(), d() as string)}</p>}
                      </Show>
                      <TestMoneyMark />
                      <dl class="pay-sums" id={`${reviewId}-sums`}>
                        <div><dt>{tr('uiAmount')}</dt><dd data-review-amount>{fmtAmount(rv().msat, 'up')}</dd></div>
                        <div><dt>{tr('uiNetworkFee')}</dt><dd data-review-fee>{tr('uiUpTo178')} {fmtAmount(routingFee(rv().msat), 'up')}</dd></div>
                        <div><dt>{tr('uiTotalAtMost')}</dt><dd data-review-total>{shownTotal(allIn(rv().msat), [rv().msat, routingFee(rv().msat)])}</dd></div>
                      </dl>
                      {/* Apart from the sums, which stay whole while a long note scrolls. */}
                      <Show when={rv().kind === 'keysend' && (rv() as { memo: string }).memo.trim()}>
                        <dl id={`${reviewId}-note`}><div><dt>{tr('uiNote')}</dt><dd data-review-note>{(rv() as { memo: string }).memo.trim()}</dd></div></dl>
                      </Show>
                      <span class="basis">{tr('uiYouPayTheRealFeeNeverAboveThis')}</span>
                      {/* Said once, quietly: a payment cannot be pulled back. */}
                      <p class="hint" data-review-no-take-back>{tr('payNoTakeBack')}</p>
                    </div>
                  );
                }}
              </Show>
            </div>
            {/* This box cannot pay this from here: one plain line, and Pay stays off. */}
            <Show when={payWay() === 'cannot'}><p class="err-note" role="status" data-pay-cannot>{cannotLine()}</p></Show>
            {/* A limit the app already knows: why the button under it is off. */}
            <Show when={payPrecheckLine()}>{(p) => <p id={`${reviewId}-limit`} class="err-note" role="status" data-pay-precheck={p().code}>{p().line}</p>}</Show>
            <Show
              when={review()}
              fallback={
                <div class="composer-bar pay-foot">
                  <div class="cost" data-cost>
                    <span class="label">{tr('uiCostToSend')}</span>
                    <Show when={shown().msat !== null} fallback={<span class="sats">…</span>}>
                      <span class="sats" data-cost-msat={shown().msat!}>
                        {sats(shown().msat!, 'up', true)}
                        <span class="unit">{satUnit(shown().msat!, 'up')}</span>
                      </span>
                    </Show>
                    <span class="basis" title={shown().basis}>{shown().basis}</span>
                  </div>
                  <button type="submit" class="primary soft money" disabled={disabled()} aria-describedby={payPrecheckLine() ? `${reviewId}-limit` : undefined} data-send>
                    {label()}
                  </button>
                </div>
              }
            >
              <div class="composer-bar pay-foot">
                <button type="button" class="link" data-pay-back disabled={busy()} onClick={() => setReview(null)}>{tr('uiBack')}</button>
                <Show
                  when={!notTheirs() || anyway()}
                  fallback={
                    <button type="button" class="soft" data-pay-anyway disabled={busy() || props.moneyBlocked} onClick={() => setAnyway(true)}>
                      {tr('payAnyway')}
                    </button>
                  }
                >
                  <button type="button" class="primary soft money" data-pay-confirm disabled={busy() || props.moneyBlocked || payPrecheck() !== null} aria-describedby={`${reviewId}-payee ${reviewId}-sums${payPrecheckLine() ? ` ${reviewId}-limit` : ''}`}
                    onPointerDown={() => { pressedEarly = performance.now() - reviewShownAt < REVIEW_SETTLE_MS; }}
                    onClick={(e) => {
                      const early = pressedEarly && e.detail > 0;
                      pressedEarly = false;
                      if (early || e.detail > 1) return;
                      void confirmPay();
                    }}>
                    {tr('uiConfirmAndPay')}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Match>
        <Match when={mode() === 'request'}>
          <div class="fields pay-flow composer-panel" data-composer-panel="request">
            <div class="panel-head">
              <strong>{tr('uiRequestFrom', moneyWho())}</strong>
              <button type="button" class="link" data-composer-close aria-label={tr('uiDone')} onClick={closePanel}>{tr('uiDone')}</button>
            </div>
            <AmountField data="request" label={tr('uiAmountToRequest')} value={amount()} onInput={setAmount} cleared={amountCleared()} />
            <Show when={requestAboveBound()}>{(l) => <p class="hint" role="status" data-request-bound>{tr('requestAboveBound', fmtAmount(l().msat, 'down'), possessive(moneyWho()))} <TestMoneyMark /></p>}</Show>
            <input data-request-note placeholder={tr('uiWhatForEGDinner')} value={memo()} onInput={(e) => setMemo(e.currentTarget.value)} aria-label={tr('uiWhatItIsFor')} />
            <div class="composer-bar">
              <div class="cost" data-cost>
                <span class="basis" data-request-hint>{tr('uiMakesAnInvoiceAndQRHereSendIt')} {moneyWho()} {tr('uiCanPayItReceivingIsFree')}</span>
              </div>
              <button type="submit" class="primary soft money" disabled={disabled()} data-send>
                {label()}
              </button>
            </div>
            <Show when={created()}>
              {(inv) => (
                <div class="composer-bar" data-request-created>
                  <span class="basis">
                    {tr('uiInvoiceFor')} <AmountWithExact msat={inv().amount_msat} round="down" /> {tr('uiIsReadySendItTo')} {moneyWho()} {tr('uiAsAChatMessageItPaysLikeAny')}{' '}
                    <span data-request-final>{requestFinal(inv().expires_at_ms, props.now)}</span>
                  </span>
                  <button type="button" class="primary soft money" data-send-in-chat disabled={props.moneyBlocked || busy() || contactWaiting()} onClick={() => void sendInChat()}>
                    {tr('uiSendInChat')}{chatPrice()}
                  </button>
                </div>
              )}
            </Show>
          </div>
        </Match>
      </Switch>

      {/* Above the capsule: the terms read before Send, which is the Touch ID tap. Not where that press stops at the missing channel. */}
      <Show when={needsTouch() && !props.budgetStale && !noChannelStop()}>
        <TouchApproval peer={target()} name={moneyWho()} priceMsat={shown().msat} actions={props.actions} door={doorWanted() ? doorQuote() : null} />
      </Show>
      <div class="composer-main signal-bar" data-composer-bar>
        <div class="composer-emoji-wrap">
        <button
          ref={emojiBtn}
          type="button"
          class="attach soft icon-btn"
          hidden={emojiInMenu()}
          data-emoji={emojiInMenu() ? undefined : ''}
          aria-label={tr('uiEmoji')}
          aria-expanded={emojiOpen()}
          title={tr('uiEmoji')}
          disabled={mode() !== 'message'}
          onClick={() => setEmojiOpen((v) => !v)}
        >
          <svg class="composer-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" /><path d="M9 9.5v.01M15 9.5v.01" /></svg>
        </button>
      <Show when={emojiOpen()}>
        <EmojiPicker ref={(el) => { emojiPicker = el; }} recent={recentEmoji()} onPick={pickEmoji} onKeyDown={movePickerFocus} />
      </Show>
        </div>
        <textarea
          ref={(el) => { draftInput = el; }}
          // Back from the picker by keyboard, the caret goes after the last pick. A mouse or touch
          // press chooses its own place: it comes before focus, so it drops the pending caret first.
          onPointerDown={() => { pendingCaret = null; }}
          onFocus={(e) => placePendingCaret(e.currentTarget)}
          rows={1}
          placeholder={phone() ? tr('messagePlaceholder') : tr('uiMessage', props.name)}
          data-message-draft
          value={draft()}
          disabled={mode() !== 'message'}
          onInput={(e) => { setDraft(e.currentTarget.value); if (e.inputType !== 'insertFromPaste') setPasteNote(false); }}
          // A picture or file pasted here is not sent and the box shows nothing: say how it can be.
          // Text pastes as before. (A drop on the window is taken by the app, never by the page.)
          onPaste={(e) => setPasteNote(modes().includes('file') && pastesFile(e.clipboardData))}
          // A phone keyboard has no Shift+Return: Return is a new line there and only Send sends,
          // so a stray key never spends.
          enterkeyhint={isMobilePlatform() ? 'enter' : 'send'}
          onKeyDown={(e) => {
            // Signal-like on a computer: Enter sends, Shift+Enter is a new line.
            if (e.key === 'Enter' && !e.shiftKey && !composingKey(e) && !isMobilePlatform()) {
              e.preventDefault();
              // A first message to a card just read pays their entry fee: only the button sends it.
              if (!e.repeat && !pendingDoor()) void submit();
            }
          }}
          aria-label={tr('uiMessage', props.name)}
        />
        <Show when={!room()}>
          <button
            type="button"
            hidden={!micShown()}
            class="attach soft icon-btn voice-record"
            classList={{ recording: recording() !== null }}
            data-voice-record={recording() ? 'stop' : 'start'}
            aria-label={recording() ? tr('uiStopRecording') : tr('uiRecordAVoiceNote')}
            title={recording() ? tr('uiStopRecording') : tr('uiRecordAVoiceNoteUpTo', duration(VOICE_MAX_MS))}
            disabled={starting() || busy()}
            onClick={() => void (recording() ? stopRecording() : startVoice())}
          >
            {recording() ? `■ ${duration(recordedMs())}` : <svg class="composer-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></svg>}
          </button>
          <div class="composer-plus-wrap">
            <button
              ref={plusBtn}
              type="button"
              class="attach soft icon-btn"
              data-composer-plus
              aria-label={tr('uiMoreAttachPayRequest')}
              aria-haspopup="menu"
              aria-expanded={menuOpen()}
              title={tr('uiAttachPayOrRequest')}
              onClick={() => { if (emojiInMenu() && emojiOpen()) { setEmojiOpen(false); return; } setMenuOpen((v) => !v); }}
            >
              <Show when={phone()} fallback="+"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></Show>
            </button>
            <div ref={(el) => { plusMenu = el; }} class="composer-menu" data-composer-menu role="menu" hidden={!menuOpen()}>
              <For each={modes().filter((m) => m !== 'message')}>
                {(m) => (
                  <button
                    type="button"
                    role="menuitem"
                    class="composer-menu-item"
                    data-composer-mode={m}
                    data-attach={m === 'file' ? '' : undefined}
                    onClick={() => {
                      setMenuOpen(false);
                      // The file panel takes the bar's place, Stop included. Settle the
                      // recording first, as leaving the window does: the clip stays as the
                      // unsent preview unless a pick, Remove or Close comes before it lands.
                      // Not every chooser blurs the window, so this cannot be left to blur.
                      // The chooser still opens in this same press.
                      if (m === 'file') onLeave();
                      if (m === 'file') fileInput?.click();
                      // Reselecting the active mode is not an edit: it must not
                      // detach an in-flight send from the draft it will clear.
                      if (mode() === m) return;
                      composerRevision++; withdrawSelf();
                      setMode(m);
                      setNote(null);
                    }}
                  >
                    {{ message: tr('uiMessage315'), pay: tr('uiPay'), request: tr('uiRequest'), file: tr('uiAttach') }[m]}
                  </button>
                )}
              </For>
              <Show when={phone()}>
                <button type="button" role="menuitem" class="composer-menu-item" data-emoji disabled={mode() !== 'message'}
                  onClick={() => { setMenuOpen(false); setEmojiOpen(true); }}>{tr('uiEmoji')}</button>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={mode() === 'message'}>
          <button
            type="submit"
            class="primary soft send-btn money"
            classList={{ arrow: sendArrow() }}
            hidden={!sendShown()}
            disabled={disabled()}
            data-send
            aria-describedby={disabledReason() ? sendReasonId : undefined}
            onClick={(e) => { if (e.detail > 1) e.preventDefault(); }}
            title={sendTitle()}
            aria-label={sendTitle()}
          >
            <Show when={sendArrow()} fallback={sendTitle()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg></Show>
          </button>
        </Show>
      </div>
      <Show when={disabledReason()}>
        {/* An empty box needs no telling before anyone has tried anything: only a screen reader hears why Send is off. */}
        {/* Nor said twice: a reason the price line above already shows is for a screen reader only. */}
        {/* The header shows the price and status, and the approval prompt below says what waits: in a message
            the reason is for a screen reader. Only a phone that cannot spend or a box that cannot pay stays in sight. */}
        <p id={sendReasonId} class="hint" classList={{ 'sr-only': mode() === 'message' && !reasonInSight() }} data-send-disabled-reason>{disabledReason()}</p>
      </Show>
      <Show when={phone() && draft().trim() && !props.linkDown && ((headProblem() && !cardExpired()) || (headLoading() && spinStalled()))}>
        <button type="button" class="price-again" data-price-retry disabled={busy() || spinning()} onClick={refreshTap}>{tr('obTryAgain')}</button>
      </Show>
      <Show when={gateInSight()}>{(words) => <p class="hint" aria-hidden="true" data-send-gate-line>{words()}</p>}</Show>
      <div class="composer-meta">
      <Show when={mode() === 'message'}>
        <div class="send-price" classList={{ priced: !priceProblem() && (paidLine() !== null || messageShown().msat !== null) }}>
          {/* The rate is the header's chip: this line stays for a screen reader, and in sight only when it asks something of the owner. */}
          <span data-send-price aria-live="polite" classList={{ 'sr-only': !priceNeedsAction() }}>{priceLine()}</span>
          <Show when={firstContactCostLine() && firstContactCostLine() !== priceLine()}><span class="first-contact-cost sr-only" data-first-contact-cost>{firstContactCostLine()}</span></Show>
          {/* Money, one rule for every message: the header shows the price; a first contact, or a press that can cost more than
              that price plus the ordinary fee ceiling, shows the most it can cost here, before the press, whatever approves it. */}
          <Show when={phone() ? pressCost() : null}>{(cap) => <button type="button" class="press-cost" data-press-cost={cap()} aria-haspopup="dialog" onClick={() => setPriceOpen(true)}>{tr('pressCostsAtMost', fmtAmount(cap(), 'up'))}</button>}</Show>
          <Show when={priceOpen() && pressCost() !== null}>
            <FactsSheet title={tr('priceSheetTitle')} onClose={() => setPriceOpen(false)} facts={priceFacts()} note={priceNotes()} />
          </Show>
          <Show when={phone() ? null : pressMax()}>{(m) => <span class="first-message-max" data-press-max={m().msat} data-first-message-max={m().first ? m().msat : undefined}>{m().first ? tr('firstMessageAtMost', m().text) : tr('pressAtMost', m().text)}</span>}</Show>
          <Show when={refusedHere()}>
            {(r) => (
              <span class="door-try-again" data-door-try-again>
                {' '}{tr('doorRefusedTryAgainAsk')}{' '}
                <button type="button" class="link" data-door-try-again-button disabled={busy()}
                  onClick={() => setDoorPass(passFor(r().peer, r().total, props.actions.doorRefusal(r().peer)))}>{tr('doorTryAgainAtThisTotal')}</button>
              </span>
            )}
          </Show>
          {/* Reading the same link again gives the same expired card: the way on is a new card from them. The header's refresh reads any other price again. */}
          <Show when={priceProblem() && cardExpired()}>
            {' '}<button type="button" class="link" data-read-new-card disabled={busy()} onClick={() => props.actions.openDiscover()}>{tr('uiReadANewCard')}</button>
          </Show>
        </div>
      </Show>
      <Show when={!phone() && !props.headSlot}>{headMeta()}</Show>
      </div>
      <Show when={props.headSlot}>{(slot) => <Portal mount={slot()}>{headMeta()}</Portal>}</Show>

      <Show when={mode() === 'message' && readmitPrice()}>
        {(p) => (
          <>
            <p class="hint" data-readmission-quote>
              {moneyWho()} {tr('uiAsksForAdmissionAgain')} {sats(p().admission_msat, 'up')} {satUnit(p().admission_msat, 'up')}{tr('uiNothingWasPaidSendAgain')} {sats(p().total_msat, 'up')} {satUnit(p().total_msat, 'up')} {tr('uiInAll')}
            </p>
            <details class="quiet-detail" data-readmission-detail>
              <summary>{tr('uiDetails')}</summary>
              <p>{tr('uiTheSameMessageKeepsItsOperationSoIt')}</p>
            </details>
          </>
        )}
      </Show>
      <Show when={drafted()}>
        <p class="drafted" data-drafted>
          {tr('uiDraftedInTheAITrackCheckItAnd')} {mode() === 'request' ? tr('uiCreateTheInvoice') : tr('uiSendIt')} {tr('uiYourself')}
        </p>
      </Show>
      <Show when={blocked()}>
        <p class="err-note" data-room-blocked>{blocked()}</p>
      </Show>
      <Show when={pasteNote()}>
        <p class="hint" data-paste-not-yet role="status">{tr('composerPasteNotYet')}</p>
      </Show>
      <Show when={payingHere()}>
        {(p) => <p class="hint" data-composer-paying role="status">{stillPaying() ? tr('payStillPaying') : <>{tr('payPayingUpTo', fmtAmount(p().msat, 'up'))}{' '}<TestMoneyMark /></>}</p>}
      </Show>
      <Show when={noChannelSaid()}>
        <div class="err-note" role="status" data-message-no-channel>
          <p>{tr('messageNoChannel')}</p>
          <button type="button" class="link" data-message-no-channel-see onClick={() => props.actions.seeMissing?.()}>{tr('messageNoChannelSee')}</button>
        </div>
      </Show>
      <Show when={note() && note() !== MONEY_NOT_READY}>
        {/* Red only for what went wrong; the weekly budget just approved is good news, said in the calm text colour. */}
        <p classList={{ 'err-note': !noteCalm(), 'calm-note': noteCalm() }} data-composer-note data-note-calm={noteCalm() ? '' : undefined} role="status">{plainLine(note()!)}</p>
        <NodeText message={note()!} />
      </Show>
      {/* Written to by card: their box does not let them answer until they are listed, and no box can be
          told so by the first message yet (a signed admit-reply line waits on the owner). Said before the
          press, with the one way that works today. Not for someone this box invited. */}
      <Show when={mode() === 'message' && draft().trim() !== '' && !room() && doorWanted() && !readmit() && !invitePending(props.ownId, target()) && !notReachedSinceInvite(props.ownId, target()) && props.actions.openInviteFor ? target() : null}>
        {(peer) => <p class="hint" data-card-answer-needs-invite>
          {tr('cardAnswerNeedsInvite', moneyWho())}{' '}
          <button type="button" class={phone() ? 'phone-pill' : 'link'} data-card-make-invite onClick={() => props.actions.openInviteFor?.(peer())}>{tr('cardMakeInvite')}</button>
        </p>}
      </Show>
      <Show when={!room() && askInviteFor() === target() ? target() : null}>
        {(peer) => <div class="hint" data-reply-not-admitted role="status">
          <p>{tr('replyNotOpened', peerPlainName(peer()))}</p>
          <button type="button" class="quiet" data-reply-ask-invite onClick={() => {
            setAskInviteCopied(null);
            void copyPlainText(askInviteText()).then(() => setAskInviteCopied('ok'), () => setAskInviteCopied('fail'));
          }}>{tr('replyAskInviteCopy')}</button>
          <Show when={askInviteCopied()}>
            {(c) => <span class="hint" data-reply-ask-invite-copied>{c() === 'ok' ? tr('caCopied') : askInviteText()}</span>}
          </Show>
        </div>}
      </Show>
      {/* A reply the box wants paid as a first contact, on the plain path: said as a first-time cost. */}
      <Show when={readmit() && !viaBudget() && props.actions.firstContactSelfOffered?.() === true && props.actions.firstContactSelfLikely?.() === true ? (readmitPrice() ?? doorQuote()) : null}>
        {(q) => <p class="hint door-quote" data-reply-first={q().total_msat}>
          {tr('replyFirstTimeCost', fmtAmount(q().total_msat, 'up'), fmtAmount(q().admission_msat, 'up'), fmtAmount(q().message_msat, 'up'))} <TestMoneyMark />
        </p>}
      </Show>
      <Show when={weeklyHere() && props.actions.weeklyNeeded?.() ? weeklyCard(props.actions) : null}>
        {(w) => <div data-weekly-composer><WeeklyBudgetCard offer={w().offer} actions={w().actions} now={props.now}
          stays={<p class="hint" data-weekly-stays="draft">{tr('uiYourDraftIsKeptNothingIsSentUntil')}</p>} /></div>}
      </Show>
      <Show when={wordsHeld() && !wordsSaved(props.ownId)}>
        <WordsFirst nodeId={props.ownId} />
      </Show>
      <Show when={mode() === 'request' && lowered()}>
        {(sats) => <p class="hint" role="status" data-fund-cap-lowered>{tr('fundCapLowered', capNumber(sats()))}</p>}
      </Show>
      <Show when={props.noChannel ? starterWaitLine(props.ownId) : null}>
        {(w) => <p class="hint" role="status" data-starter-wait>{w().state ? `${w().line} ${w().state}` : w().line}</p>}
      </Show>
      <Show when={waitShown() && props.paidWaiting}>
        {(w) => (
          <PaidWaitingNote
            waiting={w()}
            waitingName={peerPlainName(w().peer)}
            here={props.track.kind === 'peer' && w().peer.toLowerCase() === target().toLowerCase()}
            hereName={moneyWho()}
            blocked={props.moneyBlocked || busy()}
            onDeliver={() => { const { peer, cardId, approveMsat } = w(); setWaitShown(false); void props.actions.retryDelivery({ kind: 'peer', id: peer }, cardId, approveMsat ?? undefined); }}
          />
        )}
      </Show>
      {/* A draft of only 1-3 emoji shows large like a reaction, but it is a paid message: say so. Its price is the header's,
          as for every message (no second figure here).
          On a phone that cannot spend, the reason is the one money line: no price for a send that cannot go. */}
      <Show when={mode() === 'message' && bigEmojiCount(draft()) > 0 && (shown().msat ?? 0) > 0 && !phoneGate()}>
        <p class="muted" data-emoji-price>{tr('emojiOnlyPrice')}</p>
      </Show>
      <Show when={ownerExpired()}>
        <button type="button" class="link" data-contact-requote onClick={() => {
          setDoor(null);
          setOwnerExpired(false);
          setNote(null);
          props.refreshPrice();
        }}>{tr('uiGetAFreshQuote')}</button>
      </Show>
      <Show when={breaker()}>
        {(reason) => <BreakerCard
          reason={reason()}
          now={props.now}
          offerReset={props.actions.breakerResetOffered?.() === true}
          request={() => props.actions.approvalRequest({ kind: 'breaker_reset', terms: {} })}
          status={props.actions.approvalStatus}
          // The card stays to say "reset, press Send again"; the next send (or chat) clears it.
          onReset={() => props.actions.refreshBudget?.()}
        />}
      </Show>
      <Show when={deviceWait() && !(props.actions.ownMacContactFirst?.() === true && !deviceWait()!.message) ? deviceWait() : null}>
        {(w) => <OwnerApprovalWait
          view={w().view}
          now={props.now}
          status={props.actions.approvalStatus}
          fallback={w().view.owner_action}
          where={props.actions.approveWhere?.() ?? null}
          after={tr('caSendsWhenApproved')}
          onStop={() => setDeviceWait(null)}
          onApproved={(v) => deviceApproved(w(), v)}
        />}
      </Show>
      {/* This Mac's own box, waiting on a file for "your other device": that device does not exist. */}
      <Show when={deviceWait() && props.actions.ownMacContactFirst?.() === true && !deviceWait()!.message}>
        <div class="approval" data-contact-approval="own-mac">
          <p data-own-mac-contact><strong>{tr('ownMacContactMessageFirst')}</strong></p>
          <button type="button" class="link" data-contact-cancel onClick={() => cancelOwner()}>{tr('uiCancel')}</button>
        </div>
      </Show>
      <Show when={ownerWait()?.recipient ? ownerWait() : null}>
        {/* Approved on the other device: the node's grant is checked, then the message goes at once. */}
        <div class="approval" data-contact-approval="device-approved">
          <p class="ok-note" role="status">{tr('uiApprovedOnYourOtherDeviceSendingAsSoon')} {ownerCountdown()} {tr('uiS')}</p>
          <button type="button" class="link" data-contact-cancel onClick={() => cancelOwner()}>{tr('uiCancel')}</button>
        </div>
      </Show>
      <Show when={ownerWait() && !ownerWait()!.recipient ? ownerWait() : null}>
        {(pending) => <TouchIdFirst actions={props.actions} stays={<p class="hint" data-touch-id-stays-text="first-contact">
            {tr('uiThisMessageSendsAutomaticallyOnceYourNodeS')}{' '}
            <button type="button" class="link" data-contact-cancel-visible onClick={() => cancelOwner()}>{tr('uiCancel')}</button> {tr('uiStopsIt')}
          </p>}><div class="approval" data-contact-approval="pending" data-contact-request={JSON.stringify(pending().approval.request)}>
          <Show when={props.actions.ownMacContactFirst?.()} fallback={<>
            <p><strong>{tr('uiApproveThisContactAtYourNode')}</strong> {tr('uiRunThisCommandOnceInTheOwnerS')}<HelpLink /></p>
            <p>{tr('uiTheCommandApprovesThisContactSBudgetAnd')}</p>
          </>}>
            <p data-own-mac-contact><strong>{tr('ownMacContactMessageFirst')}</strong></p>
          </Show>
          <Show when={pending().approval.approval_window_secs !== undefined}>
            <p role="status" data-contact-countdown>{tr('uiWaitingForRemoteApproval')} {Math.floor(ownerCountdown() / 60)}:{String(ownerCountdown() % 60).padStart(2, '0')} {tr('uiRemaining')}</p>
          </Show>
          <Show when={!props.actions.ownMacContactFirst?.()}><OperatorDetails>
            <textarea readonly aria-label={tr('uiOwnerApprovalCommand')} data-contact-owner-command data-command={pending().approval.owner_command} value={pending().approval.owner_command} />
            <button type="button" class="link" onClick={async () => { try { await navigator.clipboard.writeText(pending().approval.owner_command); } catch { setNote(tr('uiSelectAndCopyTheCommandAbove')); } }}>{tr('uiCopyCommand')}</button>
          </OperatorDetails></Show>
          <button type="button" class="link" data-contact-cancel onClick={() => cancelOwner()}>{tr('uiCancel')}</button>
          <p class="hint">{tr('uiCancelDoesNotRevokeAnApprovalAlreadyIssued')} {pending().approval.approval_window_secs !== undefined ? tr('caFive') : tr('caTwo')} {tr('uiMinutes')}</p>
        </div></TouchIdFirst>}
      </Show>
      <Show when={spends()}>
        <Show when={!props.budgetStale} fallback={<p class="spend-line" classList={{ 'sr-only': props.linkDown }} data-budget-stale>{tr('uiSpendGrantStaleCheckingYourNodeAutoPay')}</p>}>
          <Show
            when={viaBudget()}
            fallback={<SpendBar spend={props.spend} error={props.approvalError ?? props.spendError} now={props.now} actions={props.actions} hasPending={props.hasPending} pendingKey={props.pendingKey} foldWhenClear stays={mode() === 'message' ? (consent() ? tr('uiYourMessageWaitsInItsBubbleAndSends') : tr('uiYourDraftIsKeptNothingIsSentUntil')) : undefined} />}
          >
            <BudgetBar
              stand={stand()}
              budget={budget()!}
              spend={props.spend}
              name={moneyWho()}
              room={room()}
              target={target()}
              priceMsat={shown().msat}
              door={gatedFirst() ? null : doorQuote()}
              firstDefault={firstDefault()}
              error={props.budgetError ?? props.approvalError}
              now={props.now}
              actions={props.actions}
              hasPending={props.hasPending}
              pendingKey={props.pendingKey}
              waitingSend={consent() !== null}
            />
          </Show>
        </Show>
      </Show>
      <Show when={firstSpendOpen()}>
        <FirstSpendSheet
          onSetupApprovals={touchIdOffer(props.actions) ? () => { setFirstSpendOpen(false); props.actions.openNodeSettings?.(); } : undefined}
          presets={budget()?.presets ?? []}
          initialPreset={presetChosen()?.id ?? null}
          maxDailyMsat={budget()?.max_daily_msat ?? 0}
          grant={props.actions.localApproval?.() ? undefined : budget()?.node_grant ?? undefined}
          startsNow={props.actions.localApproval?.() === true || !!budget()?.node_grant}
          mayStartNow={props.actions.spendScoped?.() === true}
          lapse={props.spend?.state === 'expired' ? props.spend.lapse : null}
          dailyExpired={budget()?.autopay.state === 'expired'}
          onRetry={priceProblem() && priceProblem() !== tr('uiPriceLoading') && !busy() ? retryPrice : undefined}
          costLine={gatedFirst() ? null : mode() === 'file' && props.filePrice
            ? tr('firstSpendFileCost', fmtAmount(props.filePrice.principal_msat, 'up'), fmtAmount(props.filePrice.max_routing_fee_msat, 'up'), shownTotal(props.filePrice.total_msat, [props.filePrice.principal_msat, props.filePrice.max_routing_fee_msat]))
            : firstContactCostLine() ?? priceLine() ?? tr('uiPriceLoading')}
          blockedReason={disabledReason()}
          onPreset={id => { setPresetPick(id); saveSpendPreset(props.ownId, id); }}
          onCancel={() => setFirstSpendOpen(false)}
          onAllow={choice => {
            if (disabled() || !needsFirstSpend()) return;
            setFirstSpendOpen(false);
            void submit(undefined, null, choice);
          }}
        />
      </Show>
    </form>
  );
}

/**
 * The owner's spend window. One tap opens it for ten minutes; it can only
 * narrow what the node allows, never widen it.
 */
/** This Mac can approve with Touch ID but is not set up yet (registration exists for a remote node only). */
const touchIdOffer = (actions: Actions) => {
  const d = actions.device();
  return actions.remote?.() === true && !!d?.available && (d.state === 'none' || d.state === 'lapsed');
};


// How many Touch ID offers are on screen: the spend bar's own "not set up"
// pointer stays quiet while one is, so it is never said twice.
const [touchIdOffersShown, setTouchIdOffersShown] = createSignal(0);

/** The weekly budget card's offer and its actions, when the node takes one here (node #696); null keeps today's card. */
const weeklyCard = (actions: Actions): { offer: WeeklyOffer; actions: WeeklyActions } | null => {
  const offer = actions.weeklyOffer?.();
  const { weeklyAsk, weeklySelfApprove, weeklyOpen } = actions;
  return offer && weeklyAsk && weeklySelfApprove && weeklyOpen
    ? { offer, actions: { weeklyAsk, weeklySelfApprove, weeklyOpen, approvalStatus: actions.approvalStatus, weeklyPrompts: actions.weeklyPrompts } }
    : null;
};

/**
 * Where a send or first contact stalls on a command at the node, the in-app
 * path comes first when this Mac could approve with Touch ID but is not set
 * up: one button to its home (Settings → Node). Setting it up asks the
 * node's owner to approve this Mac once; after that one Touch ID tap approves
 * a contact here. The node command stays under "Other ways". `stays` is what
 * is true for THIS card about the draft (and its Cancel); it always stays in
 * view. What gets approved and its limits are unchanged.
 */
function TouchIdFirst(props: { actions: Actions; stays: JSX.Element; children: JSX.Element }) {
  const mobile = isMobilePlatform();
  const device = () => mobile ? (deviceWord() === 'phone' ? tr('phone') : deviceWord()) : tr('uiMac');
  const tap = () => mobile ? tr('caBiometric') : tr('uiAuthenticatorName');
  const Offer = () => {
    setTouchIdOffersShown((n) => n + 1);
    onCleanup(() => setTouchIdOffersShown((n) => n - 1));
    const lapsed = () => props.actions.device()?.state === 'lapsed';
    return (
      <div class="approval touch-id-first" data-touch-id-first>
        <p>
          <strong>{tr('uiApproveOnThis')} {device()} {tr('uiWith')} {mobile ? tr('biometrics') : tr('uiTouchID')}.</strong>{' '}
          {lapsed()
            ? tr('uiYourLastSetupRequestLapsedSetItUp', device())
            : tr('uiSetItUpOnceYourNodeSOwner', device())}{' '}
          {/* Only promised where the node says it does it; otherwise, said as it is today. */}
          {props.actions.ownerDeviceApproval?.()
            ? tr('uiAfterThatOneTapApprovesAContactHere', tap())
            : tr('uiYourNodeDoesNotYetAcceptApprovalsIn', mobile ? tr('uiBiometricApprovals') : tr('uiAuthenticatorApprovals'), tap())}
        </p>
        <div class="form-actions">
          <button type="button" class="primary soft" data-touch-id-setup onClick={() => props.actions.openNodeSettings?.()}>
            {tr('uiSetUp')} {mobile ? tr('uiBiometricApprovals') : tr('uiAuthenticatorApprovals')}
          </button>
        </div>
        <div data-touch-id-stays>{props.stays}</div>
        <details class="other-ways" data-other-ways>
          <summary>{tr('uiOtherWays')}</summary>
          {props.children}
        </details>
      </div>
    );
  };
  return <Show when={touchIdOffer(props.actions)} fallback={props.children}><Offer /></Show>;
}

/** What is true while a spend request waits, for whichever action raised it (the default holds for every consumer). */
const spendWaitDefault = () => tr('spendWaitDefault');

/**
 * The node's own approval, in plain words: the box needs one yes from the
 * person who set it up. The exact line stays closed under Details, for that
 * person only; nothing outside it names a command or a terminal.
 */
function NodeApprovalSteps(props: { command?: string | null }) {
  return <>
    <p class="hint" data-approval-who>{tr('caApprovalWho')}<HelpLink /></p>
    <Show when={props.command}>
      {(command) => <OperatorDetails>
        <ol class="approval-steps" data-approval-steps>
          <li>{tr('caApprovalStepOpen')}</li>
          <li>
            {tr('caApprovalStepPaste')}
            <code class="address" data-owner-action>{command()}</code>
            <CopyButton text={command()} label={tr('caApprovalCopy')} />
          </li>
          <li>{tr('caApprovalStepCode')}</li>
        </ol>
      </OperatorDetails>}
    </Show>
  </>;
}


/**
 * The last node request withdrawn because this Mac's own box cannot approve it: one cancel per
 * request across every bar of one control center (keyed by its own cancel action).
 */
type OwnMacWithdraw = { op: string; phase: 'withdrawing' | 'withdrawn' | 'failed'; expiresAtMs: number };
const ownMacWithdrawnBy = new WeakMap<object, ReturnType<typeof createSignal<OwnMacWithdraw | null>>>();
const ownMacWithdrawn = (key: object) => {
  let s = ownMacWithdrawnBy.get(key);
  if (!s) { s = createSignal<OwnMacWithdraw | null>(null); ownMacWithdrawnBy.set(key, s); }
  return s;
};

/**
 * The one card for a box on this Mac that cannot approve, used by every bar that can show an
 * approval wait (SpendBar, BudgetBar; the call panel and the wallet show SpendBar): the true reason,
 * one step, and the waiting request withdrawn. Nothing when the box can approve, or is elsewhere.
 */
function OwnMacCard(props: { spend: SpendView | null; actions: Actions }) {
  // On this Mac's own box that cannot approve: no request waits behind a card nobody can answer
  // here. Each node request is withdrawn once; the card says so and why.
  const ownOff = () => props.actions.ownMacOff?.() ?? null;
  // "Withdrawn" is said only once the box answered so, or once it no longer reports that request;
  // until then "withdrawing". A failed answer is tried once more; then the true line: the request
  // ends by itself at the time the box gave, and nothing is paid without the owner's yes.
  const withdraw = props.actions.withdrawSpend;
  const [withdrawn, setWithdrawn] = ownMacWithdrawn(withdraw ?? props.actions);
  const settle = (op: string, phase: OwnMacWithdraw['phase']) => {
    const w = untrack(withdrawn);
    // A late answer for an earlier request, or after the box already said, changes nothing.
    if (w?.op === op && w.phase !== 'withdrawn') setWithdrawn({ ...w, phase });
  };
  createEffect(() => {
    const p = props.spend?.pending;
    const w = untrack(withdrawn);
    // The box reports no such request any more: it is gone, which is what was asked.
    if (w && w.phase !== 'withdrawn' && props.spend && p?.op_id !== w.op) settle(w.op, 'withdrawn');
    if (!ownOff() || !p || !withdraw || w?.op === p.op_id) return;
    const op = p.op_id;
    setWithdrawn({ op, phase: 'withdrawing', expiresAtMs: p.expires_at_ms });
    void (async () => {
      const done = (await withdraw().catch(() => false)) || (await withdraw().catch(() => false));
      settle(op, done ? 'withdrawn' : 'failed');
    })();
  });
  const withdrawLine = (w: OwnMacWithdraw) => w.phase === 'withdrawn' ? tr('ownMacWithdrawn')
    : w.phase === 'withdrawing' ? tr('ownMacWithdrawing')
    : tr('ownMacNotWithdrawn', new Date(w.expiresAtMs).toLocaleTimeString(language() === 'da' ? 'da-DK' : 'en-GB', { hour: '2-digit', minute: '2-digit' }));
  return (
    <Show when={ownOff()}>
      {(why) => (
        <div class="approval" data-approval="own-mac-off" data-own-mac-off={why()}>
          {/* BitSov's own box could not start beside the one that runs, for a reason the host knows and a
              press can help with (another BitSov, its port): that line and its button. Only where nothing
              else is known does the card send the owner to restart the Mac. */}
          <Show when={why() === 'not_started_here' && startHelps(props.actions.boxEnd?.()) ? props.actions.boxEnd?.() : null} fallback={
            <p><strong>{tr(OWN_MAC_OFF_LINES[why()][0])}</strong> {tr(OWN_MAC_OFF_LINES[why()][1])}</p>}>
            {(end) => <>
              <p data-own-mac-box-end={end()}><strong>{tr(OWN_MAC_OFF_LINES[why()][0])}</strong> {boxEndLine(end())}</p>
              <BoxEndButton end={end()} onStart={() => props.actions.startBox?.() ?? Promise.resolve()} onQuit={() => props.actions.appQuit?.() ?? Promise.resolve()} />
            </>}
          </Show>
          <Show when={why() === 'key_gone'}><HelpDetailsCard /></Show>
          <Show when={withdrawn()}>{(w) => <p class="hint" role="status" data-own-mac-withdrawn={w().phase}>{withdrawLine(w())}</p>}</Show>
        </div>
      )}
    </Show>
  );
}

function SpendBar(props: { spend: SpendView | null; error: string | undefined; now: number; actions: Actions; hasPending?: boolean; pendingKey?: string; foldWhenClear?: boolean; stays?: string; requestBudgetMsat?: number }) {
  const line = () => spendLine(props.spend, props.now);
  const stays = () => line().open ? tr('spendWaitReplacement') : props.stays ?? spendWaitDefault();
  const minutes = (ms: number) => Math.max(1, Math.ceil((ms - props.now) / 60_000));
  // One Ask again at a time: a double click must not print two requests at the node.
  const [asking, setAsking] = createSignal(false);
  usePairingActivity(asking);
  const askAgain = async () => {
    if (props.actions.moneyBlocked() || asking()) return;
    setAsking(true);
    try {
      await props.actions.approve(props.requestBudgetMsat);
    } finally {
      setAsking(false);
    }
  };
  const ownOff = () => props.actions.ownMacOff?.() ?? null;
  return (
    <div class="spend" data-spend={props.spend?.state ?? 'unknown'}>
      <Show when={line().open}>
        <details class="quiet-detail passive-status" data-spend-status open={Boolean(props.spend?.pending)}>
          <summary aria-label={tr('uiSpendingStatus')} title={tr('uiSpendingStatus')}>ⓘ</summary>
          <p class="spend-line">
            <span class="dot ok" /> {line().text}.{' '}
            <button type="button" class="link" data-spend-lock onClick={() => void props.actions.lock()}>{tr('uiLockNow')}</button>
          </p>
          <details class="quiet-detail" data-spend-detail>
            <summary>{tr('uiDetails')}</summary>
            <p>
              {props.spend?.basis === 'app_lock'
                ? tr('uiThisNodeVersionDoesNotLimitAppTokens')
                : tr('uiYourNodeSOwnerGrantIsInEffect')}
            </p>
          </details>
        </details>
      </Show>
      <Switch>
        {/* This Mac's own box cannot approve: the card is the only thing said, whatever the state.
            No "waiting for you", no "one approval covers", no Ask again that the card would withdraw. */}
        <Match when={ownOff()}>
          <OwnMacCard spend={props.spend} actions={props.actions} />
        </Match>
        <Match when={(props.spend?.state === 'pending' || (props.spend?.state === 'open' && props.spend.pending?.owner_can_grant)) && props.spend.pending}>
          {(p) => (
            <Show when={weeklyCard(props.actions)} fallback={
            <TouchIdFirst actions={props.actions} stays={<p class="hint" data-touch-id-stays-text="spend">
              {stays()}{' '}
              <button type="button" class="link" data-spend-cancel-visible onClick={() => void props.actions.cancelSpend()}>{tr('uiCancelRequest')}</button>
            </p>}>
            <div class="approval" data-approval="pending">
              <p>
                <strong>{tr('uiConfirmAtYourNode')}</strong> {tr('uiYourNodeAsksItsOwnerToApproveThis')}
              </p>
              <NodeApprovalSteps command={p().owner_action} />
              <p class="hint">
                {tr('uiThisAppCannotApproveItForYouThe')} {minutes(p().expires_at_ms)} {tr('uiMinYourDraftIsKept')}{' '}
                <Show when={line().open}>{stays()}{' '}</Show>
                <button type="button" class="link" data-spend-cancel onClick={() => void props.actions.cancelSpend()}>
                  {tr('uiCancelRequest')}
                </button>
              </p>
            </div>
            </TouchIdFirst>}>
              {(w) => <WeeklyBudgetCard offer={w().offer} actions={w().actions} now={props.now}
                stays={<p class="hint" data-weekly-stays="spend">
                  {stays()}{' '}
                  <button type="button" class="link" data-spend-cancel-visible onClick={() => void props.actions.cancelSpend()}>{tr('uiCancelRequest')}</button>
                </p>}
                other={<NodeApprovalSteps command={p().owner_action} />} />}
            </Show>
          )}
        </Match>
        <Match when={(props.spend?.state === 'unavailable' || (props.spend?.state === 'open' && props.spend.pending?.owner_can_grant === false)) && props.spend.pending}>
          {(p) => (
            <div class="approval" data-approval="unavailable">
              <p>
                <strong>{tr(line().open ? 'spendReplacementUnavailable' : 'uiThisNodeCannotGrantSpendingToTheApp')}</strong>
              </p>
              <OperatorDetails>
                <p>{tr('uiReceivingStillWorksYourNodeSays')}</p>
                <code class="address" data-owner-action>{p().owner_action}</code>
              </OperatorDetails>
            </div>
          )}
        </Match>
        <Match when={props.spend?.state === 'expired' && props.spend.lapse}>
          {(lapse) => (
            <p class="spend-line" data-spend-lapse={lapse()}>
              <span class="dot" />{' '}
              {lapse() === 'lost'
                ? tr('uiYourNodeCanNoLongerApproveThatRequest')
                : tr('uiThatRequestLapsedBeforeItWasApproved')}{' '}
              <button type="button" class="link" data-spend-ask-again disabled={props.actions.moneyBlocked() || asking()} onClick={() => void askAgain()}>
                {tr('uiAskAgain')}
              </button>
            </p>
          )}
        </Match>
        <Match when={!line().open}>
          <p class="spend-line">
            <span class="dot" /> {line().text}.{' '}
            {/* The ten-minute approval only where a console can grant it: on the box's own Mac, or where
                the weekly budget is approved here, it leads nowhere, so the weekly budget's words. */}
            {props.actions.oneMac?.() === true || weeklyCard(props.actions) !== null
              ? <span data-spend-weekly>{tr('spendLineWeekly')}</span>
              : props.spend?.state === 'expired'
                ? tr('uiApproveAgainToKeepSending')
                : tr('uiSendingSpendsSatsFromYourNodeOneApproval')}
          </p>
        </Match>
      </Switch>
      {/* Not said twice: a pending request above already leads with the Touch ID offer. */}
      <Show when={!ownOff() && (props.actions.remote?.() || props.actions.device()?.state === 'off') && touchIdOffersShown() === 0}>
        <DeviceSetup device={props.actions.device()} now={props.now} actions={props.actions} />
      </Show>
      <Reconcile actions={props.actions} hasPending={props.hasPending || Boolean(props.spend?.pending)} pendingKey={props.pendingKey} foldWhenClear={props.foldWhenClear} />
      <Show when={props.error}>
        <p class="err-note">{props.error}</p>
      </Show>
    </div>
  );
}

/** What one Touch ID tap allows a contact by default (the host uses the same). */
export const ENVELOPE_BUDGET_MSAT = 200_000;
/** A read card's signed prices as a first-contact quote: entry fee + message + fee ceiling. */
export const cardQuote = (card: Doorstep): FirstContactQuote => {
  const fee = routingFee(card.admission_msat) + routingFee(card.message_msat);
  return {
    recipient: card.node_id,
    admission_msat: card.admission_msat,
    message_msat: card.message_msat,
    max_routing_fee_msat: fee,
    total_msat: card.admission_msat + card.message_msat + fee,
    expires_at: card.expires_at,
  };
};

export const envelopePerAct = (priceMsat: number | null) =>
  Math.min(Math.max(priceMsat ?? 10_000, 1_000), ENVELOPE_BUDGET_MSAT);

/**
 * Touch ID approvals: set up once (the owner approves this Mac at the node),
 * then one tap opens a contact's envelope. The console path stays for recovery.
 */
function DeviceSetup(props: { device: DeviceView | null; now: number; actions: Actions }) {
  // One home for Touch ID approvals (Settings → Node, and onboarding after
  // pairing); the spend bar only points there instead of repeating it.
  const mobile = isMobilePlatform();
  const what = () => (mobile ? tr('extraBiometricApprovals') : tr('extraTouchIDApprovals'));
  const note = () => {
    switch (props.device?.state) {
      case 'off': return tr('extraAreOff', what());
      case 'pending': return tr('extraAreWaitingForYourNodeSOwner', what());
      case 'none': case 'lapsed': return tr('extraAreNotSetUp', what());
      default: return null;
    }
  };
  return (
    <Show when={note()}>
      <p class="hint" data-device-settings-hint={props.device?.state}>
        {note()}{' '}
        <button type="button" class="link" data-device-settings-link onClick={() => props.actions.openNodeSettings?.()}>
          {tr('approvalSettingsDevices')}
        </button>
      </p>
    </Show>
  );
}

/**
 * One contact's envelope, approved with Touch ID: a slim line above the
 * composer. The terms and the contact's id show here before the tap, and the
 * system dialog repeats them. Send in the composer is the tap.
 */
export function TouchApproval(props: { peer: string; name: string; priceMsat: number | null; actions: Actions; door?: FirstContactQuote | null }) {
  const [expanded, setExpanded] = createSignal(false);
  const detailId = createUniqueId();
  const perAct = () => envelopePerAct(props.priceMsat);
  const mobile = isMobilePlatform();
  return (
    <div class="spend touch-line" data-touch-approval>
      <p class="spend-line">
        <span class="dot" />{' '}
        <span class="line-text">
          {/* The petname is local; Touch ID names the same key, never a name. */}
          <strong>
            {tr('uiApprove')} {props.name} {tr('extraNode')} <code data-touch-peer>{shortId(props.peer)}</code>{tr('extraWith')} {mobile ? tr('biometrics') : tr('uiTouchID')}.
          </strong> <TestMoneyMark /> {tr('uiUpTo105')} <span data-touch-budget>{fmtAmount(ENVELOPE_BUDGET_MSAT, 'up')}</span> {tr('extraInTotalFor24HoursAtMost')}{' '}
          <span data-touch-per-act>{fmtAmount(perAct(), 'up')}</span> {tr('extraPerMessage')}
        </span>
      </p>
      {/* A contact not yet admitted: the per-message amount signed is their whole door
          total, itemised here, and it stays that amount for later messages too. */}
      <Show when={props.door && props.door.total_msat === perAct() ? props.door : null}>
        {(q) => (
          <p class="hint" data-touch-door>
            {tr('touchDoorItemised', fmtAmount(q().admission_msat, 'up'), fmtAmount(q().message_msat, 'up'),
              fmtAmount(q().max_routing_fee_msat ?? 0, 'up'), fmtAmount(q().total_msat, 'up'))}{' '}
            {tr('touchDoorAfterwards', fmtAmount(q().total_msat, 'up'), props.name)}
          </p>
        )}
      </Show>
      {/* The dialog's own words, before the press: Touch ID then shows nothing new. */}
      {/* macOS only: the host words the Touch ID dialog; a phone's biometric prompt is its own. */}
      <Show when={!mobile}>
        <p class="hint" data-touch-sheet-text>{tr('touchSheetAsks', sendPromptReason(props.peer, ENVELOPE_BUDGET_MSAT, perAct()))}</p>
      </Show>
      <div class="quiet-detail" data-touch-detail>
        <button type="button" class="touch-detail-toggle" aria-expanded={expanded()} aria-controls={detailId}
          onClick={() => setExpanded(value => !value)}>
          <span aria-hidden="true">{expanded() ? '▾' : '▸'}</span> {tr('uiDetails')}
        </button>
        <p id={detailId} hidden={!expanded()}>
          {mobile ? tr('extraTheBiometricPrompt') : tr('uiAuthenticatorPrompt')} {tr('extraShowsTheSameAmountsForNode')} {shortId(props.peer)}{tr('extraYourNodeChecksEveryPaymentAgainstThemNothing')}
        </p>
      </div>
    </div>
  );
}

/** Read-only: match an unknown outcome to the node's own records. Never re-sends. */
function Reconcile(props: {
  actions: Actions; hasPending?: boolean; onChecked?: (text: string) => void; onGone?: (text: string) => void; stopId?: string | null;
  /**
   * Under the composer: once the check finds nothing pending, the link and its
   * answer fold away instead of staying stacked there. They come back as soon
   * as `pendingKey` (what `hasPending` stands on) or the pending record changes,
   * so an unknown result that is new always gets its check. Cards keep their own.
   */
  foldWhenClear?: boolean; pendingKey?: string;
}) {
  const [result, setResult] = createSignal<string | null>(null);
  // The `pendingKey` a "No pending spend" answer was given for; undefined when not folded.
  const [clearFor, setClearFor] = createSignal<string | null | undefined>(undefined);
  const folded = () => props.foldWhenClear === true && clearFor() !== undefined && clearFor() === (props.pendingKey ?? null);
  const [checking, setChecking] = createSignal(false);
  usePairingActivity(checking);
  // Paid, not delivered: the owner may stop retrying (it dispatches nothing).
  // The record the check showed: Stop retrying names it, never whatever is pending later.
  const [undelivered, setUndelivered] = createSignal<string | null>(null);
  const stopId = () => undelivered() ?? props.stopId ?? null;
  createEffect(on(props.actions.pendingRevision, () => {
    setUndelivered(null);
    setResult(null);
    setClearFor(undefined);
  }, { defer: true }));
  // A "nothing waiting" answer holds only for the `pendingKey` it was given for. Once that
  // changes (a settle, a new card, a new amount, even back to an old value), the answer
  // is dropped, not hidden, so it can neither reappear nor re-fold a later check.
  createEffect(on(() => props.pendingKey ?? null, (key) => {
    if (clearFor() !== undefined && clearFor() !== key) {
      setClearFor(undefined);
      setResult(null);
    }
  }, { defer: true }));
  const reconcile = async () => {
    if (checking()) return;
    setChecking(true);
    try {
      const revision = props.actions.pendingRevision();
      const asked = props.pendingKey ?? null;
      const outcome = await props.actions.reconcile();
      if (revision !== props.actions.pendingRevision()) return;
      const clear = outcome.ok && /^no pending spend\.?$/i.test(outcome.value.trim());
      // Answered for a key that has since changed: say nothing rather than "nothing waiting".
      if (clear && asked !== (props.pendingKey ?? null)) {
        setClearFor(undefined);
        setResult(null);
        props.onChecked?.(outcome.value);
        return;
      }
      setClearFor(clear ? asked : undefined);
      // "No pending spend" reads as a dead end beside an approval that is still waiting.
      setResult(outcome.ok ? (clear ? tr('caNoPaymentWaiting') : outcome.value) : outcome.error.message);
      setUndelivered(!outcome.ok && outcome.error.code === 'undelivered_pending' ? outcome.error.pending_id ?? null : null);
      if (outcome.ok) props.onChecked?.(outcome.value);
    } finally { setChecking(false); }
  };
  const stop = async () => {
    if (checking()) return;
    setChecking(true);
    try {
      const outcome = await props.actions.stopRetrying(null, stopId());
      setResult(outcome.ok ? outcome.value : outcome.error.message);
      setUndelivered(null);
      // Already gone: the host no longer holds that record.
      if (!outcome.ok && outcome.error.code === 'retry_unavailable') props.onGone?.(outcome.error.message);
    } finally { setChecking(false); }
  };
  return (
    <>
      <Show when={props.hasPending && !folded()}>
        <button type="button" class="link" data-spend-reconcile disabled={checking()} onClick={() => void reconcile()}>
          {tr('uiCheckPendingResult390')}
        </button>
      </Show>
      <Show when={stopId()}>
        <button type="button" class="link" data-stop-retrying disabled={checking()} onClick={() => void stop()}>
          {tr('uiStopRetrying')}
        </button>
      </Show>
      <Show when={result() && !folded()}><p class="hint" data-reconciliation>{result()}</p></Show>
    </>
  );
}

/** Whole hours left, never more than the approval window (the shell clock ticks every few seconds). */
const hoursLeft = (untilMs: number | null, nowMs: number, windowMs = 86_400_000) =>
  Math.min(Math.round(windowMs / 3_600_000), Math.max(1, Math.ceil(((untilMs ?? nowMs) - nowMs) / 3_600_000)));

/** A node grant's remaining life: minutes under an hour, else whole hours. */
const timeLeft = (untilMs: number, nowMs: number) => {
  const min = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  return min < 60 ? `${min} min` : tr('caHExtra625', Math.ceil(min / 60));
};



/**
 * Invisible payments (B2). Inside the owner's budget a message just goes: no
 * prompt, the price still shown, and the node still enforces each message's cap.
 * The bar says where the budget stands and is the only place that asks.
 */
function BudgetBar(props: {
  /** An Approve & send bubble waits on this approval. */
  waitingSend?: boolean;
  stand: BudgetStandT;
  budget: BudgetView;
  spend: SpendView | null;
  name: string;
  room: boolean;
  target: string;
  priceMsat: number | null;
  /** A stranger's signed quote, on a first paid message. */
  door: FirstContactQuote | null;
  /** The budget the first Send gives them (no picker); changed later in the Budget tab. */
  firstDefault: number | null;
  error: string | undefined;
  now: number;
  actions: Actions;
  hasPending?: boolean;
  pendingKey?: string;
}) {
  const who = () => (props.room ? tr('uiThisRoom') : props.name);
  return (
    <div class="spend budget" data-budget={props.stand.kind}>
      <Switch>
        <Match when={props.stand.kind === 'paused'}>
          <p class="spend-line" data-budget-paused>
            <span class="dot warn" /> <span class="line-text">{tr('uiPaymentsArePausedNewAppPaymentsAreBlocked')}</span>
          </p>
        </Match>
        <Match when={props.stand.kind === 'waiting' && props.actions.ownMacOff?.()}>
          <OwnMacCard spend={props.spend} actions={props.actions} />
        </Match>
        <Match when={props.stand.kind === 'waiting'}>
          <Show when={weeklyCard(props.actions)} fallback={
          <TouchIdFirst actions={props.actions} stays={<p class="hint" data-touch-id-stays-text="budget">
            {props.waitingSend
              ? tr('uiYourMessageWaitsInItsBubbleAndSends')
              : tr('uiYourDraftIsKeptNothingIsSentUntil')}
          </p>}>
          <div class="approval" data-approval="pending">
            <p>
              <strong>{tr('uiConfirmAtYourNode')}</strong> {tr('uiOneApprovalLetsMessagesPayForTheNext')}
            </p>
            <NodeApprovalSteps command={props.spend?.pending?.owner_action} />
            <p class="hint">{tr('uiThisAppCannotApproveItForYouYour')}</p>
          </div>
          </TouchIdFirst>}>
            {(w) => <WeeklyBudgetCard offer={w().offer} actions={w().actions} now={props.now}
              stays={<p class="hint" data-weekly-stays="budget">
                {props.waitingSend ? tr('uiYourMessageWaitsInItsBubbleAndSends') : tr('uiYourDraftIsKeptNothingIsSentUntil')}
              </p>}
              other={<NodeApprovalSteps command={props.spend?.pending?.owner_action} />} />}
          </Show>
        </Match>
        <Match when={props.stand.kind === 'first' && (props.stand as Extract<BudgetStandT, { kind: 'first' }>)}>
          {(st) => (
            <div class="approval budget-first" data-first-contact>
              <Show when={st().again ? props.door : null}>
                {(q) => (
                  <Show when={props.actions.firstContactSelfOffered?.() === true && props.actions.firstContactSelfLikely?.() === true} fallback={
                  <p class="door-quote" data-door-quote={q().total_msat} data-readmit>
                    {who()} {tr('uiReconnectedAndAsksToBeAdmittedAgain')} <strong>{fmtAmount(q().admission_msat, 'up')}</strong>{tr('uiThen')}{' '}
                    <strong>{fmtAmount(q().message_msat, 'up')}</strong> {tr('uiForThisMessage')} <strong>{shownTotal(q().total_msat, [q().admission_msat, q().message_msat, q().max_routing_fee_msat ?? 0])}</strong> {tr('uiInAllIncluding')} {feeCeiling(q().max_routing_fee_msat ?? 0)}{tr('uiNothingIsPaidUntilYouSend')}
                  </p>}>
                    {/* This device approves it on Send: a reply that costs their entry fee once, said as such. */}
                    <p class="door-quote" data-door-quote={q().total_msat} data-readmit data-reply-first>
                      {tr('replyFirstTimeCost', fmtAmount(q().total_msat, 'up'), fmtAmount(q().admission_msat, 'up'), fmtAmount(q().message_msat, 'up'))} <TestMoneyMark />
                    </p>
                  </Show>
                )}
              </Show>
              <Show when={st().again ? null : props.door}>
                {(q) => (<details class="quiet-detail" data-door-detail>
                  <summary>{tr('uiDetails')}</summary>
                  <p class="door-quote" data-door-quote={q().total_msat}>
                    {who()}{tr('uiSDoor')} <strong>{fmtAmount(q().admission_msat, 'up')}</strong> {tr('uiOnceToReachThemThen')}{' '}
                    <strong>{fmtAmount(q().message_msat, 'up')}</strong> {tr('uiAMessageThisFirstMessageCosts')}{' '}
                    <strong>{shownTotal(q().total_msat, [q().admission_msat, q().message_msat, q().max_routing_fee_msat ?? 0])}</strong> {tr('uiInAllIncluding')} {feeCeiling(q().max_routing_fee_msat ?? 0)}{tr('uiNothingIsPaidUntilYouSend')}
                  </p>
                  <p class="hint" data-door-explained="theirs">{petnameOf(props.target) ? tr('doorTheirsExplained', who()) : tr('doorTheirsExplainedNoName')}</p>
                </details>)}
              </Show>
              <Show when={st().again}>
                <p>
                  <strong>{tr('uiAdmit')} {who()} {tr('uiAgain')}</strong> {tr('uiAskedOnceAfterItYourNodePaysA')} {who()} {tr('uiFromTheirBudgetWithoutAskingUpTo')} <TestMoneyMark />
                </p>
              </Show>
              {/* No picker (owner decision): the first Send gives this budget; Change opens the Budget tab. */}
              <Show when={props.firstDefault}>
                {(msat) => (
                  <p class="hint" data-first-default={msat()}>
                    {tr('firstBudgetDefault', fmtAmount(msat(), 'up'), who())}{' · '}
                    {/* Only a contact with a budget row (admitted again) has one to change in the Budget tab yet. */}
                    <Show when={st().again && props.actions.openBudget} fallback={tr('firstBudgetChangeLater')}>
                      <button type="button" class="link" data-first-budget-change onClick={() => props.actions.openBudget?.()}>{tr('firstBudgetChange')}</button>
                    </Show>
                  </p>
                )}
              </Show>
            </div>
          )}
        </Match>
        <Match when={props.stand.kind === 'grant_limited'}>
          <p class="spend-line" data-node-grant-limit>{tr('uiYourNodeSSpendGrantCannotCoverThis')} {fmtAmount(props.budget.node_grant?.remaining_msat ?? 0, 'down')} {tr('uiLeftAndAllowsAtMost')} {fmtAmount((props.stand as Extract<BudgetStandT, { kind: 'grant_limited' }>).perPaymentMsat, 'down')} {tr('uiPerPaymentAskYourNodeSOwnerFor')}</p>
        </Match>
        <Match when={props.stand.kind === 'contact_used' && (props.stand as Extract<BudgetStandT, { kind: 'contact_used' }>)}>
          {(st) => (
            <div class="approval budget-used" data-budget-used="contact">
              <TestMoneyMark />
              <p>
                <strong>{tr('uiBudgetFor')} {who()} {tr('uiUsedUp')}</strong> {fmtAmount(st().spent, 'up')} {tr('uiOf')} {fmtAmount(st().limit, 'down')} {tr('uiInTheLast24HoursAndThisMessage')} {props.priceMsat === null ? '…' : fmtAmount(props.priceMsat, 'up')}.
                <Show when={budgetNote(props.budget.rows.find(r => r.target === props.target && r.room === props.room))}>{note => <> {note()}.</>}</Show>
                {' '}{tr('uiItFreesUpAsOlderPaymentsPass24')}
              </p>
              <Show
                when={st().raiseTo}
                fallback={
                  <p class="hint">
                    {tr('uiThisBudgetAlreadyEqualsYourAppAllIn')}{' '}
                    {/* Already the most this app allows: nothing to raise it to. */}
                    <Show when={props.budget.max_daily_msat > props.budget.ceiling_msat}><button type="button" class="link" data-budget-raise-total disabled={props.actions.moneyBlocked()} onClick={() => void props.actions.approveBudget(Math.min(props.budget.ceiling_msat * 2, props.budget.max_daily_msat), props.budget.preset)}>
                      {tr('uiRaiseTheAppAllInLimitTo')} {fmtAmount(Math.min(props.budget.ceiling_msat * 2, props.budget.max_daily_msat), 'up')}
                    </button></Show>
                  </p>
                }
              >
                {(to) => (
                  <button type="button" class="primary small money" data-budget-raise disabled={props.actions.moneyBlocked()} onClick={() => void props.actions.setBudget(props.target, props.room, to())}>
                    {tr('uiRaiseTo')} {fmtAmount(to(), 'up')} {tr('uiADay')}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Match>
        <Match when={props.stand.kind === 'first_short' && (props.stand as Extract<BudgetStandT, { kind: 'first_short' }>)}>
          {(st) => (
            <div class="approval budget-used" data-budget-used="first" data-first-short={st().needMsat}>
              {/* The two numbers by the field, before Send: this message's cost and the most its budget may be. */}
              <p>{st().again ? tr('firstShortContactLine', fmtAmount(st().needMsat, 'up'), fmtAmount(st().mostMsat, 'down'), who()) : tr('firstShortLine', fmtAmount(st().needMsat, 'up'), fmtAmount(st().mostMsat, 'down'))}</p>
              <Show when={st().raiseTo} fallback={
                <Show when={props.actions.openBudget}>
                  <button type="button" class="link" data-first-short-budget onClick={() => props.actions.openBudget?.()}>{tr('firstBudgetChange')}</button>
                </Show>
              }>
                {(to) => (
                  <button type="button" class="primary small money" data-budget-raise-total disabled={props.actions.moneyBlocked()} onClick={() => void props.actions.approveBudget(to(), props.budget.preset)}>
                    {tr('uiApprove')} {fmtAmount(to(), 'up')} {tr('uiInTotalForUpTo24Hours')}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Match>
        <Match when={props.stand.kind === 'total_used' && (props.stand as Extract<BudgetStandT, { kind: 'total_used' }>)}>
          {(st) => (
            <div class="approval budget-used" data-budget-used="total">
              <TestMoneyMark />
              <p>
                <strong>{tr('uiYourAppAllInLimitIsUsedUp')}</strong> {fmtAmount(st().spent, 'up')} {tr('uiOf')} {fmtAmount(st().ceiling, 'down')} {tr(st().raiseTo ? 'uiInTheLast24HoursRaisingItIs' : 'uiInTheLast24HoursFixed')} {budgetNote(props.budget)}
              </p>
              <Show when={st().raiseTo}>
                {(to) => (
                  <button type="button" class="primary small money" data-budget-raise-total disabled={props.actions.moneyBlocked()} onClick={() => void props.actions.approveBudget(to(), props.budget.preset)}>
                    {tr('uiApprove')} {fmtAmount(to(), 'up')} {tr('uiInTotalForUpTo24Hours')}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Match>
        <Match when={props.stand.kind === 'ok' && (props.stand as Extract<BudgetStandT, { kind: 'ok' }>)}>
          {(st) => (
            <div class="sr-only" data-budget-status>
              <p class="spend-line" data-budget-line>
                <span class="dot ok" />
                <span class="line-text">
                  {tr('uiPaysAutomatically')} {fmtAmount(st().spent, 'up')} {tr('uiOf')} {fmtAmount(st().limit, 'down')} {tr('uiTo')} {who()} {tr('uiIn24H')}
                  <Show when={budgetNote(props.budget.rows.find(r => r.target === props.target && r.room === props.room))}>{note => <> · {note()}</>}</Show>
                  {' '}{tr('uiApprovalEndsIn')}{' '}
                  {hoursLeft(props.budget.autopay.open_until_ms, props.now, props.budget.window_ms)} {tr('uiH')}{' '}
                  <button type="button" class="link" data-pause-all onClick={() => void props.actions.pauseAll()}>{tr('uiPauseAppPayments')}</button>
                </span>
              </p>
            </div>
          )}
        </Match>
      </Switch>
      <Reconcile actions={props.actions} hasPending={props.hasPending} pendingKey={props.pendingKey} foldWhenClear />
      <Show when={props.error}>
        <p class="err-note" data-budget-error role="alert">{props.error}</p>
      </Show>
    </div>
  );
}

/**
 * An owner grant whose message cap (at most 6 sats) is below its call limit:
 * both are shown. Null when they are equal, and for a relation grant, whose
 * envelopes bound each contact (its line is the plain one).
 */
function grantSplitCaps(g: NodeGrantSummary): { message: number; call: number } | null {
  if (g.envelopes) return null;
  const message = messagePerPaymentMax(g);
  const call = callPerPaymentMax(g) ?? g.per_call_max_msat;
  return message < call ? { message, call } : null;
}

/**
 * The running tally (context panel): what left in the last 24 hours against the
 * daily total, per contact and room, and the one-tap pause for everything.
 */
function BudgetPanel(props: {
  budget: BudgetView | null;
  error: string | undefined;
  now: number;
  nameOf: (id: string, room: boolean) => string;
  actions: Actions;
  /** Beside the pause button: what it stops, and what brings it back. */
  pauseLine?: boolean;
  /** One contact's limit to open with this figure in its field; taken once. */
  edit?: { target: string; msat: number } | null;
  onEditTaken?: () => void;
}) {
  const [editing, setEditing] = createSignal<string | null>(null);
  const [value, setValue, amountCleared] = createAmountDraft({ unit: () => 'sats', allowZero: true });
  const [note, setNote] = createSignal<string | null>(null);
  const pct = (spent: number, of: number) => `${Math.min(100, of > 0 ? (spent / of) * 100 : 0).toFixed(1)}%`;
  let list: HTMLDivElement | undefined;
  createEffect(() => {
    const to = props.edit;
    if (!to || !props.budget) return;
    untrack(() => { setEditing(`peer:${to.target}`); setValue(amountText(to.msat, 'sats')); setNote(null); props.onEditTaken?.(); });
    queueMicrotask(() => { const field = list?.querySelector<HTMLInputElement>('[data-budget-input]'); field?.scrollIntoView?.({ block: 'center' }); field?.focus(); });
  });
  const save = async (row: BudgetRow) => {
    if (ambiguousThousands(value(), 'sats')) return setNote(tr('amountUseSpaces'));
    const msat = value().trim() === '0' ? 0 : parseAmount(value(), 'sats');
    if (msat === null) return setNote(tr('budgetInvalidAmount'));
    const r = await props.actions.setBudget(row.target, row.room, msat);
    if (r.ok) {
      setEditing(null);
      setNote(null);
    } else setNote(r.error.message);
  };
  const directPaymentName = (target: string) => target === 'app:invoice-payments' ? tr('caInvoicePayments')
    : target === 'app:keysend-payments' ? tr('caKeysendPayments') : null;
  const status = (b: BudgetView) => {
    if (b.paused) return tr('caPausedNewAppPaymentsBlocked');
    if (b.waiting_for_owner) return tr('caWaitingForNodeApproval');
    if (b.autopay.state === 'open') return tr('caAutopayOpenHLeft', hoursLeft(b.autopay.open_until_ms, props.now, b.window_ms));
    if (b.autopay.state === 'expired') return tr('caDailyApprovalEnded');
    return tr('caNotApprovedThisSession');
  };
  const statusDetail = (b: BudgetView) => {
    if (b.paused) return tr('caInFlightPaymentsAndSpendingOutsideThisAppCan');
    if (b.waiting_for_owner) return tr('caConfirmThePendingApprovalAtYourNode');
    if (b.autopay.state === 'open') return tr('caMessagesAndFilesPayInsideThisAllInLimit');
    if (b.autopay.state === 'expired') return tr('caApproveAgainFromAnyConversation');
    return tr('caApproveAnAppAllInLimitFromAnyConversation');
  };
  return (
    <div class="panel" data-panel="budget" ref={list}>
      <h2>{tr('caAppPaymentBudget')}</h2>
      <Show when={props.actions.weeklyNeeded?.() ? weeklyCard(props.actions) : null}>
        {(w) => <div data-weekly-in-budget><WeeklyBudgetCard offer={w().offer} actions={w().actions} now={props.now} /></div>}
      </Show>
      {/* What the limit covers stays in view; only how the tally is counted folds (UX-RT 82). */}
      <div class="hint" data-budget-scope>
        <p data-budget-covers><strong>{tr('caAppAllInRolling24H')}</strong>{' '}{tr('caBudgetCovers')}</p>
        <details class="quiet-detail" data-budget-tally-how>
          <summary>{tr('caBudgetTallyHow')}</summary>
          <p>{tr('caBudgetTallyHowBody')}</p>
        </details>
      </div>
      <Show when={props.budget} fallback={<Show when={!props.error} fallback={<p class="err-note">{props.error}</p>}><DelayedSpinner label={tr('waitAllowance')} /></Show>}>
        {(b) => (
          <>
            <Show when={appRoomLeft(b(), props.now)}>
              {(r) => (
                <p class="left-today" data-left-today={(() => { const v = r(); return v.kind === 'left' ? String(v.leftMsat) : v.why; })()}>
                  {(() => {
                    const v = r();
                    if (v.kind === 'blocked') return tr(({ paused: 'appPaysNothingNow', ledger_full: 'appPaysNothingLedger', grant_ended: 'appPaysNothingGrant', breaker: 'appPaysNothingBreaker' } as const)[v.why]);
                    return tr(v.asks ? 'appCanStillPayAsks' : 'appCanStillPay', fmtAmount(v.leftMsat, 'down'), fmtAmount(v.ceilingMsat, 'down'));
                  })()}
                </p>
              )}
            </Show>
            <TestMoneyMark />
            <div class="tally" data-tally>
              <span class="label">{tr('caKnownPaidInTheLast24Hours')}</span>
              <span class="sats big" data-tally-total>
                {fmtAmount(b().spent_msat, 'up', true)} <span class="unit">/ {fmtAmount(b().ceiling_msat, 'down', true)}</span>
              </span>
              <span class="meter" aria-hidden="true"><span style={{ width: pct(b().spent_msat, b().ceiling_msat) }} /></span>
              <Show when={b().unsettled_msat > 0}>
                <span class="hint" data-unsettled>{fmtAmount(b().unsettled_msat, 'up')}{' '}{tr('caReservedAtSendCeilingsOutcomeNotKnownYet')}</span>
              </Show>
              <Show when={b().fee_unknown}>
                <span class="hint" data-fee-unknown>{budgetNote({ ...b(), unsettled_msat: 0, accounted_msat: (b().accounted_msat ?? b().spent_msat) - b().unsettled_msat })}</span>
              </Show>
              <Show when={b().node_grant}>
                {(g) => (
                  <span class="hint" data-node-grant>
                    {tr('caYourFiniteNodeGrantAllows')}{' '}{fmtAmount(g().remaining_msat, 'down')}{' '}{tr('uiOf')}{' '}{fmtAmount(g().budget_msat, 'down')}{' '}{tr('caMoreAtMost')}{' '}
                    <Show
                      when={grantSplitCaps(g())}
                      fallback={<>{fmtAmount(g().per_call_max_msat, 'down')}{' '}{tr('caPerPaymentFor')}</>}
                    >
                      {(caps) => <>{fmtAmount(caps().message, 'down')}{' '}{tr('caPerMessagePayment')}{' '}{fmtAmount(caps().call, 'down')}{' '}{tr('caPerCallPaymentFor')}</>}
                    </Show>
                    {' '}{timeLeft(g().expires_at_ms, props.now)}.
                  </span>
                )}
              </Show>
            </div>
            <p class="spend-line" classList={{ paused: b().paused }} data-autopay={b().paused ? 'paused' : b().autopay.state}>
              <span class={`dot ${b().paused ? 'warn' : b().autopay.state === 'open' ? 'ok' : ''}`} /> <span class="line-text">{status(b())}</span>
            </p>
            <details class="quiet-detail" data-budget-status-detail>
              <summary>{tr('uiDetails')}</summary>
              <p>{statusDetail(b())}</p>
            </details>
            <Show
              when={b().paused}
              fallback={
                <><button type="button" class="pause-all" data-pause-all onClick={() => void props.actions.pauseAll()}>
                  {tr('uiPauseAppPayments')}</button>
                <Show when={props.pauseLine}><p class="hint" data-pause-what>{tr('uiPauseWhatStops')}</p></Show></>
              }
            >
              <button type="button" class="primary money" data-resume disabled={props.actions.moneyBlocked()} onClick={() => void props.actions.resume()}>
                {tr('uiResumePayments')}</button>
            </Show>
            <h3>{tr('caByActionContactAndRoom')}</h3>
            <For each={b().rows} fallback={<p class="hint">{tr('caNoOneHasABudgetYetYourFirstPaid')}</p>}>
              {(row) => {
                const key = () => `${row.room ? 'room' : 'peer'}:${row.target}`;
                return (
                  <div class="budget-row" data-budget-row={row.target}>
                    <div class="row" style={{ 'justify-content': 'space-between', gap: 'var(--s-2)' }}>
                      <span class="who">{directPaymentName(row.target) ?? (row.room ? props.nameOf(row.target, row.room) : moneyName((id) => props.nameOf(id, false), row.target))}</span>
                      <span class="sats" data-row-tally>
                        {fmtAmount(row.spent_msat, 'up', true)}
                        <span class="unit">{row.limit_msat === null ? tr('caApprovedByHand') : `/ ${fmtAmount(row.limit_msat, 'down', true)}`}</span>
                      </span>
                    </div>
                    <Show when={budgetNote(row)}>{note => <span class="hint">{note()}</span>}</Show>
                    <Show when={row.limit_msat !== null}>
                      <span class="meter" aria-hidden="true"><span style={{ width: pct(row.spent_msat, row.limit_msat!) }} /></span>
                    </Show>
                    <Show when={!directPaymentName(row.target)}>
                      <Show
                        when={editing() === key()}
                        fallback={
                          <button type="button" class="link" data-budget-edit onClick={() => { setEditing(key()); setValue(amountText(row.limit_msat ?? 0, 'sats')); setNote(null); }}>
                            {tr(row.limit_msat === null ? 'budgetSet' : 'budgetChange')}
                          </button>
                        }
                      >
                        <form class="row" onSubmit={(e) => { e.preventDefault(); void save(row); }}>
                          <input inputmode="decimal" value={value()} onInput={(e) => setValue(e.currentTarget.value)} aria-label={tr('budgetDailySats', row.room ? props.nameOf(row.target, row.room) : moneyName((id) => props.nameOf(id, false), row.target))} data-budget-input />
                          <button type="submit" class="small" data-budget-save disabled={props.actions.moneyBlocked()}>{tr('budgetSave')}</button>
                          <button type="button" class="link" onClick={() => setEditing(null)}>{tr('uiCancel')}</button>
                          <span class="hint" data-budget-zero-hint>{tr('caBudgetZeroHint')}</span>
                        </form>
                      </Show>
                    </Show>
                  </div>
                );
              }}
            </For>
            <Show when={editing() && amountCleared()}><p class="hint" role="status" data-amount-cleared>{tr('amountDraftCleared')}</p></Show>
            <Show when={note() && note() !== MONEY_NOT_READY}><p class="err-note" role="alert">{note()}</p></Show>
            <Show when={props.error}><p class="err-note" role="alert">{props.error}</p></Show>
            {/* Must-see before deciding: never folded (UX-RT 82, D7). */}
            <div class="hint" data-budget-lead>
              <p data-budget-lead-line>{tr('caBudgetLeadLimit')}</p>
              <p data-budget-lead-line>{tr('caBudgetLeadReadmit')}</p>
              <p data-budget-lead-line>{tr('caBudgetLead24h')}</p>
              <p data-budget-lead-line>{tr('caBudgetLeadFiles')}</p>
              <Show when={b().autopay.basis === 'app_lock'}>
                <p data-budget-older-node>{tr('caBudgetOlderNode')}</p>
              </Show>
            </div>
            <details class="quiet-detail hint" data-budget-how>
              <summary>{tr('caBudgetHowItWorks')}</summary>
              <p>{tr('caBudgetHowItWorksBody')}</p>
            </details>
          </>
        )}
      </Show>
    </div>
  );
}

/** Product default hides bitsov://introduce; money-safety tests enable the still-shipped door/consent UI. */
let showLegacyIntroductionUi = false;
export function setShowLegacyIntroductionUi(enabled: boolean) {
  showLegacyIntroductionUi = enabled;
}

/** Product default hides legacy prototype rooms; current rooms use node-verified bindings. */
let showLegacyRoomsUi = false;
export function setShowLegacyRoomsUi(enabled: boolean) {
  showLegacyRoomsUi = enabled;
}

/** An invitation is no problem: it is taken to its own place. */
const PASTE_PROBLEM: Record<Exclude<AddRequestProblem, 'invite'>, CopyKey> = {
  none: 'meetPasteNone', incomplete: 'meetPasteIncomplete', own: 'meetPasteOwn', several: 'meetPasteSeveral',
};

type MeetJob = 'added' | 'paste' | 'add' | 'accept';
/** The page's one heading while a job is open. */
const JOB_TITLE: Record<MeetJob, CopyKey> = { added: 'meetInviteFriend', paste: 'meetHaveCode', add: 'meetAddTitle', accept: 'caAcceptAnInvite' };
/** How often a contact's computer is tried while the boxes have not met, and the gap that starts the count over. */
const REACH_LOOK_MS = 20_000;
const REACH_GAP_MS = 90_000;
/** The two ways in, by the same words as on the first screen and in the messages friends send. */
const MEET_JOBS: readonly { job: 'added' | 'paste'; words: CopyKey }[] = [
  { job: 'added', words: 'meetInviteFriend' }, { job: 'paste', words: 'meetHaveCode' },
];

function NewTrack(props: {
  /** Someone to invite, as their request text (from "Make an invitation" in a chat); taken once. */
  inviteFor?: string | null;
  onInviteForTaken?: () => void;
  /** The way in that was pressed on the first screen; taken once. */
  startJob?: 'added' | 'paste' | null;
  /** The older way, by a person's card. */
  onCards?: () => void;
  onStartJobTaken?: () => void;
  /** This box takes no signed invites from this app: the old way, whole. Not before that is known. */
  oldInvites?: boolean;
  /** The card that approves an amount for messages and calls, or null when nothing is to be approved. */
  budgetCard?: () => JSX.Element;
  /** Recovery words and beta cap for the starter-bitcoin ask, a deposit from the inviter. */
  fundGate?: FundingGate;
  nodeRooms: boolean;
  moneyBlocked: boolean;
  /** What the box is waiting for while `moneyBlocked`, said beside a switched-off button. */
  blockedWhy?: CopyKey | null;
  ownId: string;
  /** This key is connected right now: then being connected later is no sign an invite was taken. */
  connectedNow: (key: string) => boolean;
  /** The app reaches its box over the network: reopening the app does not restart the box. */
  remote: boolean;
  /**
   * Node #821: this Mac holds its own box's owner key and the box takes signed
   * invites from it. Each invite act is asked, shown as the box states it, and
   * approved with Touch ID on a second press; no spending window is involved.
   */
  ownInvites?: boolean;
  /** Node #821 takes invites only from the app on the box's own computer: a phone or a Mac over the link is refused. */
  invitesOnTheBoxOnly?: boolean;
  /** `connectedNow` is the box's current answer. */
  peersKnown: boolean;
  /** Everyone the box has now, by key. Null until its list is read. */
  contacts: () => ReadonlyMap<string, Peer> | null;
  /** The moment now, in the order the box was asked things (`askNow`). */
  askNow: () => number;
  /** An invite was accepted: read the contacts again. */
  onAccepted: () => void;
  /** Most this box can send in one payment now (msat), null when unknown; and whether the owner approved an amount for messages. */
  payNow: () => { funds: number | null; approved: boolean; firstContact?: (peer: string) => boolean; pay?: (peer: string, cost: number | null) => { approved: boolean; left: number | null } };
  /** Open the conversation with this person. */
  onWrite: (id: string) => void;
  source: Source;
  spend: SpendView | null;
  now: number;
  actions: Actions;
  spendError: string | undefined;
  onContext: () => void;
  /** Continue succeeded; follow only while the originating form is unchanged. */
  onIntroduced: (card: Introduction, follow: boolean) => void;
}) {
  let active = true;
  let formRevision = 0;
  onCleanup(() => { active = false; });
  const editForm = () => { formRevision += 1; };
  // Product hides bitsov://introduce (protocol audit): Profile cards live under
  // Browse. Sponsor starter-bitcoin stays reachable on this track. Tests may
  // flip showLegacyIntroductionUi to exercise the still-shipped door/consent UI.
  // K1: your own signed introduction. Without one (older node, no dialable
  // endpoint) the plain node id is shown as before.
  const [mine, setMine] = createSignal<Introduction | null>(null);
  const [mineErr, setMineErr] = createSignal<string | null>(null);
  const loadMine = () => {
    setMineErr(null);
    props.source.introductionMine().then(setMine, (e) => {
      setMine(null);
      setMineErr(asActionError(e).message);
    });
  };
  if (showLegacyIntroductionUi) loadMine();
  const nowSecs = () => Math.floor(props.now / 1000);
  const mineLive = () => {
    if (!showLegacyIntroductionUi) return null;
    const m = mine();
    return m && m.expires_at > nowSecs() ? m : null;
  };
  const qr = createMemo(() => {
    const text = mineLive()?.offer_link ?? mineLive()?.link ?? props.ownId;
    try {
      return text ? qrSvg(text) : null;
    } catch {
      return null;
    }
  });
  const minutesLeft = (until: number) => Math.max(1, Math.ceil((until - nowSecs()) / 60));

  // K1: a scanned or pasted introduction. Reading it is local; Continue asks
  // the node to dial, and the conversation's door card does the rest.
  const [pasted, setPasted] = createSignal('');
  const [card, setCard] = createSignal<Introduction | null>(null);
  const [cardErr, setCardErr] = createSignal<string | null>(null);
  const [opening, setOpening] = createSignal(false);
  // The canonical link includes the signed payload and signature. Keep the
  // displayed key/address with it so consent can never migrate to another card.
  const [localConsent, setLocalConsent] = createSignal<Pick<Introduction, 'node_id' | 'endpoint' | 'link'> | null>(null);
  const allowLocal = (c: Introduction) => {
    const consent = localConsent();
    return consent !== null && consent.node_id === c.node_id && consent.endpoint === c.endpoint && consent.link === c.link;
  };
  let readRevision = 0;
  const cardLive = () => {
    const c = card();
    return c && c.expires_at > nowSecs() ? c : null;
  };
  const readCard = () => {
    const revision = ++readRevision;
    setCard(null);
    setLocalConsent(null);
    setAsk(null);
    setArrived(null);
    setAskErr(null);
    setCardErr(null);
    const text = pasted();
    props.source.introductionRead(text).then(
      (c) => {
        if (!active) return;
        // Even a stale completion invalidates consent, but it must not replace
        // the current card (including an input edited away and then restored).
        setLocalConsent(null);
        if (revision === readRevision) setCard(c);
      },
      (e) => {
        if (!active) return;
        setLocalConsent(null);
        if (revision === readRevision) setCardErr(asActionError(e).message);
      },
    );
  };
  // K1 slice 2, sponsor side: starter bitcoin in your introduction, and the
  // review of a newcomer's request. Offer/review use the spend window; each
  // gift needs an independent owner command at the node.
  const [sponsor, setSponsor] = createSignal<SponsorStatus | null>(null);
  props.source.sponsorStatus().then(setSponsor, () => setSponsor(null));
  const [kitErr, setKitErr] = createSignal<string | null>(null);
  const [ownerRequired, setOwnerRequired] = createSignal(false);
  const ownerStep = async (step: () => Promise<void>, fail: (m: string) => void) => {
    fail('');
    if (props.moneyBlocked) return;
    if (!open()) {
      await props.actions.approve();
      return;
    }
    try {
      await step();
    } catch (e) {
      const err = asActionError(e);
      if (err.code === 'sponsor_owner_approval_required') setOwnerRequired(true);
      else {
        fail(err.message);
        if (needsApproval(err)) await props.actions.approve();
      }
    }
  };
  const includeStarter = () =>
    ownerStep(async () => {
      setMine(await props.source.sponsorOffer());
    }, setKitErr);
  const [request, setRequest] = createSignal('');
  const [cand, setCand] = createSignal<SponsorCandidate | null>(null);
  const [theirCode, setTheirCode] = createSignal('');
  const [gift, setGift] = createSignal<SponsorKit | null>(null);
  const [ownerWait, setOwnerWait] = createSignal<SponsorOwnerApproval | null>(null);
  const [candErr, setCandErr] = createSignal<string | null>(null);
  const [giving, setGiving] = createSignal(false);
  const [cancelling, setCancelling] = createSignal(false);
  const [cancelUnconfirmed, setCancelUnconfirmed] = createSignal(false);
  usePairingActivity(() => giving() || cancelling() || ownerWait() !== null || gift() !== null || cancelUnconfirmed());
  const giftPending = () => gift()?.state === 'paying' || gift()?.state === 'unknown';
  const requestLocked = () => props.moneyBlocked || giving() || !!ownerWait() || !!gift() || cancelUnconfirmed();
  let giftRevision = 0;
  let giftPoll: ReturnType<typeof setTimeout> | undefined;
  const stopGiftWait = () => {
    giftRevision += 1;
    clearTimeout(giftPoll);
    setOwnerWait(null);
    setOwnerRequired(false);
    setGiving(false);
  };
  onCleanup(() => { giftRevision += 1; clearTimeout(giftPoll); });
  const reviewRequest = () => {
    if (requestLocked()) return;
    stopGiftWait();
    const revision = giftRevision;
    setCand(null);
    setGift(null);
    setTheirCode('');
    return ownerStep(async () => {
      const c = await props.source.sponsorCandidate(request());
      if (active && revision === giftRevision) setCand(c);
    }, (message) => { if (active && revision === giftRevision) setCandErr(message); });
  };
  const pollGift = (c: SponsorCandidate, revision: number) => {
    const current = () => active && revision === giftRevision;
    const check = async () => {
      try {
        const status = await props.source.sponsorStatus();
        if (!current()) return;
        setSponsor(status);
        const kit = status.kits?.find((k) => k.intro_id === c.intro_id);
        if (kit) {
          if (kit.candidate?.newcomer !== c.newcomer || kit.candidate?.payment_hash !== c.payment_hash ||
              kit.candidate?.code !== c.code || kit.gift_msat !== c.gift_msat || kit.fee_msat !== c.fee_max_msat) {
            stopGiftWait();
            setCandErr(tr('caTheNodeStatusDiffersFromTheReviewedGiftReview'));
            return;
          }
          if (kit.state !== 'candidate' && kit.state !== 'offered') {
            setGift(kit);
            setOwnerWait(null);
            setOwnerRequired(false);
            if (kit.state !== 'paying' && kit.state !== 'unknown') return;
            await props.source.sponsorReconcile(c.intro_id);
            if (!current()) return;
          }
        }
      } catch (e) {
        if (!current()) return;
        const err = asActionError(e);
        if (err.code === 'sponsor_owner_approval_required') setOwnerRequired(true);
        else setCandErr(err.message);
      }
      if (current()) giftPoll = setTimeout(() => void check(), 3000);
    };
    void check();
  };
  const prepareGift = async () => {
    const c = cand();
    if (!c || requestLocked() || theirCode().length !== 6) return;
    const revision = ++giftRevision;
    const current = () => active && revision === giftRevision;
    setGiving(true);
    setCandErr(null);
    try {
      const approval = await props.source.sponsorOwnerApproval(c, theirCode());
      if (!current()) return;
      setOwnerWait(approval);
      setOwnerRequired(true);
      pollGift(c, revision);
    } catch (e) {
      if (!current()) return;
      const err = asActionError(e);
      if (err.code === 'sponsor_owner_approval_required') setOwnerRequired(true);
      else setCandErr(err.message);
    } finally {
      if (current()) setGiving(false);
    }
  };
  const cancelKit = async () => {
    const c = cand();
    if (!c || giving() || cancelling() || giftPending()) return;
    // Polling may invalidate its revision on a tuple mismatch while the
    // node still owes this candidate a cancellation response.
    const current = () => active && cand() === c;
    setCancelling(true);
    setCancelUnconfirmed(true);
    setCandErr(null);
    try {
      await props.source.sponsorCancel(c.intro_id);
      if (!current()) return;
      // Only the node's successful withdrawal releases the reviewed request.
      stopGiftWait();
      setCand(null);
      setGift(null);
      setTheirCode('');
      setCancelUnconfirmed(false);
    } catch (e) {
      if (!current()) return;
      setCandErr(asActionError(e).message);
      // A refusal or lost response may race with dispatch. Keep all visible
      // state and restart reads, including cancellation before owner-wait began.
      clearTimeout(giftPoll);
      pollGift(c, ++giftRevision);
    } finally {
      if (active) setCancelling(false);
    }
  };

  // K1 slice 2, newcomer side: ask for the offered starter bitcoin. Nothing
  // is sent: the request is shown to the inviter in person.
  const [ask, setAsk] = createSignal<FundingAsk | null>(null);
  const [arrived, setArrived] = createSignal<FundingStatus | null>(null);
  const [askErr, setAskErr] = createSignal<string | null>(null);
  const askQr = createMemo(() => {
    const a = ask();
    try {
      return a ? qrSvg(a.request) : null;
    } catch {
      return null;
    }
  });
  let poll: ReturnType<typeof setInterval> | undefined;
  onCleanup(() => poll && clearInterval(poll));
  const requestStarter = () => {
    const c = card();
    if (props.moneyBlocked || !c?.offer_link) return;
    setAskErr(null);
    props.source.sponsorRequest(c.offer_link).then(
      (a) => {
        setAsk(a);
        setArrived(null);
        if (poll) clearInterval(poll);
        const check = () =>
          props.source.sponsorRequestStatus(a.payment_hash).then((st) => {
            if (st.state === 'received') {
              setArrived(st);
              if (poll) clearInterval(poll);
            }
          }, () => undefined);
        poll = setInterval(check, 3000);
        void check();
      },
      (e) => setAskErr(asActionError(e).message),
    );
  };

  const continueCard = () => {
    const c = cardLive();
    if (!c || opening() || (c.reach === 'local' && !allowLocal(c))) return;
    const startedRevision = formRevision;
    const unchanged = () => active && formRevision === startedRevision;
    setOpening(true);
    setCardErr(null);
    props.source.introductionOpen(c.link, c.reach === 'local' && allowLocal(c)).then(
      (opened) => {
        const follow = unchanged();
        if (active) setOpening(false);
        if (follow) {
          setLocalConsent(null);
          setCard(null);
          setPasted('');
        }
        props.onIntroduced(opened, follow);
      },
      (e) => {
        if (active) setOpening(false);
        if (unchanged()) setCardErr(asActionError(e).message);
      },
    );
  };
  const open = () => spendLine(props.spend, props.now).open;
  // One job at a time: the choice first, then only what that job needs.
  const chooseId = createUniqueId();
  const [job, setJob] = createSignal<MeetJob | null>(null);
  const [moved, setMoved] = createSignal<CopyKey | null>(null);
  /** The old way, whole, on one page: a box that takes no signed invites (and the tests' own-card view). */
  // A memo: the box is read every few seconds, and the same answer again must not withdraw what stands here.
  const old = createMemo(() => showLegacyIntroductionUi || props.oldInvites === true);
  const shows = (which: MeetJob) => old() || job() === which;
  /** Not yet read which way this box takes: nothing is asked or approved on a guess. */
  const unsure = () => !props.ownInvites && !old();
  let page: HTMLDivElement | undefined;
  const focusIn = (selector: string) => queueMicrotask(() => { if (active) document.querySelector<HTMLElement>(selector)?.focus(); });
  /** Opens a job and puts the reader at its title; going back lands on the row that was chosen. */
  const go = (to: MeetJob | null, news: CopyKey | null = null) => {
    const from = job();
    setMoved(news);
    setJob(to);
    focusIn(to ? '[data-meet-title]' : `[data-meet-job="${from === null || from === 'added' ? 'added' : 'paste'}"]`);
  };
  /**
   * A request or an invitation belongs to one job, wherever it was pasted: the app reads which it is, so
   * nobody has to. True when it was taken there.
   */
  const route = (text: string): boolean => {
    if (old() || props.invitesOnTheBoxOnly) return false;
    const kind = pasteKind(text);
    if (kind === null) return false;
    const from = job();
    const to = kind === 'invite' ? 'accept' : 'add';
    // Said only where it may surprise: in the other kind's own place.
    const news = (from === 'add' || from === 'accept') && from !== to ? (kind === 'invite' ? 'meetMovedInvite' : 'meetMovedRequest') : null;
    setStopped(null);
    setWhole('');
    if (kind === 'invite') { setRequestText(''); setRedeemed(null); setToken(text); }
    else { setToken(''); setMade(null); setRequestText(text); }
    if (from !== to) go(to, news);
    return true;
  };
  // A text in the "code or link" field, or in the answer field, that is neither: said after they leave it.
  const [whole, setWhole] = createSignal('');
  const [wholeLeft, setWholeLeft] = createSignal(false);
  const PasteHere = (p: { words: CopyKey; ask: CopyKey }) => (
    <label class="meet-field">
      <span class="hint">{tr(p.ask)}</span>
      <textarea data-meet-paste rows={3} placeholder={tr(p.words)} aria-label={tr(p.words)} value={whole()}
        onInput={(e) => { setWholeLeft(false); if (!route(e.currentTarget.value)) setWhole(e.currentTarget.value); }} onBlur={() => setWholeLeft(true)} />
      <Show when={wholeLeft() && whole().trim()}><span class="err-note" role="alert" data-meet-paste-problem>{tr('meetPasteNothing')}</span></Show>
    </label>
  );
  /** What is not finished, or was just made, stays where the reader left it: it is opened again, not lost. */
  const begin = (way: 'added' | 'paste') => go(way === 'added' ? way : lost() ? (lost()!.which === 'create' ? 'add' : 'accept') : made() ? 'add' : 'paste');
  /**
   * Over the link the box takes no invitation: no page that needs one stays open there, whichever way led to
   * it, and also when the box says so only after the press. The reader is put at the line that says where.
   */
  const sendToBox = () => { setJob(null); setMoved(null); focusIn('[data-invite-on-box]'); };
  createEffect(on(() => props.invitesOnTheBoxOnly === true && !old() && job() !== null && job() !== 'added', (closed) => { if (closed) sendToBox(); }));
  // The way in was already pressed on the first screen.
  createEffect(() => {
    const way = props.startJob;
    if (!way) return;
    untrack(() => { props.onStartJobTaken?.(); if (!old()) begin(way); });
  });
  // What the other person sent: the whole message is pasted, and the app finds the id and the name in it.
  const [requestText, setRequestText] = createSignal('');
  const [pasteLeft, setPasteLeft] = createSignal(false);
  const asked = createMemo(() => readAddRequest(requestText(), props.ownId));
  const invitee = createMemo(() => { const r = asked(); return r.ok ? r.id : ''; });
  const claimed = () => { const r = asked(); return r.ok ? r.name : null; };
  const pasteProblem = (): string | null => {
    const r = asked();
    // Half-typed text is not called wrong before they leave the field.
    return r.ok || r.why === 'invite' || !requestText().trim() || (r.why === 'none' && !pasteLeft()) ? null : tr(PASTE_PROBLEM[r.why]);
  };
  // Sent here from a chat to invite that person: their request is filled in, and the owner goes on from there.
  createEffect(() => {
    const request = props.inviteFor;
    if (!request) return;
    untrack(() => {
      props.onInviteForTaken?.();
      if (props.invitesOnTheBoxOnly) { sendToBox(); return; }
      setMade(null); setOwnAsk(null); setStopped(null); setRequestText(request);
      go('add');
      if (old()) focusIn('[data-invitee-name]');
    });
  });
  // The name this person gives themselves, on the request and the invitation they send.
  const [ownNameTyped, setOwnNameTyped] = createSignal<string | null>(null);
  // This Mac's own user account knows the first name. It is shown, and can be changed, before it is in any message.
  const [accountName] = createResource(() => props.source.accountFirstName().catch(() => null));
  const ownName = () => ownNameTyped() ?? readOwnName(props.ownId) ?? ownNames()[0] ?? accountName() ?? '';
  const nameOwn = (name: string) => { setOwnNameTyped(name); setRequestCopied(null); setInviteCopied(null); rememberOwnName(props.ownId, name); };
  const [requestCopied, setRequestCopied] = createSignal<'ok' | 'fail' | null>(null);
  const [inviteCopied, setInviteCopied] = createSignal<'ok' | 'fail' | 'share' | null>(null);
  const [stopped, setStopped] = createSignal<'create' | 'redeem' | null>(null);
  const canShare = typeof navigator.share === 'function';
  const [ownIdCopied, setOwnIdCopied] = createSignal<'ok' | 'fail' | null>(null);
  const [addr, setAddr] = createSignal('');
  // What the person typed is theirs: a start address read later never replaces it.
  const [addrTyped, setAddrTyped] = createSignal(false);
  /** The person opened the field to write the address: the other way is put away until they close it. */
  const [addrSelf, setAddrSelf] = createSignal(false);
  // A refusal waits until they leave the field or press the button.
  const [addrChecked, setAddrChecked] = createSignal(false);
  const addrLineId = createUniqueId();
  // Why the person has to look at the address: the app has none, or one that only works at home. With a
  // good one of its own it stays under Details. Decided once, so a field never moves while it is typed in.
  const [addrWhy, setAddrWhy] = createSignal<CopyKey | null>(null);
  /** The app has looked for an address of its own. */
  const [addrRead, setAddrRead] = createSignal(false);
  const [addrOpen, setAddrOpen] = createSignal(false);
  const addrRefused = () => (addrChecked() && addr().trim() ? addressRefusal(addr()) : null);
  // A memo: the app's status is read every few seconds, and the same box again changes nothing here.
  const ownBox = createMemo(() => props.ownId);
  createEffect(on(ownBox, (box) => {
    if (addrTyped()) return;
    setAddr('');
    if (!box) return;
    const own = <T,>(read: Promise<T>) => read.catch(() => null);
    void Promise.all([own(props.source.introductionMine()), own(props.source.inviteAddressMine())]).then(([mineCard, mac]) => {
      if (!active || addrTyped() || untrack(() => props.ownId) !== box) return;
      cardAddr = mineCard?.endpoint ?? null;
      startWith(startAddress(cardAddr, mac));
      setAddrRead(true);
    });
  }));
  let cardAddr: string | null = null;
  const startWith = (own: string) => batch(() => {
    setAddr(own);
    setAddrWhy(own === '' ? 'meetAddressNeeded' : addressKind(own) === 'home' ? 'meetAddressHome' : null);
  });
  const [hours, setHours] = createSignal(72);
  const [made, setMade] = createSignal<{ link: string; until: number; id?: string; invitee?: string; name: string; /** The address only works on one shared private network. */ sharedNet: boolean; /** Made earlier, and read again from the box. */ again?: boolean } | null>(null);
  // An invite act the box stated and the owner has not yet approved. Any edit
  // or leaving the panel drops it; only the next press signs it.
  const [ownAsk, setOwnAsk] = createSignal<{ which: 'create' | 'redeem'; ask: InviteOwnAsk } | null>(null);
  const [cancelled, setCancelled] = createSignal(false);
  /** The name of whoever used the invite just before it was cancelled. */
  const [usedBy, setUsedBy] = createSignal<string | null>(null);
  const [token, setToken] = createSignal('');
  // An edit, or leaving the job, withdraws a stated act that was not yet approved, and makes any
  // answer still on its way old: it speaks of what stood here before.
  let askRevision = 0;
  // The address belongs to the invitation being made: the app's own one, read a little late, is no edit of an accept.
  const addrAsked = createMemo(() => (old() || job() === 'add' ? addr() : ''));
  createEffect(on([invitee, addrAsked, hours, token, job], () => { askRevision++; setOwnAsk(null); }, { defer: true }));
  /**
   * Asks the box to state an act, and gives its answer only while the form is unchanged and only
   * about the person asked for: an approval never shows another person than the one it signs.
   */
  const askOwn = async (request: InviteOwnRequest): Promise<InviteOwnAsk | null> => {
    const asked = askRevision;
    const ask = await props.source.inviteOwnAsk(request);
    if (!active || asked !== askRevision) return null;
    // Compared as the host reads an id (trimmed, lower case): spaces around a pasted id are not another person.
    if (request.kind === 'create' && ask.peer.trim().toLowerCase() !== request.invitee.trim().toLowerCase()) throw { code: 'invalid', message: tr('meetStatedOther') };
    return ask;
  };
  const [inviteeName, setInviteeName] = createSignal('');
  // Another person's request never keeps the name written for the one before.
  // And a name the owner wrote for this person stays, however often the request is read again.
  let namedFor = '';
  createEffect(on(invitee, (id) => {
    if (!id || (id === namedFor && inviteeName().trim())) return;
    // Whoever was named here last, also with something else pasted in between.
    const before = namedFor;
    namedFor = id;
    const said = claimed();
    // The owner's own word for them first, also the one an open invitation was made with.
    const known = petnameOf(id) ?? sentInviteName(props.ownId, id);
    if (known) setInviteeName(known);
    else if (said && !selfNameClash(id, said)) setInviteeName(said);
    else if (before) setInviteeName('');
  }));
  const invitation = createMemo(() => readInviteText(token()));
  const [inviterName, setInviterName] = createSignal('');
  let inviterNamedFor = '';
  /** The name a stated inviter gives themselves: only when the pasted text is about the very id the box states. */
  const inviterClaim = (id: string) => { const f = invitation().from; return f && f.id === id.toLowerCase() ? f.name : null; };
  const [redeemed, setRedeemed] = createSignal<{ inviter: string; addr: string; name: string; at: number } | null>(null);
  const [errs, setErrs] = createStore<{ create?: string; redeem?: string }>({});
  const [busy, setBusy] = createSignal(false);

  usePairingActivity(busy);
  /** Invites change the node: outside the window the button is the approval. */
  const run = async (which: 'create' | 'redeem', action: () => Promise<void>) => {
    setErrs(which, undefined);
    setStopped(null);
    setMoved(null);
    setBusy(true);
    try {
      if (props.ownInvites) await action();
      else if (!open()) await props.actions.approve();
      else await action();
    } catch (e) {
      const err = asActionError(e);
      // A lost answer is said once, by the panel that can find out.
      if (err.code !== 'invite_unknown' || !lost()) setErrs(which, err.message);
      if (!props.ownInvites && needsApproval(err)) await props.actions.approve();
    }
    setBusy(false);
  };
  /** Invites need no spending window on a Mac's own box: each act is its own approval. */
  const ready = () => props.ownInvites === true || open();
  const button = (what: string) =>
    open() ? what : props.spend?.state === 'pending' ? tr('uiWaitingForApproval') : tr('caApproveFirst');
  /** An invite button: money (Approve first) only where invites still need the window. */
  const inviteButton = (what: string) => (ready() ? what : button(what));
  /** Second press: Touch ID signs exactly the stated act, and the box carries it out. */
  const approveOwn = (which: 'create' | 'redeem') => {
    const pending = ownAsk();
    if (!pending || pending.which !== which) return;
    const a = pending.ask;
    // As they stood at the press: what is pasted while Touch ID is up is about someone else.
    const [invited, inviting, form] = [inviteeName(), inviterName(), askRevision];
    void run(which, async () => {
      // Contacts not read yet are not a yes: the next list decides, as for any invite.
      const before = props.contacts();
      const known = a.kind === 'invite_create' ? before?.has(a.peer.toLowerCase()) : true;
      // The box uses up the stated act when it is approved: whatever happens, the
      // next press asks anew. Nothing is asked or signed again by itself.
      let done;
      setLost(null);
      try { done = await props.source.inviteOwnApprove(a.op_id, a.approval_message, a.asked); }
      catch (e) {
        // The answer was lost: the act may have happened. Kept, to be settled by reading the box.
        if (asActionError(e).code === 'invite_unknown') setLost({ which, ask: a, invited, inviting, form, known, before });
        throw e;
      } finally { setOwnAsk(null); }
      applyDone(done, { ask: a, invited, inviting, form, known, before });
    });
  };
  /**
   * Another invitation stands on the page than the one an act was about (by its id where known,
   * else its person): what the act did is kept (records and names), but the page is left as it is.
   */
  const shownIsOther = (person: string, id?: string) => {
    const m = made();
    if (!m) return false;
    if (id !== undefined && m.id) return m.id !== id;
    return m.invitee?.toLowerCase() !== person.toLowerCase();
  };
  const applyDone = (done: InviteOwnDone, at: { ask: InviteOwnAsk; invited: string; inviting: string; form: number; known: boolean | undefined; before: ReadonlyMap<string, unknown> | null | undefined }) => {
    const { ask: a, invited, inviting, form, known, before } = at;
    // The one press said the code matches, for the very id the box stated: kept with that person.
    if (done.kind !== 'invite_cancel') markVerified(a.peer);
    {
      if (done.kind === 'invite_create') {
        rememberInvite(props.ownId, done.invitee, invited, done.expires_at_ms, { made: Date.now(), present: props.connectedNow(done.invitee), known });
        if (known === undefined) decideKnownLater(props.ownId, done.invitee, 'sent', props.askNow());
        // Kept with the open ones whatever the page shows now; shown only where no other invitation stands.
        setOpenInvites((list) => [{ invite_id: done.invite_id, invite_link: done.invite_link, invitee: done.invitee, addr: a.address, expires_at_ms: done.expires_at_ms },
          ...list.filter((i) => i.invite_id !== done.invite_id)]);
        if (shownIsOther(done.invitee)) return;
        setCancelled(false);
        setUsedBy(null);
        setInviteCopied(null);
        setMade({ link: done.invite_link, until: done.expires_at_ms, id: done.invite_id, invitee: done.invitee, name: invited.trim(), sharedNet: addressKind(a.address) === 'private' });
      } else if (done.kind === 'invite_accept') {
        const had = before?.has(done.inviter_pubkey.toLowerCase());
        if (had === undefined) decideKnownLater(props.ownId, done.inviter_pubkey, 'accepted', props.askNow());
        else rememberAccepted(props.ownId, done.inviter_pubkey, { known: had });
        // Named whatever the page shows now: the name typed for this invitation goes with its act.
        const name = nameInvitedContact(done.inviter_pubkey, inviting);
        props.onAccepted();
        // Shown where the accept field still holds this invitation (or nothing): never over another one.
        if (form !== askRevision && token().trim()) return;
        setRedeemed({ inviter: done.inviter_pubkey, addr: done.addr, name, at: Date.now() });
        if (form === askRevision) setToken('');
      } else if (done.kind === 'invite_used') {
        // Used just before the cancel: nothing was cancelled, and they are a contact now.
        // Named as when anyone joins through an invite: the name typed for it, kept with the invite.
        const sent = takeJoined(props.ownId, done.invitee);
        markReached(props.ownId, done.invitee);
        setOpenInvites((list) => list.filter((i) => i.invite_id !== done.invite_id));
        // The record taken above and the name go with the act, whatever the page shows now.
        const name = nameInvitedContact(done.invitee, sent?.name ?? invited);
        // Only what is drawn depends on the page: said where this invitation (or nothing) is shown.
        if (shownIsOther(done.invitee, done.invite_id)) return;
        // Nothing was cancelled, so no new invite is made in its place either.
        batch(() => { setMade(null); setRemaking(false); setCancelled(false); });
        setUsedBy(name);
      } else {
        // A proven cancel: the invite this device kept is gone too, so no later connection is
        // taken for a join through it, and nobody is waited for. By what was signed (its person
        // and end), never by what the page shows now.
        forgetInvite(props.ownId, a.peer, a.expiry_unix * 1000);
        setOpenInvites((list) => list.filter((i) => i.invite_id !== done.invite_id));
        // The page moved on to another invitation: it stays, and nothing is said or asked beside it.
        if (shownIsOther(a.peer, done.invite_id)) { if (!ownAsk()) setRemaking(false); return; }
        const again = remaking();
        // The line about an invitation used before its cancel is about another one: not said beside this.
        batch(() => { setMade(null); setRemaking(false); setCancelled(!again); setUsedBy(null); });
        // A new question about the same person, as after a paste; its approval is a press of its own.
        askedFor = again ? null : pasteRead();
        if (again) queueMicrotask(askOnce);
      }
    }
  };
  /** An approved act whose answer was lost, until reading the box settles it. */
  const [lost, setLost] = createSignal<{ which: 'create' | 'redeem'; ask: InviteOwnAsk; invited: string; inviting: string; form: number; known: boolean | undefined; before: ReadonlyMap<string, unknown> | null | undefined } | null>(null);
  /** Read what the box lists now: the act was done (shown as if answered), or it was not (said so). */
  const checkLost = () => {
    const l = lost();
    if (!l) return;
    void run(l.which, async () => {
      // The host settles only what it signed under this operation, with its own reading of the contacts.
      const signed = { peer: l.ask.peer, address: l.ask.address, expiry_unix: l.ask.expiry_unix, invite: '-' };
      let done;
      try { done = await props.source.inviteOwnSettle(l.ask.op_id, l.ask.asked, signed); }
      catch (e) {
        // The box proved it was not done: that is an answer, and the form is there again.
        // Not known (`invite_unknown`) keeps the check, and no second act is offered.
        if (asActionError(e).code === 'invite_not_done') setLost(null);
        throw e;
      }
      setLost(null);
      applyDone(done, { ask: l.ask, invited: l.invited, inviting: l.inviting, form: l.form, known: l.known, before: l.before });
    });
  };
  /** Cancelling the invite just made: asked and shown like creating it. */
  const askCancel = (again = false) => {
    setRemaking(again);
    const m = made();
    if (!m?.id) return;
    const id = m.id;
    void run('create', async () => {
      const ask = await askOwn({ kind: 'cancel', invite_id: id });
      if (ask) setOwnAsk({ which: 'create', ask });
    });
  };
  /** Asks the box to state the invitation. Nothing is made or approved: that is the next press. */
  const askCreate = () => run('create', async () => {
    const [id, form] = [invitee(), askRevision];
    const ask = await askOwn({ kind: 'create', invitee: id, addr: addr().trim(), hours: hours() }).catch(async (e: unknown) => {
      // The box takes one open invite for each person. That one can be sent again: never a wall.
      if (asActionError(e).code !== 'invite_pending') throw e;
      const open = (await loadOpen())?.find((i) => i.invitee === id.toLowerCase());
      if (!open) throw e;
      if (active && form === askRevision) showOpen(open);
      return null;
    });
    if (!ask) return;
    // With no name to go by the field stands open; else it is one line.
    setRenaming(!inviteeName());
    setOwnAsk({ which: 'create', ask });
  });
  /** Invites of this box that nobody has used yet. They are the box's, so they are here after a restart too. */
  const [openInvites, setOpenInvites] = createSignal<OpenInvite[]>([]);
  const loadOpen = async (): Promise<OpenInvite[] | null> => {
    const list = await props.source.invitesOpen().catch(() => null);
    if (list && active) setOpenInvites(list);
    return list;
  };
  createEffect(on(() => props.ownInvites === true && job() === null, (yes) => { if (yes) void loadOpen(); }));
  /** Someone the box has a session with has joined: their invite is only waiting to run out. */
  const waitingInvites = () => openInvites().filter((i) => i.expires_at_ms > props.now && props.contacts()?.get(i.invitee)?.session !== true);
  // The name typed for them (to edit), and the name shown for them (`petnameShownOf`).
  const openName = (i: OpenInvite) => petnameOf(i.invitee) ?? sentInviteName(props.ownId, i.invitee) ?? '';
  const openShown = (i: OpenInvite) => petnameShownOf(i.invitee) ?? sentInviteName(props.ownId, i.invitee) ?? '';
  const showOpen = (i: OpenInvite) => {
    batch(() => {
      setErrs('create', undefined); setCancelled(false); setUsedBy(null); setInviteCopied(null); setOwnAsk(null);
      setMade({ link: i.invite_link, until: i.expires_at_ms, id: i.invite_id, invitee: i.invitee, name: openShown(i), sharedNet: addressKind(i.addr) === 'private', again: true });
      // Kept as who the next question is about, should they want a new one.
      if (invitee() !== i.invitee) setRequestText(i.invitee);
    });
    if (openName(i)) setInviteeName(openName(i));
    if (job() !== 'add') go('add');
  };
  /** The old one is cancelled, with its own approval; then the app asks about the new one. */
  const [remaking, setRemaking] = createSignal(false);
  const remake = () => askCancel(true);
  const askRedeem = () => run('redeem', async () => {
    const ask = await askOwn({ kind: 'accept', invite: invitation().invite });
    if (!ask) return;
    const said = inviterClaim(ask.peer);
    // Asked again about the same person: what the owner wrote for them stays.
    if (inviterNamedFor !== ask.peer || !inviterName().trim()) setInviterName(petnameOf(ask.peer) ?? (said && !selfNameClash(ask.peer, said) ? said : ''));
    inviterNamedFor = ask.peer;
    setRenaming(!inviterName());
    setOwnAsk({ which: 'redeem', ask });
  });
  /**
   * There is nothing to choose between a readable paste and the box's own statement of it, so the app asks
   * by itself, once for each paste. An address the person must look at first is a choice, and waits for them.
   */
  const pasteRead = createMemo(() => (job() === 'add' && invitee() ? `add ${requestText()}`
    : job() === 'accept' && /^bitsov:\/\/invite\/./.test(invitation().invite) ? `accept ${token()}` : null));
  const canAsk = createMemo(() => props.ownInvites === true && !props.moneyBlocked && !busy()
    && (job() !== 'add' || (addrRead() && !addrWhy() && addressRefusal(addr()) === null)));
  let askedFor: string | null = null;
  const askOnce = () => {
    const what = pasteRead();
    // Forgotten when the paste goes. A refusal, a failure or Cancel never asks again: that is a press.
    if (what === null) { askedFor = null; return; }
    if (!active || !canAsk() || what === askedFor || ownAsk() || lost() || (job() === 'add' ? made() : redeemed())) return;
    askedFor = what;
    void (job() === 'add' ? askCreate() : askRedeem());
  };
  // After every other effect of the same paste: an edit's own effect withdraws what was asked before it.
  createEffect(on([pasteRead, canAsk], () => queueMicrotask(askOnce)));
  const who = (name: string) => name.trim() || tr('meetThem');
  /** "the other person" at the start of a sentence. */
  const starts = (line: string) => line.charAt(0).toLocaleUpperCase() + line.slice(1);
  // Two Macs that are not on one wifi find each other through Tailscale. Whether this Mac has it is seen, never
  // asked, and only while the meeting waits for it: an invitation with no address, or one for the same home; or
  // an accepted invitation whose address is on such a network. On the same wifi nothing here is needed.
  const addrWaits = createMemo(() => props.ownInvites === true && job() === 'add' && !!invitee() && addrWhy() !== null && !ownAsk() && !made() && !lost());
  const acceptWaits = createMemo(() => { const r = redeemed(); return !!r && !props.remote && addressKind(r.addr) === 'private' && !inviterConnected(); });
  const tailscale = createTailscaleWatch(props.source, () => addrWaits() || acceptWaits(), (state) => {
    // On: the box's address on it is there now, and the invitation goes on by itself. Never over what was typed.
    if (state !== 'on' || !addrWaits() || addrTyped()) return;
    const box = props.ownId;
    void props.source.inviteAddressMine().then((mac) => {
      if (!active || addrTyped() || !mac || !addrWaits() || props.ownId !== box) return;
      startWith(startAddress(cardAddr, mac));
    }, () => {});
  });
  // After a minute without them, on such a network: whether their computer answers at all. Tried again now and
  // then while it stands, so the words follow what is true.
  // With when it began and was last seen: the same answer again goes on, anything else starts over, and so does
  // a gap between two looks (the Mac slept).
  const [reached, setReached] = createSignal<{ is: ContactReach; since: number; seen: number } | null>(null);
  const reach = () => reached()?.is ?? null;
  const saw = (is: ContactReach | null) => setReached((last) => {
    const now = Date.now();
    return is === null ? null : { is, since: last?.is === is && now - last.seen < REACH_GAP_MS ? last.since : now, seen: now };
  });
  const reachWaits = createMemo(() => (acceptWaits() && tailscale.state() === 'on' && props.now - redeemed()!.at >= ACCEPT_WAIT_MS ? redeemed()!.inviter : null));
  createEffect(on(reachWaits, (peer) => {
    setReached(null);
    if (!peer) return;
    let current = true;
    const look = () => void props.source.contactReach(peer).then((r) => { if (current) saw(r); }, () => {});
    look();
    const timer = setInterval(look, REACH_LOOK_MS);
    onCleanup(() => { current = false; clearInterval(timer); });
  }));
  const tailscaleHelps = () => tailscale.state() === 'missing' || tailscale.state() === 'off';
  const Tailscale = () => <TailscaleHelp beside={addrWaits()} source={props.source} state={tailscale.state()} look={tailscale.look} />;
  /** What to do with their code, what the same code shows, and what it does not. */
  const Compare = (p: { id: string; name: string }) => (
    <>
      <p data-meet-compare>{tr('meetCompareAsk', who(p.name))}</p>
      <PersonCode id={p.id} />
      <p class="hint" data-meet-proves>{tr('meetCompareProves')}{' '}{tr('meetCompareNotWho')}</p>
    </>
  );
  /** A name someone gives themselves, said as a claim; or that it looks like someone already known. */
  const Claim = (p: { id: string; name: string | null; invite?: boolean }) => (
    <Show when={!petnameOf(p.id)} fallback={<p data-meet-known>{petnameShownOf(p.id)}</p>}><p class="hint" data-meet-claim>{p.name === null ? tr(p.invite ? 'meetNoClaimInvite' : 'meetNoClaim') : selfNameClash(p.id, p.name) ? tr('meetClaimClash', p.name) : tr('meetClaims', p.name)}</p></Show>
  );
  /** The codes differ: what was pasted is dropped, and nothing is approved. */
  /** Back to the fields of this job; what the box stated is dropped, nothing is approved. */
  const edit = (which: 'create' | 'redeem') => {
    setOwnAsk(null);
    if (which === 'create') setMade(null);
    focusIn(which === 'create' ? '[data-invitee-name]' : '[data-invite-token]');
  };
  /** What is already answered, on one line, once the box has stated the act or the invitation is made. */
  const Answered = (p: { which: 'create' | 'redeem'; line: string }) => (
    <p class="meet-answered" data-meet-answered>
      <span>{p.line}</span>{' '}
      <button type="button" class="link" data-meet-edit disabled={busy()} onClick={() => edit(p.which)}>{tr('meetChange')}</button>
    </p>
  );
  /** The name put in the message, on one line; a field only when there is none, or they press Change. */
  const [ownNaming, setOwnNaming] = createSignal(false);
  const OwnName = () => (
    <Show when={ownNaming() || !ownName().trim()} fallback={
      <p class="meet-answered"><span data-own-name-line>{tr('meetYouAreCalled', ownName())}</span>{' '}
        <button type="button" class="link" data-own-name-change onClick={() => { setOwnNaming(true); focusIn('[data-own-name]'); }}>{tr('meetChange')}</button></p>
    }>
      <label class="meet-field">
        <span class="hint">{tr('meetOwnName')}</span>
        <input data-own-name value={ownName()} maxLength={32} autocomplete="name"
          onFocus={() => setOwnNaming(true)} onInput={(e) => { setOwnNaming(true); nameOwn(e.currentTarget.value); }} />
      </label>
    </Show>
  );
  const IdQr = () => (
    <Show when={qr()}>
      <svg class="qr" viewBox={`0 0 ${qr()!.extent} ${qr()!.extent}`} shape-rendering="crispEdges" role="img" aria-label={tr('caYourNodeIdAsAQRCode')}>
        <rect width={qr()!.extent} height={qr()!.extent} fill="#ffffff" />
        <path d={qr()!.path} fill="#000000" />
      </svg>
    </Show>
  );
  const IdCopy = () => (
    <>
      <button type="button" class={old() ? 'primary' : 'link'} data-own-id-copy onClick={() => {
        setOwnIdCopied(null);
        void copyPlainText(props.ownId).then(() => setOwnIdCopied('ok'), () => setOwnIdCopied('fail'));
      }}>{tr('caCopyMyId')}</button>
      <Show when={ownIdCopied()}>
        {(c) => <span class="hint" role="status" data-own-id-copied>{c() === 'ok' ? tr('caCopied') : tr('caSelectTheIdAndCopyIt')}</span>}
      </Show>
    </>
  );
  /** Why a button here is switched off. */
  const Waits = () => <Show when={props.moneyBlocked && props.blockedWhy}>{(why) => <p class="hint" role="status" data-meet-waits>{tr(why())}</p>}</Show>;
  const AddressField = () => (
    <>
      <input data-addr placeholder={tr('caYourNodeSReachableAddressHostPort')} value={addr()} onInput={(e) => { setAddrTyped(e.currentTarget.value.trim() !== ''); setAddrChecked(false); setAddr(e.currentTarget.value); }} onBlur={() => setAddrChecked(true)} aria-label={tr('caYourNodeSAddress')} aria-invalid={addrRefused() ? 'true' : undefined} aria-describedby={addrLineId} />
      <Show when={addrRefused()} fallback={<Show when={addressNote(addr())}>{(line) => <p class="hint" id={addrLineId} data-addr-note>{line()}</p>}</Show>}>
        {(line) => <p class="err-note" id={addrLineId} role="alert" data-addr-refused>{line()}</p>}
      </Show>
    </>
  );
  const OnTheBox = () => <p class="hint" tabIndex={-1} data-invite-on-box>{tr('inviteOnTheBoxComputer')}</p>;
  const theirs = () => tr(old() ? 'oldTheirId' : 'meetAddPlaceholder');
  const daysLine = () => tr(hours() === 24 ? 'ca1Day' : hours() === 72 ? 'ca3Days' : 'ca7Days');
  const stating = (which: 'create' | 'redeem') => ownAsk()?.which === which && ownAsk()!.ask.kind !== 'invite_cancel';
  const losing = (which: 'create' | 'redeem') => lost()?.which === which;
  const [renaming, setRenaming] = createSignal(false);
  // Whether the approval brings a Touch ID sheet, by the host's own rule; not known means it does.
  const [prompts, setPrompts] = createSignal(true);
  createEffect(on(ownAsk, (ask) => {
    setPrompts(true);
    if (!ask || !props.source.approvalPrompts) return;
    let current = true;
    onCleanup(() => { current = false; });
    void props.source.approvalPrompts('invite').then((p) => { if (current) setPrompts(p); }, () => {});
  }));
  const differs = (which: 'create' | 'redeem') => {
    setOwnAsk(null);
    if (which === 'create') { setRequestText(''); setInviteeName(''); } else setToken('');
    setStopped(which);
  };
  /**
   * A lost answer: what we know, and one way to find out (reading only). It stands alone, with who it
   * is about: a new invitation is not offered before this one is known.
   */
  const LostCheck = (p: { which: 'create' | 'redeem' }) => (
    <Show when={lost()?.which === p.which ? lost() : null}>
      {(l) => (
        <div class="approval" data-invite-lost={l().ask.kind}>
          <p data-invite-lost-who>{who(l().ask.kind === 'invite_accept' ? l().inviting : l().invited)}</p>
          <p>{tr(l().ask.kind === 'invite_create' ? 'inviteUnknownCreate' : l().ask.kind === 'invite_accept' ? 'inviteUnknownAccept' : 'inviteUnknownCancel')}</p>
          <button type="button" class="primary" data-invite-check disabled={busy()} onClick={checkLost}>{tr('inviteCheckAgain')}</button>
        </div>
      )}
    </Show>
  );
  /**
   * The stated act, in the box's own signed fields. The code is worked out from the id
   * the box states, so comparing it and pressing once is the whole check.
   */
  const OwnConfirm = (p: { which: 'create' | 'redeem' }) => (
    <Show when={ownAsk()?.which === p.which ? ownAsk()!.ask : null}>
      {(a) => {
        const cancels = () => a().kind === 'invite_cancel';
        const taken = () => (!cancels() && name().trim() ? petnameClash(a().peer, name()) : null);
        const name = (): string => (cancels() ? made()?.name ?? '' : p.which === 'create' ? inviteeName() : inviterName());
        return (
        <div class="approval" data-invite-own-confirm={a().kind}>
          <Show when={!cancels()}>
            <Claim id={a().peer} name={p.which === 'create' ? claimed() : inviterClaim(a().peer)} invite={p.which === 'redeem'} />
            <Show when={renaming()} fallback={
              <p class="meet-answered"><span data-meet-saved-as>{tr('meetSavedAs', name())}</span>{' '}
                <button type="button" class="link" data-meet-rename onClick={() => { setRenaming(true); focusIn('[data-saved-name]'); }}>{tr('meetChange')}</button></p>
            }>
              <label class="meet-field">
                <span class="hint">{tr('meetSavedName')}</span>
                <input data-saved-name data-inviter-name={p.which === 'redeem' ? '' : undefined} value={name()} maxLength={60}
                  onInput={(e) => (p.which === 'create' ? setInviteeName : setInviterName)(e.currentTarget.value)} />
              </label>
            </Show>
            <Compare id={a().peer} name={name()} />
          </Show>
          <p data-invite-own-lines>
            {a().kind === 'invite_create'
              ? tr('inviteOwnCreateLines', who(name()), a().address, day(a().expiry_unix * 1000))
              : a().kind === 'invite_accept'
                ? tr('inviteOwnAcceptLines', a().address, day(a().expiry_unix * 1000))
                : tr('inviteOwnCancelLines', who(name()))}
          </p>
          {/* Whether it can be reached from outside is not known here, so nothing is promised. */}
          <Show when={a().kind === 'invite_create' && addressKind(a().address) === 'public'}><p class="hint" data-meet-public>{tr('meetPublicAddress')}</p></Show>
          <Show when={cancels() && remaking()}><p class="hint" data-meet-remake-next>{tr('meetRemakeNext')}</p></Show>
          {/* The sheet names the person by this code, for a cancel too. */}
          <Show when={cancels()}><PersonCode id={a().peer} /></Show>
          <Show when={taken()}>{(other) => <p class="err-note" role="note" data-meet-name-taken>{tr('contactNameTaken', other())}</p>}</Show>
          <Show when={cancels() || prompts()}><p class="hint">{tr('inviteOwnTouchNext')}</p></Show>
          <div class="meet-choices">
            <button type="button" class="primary" data-invite-own-approve disabled={busy() || !!taken() || (!cancels() && !name().trim())} onClick={() => approveOwn(p.which)}>
              {cancels() ? tr('inviteOwnCancel') : tr(prompts() ? 'meetApproveTouch' : 'meetApprove')}
            </button>
            <Show when={!cancels()}>
              <button type="button" class="quiet" data-meet-differs disabled={busy()} onClick={() => differs(p.which)}>{tr('meetCodeDiffers')}</button>
            </Show>
            <button type="button" class="quiet" data-invite-own-back disabled={busy()} onClick={() => { if (cancels()) { setRemaking(false); setOwnAsk(null); } else edit(p.which); }}>{tr('cancel')}</button>
          </div>
          <details data-invite-own-full>
            <summary>{tr('uiDetails')}</summary>
            <code class="address" data-invite-own-peer>{a().peer}</code>
          </details>
        </div>
        );
      }}
    </Show>
  );
  const Stopped = (p: { which: 'create' | 'redeem' }) => (
    <Show when={stopped() === p.which}><p class="err-note" role="status" data-meet-stopped>{tr('meetStopped')}</p></Show>
  );
  const waiting = () => props.spend?.state === 'pending' || props.spend?.state === 'unavailable';
  const inviterConnected = () => { const r = redeemed(); return !!r && props.peersKnown && props.connectedNow(r.inviter); };
  // Their price, read once the secure session is up (a read: it pays and sends nothing), every 10 s while it is up.
  // The plain price, and for a first contact their door quote: the figure is Send's (`meetMessageCost`).
  const [meetPrice, setMeetPrice] = createSignal<number | null>(null);
  // Their door quote as last read: null until the first answer; a failed read or no quote keeps its reason.
  const [meetDoor, setMeetDoor] = createSignal<{ quote: FirstContactQuote | null; error?: unknown } | null>(null);
  const meetDoorWanted = (peer: string) => props.payNow().firstContact?.(peer) ?? false;
  const meetCost = (): number | null => {
    const r = redeemed();
    if (!r) return null;
    return meetMessageCost({ doorWanted: meetDoorWanted(r.inviter), doorQuote: meetDoor()?.quote ?? null, plainMsat: meetPrice(), nowMs: props.now });
  };
  /** Why there is no figure, in Send's words, once their box answered without one (`doorQuoteProblem`). */
  const meetPriceProblem = (peer: string): string | null => {
    const d = meetDoor();
    return d && meetDoorWanted(peer) ? doorQuoteProblem(d, peerPlainName(peer), props.actions.reach?.(peer)) : null;
  };
  const redeemedPeer = createMemo(() => { const r = redeemed(); return r ? props.contacts()?.get(r.inviter.toLowerCase()) : undefined; });
  const sessionUp = createMemo(() => (inviterConnected() && redeemedPeer()?.session === true ? redeemed()!.inviter : null));
  createEffect(on(sessionUp, (id) => {
    setMeetPrice(null);
    setMeetDoor(null);
    if (!id) return;
    let live = true;
    // Asked again while the page is open: a stale price is no price (`quoteCost`), and a price can change.
    // A first contact's door quote too, while none is held or the one held is near its end (their box answers
    // one such request per 10 s; asking approves and pays nothing): one read at a time, and a failed read
    // never replaces a quote still valid (`doorQuoteReader`).
    const door = doorQuoteReader((peer) => props.actions.doorQuote(peer), () => untrack(meetDoor),
      (d) => { if (live) setMeetDoor(d); }, () => Date.now());
    const read = () => {
      void props.source.priceQuote(id).then((q) => { if (live) setMeetPrice(quoteCost(q)); }, () => {});
      if (untrack(() => meetDoorWanted(id))) door(id);
    };
    const timer = setInterval(read, 10_000);
    onCleanup(() => { live = false; clearInterval(timer); });
    read();
  }));
  /** What is true after an accept (`meetState`). */
  const acceptState = (r: NonNullable<ReturnType<typeof redeemed>>) => meetState({
    // Until it is known whether the box had them before, nothing is claimed about reaching them.
    known: props.peersKnown && !knownUndecided(props.ownId, r.inviter),
    usable: usableAddress(r.addr),
    net: addressKind(r.addr),
    tailscale: tailscale.state(),
    reach: reach(),
    answering: reached() ? reached()!.seen - reached()!.since : 0,
    onThisMac: !props.remote && isMacOS(),
    connected: props.connectedNow(r.inviter),
    // A connection, a message or an admission shows the box reached them, also one that came and
    // went between two reads of the contacts.
    reached: !notReachedSinceInvite(props.ownId, r.inviter),
    waited: props.now - r.at,
    session: redeemedPeer()?.session === true,
    cost: meetCost(),
    priceProblem: meetPriceProblem(r.inviter),
    // Approved and what is left come from the way Send would pay (`gatedPay`); without it, the plain yes.
    ...(({ pay, ...rest }) => (pay ? { ...rest, ...pay(r.inviter, meetCost()) } : rest))(props.payNow()),
    keepsDialing: props.ownInvites === true,
    remote: props.remote,
    starter: starterWaitLine(props.ownId),
  }, r.name);
  /** The old way sends the bare link; the words name buttons this box's app does not show. */
  const inviteMessage = (link: string) => (old() ? link : inviteText(link, props.ownId, ownName()));
  const copyInvite = (link: string) => {
    setInviteCopied(null);
    void copyPlainText(inviteMessage(link)).then(() => setInviteCopied('ok'), () => setInviteCopied('fail'));
  };
  const shareInvite = (link: string) => {
    setInviteCopied(null);
    navigator.share({ text: inviteMessage(link) }).catch((e: unknown) => {
      // Closing the sheet is a choice, not a failure.
      if ((e as { name?: string } | null)?.name !== 'AbortError') setInviteCopied('share');
    });
  };

  return (
    <>
      <TrackHead title={tr(old() || job() === null ? 'caStartSomething' : JOB_TITLE[job()!])} step={!old() && job() !== null} onContext={props.onContext} />
      {/* The signed way needs no spending window: its approvals are said where they are made. */}
      <Show when={old() || props.invitesOnTheBoxOnly}><SpendBar spend={props.spend} error={props.spendError} now={props.now} actions={props.actions} /></Show>
      <div class="stream" ref={page} data-meet-page={old() ? 'old' : job() ?? 'choose'} onPaste={(e) => {
        const text = e.clipboardData?.getData('text/plain') ?? '';
        if (route(text)) e.preventDefault();
      }}>
        <Show when={props.oldInvites && !showLegacyIntroductionUi}><p class="hint" data-old-box>{tr('meetOldBox')}</p></Show>
        <Show when={!old()}>
          <Show when={job()} fallback={
            <nav class="meet-choice" data-new-track data-meet-choice aria-labelledby={chooseId}>
              <h2 id={chooseId}>{tr('meetChoose')}</h2>
              <ul>
                <For each={props.invitesOnTheBoxOnly ? MEET_JOBS.slice(0, 1) : MEET_JOBS}>
                  {(row) => <li><button type="button" class="meet-row" data-meet-job={row.job} onClick={() => begin(row.job)}>{tr(row.words)}</button></li>}
                </For>
              </ul>
              <Show when={props.invitesOnTheBoxOnly}><OnTheBox /></Show>
              <Show when={props.ownInvites && waitingInvites().length > 0}>
                <h3>{tr('meetOpenTitle')}</h3>
                <ul data-meet-open-list>
                  <For each={waitingInvites()}>
                    {(i) => (
                      <li class="meet-open" data-meet-open={i.invite_id}>
                        <span>{openShown(i) || personCode(i.invitee)}{' · '}{tr('meetOpenUntil', day(i.expires_at_ms))}</span>{' '}
                        <button type="button" class="soft" data-meet-open-show onClick={() => showOpen(i)}>{tr('meetOpenShow')}</button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </nav>
          }>
            <div class="meet-back">
              <button type="button" class="link" data-meet-back onClick={() => go(null)}>{tr('meetBack')}</button>
              <Show when={moved()}>{(k) => <p class="hint" role="status" data-meet-moved>{tr(k())}</p>}</Show>
            </div>
          </Show>
        </Show>
        <Show when={shows('added')}>
        <Show
          when={mineLive()}
          fallback={
            <div class="empty-track" data-new-track>
              <Show when={old()} fallback={<>
              <p class="hint" data-own-id-send-to>{tr('meetGetAddedHint')}</p>
              <OwnName />
              <button type="button" class="primary" data-own-request-copy disabled={!props.ownId} onClick={() => {
                setRequestCopied(null);
                void copyPlainText(addRequest(props.ownId, ownName())).then(() => setRequestCopied('ok'), () => setRequestCopied('fail'));
              }}>{tr('meetCopyRequest')}</button>
              <Show when={requestCopied()}>
                {(c) => <p class="hint" role="status" data-own-request-copied>{tr(c() === 'ok' ? 'meetRequestCopied' : 'meetRequestCopyFailed')}</p>}
              </Show>
              <Show when={props.ownId}>
                <p class="hint">{tr('meetOwnCode')}</p>
                <PersonCode id={props.ownId} own />
                <p class="hint">{tr('meetOwnCodeHint')}</p>
              </Show>
              {/* The answer comes back here, so nobody has to find another place for it. */}
              <Show when={!props.invitesOnTheBoxOnly} fallback={<OnTheBox />}><PasteHere words={'meetAnswer'} ask={'meetAnswerHint'} /></Show>
              <details data-own-id>
                <summary>{tr('uiDetails')}</summary>
                <IdQr />
                <code class="address">{props.ownId}</code>
                <p class="hint">{tr('meetIdNotSecret')}</p>
                <IdCopy />
              </details>
              </>}>
                <div data-old-own-id>
                  <h2>{tr('oldYourId')}</h2>
                  <p class="hint">{tr('oldSendId')}</p>
                  <IdQr />
                  <code class="address">{props.ownId}</code>
                  <IdCopy />
                  {/* They compare this with what their own app shows for you, before they invite you. */}
                  <Show when={props.ownId}><p class="hint">{tr('meetOwnCode')}</p><PersonCode id={props.ownId} own /></Show>
                </div>
              </Show>
              <Show when={sponsor()?.enabled}>
              <details class="meet-fold" data-starter-fold>
                <summary>{tr('meetStarter')}</summary>
                <Show
                  when={mine()?.starter}
                  fallback={
                    <>
                      <TestMoneyMark />
                      <button type="button" class="quiet" data-starter-include disabled={props.moneyBlocked} onClick={() => void includeStarter()}>
                        {open() ? tr('caIncludeStarterBitcoin', fmtAmount(sponsor()!.gift_msat, 'up')) : tr('caIncludeStarterBitcoinApproveFirst')}
                      </button>
                      <p class="hint" data-starter-purse>
                        {tr('caYouFundItFromYourOwnNodeOnlyAfter')}{' '}{fmtAmount(sponsor()!.purse_used_msat, 'up')}{' '}{tr('uiOf')}{' '}
                        {fmtAmount(sponsor()!.purse_msat, 'down')}{' '}{tr('caUsedInTheLast24Hours')}</p>
                    </>
                  }
                >
                  {(st) => (
                    <>
                      <p data-starter-offered>
                        {tr('caStarterBitcoinUpTo')}{' '}<strong>{fmtAmount(st().gift_msat, 'up')}</strong>{tr('caAfterYouApproveTheirRequestItIsTheirsOnce')}{' '}<TestMoneyMark /></p>
                      <code class="address" data-intro-link>{mine()!.offer_link ?? mine()!.link}</code>
                    </>
                  )}
                </Show>
                <Show when={kitErr() && kitErr() !== MONEY_NOT_READY}>
                  <p class="err-note" data-starter-error>{kitErr()}</p>
                </Show>
              </details>
              </Show>
              <Show when={showLegacyIntroductionUi && mine()}>
                <p class="hint" data-intro-expired>
                  {tr('caYourIntroductionExpired')}{' '}<button type="button" class="link" onClick={loadMine}>{tr('caMakeANewOne')}</button>
                </p>
              </Show>
              <Show when={mineErr()}>
                {(e) => <SoftError message={e()} data="intro-unavailable" />}
              </Show>
            </div>
          }
        >
          {(m) => (
            <div class="empty-track" data-new-track data-intro-mine>
              <h2>{tr('caYourIntroduction')}</h2>
              <p class="hint">
                {tr('caLetSomeoneScanThisOrSendThemTheLink')}</p>
              <Show when={qr()}>
                <svg class="qr" viewBox={`0 0 ${qr()!.extent} ${qr()!.extent}`} shape-rendering="crispEdges" role="img" aria-label={tr('caYourIntroductionAsAQRCode')}>
                  <rect width={qr()!.extent} height={qr()!.extent} fill="#ffffff" />
                  <path d={qr()!.path} fill="#000000" />
                </svg>
              </Show>
              <p data-intro-prices>
                {tr('caAdmission')}{' '}<strong>{fmtAmount(allIn(m().admission_msat), 'up')}</strong>{' '}{tr('caIncluding')}{' '}{feeCeiling(routingFee(m().admission_msat))}{tr('caEachMessage')}{' '}<strong>{fmtAmount(allIn(m().message_msat), 'up')}</strong>{' '}{tr('caIncluding')}{' '}{feeCeiling(routingFee(m().message_msat))}{' '}{tr('caEstimatedCeilings')}</p>
              <p class="hint">
                {tr('caValidForAbout')}{' '}{minutesLeft(m().expires_at)}{' '}{tr('caMin')}{' '}<button type="button" class="link" onClick={loadMine}>{tr('caNewCard')}</button>
              </p>
              <Show
                when={m().starter}
                fallback={
                  <Show when={sponsor()?.enabled}>
                    <TestMoneyMark />
                    <button type="button" class="quiet" data-starter-include disabled={props.moneyBlocked} onClick={() => void includeStarter()}>
                      {open() ? tr('caIncludeStarterBitcoin', fmtAmount(sponsor()!.gift_msat, 'up')) : tr('caIncludeStarterBitcoinApproveFirst')}
                    </button>
                    <p class="hint" data-starter-purse>
                      {tr('caYouFundItFromYourOwnNodeOnlyAfter')}{' '}{fmtAmount(sponsor()!.purse_used_msat, 'up')}{' '}{tr('uiOf')}{' '}
                      {fmtAmount(sponsor()!.purse_msat, 'down')}{' '}{tr('caUsedInTheLast24Hours')}</p>
                  </Show>
                }
              >
                {(st) => (
                  <p data-starter-offered>
                    {tr('caStarterBitcoinUpTo')}{' '}<strong>{fmtAmount(st().gift_msat, 'up')}</strong>{tr('caAfterYouApproveTheirRequestItIsTheirsOnce')}{' '}<TestMoneyMark /></p>
                )}
              </Show>
              <Show when={kitErr() && kitErr() !== MONEY_NOT_READY}>
                <p class="err-note" data-starter-error>{kitErr()}</p>
              </Show>
              <code class="address" data-intro-link>{m().offer_link ?? m().link}</code>
            </div>
          )}
        </Show>

        </Show>

        <Show when={!old() && job() === 'paste'}><div data-meet-paste-page><PasteHere words={'meetPasteAny'} ask={'meetPasteAnyHint'} /></div></Show>
        <div class="new-grid" classList={{ 'one-job': !old() }} onInput={editForm} onChange={editForm} onSubmit={editForm}>
          <Show when={sponsor()?.enabled && (old() || job() === null)}>
            <details class="meet-fold" data-starter-fold open={showLegacyIntroductionUi}>
            <summary>{tr('meetStarter')}</summary>
            <form
              class="panel"
              data-starter-review
              onSubmit={(e) => {
                e.preventDefault();
                void reviewRequest();
              }}
            >
              <h2>{tr('caStarterBitcoinRequest')}</h2>
              <p class="hint">{tr('caPasteTheRequestShownOnTheirScreenAfterThey')}</p>
              <textarea
                data-starter-request-text
                rows={3}
                placeholder="bitsov://sponsor-request#…"
                value={request()}
                disabled={requestLocked()}
                onInput={(e) => {
                  stopGiftWait();
                  setCand(null);
                  setTheirCode('');
                  setRequest(e.currentTarget.value);
                }}
                aria-label={tr('caStarterBitcoinRequest')}
              />
              <button type="submit" class="primary" classList={{ money: !open() }} data-starter-request-submit disabled={!request().trim() || requestLocked()}>
                {open() ? tr('ownerApprovalReview') : tr('caApproveFirst')}
              </button>
              <Show when={cand()}>
                {(c) => (
                  <div class="artifact" data-starter-candidate={c().newcomer}>
                    <span class="kind">{tr('caStarterBitcoin')}{' '}{shortId(c().newcomer)}</span>
                    <TestMoneyMark />
                    <p>
                      {tr('caLightningGift')}{' '}<strong>{fmtAmount(c().gift_msat, 'up')}</strong>{tr('caNetworkFeeAtMost')}{' '}{fmtAmount(c().fee_max_msat, 'up')}.
                    </p>
                    <span class="hint">
                      {tr('caTheyOwnItOnceItArrivesAndCanKeep')}</span>
                    <label class="door-allow">
                      <span>{tr('caCodeOnTheirScreen')}</span>
                      <input
                        data-starter-their-code
                        disabled={requestLocked()}
                        inputmode="numeric"
                        maxLength={6}
                        value={theirCode()}
                        onInput={(e) => setTheirCode(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
                        aria-label={tr('caCodeOnTheirScreen')}
                      />
                    </label>
                    <span class="row" style={{ gap: 'var(--s-2)' }}>
                      <button
                        type="button"
                        class="primary money"
                        data-starter-approve
                        disabled={requestLocked() || theirCode().length !== 6}
                        onClick={() => void prepareGift()}
                      >
                        {giving() ? tr('caPreparing') : tr('caSponsorUpTo', fmtAmount(c().gift_msat + c().fee_max_msat, 'up'))}
                      </button>
                      <button type="button" class="quiet" data-starter-cancel disabled={giving() || cancelling() || giftPending()} onClick={() => void cancelKit()}>
                        {tr('cancel')}</button>
                    </span>
                  </div>
                )}
              </Show>
              <Show when={ownerRequired()}>
                <div class="approval" data-starter-owner-approval="pending">
                  <p><strong>{tr('caApproveThisGiftAtYourNode')}</strong>{' '}{tr('caTheBoxOwnerApprovesThisGiftOnce')}<HelpLink /></p>
                  <Show when={ownerWait()} fallback={<p>{tr('caReviewTheRequestAndCompareTheCodeToPrepare')}</p>}>
                    {(pending) => <>
                      <OperatorDetails>
                        <textarea readonly aria-label={tr('uiOwnerApprovalCommand')} data-starter-owner-command value={pending().owner_command} />
                        <button type="button" class="link" onClick={() => void navigator.clipboard.writeText(pending().owner_command).catch(() => setCandErr(tr('uiSelectAndCopyTheCommandAbove')))}>{tr('uiCopyCommand')}</button>
                      </OperatorDetails>
                      <p class="hint">{tr('caWaitingForTheNodeToReportThisGiftFunded')}</p>
                    </>}
                  </Show>
                </div>
              </Show>
              <Show when={gift()}>
                {(g) => (
                  <p class={g().state === 'funded' ? 'ok-note' : 'err-note'} data-starter-gift={g().state}>
                    {g().state === 'funded'
                      ? tr('caSentItIsTheirsNow', fmtAmount(g().paid_msat, 'up'))
                      : g().state === 'paying' || g().state === 'unknown'
                        ? tr('caPaymentPendingDoNotSendAgainYourNodeKeeps')
                        : tr('caGiftThisKitIsClosed', g().state)}{' '}
                    <TestMoneyMark />
                  </p>
                )}
              </Show>
              <Show when={candErr() && candErr() !== MONEY_NOT_READY}>
                <p class="err-note" data-starter-review-error>{candErr()}</p>
              </Show>
            </form>
            </details>
          </Show>
          <Show when={showLegacyIntroductionUi}>
          <form
            class="panel"
            data-intro-open
            onSubmit={(e) => {
              e.preventDefault();
              readCard();
            }}
          >
            <h2>{tr('caOpenAnIntroduction')}</h2>
            <p class="hint">{tr('caPasteABitsovIntroduceLinkSomeoneShowedOrSent')}</p>
            <textarea
              data-intro-text
              rows={3}
              placeholder="bitsov://introduce#…"
              value={pasted()}
              onInput={(e) => {
                readRevision += 1;
                setLocalConsent(null);
                setPasted(e.currentTarget.value);
                setCard(null);
                setCardErr(null);
              }}
              aria-label={tr('caIntroductionLink')}
            />
            <button type="submit" class="primary" disabled={!pasted().trim() || opening()}>
              {tr('caReadCard')}</button>
            <Show when={card()}>
              {(c) => (
                <div class="artifact" data-door-card={c().node_id}>
                  <span class="kind">{tr('caDoorCard')}{' '}{shortId(c().node_id)}</span>
                  <span>{tr('caSignedByTheKeyItNames')}</span>
                  <p data-door-prices>
                    {tr('caAdmission')}{' '}<strong>{fmtAmount(allIn(c().admission_msat), 'up')}</strong>{' '}{tr('caIncluding')}{' '}{feeCeiling(routingFee(c().admission_msat))}{tr('caEachMessage')}{' '}<strong>{fmtAmount(allIn(c().message_msat), 'up')}</strong>{' '}{tr('caIncluding')}{' '}{feeCeiling(routingFee(c().message_msat))}{' '}{tr('caEstimatedCeilings')}</p>
                  <Show when={c().starter}>
                    {(st) => (
                      <div class="door-starter" data-door-starter>
                        <TestMoneyMark />
                        <p>
                          {tr('caStarterBitcoinAvailableAfterTheyApprove')}{' '}<strong>{fmtAmount(st().gift_msat, 'down')}</strong>.
                        </p>
                        <Show
                          when={ask()}
                          fallback={
                            <>
                              <Show when={props.fundGate?.words !== false} fallback={<WordsFirst nodeId={props.fundGate?.nodeId ?? ''} />}>
                                <span class="hint">
                                  {tr('caRequestingMakesOneInvoiceToYourOwnNodeFor')}</span>
                                <button type="button" class="quiet" data-door-request-starter disabled={props.moneyBlocked || props.fundGate?.full === true} onClick={requestStarter}>
                                  {tr('caRequestStarterBitcoin')}</button>
                              </Show>
                            </>
                          }
                        >
                          {(a) => (
                            <>
                              <Show when={askQr()}>
                                <svg class="qr" viewBox={`0 0 ${askQr()!.extent} ${askQr()!.extent}`} shape-rendering="crispEdges" role="img" aria-label={tr('caYourStarterBitcoinRequestAsAQRCode')}>
                                  <rect width={askQr()!.extent} height={askQr()!.extent} fill="#ffffff" />
                                  <path d={askQr()!.path} fill="#000000" />
                                </svg>
                              </Show>
                              <p data-starter-code>
                                {tr('caShowThisToThemCode')}{' '}<strong>{a().code.slice(0, 3)} {a().code.slice(3)}</strong>{tr('caTheyTypeItBeforeApproving')}</p>
                              <p class="hint" data-starter-status={arrived() ? 'received' : 'waiting'}>
                                {arrived()
                                  ? tr('caReceivedInYourOwnNode', fmtAmount(arrived()!.amount_msat, 'down'))
                                  : tr('caWaitingForStarterBitcoin')}
                              </p>
                              <code class="address" data-starter-request>{a().request}</code>
                            </>
                          )}
                        </Show>
                        <Show when={askErr() && askErr() !== MONEY_NOT_READY}>
                          <span class="err-note" data-starter-ask-error>{askErr()}</span>
                        </Show>
                      </div>
                    )}
                  </Show>
                  <span class="hint">
                    {tr('caPricesFromTheirSignedCardBeforeAnythingIsPaid')}</span>
                  <Show when={c().reach === 'local'}>
                    <span class="hint" data-door-local>
                      {tr('caLocalNetworkAddress')}{c().endpoint}{tr('caContinueOnlyIfYouAreOnTheSameNetwork')}</span>
                    <label class="door-allow">
                      <input
                        type="checkbox"
                        data-door-allow-local
                        checked={allowLocal(c())}
                        onChange={(e) => setLocalConsent(e.currentTarget.checked
                          ? { node_id: c().node_id, endpoint: c().endpoint, link: c().link }
                          : null)}
                        disabled={opening()}
                      />
                      <span>{tr('caAllowThisLocalAddress')}</span>
                    </label>
                  </Show>
                  <details>
                    <summary>{tr('uiDetails')}</summary>
                    <code class="address">{c().node_id}</code>
                    <span class="hint">{tr('endpoint')}{' '}{c().endpoint} · {c().network}</span>
                  </details>
                  <Show
                    when={cardLive()}
                    fallback={<span class="err-note" data-door-expired>{tr('caThisCardHasExpiredAskThemForAFresh')}</span>}
                  >
                    <span class="hint">{tr('caContinuingConnectsYourNodeToTheirsItPaysNothing')}</span>
                    <span class="row" style={{ gap: 'var(--s-2)' }}>
                      <button
                        type="button"
                        class="primary"
                        data-door-continue
                        disabled={opening() || (c().reach === 'local' && !allowLocal(c()))}
                        onClick={continueCard}
                      >
                        {opening() ? tr('caConnecting') : tr('caContinue')}
                      </button>
                      <button type="button" class="quiet" onClick={() => { readRevision += 1; setLocalConsent(null); setCard(null); }} disabled={opening()}>
                        {tr('cancel')}</button>
                    </span>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={cardErr()}>
              {(e) => <SoftError message={e()} data="door-error" />}
            </Show>
          </form>
          </Show>

          <Show when={!props.invitesOnTheBoxOnly && shows('add')}>
          <form
            class="panel"
            data-invite-create
            onSubmit={(e) => {
              e.preventDefault();
              setAddrChecked(true);
              // Before the approval: an address that cannot work is not worth one.
              if (addrRefused()) { setAddrOpen(true); return; }
              if (props.ownInvites) {
                void askCreate();
                return;
              }
              void run('create', async () => {
                const [id, name, address] = [invitee(), inviteeName(), addr().trim()];
                const known = props.contacts()?.has(id);
                const v = await props.source.inviteCreate(id, address, hours());
                // Kept on this device so the owner is told when this person first reaches the box.
                const key = v.invitee || id;
                rememberInvite(props.ownId, key, name, v.expires_at_ms, { made: Date.now(), present: props.connectedNow(key), known });
                // The contacts are not read yet: not known is not a yes. The next list tells.
                if (known === undefined) decideKnownLater(props.ownId, key, 'sent', props.askNow());
                setInviteCopied(null);
                setMade({ link: v.invite_link, until: v.expires_at_ms, name: name.trim(), sharedNet: addressKind(address) === 'private' });
              });
            }}
          >
            <Show when={old()}><h2>{tr('meetAddTitle')}</h2></Show>
            <Show when={!stating('create') && !made() && !losing('create')} fallback={<Show when={stating('create')}><Answered which="create" line={`${tr('caValidFor')} ${daysLine()}`} /></Show>}>
              {/* Once read, the long text goes away: nobody has to look at an id. */}
              <Show when={asked().ok} fallback={<>
                <Show when={!old()}><p class="hint">{tr('meetAddHint')}</p></Show>
                <textarea data-invitee rows={old() ? 2 : 3} placeholder={theirs()} value={requestText()} onInput={(e) => { if (route(e.currentTarget.value)) return; setPasteLeft(false); setStopped(null); setRequestText(e.currentTarget.value); }} onBlur={() => setPasteLeft(true)} aria-label={theirs()} />
              </>}>
                <div data-invitee-read>
                  <Claim id={invitee()} name={claimed()} />
                  <button type="button" class="link" data-invitee-change onClick={() => { setRequestText(''); setInviteeName(''); }}>{tr('meetPasteAnother')}</button>
                </div>
              </Show>
              <Show when={pasteProblem()}>{(line) => <p class="err-note" role="alert" data-invitee-problem>{line()}</p>}</Show>
              <Stopped which="create" />
              <Show when={asked().ok}>
                <label class="meet-field">
                  <span class="hint">{tr('meetSavedName')}</span>
                  <input data-invitee-name value={inviteeName()} onInput={(e) => { if (!invitee()) namedFor = ''; setInviteeName(e.currentTarget.value); }} maxLength={60} />
                </label>
              </Show>
              <Show when={old() || (props.ownInvites && !tailscale.looked()) ? null : addrWhy()}>{(why) => (
                <Show when={tailscaleHelps()} fallback={<><p data-meet-address-why>{tr(why())}</p>{AddressField()}</>}>
                  {/* Two ways that stand as equals. The person's own choice puts the other one away. */}
                  <p data-meet-address-why>{tr(addrSelf() || addrTyped() ? why() : why() === 'meetAddressHome' ? 'meetSameWifi' : 'meetTwoWays')}</p>
                  <Show when={!addrSelf() && !addrTyped()}><Tailscale /></Show>
                  <details class="meet-own-address" data-meet-address-self open={addrSelf()} onToggle={(e) => setAddrSelf(e.currentTarget.open)}>
                    <summary class="as-button">{tr('meetTypeAddress')}</summary>
                    {AddressField()}
                  </details>
                </Show>
              )}</Show>
              <Show when={old()}>{AddressField()}</Show>
              <details data-invite-details open={addrOpen()} onToggle={(e) => setAddrOpen(e.currentTarget.open)}>
                <summary>{tr('uiDetails')}</summary>
                <Show when={!old() && !addrWhy()}>{AddressField()}</Show>
                <label class="row">
                  <span class="hint">{tr('caValidFor')}</span>
                  <select value={hours()} onChange={(e) => setHours(Number(e.currentTarget.value))} aria-label={tr('caValidFor')}>
                    <option value={24}>{tr('ca1Day')}</option>
                    <option value={72}>{tr('ca3Days')}</option>
                    <option value={168}>{tr('ca7Days')}</option>
                  </select>
                </label>
              </details>
              {/* Without the box's own confirm screen the comparison stands here, before the button. */}
              <Show when={old() && invitee()}><Compare id={invitee()} name={inviteeName()} /></Show>
              {/* With no address there is nothing to go on with: what to press stands above. */}
              <Show when={old() || !addrWhy() || !!addr().trim() || !tailscaleHelps()}>
              <button type="submit" class="primary" classList={{ money: !ready() }} data-invite-create-submit disabled={unsure() || props.moneyBlocked || busy() || (ready() ? !invitee() || !addr() : waiting())}>
                {unsure() || (props.ownInvites && busy()) ? tr('meetAsking') : props.ownInvites ? tr('meetNext') : inviteButton(tr('caCreateInvite'))}
              </button>
              <Waits />
              </Show>
            </Show>
            <OwnConfirm which="create" />
            <Show when={losing('create') ? null : made()}>
              {(m) => (
                <div class="artifact" data-invite-link>
                  <p data-meet-ready role="status">{m().again ? (m().name.trim() ? tr('meetAlready', m().name.trim()) : tr('meetAlreadyNoName')) : tr('meetReady', who(m().name))}</p>
                  <Show when={!old()}><OwnName /></Show>
                  <span class="row" style={{ gap: 'var(--s-2)' }}>
                    <button type="button" class="primary" data-invite-copy onClick={() => copyInvite(m().link)}>{tr('meetCopyInvite')}</button>
                    <Show when={canShare}><button type="button" class="soft" data-invite-share onClick={() => shareInvite(m().link)}>{tr('meetShare')}</button></Show>
                  </span>
                  <Show when={inviteCopied()} fallback={<p class="hint" data-meet-send-only>{tr('meetSendOnly', who(m().name))}</p>}>
                    {(c) => <p class="hint" role="status" data-invite-copied>{c() === 'ok' ? tr('meetInviteCopied', who(m().name)) : tr(c() === 'share' ? 'meetShareFailed' : 'meetInviteCopyFailed')}</p>}
                  </Show>
                  <Show when={m().sharedNet}><p data-meet-same-net>{tr('meetSameNetwork', who(m().name))}</p></Show>
                  <p class="hint">{starts(tr('meetReadYours', who(m().name)))}</p>
                  <PersonCode id={props.ownId} own />
                  <p data-meet-next-news>{tr('meetNextNews', who(m().name))}</p>
                  <details>
                    <summary>{tr('uiDetails')}</summary>
                    <p class="hint">{tr('caInviteUntil')}{' '}{day(m().until)}</p>
                    <code class="address">{m().link}</code>
                    <Show when={props.ownInvites && m().id && !ownAsk()}>
                      <button type="button" class="quiet" data-invite-own-cancel disabled={busy()} onClick={() => askCancel()}>{tr('inviteOwnCancelThis')}</button>
                    </Show>
                  </details>
                  <Show when={m().again && props.ownInvites && !ownAsk()}>
                    <button type="button" class="soft" data-meet-remake disabled={busy()} onClick={remake}>{tr('meetRemake')}</button>
                  </Show>
                  <Show when={!ownAsk()}>
                    <button type="button" class="link" data-meet-another onClick={() => { setMade(null); setRequestText(''); setInviteeName(''); focusIn('[data-invitee]'); }}>{tr('meetAddAnother')}</button>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={cancelled()}>
              <p class="hint" role="status" data-invite-cancelled>{tr('inviteOwnCancelled')}</p>
            </Show>
            <Show when={usedBy()}>
              {(name) => <p class="hint" role="status" data-invite-used>{tr('inviteOwnUsedBeforeCancel', name())}</p>}
            </Show>
            <Show when={errs.create && errs.create !== MONEY_NOT_READY ? errs.create : null}>
              {(e) => <SoftError message={e()} summary={inviteProblem(e(), 'create')} data="invite-create-error" />}
            </Show>
            <LostCheck which="create" />
          </form>
          </Show>

          <Show when={!props.invitesOnTheBoxOnly && shows('accept')}>
          <form
            class="panel"
            data-invite-redeem
            onSubmit={(e) => {
              e.preventDefault();
              if (props.ownInvites) {
                void askRedeem();
                return;
              }
              void run('redeem', async () => {
                // Read before the accept: the box adds the inviter to its contacts with it.
                const before = props.contacts();
                const { invite, from } = invitation();
                const form = askRevision;
                const v = await props.source.inviteRedeem(invite);
                const known = before?.has(v.inviter_pubkey.toLowerCase());
                if (known === undefined) decideKnownLater(props.ownId, v.inviter_pubkey, 'accepted', props.askNow());
                else rememberAccepted(props.ownId, v.inviter_pubkey, { known });
                // The name in the text is kept when it is about this very inviter and is nobody else's; no code was
                // compared here, so it stands as not confirmed. Else a short form of the key.
                const said = from && from.id === v.inviter_pubkey.toLowerCase() && !selfNameClash(from.id, from.name) ? from.name : null;
                setRedeemed({ inviter: v.inviter_pubkey, addr: v.addr, name: nameInvitedContact(v.inviter_pubkey, said), at: Date.now() });
                props.onAccepted();
                if (form === askRevision) setToken('');
              });
            }}
          >
            <Show when={old()}><h2>{tr('caAcceptAnInvite')}</h2></Show>
            <Show when={!stating('redeem') && !redeemed() && !losing('redeem')} fallback={<Show when={stating('redeem')}><Answered which="redeem" line={tr('caInviteLink')} /></Show>}>
              <p class="hint">{tr('caPasteABitsovInviteLinkSomeoneSentYouYour')}</p>
              <textarea data-invite-token rows={3} placeholder={tr('caInviteLink')} value={token()} onInput={(e) => { if (route(e.currentTarget.value)) return; setStopped(null); setToken(e.currentTarget.value); }} aria-label={tr('caInviteLink')} />
              <button type="submit" class="primary" classList={{ money: !ready() }} data-invite-accept-submit disabled={unsure() || props.moneyBlocked || busy() || (ready() ? !token().trim() : waiting())}>
                {unsure() || (props.ownInvites && busy()) ? tr('meetAsking') : props.ownInvites ? tr('meetNext') : inviteButton(tr('caAcceptInvite'))}
              </button>
              <Waits />
            </Show>
            <Stopped which="redeem" />
            <OwnConfirm which="redeem" />
            <Show when={redeemed()}>
              {(r) => (
                <div class={inviterConnected() ? 'ok-note' : 'hint'} data-redeemed role="status">
                  <span data-redeemed-line>{acceptState(r()).line}</span>
                  <Show when={acceptState(r()).next}>{(next) => <div data-redeemed-next>{next()}</div>}</Show>
                  <For each={acceptState(r()).also ?? []}>{(also) => <div data-redeemed-also>{also}</div>}</For>
                  <Show when={acceptState(r()).needsTailscale}><Tailscale /></Show>
                  {/* Asking is the message with the own id, and the answer goes in on the same page. */}
                  <Show when={acceptState(r()).needsNewInvite && !old()}>
                    <div class="row" data-redeemed-anew>
                      <button type="button" class="soft" data-redeemed-ask onClick={() => go('added')}>{tr('meetAskNewButton')}</button>
                      <button type="button" class="soft" data-redeemed-paste onClick={() => go('paste')}>{tr('meetPasteNewInvite')}</button>
                    </div>
                  </Show>
                  {/* Always here while it is what is missing, also after "Not now" on the first screen. */}
                  <Show when={acceptState(r()).needsBudget}><div data-redeemed-approve>{props.budgetCard?.()}</div></Show>
                  <Show when={acceptState(r()).canWrite}>
                    <button type="button" class="primary" data-meet-write onClick={() => props.onWrite(r().inviter)}>{tr('meetWrite', r().name)}</button>
                  </Show>
                  <details>
                    <summary>{tr('uiDetails')}</summary>
                    <Show when={verifyState(r().inviter) !== 'verified'}><p class="hint" data-redeemed-not-confirmed>{tr('contactNameNotConfirmed')}</p></Show>
                    <code class="address">{r().inviter}</code>
                    <span class="hint">{tr('endpoint')}{' '}{r().addr}</span>
                  </details>
                </div>
              )}
            </Show>
            <Show when={errs.redeem && errs.redeem !== MONEY_NOT_READY ? errs.redeem : null}>
              {(e) => <SoftError message={e()} summary={inviteProblem(e(), 'redeem')} data="invite-redeem-error" />}
            </Show>
            <LostCheck which="redeem" />
          </form>
          </Show>
        </div>
        {/* One page for every way to reach someone: the older way, by a card, stays here, folded. */}
        <Show when={(old() || job() === null) && props.onCards}>
          <details class="quiet-detail meet-cards" data-meet-cards>
            <summary>{tr('railAdvanced')}</summary>
            <p class="hint">{tr('caPasteAProfileCardToPreviewItCameraScanning')}</p>
            <button type="button" class="soft" data-open-cards onClick={() => props.onCards?.()}>{tr('caPasteAContactSCard')}</button>
          </details>
        </Show>
        <Show when={old() || props.invitesOnTheBoxOnly || !props.nodeRooms}>
          <p class="send-next">
            <Show when={old() || props.invitesOnTheBoxOnly}>{tr('caInvitesChangeYourNodeSoTheyUseTheSame')}{' '}</Show>
            <Show when={!props.nodeRooms}>{tr('uiThisNodeDoesNotSupportRoomsYet')}</Show>
          </p>
        </Show>
      </div>
    </>
  );
}

/**
 * "Add as contact" on an "At your door" row: keeps the person under a name on this
 * device. Shown only while the row is not a contact yet (no name of the owner's).
 * It moves no money, asks for no approval and does not tell their box anything.
 */
function DoorAddContact(props: { id: string }) {
  const [naming, setNaming] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const clash = () => (draft().trim() ? petnameClash(props.id, draft()) : null);
  const save = () => {
    const name = draft().trim();
    if (!name || clash()) return;
    setPetname(props.id, name);
    setNaming(false);
    setDraft('');
  };
  return (
    <Show when={!petnameOf(props.id)}>
      <Show
        when={naming()}
        fallback={
          <button type="button" class="link door-add" data-door-add={props.id} onClick={() => { setDraft(''); setNaming(true); }}>
            {tr('doorAddContact')}</button>
        }
      >
        <form class="row door-add-form" style={{ gap: 'var(--s-2)' }} onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input
            data-door-add-name={props.id}
            value={draft()}
            placeholder={tr('doorAddName')}
            aria-label={tr('doorAddName')}
            maxLength={60}
            onInput={(e) => setDraft(e.currentTarget.value)}
            ref={(el) => queueMicrotask(() => el.focus())}
          />
          <button type="submit" class="primary" data-door-add-save={props.id} disabled={!draft().trim() || !!clash()}>{tr('doorAddSave')}</button>
          <button type="button" class="quiet" onClick={() => { setNaming(false); setDraft(''); }}>{tr('cancel')}</button>
          <Show when={clash()}>{(other) => <span class="hint" role="note" data-door-name-taken>{tr('contactNameTaken', other())}</span>}</Show>
        </form>
      </Show>
    </Show>
  );
}

// ---- context panels ---------------------------------------------------------

function NodePanel(props: { remoteOnly?: boolean; ownMac?: boolean; /** False: this box has no hub, so nothing is said about one. */ hub?: boolean; stuck?: 'remote' | 'local' | 'stopped' | null; boxEnd?: BoxEnd | null; onStartBox?: () => Promise<void>; onQuit?: () => Promise<void>; peersKnown?: boolean; connection?: JSX.Element; deviceApprovals?: JSX.Element; onForgetRemote?: (asked?: boolean) => Promise<void>; pairAnother?: JSX.Element; overview: NodeOverview | null; link: LinkState | null; peers: Peer[]; now: number; error?: string; waiting?: boolean; onReconnect: () => Promise<void> }) {
  const fresh = () => freshness(props.overview?.read_at ?? null, props.now);
  const linkText = () =>
    props.link === 'open' ? tr('callLive') : props.link === 'connecting' ? tr('callConnecting') : props.link === 'closed' ? tr('caReconnecting') : tr('caWaiting');
  return (
    <div class="panel" data-panel="node">
      <h2>{tr('caYourNode832')}</h2>
      {/* The pill said the box can't be reached or stopped: the one thing to do comes first. */}
      <Show when={props.stuck}>
        {(where) => {
          const [trying, setTrying] = createSignal(false);
          return (
            <div class="node-todo" data-node-todo={where()} role="status">
              <p>{where() === 'stopped' ? boxEndLine(props.boxEnd) : where() === 'remote' ? tr('uiBoxTodoRemote') : tr('uiBoxTodoLocal')}</p>
              {/* A box that has ended does not answer a new try: only starting it again does. */}
              <Show when={where() !== 'stopped'} fallback={<BoxEndButton end={props.boxEnd} primary onStart={() => props.onStartBox?.() ?? Promise.resolve()} onQuit={() => props.onQuit?.() ?? Promise.resolve()} />}>
              <button type="button" class="primary" data-node-try-now disabled={trying()}
                onClick={async () => { setTrying(true); try { await props.onReconnect(); } finally { setTrying(false); } }}>
                {trying() ? <DelayedSpinner label={tr('waitTryAgain')} /> : tr('uiBoxTryNow')}
              </button>
              </Show>
            </div>
          );
        }}
      </Show>
      {props.deviceApprovals}
      <Show when={props.onForgetRemote}><LocalNodeSwitch remoteOnly={props.remoteOnly} onForget={(asked) => props.onForgetRemote!(asked)} /></Show>
      {props.pairAnother}
      {/* The hub is the starter provider of a test-network build: a build for real bitcoin names none, and a box that says it has no hub shows none. */}
      <Show when={!mainnetBuild() && props.hub !== false}><HubTrustInfo level={3} ownMac={props.ownMac} /></Show>
      {props.connection}
      <ChainNotice overview={props.overview} />
      {/* Still getting ready: plain words instead of a spinner, and no figures from an older read. */}
      <Show when={!props.waiting && props.overview} fallback={<Show when={!props.error}><Show when={props.waiting} fallback={<DelayedSpinner />}><p class="hint" role="status" data-box-getting-ready>{tr('caBoxGettingReady')}</p></Show></Show>}>
        {(o) => (
          <>
          <dl class="facts">
            <dt>{tr('caStatus')}</dt>
            <dd>
              <span class="row" style={{ 'justify-content': 'flex-end', gap: 'var(--s-2)' }}>
                <span class={`dot ${o().status === 'ok' ? 'ok' : 'warn'}`} />
                {o().status === 'ok' ? tr('caHealthy') : o().status}
              </span>
            </dd>
            <dt>{tr('caNodeId')}</dt>
            <dd class="id" title={o().node_id}>{shortId(o().node_id)}</dd>
            <Show when={custodyBadge(o().custody_mode)}>
              <dt>{tr('caKeys')}</dt>
              <dd><CustodyBadgeView mode={o().custody_mode} reportedMode={o().reported_custody_mode} /></dd>
            </Show>
            <dt>{tr('caLiveFeed')}</dt>
            <dd data-link={props.link ?? 'none'}>{linkText()}</dd>
            <dt>{tr('caPeersConnected')}</dt>
            <dd class="sats">{o().connected_peers}</dd>
            <dt>{tr('caEncryptedSessions')}</dt>
            <dd class="sats">{o().e2ee_sessions}</dd>
            <dt>{tr('caWaitingToDeliver')}</dt>
            <dd class="sats">{o().pending_deliveries}</dd>
            <dt>{tr('caBlockHeight')}</dt>
            <dd class="sats">{o().block_height !== null ? satsWhole(o().block_height!, true) : tr('caUnknown')}</dd>
            <dt>{tr('receiveLightning')}</dt>
            <dd>{o().lightning_available ? o().lightning_backend ?? tr('caAvailable') : tr('caUnavailableExtra63')}</dd>
            <dt>{tr('caChainSource')}</dt>
            <dd>{o().chain_backend ?? tr('caUnknown')}</dd>
            <dt>{tr('caUptime')}</dt>
            <dd class="sats">{uptime(o().uptime_secs)}</dd>
            <VersionRows overview={o()} />
          </dl>
          <CopyVersions overview={o()} />
          </>
        )}
      </Show>
      <p class="fresh-line" classList={{ stale: fresh().stale }} data-freshness>
        {fresh().label}
      </p>
      <Show when={props.error}>
        <SoftError message={props.error!} onReconnect={props.onReconnect} />
      </Show>
      <h3>{tr('caPeers')}</h3>
      <For each={props.peers} fallback={<p class="hint">{props.peersKnown === false ? tr('caPeersNotKnownYet') : tr('caYourNodeHasNoPeersYet')}</p>}>
        {(p) => (
          <div class="row" style={{ 'justify-content': 'space-between', 'font-size': 'var(--t-sm)' }}>
            <span class="row" style={{ gap: 'var(--s-2)', 'min-width': 0 }}>
              <span class={`dot ${p.connected ? 'ok' : ''}`} />
              <span style={{ 'font-family': 'var(--font-sans)' }}>{peerName(p, p.node_id)}</span>
            </span>
            <span class="id">{p.fingerprint ?? shortId(p.node_id)}</span>
          </div>
        )}
      </For>
      <p class="hint">{tr('caYourPeerListIsPrivateToThisNodeIt')}</p>
    </div>
  );
}

function WalletPanel(props: { ownId: string; moneyBlocked: boolean; wallet: WalletOverview | null; error?: string; waiting?: boolean; onReconnect: () => Promise<void>; fund?: JSX.Element }) {
  const active = () => props.wallet?.channels.filter((c) => c.active).length ?? 0;
  return (
    <>
      <div class="panel" data-panel="wallet">
        <h2>{tr('uiWallet')}</h2>
        <p class="hint" data-budget-wallet-warning>{tr('caChannelAndOnChainActionsTheirFeesAndOwner')}</p>
        <Show when={!props.waiting && props.wallet} fallback={<Show when={!props.error}><Show when={props.waiting} fallback={<DelayedSpinner />}><p class="hint" role="status" data-money-not-ready>{tr('moneyNotReady')}</p></Show></Show>}>
          {(w) => (
            <>
              <div class="big-balance">
                <span class="sats" data-balance>
                  {sats(w().balance_msat, 'down', true)}
                  <span class="unit">{satUnit(w().balance_msat, 'down')}</span>
                </span>
                <TestMoneyMark />
                <p class="hint">{tr('caNodeReportedTotalOneFigureNotASpendableBalance')}</p>
              </div>
              <dl class="facts">
                <dt>{props.moneyBlocked ? tr('caLightningOutboundCapacityMoneyNotReady') : tr('caLightningOutboundCapacity')}</dt>
                <dd class="sats">{spendNow(w(), props.moneyBlocked, props.ownId) === 'connecting' ? tr('walletConnectingShort') : fmtAmount(w().lightning_spendable_sats == null ? w().lightning_outbound_msat : w().lightning_spendable_sats! * 1000, 'down', true)}</dd>
                <dt>{tr('caOpenChannels')}</dt>
                <dd class="sats">
                  {active()}{' '}{tr('uiOf')}{' '}{w().channels.length}{' '}{tr('caActive')}</dd>
              </dl>
              <h3>{tr('uiChannels')}</h3>
              <For each={w().channels} fallback={<p class="hint" data-channels-empty>{NO_CHANNELS()}</p>}>
                {(c) => {
                  const share = () => (c.capacity_msat > 0 ? (c.local_balance_msat / c.capacity_msat) * 100 : 0);
                  return (
                    <div class="channel" data-channel={c.channel_id}>
                      <div class="row">
                        <span class="id" title={c.peer_pubkey}>{shortId(c.peer_pubkey)}</span>
                        <span>{c.active ? tr('caActive') : tr('caInactive')}</span>
                      </div>
                      <div class="liquidity" title={tr('caYoursOrangeAgainstTheirs')}>
                        <div style={{ width: `${share()}%`, opacity: c.active ? 1 : 0.4 }} />
                      </div>
                      <div class="row">
                        <span class="sats">{fmtAmount(c.local_balance_msat, 'down', true)}{' '}{tr('caYours')}</span>
                        <span class="sats">{fmtAmount(c.remote_balance_msat, 'down', true)}{' '}{tr('caTheirs')}</span>
                      </div>
                    </div>
                  );
                }}
              </For>
            </>
          )}
        </Show>
        <Show when={props.error}>
          <SoftError message={props.error!} onReconnect={props.onReconnect} />
        </Show>
      </div>
      <Show when={props.fund}>
        {(fund) => <div data-panel="receive">{fund()}</div>}
      </Show>
    </>
  );
}

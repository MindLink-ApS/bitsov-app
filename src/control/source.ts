import type { StarterStatus } from './starter';
import type { AddInput, AddView, JoinInput, JoinView } from '../onboarding/AddDevice';
import type { WatchSample, WatchUpdate } from './watches';
import type { AssistantId, AssistantThread, ThreadRequest, LocalTurn } from './assistants';
import type { ApprovalRequest, ApprovalView, DeviceKeysView, PairedDevice } from './ownerApproval';
// Where the shell's data comes from: the Rust host (Tauri commands + the
// `node-live` event), or sample data in dev mode. The renderer never talks to
// the node directly — no socket, no HTTP, no token (Gate G2). Every node call
// is a host command.

import { isMobilePlatform } from '../platform';
import { language } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { costBoxes, forgetCosts } from './messageCosts';
import { listen } from '@tauri-apps/api/event';
import type { NodeStatus, PairingView } from '../onboarding/pairing';
import type {
  ToldMost,
  OwnerContactApproval,
  OpList,
  OpView,
  FirstContactQuote,
  FundingAsk,
  FundingStatus,
  FrontDoor,
  FrontDoorPublish,
  PorchCard,
  PorchRead,
  Introduction,
  SponsorOwnerApproval,
  SponsorCandidate,
  SponsorStatus,
  AiTopic,
  Disclosure,
  LocalStatus,
  Preset,
  ProviderKind,
  ProviderView,
  RemoteAnswer,
  TopicRead,
  FileReceipt,
  VoiceBlob,
  FileSaveResult,
  CallQuote,
  CallReceipt,
  CallStatus,
  MinutesConsent,
  InvoiceAmount,
  InvoiceStatus,
  InvoiceView,
  PaymentRecord,
  InviteView,
  OpenInvite,
  InviteOwnAsk,
  InviteOwnAsked,
  InviteOwnDone,
  InviteOwnRequest,
  PaymentReceipt,
  RedeemView,
  RoomQuote,
  SendReceipt,
  SpendView,
  DeviceView,
  BudgetView,
  PresetId,
  FundingAddress,
  FundState,
  LiveEvent,
  LinkState,
  Message,
  NodeOverview,
  Peer,
  PriceQuote,
  PaymentQuote,
  EnergyRead,
  EnergySpan,
  MembraneRead,
  RestoreOutcome,
  Room,
  WalletOverview, PaymentOutcome, ActionError } from './types';


/**
 * For the Touch ID text only: the app's language, and the contact the owner
 * means to pay with the owner's own name for them, sent only when the box
 * proved the payee is theirs. The host checks that again itself.
 */
export type PayWho = { lang: 'en' | 'da'; contact?: string; name?: string };

export type RemotePreviewView = {
  second_device?: boolean;
  first_run?: boolean;
  endpoint: string;
  node_id_fingerprint: string;
  hosted_by?: string | null;
};

export type RemoteImportView = {
  endpoint: string;
  node_id_fingerprint: string;
  hosted_by?: string | null;
  restart_required: boolean;
};

/** `off`: the app is there, but it is not on or nobody is signed in; which one is not seen. */
export type TailscaleState = 'missing' | 'off' | 'on';

/** Whether a contact's computer answers on the private network this Mac is on. `no_box`: it does, but no box listens there. */
export type ContactReach = 'answers' | 'no_box' | 'silent';

export interface Source {
  readonly mode: 'node' | 'sample';
  // first run
  nodeStatus(): Promise<NodeStatus>;
  nodeUnlock(): Promise<void>;
  /** Android: unlock with the node password the owner typed. The host keeps it only for nodeUnlockRemember. */
  nodeUnlockPassword(password: string): Promise<void>;
  /** Android: save (fingerprint-protected) or discard the password the node just accepted. */
  nodeUnlockRemember(remember: boolean): Promise<void>;
  /** Fresh Mac only: the owner's explicit choice to create a node (recovery phrase and wallet) here. */
  nodeSetupLocal(confirmed: boolean): Promise<void>;
  /** Quit BitSov as Cmd-Q does, box first (a computer only). */
  appQuit(): Promise<void>;
  /** Start this computer's stopped box again. The host makes the one start; the status says how it goes. */
  boxStartAgain(): Promise<void>;
  nodeRepairInitialized(confirmed: boolean): Promise<void>;
  nodeRepairPriceFloor(confirmed: boolean): Promise<void>;
  pairingStatus(): Promise<PairingView>;
  trustAcknowledge(nodeId: string, remote: boolean, legacy: boolean): Promise<boolean>;
  pairingRetry(): Promise<PairingView>;
  /**
   * `asked`: the person was asked first and said yes. An app that runs no box here forgets nothing without it.
   * `box`: the one forgotten, so that only what this device kept of it goes; without it, all of it does.
   */
  remoteAccessForget(asked?: boolean, box?: string | null): Promise<void>;
  remoteAccessPreview(link: string): Promise<RemotePreviewView>;
  remoteAccessImport(link: string): Promise<RemoteImportView>;
  /** Remote only: replace the saved link with a reviewed, confirmed ticket for another node and attach immediately. */
  remoteAccessReplace(link: string): Promise<RemoteImportView>;
  identityRestore(mnemonic: string): Promise<RestoreOutcome>;
  fundState(words?: boolean): Promise<FundState | null>;
  /**
   * `words`: set by `fundingSource` alone, in the mainnet beta: the box's 24 words are on paper. Its host refuses without it.
   * `sats`: the balance the box is asked to reach; the box counts a deposit by its whole balance, and a new start
   * takes the place of one under way. `end`: the person sends no more, and `sats` is what the box holds (zero when nothing).
   */
  /** `add`: what the person adds, so the host sets the number from its own read (the mainnet beta). */
  fundStart(sats: number, words?: boolean, end?: boolean, add?: number): Promise<FundState>;
  fundingAddress(words?: boolean): Promise<FundingAddress>;
  // control center (read / receive only)
  nodeOverview(): Promise<NodeOverview>;
  peers(): Promise<Peer[]>;
  rooms(): Promise<Room[]>;
  roomMembers(roomId: string): Promise<string[]>;
  messages(peer: string, before?: number): Promise<Message[]>;
  /** Read-only delivery evidence for a successful compose operation. */
  messageDelivery(operationId: string, messageId: string): Promise<LiveEvent | null>;
  /** `GET /messages?room=`: a bound room's thread, both directions, oldest first; pages count whole messages. */
  roomThread(room: string, before?: number, limit?: number): Promise<Message[]>;
  priceQuote(peer?: string): Promise<PriceQuote>;
  /** The door card: a stranger's signed quote before a first contact. */
  firstContactQuote(peer: string): Promise<FirstContactQuote>;
  /** K1: this node's signed introduction for the QR (read). */
  introductionMine(): Promise<Introduction>;
  /** This Mac's private-network address with its box's port, when the box listens there. Null otherwise. */
  inviteAddressMine(): Promise<string | null>;
  /** Whether this Mac has Tailscale and whether it is on, by looking only. Null: not a Mac, or the box is elsewhere. */
  tailscaleState(): Promise<TailscaleState | null>;
  /** Tries the address the box holds for a contact, when it is on a private network. Opens a connection and closes it. */
  contactReach(peer: string): Promise<ContactReach | null>;
  /** Opens the Tailscale app, on a press. */
  tailscaleOpenApp(): Promise<void>;
  /** Opens Tailscale's own download page, on a press. */
  tailscaleOpenDownload(): Promise<void>;
  /** The first name on this Mac's own user account, to start the name field with. Null when there is none. */
  accountFirstName(): Promise<string | null>;
  /** K1: verify a scanned or pasted introduction. Local only: nothing is sent. */
  introductionRead(text: string): Promise<Introduction>;
  /** K1: Continue: the node dials the introduced node, unprivileged. Pays nothing. */
  introductionOpen(text: string, allowLocal: boolean): Promise<Introduction>;
  /** Front door: this node's published card (read), or missing. */
  frontDoorMine(): Promise<FrontDoor>;
  /** Front door: verify a pasted/scanned card locally. Never dials. */
  frontDoorRead(text: string): Promise<FrontDoor>;
  /** Front door: dial unprivileged so Knock can use first contact. */
  frontDoorOpen(text: string, allowLocal: boolean): Promise<FrontDoor>;
  /** Front door: Admin publish / update (signs, bumps seq). */
  frontDoorPublish(fields: FrontDoorPublish): Promise<FrontDoor>;
  /** Front door: blake3-hex of base64 bytes (avatar/media/CV prep). */
  frontDoorHashBytes(bytesB64: string): Promise<string>;
  /** Free path availability and price (`porch_quote_v1`); legacy nodes estimate. */
  porchQuote(peer: string, path: string): Promise<PaymentQuote>;
  /** One paid read of the card (`/front-door.json`) or a flat page, under `maxMsat`. Never retried. */
  porchRead(peer: string, path: string, maxMsat: number): Promise<PorchRead>;
  /** Cards this node holds from earlier reads, verified again. Pays nothing. */
  porchCards(): Promise<PorchCard[]>;
  /** K1 slice 2 (sponsor): whether the owner turned starter bitcoin on. */
  sponsorStatus(): Promise<SponsorStatus>;
  /** A fresh introduction with starter bitcoin (spend window). */
  sponsorOffer(): Promise<Introduction>;
  /** Review a newcomer's request. Pays nothing. */
  sponsorCandidate(request: string): Promise<SponsorCandidate>;
  /** Prepare the independent owner command; never sends an approval. */
  sponsorOwnerApproval(candidate: SponsorCandidate, code: string): Promise<SponsorOwnerApproval>;
  /** Recheck an unresolved payment; this cannot dispatch. */
  sponsorReconcile(introId: string): Promise<void>;
  sponsorCancel(introId: string): Promise<void>;
  /** K1 slice 2 (newcomer): ask for the offered gift. Nothing is sent. */
  sponsorRequest(text: string, words?: boolean): Promise<FundingAsk>;
  sponsorRequestStatus(paymentHash: string): Promise<FundingStatus>;
  firstContactRequest(peer: string, maxMsat: number, budgetMsat?: number): Promise<OwnerContactApproval | null>;
  /**
   * `recipient` (owner_device_approval_v1): `id` is the ApprovalView's grant_op and
   * the host reads /pair/first-contact-grant/{grant_op}?recipient=. Absent: today's id.
   */
  /**
   * With `recipient`: the node's first-contact grant for this client's budget operation
   * (`id`; empty = the current one), approved on another owner device or at the box console.
   * `maxMsat` binds the exact cap the app asked to have approved.
   */
  firstContactStatus(id: string, recipient?: string, maxMsat?: number): Promise<OwnerContactApproval>;
  firstContactCancel(id: string): Promise<void>;
  wallet(): Promise<WalletOverview>;
  starterCurrent(nodeId: string): Promise<StarterStatus>;
  starterRequest(nodeId: string, requestId: string): Promise<StarterStatus>;
  /** Node-wide energy (genome N1). Call only when the overview lists `energy_v1`. */
  energy(span: EnergySpan): Promise<EnergyRead>;
  /** The node's membrane ring, newest first (genome N2). Only with `membrane_v1`. */
  membrane(limit?: number): Promise<MembraneRead>;
  /** Subscribe to live events; resolves to an unsubscribe. */
  onLive(handler: (event: LiveEvent) => void): Promise<() => void>;
  /**
   * The host's own check settled this Mac's open payment by one approval: what a
   * press on Check would have answered. Resolves to an unsubscribe.
   */
  onPaySettled?(handler: (said: PaySettled) => void): Promise<() => void>;
  /**
   * Ask the host to re-send the current `/ws` link state as a `link` live event.
   * Call it after `onLive` resolves: the socket may have opened before anyone listened.
   */
  liveLink(): Promise<LinkState | null>;
  // actions: spending ones are refused by the host outside the owner's spend window
  spendStatus(): Promise<SpendView>;
  /** The owner's one tap: open the short spend window, or ask the node for spend. */
  spendRequest(callPeerOrBudget?: string | number): Promise<SpendView>;
  spendLock(): Promise<SpendView>;
  /** Withdraw the pending request at the node, then forget it. */
  spendCancel(): Promise<SpendView>;
  /** Owner ticket creation, comparison and hardware-signed delegation. */
  addDevice(input: AddInput): Promise<AddView>;
  joinDevice(input: JoinInput): Promise<JoinView>;
  /** This device's hardware approvals: where the registration stands. */
  deviceKeyStatus(): Promise<DeviceView>;
  /** Create the enclave key, prove it with Touch ID, ask the owner once. */
  deviceKeyRegister(): Promise<DeviceView>;
  deviceKeyCancel(): Promise<DeviceView>;
  // Owner approval from an enrolled owner device (owner_device_approval_v1).
  // Contract, host duties and error mapping: src/control/ownerApproval.ts.
  /** Ask the node for an owner approval (any pairing). */
  approvalRequest(request: ApprovalRequest): Promise<ApprovalView>;
  /** This pairing's own request, as the node sees it now (404 → approval_unknown). */
  approvalStatus(opId: string): Promise<ApprovalView>;
  /** Requests this owner device may approve (never its own pairing's). Remote pairings only. */
  approvalsPending(): Promise<ApprovalView[]>;
  /** Approve with Touch ID: the host re-reads the op, checks `approvalMessage` is unchanged, signs it, posts it. */
  approvalApprove(opId: string, approvalMessage: string): Promise<ApprovalView>;
  /** Whether this pairing can approve, and the node's owner devices. */
  deviceKeys(): Promise<DeviceKeysView>;
  /** Node #696: approve this pairing's own weekly_budget with Touch ID (the box's only owner device); the host re-reads and checks the node's bytes first. */
  weeklySelfApprove(opId: string, approvalMessage: string): Promise<ApprovalView>;
  /**
   * Whether this device's signature of the named approval would bring a Touch ID sheet now, by the
   * host's own rule (the one that decides at signing). Optional: without it, every signature asks.
   */
  approvalPrompts?(kind: 'weekly_budget' | 'first_contact' | 'invite', budgetMsat?: number): Promise<boolean>;
  /** Node #696: after a weekly budget was approved, withdraw the console request and ask again inside it. */
  weeklyOpen(): Promise<SpendView>;
  /** Read only: the devices paired to the box (GET /pair), by name and day added. */
  pairedDevices(): Promise<PairedDevice[]>;
  /** Read only: this pairing's live weekly budget total in msat, or null without one. */
  weeklyFigure(): Promise<number | null>;
  /**
   * Node #818, called only from the composer's Send: approve this pairing's own
   * first_contact request (the box's only owner device), for exactly this
   * contact, cap and contact budget; resolves with the node's armed one-use grant.
   */
  firstContactSelfApprove(opId: string, approvalMessage: string, recipient: string, maxMsat: number, budgetMsat?: number): Promise<OwnerContactApproval>;
  /** The owner left the chat or changed the draft while that approval was being made: the host posts nothing after this. */
  firstContactSelfWithdraw(): Promise<void>;
  /** One contact's envelope, signed with Touch ID; null takes the host default. */
  /** The host names the contact in the Touch ID dialog from the node's own peer list. */
  relationApprove(peer: string, budgetMsat: number | null, perActMaxMsat: number | null): Promise<SpendView>;
  spendReconcile(): Promise<string>;
  /** H1 read-only history of this app's paid operations, optionally for one peer. */
  opList(peer?: string): Promise<OpList>;
  /** H2: end one of our call admissions (the host sends the one paid hangup, or none if the offer was unpaid). */
  opEndCall(callId: string, maxMsat?: number): Promise<OpView>;
  /** Repair exact host metadata, or acknowledge without releasing any fence. */
  opRepairCallIndex(indexId: string): Promise<string | null>;
  /**
   * A message pays inside the owner's budget with no prompt. `firstContactMsat`
   * is the owner's one-time OK for someone not yet budgeted, with their budget.
   */
  send(recipient: string, isRoom: boolean, plaintext: string, maxMsat: number, maxRecipientMsat?: Record<string, number>, firstContactMsat?: number): Promise<SendReceipt>;
  /**
   * Retry a paid, undelivered message through its own journal record. Without
   * `approvedMsat` it pays nothing new (the node is capped at zero; the host
   * answers `retry_needs_admission` with the price still due); with it, the
   * owner approved that all-in price and the node pays at most that.
   */
  retry(recipient: string, plaintext: string, approvedMsat?: number): Promise<SendReceipt>;
  /** Stop retrying the paid, undelivered message `pendingId` names. Dispatches nothing. */
  dismissUndelivered(pendingId: string): Promise<string>;
  /** Read-only: what the box's budget book records about one payment. Moves no money. */
  paymentOutcome(pendingId: string): Promise<PaymentOutcome>;
  // budgets (B2): numbers the host keeps; the approval itself stays in host memory
  budgetStatus(): Promise<BudgetView>;
  /** The owner's one approval for a daily total. Lowering an open one needs no new approval. */
  budgetApprove(ceilingMsat: number, preset: PresetId): Promise<BudgetView>;
  /** Set or lower a budget within the daily total; 0 forgets the contact. */
  budgetSet(target: string, room: boolean, limitMsat: number): Promise<BudgetView>;
  budgetPause(): Promise<BudgetView>;
  budgetResume(): Promise<BudgetView>;
  roomQuote(roomId: string): Promise<RoomQuote>;
  invoiceCreate(amountMsat: number, note: string, words?: boolean): Promise<InvoiceView>;
  invoiceAmount(bolt11: string): Promise<InvoiceAmount>;
  /** Read only: whether an invoice we issued was paid to this node. */
  invoiceStatus(bolt11: string): Promise<InvoiceStatus>;
  /** Read only: the box's own payment record for each of these invoices, in order. */
  paymentRecords(bolt11: string[]): Promise<PaymentRecord[]>;
  pay(bolt11: string, amountMsat: number, maxMsat: number): Promise<PaymentReceipt>;
  /** One Touch ID approval for exactly this invoice; the box pays it (payOnce.ts). */
  payOnce?(bolt11: string, amountMsat: number, maxMsat: number, who?: PayWho): Promise<PaymentReceipt>;
  keysend(destPubkey: string, amountMsat: number, memo: string | null, maxMsat: number): Promise<PaymentReceipt>;
  inviteCreate(invitee: string, addr: string, hours: number): Promise<InviteView>;
  inviteRedeem(invite: string): Promise<RedeemView>;
  /** Node #821, first press: the box states the invite act; nothing changes there. */
  inviteOwnAsk(request: InviteOwnRequest): Promise<InviteOwnAsk>;
  /** Node #821, second press: Touch ID signs exactly what was shown, and the box carries it out. */
  inviteOwnApprove(opId: string, approvalMessage: string, asked: InviteOwnAsked): Promise<InviteOwnDone>;
  /** The box's own invites that nobody has used yet, newest first, each with its link. A read. */
  invitesOpen(): Promise<OpenInvite[]>;
  /** An approved invite act whose answer was lost: what the box lists now settles it (reads only). */
  inviteOwnSettle(opId: string, asked: InviteOwnAsked, signed: { peer: string; address: string; expiry_unix: number; invite: string }): Promise<InviteOwnDone>;
  filePrice(): Promise<PaymentQuote>;
  fileSend(recipient: string, filename: string, mimeType: string, dataB64: string, maxMsat: number, firstContactMsat?: number): Promise<FileReceipt>;
  /** Read-only: a received voice note (kind 200, audio/*) by its message id. Never pays. */
  voiceNote(messageId: string): Promise<VoiceBlob>;
  /** Read-only: any received kind-200 file by message id. Never pays. Refuses over 1.4 MB. */
  fileFetch(messageId: string): Promise<VoiceBlob>;
  /** Fetch then save via the native dialog (user path only). Never auto-saves. */
  fileSave(messageId: string): Promise<FileSaveResult>;
  /** Read-only: what calling this contact costs. */
  callQuote(peer: string): Promise<CallQuote>;
  /** Validate the admission for local teardown without releasing it. */
  closeCallAdmission(operationId: string, peer: string, callId: string): Promise<void>;
  /** One paid call signal (kinds 400-403) under the message budget rules; a node-routed offer carries the agreed minutes. */
  callSignal(peer: string, kind: number, plaintext: string, maxMsat: number, minutes?: MinutesConsent, maxHangupMsat?: number, told?: ToldMost): Promise<CallReceipt>;
  /** An answer or a declined hangup to a ringing call as a free reply: zero cap, no grant; refused unless both nodes take free replies. */
  callFreeReply(peer: string, kind: number, plaintext: string): Promise<CallReceipt>;
  /** M6: one call's paid interval and reservation at the node; null once the node no longer lists it. Read-only. */
  callStatus(peer: string, callId: string): Promise<CallStatus | null>;
  /** M6: pay block `seq` (one minute) of an outgoing call; the host takes the amount from the node's reservation. */
  callBlock(peer: string, callId: string, seq: number): Promise<CallReceipt>;
  /** M6: the host checks the node's hold against the agreed minutes (hangs up above them); with an amount, the owner confirms that hold. */
  callHold(peer: string, callId: string, confirmReservedMsat: number | null): Promise<CallStatus>;
  /** `call_go_on`: renew this call's hold once by `minutes` (the owner's press); true when the node did. */
  callGoOn(peer: string, callId: string, minutes: number): Promise<boolean>;
  // AI track: the host reads through its broker; a remote model gets only a body the owner saw
  aiRead(topic: AiTopic, sinceMs: number | null, assistant?: AssistantId): Promise<TopicRead>;
  aiLocalTurn(assistant: AssistantId, question: string, draftText: string): Promise<LocalTurn>;
  aiWatchPoll(assistant: AssistantId, watch: WatchSample, revision: string | null): Promise<WatchUpdate | null>;
  aiThread(assistant: AssistantId, thread: ThreadRequest): Promise<AssistantThread>;
  aiProviders(): Promise<ProviderView[]>;
  /** Prepare, never send. */
  aiDisclose(provider: ProviderKind, topic: AiTopic, sinceMs: number | null, preset: Preset, question: string, assistant?: AssistantId): Promise<Disclosure>;
  /** Send the prepared body, once. Takes the id only. */
  aiSend(disclosureId: string): Promise<RemoteAnswer>;
  aiCancel(disclosureId: string): Promise<boolean>;
  /** Probe loopback for a local model server (Ollama / llama.cpp). */
  aiLocalStatus(port?: number | null): Promise<LocalStatus>;
  /** Pick an Own-tier model on loopback. Remotes stay off. */
  aiLocalSelect(model: string, port?: number | null): Promise<ProviderView[]>;
  /** Clear the Own model pick; answers fall back to rules. */
  aiLocalClear(): Promise<ProviderView[]>;
}

export const LIVE_EVENT = 'node-live';
/** The host's own check of an open payment by one approval (`pay_once_watch`). */
export const PAY_ONCE_SETTLED_EVENT = 'pay-once-settled';
/** What that check answered, as a press on Check would have. */
export type PaySettled = ({ ok: true; value: string } | { ok: false; error: ActionError }) & {
  /** The host record the check was about (`pay_once_watch`). */
  pending_id?: string;
  /** The box that record belongs to. */
  node_id?: string | null;
};

const wordsSaid = (words?: boolean) => (words ? { words_confirmed: true } : {});

/** A box's id as the host writes it when it only names it (`node_id_fingerprint`). */
const boxFingerprint = (id: string) => `${id.slice(0, 8)}…${id.slice(-8)}`;
export const hostSource: Source = {
  mode: 'node',
  nodeStatus: () => invoke<NodeStatus>('node_status'),
  nodeUnlock: () => invoke<void>('node_unlock'),
  nodeUnlockPassword: (password) => invoke<void>('node_unlock_password', { password }),
  nodeUnlockRemember: (remember) => invoke<void>('node_unlock_remember', { remember }),
  pairingStatus: () => invoke<PairingView>('pairing_status'),
  trustAcknowledge: (node_id, remote, legacy) => invoke<boolean>('trust_acknowledge', { node_id, remote, legacy }),
  pairingRetry: () => invoke<PairingView>('pairing_retry'),
  remoteAccessForget: async (asked, box) => {
    await (asked === true ? invoke<void>('remote_access_forget', { confirmed: true }) : invoke<void>('remote_access_forget'));
    forgetCosts(box);
  },
  remoteAccessPreview: (link) => invoke<RemotePreviewView>('remote_access_preview', { link }),
  remoteAccessImport: async (link) => {
    try { return await invoke<RemoteImportView>('remote_access_connect', { link }); }
    catch (error) {
      // Preserve desktop first-owner setup and the next-start switch away
      // from a local sidecar. Live remote replacement always uses connect.
      if (!isMobilePlatform() && error && typeof error === 'object' && 'kind' in error) {
        const localSelected = error.kind === 'busy' && !(await invoke<PairingView>('pairing_status')).remote;
        if (error.kind === 'unclaimed' || localSelected) {
          return invoke<RemoteImportView>('remote_access_import', { link });
        }
      }
      throw error;
    }
  },
  // Once the host has taken the new box, the old one can only be used after being paired anew: what this
  // device kept of it goes. Before that, or when it is the same box paired again, everything stays.
  remoteAccessReplace: async (link) => {
    const now = await invoke<RemoteImportView>('remote_access_connect', { link });
    for (const box of costBoxes()) if (boxFingerprint(box) !== now.node_id_fingerprint) forgetCosts(box);
    return now;
  },
  nodeSetupLocal: (confirmed) => invoke<void>('node_setup_local', { confirmed }),
  appQuit: () => invoke<void>('app_quit'),
  boxStartAgain: () => invoke<void>('box_start_again'),
  nodeRepairInitialized: (confirmed) => invoke<void>('node_repair_initialized', { confirmed }),
  nodeRepairPriceFloor: (confirmed) => invoke<void>('node_repair_price_floor', { confirmed }),
  identityRestore: (mnemonic) => invoke<RestoreOutcome>('identity_restore', { mnemonic }),
  fundState: (words) => invoke<FundState | null>('fund_state', words ? wordsSaid(words) : undefined),
  fundStart: (sats, words, end, add) => invoke<FundState>('fund_start', { funding_amount_sats: sats, ...wordsSaid(words), ...(end ? { end: true } : {}), ...(add !== undefined ? { add_sats: add } : {}) }),
  fundingAddress: (words) => invoke<FundingAddress>('funding_address', words ? wordsSaid(words) : undefined),
  nodeOverview: () => invoke<NodeOverview>('node_overview'),
  peers: () => invoke<Peer[]>('peers_list'),
  rooms: () => invoke<Room[]>('rooms_list'),
  roomMembers: (roomId) => invoke<string[]>('room_members', { room_id: roomId }),
  messages: (peer, before) => invoke<Message[]>('messages_list', { peer, before: before ?? null }),
  messageDelivery: (operationId, messageId) => invoke<LiveEvent | null>('message_delivery', { operation_id: operationId, message_id: messageId }),
  roomThread: (room, before, limit) => invoke<Message[]>('room_thread', { room, before: before ?? null, limit: limit ?? null }),
  priceQuote: (peer) => invoke<PriceQuote>('price_quote', { peer: peer ?? null }),
  firstContactQuote: (peer) => invoke<FirstContactQuote>('first_contact_quote', { peer }),
  introductionMine: () => invoke<Introduction>('introduction_mine'),
  inviteAddressMine: () => invoke<string | null>('invite_address_mine'),
  tailscaleState: () => invoke<TailscaleState | null>('tailscale_state'),
  contactReach: (peer) => invoke<ContactReach | null>('contact_reach', { peer }),
  tailscaleOpenApp: () => invoke<void>('tailscale_open_app'),
  tailscaleOpenDownload: () => invoke<void>('tailscale_open_download'),
  accountFirstName: () => invoke<string | null>('account_first_name'),
  introductionRead: (text) => invoke<Introduction>('introduction_read', { text }),
  introductionOpen: (text, allowLocal) => invoke<Introduction>('introduction_open', { text, allow_local: allowLocal }),
  frontDoorMine: () => invoke<FrontDoor>('front_door_mine'),
  frontDoorRead: (text) => invoke<FrontDoor>('front_door_read', { text }),
  frontDoorOpen: (text, allowLocal) => invoke<FrontDoor>('front_door_open', { text, allow_local: allowLocal }),
  frontDoorPublish: (fields) =>
    invoke<FrontDoor>('front_door_publish', {
      fields: {
        display_name: fields.display_name,
        tagline: fields.tagline ?? '',
        about: fields.about ?? '',
        kind: fields.kind ?? null,
        admission_msat: fields.admission_msat ?? null,
        message_msat: fields.message_msat ?? null,
        page_msat: fields.page_msat ?? null,
        avatar: fields.avatar ?? null,
        media: fields.media ?? [],
        cv: fields.cv ?? null,
        links: fields.links ?? [],
      },
    }),
  frontDoorHashBytes: (bytesB64) => invoke<string>('front_door_hash_bytes', { bytes_b64: bytesB64 }),
  porchQuote: (peer, path) => invoke<PaymentQuote>('porch_quote', { peer, path }),
  porchRead: (peer, path, maxMsat) => invoke<PorchRead>('porch_read', { peer, path, max_msat: maxMsat }),
  porchCards: () => invoke<PorchCard[]>('porch_cards'),
  sponsorStatus: () => invoke<SponsorStatus>('sponsor_status'),
  sponsorOffer: () => invoke<Introduction>('sponsor_offer'),
  sponsorCandidate: (request) => invoke<SponsorCandidate>('sponsor_candidate', { request }),
  sponsorOwnerApproval: (candidate, code) => invoke<SponsorOwnerApproval>('sponsor_owner_approval', { candidate, code }),
  sponsorReconcile: (introId) => invoke<void>('sponsor_reconcile', { intro_id: introId }),
  sponsorCancel: (introId) => invoke<void>('sponsor_cancel', { intro_id: introId }),
  sponsorRequest: (text, words) => invoke<FundingAsk>('sponsor_request', { text, ...wordsSaid(words) }),
  sponsorRequestStatus: (paymentHash) => invoke<FundingStatus>('sponsor_request_status', { payment_hash: paymentHash }),
  firstContactRequest: (recipient, maxMsat, budgetMsat) => invoke<OwnerContactApproval | null>('first_contact_request', { recipient, max_msat: maxMsat, contact_budget_msat: budgetMsat ?? null }),
  firstContactStatus: (id, recipient, maxMsat) => invoke<OwnerContactApproval>('first_contact_status', { id, recipient: recipient ?? null, max_msat: maxMsat ?? null }),
  firstContactCancel: (id) => invoke<void>('first_contact_cancel', { id }),
  wallet: () => invoke<WalletOverview>('payments_overview'),
  starterCurrent: (nodeId) => invoke<StarterStatus>('starter_current', { node_id: nodeId }),
  starterRequest: (nodeId, requestId) => invoke<StarterStatus>('starter_request', { node_id: nodeId, request_id: requestId }),
  energy: (span) => invoke<EnergyRead>('energy_read', { span }),
  membrane: (limit) => invoke<MembraneRead>('membrane_read', { limit: limit ?? null }),
  onLive: (handler) => listen<LiveEvent>(LIVE_EVENT, (e) => handler(e.payload)),
  onPaySettled: (handler) => listen<PaySettled>(PAY_ONCE_SETTLED_EVENT, (e) => handler(e.payload)),
  liveLink: () => invoke<LinkState | null>('live_link'),
  // Keep request_id and granted_op exactly as returned by the host.
  spendStatus: () => invoke<SpendView>('spend_status'),
  spendRequest: (proposal) => proposal === undefined
    ? invoke<SpendView>('spend_request')
    : invoke<SpendView>('spend_request', typeof proposal === 'string' ? { call_peer: proposal } : { budget_msat: proposal }),
  spendLock: () => invoke<SpendView>('spend_lock'),
  spendCancel: () => invoke<SpendView>('spend_cancel'),
  addDevice: input => invoke<AddView>('add_device', { input }),
  joinDevice: input => invoke<JoinView>('join_device', { input }),
  deviceKeyStatus: () => invoke<DeviceView>('device_key_status'),
  deviceKeyRegister: () => invoke<DeviceView>('device_key_register'),
  approvalRequest: (request) => invoke<ApprovalView>('owner_approval_request', { request }),
  approvalStatus: (opId) => invoke<ApprovalView>('owner_approval_status', { opId }),
  approvalsPending: () => invoke<ApprovalView[]>('owner_approvals_pending'),
  approvalApprove: (opId, approvalMessage) => invoke<ApprovalView>('owner_approval_approve', { opId, approvalMessage }),
  deviceKeys: () => invoke<DeviceKeysView>('owner_device_keys'),
  weeklySelfApprove: (opId, approvalMessage) => invoke<ApprovalView>('weekly_budget_self_approve', { opId, approvalMessage }),
  // A host without the rule's command (no prompt-free signing) asks every time: say Touch ID.
  // A first contact is answered for its contact budget: without one the host says a prompt will come.
  approvalPrompts: (kind, budgetMsat) => invoke<boolean>('approval_prompts', { kind, budgetMsat: budgetMsat ?? null }).then((v) => v !== false, () => true),
  weeklyOpen: () => invoke<SpendView>('weekly_budget_open'),
  pairedDevices: () => invoke<PairedDevice[]>('paired_devices'),
  weeklyFigure: () => invoke<number | null>('weekly_budget_figure'),
  firstContactSelfApprove: (opId, approvalMessage, recipient, maxMsat, budgetMsat) =>
    invoke<OwnerContactApproval>('first_contact_self_approve', { opId, approvalMessage, recipient, maxMsat, budgetMsat: budgetMsat ?? null }),
  firstContactSelfWithdraw: () => invoke<void>('first_contact_self_withdraw'),
  deviceKeyCancel: () => invoke<DeviceView>('device_key_cancel'),
  relationApprove: (peer, budgetMsat, perActMaxMsat) =>
    invoke<SpendView>('relation_approve', { peer, budget_msat: budgetMsat, per_act_max_msat: perActMaxMsat }),
  spendReconcile: () => invoke<string>('spend_reconcile'),
  opList: (peer) => invoke<OpList>('op_list', { peer: peer ?? null }),
  opEndCall: (callId, maxMsat) => invoke<OpView>('op_end_call', { call_id: callId, ...(maxMsat === undefined ? {} : { max_msat: maxMsat }) }),
  opRepairCallIndex: (indexId) => invoke<string | null>('op_repair_call_index', { index_id: indexId }),
  send: (recipient, isRoom, plaintext, maxMsat, maxRecipientMsat, firstContactMsat) =>
    invoke<SendReceipt>('message_send', { recipient, is_room: isRoom, plaintext, max_msat: maxMsat, max_recipient_msat: maxRecipientMsat ?? null, first_contact_msat: firstContactMsat ?? null }),
  retry: (recipient, plaintext, approvedMsat) => invoke<SendReceipt>('message_retry', { recipient, plaintext, approved_msat: approvedMsat ?? null }),
  dismissUndelivered: (pendingId) => invoke<string>('spend_dismiss_undelivered', { pending_id: pendingId }),
  paymentOutcome: (pendingId) => invoke<PaymentOutcome>('payment_outcome', { pending_id: pendingId }),
  budgetStatus: () => invoke<BudgetView>('budget_status'),
  // Approval responses include request_id; forward the complete view unchanged.
  budgetApprove: (ceilingMsat, preset) => invoke<BudgetView>('budget_approve', { ceiling_msat: ceilingMsat, preset }),
  budgetSet: (target, room, limitMsat) => invoke<BudgetView>('budget_set', { target, room, limit_msat: limitMsat }),
  budgetPause: () => invoke<BudgetView>('budget_pause'),
  budgetResume: () => invoke<BudgetView>('budget_resume'),
  roomQuote: (roomId) => invoke<RoomQuote>('room_quote', { room_id: roomId }),
  invoiceCreate: (amountMsat, note, words) => invoke<InvoiceView>('invoice_create', { amount_msat: amountMsat, note, expiry_secs: null, ...wordsSaid(words) }),
  invoiceAmount: (bolt11) => invoke<InvoiceAmount>('invoice_amount', { bolt11 }),
  invoiceStatus: (bolt11) => invoke<InvoiceStatus>('invoice_status', { bolt11 }),
  paymentRecords: (bolt11) => invoke<PaymentRecord[]>('payment_records', { bolt11 }),
  pay: (bolt11, amountMsat, maxMsat) => invoke<PaymentReceipt>('payment_pay', { bolt11, amount_msat: amountMsat, max_msat: maxMsat }),
  payOnce: (bolt11, amountMsat, maxMsat, who) => invoke<PaymentReceipt>('payment_pay_once', { bolt11, amount_msat: amountMsat, max_msat: maxMsat, ...who }),
  keysend: (destPubkey, amountMsat, memo, maxMsat) =>
    invoke<PaymentReceipt>('payment_keysend', { dest_pubkey: destPubkey, amount_msat: amountMsat, memo, max_msat: maxMsat }),
  inviteCreate: (invitee, addr, hours) => invoke<InviteView>('invite_create', { invitee, addr, hours }),
  inviteRedeem: (invite) => invoke<RedeemView>('invite_redeem', { invite }),
  inviteOwnAsk: (request) => invoke<InviteOwnAsk>('invite_own_ask', request.kind === 'create'
    ? { kind: 'create', invitee: request.invitee, addr: request.addr, hours: request.hours }
    : request.kind === 'accept' ? { kind: 'accept', invite: request.invite } : { kind: 'cancel', invite_id: request.invite_id }),
  // The page picks only the sheet's fixed wording; its code and date come from the box's signed lines.
  inviteOwnApprove: (opId, approvalMessage, asked) => invoke<InviteOwnDone>('invite_own_approve', { op_id: opId, approval_message: approvalMessage, asked, lang: language() }),
  invitesOpen: () => invoke<OpenInvite[]>('invites_open'),
  inviteOwnSettle: (opId, asked, signed) => invoke<InviteOwnDone>('invite_own_settle', { op_id: opId, asked, signed }),
  filePrice: () => invoke<PaymentQuote>('file_price'),
  fileSend: (recipient, filename, mimeType, dataB64, maxMsat, firstContactMsat) =>
    invoke<FileReceipt>('file_send', { recipient, filename, mime_type: mimeType, data_b64: dataB64, max_msat: maxMsat, first_contact_msat: firstContactMsat ?? null }),
  voiceNote: (messageId) => invoke<VoiceBlob>('voice_note_fetch', { message_id: messageId }),
  fileFetch: (messageId) => invoke<VoiceBlob>('file_fetch', { message_id: messageId }),
  fileSave: (messageId) => invoke<FileSaveResult>('file_save', { message_id: messageId }),
  callQuote: (peer) => invoke<CallQuote>('call_quote', { peer }),
  closeCallAdmission: (operationId, peer, callId) => invoke<void>('op_close_call', { operation_id: operationId, peer, call_id: callId }),
  callFreeReply: (peer, kind, plaintext) => invoke<CallReceipt>('call_free_reply', { peer, kind, plaintext }),
  callSignal: (peer, kind, plaintext, maxMsat, minutes, maxHangupMsat, told) => invoke<CallReceipt>('call_signal', { peer, kind, plaintext, max_msat: maxMsat, ...(told ? { told } : {}), ...(minutes ? { minutes } : {}), ...(maxHangupMsat !== undefined ? { max_hangup_msat: maxHangupMsat } : {}) }),
  callStatus: (peer, callId) => invoke<CallStatus | null>('call_status', { peer, call_id: callId }),
  callBlock: (peer, callId, seq) => invoke<CallReceipt>('call_block', { peer, call_id: callId, seq }),
  callHold: (peer, callId, confirmReservedMsat) => invoke<CallStatus>('call_hold', { peer, call_id: callId, ...(confirmReservedMsat === null ? {} : { confirm_reserved_msat: confirmReservedMsat }) }),
  callGoOn: (peer, callId, minutes) => invoke<boolean>('call_go_on', { peer, call_id: callId, minutes }),
  aiRead: (topic, sinceMs, assistant) => invoke<TopicRead>('ai_read', { topic, since_ms: sinceMs, ...(assistant ? { assistant } : {}) }),
  aiLocalTurn: (assistant, question, draftText) => invoke<LocalTurn>('ai_read', { assistant, local_turn: { question, draft_text: draftText } }),
  aiWatchPoll: (assistant, sample, revision) => invoke<WatchUpdate | null>('ai_read', { assistant, watch: { sample, revision } }),
  aiThread: (assistant, thread) => invoke<AssistantThread>('ai_read', { assistant, thread }),
  aiProviders: () => invoke<ProviderView[]>('ai_providers'),
  aiDisclose: (provider, topic, sinceMs, preset, question, assistant) =>
    invoke<Disclosure>('ai_disclose', { provider, topic, since_ms: sinceMs, preset, question, ...(assistant ? { assistant } : {}) }),
  aiSend: (disclosureId) => invoke<RemoteAnswer>('ai_send', { disclosure_id: disclosureId }),
  aiCancel: (disclosureId) => invoke<boolean>('ai_cancel', { disclosure_id: disclosureId }),
  aiLocalStatus: (port) => invoke<LocalStatus>('ai_local_status', { port: port ?? null }),
  aiLocalSelect: (model, port) =>
    invoke<ProviderView[]>('ai_local_select', { model, port: port ?? null }),
  aiLocalClear: () => invoke<ProviderView[]>('ai_local_clear'),
};

/** Running inside the Tauri host (vs. a plain browser tab on the Vite server). */
export const inHost = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export type SampleStart = 'shell' | 'first-run';

/**
 * Dev mode: sample data when there is no host (a browser on `npm run dev`), or
 * when the URL asks for it (`?sample`, `?sample=first-run`). Never in a release
 * bundle unless there is also no host, which a release never lacks.
 */
export function sampleRequest(search: string, hosted: boolean, dev: boolean): SampleStart | null {
  const params = new URLSearchParams(search);
  const asked = params.get('sample') ?? params.get('mock');
  if (asked !== null && (dev || !hosted)) return asked === 'first-run' ? 'first-run' : 'shell';
  if (!hosted) return 'shell';
  return null;
}

import type { BreakerStatus } from './ownerApproval';
// Shapes the host's read commands return. Each mirrors a `bitsov_app::control`
// struct (src-tauri/src/control.rs), which mirrors the pinned node route
// (rc9, with rc7 compatibility). No token, key, preimage or ciphertext is in any of them.

/** `peers_list` — `GET /peers`. Contacts are private local knowledge, not an allow-list. */
export type Peer = {
  /** Optional node-reported Ed25519 contact to Lightning identity mapping. A claim: never names who an invoice pays. */
  ln_pubkey?: string | null;
  /** The contact's Lightning key as the box proved it (their identity signed it, it signed their identity). Absent when not proven. */
  proven_ln_pubkey?: string | null;
  node_id: string;
  addr: string | null;
  label: string | null;
  connected: boolean;
  fingerprint: string | null;
  /** Their node takes mesh-meeting legs (connected, advertising `call_meeting_v1`). */
  meetings?: boolean;
  /** Their node checks room bindings (connected, advertising `room_binding_v1`). */
  rooms?: boolean;
  /** Our node holds an E2EE session with them (`GET /sessions`). */
  session?: boolean;
  /** Their node answers porch reads (connected, advertising `porch_read_v1`). */
  porch?: boolean;
  /** Their node takes a free answer or declined hangup to its ringing call (connected, advertising `call_reply_free_v1`). */
  free_replies?: boolean;
};

/** `rooms_list` — `GET /rooms`. */
export type Room = {
  id: string;
  name: string;
  created_by: string | null;
  /** ISO 8601. */
  created_at: string | null;
};

/** `messages_list` — `GET /messages?peer=…`. Timestamps are unix milliseconds. */
export type Message = {
  id: string;
  kind: number;
  sender: string;
  /** Hex node id, room UUID, or `broadcast`. */
  recipient: string;
  timestamp: number;
  plaintext: string | null;
  payment_amount_msat: number | null;
  /** Room thread (`room_thread`) only: our one room message, each member's copy. */
  copies?: RoomCopy[];
  /** Host-bound admission at live receive time; null means no current binding. */
  admission_operation_id?: string | null;
};

/** One member's copy of our own room message (genome `RoomCopy`). */
export type RoomCopy = { recipient: string; id: string; payment_amount_msat: number | null };

/**
 * `price_quote`. `own_msat` is what *this* node charges for a text message.
 * Reaching a peer costs the peer's price; `peer_msat` is set only when the node
 * holds that peer's pricing table.
 */
export type PriceQuote = {
  /** Host refuses to promise an all-in message cap on an older node. */
  send_unavailable?: string | null;
  max_routing_fee_msat?: number;
  kind: number;
  own_msat: number;
  peer_msat: number | null;
  peer_age_secs: number | null;
  peer_stale: boolean;
};

/**
 * `first_contact_quote`: a stranger's own signed price before anything is
 * paid (genome `first_contact_grant_v1`). Admission is paid once; the message
 * price is for this first message; the total is the cap the owner confirms.
 */
export type FirstContactQuote = {
  max_routing_fee_msat?: number;
  recipient: string;
  admission_msat: number;
  message_msat: number;
  total_msat: number;
  /** Unix seconds (≤ 60 s ahead). */
  expires_at: number;
};

/**
 * K1 slice 1: an introduction (door card), read and verified by the host:
 * a node key, where to reach it and its current prices, signed by that key,
 * valid ten minutes. Never admission. The prices are the card's signed
 * snapshot for display; before anything is paid the composer asks the node's
 * own fresh quote and the owner confirms that total.
 */
export type Introduction = {
  node_id: string;
  network: string;
  /** BitSov peer endpoint, host:port. */
  endpoint: string;
  /** `local`: a private-network address the reader must choose to allow. */
  reach: 'public' | 'local';
  admission_msat: number;
  message_msat: number;
  /** Unix seconds. */
  issued_at: number;
  expires_at: number;
  /** `bitsov://introduce#…` */
  link: string;
  /** K1 slice 2: a verified starter-bitcoin offer riding with the card. */
  starter?: Starter;
  /** The card with its offer, for the QR and a funding request. */
  offer_link?: string;
};

/**
 * K1 slice 2: starter bitcoin. The inviter's node pays a small, capped gift
 * into the newcomer's own node. It is the newcomer's balance, never
 * admission: every message still pays.
 */
export type Starter = { gift_msat: number; expires_at: number };

export type SponsorStatus = {
  enabled: boolean;
  gift_msat: number;
  fee_msat: number;
  purse_msat: number;
  purse_used_msat: number;
  kits_per_day: number;
  kits_today: number;
  kits?: SponsorKit[];
};

/** A newcomer's request, frozen by the sponsor's node for review. */
export type SponsorCandidate = {
  intro_id: string;
  payment_hash: string;
  newcomer: string;
  gift_msat: number;
  fee_max_msat: number;
  code: string;
  expires_at: number;
};

export type SponsorOwnerApproval = { owner_command: string };
export type SponsorKit = {
  intro_id: string;
  gift_msat: number;
  fee_msat: number;
  candidate: { newcomer: string; payment_hash: string; code: string } | null;
  state: 'offered' | 'candidate' | 'paying' | 'funded' | 'unknown' | 'failed' | 'cancelled' | 'expired';
  paid_msat: number;
  fee_paid_msat: number;
};

/** What the newcomer shows the sponsor, in person. */
export type FundingAsk = {
  request: string;
  code: string;
  sponsor: string;
  amount_msat: number;
  payment_hash: string;
  expires_at: number;
};

export type FundingStatus = { payment_hash: string; state: 'waiting' | 'received'; amount_msat: number };

export type Channel = {
  channel_id: string;
  peer_pubkey: string;
  capacity_msat: number;
  local_balance_msat: number;
  remote_balance_msat: number;
  active: boolean;
};

/** `payments_overview`. */
export type WalletOverview = {
  /** Legacy node-reported aggregate; not a claim of spendability. */
  balance_msat: number;
  /** Sum of active channels' outbound capacity. Not a partition of `balance_msat`. */
  lightning_outbound_msat: number;
  /** Optional measured categories in sats. Missing/null means unknown, not zero.
   * These overlap and are not an additive partition of balance_msat. */
  lightning_spendable_sats?: number | null;
  onchain_spendable_sats?: number | null;
  onchain_total_sats?: number | null;
  onchain_pending_sats?: number | null;
  anchor_reserve_sats?: number | null;
  closing_sats?: number | null;
  contested_sats?: number | null;
  channels: Channel[];
  /**
   * Who the box says it may have a channel with: how many it names, and whether one of them
   * is a hub it is switched on for. Missing means the box did not say (an older box, or no
   * answer): not known, never "nobody".
   */
  channel_partners?: ChannelPartners | null;
};

/**
 * `beyond_names`: the box is not held to the names (it already has a channel, or it says that
 * it takes a channel with anyone), so naming nobody is not "cannot send". Absent when false.
 */
export type ChannelPartners = { named: number; hub: boolean; beyond_names?: boolean };

/** `node_overview` — `GET /status`, projected. */
export type NodeReadiness = {
  money_ready: boolean;
  state: string;
  retry_attempt: number;
  retry_after_secs: number | null;
  events: { sequence: number; timestamp: number; state: string; money_ready: boolean }[];
};

export type NodeOverview = {
  /** This box's own Lightning node key; absent when the box does not say. */
  lightning_node_pubkey?: string | null;
  chain_view?: { explorer_default?: boolean; trust_level: string } | null;
  money_ready?: boolean | null;
  readiness?: NodeReadiness | null;
  node_id: string;
  status: string;
  version: string | null;
  connected_peers: number;
  e2ee_sessions: number;
  pending_deliveries: number;
  lightning_available: boolean;
  block_height: number | null;
  uptime_secs: number;
  lightning_backend: string | null;
  chain_backend: string | null;
  /** Known node capabilities (`energy_v1`, `membrane_v1`, `call_meeting_v1`, `room_binding_v1`, `porch_read_v1`, `porch_quote_v1`, `front_door_v1`, `owner_device_approval_v1`, `owner_device_approval_breaker_reset_v1`, `starter_channel_request_v1`, `call_continuity_v1`, `call_reply_free_v1`, `standing_allowance_v1`, `call_hold_renew_v1`, `owner_device_approval_weekly_budget_v1`, `owner_device_approval_weekly_budget_self_v1`, `relation_envelope_id_v1`); absent or empty on rc7. */
  capabilities?: string[];
  /** UDP port of the node's own STUN responder (`[calls] stun_listen`); absent when off. */
  stun_port?: number | null;
  /** Validated `stun:host:port` from owner-only `/status`; absent without a known source. */
  stun_url?: string | null;
  /** Own responder or the owner's configured server; absent when neither is available. */
  stun_source?: 'own' | 'configured' | null;
  /** Node-reported Bitcoin network, with local LDK config fallback; absent when unknown. */
  network?: string | null;
  /** Where the node's seed lives (node REMOTE-SIGNER.md §2); absent from older nodes. */
  custody_mode?: CustodyMode | null;
  /** Allowlisted box report before host relabelling; not proof of local custody. */
  reported_custody_mode?: CustodyMode | null;
  /** The node's call limit (`[calls] max_call_minutes`, 1-240) a new call reserves against; absent from older nodes. */
  max_call_minutes?: number | null;
  /** The most minutes one call may last in all: from this app's own box's settings, or the app for real bitcoin's own 60; else absent. */
  max_renewed_call_minutes?: number | null;
  /** The starter hub's node id as the app's build configures it (the box's `starter.hub_node_id`); absent: none known. */
  starter_hub_node_id?: string | null;
  /** The running box's own release from owner `/status` (`0.3.0-rc25`); absent when it does not say. */
  node_version?: string | null;
  /** Unix ms when the host read it. */
  read_at: number;
};

export type CustodyMode =
  | 'local_seed'
  | 'encrypted_seed'
  | 'hosted_custody'
  | 'money_signer'
  | 'remote_signer';

// ---- organism reads (genome N1 / N2) ------------------------------------------
// Mirrors `bitsov_app::control` EnergyRead / MembraneRead. Local reads of the
// node's own ledger: counterparty ids only, never a hash, preimage or payload.

export type EnergySpan = '1h' | '24h' | '7d';

/** One bucket; a bucket with nothing in it is absent (a gap, not a zero). */
export type EnergyBucket = { start_ms: number; in_msat: number; out_msat: number };

export type EnergyRead = {
  window: EnergySpan;
  as_of_ms: number;
  bucket_ms: number;
  buckets: EnergyBucket[];
  counterparties: { kind: 'peer' | 'room'; id: string; in_msat: number; out_msat: number; in_count: number; out_count: number }[];
  totals: { in_msat: number; out_msat: number; in_count: number; out_count: number };
  truncated: boolean;
};

/** One admission decision at a payment gate, as the node reports it. */
export type MembraneEvent = {
  seq: number;
  at: number;
  direction: 'inbound' | 'outbound';
  verdict: 'admitted' | 'refused';
  code: string;
  kind: number | null;
  /** Only when the node verified the sender before deciding. */
  counterparty: string | null;
  first_contact: boolean;
  required_msat: number | null;
  paid_msat: number | null;
  cap_msat: number | null;
};

/** Host sums of genome #96's 24 UTC-hour buckets. Decimal strings avoid JS rounding. */
export type RefusalCount = { count: string; at_least: boolean };
export type PrePaymentRefusals = {
  hour_start_ms: number | null;
  rows: { reason: PrePaymentReason; hour: RefusalCount | null; day: RefusalCount }[];
};
export type PrePaymentReason =
  | 'session_before_payment' | 'delivery_before_payment' | 'price_before_payment'
  | 'peer_exchange_before_payment' | 'lightning_info_before_payment' | 'gossip_before_payment'
  | 'invoice_error_before_payment' | 'admission_required';

export type MembraneRead = {
  capacity: number;
  totals: { admitted: number; first_contacts: number; refused: number; outbound_refused: number; readmissions?: number };
  events: MembraneEvent[];
  pre_payment_refusals?: PrePaymentRefusals | null;
  read_at: number;
};

export type LinkState = 'connecting' | 'open' | 'closed';

/** `node-live` event payload, parsed by the host from `GET /ws`. */
export type LiveEvent =
  | { type: 'message'; message: Message; room_id: string | null }
  | { type: 'delivery'; message_id: string; status: string; reason: string | null }
  | { type: 'onboarding'; step: string }
  | { type: 'link'; state: LinkState; detail: string | null }
  | { type: 'membrane'; event: MembraneEvent };

export type TrackRef =
  | { kind: 'peer'; id: string }
  | { kind: 'room'; id: string }
  /** A room bound on chat (`room_binding_v1`): its id; the roster is on this device (room.ts). */
  | { kind: 'bound'; id: string }
  | { kind: 'ai' }
  | { kind: 'assistant'; id: import('./assistants').AssistantId }
  | { kind: 'new' }
  | { kind: 'discover' }
  /** Paid reads of a contact's card and pages (porch_read_v1). */
  | { kind: 'porch' }
  /** Receipts of payments made from the Wallet page. Never an open conversation. */
  | { kind: 'wallet' };

/**
 * FrontDoorCard v1 (doorstep): free to carry, signed by the node key, valid
 * seven days. Snapshot prices only; Knock uses a fresh first-contact quote.
 */
export type FrontDoor = {
  node_id: string;
  network: string;
  endpoint: string;
  reach: 'public' | 'local';
  seq: number;
  issued_at: number;
  expires_at: number;
  prices: {
    admission_msat: number;
    message_msat: number;
    page_msat: number;
    price_epoch: number;
  };
  profile: {
    kind: 'person' | 'company';
    display_name: string;
    tagline: string;
    about: string;
    avatar?: { inline_b64?: string; hash?: string; size?: number; mime?: string };
  };
  cv?: { path: string; hash: string; size: number };
  media: { hash: string; size: number; mime: string; thumb_b64?: string; title: string }[];
  site?: { manifest_hash?: string; index_path?: string; page_count: number; titles: string[] };
  links: { label: string; url: string }[];
  /** `bitsov://front-door#…` — also the QR payload. */
  link: string;
  verified: boolean;
  fresh: boolean;
};

/** `bitsov_app::porch::PorchCard`: a card the host verified for this view. */
export type PorchCard = FrontDoor & {
  /** Held by this node from an earlier read; nothing was paid to show it. */
  cached: boolean;
  /** Their node served an older card than the one this node holds. */
  stale: boolean;
};

/** `porch_read`: one paid read of a contact's card or a flat page. */
export type PorchRead = {
  node_id: string;
  path: string;
  status: 'ok' | 'not_found' | 'unavailable';
  /** `markdown` and `text` bodies are text only; nothing renders HTML. */
  kind: 'card' | 'markdown' | 'text' | 'none';
  body: string;
  card: PorchCard | null;
  amount_msat: number;
  /** What the read counts against the budget (its all-in ceiling). */
  total_msat: number;
  message_id: string;
};

export type FrontDoorPublish = {
  display_name: string;
  tagline?: string;
  about?: string;
  kind?: 'person' | 'company';
  admission_msat?: number;
  message_msat?: number;
  page_msat?: number;
  avatar?: { inline_b64?: string; hash?: string; size?: number; mime?: string };
  media?: { hash: string; size: number; mime: string; thumb_b64?: string; title: string }[];
  cv?: { path: string; hash: string; size: number };
  links?: { label: string; url: string }[];
};

/**
 * Marker that a peer track was opened from a front-door Knock (not an
 * Introduction). Display only — never admission, never re-dialed as introduce.
 */
export type Doorstep = {
  node_id: string;
  network: string;
  endpoint: string;
  reach: 'public' | 'local';
  admission_msat: number;
  message_msat: number;
  issued_at: number;
  expires_at: number;
  /** `bitsov://front-door#…` */
  link: string;
  /** VITE_KNOCK_IN_SEND: read, not dialled yet; "Approve & send" dials first. */
  pending?: boolean;
  /** The operation of a first send to this card whose result was unknown: once the node reports it paid, the door is open. */
  unknown_op?: string;
  /** The name on their card: their own claim, display only. */
  display_name?: string;
};

/** First-run funding shapes (unchanged from CS-2). */
export type FundState = {
  current_step: string;
  tier: string | null;
  funding_address: string | null;
  funding_amount_sats_required: number | null;
  funding_amount_sats_received: number;
  funding_evidence: string | null;
  funded: boolean;
  /** The host saw the box's confirmed on-chain coins grow as this deposit would: a hint, never proof that it came. */
  coins_seen?: boolean;
};
export type FundingAddress = { address: string; network: string | null; note: string | null };
export type Balance = { balance_msat: number };
export type RestoreOutcome = { node_id: string; restart_required: boolean; restarted: boolean };

// ---- actions (slice B) ------------------------------------------------------
// Each mirrors a `bitsov_app::act` struct (src-tauri/src/act.rs). Receipts carry
// amounts and status only: no preimage, payment hash or token.

/** A refused or failed action, as the host rejects it. */
export type ActionError = {
  /** Refused before any payment because the recipient's box is not connected. */
  recipient_offline?: true;
  // Unknown includes transport loss after dispatch: it must never mean "not sent".
  code:
    | 'spend_unknown'
    | 'price_changed' | 'price_cap_exceeded' | 'price_cap_unavailable' | 'price_quote_unavailable' | 'room_partial'
    | 'spend_locked'
    | 'spend_expired'
    | 'spend_refused'
    // Call-rules refusals proven by the host to precede payment.
    | 'call_duration_cap' | 'call_closing_above_limit'
    // A press to go on that the box did not renew (nothing reserved or paid), or whose answer was lost.
    | 'call_renew_unsupported' | 'call_renew_not_due' | 'call_renew_past_agreed' | 'call_renew_spending_closed'
    | 'call_renew_not_live' | 'call_renew_not_applied' | 'call_total_cap' | 'call_go_on_unknown' | 'call_go_on_pending' | 'call_told_most'
    | 'call_id_used' | 'call_busy' | 'call_signal_in_flight' | 'call_signal_invalid' | 'call_not_live'
    | 'owner_only' | 'owner_contact_expired' | 'owner_contact_unavailable'
    | 'sponsor_owner_approval_required'
    | 'budget_paused' | 'budget_exhausted' | 'ceiling_exhausted' | 'week_exhausted' | 'box_day_used' | 'box_week_used' | 'box_quiet' | 'budget_ledger_full' | 'first_contact' | 'budget_needed' | 'budget_unreadable'
    // G1 node grants: refused before any payment (see src-tauri/src/grant.rs).
    | 'grant_ended' | 'grant_exhausted' | 'grant_per_call' | 'grant_recipient' | 'grant_unpriced' | 'grant_ledger' | 'grant_refused' | 'grant_unknown' | 'grant_first_contact' | 'grant_readmission'
    | 'grant_no_envelope'
    // A messaging grant (relation or owner-approved) never funds an explicit payment.
    | 'grant_messaging'
    // Spend breakers (node 409 budget_exceeded reasons; the host maps them):
    // grant_paused needs a reset; failures_pending waits for unresolved payments;
    // rate_limited (minute/hour) and velocity recover with time on their own.
    | 'grant_paused' | 'grant_failures_pending' | 'grant_rate_limited' | 'grant_velocity'
    // This Mac's Touch ID approvals (device key).
    | 'device_not_registered' | 'device_biometry' | 'device_cancelled' | 'device_unavailable' | 'device_invalid' | 'device_key' | 'device_unsupported' | 'device_remote_unsupported' | 'device_approvals_off'
    | 'room_unreachable'
    // Every room member refused at zero: nothing was paid, so it may be sent again.
    | 'room_none_reached'
    // Paid, not delivered (node 502 `payment_settled_send_incomplete`), and its retry.
    | 'payment_settled_undelivered' | 'retry_unavailable' | 'retry_needs_admission' | 'undelivered_pending'
    // Durable message operations (genome `message_operations_v1`): the node has not
    // resolved the payment; the retry's text differs from the send it retries;
    // paid and refused for good. None of them is ever re-sent on its own.
    | 'payment_unknown' | 'operation_mismatch' | 'failed_paid'
    // The contact asks for admission again after a reconnect/restart; the node
    // pays no re-admission under a cap (genome readmit_then_pay). Nothing paid.
    | 'readmission_capped'
    // Genome quoted_readmission_v1: the contact asks for admission again and its
    // signed quote (`admission`) is the new all-in price; nothing was paid. The
    // owner sends once more at that price; the same message keeps its operation.
    | 'readmission_quoted'
    // A request paid by one approval (pay_once.rs), and the box's shared limits: refused before paying.
    | 'pay_refused' | 'pay_once_unavailable' | 'grant_box_limit' | 'payment_unknown_final'
    // The app's own limits for real bitcoin (src-tauri/src/mainnet_limits.rs): refused before anything is asked or sent.
    | 'payment_limit_per_payment' | 'payment_limit_daily' | 'payment_limit_weekly'
    // Porch reads (src-tauri/src/porch.rs). Refused before paying:
    | 'porch_knock_first' | 'porch_unreachable' | 'porch_busy' | 'porch_own_node' | 'porch_path_invalid'
    | 'porch_not_found' | 'porch_quote_unavailable' | 'porch_quote_invalid' | 'porch_room'
    | 'porch_unsupported' | 'porch_unavailable' | 'porch_needs_contact' | 'porch_readmission'
    // Paid, with no usable answer; never retried:
    | 'porch_timeout' | 'porch_reply_invalid' | 'porch_card_mismatch'
    | 'not_ready' | 'app_not_ready'
    // Genome #115: the node proved nothing left the wallet (a room leg it could not bind, a fee ceiling).
    | 'not_dispatched'
    // Owner approval from an enrolled owner device (src/control/ownerApproval.ts has the HTTP mapping).
    /** The box already has an open invite for this person; or holds as many open questions as it takes. */
    | 'invite_pending' | 'invite_wait'
    | 'approval_off' | 'approval_forbidden' | 'approval_budget_exceeded' | 'approval_expired' | 'approval_unknown'
    | 'approval_rate_limited' | 'approval_invalid' | 'approval_unsaved' | 'approval_changed' | 'approval_self'
    // Node #696: device approvals pause after an owner device change; no weekly budget to open from yet.
    | 'approval_key_cooldown' | 'weekly_budget_unknown'
    // App funding guards (src/control/fundingGate.ts), refused before the box is asked:
    | 'words_not_saved' | 'reply_not_admitted' | 'call_not_admitted' | 'invite_unknown' | 'invite_not_done' | 'beta_cap_reached' | 'beta_cap_unread'
    // The window opened, but not by this call: the waiting budget approval was not added to it.
    | 'budget_not_armed'
    // The withdrawn request's absence could not be saved: payments were locked (fail closed).
    | 'spend_not_saved'
    // H2 call admissions: a new offer while an earlier one is still open; ending one the host never recorded;
    // a second hangup; the node refusing a call signal before payment.
    | 'call_needs_node_upgrade' | 'call_unsupported' | 'call_not_started'
    | 'call_admission_open' | 'call_not_found' | 'hangup_in_flight' | 'call_identity_changed'
    // M6 call minutes: the host or node refused a block or the call's reservation before paying.
    | 'call_block_not_due' | 'call_reservation_closed' | 'call_price_changed'
    | 'call_liquidity_insufficient' | 'call_liquidity_unavailable'
    // M6 call minutes: the host refused the node's hold (no reservation, above the consent, unconfirmed).
    | 'call_no_consent' | 'call_no_reservation' | 'call_hold_above_consent' | 'call_hold_unconfirmed'
    | 'call_hold_changed' | 'call_minutes_unpayable'
    // M6 call minutes: the node refused the offer above the agreed per-minute price or hold (genome N3); nothing sent, held or paid.
    | 'call_offer_price_above_consent' | 'call_offer_hold_above_consent'
    // A hangup above the grant's message cap: the call could not be ended, so it is not placed.
    // `call_hangup_unpayable`: a lower signed limit the owner could raise;
    // `call_hangup_above_message_max`: above the most any message payment may carry.
    | 'call_hangup_unpayable' | 'call_hangup_above_message_max'
    // No live price for an answer or hangup; a minute past the agreed hold. Nothing paid.
    | 'call_price_unknown' | 'call_minutes_above_hold'
    // A free call reply (zero cap): not free on this pair, refused by our node before sending, or its sending not known.
    | 'call_reply_not_free' | 'call_reply_not_sent' | 'call_reply_unknown'
    | 'invalid'
    | 'node';
  message: string;
  /** `approval_off`: seed_not_encrypted | seed_password_not_typed | owner_key_unavailable. */
  reason?: string;
  /** `approval_budget_exceeded`: what the node says is left. */
  remaining_msat?: number;
  /** `price_cap_exceeded` (`message_price_due`): exact all-in cap the retry needs. */
  required_msat?: number;
  /** `payment_settled_undelivered` only. */
  undelivered?: Undelivered;
  /** `retry_needs_admission` / `readmission_quoted`: the price to approve, when the node could tell. */
  admission?: AdmissionPrice;
  /**
   * `payment_settled_undelivered` / `undelivered_pending`: the host's durable
   * record. Stop retrying names it, so a stale card never releases another message.
   */
  pending_id?: string;
  /** H1: the host's id for the operation this error is about (kept whole, never parsed). */
  operation_id?: string;
  /** `week_exhausted` only: when the rolling week first has room for this send, if the host knows. */
  opens_at_ms?: number;
};

/** H1 `op_list`: the host's own record of a paid operation (read only; never a spending authority). */
export type OperationState = 'dispatching' | 'admission_resumable' | 'paid' | 'unpaid' | 'paid_undelivered' | 'failed_paid' | 'unknown' | 'settled' | 'closed';
export type OpView = {
  op_id: string;
  /** `message`, `call_offer`, ...; any other string is shown as nothing. */
  kind: string;
  peer: string;
  call_id: string | null;
  state: OperationState;
  cap_msat: number;
  paid_msat: number | null;
  message_id: string | null;
};
/** Newest first, at most 100; `skipped` damaged records were left out. */
export type UnresolvedCall = { index_id: string; acknowledged: boolean; hangup_cap_msat?: number | null };
export type OpList = { operations: OpView[]; skipped: number; has_more: boolean; unresolved_calls?: UnresolvedCall[] };

/**
 * Deliver again paid nothing new, and delivering a paid, undelivered message
 * still needs a payment: the message's price, and admission again if the
 * contact reconnected. `total_msat` is the cap the owner approves. `quoted`:
 * the contact's own signed quote; otherwise an estimate from the admission paid before.
 * `total_only`: the node gave only the all-in total; the parts are unknown.
 */
export type AdmissionPrice = { admission_msat: number; message_msat: number; max_routing_fee_msat?: number; total_msat: number; quoted: boolean; total_only?: boolean };

/**
 * The node settled payment but the message did not go. `retry`: the node said a
 * retry re-sends its paid proof rather than paying again. `message_due_msat`:
 * the recipient's message price still due on a retry (principal only), when reported.
 */
export type Undelivered = { paid_msat: number; retry: boolean; message_due_msat?: number };

/** Public owner handoff only; no owner credential is exposed to the app. */
export type OwnerContactApproval = {
  id: string;
  request: { client_id: string; grant_op_id: string; recipient: string; max_total_msat: number; contact_budget_msat: number };
  owner_command: string;
  /** Present for remote status polling; absent for the local receipt path. */
  approval_window_secs?: number;
  ready: boolean;
  expires_at_ms: number;
};

export type SpendState = 'locked' | 'pending' | 'unavailable' | 'open' | 'expired';

/** `app_lock`: rc7 scopes nothing, the window is the app's own. `node_grant`: an owner-written grant. */
export type SpendBasis = 'app_lock' | 'node_grant';

export type Elevation = {
  op_id: string;
  expires_at_ms: number;
  /** The node's own words for what the owner must run. Shown verbatim. */
  owner_action: string;
  owner_can_grant: boolean;
};

/** This Mac as a paired device (`device_key_status`). */
export type DeviceState = 'unavailable' | 'none' | 'pending' | 'registered' | 'lapsed' | 'off';
export type DeviceView = {
  /** Node #301 SAS enrollment routes, detected without issuing a ticket. */
  delegation_supported?: boolean;
  second_device?: boolean;
  owner_device_count?: number | null;
  /** This Mac has a Secure Enclave the app can use. */
  available: boolean;
  state: DeviceState;
  /** This Mac's key fingerprint, as the node shows it to the owner. */
  fingerprint: string | null;
  /** While pending: the node's one-time owner command, verbatim. */
  owner_action: string | null;
  expires_at_ms: number | null;
  /** State `off`: the node's reason code (e.g. `seed_not_encrypted`) and what the owner is told. */
  off_reason?: string | null;
  off_message?: string | null;
};

/** Why the last request ended without a grant. `lost`: the node restarted (or cancelled it) and can no longer approve it. */
export type SpendLapse = 'expired' | 'lost';

/** `spend_status` / `spend_request` / `spend_lock`. */
export type SpendView = {
  /** Verified node request this action acts on; null without a node request. */
  request_id?: string | null;
  /** Node op that granted the open window; null if closed or unknown. Absent on older hosts. */
  granted_op?: string | null;
  /** Open windows: the node request (pending elevation) whose completion armed this window; null when armed immediately, without one, or when closed. Absent on older hosts. */
  armed_by_request?: string | null;
  /** `relation_approve`: the node's accepted envelope ID; null if unknown or unsupported. Absent on older hosts. */
  envelope_id?: string | null;
  state: SpendState;
  /** Set with `expired` when a request ended ungranted: offer Ask again. */
  lapse?: SpendLapse | null;
  basis: SpendBasis | null;
  open_until_ms: number | null;
  pending: Elevation | null;
  window_ms: number;
};

// ---- budgets (B2) -------------------------------------------------------------
// Mirrors `bitsov_app::budget` (src-tauri/src/budget.rs). Numbers only: the
// owner's approval lives in host memory and never appears here as a grant.

export type PresetId = 'careful' | 'everyday' | 'generous';
export type BudgetPreset = { id: PresetId; contact_msat: number; room_msat: number; ceiling_msat: number };
export type AutopayState = 'off' | 'open' | 'expired';
export type BudgetAccounting = {
  spent_msat: number;
  /** In-flight ceilings, separate from paid amounts. */
  unsettled_msat?: number;
  /** Includes reservations and holds for unreported fees; used for enforcement. */
  accounted_msat?: number;
  fee_unknown?: boolean;
};
export type BudgetRow = BudgetAccounting & { target: string; room: boolean; limit_msat: number | null };

/** `budget_status` and every budget command. Spends are a rolling 24 hours. */
export type BudgetView = BudgetAccounting & {
  /** Verified node request this action acts on; null without a node request. */
  request_id?: string | null;
  /** Node op of the spending window this action armed; null if none or unknown. */
  granted_op?: string | null;
  /** Pending elevation completed to arm autopay; null without one or when closed. Absent on older hosts. */
  armed_by_request?: string | null;
  paused: boolean;
  autopay: { state: AutopayState; open_until_ms: number | null; ceiling_msat: number | null; basis: SpendBasis | null };
  /** A budget approval is waiting for the owner at the node. */
  waiting_for_owner: boolean;
  preset: PresetId;
  /** The daily total last approved. */
  ceiling_msat: number;
  spent_msat: number;
  /** Reserved at the price cap because the outcome is not known yet; separate from `spent_msat`. */
  unsettled_msat: number;
  rows: BudgetRow[];
  presets: BudgetPreset[];
  window_ms: number;
  max_daily_msat: number;
  /** The live G1 node grant (`GET /pair/grant`) bounding this session's approvals. */
  node_grant: NodeGrantSummary | null;
  /** VITE_BETA_SPEND_LIMITS: the book's rolling seven-day limit, and what it holds now. Absent without one. */
  week_msat?: number;
  week_accounted_msat?: number;
  /** Too many unresolved sends to track another: the host refuses every paid send. Absent on older hosts. */
  ledger_full?: boolean;
  /** What an owner device may approve on this box (`spend_bounds_v1`), or this version's defaults (`reported` false). Absent on older hosts. */
  spend_bounds?: SpendBoundsView;
  /** This pairing's live weekly budget at the box: its rolling day and week left. Absent without one, and on older hosts. */
  box_budget?: BoxBudgetView;
  /** The host's open spend record that holds new sends; null when none. Absent on older hosts. */
  open_record?: string | null;
  /** Paid, undelivered records that hold only their own contact. Absent on older hosts and when none. */
  parked?: ParkedView[];
};

/** A parked record, as the host names it: enough for its card after a restart (the host keeps no words). */
export type ParkedView = { id: string; peer: string; paid_msat: number };

/** A live weekly budget as the box counts it, msat. `day_left_msat` leaves out what an open approval already holds. */
export type BoxBudgetView = {
  daily_msat: number;
  day_left_msat: number;
  weekly_msat: number;
  week_left_msat: number;
  /** The most one payment may be, as signed; a call's whole hold and its offer count as one. Absent on older hosts. */
  per_call_max_msat?: number;
};

/** The box's spend bounds, msat. `max_msat_per_10_minutes` is the bound, not the room left. */
export type SpendBoundsView = {
  per_payment_max_msat: number;
  daily_max_msat: number;
  weekly_max_msat: number;
  max_msat_per_10_minutes: number;
  /** The box reported these; false: the compiled-in defaults, which never refuse a send here. */
  reported: boolean;
  /** The box did not answer its last read: these are its last report to this pairing (or the defaults), kept but old. Absent: read now. */
  old?: boolean;
};

/** What the node reports about its budget grant. No credentials or authority. */
export type NodeGrantSummary = {
  expires_at_ms: number;
  budget_msat: number;
  remaining_msat: number;
  per_call_max_msat: number;
  /** The limit on each call payment (the signed per-payment value); null for a relation grant, where each envelope's per-act maximum binds. Absent on older hosts. */
  call_per_payment_max_msat?: number | null;
  /** The cap on each non-call payment (messages, files, rooms, payments): at most 6 sats. Absent on older hosts. */
  message_per_payment_max_msat?: number;
  /** A Touch ID relation grant: each contact with an envelope → when it ends (ms). Absent for a console grant. */
  envelopes?: Record<string, number> | null;
  /** Current node envelope IDs; null without capability support. Null entries are legacy/unknown; absent peers are unknown. Absent on older hosts. */
  envelope_id_by_recipient?: Record<string, string | null> | null;
  /** Remaining msat by lower-case node ID (cap minus used, saturating at zero). Unbudgeted peers are omitted; absent on older hosts. */
  recipient_left_msat_by_recipient?: Record<string, number>;
  /** The node's breaker state for this grant (owner approval v1 node), passed through by the host. */
  breakers?: BreakerStatus;
};

/** `message_send`. */
export type SendReceipt = {
  /** Proven routing fee for a settled payment; absent when unknown or unsupported. */
  fee_paid_msat?: number;
  total_msat?: number;
  max_routing_fee_msat?: number;
  message_id: string;
  recipient: string;
  is_room: boolean;
  delivered: boolean;
  amount_msat: number;
  sent_at_ms: number;
  /** The node's idempotency key for this send; every retry of it reuses it. */
  operation_id?: string;
  /** The node's operation state: `acked`, `sent`, `paid`, `failed_paid`, ... */
  state?: string;
  /** The recipient's node stored it. `delivered` alone is only a transport write. */
  accepted?: boolean;
  /** Admission paid again in this send after a reconnect; included in `total_msat`. */
  readmission_msat?: number;
};

export type MemberCost = { max_routing_fee_msat?: number; node_id: string; msat: number; advertised: boolean; connected: boolean };

/** `room_quote`: each member's own price, summed. */
export type RoomQuote = {
  max_routing_fee_msat?: number;
  room_id: string;
  members: MemberCost[];
  total_msat: number;
  unreachable: string[];
  estimate: boolean;
};

export type InvoiceView = { bolt11: string; amount_msat: number; note: string | null; expires_at_ms: number };
/**
 * The host's reading of an invoice (`invoice_amount`), decoded by the same
 * parser the node pays with. The only source of a payee the app shows.
 */
export type InvoiceAmount = {
  amount_msat: number;
  network: string;
  /** The node the payment goes to, compressed pubkey hex. */
  payee: string;
  expires_at_ms: number;
  /** Canonical, lower case, no `lightning:`: what Pay sends. */
  bolt11: string;
  payment_hash: string;
  /** The `d` field as written by the payee; null for a description hash. */
  description: string | null;
};
/** `invoice_status`: an invoice we issued, as the node reports it. Read only. */
export type InvoiceStatus = { state: 'paid' | 'waiting' | 'failed' | 'unknown'; amount_msat: number | null };
/** `payment_records`: what the box's own payment record says about one invoice (`act::PaymentRecord`). */
export type PaymentRecord = {
  payment_hash: string;
  direction: 'sent' | 'received' | null;
  state: 'settled' | 'open' | 'failed' | 'none' | 'unread' | 'hidden';
  amount_msat: number | null;
  /** `settled` and `failed`: the box's own time, Unix ms; null when it named none. */
  at_ms: number | null;
  /** The box's clock when it answered this read, Unix ms; absent when it gave none. */
  box_now_ms?: number;
  /** Sent and settled: the routing fee really paid; absent when the box gives none. */
  fee_paid_msat?: number;
};
export type PaymentReceipt = {
  /** Proven routing fee for a settled payment; absent when unknown or unsupported. */
  fee_paid_msat?: number;
  max_routing_fee_msat?: number;
  method: 'invoice' | 'keysend';
  amount_msat: number;
  status: 'settled' | 'pending' | 'inflight' | 'failed';
  paid_at_ms: number;
  /** While not final: this payment's ledger id in the box's budget book, for `payment_outcome`. */
  pending_id?: string;
  /** Not final yet: the earliest the box can end it as unknown, its own clock (`unknown_from`). */
  unknown_from_ms?: number;
};
/** What the box's budget book records about one payment: display only. */
export type PaymentOutcome = { status: 'settled' | 'open' | 'unknown' };
export type InviteView = { invite_id: string; invite_link: string; invitee: string; expires_at_ms: number };
/** `invites_open`: an invite of this box that nobody has used yet, with its link again. */
export type OpenInvite = InviteView & { addr: string };
export type RedeemView = { inviter_pubkey: string; addr: string };
/**
 * Node #821: an invite act on a Mac's own box, asked first. The box states it as
 * signed lines; `peer`, `address` and `expiry_unix` are those lines, the only
 * things shown before the Touch ID press. `asked` goes back unchanged.
 */
export type InviteOwnAsked =
  | { kind: 'invite_create'; terms: { invitee_pubkey: string; addr: string; expiry_unix: number } }
  | { kind: 'invite_accept'; terms: { token: string } }
  | { kind: 'invite_cancel'; terms: { invite_id: string } };
export type InviteOwnAsk = { op_id: string; approval_message: string; asked: InviteOwnAsked; kind: InviteOwnAsked['kind']; peer: string; address: string; expiry_unix: number };
export type InviteOwnDone =
  | ({ kind: 'invite_create' } & InviteView)
  | ({ kind: 'invite_accept' } & RedeemView)
  | { kind: 'invite_cancel'; invite_id: string }
  /** A cancel whose answer was lost, where the box shows the invite was used just before: they are a contact now. */
  | { kind: 'invite_used'; invite_id: string; invitee: string };
export type InviteOwnRequest =
  | { kind: 'create'; invitee: string; addr: string; hours: number }
  | { kind: 'accept'; invite: string }
  | { kind: 'cancel'; invite_id: string };
export type FileReceipt = {
  readmission_msat?: number;
  fee_paid_msat?: number;
  total_msat?: number;
  max_routing_fee_msat?: number;
  message_id: string;
  recipient: string;
  filename: string;
  size_bytes: number;
  delivered: boolean;
  amount_msat: number;
  sent_at_ms: number;
  operation_id?: string;
  state?: string;
  accepted?: boolean;
};

/** `call_quote`: what calling a contact costs before anything is paid (msat). */
export type CallQuote = {
  offer_msat: number | null;
  offer_max_routing_fee_msat: number;
  signal_msat: number;
  signal_max_routing_fee_msat: number;
  call_total_msat: number | null;
  /**
   * M6 node-routed calls: one paid 60-second block (one minute) at the
   * callee's advertised price; null when their node advertises none.
   */
  block_msat?: number | null;
  /** The routing allowance per block the caller's node may reserve. */
  block_max_routing_fee_msat?: number;
  /**
   * The most the caller's node can hold for the call's minutes: 240 blocks
   * (a node's highest duration cap). The ceiling the owner agrees to; the
   * node's own cap shows on its reservation once it rings.
   */
  reservation_max_msat?: number | null;
  /** The caller's node keeps a call reservation for this session (a paired grant); without one no minutes are paid. */
  minutes_payable?: boolean;
};
/** M6 A2: the minutes the owner agreed to before Ring, handed to the host with the offer (a ceiling, never an amount to pay). */
export type MinutesConsent = {
  block_msat: number;
  block_max_routing_fee_msat: number;
  max_hold_msat: number;
  /**
   * The call goes on past this hold: near its end the host asks the node to renew it this many
   * minutes at a time, at the same per-minute price and allowance (node `call_hold_renew_v1`).
   */
  renew_minutes?: number;
};
/** M6 N3: the caller node's call-sized hold, as `GET /calls?peer=` reports it (msat). */
export type CallReservation = {
  reserved_msat: number;
  /** Settled block principal plus known routing fees. */
  spent_msat: number;
  /** Still held, including unresolved payments; released funds excluded. */
  remaining_msat: number;
  per_block_msat: number;
  per_block_fee_msat: number;
  /** The paid-duration cap the node pinned on this hold (its `[calls] max_call_minutes`). */
  max_call_minutes: number;
  released_msat: number;
  closed: boolean;
};
/** `call_status`: one call's paid interval and reservation, read from the node (never payment authority). */
export type CallStatus = {
  id: string;
  state: 'reserved' | 'ringing' | 'live' | 'ended' | string;
  direction: 'outgoing' | 'incoming' | string;
  paid_until_ms: number | null;
  next_block_seq: number;
  next_block_due_ms: number | null;
  reservation: CallReservation | null;
  /**
   * This app's host, not the node: the most the host lets the node hold for this call now (a
   * pressed stretch the box applied included), and the hold the owner's confirmation names.
   */
  host_most_msat?: number | null;
  host_confirmed_msat?: number | null;
  /** How long this call may last in all, as the host itself renews. */
  host_most_minutes?: number | null;
};
/** What the ringing card said this call can cost in all; the host counts every paid signal of the call against it. */
export type ToldMost = { call_id: string; max_msat: number };
/** `call_signal`: one paid call signal. `total_msat` is a ceiling, not a settled amount. */
export type CallReceipt = {
  operation_id?: string | null;
  message_id: string;
  kind: number;
  amount_msat: number;
  total_msat: number;
  max_routing_fee_msat: number;
  delivered: boolean;
  accepted: boolean;
  sent_at_ms: number;
};

/** `voice_note_fetch` / `file_fetch`: a received file's bytes (read-only). */
export type VoiceBlob = { filename: string; mime_type: string; size_bytes: number; data_b64: string };

/** `file_save`: wrote only if the owner confirmed the native save dialog. */
export type FileSaveResult = { saved: boolean; filename: string; mime_type: string; size_bytes: number };

/**
 * Delivery of one sent message, from the send reply and then `/ws`. `paid`: the box's own
 * `failed_paid` state proved this refusal came after payment (a live event alone does not).
 */
export type Delivery = { status: 'accepted' | 'sent' | 'queued' | 'delivered' | 'rejected'; reason: string | null; paid?: true };

/** A local, inline artifact in a track: the result of an action taken there. */
export type Artifact =
  /** `count`/`callIds`: missed calls from one person close together, shown as one row (`foldMissed`). */
  | { id: string; at: number; type: 'missed-call'; peer: string; media: 'audio' | 'video'; count?: number; callIds?: string[] }
  /** One system line per call in the chat, from its call traffic (never the traffic itself). */
  | { id: string; at: number; type: 'call-line'; callId: string; media: 'audio' | 'video'; minutes: number | null }
  | { id: string; at: number; type: 'invoice'; invoice: InvoiceView }
  /** `invoice`: the bolt11 an invoice payment paid, so a request card can show it paid. */
  | { id: string; at: number; type: 'payment'; receipt: PaymentReceipt; invoice?: string }
  | { id: string; at: number; type: 'file'; receipt: FileReceipt }
  /** `op`: the host's record of `error.operation_id`, once read (H1 op_list). */
  | { id: string; at: number; type: 'failed'; action: string; error: ActionError; text?: string; op?: OpView; /** Good news said in this card's shape (a paid message arrived): not red. */ calm?: true;
      /** A Pay or direct payment from the chat: its result may be unknown, and says not to pay again. */
      payment?: true;
      /** A receipt later confirmed the operation this card names: its message id. Supersedes any `op` money claim. */
      confirmedBy?: string }
  /**
   * Paid, not delivered. `text` is the owner's own draft, kept in memory for
   * Retry delivery only. `admission`: Deliver again paid nothing new and a
   * payment is still due; this is the price to approve. `pendingId`: the host
   * record this card is about.
   */
  | { id: string; at: number; type: 'undelivered'; ownerApproval?: OwnerContactApproval | null; text: string; paid: Undelivered; note: string | null; admission: AdmissionPrice | null; pendingId: string | null; operationId?: string; fromHost?: true; parked?: true }
  | { id: string; at: number; type: 'door'; door: DoorCard }
  /**
   * A message on its way: shown the moment Send is pressed, replaced by the
   * real message when the send settles (or by its failure card). `capMsat` is
   * the ceiling the owner pressed Send on, never a paid amount.
   */
  | {
      id: string; at: number; type: 'sending'; text: string; capMsat: number;
      /** Approve & send: pressed, waiting for its approval. Nothing has been handed to the send path yet. */
      waiting?: true;
      /** The waiting line's verb: a budget press allows payments ("Sends when allowed"); otherwise approved. */
      waitWord?: 'allowed';
      /** A room's member caps as quoted at the press (the send uses these, not a later quote). */
      memberCaps?: Record<string, number>;
      /** The node's live echo of this send, if it came before the receipt: hidden while this shows. */
      echoes?: { id: string; to: string }[];
    }
  /**
   * A message that did not go and paid nothing, kept whole on its own track:
   * `refused` (the send was refused before paying) or `held` (never dispatched
   * because an earlier payment's result is not known yet).
   */
  | { id: string; at: number; type: 'unsent'; text: string; why: 'refused' | 'held'; reason: string; /** The refusal behind `reason`, when its words depend on what is known now. */ error?: ActionError }
  /**
   * A message this app sent whose result its host never saw (a restart, a lost
   * reply), restored from the host's op list. The host keeps no text: only
   * who, the cap and the state. Never a resend.
   */
  | { id: string; at: number; type: 'restored'; op: OpView };

/**
 * The membrane in the stream: a first contact admitted at your door, a verified
 * sender refused there, or your own send refused at theirs.
 */
export type DoorCard =
  | { side: 'in'; verdict: 'admitted'; sender: string; paid_msat: number | null; door_msat: number | null }
  | { side: 'in'; verdict: 'refused'; sender: string; code: string; required_msat: number | null; paid_msat: number | null }
  | { side: 'out'; verdict: 'refused'; code: string; detail: string; cap_msat: number | null };

// ---- AI track (slice C) -----------------------------------------------------
// Each mirrors `bitsov_app::ai` (src-tauri/src/ai.rs) or the read broker's
// allowlisted projection (src-tauri/src/jarvis/broker/schema.rs). The host reads
// with the paired token only; nothing here carries a body, hash, label or key.

export type AiTopic = 'balance' | 'channels' | 'node' | 'inbox' | 'prices' | 'payments';

export type Unavailable = { kind: 'timeout' | 'upstream_error' | 'malformed' | 'absent' | 'stale' | 'overflow' };

/** A broker figure: a value with its unit and source field, or why there is none. */
export type Amount<T = number> =
  | { state: 'available'; value: T; unit: string; source_field: string }
  | { state: 'unavailable'; unit: string; source_field: string; reason: Unavailable };

export type Report<T> = { state: 'ready'; value: T } | { state: 'unavailable'; reason: Unavailable };

export type CopiedId = { state: 'value'; value: string } | { state: 'withheld' };

export type BalanceReport = {
  label: 'ldk_onchain_plus_lightning' | 'lnd_channel_balance' | 'node_reported';
  wallet_balance: Amount;
  channel_local_balance: Amount;
  channel_remote_balance: Amount;
  channel_capacity: Amount;
};

export type ChannelSummaryReport = {
  channel_id: CopiedId;
  capacity: Amount;
  local_balance: Amount;
  remote_balance: Amount;
  active: boolean;
  short_channel_id: CopiedId | null;
};

export type ChannelsReport = { count: Amount; active_count: Amount; channels: ChannelSummaryReport[] };

export type HealthReport = {
  liveness: 'ok' | 'other';
  connected_peers: Amount;
  e2ee_sessions: Amount;
  pending_deliveries: Amount;
  lightning_available: boolean;
  lightning_payment_capable: boolean;
  uptime: Amount;
  version: Amount;
  lightning_backend: string;
  chain_backend: string;
  block_height: Amount;
};

export type MessageCountsReport = {
  returned_count: Amount;
  senders: { sender: string; count: Amount }[];
  withheld_senders: Amount;
};

export type LocalPricesReport = {
  mode: string;
  prices: { category: string; price: Amount }[];
  block_height: Amount;
  [more: string]: unknown;
};

export type PaymentEntry = { at_ms: number; direction: 'sent' | 'received'; amount: Amount; peer: CopiedId };

export type PaymentsReport = {
  entries: PaymentEntry[];
  sent_total: Amount;
  received_total: Amount;
  unlisted: Amount;
  peers_read: Amount;
  peers_unread: Amount;
  partial_threads: Amount;
};

export type ToolOutput =
  | { tool: 'balance'; report: Report<BalanceReport> }
  | { tool: 'channels'; report: Report<ChannelsReport> }
  | { tool: 'health'; report: Report<HealthReport> }
  | { tool: 'message_counts'; report: Report<MessageCountsReport> }
  | { tool: 'local_prices'; report: Report<LocalPricesReport> }
  | { tool: 'payments'; report: Report<PaymentsReport> };

/** One worst case over the reads behind an answer, from the node's As-Of/Stale headers. */
export type AiFreshness = {
  state: 'fresh' | 'stale' | 'unknown';
  age_ms: number | null;
  /** Time left until the first route expires; null when freshness is unknown. */
  fresh_for_ms: number | null;
  node_as_of: boolean;
  node_stale: boolean;
  clock_skew: boolean;
};

export type NoRead = 'not_paired' | 'rc7_fallback' | 'node_unreachable';

/** `ai_read`. */
export type TopicRead =
  | { state: 'live'; topic: AiTopic; outputs: ToolOutput[]; freshness: AiFreshness; routes: string[] }
  | { state: 'unavailable'; topic: AiTopic; reason: NoRead };

export type ProviderKind = 'local' | 'shared' | 'frontier';
export type Preset = 'exact' | 'rounded' | 'counts';

/** How a provider is paid, as far as the app knows. The app never pays a model. */
export type PayRail = 'none' | 'fiat';
/** Who gets paid when a provider answers. Host-derived; the window cannot set it. */
export type Pays = { to: string | null; rail: PayRail };

/** `ai_providers`. Remote ones are off unless this computer's settings turn them on. */
export type ProviderView = {
  kind: ProviderKind;
  label: string;
  enabled: boolean;
  host: string | null;
  model: string | null;
  note: string | null;
  pays: Pays;
  /** `null`: nothing leaves. Otherwise the preset a preview starts at. */
  data_leaves: Preset | null;
};

/** `ai_disclose`: what would leave, byte for byte. Nothing has been sent. */
export type Disclosure = {
  id: string;
  provider: ProviderKind;
  label: string;
  host: string;
  model: string;
  preset: Preset;
  body: string;
  bytes: number;
  key_env: string | null;
  expires_in_ms: number;
};

/** `ai_send`. Plain text; the app never acts on it. */
export type RemoteAnswer = {
  provider: ProviderKind;
  label: string;
  host: string;
  model: string;
  text: string;
  sent_bytes: number;
};

/** `ai_local_status`: loopback Ollama / llama.cpp, or a short how-to when none. */
export type LocalKind = 'ollama' | 'open_ai_compat';
export type LocalStatus = {
  running: boolean;
  kind: LocalKind | null;
  port: number | null;
  models: string[];
  selected: string | null;
  selected_port: number | null;
  howto: string;
};

/** Principal and explicit caller routing allowance, used for file quotes. */
export type PaymentQuote = { principal_msat: number; max_routing_fee_msat: number; total_msat: number };

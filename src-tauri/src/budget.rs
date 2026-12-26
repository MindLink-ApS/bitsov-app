//! Invisible payments (B2): per-contact and per-room budgets, and the owner's
//! one approval that lets messages pay inside them without a prompt.
//! Messages, files, invoice payments and keysend share the same daily all-in book.
//! Messages and files may ride an open budget approval; invoice/keysend stay
//! window-only. Routing allowances count; independent owner/node actions are outside.
//!
//! # What is stored, and what is not
//!
//! - **Stored** (`app-spend/budget-<node>.json`, 0600): budget *numbers* and a
//!   rolling 24-hour ledger of what app sends reserved and paid, plus accounted
//!   direct-payment hashes and all-in allowances (retained for replay detection). Nothing in
//!   the file can spend: no token, no scope, no grant, no approval state.
//! - **Not stored**: the owner's approval. [`Autopay`] lives in host memory for
//!   at most [`BUDGET_WINDOW_MS`]; the approval itself is the node's grant.
//!   After a restart the app reads that grant back from the node, never from
//!   this file, and resumes within its remaining total and its original expiry:
//!   nothing is renewed, refilled or extended. On a node without spending
//!   grants, sending automatically after a restart needs one new approval.
//!
//! # Limits, narrowest wins
//!
//! A send paid from the budget must fit all of: the contact's (or room's)
//! remaining budget, the daily total the owner approved, and the price cap the
//! node enforces per message (`max_total_msat`). A stranger is never paid
//! automatically: the first paid message to someone not in the book needs the
//! owner's explicit confirmation, which also sets that contact's budget.
//!
//! "Daily" is a rolling 24 hours, not a calendar day: there is no midnight
//! reset that would allow twice the budget around it, and no time zone to trust.

use crate::format::amount;
use std::collections::BTreeMap;
#[cfg(unix)]
use std::fs::OpenOptions;
#[cfg(unix)]
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::act::{ActionError, SpendBasis};
use crate::grant::GrantSummary;

// Separate tally rows: Lightning destinations are not BitSov contact node IDs.
pub const INVOICE_PAYMENTS: &str = "app:invoice-payments";
pub const KEYSEND_PAYMENTS: &str = "app:keysend-payments";

pub const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// How long one owner approval lets messages pay from the budget.
pub const BUDGET_WINDOW_MS: u64 = DAY_MS;

/// No approval, contact or room budget may exceed 100,000 sats a day.
pub const MAX_DAILY_MSAT: u64 = 100_000_000;

/// Build flag `VITE_BETA_SPEND_LIMITS` (exact "1"; off by default), read at
/// build time like the renderer's (src/control/betaSpendLimits.ts). On, the
/// limits this app sets up from now on start at the beta figures; a limit
/// already saved or approved keeps its numbers.
pub const fn beta_spend_limits() -> bool {
    match option_env!("VITE_BETA_SPEND_LIMITS") {
        Some(v) => matches!(v.as_bytes(), b"1"),
        None => false,
    }
}

/// The beta figures: at most 6,000 sats a payment, 12,500 sats a day
/// (rolling 24 hours) and 25,000 sats a week.
pub const BETA_PER_PAYMENT_MSAT: u64 = 6_000_000;
pub const BETA_DAY_MSAT: u64 = 12_500_000;
pub const BETA_WEEK_MSAT: u64 = 25_000_000;
/// With the flag, a book this app has never saved starts with this all-in
/// limit (rolling 24 hours): the beta day, the same as the box's.
pub const BETA_BOOK_CEILING_MSAT: u64 = BETA_DAY_MSAT;

/// The book's rolling week.
pub const WEEK_MS: u64 = 7 * DAY_MS;

/// With the flag, an existing book gains the beta week (a narrowing only):
/// nothing the owner approved is raised.
pub fn migrate_beta(book: &mut Book, beta: bool) {
    if beta && book.week_msat.is_none() {
        book.week_msat = Some(BETA_WEEK_MSAT);
    }
}

/// The all-in limit (rolling 24 hours) a book this app never saved starts
/// with. Every profile's first number goes through here: with the beta flag
/// no profile may start a book below one beta payment, so no hidden daily
/// limit refuses what the per-payment and weekly figures allow.
pub const fn new_book_ceiling_msat(beta: bool) -> u64 {
    if beta { BETA_BOOK_CEILING_MSAT } else { PRESETS[0].ceiling_msat }
}

/// Past this many live entries, settled ones are compacted (never dropped),
/// and a send that would need a new line beyond it is refused.
pub const LEDGER_MAX: usize = 20_000;

const BOOK_VERSION: u32 = 1;
/// Upper bound for one book read through the Windows private-file layer. The
/// ledger is capped at [`LEDGER_MAX`] entries; this leaves ample headroom.
#[cfg(windows)]
const BOOK_MAX_BYTES: u64 = 16 * 1024 * 1024;

// ---- presets ------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum PresetId {
    #[default]
    Careful,
    Everyday,
    Generous,
}

/// A named set of starting numbers. A preset is a suggestion for the owner's
/// approval; it never raises what was approved.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Preset {
    pub id: PresetId,
    /// Default budget for a newly confirmed contact, per 24 h.
    pub contact_msat: u64,
    /// Default budget for a room, per 24 h.
    pub room_msat: u64,
    /// The daily total the owner is asked to approve.
    pub ceiling_msat: u64,
}

pub const PRESETS: [Preset; 3] = [
    Preset { id: PresetId::Careful, contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 },
    Preset { id: PresetId::Everyday, contact_msat: 200_000, room_msat: 500_000, ceiling_msat: 2_000_000 },
    Preset { id: PresetId::Generous, contact_msat: 1_000_000, room_msat: 2_500_000, ceiling_msat: 10_000_000 },
];

pub fn preset(id: PresetId) -> Preset {
    PRESETS.iter().copied().find(|p| p.id == id).unwrap_or(PRESETS[0])
}

// ---- the book (persisted numbers) ---------------------------------------------

/// Proven paid amount; with an unknown fee this is only the settled principal.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Paid {
    pub msat: u64,
    pub fee_unknown: bool,
}

/// One reservation or payment by an app-initiated paid send.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    /// The spend journal's request hash for this send.
    pub id: String,
    pub at_ms: u64,
    pub target: String,
    pub room: bool,
    /// Amount held against limits: in-flight ceiling, proven payment, or
    /// settled principal plus an allowance while the fee remains unknown.
    pub msat: u64,
    /// False while the outcome is unknown: the full ceiling stays counted.
    pub settled: bool,
    /// Old books stored allowances only. Missing evidence is never an exact payment.
    #[serde(default)]
    pub paid: Option<Paid>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Book {
    pub version: u32,
    pub node_id: String,
    pub preset: PresetId,
    /// The daily total the owner last approved. A number, not an authority.
    pub ceiling_msat: u64,
    /// Contacts the owner confirmed once, with their budget per 24 h.
    pub contacts: BTreeMap<String, u64>,
    pub rooms: BTreeMap<String, u64>,
    /// Pause-all. Sticky across restarts until the owner resumes.
    pub paused: bool,
    pub ledger: Vec<Entry>,
    /// Canonical direct-payment hashes and their original accounted allowances. Kept after
    /// ledger expiry/compaction: replaying an old receipt is never a new spend.
    #[serde(default)]
    pub accounted_payments: BTreeMap<String, u64>,
    /// VITE_BETA_SPEND_LIMITS: the most all sends may hold in a rolling seven
    /// days. Absent (and not saved) without the flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub week_msat: Option<u64>,
    /// Settled charges pruned from the ledger that are still inside the week:
    /// (time, msat). Kept apart, so the ledger and its lookups stay one day.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub week_tally: Vec<(u64, u64)>,
    /// The mainnet beta's limits (`mainnet_limits.rs`), set each time that
    /// profile reads the book; None in every other profile. Never saved.
    #[serde(skip)]
    pub limits: Option<crate::mainnet_limits::Limits>,
}

/// One payment's outcome as the book records it, by its ledger id. Display
/// only: never used for limits or spending.
/// - settled with a proven payment above 0: `settled`;
/// - not settled yet: `open`;
/// - everything else: `unknown`. That includes a settled 0, which is either the
///   node's final failure or a second attempt at a payment an earlier attempt
///   already made (`settle_payment`). The line cannot tell which, so it never
///   says "failed": that comes only from the send's own reply.
pub fn payment_outcome(book: &Book, id: &str) -> &'static str {
    if id.is_empty() || id.starts_with("compacted:") {
        return "unknown";
    }
    let mut found = book.ledger.iter().filter(|e| e.id == id);
    let (Some(entry), None) = (found.next(), found.next()) else { return "unknown" };
    if !entry.settled {
        return "open";
    }
    match entry.paid {
        Some(Paid { msat, .. }) if msat > 0 => "settled",
        _ => "unknown",
    }
}

fn in_window(entry: &Entry, now_ms: u64) -> bool {
    // Unknown liabilities never age out. An entry from a clock that has
    // since moved back still counts too.
    !entry.settled || entry.at_ms.saturating_add(DAY_MS) > now_ms
}

impl Book {
    pub fn new(node_id: &str) -> Self {
        Self::new_for(node_id, beta_spend_limits())
    }

    /// A book never saved before. `beta`: start at the beta all-in limit.
    pub fn new_for(node_id: &str, beta: bool) -> Self {
        let p = preset(PresetId::default());
        Self {
            version: BOOK_VERSION,
            node_id: node_id.to_string(),
            preset: p.id,
            ceiling_msat: new_book_ceiling_msat(beta),
            contacts: BTreeMap::new(),
            rooms: BTreeMap::new(),
            paused: false,
            ledger: Vec::new(),
            accounted_payments: BTreeMap::new(),
            week_msat: beta.then_some(BETA_WEEK_MSAT),
            week_tally: Vec::new(),
            limits: None,
        }
    }

    /// Everything the rolling week holds: every unsettled reservation, settled
    /// lines of the last seven days, and the pruned ones still inside it.
    pub fn spent_week(&self, now_ms: u64) -> u64 {
        let in_week = |at: u64| at.saturating_add(WEEK_MS) > now_ms;
        let lines: u64 = self.ledger.iter().filter(|e| !e.settled || in_week(e.at_ms)).map(|e| e.msat).sum();
        let pruned: u64 = self.week_tally.iter().filter(|(at, _)| in_week(*at)).map(|(_, msat)| msat).sum();
        lines.saturating_add(pruned)
    }

    /// When the rolling week first has room for `max_msat`: each settled or pruned
    /// line leaves seven days after it was counted; an unsettled reservation stays.
    /// None without a week, or when no amount of waiting makes room.
    pub fn week_opens_at(&self, max_msat: u64, now_ms: u64) -> Option<u64> {
        let week = self.week_msat?;
        let in_week = |at: u64| at.saturating_add(WEEK_MS) > now_ms;
        let mut leaving: Vec<(u64, u64)> = self.ledger.iter().filter(|e| e.settled && in_week(e.at_ms)).map(|e| (e.at_ms, e.msat))
            .chain(self.week_tally.iter().copied().filter(|(at, _)| in_week(*at)))
            .map(|(at, msat)| (at.saturating_add(WEEK_MS), msat))
            .collect();
        leaving.sort_unstable();
        let mut spent = self.spent_week(now_ms);
        for (at, msat) in leaving {
            spent = spent.saturating_sub(msat);
            if spent.saturating_add(max_msat) <= week {
                return Some(at);
            }
        }
        None
    }

    /// When the rolling 24 hours first have room for `max_msat` under `ceiling`: each settled
    /// line leaves a day after it was counted; one whose outcome is unknown stays. None when no
    /// amount of waiting makes room.
    pub fn day_opens_at(&self, max_msat: u64, ceiling: u64, now_ms: u64) -> Option<u64> {
        let mut leaving: Vec<(u64, u64)> = self.ledger.iter().filter(|e| e.settled && in_window(e, now_ms))
            .map(|e| (e.at_ms.saturating_add(DAY_MS), e.msat))
            .collect();
        leaving.sort_unstable();
        let mut spent = self.spent_total(now_ms);
        for (at, msat) in leaving {
            spent = spent.saturating_sub(msat);
            if spent.saturating_add(max_msat) <= ceiling {
                return Some(at);
            }
        }
        None
    }

    /// The most this app's day may be set to in this profile.
    pub fn max_daily_msat(&self) -> u64 {
        self.limits.map_or(MAX_DAILY_MSAT, |l| l.day_msat)
    }

    fn map(&self, room: bool) -> &BTreeMap<String, u64> {
        if room { &self.rooms } else { &self.contacts }
    }

    fn map_mut(&mut self, room: bool) -> &mut BTreeMap<String, u64> {
        if room { &mut self.rooms } else { &mut self.contacts }
    }

    pub fn limit(&self, target: &str, room: bool) -> Option<u64> {
        self.map(room).get(target).copied()
    }

    /// Conservative enforcement total. Renderer paid totals come from `view`.
    pub fn spent_total(&self, now_ms: u64) -> u64 {
        self.ledger.iter().filter(|e| in_window(e, now_ms)).map(|e| e.msat).sum()
    }

    pub fn spent(&self, target: &str, room: bool, now_ms: u64) -> u64 {
        self.ledger
            .iter()
            .filter(|e| e.target == target && e.room == room && in_window(e, now_ms))
            .map(|e| e.msat)
            .sum()
    }

    /// Forget only settled charges that have left the 24-hour window. Every live charge stays
    /// counted: past [`LEDGER_MAX`], settled entries of one contact or room
    /// merge into a single entry holding their sum at the newest time. That
    /// can keep sats counted a little longer than 24 hours (under-spending),
    /// never shorter. Unsettled reservations keep their own lines, since a
    /// later settle or release finds them by id.
    pub fn prune(&mut self, now_ms: u64) {
        self.prune_retaining(now_ms, &[]);
    }

    /// Keep the journal's exact entries (the original attempt's and a retry's)
    /// until its accounting is durably cleared, including across a crash after
    /// settlement and before journal removal.
    pub fn prune_retaining(&mut self, now_ms: u64, keep: &[&str]) {
        let kept = |e: &Entry| keep.contains(&e.id.as_str());
        if self.week_msat.is_some() {
            // A settled line leaving the day still counts in the week.
            for e in self.ledger.iter().filter(|e| !(in_window(e, now_ms) || kept(e))) {
                if e.msat > 0 && e.at_ms.saturating_add(WEEK_MS) > now_ms {
                    self.week_tally.push((e.at_ms, e.msat));
                }
            }
            self.week_tally.retain(|(at, _)| at.saturating_add(WEEK_MS) > now_ms);
            if self.week_tally.len() > LEDGER_MAX {
                // Merge into one line at the newest time: counted a little
                // longer (under-spending), never shorter.
                let at = self.week_tally.iter().map(|(at, _)| *at).max().unwrap_or(now_ms);
                let msat = self.week_tally.iter().fold(0u64, |n, (_, m)| n.saturating_add(*m));
                self.week_tally = vec![(at, msat)];
            }
        }
        self.ledger.retain(|e| in_window(e, now_ms) || kept(e));
        if self.ledger.len() <= LEDGER_MAX {
            return;
        }
        let mut merged: BTreeMap<(String, bool), Entry> = BTreeMap::new();
        let mut open = Vec::new();
        for e in self.ledger.drain(..) {
            if !e.settled || kept(&e) {
                open.push(e);
                continue;
            }
            merged
                .entry((e.target.clone(), e.room))
                .and_modify(|m| {
                    m.paid = Some(Paid {
                        msat: m.paid.map_or(0, |p| p.msat).saturating_add(e.paid.map_or(0, |p| p.msat)),
                        fee_unknown: m.paid.is_none_or(|p| p.fee_unknown) || e.paid.is_none_or(|p| p.fee_unknown),
                    });
                    m.msat = m.msat.saturating_add(e.msat);
                    m.at_ms = m.at_ms.max(e.at_ms);
                })
                .or_insert_with(|| Entry { id: format!("compacted:{}", e.id), ..e });
        }
        self.ledger = merged.into_values().chain(open).collect();
        self.ledger.sort_by_key(|e| e.at_ms);
    }

    /// True when the ledger cannot take another line without dropping a live
    /// charge (only possible with thousands of unresolved sends).
    pub fn full(&self) -> bool {
        self.ledger.iter().filter(|e| !e.settled).count() >= LEDGER_MAX
    }

    /// Set, lower or (0) forget a budget. Never above the approved daily total.
    pub fn set_limit(&mut self, target: &str, room: bool, msat: u64) -> Result<(), ActionError> {
        if msat == 0 {
            self.map_mut(room).remove(target);
            return Ok(());
        }
        if msat > self.ceiling_msat {
            return Err(ActionError::invalid(format!(
                "That is above your approved daily total of {}. Raise the total first.",
                amount(self.ceiling_msat)
            )));
        }
        self.map_mut(room).insert(target.to_string(), msat);
        Ok(())
    }

    /// A lower daily total narrows every budget above it. Raising needs approval,
    /// which the caller asks for; the number itself is just recorded here.
    pub fn set_ceiling(&mut self, msat: u64) {
        self.ceiling_msat = msat;
        for v in self.contacts.values_mut().chain(self.rooms.values_mut()) {
            *v = (*v).min(msat);
        }
    }

    /// The time a payment is written with: never before the latest one here, so a
    /// clock set back while paying frees no room once it is right again. A time
    /// more than a week ahead is a clock gone wrong and is not followed.
    fn not_before(&self, now_ms: u64) -> u64 {
        self.ledger.iter().map(|e| e.at_ms).chain(self.week_tally.iter().map(|(at, _)| *at))
            .filter(|at| *at <= now_ms.saturating_add(WEEK_MS)).fold(now_ms, u64::max)
    }

    pub fn reserve(&mut self, id: &str, target: &str, room: bool, msat: u64, now_ms: u64) {
        let now_ms = self.not_before(now_ms);
        // The journal-aware writer prunes after the edit, retaining current
        // and rollback accounting. Pruning here would erase rows it still needs.
        self.ledger.push(Entry { id: id.to_string(), at_ms: now_ms, target: target.to_string(), room, msat, settled: false, paid: None });
    }

    /// The node reported what was paid. Over the reservation is recorded as is.
    pub fn settle(&mut self, id: &str, msat: u64, now_ms: u64) {
        if let Some(e) = self.ledger.iter_mut().rev().find(|e| e.id == id) {
            // A delayed terminal result may have paid recently. Conservatively
            // count an aged liability for a new rolling day when resolving it.
            if !e.settled && e.at_ms.saturating_add(DAY_MS) <= now_ms {
                e.at_ms = now_ms;
            }
            e.msat = msat;
            e.settled = true;
            e.paid = Some(Paid { msat, fee_unknown: false });
        }
    }

    /// Account a canonical direct payment once. Persist this book as one atomic
    /// snapshot so its identity and allowance cannot be committed separately.
    pub fn settle_payment(&mut self, id: &str, hash: &str, msat: u64, now_ms: u64) {
        let Some(entry) = self.ledger.iter().rev().find(|e| e.id == id) else { return; };
        let hash = hash.to_ascii_lowercase();
        if entry.settled {
            // Crash after book save but before journal clear: leave this row
            // unchanged. Also retain the identity of a legacy journalled charge.
            if entry.msat > 0 {
                self.accounted_payments.entry(hash).or_insert(entry.msat);
            }
            return;
        }
        let paid = if let std::collections::btree_map::Entry::Vacant(entry) = self.accounted_payments.entry(hash) {
            entry.insert(msat);
            msat
        } else {
            0
        };
        // Keep a settled zero row for a replay, rather than removing it. The
        // identical request hash can also name the original charge; recovery
        // must keep finding this attempt until its journal is cleared.
        self.settle(id, paid, now_ms);
    }

    /// Refused before any payment (auth or price cap): nothing was spent.
    pub fn release(&mut self, id: &str) {
        if let Some(i) = self.ledger.iter().rposition(|e| e.id == id) {
            self.ledger.remove(i);
        }
    }
}

// ---- the owner's approval (memory only) ---------------------------------------

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AutopayState {
    /// Never approved in this run, or paused/refused since.
    Off,
    Open,
    /// The approval ran out; one tap renews it.
    Expired,
}

/// The owner's budget approval. Host memory only; never written anywhere.
#[derive(Default, Debug)]
pub struct Autopay {
    armed_by_request: Option<String>,
    generation: u64,
    open: Option<(u64, u64, SpendBasis)>,
    expired: bool,
}

impl Autopay {
    pub fn arm(&mut self, now_ms: u64, ceiling_msat: u64, basis: SpendBasis) {
        self.arm_until(now_ms, u64::MAX, ceiling_msat, basis);
    }

    /// Open the approval, but never past `until_ms` (a G1 node grant's expiry).
    pub fn arm_until(&mut self, now_ms: u64, until_ms: u64, ceiling_msat: u64, basis: SpendBasis) {
        self.generation = self.generation.wrapping_add(1);
        self.open = Some(((now_ms + BUDGET_WINDOW_MS).min(until_ms), ceiling_msat, basis));
        self.armed_by_request = None;
        self.expired = false;
    }

    /// Complete the pending elevation after the caller has checked its poll fence.
    /// The request identity comes from that record, never from the grant cache.
    pub fn arm_pending_until(&mut self, now_ms: u64, until_ms: u64, ceiling_msat: u64, basis: SpendBasis, pending: &crate::act::Elevation) {
        self.arm_until(now_ms, until_ms, ceiling_msat, basis);
        self.armed_by_request = Some(pending.op_id.clone());
    }

    /// Read after settling the approval with `view` or `ceiling`.
    pub fn armed_by_request(&self) -> Option<&str> {
        self.open.and(self.armed_by_request.as_deref())
    }

    pub fn lock(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.open = None;
        self.armed_by_request = None;
        self.expired = false;
    }

    /// Lower the approved total in place. Raising is a new approval.
    pub fn narrow(&mut self, ceiling_msat: u64) {
        if let Some((_, c, _)) = &mut self.open {
            *c = (*c).min(ceiling_msat);
        }
    }

    /// A fresh node read can only narrow an already-open local approval.
    pub fn restrict(&mut self, until_ms: u64, ceiling_msat: u64) {
        if let Some((until, ceiling, _)) = &mut self.open {
            *until = (*until).min(until_ms);
            *ceiling = (*ceiling).min(ceiling_msat);
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    fn settle(&mut self, now_ms: u64) {
        if let Some((until, ..)) = self.open {
            if until <= now_ms {
                self.generation = self.generation.wrapping_add(1);
                self.open = None;
                self.armed_by_request = None;
                self.expired = true;
            }
        }
    }

    /// The approved daily total while open.
    pub fn ceiling(&mut self, now_ms: u64) -> Option<u64> {
        self.settle(now_ms);
        self.open.map(|(_, c, _)| c)
    }

    pub fn check_generation(&mut self, generation: u64, now_ms: u64) -> Result<(), ActionError> {
        self.settle(now_ms);
        if self.open.is_none() || self.generation != generation {
            return Err(ActionError::new("budget_needed", "Your budget approval changed while sending. Nothing was sent; approve it again."));
        }
        Ok(())
    }

    pub fn view(&mut self, now_ms: u64) -> AutopayView {
        self.settle(now_ms);
        AutopayView {
            state: match (self.open, self.expired) {
                (Some(_), _) => AutopayState::Open,
                (None, true) => AutopayState::Expired,
                (None, false) => AutopayState::Off,
            },
            open_until_ms: self.open.map(|(u, ..)| u),
            ceiling_msat: self.open.map(|(_, c, _)| c),
            basis: self.open.map(|(.., b)| b),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct AutopayView {
    pub state: AutopayState,
    pub open_until_ms: Option<u64>,
    pub ceiling_msat: Option<u64>,
    pub basis: Option<SpendBasis>,
}

// ---- deciding one message send ------------------------------------------------

/// Which authority pays a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// Inside the owner's budget approval: no prompt.
    Budget,
    /// The owner's explicit ten-minute window (slice B).
    Window,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub route: Route,
    /// Add this target to the book at this budget as part of the send.
    pub confirm: Option<u64>,
}

pub struct Ask<'a> {
    pub target: &'a str,
    pub room: bool,
    pub max_msat: u64,
    /// The owner confirmed a first paid message and chose this budget.
    pub first_contact_msat: Option<u64>,
    /// The approved daily total, while the owner's budget approval is open.
    pub autopay: Option<u64>,
    /// The ten-minute window's check, as slice B reports it.
    pub window: Result<(), ActionError>,
    pub now_ms: u64,
}

/// Decide, before any request, whether this message may be paid and by what.
///
/// Budgets are limits and approvals are authority: contact budgets
/// and the global daily ceiling hold even inside a ten-minute window.
/// Messages and files share this plan; invoice/keysend stay window-only.
pub fn plan(book: &Book, ask: Ask<'_>) -> Result<Plan, ActionError> {
    if book.paused {
        return Err(ActionError::new("budget_paused", "Payments are paused. Resume them to send."));
    }
    if book.full() {
        return Err(ActionError::new(
            "budget_ledger_full",
            "Too many unresolved sends to track another one. Check the pending results first.",
        ));
    }
    crate::mainnet_limits::check_payment(book.limits, ask.max_msat)?;
    let who = if ask.room { "this room" } else { "this contact" };
    let known = book.limit(ask.target, ask.room);
    if let Some(limit) = known {
        let spent = book.spent(ask.target, ask.room, ask.now_ms);
        if spent.saturating_add(ask.max_msat) > limit {
            return Err(ActionError::new(
                "budget_exhausted",
                format!(
                    "You have used {} of {} for {who} in the last 24 hours, and this costs {}. Raise the budget to send.",
                    amount(spent), amount(limit), amount(ask.max_msat)
                ),
            ));
        }
    }
    let ceiling = ask.autopay.unwrap_or(book.ceiling_msat).min(book.ceiling_msat);
    let spent = book.spent_total(ask.now_ms);
    if spent.saturating_add(ask.max_msat) > ceiling {
        // The profile's own fixed day: nothing in this app raises it. Say so, and when room
        // comes back, instead of advice that cannot be followed.
        if book.limits.is_some_and(|l| ceiling >= l.day_msat) {
            return Err(ActionError {
                opens_at_ms: book.day_opens_at(ask.max_msat, ceiling, ask.now_ms),
                ..ActionError::new(
                    "ceiling_exhausted",
                    format!(
                        "You have used {} of the {} this app pays in 24 hours, and this costs {}. That limit is fixed in this app. Nothing was sent.",
                        crate::format::grouped_amount(spent), crate::format::grouped_amount(ceiling), crate::format::grouped_amount(ask.max_msat)
                    ),
                )
            });
        }
        return Err(ActionError::new(
            "ceiling_exhausted",
            format!(
                "You have used {} of your {} app all-in payment limit (rolling 24 hours), and this costs {}. Raise the limit to send.",
                amount(spent), amount(ceiling), amount(ask.max_msat)
            ),
        ));
    }
    if let Some(week) = book.week_msat {
        let spent = book.spent_week(ask.now_ms);
        if spent.saturating_add(ask.max_msat) > week {
            return Err(ActionError {
                opens_at_ms: book.week_opens_at(ask.max_msat, ask.now_ms),
                ..ActionError::new(
                    "week_exhausted",
                    format!(
                        "You have used {} of your {} weekly limit (rolling 7 days), and this costs {}. Nothing was sent.",
                        amount(spent), amount(week), amount(ask.max_msat)
                    ),
                )
            });
        }
    }
    if ask.autopay.is_some() {
        let confirm = match (known, ask.first_contact_msat) {
            (Some(_), _) => None,
            (None, None) => {
                return Err(ActionError::new(
                    "first_contact",
                    format!("Your first paid message to {who} needs your OK once. Nothing was sent."),
                ))
            }
            (None, Some(msat)) => {
                let msat = msat.min(book.ceiling_msat);
                if msat < ask.max_msat {
                    return Err(ActionError::invalid(format!(
                        "A budget of {} does not cover this message ({}).",
                        amount(msat), amount(ask.max_msat)
                    )));
                }
                Some(msat)
            }
        };
        return Ok(Plan { route: Route::Budget, confirm });
    }
    ask.window?;
    let confirm = match (known, ask.first_contact_msat) {
        (None, Some(msat)) if msat <= book.ceiling_msat && msat >= ask.max_msat => Some(msat),
        _ => None,
    };
    Ok(Plan { route: Route::Window, confirm })
}

// ---- persistence --------------------------------------------------------------

fn unreadable(detail: impl std::fmt::Display) -> ActionError {
    ActionError::new("budget_unreadable", format!("Your budget file could not be read or written ({detail}). Automatic payments are off."))
}

/// `app-spend/budget-<first 16 hex of node id>.json`: one book per identity.
pub fn book_path(dir: &Path, node_id: &str) -> PathBuf {
    let short: String = node_id.chars().filter(|c| c.is_ascii_hexdigit()).take(16).collect::<String>().to_ascii_lowercase();
    dir.join(format!("budget-{short}.json"))
}

/// `app-spend/budget-<first 16 hex>.established`: an empty marker that this
/// identity's book has been written at least once.
///
/// A book is *established* when this marker is present (anything at the path,
/// a dangling symlink included). It is created right after the first book
/// rename succeeds, and on the first successful load of a book written by an
/// older build that had no marker. A marker that could not be written after a
/// committed save does not fail that save; the next load or save writes it. Once established, a missing book is lost
/// spending history, not a first run: [`load`] refuses it instead of starting
/// a fresh, empty book. A brand-new install, or a new identity, has neither
/// book nor marker and starts empty as before.
///
/// Sibling stores cannot stand in for this marker: `call-index-v2` is written
/// at sign-in before any book exists, and a first send writes
/// `spend-pending.json` before its first book reservation.
pub fn established_path(dir: &Path, node_id: &str) -> PathBuf {
    book_path(dir, node_id).with_extension("established")
}

/// The book's bytes. Windows reads through one verified handle of the
/// private-file layer, so a widened access list, a foreign owner, a link or a
/// reparse point is refused instead of read.
#[cfg(not(windows))]
fn read_book(path: &Path) -> std::io::Result<Vec<u8>> {
    std::fs::read(path)
}

#[cfg(windows)]
fn read_book(path: &Path) -> std::io::Result<Vec<u8>> {
    crate::private_fs::read(path, BOOK_MAX_BYTES).map(|bytes| bytes.to_vec())
}

pub fn load(dir: &Path, node_id: &str) -> Result<Book, ActionError> {
    load_in(dir, node_id, false)
}

/// As [`load`] for this profile: in the mainnet beta a new book starts at that
/// profile's day, and every book is held to its limits (`mainnet_limits.rs`).
pub fn load_in(dir: &Path, node_id: &str, mainnet: bool) -> Result<Book, ActionError> {
    let mut book = read_or_new(dir, node_id, mainnet)?;
    if mainnet { crate::mainnet_limits::narrow_book(&mut book); }
    Ok(book)
}

fn read_or_new(dir: &Path, node_id: &str, mainnet: bool) -> Result<Book, ActionError> {
    let established = established_path(dir, node_id);
    match read_book(&book_path(dir, node_id)) {
        Ok(bytes) => {
            let mut book: Book = serde_json::from_slice(&bytes).map_err(unreadable)?;
            if book.version != BOOK_VERSION || !book.node_id.eq_ignore_ascii_case(node_id) {
                return Err(unreadable("it belongs to another version or identity"));
            }
            if crate::pairing::key::nothing_at(&established) {
                mark_established(dir, node_id).map_err(unreadable)?;
            }
            migrate_beta(&mut book, beta_spend_limits());
            Ok(book)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && crate::pairing::key::nothing_at(&book_path(dir, node_id)) => {
            if !crate::pairing::key::nothing_at(&established) {
                return Err(unreadable("it is missing, but this app has saved one before"));
            }
            let mut book = Book::new(node_id);
            if mainnet { book.ceiling_msat = crate::mainnet_limits::DAY_MSAT; }
            Ok(book)
        }
        Err(e) => Err(unreadable(e)),
    }
}

/// Durable before it returns, so a later missing book is never read as new.
/// Returns the plain I/O error; the caller wraps it with `unreadable`.
#[cfg(unix)]
fn mark_established(dir: &Path, node_id: &str) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new().write(true).create(true).truncate(false).mode(0o600).custom_flags(libc::O_NOFOLLOW)
        .open(established_path(dir, node_id)).and_then(|f| f.sync_all())?;
    std::fs::File::open(dir).and_then(|f| f.sync_all())
}

/// Windows: an empty private marker, created durable or verified if present.
#[cfg(windows)]
fn mark_established(dir: &Path, node_id: &str) -> std::io::Result<()> {
    crate::private_fs::verify_dir(dir)?;
    crate::private_fs::ensure_marker(&established_path(dir, node_id))
}

#[cfg(not(any(unix, windows)))]
fn mark_established(_dir: &Path, _node_id: &str) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "private budget storage is not supported on this platform"))
}

/// Write-then-rename so a crash leaves the old book or the new one, never half.
#[cfg(unix)]
pub fn save(dir: &Path, book: &Book) -> Result<(), ActionError> {
    std::fs::create_dir_all(dir).map_err(unreadable)?;
    let path = book_path(dir, &book.node_id);
    let tmp = path.with_extension("json.tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(&tmp).map_err(unreadable)?;
    file.write_all(&serde_json::to_vec(book).map_err(unreadable)?).map_err(unreadable)?;
    file.sync_all().map_err(unreadable)?;
    #[cfg(test)]
    if faults::hit(dir, faults::Step::Rename) { return Err(unreadable("injected rename failure")); }
    std::fs::rename(&tmp, &path).map_err(unreadable)?;
    // The book is committed from here on, so nothing below fails the save: a
    // caller told the write failed would repeat an edit that already landed,
    // such as a reservation, and count it twice.
    //
    // The marker follows the rename on purpose. Written first, a failed rename
    // or a crash between the two would leave a marker with no book, and every
    // later load would refuse a store that was never written. Written after,
    // the only gap is a committed book without its marker. The next save
    // writes it again, and the next load writes it before it hands the book
    // out, refusing (before any edit) if it still cannot.
    if !mark_after_commit(dir, &book.node_id) {
        // No error detail: it can name the private budget path.
        eprintln!("budget: book saved; its first-write marker was not, and is written again on the next load or save");
        let _ = std::fs::File::open(dir).and_then(|f| f.sync_all());
    }
    Ok(())
}

/// The marker write that follows a committed book rename. True when written.
#[cfg(any(unix, windows))]
fn mark_after_commit(dir: &Path, node_id: &str) -> bool {
    #[cfg(test)]
    if faults::hit(dir, faults::Step::Marker) { return false; }
    mark_established(dir, node_id).is_ok()
}

/// Test-only I/O failures for one budget directory, armed until disarmed.
#[cfg(test)]
pub(crate) mod faults {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub(crate) enum Step {
        /// The book rename fails: nothing is committed.
        Rename,
        /// The marker write after a committed book rename fails.
        Marker,
    }

    static ARMED: Mutex<Vec<(PathBuf, Step)>> = Mutex::new(Vec::new());

    pub(crate) fn arm(dir: &Path, step: Step) {
        ARMED.lock().unwrap_or_else(|e| e.into_inner()).push((dir.to_path_buf(), step));
    }

    pub(crate) fn disarm(dir: &Path) {
        ARMED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(d, _)| d != dir);
    }

    pub(super) fn hit(dir: &Path, step: Step) -> bool {
        ARMED.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(d, s)| d == dir && *s == step)
    }
}

/// Windows: write a private scratch file, check it reads back byte for byte
/// through the same handle, then publish it over the book by handle and flush
/// the folder (the private-file layer). An existing book must verify first,
/// and a leftover scratch from an interrupted save is refused and left as it
/// is, never reused: the save fails closed and nothing is reserved.
#[cfg(windows)]
pub fn save(dir: &Path, book: &Book) -> Result<(), ActionError> {
    crate::pairing::key::restrict_dir(dir).map_err(unreadable)?;
    let path = book_path(dir, &book.node_id);
    let bytes = serde_json::to_vec(book).map_err(unreadable)?;
    #[cfg(test)]
    if faults::hit(dir, faults::Step::Rename) { return Err(unreadable("injected rename failure")); }
    crate::private_fs::write_replacing_verified(
        &path.with_extension("json.tmp"),
        &path,
        &bytes,
        unreadable,
        |readback| if readback == bytes.as_slice() { Ok(()) } else { Err(unreadable("the saved book does not read back")) },
    )?;
    // Committed from here on; see the Unix save for why the marker follows.
    if !mark_after_commit(dir, &book.node_id) {
        eprintln!("budget: book saved; its first-write marker was not, and is written again on the next load or save");
        let _ = crate::private_fs::sync_dir(dir);
    }
    Ok(())
}

#[cfg(not(any(unix, windows)))]
pub fn save(_dir: &Path, _book: &Book) -> Result<(), ActionError> {
    Err(unreadable("private budget storage is not supported on this platform"))
}

// ---- what the renderer sees ---------------------------------------------------

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub target: String,
    pub room: bool,
    /// None: paid under a ten-minute window, never confirmed for autopay.
    pub limit_msat: Option<u64>,
    pub unsettled_msat: u64,
    /// Proven payments only; excludes reservations and unreported fees.
    pub spent_msat: u64,
    /// Conservative amount used for limit enforcement, including unknown fees.
    pub accounted_msat: u64,
    pub fee_unknown: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct BudgetView {
    /// The verified node request this action acts on; null without a node request.
    pub request_id: Option<String>,
    /// Node op of the spending window this action armed; null if none or unknown.
    pub granted_op: Option<String>,
    /// The pending elevation completed to arm autopay; null without one or when closed.
    pub armed_by_request: Option<String>,
    pub paused: bool,
    pub autopay: AutopayView,
    /// A budget approval is waiting for the owner at the node.
    pub waiting_for_owner: bool,
    pub preset: PresetId,
    pub ceiling_msat: u64,
    /// Proven payments only; excludes reservations and unreported fees.
    pub spent_msat: u64,
    /// Conservative amount used for limit enforcement, including unknown fees.
    pub accounted_msat: u64,
    pub fee_unknown: bool,
    /// Reserved ceilings for sends whose outcome is not known yet; separate from paid.
    pub unsettled_msat: u64,
    pub rows: Vec<Row>,
    pub presets: Vec<Preset>,
    pub window_ms: u64,
    pub max_daily_msat: u64,
    /// The live G1 node grant this run's approvals are bounded by, if any.
    pub node_grant: Option<GrantSummary>,
    /// Too many unresolved sends to track another: `plan` refuses every paid send
    /// (`budget_ledger_full`) until some resolve.
    pub ledger_full: bool,
    /// VITE_BETA_SPEND_LIMITS: the rolling week's limit and what it holds now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub week_msat: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub week_accounted_msat: Option<u64>,
    /// What an owner device may approve on this box (`spend_bounds_v1`), or
    /// this version's fixed numbers when the box does not report them.
    pub spend_bounds: SpendBoundsView,
    /// The live weekly budget at the box: room left in its rolling day and in
    /// its week. Absent without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub box_budget: Option<BoxBudgetView>,
    /// The host's open spend record that holds new sends (its id), read from
    /// the journal's snapshot; null when none. Lets the page end its own hold
    /// when an answer it missed already ended the record, and never sooner.
    pub open_record: Option<String>,
    /// Paid, undelivered records that hold only their own contact: enough for
    /// each one's card after a restart (the host keeps no words).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parked: Option<Vec<ParkedView>>,
}

/// A parked record as the page sees it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ParkedView {
    pub id: String,
    pub peer: String,
    pub paid_msat: u64,
}

/// A live weekly budget as the box counts it (`GET /pair/grant` allowance).
/// `day_left_msat` leaves out what an open approval already holds.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxBudgetView {
    pub daily_msat: u64,
    pub day_left_msat: u64,
    pub weekly_msat: u64,
    pub week_left_msat: u64,
    /// The most one payment may be, as signed. A call's whole hold and its offer count as one.
    pub per_call_max_msat: u64,
}

impl BoxBudgetView {
    pub fn of(allowance: &crate::grant::Allowance, now_s: i64) -> Option<Self> {
        if !allowance.weekly_live(now_s) {
            return None;
        }
        Some(Self {
            daily_msat: allowance.daily_msat,
            day_left_msat: allowance.remaining_msat.min(allowance.daily_msat),
            weekly_msat: allowance.weekly_msat?,
            week_left_msat: allowance.weekly_remaining_msat?,
            per_call_max_msat: allowance.per_call_max_msat,
        })
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct SpendBoundsView {
    #[serde(flatten)]
    pub bounds: crate::grant::SpendBounds,
    /// The box reported these; false: the compiled-in defaults.
    pub reported: bool,
    /// The box did not answer its last read: these are kept from before (or
    /// the defaults), and no weekly budget is offered or approved on them.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub old: bool,
}

impl SpendBoundsView {
    pub fn of(reported: Option<crate::grant::SpendBounds>) -> Self {
        Self::kept(reported, false)
    }

    pub fn kept(reported: Option<crate::grant::SpendBounds>, old: bool) -> Self {
        Self { bounds: reported.unwrap_or(crate::grant::SpendBounds::DEFAULT), reported: reported.is_some(), old }
    }
}

pub fn view(book: &Book, autopay: AutopayView, waiting_for_owner: bool, now_ms: u64) -> BudgetView {
    let row = |target: &str, room: bool, limit_msat| {
        let entries: Vec<_> = book.ledger.iter().filter(|e| e.target == target && e.room == room && in_window(e, now_ms)).collect();
        Row {
            target: target.into(), room, limit_msat,
            spent_msat: entries.iter().filter(|e| e.settled).map(|e| e.paid.map_or(0, |p| p.msat)).sum(),
            unsettled_msat: entries.iter().filter(|e| !e.settled).map(|e| e.msat).sum(),
            accounted_msat: entries.iter().map(|e| e.msat).sum(),
            fee_unknown: entries.iter().any(|e| e.settled && e.paid.is_none_or(|p| p.fee_unknown)),
        }
    };
    let mut rows: Vec<Row> = Vec::new();
    for room in [false, true] {
        for (target, limit) in book.map(room) {
            rows.push(row(target, room, Some(*limit)));
        }
    }
    for e in book.ledger.iter().filter(|e| in_window(e, now_ms)) {
        if !rows.iter().any(|r| r.target == e.target && r.room == e.room) {
            rows.push(row(&e.target, e.room, None));
        }
    }
    rows.sort_by(|a, b| b.spent_msat.cmp(&a.spent_msat).then(a.target.cmp(&b.target)));
    BudgetView {
        request_id: None,
        granted_op: None,
        armed_by_request: None,
        paused: book.paused, autopay, waiting_for_owner, preset: book.preset,
        ceiling_msat: book.ceiling_msat,
        spent_msat: rows.iter().map(|r| r.spent_msat).sum(),
        unsettled_msat: rows.iter().map(|r| r.unsettled_msat).sum(),
        accounted_msat: book.spent_total(now_ms),
        fee_unknown: rows.iter().any(|r| r.fee_unknown),
        rows, presets: PRESETS.iter().copied().filter(|p| p.ceiling_msat <= book.max_daily_msat()).collect(), window_ms: BUDGET_WINDOW_MS,
        max_daily_msat: book.max_daily_msat(), node_grant: None,
        ledger_full: book.full(),
        week_msat: book.week_msat,
        week_accounted_msat: book.week_msat.map(|_| book.spent_week(now_ms)),
        spend_bounds: SpendBoundsView::of(None),
        box_budget: None,
        open_record: None,
        parked: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `payment_outcome` reads one ledger line by its id: settled above 0, not
    /// settled, and everything it cannot vouch for (a proven 0 included).
    #[test]
    fn payment_outcome_maps_the_ledger_line_and_never_guesses() {
        let line = |id: &str, settled: bool, paid: Option<u64>| Entry {
            id: id.into(), at_ms: 1, target: "t".into(), room: false, msat: 5000, settled,
            paid: paid.map(|msat| Paid { msat, fee_unknown: false }),
        };
        let mut b = Book::new("n");
        b.ledger = vec![
            line("paid", true, Some(5000)),
            line("zero", true, Some(0)),
            line("open", false, None),
            line("open-evidence", false, Some(5000)),
            line("no-evidence", true, None),
            line("twice", false, None),
            line("twice", true, Some(5000)),
            line("compacted:merged", true, Some(5000)),
        ];
        assert_eq!(payment_outcome(&b, "paid"), "settled");
        assert_eq!(payment_outcome(&b, "zero"), "unknown", "a settled 0 may be a failure or a duplicate: never \"failed\"");
        assert_eq!(payment_outcome(&b, "open"), "open");
        assert_eq!(payment_outcome(&b, "open-evidence"), "open", "not settled stays open, whatever evidence it holds");
        assert_eq!(payment_outcome(&b, "no-evidence"), "unknown", "settled without a proven amount is never paid");
        assert_eq!(payment_outcome(&b, "twice"), "unknown", "an id on two lines is ambiguous");
        assert_eq!(payment_outcome(&b, "merged"), "unknown", "merged by compaction: its own line is gone");
        assert_eq!(payment_outcome(&b, "compacted:merged"), "unknown");
        assert_eq!(payment_outcome(&b, "missing"), "unknown");
        assert_eq!(payment_outcome(&b, ""), "unknown");
    }

    /// A second attempt at an invoice an earlier attempt already paid settles
    /// at 0 (`settle_payment`): its outcome is unknown, never failed, and the
    /// first attempt still reads settled.
    #[test]
    fn a_second_attempt_at_a_paid_invoice_never_reads_failed() {
        let hash = "ab".repeat(32);
        let mut b = Book::new("n");
        b.reserve("first", INVOICE_PAYMENTS, false, 5000, 1);
        b.reserve("second", INVOICE_PAYMENTS, false, 5000, 2);
        b.settle_payment("first", &hash, 5000, 3);
        b.settle_payment("second", &hash, 5000, 4);
        let line = |id: &str| b.ledger.iter().find(|e| e.id == id).unwrap().clone();
        assert_eq!((line("second").settled, line("second").msat), (true, 0), "booked as the duplicate it is");
        assert_eq!(payment_outcome(&b, "first"), "settled");
        assert_eq!(payment_outcome(&b, "second"), "unknown");
    }

    #[test]
    fn paid_totals_exclude_in_flight_ceiling_but_limits_include_it() {
        let mut book = Book::new(ME);
        book.set_limit(ROBIN, false, 50_000).unwrap();
        book.reserve("paid", ROBIN, false, 6000, T);
        book.settle("paid", 1000, T);
        book.reserve("pending", ROBIN, false, 6000, T);
        let view = serde_json::to_value(view(&book, Autopay::default().view(T), false, T)).unwrap();
        assert_eq!(view["spent_msat"], 1000);
        assert_eq!(view["unsettled_msat"], 6000);
        assert_eq!(view["rows"][0]["spent_msat"], 1000);
        assert_eq!(view["rows"][0]["unsettled_msat"], 6000);
        assert_eq!(book.spent_total(T), 7000, "enforcement still includes reservations");
    }

    #[test]
    fn old_allowances_are_unknown_and_paid_evidence_survives_restart_and_compaction() {
        let mut book = Book::new(ME);
        book.reserve("legacy", ROBIN, false, 6000, T);
        book.settle("legacy", 6000, T);
        let mut old = serde_json::to_value(&book).unwrap();
        old["ledger"][0].as_object_mut().unwrap().remove("paid");
        let mut book: Book = serde_json::from_value(old).unwrap();
        let legacy = view(&book, Autopay::default().view(T), false, T);
        assert_eq!((legacy.spent_msat, legacy.accounted_msat), (0, 6000));
        assert!(legacy.fee_unknown, "old ceilings do not prove payments");
        for i in 0..LEDGER_MAX {
            book.reserve(&format!("new-{i}"), ROBIN, false, 6000, T);
            book.settle(&format!("new-{i}"), 6000, T);
            book.ledger.last_mut().unwrap().paid = Some(Paid { msat: 1000, fee_unknown: true });
        }
        book.prune(T);
        assert_eq!(book.ledger.len(), 1);
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &book).unwrap();
        let loaded = load(dir.path(), ME).unwrap();
        let shown = view(&loaded, Autopay::default().view(T), false, T);
        assert_eq!(shown.spent_msat, 20_000_000);
        assert_eq!(shown.accounted_msat, 120_006_000);
        assert_eq!(shown.unsettled_msat, 0);
        assert!(shown.fee_unknown);
    }

    #[test]
    fn the_view_says_when_the_ledger_is_full_as_plan_refuses() {
        let mut book = Book::new(ME);
        assert!(!view(&book, Autopay::default().view(T), false, T).ledger_full);
        for i in 0..LEDGER_MAX {
            book.reserve(&format!("open-{i}"), ROBIN, false, 1, T);
        }
        assert!(book.full());
        assert!(view(&book, Autopay::default().view(T), false, T).ledger_full);
        assert_eq!(plan(&book, ask(ROBIN, 1, Some(1_000_000))).unwrap_err().code, "budget_ledger_full");
    }

    const ME: &str = "1111111111111111111111111111111111111111111111111111111111111111";

    /// The beta week: a rolling seven days in the book, counted after the
    /// day's ledger lines are pruned, and gone once seven days have passed.
    #[test]
    fn beta_week_limit_counts_seven_rolling_days() {
        const D: u64 = DAY_MS;
        let t0 = 10 * D;
        let mut b = Book::new_for(ME, true);
        assert_eq!(b.week_msat, Some(BETA_WEEK_MSAT));
        for i in 0..4u64 {
            let id = format!("p{i}");
            b.reserve(&id, INVOICE_PAYMENTS, false, 6_000_000, t0 + i * D);
            b.settle(&id, 6_000_000, t0 + i * D);
            b.prune(t0 + i * D);
        }
        let ask = |b: &Book, max_msat: u64, now_ms: u64| plan(b, Ask {
            target: INVOICE_PAYMENTS, room: false, max_msat, first_contact_msat: None,
            autopay: None, window: Ok(()), now_ms,
        });
        let now = t0 + 3 * D + 1;
        b.prune(now);
        // Only today's payment is still a ledger line; the week still has all four.
        assert_eq!(b.ledger.len(), 1);
        assert_eq!(b.spent_week(now), 24_000_000);
        // The day has room; the week does not.
        let refused = ask(&b, 2_000_000, now).unwrap_err();
        assert_eq!(refused.code, "week_exhausted");
        assert!(refused.message.contains("Nothing was sent"), "{}", refused.message);
        assert!(ask(&b, 1_000_000, now).is_ok());
        // Seven days after the first payment, it no longer counts.
        let later = t0 + 7 * D + 1;
        b.prune(later);
        assert_eq!(b.spent_week(later), 18_000_000);
        assert!(ask(&b, 6_000_000, later).is_ok());
        let shown = view(&b, Autopay::default().view(later), false, later);
        assert_eq!((shown.week_msat, shown.week_accounted_msat), (Some(BETA_WEEK_MSAT), Some(18_000_000)));
        // An unsettled reservation counts in the week whatever its age.
        b.reserve("open", INVOICE_PAYMENTS, false, 3_000_000, t0);
        assert_eq!(b.spent_week(later), 21_000_000);
        // Without the flag there is no week, and the saved and shown JSON are as before.
        let plain = Book::new_for(ME, false);
        assert_eq!(plain.week_msat, None);
        let saved = serde_json::to_value(&plain).unwrap();
        assert!(saved.get("week_msat").is_none() && saved.get("week_tally").is_none());
        let shown = serde_json::to_value(view(&plain, Autopay::default().view(1), false, 1)).unwrap();
        assert!(shown.get("week_msat").is_none() && shown.get("week_accounted_msat").is_none());
    }

    /// The week refusal names when enough of the week rolls off for this send:
    /// pruned and settled lines leave seven days after they were counted, an
    /// unsettled reservation never does, so then no time is known.
    #[test]
    fn beta_week_refusal_says_when_the_week_opens_again() {
        const D: u64 = DAY_MS;
        let t0 = 10 * D;
        let mut b = Book::new_for(ME, true);
        // The week alone: a day as large as the week.
        b.set_ceiling(BETA_WEEK_MSAT);
        for (i, msat) in [(0u64, 6_000_000u64), (1, 6_000_000), (2, 6_000_000), (3, 6_000_000)] {
            let id = format!("p{i}");
            b.reserve(&id, INVOICE_PAYMENTS, false, msat, t0 + i * D);
            b.settle(&id, msat, t0 + i * D);
            b.prune(t0 + i * D);
        }
        let ask = |b: &Book, max_msat: u64, now_ms: u64| plan(b, Ask {
            target: INVOICE_PAYMENTS, room: false, max_msat, first_contact_msat: None,
            autopay: None, window: Ok(()), now_ms,
        });
        let now = t0 + 3 * D + 1;
        // 24,000 used: 2,000 fits once the first 6,000 leaves; 8,000 once the second does.
        assert_eq!(ask(&b, 2_000_000, now).unwrap_err().opens_at_ms, Some(t0 + 7 * D));
        assert_eq!(ask(&b, 8_000_000, now).unwrap_err().opens_at_ms, Some(t0 + D + 7 * D));
        assert!(ask(&b, 2_000_000, t0 + 7 * D).is_ok(), "open at the time it named");
        // More than the whole week, or held by a reservation that never rolls off: no time.
        assert_eq!(ask(&b, BETA_WEEK_MSAT + 1, now).unwrap_err().opens_at_ms, None);
        b.reserve("open", INVOICE_PAYMENTS, false, 20_000_000, now);
        assert_eq!(ask(&b, 6_000_000, now).unwrap_err().opens_at_ms, None);
        // Other refusals carry none.
        assert_eq!(serde_json::to_value(ActionError::new("ceiling_exhausted", "x")).unwrap().get("opens_at_ms"), None);
    }

    /// The beta flag adds the week to a book saved before; it never raises a
    /// number the owner approved, and an owner's lower week stays.
    #[test]
    fn beta_flag_adds_the_week_to_an_existing_book_and_never_raises_it() {
        let mut b = Book::new_for(ME, false);
        b.set_ceiling(300_000);
        migrate_beta(&mut b, false);
        assert_eq!(b.week_msat, None);
        migrate_beta(&mut b, true);
        assert_eq!((b.week_msat, b.ceiling_msat), (Some(BETA_WEEK_MSAT), 300_000));
        b.week_msat = Some(5_000_000);
        migrate_beta(&mut b, true);
        assert_eq!(b.week_msat, Some(5_000_000));
        // load applies this build's flag, which is off in tests.
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &Book::new_for(ME, false)).unwrap();
        assert_eq!(load(dir.path(), ME).unwrap().week_msat, None);
        // A beta book survives a save and load with its week and tally.
        let mut beta = Book::new_for(ME, true);
        beta.reserve("x", INVOICE_PAYMENTS, false, 1_000_000, 5);
        beta.settle("x", 1_000_000, 5);
        beta.prune(5 + 2 * DAY_MS);
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &beta).unwrap();
        let loaded = load(dir.path(), ME).unwrap();
        assert_eq!(loaded, beta);
        assert_eq!(loaded.spent_week(5 + 2 * DAY_MS), 1_000_000);
    }

    /// The box's weekly budget in the view: its day and week left, only while
    /// it is a live weekly budget; a console allowance or an ended one is none.
    #[test]
    fn box_budget_shows_the_day_and_the_week_left_of_a_live_weekly_budget() {
        let a = crate::grant::Allowance {
            daily_msat: 12_500_000, per_call_max_msat: 6_000_000, until: 2_000, set_by: "device".into(), set_at: 1_000,
            remaining_msat: 0, weekly_msat: Some(25_000_000), weekly_remaining_msat: Some(13_000_000),
        };
        assert_eq!(BoxBudgetView::of(&a, 1_500), Some(BoxBudgetView {
            daily_msat: 12_500_000, day_left_msat: 0, weekly_msat: 25_000_000, week_left_msat: 13_000_000, per_call_max_msat: 6_000_000,
        }));
        assert_eq!(BoxBudgetView::of(&a, 2_000), None, "ended");
        assert_eq!(BoxBudgetView::of(&crate::grant::Allowance { weekly_msat: None, weekly_remaining_msat: None, ..a.clone() }, 1_500), None);
        // Never more left in the day than the day.
        let odd = BoxBudgetView::of(&crate::grant::Allowance { remaining_msat: 99_000_000, ..a }, 1_500).unwrap();
        assert_eq!(odd.day_left_msat, 12_500_000);
        // The most one payment may be, as it was signed: a call holds as one.
        assert_eq!(serde_json::to_value(&odd).unwrap()["per_call_max_msat"], 6_000_000);
        let shown = serde_json::to_value(view(&Book::new(ME), Autopay::default().view(1), false, 1)).unwrap();
        assert!(shown.get("box_budget").is_none());
    }

    /// VITE_BETA_SPEND_LIMITS: only a book this app never saved starts at the
    /// beta limit; a saved book keeps the numbers it has, whatever the build.
    #[test]
    fn beta_spend_limits_start_only_a_new_book_higher() {
        // The test build has the flag off: Book::new is unchanged.
        assert!(!beta_spend_limits());
        assert_eq!(Book::new(ME).ceiling_msat, preset(PresetId::Careful).ceiling_msat);
        assert_eq!(Book::new_for(ME, false), Book::new(ME));
        assert_eq!(BETA_BOOK_CEILING_MSAT, 12_500_000);
        let beta = Book::new_for(ME, true);
        assert_eq!(beta.ceiling_msat, BETA_BOOK_CEILING_MSAT);
        assert_eq!(beta.preset, PresetId::Careful);
        assert!(beta.ceiling_msat <= MAX_DAILY_MSAT);
        // The beta day, no lower: the first number of any profile's new book
        // (a mainnet profile's too) comes from here.
        assert_eq!(new_book_ceiling_msat(true), BETA_DAY_MSAT);
        assert!(BETA_DAY_MSAT < BETA_WEEK_MSAT && BETA_DAY_MSAT * 2 >= BETA_WEEK_MSAT);
        assert!(new_book_ceiling_msat(true) >= BETA_PER_PAYMENT_MSAT);
        assert_eq!(new_book_ceiling_msat(false), preset(PresetId::Careful).ceiling_msat);
        assert_eq!(PRESETS[0].id, PresetId::default());
        // A 5,000-sat payment (5,010 all-in) fits the beta book, not today's.
        let ask = |b: &Book| plan(b, Ask {
            target: INVOICE_PAYMENTS, room: false, max_msat: 5_010_000, first_contact_msat: None,
            autopay: None, window: Ok(()), now_ms: 1,
        });
        assert!(ask(&beta).is_ok());
        assert_eq!(ask(&Book::new(ME)).unwrap_err().code, "ceiling_exhausted");
        // An existing book is loaded as saved: never raised to the beta number.
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &Book::new_for(ME, false)).unwrap();
        assert_eq!(load(dir.path(), ME).unwrap().ceiling_msat, preset(PresetId::Careful).ceiling_msat);
    }
    const ROBIN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const KIM: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const T: u64 = 1_790_000_000_000;

    fn ask(target: &str, max: u64, autopay: Option<u64>) -> Ask<'_> {
        Ask {
            target,
            room: false,
            max_msat: max,
            first_contact_msat: None,
            autopay,
            window: Err(ActionError::new("spend_locked", "approve")),
            now_ms: T,
        }
    }

    /// Plant a book file as the platform store would hold it: plain on Unix,
    /// through the private-file layer on Windows (a plain file there is not
    /// private and is refused before its contents are read).
    /// The private-file layer refuses an elevated process, so tests that
    /// plant through it return early there, like the Windows store tests.
    fn plant(path: &Path, bytes: &[u8]) {
        #[cfg(windows)]
        crate::private_fs::write_replacing_verified(&path.with_extension("plant"), path, bytes, |e| e, |_| Ok(())).unwrap();
        #[cfg(not(windows))]
        std::fs::write(path, bytes).unwrap();
    }

    fn book_with_robin(limit: u64) -> Book {
        let mut b = Book::new(ME);
        b.set_limit(ROBIN, false, limit).unwrap();
        b
    }

    #[test]
    fn fractional_budget_refusals_use_explicit_integer_msat() {
        let b = book_with_robin(2000);
        let error = plan(&b, ask(ROBIN, 21187, Some(500_000))).unwrap_err();
        assert!(error.message.contains("used 0 sats of 2 sats"), "{}", error.message);
        assert!(error.message.contains("costs 21187 msat"), "{}", error.message);
        assert!(!error.message.contains("21.187"));
        let mut b = Book::new(ME);
        b.set_ceiling(21187);
        assert!(b.set_limit(ROBIN, false, 22000).unwrap_err().message.contains("21187 msat"));
    }

    #[test]
    fn inside_the_budget_pays_automatically() {
        let b = book_with_robin(50_000);
        assert_eq!(plan(&b, ask(ROBIN, 2000, Some(500_000))).unwrap(), Plan { route: Route::Budget, confirm: None });
    }

    #[test]
    fn strangers_are_never_paid_automatically() {
        let b = Book::new(ME);
        assert_eq!(plan(&b, ask(KIM, 1000, Some(500_000))).unwrap_err().code, "first_contact");
        let mut confirmed = ask(KIM, 1000, Some(500_000));
        confirmed.first_contact_msat = Some(20_000);
        assert_eq!(plan(&b, confirmed).unwrap(), Plan { route: Route::Budget, confirm: Some(20_000) });
        // A confirmation cannot choose a budget smaller than the message.
        let mut tiny = ask(KIM, 5000, Some(500_000));
        tiny.first_contact_msat = Some(1000);
        assert_eq!(plan(&b, tiny).unwrap_err().code, "invalid");
        // Nor above the approved total.
        let mut huge = ask(KIM, 1000, Some(500_000));
        huge.first_contact_msat = Some(MAX_DAILY_MSAT);
        assert_eq!(plan(&b, huge).unwrap().confirm, Some(b.ceiling_msat));
    }

    #[test]
    fn exhaustion_is_refused_with_the_numbers() {
        let mut b = book_with_robin(5000);
        b.reserve("r1", ROBIN, false, 2000, T - 1000);
        b.settle("r1", 2000, T);
        b.reserve("r2", ROBIN, false, 2000, T - 500);
        assert!(plan(&b, ask(ROBIN, 1000, Some(500_000))).is_ok());
        let e = plan(&b, ask(ROBIN, 2000, Some(500_000))).unwrap_err();
        assert_eq!(e.code, "budget_exhausted");
        assert!(e.message.contains("used 4 sats of 5 sats"), "{}", e.message);
        // The contact budget holds inside a ten-minute window too.
        let mut windowed = ask(ROBIN, 2000, None);
        windowed.window = Ok(());
        assert_eq!(plan(&b, windowed).unwrap_err().code, "budget_exhausted");
    }

    #[test]
    fn the_daily_total_caps_every_contact_together() {
        let mut b = Book::new(ME);
        b.set_ceiling(10_000);
        b.set_limit(ROBIN, false, 8000).unwrap();
        b.set_limit(KIM, false, 8000).unwrap();
        b.reserve("r1", ROBIN, false, 8000, T - 10);
        let e = plan(&b, ask(KIM, 3000, Some(10_000))).unwrap_err();
        assert_eq!(e.code, "ceiling_exhausted");
        // The narrower of the approved total and the book's own number wins.
        assert!(plan(&b, ask(KIM, 2000, Some(10_000))).is_ok());
        assert_eq!(plan(&b, ask(KIM, 2000, Some(9_000))).unwrap_err().code, "ceiling_exhausted");
    }

    #[test]
    fn a_rolling_day_forgets_old_spends_and_keeps_future_dated_ones() {
        let mut b = book_with_robin(5000);
        b.ledger.push(Entry { id: "old".into(), at_ms: T - DAY_MS, target: ROBIN.into(), room: false, msat: 5000, settled: true, paid: Some(Paid { msat: 5000, fee_unknown: false }) });
        b.ledger.push(Entry { id: "skew".into(), at_ms: T + 60_000, target: ROBIN.into(), room: false, msat: 3000, settled: true, paid: Some(Paid { msat: 3000, fee_unknown: false }) });
        assert_eq!(b.spent(ROBIN, false, T), 3000);
        b.prune(T);
        assert_eq!(b.ledger.len(), 1);
    }

    /// The clock is set back 25 hours, a payment is made, and it is set right again: the payment
    /// counts a whole day from the latest time the book has seen, never from the earlier clock.
    #[test]
    fn a_clock_set_back_frees_no_room() {
        let mut b = book_with_robin(5000);
        b.week_msat = Some(9_000);
        b.reserve("first", ROBIN, false, 3000, T);
        b.settle("first", 3000, T);
        let back = T - DAY_MS - DAY_MS / 24;
        assert_eq!(b.spent_total(back), 3000, "a later line still counts under the earlier clock");
        b.reserve("second", ROBIN, false, 2000, back);
        b.settle("second", 2000, back);
        assert_eq!((b.spent_total(T + 1), b.spent_week(T + 1)), (5000, 5000));
        assert_eq!(b.spent_week(T + WEEK_MS - DAY_MS), 5000);
        assert_eq!(b.spent_total(T + DAY_MS), 0);
        // A clock that once ran far ahead does not hold every later payment for as long.
        let mut far = book_with_robin(5000);
        far.reserve("ahead", ROBIN, false, 1000, T + 400 * DAY_MS);
        far.reserve("now", ROBIN, false, 1000, T);
        assert_eq!(far.ledger[1].at_ms, T);
    }

    #[test]
    fn pause_refuses_everything_first() {
        let mut b = book_with_robin(50_000);
        b.paused = true;
        let mut windowed = ask(ROBIN, 1000, None);
        windowed.window = Ok(());
        assert_eq!(plan(&b, windowed).unwrap_err().code, "budget_paused");
        assert_eq!(plan(&b, ask(ROBIN, 1000, Some(500_000))).unwrap_err().code, "budget_paused");
    }

    #[test]
    fn without_an_approval_the_window_decides_and_strangers_stay_unconfirmed() {
        let b = Book::new(ME);
        assert_eq!(plan(&b, ask(KIM, 1000, None)).unwrap_err().code, "spend_locked");
        let mut windowed = ask(KIM, 1000, None);
        windowed.window = Ok(());
        assert_eq!(plan(&b, windowed).unwrap(), Plan { route: Route::Window, confirm: None });
    }

    #[test]
    fn limits_only_narrow_below_the_approved_total() {
        let mut b = Book::new(ME);
        assert_eq!(b.set_limit(ROBIN, false, b.ceiling_msat + 1).unwrap_err().code, "invalid");
        b.set_limit(ROBIN, false, 400_000).unwrap();
        b.set_ceiling(100_000);
        assert_eq!(b.limit(ROBIN, false), Some(100_000));
        b.set_limit(ROBIN, false, 0).unwrap();
        assert_eq!(b.limit(ROBIN, false), None, "zero forgets: they are a stranger again");
    }

    #[test]
    fn reservations_settle_or_release() {
        let mut b = book_with_robin(50_000);
        b.reserve("r1", ROBIN, false, 2000, T);
        b.reserve("r2", ROBIN, false, 2000, T);
        b.settle("r1", 1500, T);
        b.release("r2");
        assert_eq!(b.spent(ROBIN, false, T), 1500);
        let v = view(&b, Autopay::default().view(T), false, T);
        assert_eq!((v.spent_msat, v.unsettled_msat), (1500, 0));
    }

    #[test]
    fn the_book_survives_a_restart_and_holds_no_authority() {
        let dir = tempfile::tempdir().unwrap();
        let mut b = book_with_robin(50_000);
        b.reserve("r1", ROBIN, false, 2000, T);
        b.settle("r1", 2000, T);
        b.reserve("r2", ROBIN, false, 3000, T);
        save(dir.path(), &b).unwrap();

        let again = load(dir.path(), ME).unwrap();
        assert_eq!(again, b);
        assert_eq!(again.spent(ROBIN, false, T), 5000, "unknown outcomes stay reserved at their ceiling");

        let raw = std::fs::read_to_string(book_path(dir.path(), ME)).unwrap().to_ascii_lowercase();
        for word in ["spend\"", "scope", "grant", "token", "approv", "until", "basis", "preimage", "plaintext"] {
            assert!(!raw.contains(word), "{word} must never reach the budget file: {raw}");
        }
        // A new process starts with no approval, whatever the file says.
        assert_eq!(Autopay::default().view(T).state, AutopayState::Off);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(book_path(dir.path(), ME)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn legacy_book_without_payment_identities_keeps_existing_charges() {
        #[cfg(windows)]
        if crate::private_fs::fixtures::elevated() { return; }
        let dir = tempfile::tempdir().unwrap();
        let mut book = book_with_robin(50_000);
        book.reserve("settled", ROBIN, false, 2000, T);
        book.settle("settled", 1500, T);
        book.reserve("pending", ROBIN, false, 3000, T);
        let mut legacy = serde_json::to_value(&book).unwrap();
        legacy.as_object_mut().unwrap().remove("accounted_payments");
        plant(&book_path(dir.path(), ME), legacy.to_string().as_bytes());
        let loaded = load(dir.path(), ME).unwrap();
        assert_eq!(loaded.spent_total(T), 4500);
        assert!(loaded.accounted_payments.is_empty());
        assert_eq!(loaded.ledger, book.ledger);
    }

    #[test]
    fn a_damaged_or_foreign_book_fails_closed() {
        #[cfg(windows)]
        if crate::private_fs::fixtures::elevated() { return; }
        let dir = tempfile::tempdir().unwrap();
        plant(&book_path(dir.path(), ME), b"{not json");
        assert_eq!(load(dir.path(), ME).unwrap_err().code, "budget_unreadable");
        let mut other = Book::new(ME);
        other.node_id = ROBIN.into();
        plant(&book_path(dir.path(), ME), &serde_json::to_vec(&other).unwrap());
        assert_eq!(load(dir.path(), ME).unwrap_err().code, "budget_unreadable");
        let mut planted = serde_json::to_value(Book::new(ME)).unwrap();
        planted["grant"] = serde_json::json!(true);
        plant(&book_path(dir.path(), ME), planted.to_string().as_bytes());
        assert_eq!(load(dir.path(), ME).unwrap_err().code, "budget_unreadable", "unknown fields are refused");
        assert_eq!(load(tempfile::tempdir().unwrap().path(), ME).unwrap(), Book::new(ME));
    }

    #[test]
    fn autopay_expires_narrows_and_locks() {
        let mut a = Autopay::default();
        a.arm(T, 10_000, SpendBasis::AppLock);
        let g = a.generation();
        assert!(a.check_generation(g, T + 1).is_ok());
        a.narrow(20_000);
        assert_eq!(a.ceiling(T), Some(10_000), "narrow never raises");
        a.narrow(4_000);
        assert_eq!(a.ceiling(T), Some(4_000));
        assert_eq!(a.check_generation(g, T + BUDGET_WINDOW_MS).unwrap_err().code, "budget_needed");
        assert_eq!(a.view(T + BUDGET_WINDOW_MS).state, AutopayState::Expired);
        a.arm(T, 10_000, SpendBasis::AppLock);
        let g = a.generation();
        a.lock();
        assert!(a.check_generation(g, T).is_err());
        assert_eq!(a.view(T).state, AutopayState::Off);
    }

    #[test]
    fn the_view_lists_budgets_and_unbudgeted_spends() {
        let mut b = book_with_robin(50_000);
        b.reserve("r1", KIM, false, 1000, T);
        let v = view(&b, Autopay::default().view(T), false, T);
        assert_eq!(v.rows.len(), 2);
        assert_eq!(v.rows.iter().find(|r| r.target == KIM).unwrap(), &Row { target: KIM.into(), room: false, limit_msat: None, spent_msat: 0, accounted_msat: 1000, unsettled_msat: 1000, fee_unknown: false });
        assert_eq!(v.rows.iter().find(|r| r.target == ROBIN).unwrap().limit_msat, Some(50_000));
        assert_eq!(v.unsettled_msat, 1000);
    }

    /// The book on the Windows private-file layer: saved and reloaded through
    /// verified handles, and refused (left unchanged) when the object is not
    /// private or a save was interrupted. Elevated runs are refused by the
    /// layer before any storage, so these tests return early there.
    #[cfg(windows)]
    mod windows_store {
        use super::*;
        use crate::private_fs::fixtures::{elevated, grant_everyone_read, temp_root};

        fn store(name: &str) -> PathBuf {
            temp_root(name).join("app-spend")
        }

        #[test]
        fn a_saved_book_reloads_exactly_and_every_object_is_private() {
            if elevated() { return; }
            let dir = store("budget-w01");
            let mut book = book_with_robin(50_000);
            book.reserve("a", ROBIN, false, 2000, T);
            save(&dir, &book).unwrap();
            assert_eq!(load(&dir, ME).unwrap(), book);
            crate::private_fs::verify_dir(&dir).unwrap();
            crate::private_fs::verify_file(&book_path(&dir, ME)).unwrap();
            crate::private_fs::verify_file(&established_path(&dir, ME)).unwrap();
            assert!(!book_path(&dir, ME).with_extension("json.tmp").exists());
            // A second save replaces the verified book.
            book.settle("a", 1500, T);
            save(&dir, &book).unwrap();
            assert_eq!(load(&dir, ME).unwrap(), book);
        }

        #[test]
        fn a_widened_book_is_refused_and_left_unchanged() {
            if elevated() { return; }
            let dir = store("budget-w02");
            let book = book_with_robin(50_000);
            save(&dir, &book).unwrap();
            let path = book_path(&dir, ME);
            let before = std::fs::read(&path).unwrap();
            grant_everyone_read(&path);
            assert!(load(&dir, ME).is_err(), "a book others can read is not loaded");
            let mut next = book.clone();
            next.reserve("b", ROBIN, false, 1000, T);
            assert!(save(&dir, &next).is_err(), "a book others can read is not replaced");
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }

        #[test]
        fn a_leftover_scratch_fails_the_save_and_is_left_untouched() {
            if elevated() { return; }
            let dir = store("budget-w03");
            let book = book_with_robin(50_000);
            save(&dir, &book).unwrap();
            let scratch = book_path(&dir, ME).with_extension("json.tmp");
            std::fs::write(&scratch, b"{partial").unwrap();
            let mut next = book.clone();
            next.reserve("b", ROBIN, false, 1000, T);
            assert!(save(&dir, &next).is_err());
            assert_eq!(std::fs::read(&scratch).unwrap(), b"{partial");
            assert_eq!(load(&dir, ME).unwrap(), book, "the committed book is unchanged");
        }

        #[test]
        fn a_missing_book_after_one_was_saved_is_refused_not_reset() {
            if elevated() { return; }
            let dir = store("budget-w04");
            save(&dir, &book_with_robin(50_000)).unwrap();
            std::fs::remove_file(book_path(&dir, ME)).unwrap();
            assert!(load(&dir, ME).is_err(), "the marker says a book existed");
            let fresh = store("budget-w05");
            assert_eq!(load(&fresh, ME).unwrap(), Book::new(ME), "a new store starts empty");
        }
    }
}

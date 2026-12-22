//! Which device-key signatures ask for Touch ID.
//!
//! Touch ID is asked once at pairing. After that, on an unlocked Mac, the
//! owner device key signs some approvals without a prompt, as long as what
//! they can release in any 7 days stays within 25,000 sats. Everything else
//! asks: pairing and registration, a new device or client, spend grants and
//! resets for other clients, unlocking the home node, and anything over the
//! ceiling.
//!
//! | Approval | Whose money | Most it releases | Last moment it can | Proved by the signed |
//! |---|---|---|---|---|
//! | weekly card | its own: the pairing's weekly budget | its weekly total | `expires_at` + `window_secs` (at most 7 days) | `max_total_msat` = `budget_msat`, `daily_msat`, `per_call_max_msat`, `window_secs`, `expires_at` |
//! | contact envelope | its own: the pairing's relation grant | its budget | `issued_at` + 5 min + `window_secs` (at most 24 h) | `budget_msat`, `per_act_max_msat`, `window_secs`, `issued_at` |
//! | first contact, same pairing as a card signed here that can still spend and is at least as large | that card's: the node pays it from the pairing's live grant, never above it | nothing more | the card's | `node`, `client`, `client_pubkey`, `epoch` equal to the card's; the larger of `max_total_msat` and `budget_msat` |
//! | any other first contact | counted as its own | the larger of `max_total_msat` and `budget_msat` | `expires_at` + 7 days: the grant's end is not signed, so the longest budget a device can approve | `max_total_msat`, `budget_msat`, `expires_at` |
//!
//! A "pairing" is the exact `node`, `client`, `client_pubkey` and `epoch` the
//! node binds the approval to. Each approval counts from the moment it is
//! signed until 7 days after its last moment, plus a day for calls already
//! under way (by this Mac's clock if that is later than the signed times). So
//! any approvals whose spending can fall in one 7-day stretch are counted
//! together, and a card that replaced an earlier one is counted with it.
//!
//! The figures are read from the exact bytes being signed, so the node
//! verifies what the app counted. Each accepted kind is parsed line by line in
//! the node's order; a missing, extra, repeated, zero or unreadable field, an
//! unknown message, or any doubt about the tally asks for Touch ID.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Mutex;

/// The most a Mac may release without Touch ID in any 7 days (beta default:
/// 25,000 sats).
pub(crate) const WEEKLY_CEILING_MSAT: u64 = 25_000_000;
const WEEK_SECS: i64 = 7 * 86_400;
/// The longest contact envelope the node opens (24 hours).
const ENVELOPE_MAX_SECS: i64 = 86_400;
/// How far the node lets a contact envelope's `issued_at` differ from its clock.
const INTENT_SKEW_SECS: i64 = 300;
/// After a window ends, a call admitted before the end may still pay its
/// minutes. A day covers the longest call.
const SPEND_GRACE_SECS: i64 = 86_400;
/// The tally beside the key's own storage; public figures only. Apple builds.
#[allow(dead_code)]
pub(crate) const LEDGER_FILE: &str = "approval-presence.json";
const LEDGER_VERSION: u8 = 3;
const LEDGER_MAX_BYTES: u64 = 512 * 1024;
const LEDGER_MAX_ENTRIES: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Presence {
    /// The system Touch ID sheet before the key signs.
    Biometric,
    /// No prompt: the key signs on an unlocked Mac.
    Unlocked,
}

/// Where the tally lives. Each build uses one of the two.
#[allow(dead_code)]
pub(crate) enum Scope {
    /// Next to the stored key (Apple builds).
    File(PathBuf),
    /// In memory, per key: builds whose key policy prompts on every use anyway.
    Memory(String),
}

/// What a prompt-free signature can release, from its signed bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Ask {
    /// A weekly budget card: its total, the last moment it can spend by the
    /// node's clock, how long it lasts once applied, and its pairing.
    Card { msat: u64, ends: i64, lasts: i64, pairing: String },
    /// A contact envelope: its budget, the last moment it can spend by the
    /// node's clock, and how long it lasts once applied.
    Envelope { msat: u64, ends: i64, lasts: i64 },
    /// A first contact: the larger of its first payment and contact budget,
    /// the last moment that budget can spend if no card covers it, how long
    /// that is, and its pairing.
    Contact { msat: u64, ends: i64, lasts: i64, pairing: String },
}

/// A field that must be a decimal amount above zero.
fn amount(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|v| *v > 0)
}

/// A field that must be a time in seconds, above zero.
fn time(value: &str) -> Option<i64> {
    amount(value).and_then(|v| i64::try_from(v).ok())
}

/// The values of `lines` in exactly the order of `names`, each `name:value`.
fn fields<'a>(lines: &[&'a str], names: &[&str]) -> Option<Vec<&'a str>> {
    (lines.len() == names.len()).then_some(())?;
    lines.iter().zip(names).map(|(line, name)| line.strip_prefix(name)?.strip_prefix(':')).collect()
}

fn node_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

const OWNER_BASE: [&str; 14] = [
    "node", "kind", "client", "client_pubkey", "epoch", "grant_op", "recipient", "max_total_msat",
    "budget_msat", "per_call_max_msat", "window_secs", "op_id", "nonce", "expires_at",
];

/// The kinds the prompt-free path accepts, with every field that authorises
/// spend, duration or renewal:
///
/// - `bitsov-owner-approval-v1`, `kind:first_contact`: one `recipient`;
///   `max_total_msat` (the first payment, used once within 120 s);
///   `budget_msat` (the contact's persistent cap inside the grant, which
///   covers that payment); `per_call_max_msat` and `window_secs` must be `-`.
///   Counted: the larger of the two amounts. A `-` budget asks.
/// - `bitsov-owner-approval-v1`, `kind:weekly_budget`: `recipient:-`;
///   `max_total_msat` and `budget_msat` (both the weekly total, must match);
///   `per_call_max_msat`, `daily_msat` (each at most the weekly total);
///   `window_secs` (at most 7 days) after `expires_at` (when the node may
///   last apply it): the card can spend until both have passed.
/// - `bitsov-relation-intent-v1`/`-v2`: one `peer`; `level:1`; `budget_msat`;
///   `per_act_max_msat` (at most the budget); `window_secs` (at most 24 h)
///   after `issued_at`. Renewing is a new signature and counts again.
///
/// An optional last line `self_approval:true` is allowed on owner approvals.
pub(crate) fn classify(message: &str) -> Option<Ask> {
    let mut lines: Vec<&str> = message.split('\n').collect();
    match lines.first().copied()? {
        "bitsov-owner-approval-v1" => {
            if lines.last() == Some(&"self_approval:true") {
                lines.pop();
            }
            let kind = lines.get(2)?.strip_prefix("kind:")?;
            let names: Vec<&str> = match kind {
                "weekly_budget" => OWNER_BASE.iter().copied().chain(["daily_msat"]).collect(),
                "first_contact" => OWNER_BASE.to_vec(),
                _ => return None,
            };
            let f = fields(&lines[1..], &names)?;
            let (recipient, max_total, budget, per_call, window) = (f[6], f[7], f[8], f[9], f[10]);
            // The node, client, client_pubkey and epoch lines, labels kept:
            // what the node binds to. One field per line, so no value can
            // carry a newline into another.
            let pairing = [lines[1], lines[3], lines[4], lines[5]].join("\n");
            let expires_at = time(f[13])?;
            if kind == "first_contact" {
                if !node_id(recipient) || per_call != "-" || window != "-" {
                    return None;
                }
                let (first, contact) = (amount(max_total)?, amount(budget)?);
                let ends = expires_at.checked_add(WEEK_SECS)?;
                return Some(Ask::Contact { msat: first.max(contact), ends, lasts: WEEK_SECS, pairing });
            }
            let weekly = amount(max_total)?;
            let (daily, per_call, window) = (amount(f[14])?, amount(per_call)?, time(window)?);
            let ok = recipient == "-" && amount(budget)? == weekly && daily <= weekly
                && per_call <= weekly && window <= WEEK_SECS;
            let ends = expires_at.checked_add(window)?;
            ok.then_some(Ask::Card { msat: weekly, ends, lasts: window, pairing })
        }
        header @ ("bitsov-relation-intent-v1" | "bitsov-relation-intent-v2") => {
            let mut names = vec!["node", "client"];
            if header.ends_with("v2") {
                names.push("epoch");
            }
            names.extend(["device", "peer", "level", "budget_msat", "per_act_max_msat", "window_secs", "issued_at", "nonce"]);
            let f = fields(&lines[1..], &names)?;
            let n = names.len();
            let (peer, level, budget, per_act, window) = (f[n - 7], f[n - 6], f[n - 5], f[n - 4], f[n - 3]);
            let (budget, window) = (amount(budget)?, time(window)?);
            let ok = node_id(peer) && level == "1" && amount(per_act)? <= budget
                && window <= ENVELOPE_MAX_SECS;
            let ends = time(f[n - 2])?.checked_add(INTENT_SKEW_SECS + window)?;
            ok.then_some(Ask::Envelope { msat: budget, ends, lasts: INTENT_SKEW_SECS + window })
        }
        _ => None,
    }
}

/// What signing an approval now does to the tally: the one rule, shared by
/// the signer (`reserve`) and the read-only question (`prompts`).
enum Decision {
    /// Over the ceiling, or any doubt: Touch ID.
    Ask,
    /// A first contact inside a card of its own pairing: no prompt, nothing
    /// new to count.
    Covered,
    /// No prompt, once this entry is counted.
    Count(Entry),
}

fn decide(ledger: &mut Ledger, ask: Ask, now_s: i64) -> Decision {
    // An entry counts until 7 days after it can last spend. One dated after
    // now (a clock set back) is still counted.
    ledger.entries.retain(|e| e.until.saturating_add(WEEK_SECS) > now_s);
    if ledger.entries.len() >= LEDGER_MAX_ENTRIES {
        return Decision::Ask;
    }
    // By the node's signed times, or by this Mac's clock if that is later.
    let end = |ends: i64, lasts: i64| ends.max(now_s.saturating_add(lasts));
    let (msat, until, card) = match ask {
        Ask::Card { msat, ends, lasts, pairing } => (msat, end(ends, lasts), Some(pairing)),
        Ask::Envelope { msat, ends, lasts } => (msat, end(ends, lasts), None),
        Ask::Contact { msat, ends, lasts, pairing } => {
            // Inside the latest card of the same pairing, if that card can
            // still spend and covers it: the node pays it from that pairing's
            // grant, so it releases nothing more.
            let covered = ledger.entries.iter()
                .filter(|e| e.card.as_deref() == Some(pairing.as_str()))
                .max_by_key(|e| e.at)
                .is_some_and(|c| c.until.saturating_sub(SPEND_GRACE_SECS) > now_s && msat <= c.msat);
            if covered {
                return Decision::Covered;
            }
            (msat, end(ends, lasts), None)
        }
    };
    let counted = ledger.entries.iter().fold(0u64, |s, e| s.saturating_add(e.msat));
    if counted.saturating_add(msat) > WEEKLY_CEILING_MSAT {
        return Decision::Ask;
    }
    let until = until.saturating_add(SPEND_GRACE_SECS);
    Decision::Count(Entry { at: now_s, until, msat, card })
}

/// Decide the presence for one signature, and count it when no prompt is
/// asked. The count is written before the signature, so a crash or a refusal
/// later can only make the next approval more likely to ask.
pub(crate) fn reserve(scope: &Scope, message: &str, now_s: i64) -> Presence {
    let Some(ask) = classify(message) else { return Presence::Biometric };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut ledger) = load(scope) else { return Presence::Biometric };
    match decide(&mut ledger, ask, now_s) {
        Decision::Ask => Presence::Biometric,
        Decision::Covered => Presence::Unlocked,
        Decision::Count(entry) => {
            ledger.entries.push(entry);
            match save(scope, ledger) {
                Ok(()) => Presence::Unlocked,
                Err(()) => Presence::Biometric,
            }
        }
    }
}

/// What `reserve` would decide for `message` now, by the same rule, without
/// counting, reserving or writing anything. If the tally changes before the
/// signature, the signer's own decision counts.
pub(crate) fn prompts(scope: &Scope, message: &str, now_s: i64) -> Presence {
    let Some(ask) = classify(message) else { return Presence::Biometric };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut ledger) = load(scope) else { return Presence::Biometric };
    match decide(&mut ledger, ask, now_s) {
        Decision::Ask => Presence::Biometric,
        Decision::Covered | Decision::Count(_) => Presence::Unlocked,
    }
}

/// The pairing lines of the latest card counted for `client`, if any: what a
/// first contact of that client must name to be inside it. Read-only.
pub(crate) fn card_pairing(scope: &Scope, client: &str) -> Option<String> {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let ledger = load(scope).ok()?;
    let line = format!("client:{client}");
    ledger.entries.into_iter()
        .filter(|e| e.card.as_deref().is_some_and(|p| p.split('\n').any(|l| l == line)))
        .max_by_key(|e| e.at)
        .and_then(|e| e.card)
}

static LOCK: Mutex<()> = Mutex::new(());
static MEMORY: Mutex<Option<HashMap<String, Ledger>>> = Mutex::new(None);

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    version: u8,
    /// What was signed without a prompt and can still count.
    entries: Vec<Entry>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    /// When it was signed.
    at: i64,
    /// The last moment it can spend, calls under way included.
    until: i64,
    /// The most it can release, msat.
    msat: u64,
    /// A weekly budget card's pairing (first contacts of the same pairing
    /// inside it add nothing); `None` for anything else.
    card: Option<String>,
}

fn load(scope: &Scope) -> Result<Ledger, ()> {
    match scope {
        Scope::Memory(key) => {
            let memory = MEMORY.lock().unwrap_or_else(|p| p.into_inner());
            Ok(memory.as_ref().and_then(|m| m.get(key)).cloned().unwrap_or_default())
        }
        Scope::File(path) => {
            let file = match std::fs::File::open(path) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Ledger::default()),
                Err(_) => return Err(()),
            };
            let mut text = String::new();
            file.take(LEDGER_MAX_BYTES + 1).read_to_string(&mut text).map_err(|_| ())?;
            if text.len() as u64 > LEDGER_MAX_BYTES {
                return Err(());
            }
            let ledger: Ledger = serde_json::from_str(&text).map_err(|_| ())?;
            if ledger.version != LEDGER_VERSION {
                return Err(());
            }
            Ok(ledger)
        }
    }
}

fn save(scope: &Scope, mut ledger: Ledger) -> Result<(), ()> {
    ledger.version = LEDGER_VERSION;
    match scope {
        Scope::Memory(key) => {
            let mut memory = MEMORY.lock().unwrap_or_else(|p| p.into_inner());
            memory.get_or_insert_with(HashMap::new).insert(key.clone(), ledger);
            Ok(())
        }
        Scope::File(path) => {
            let directory = path.parent().ok_or(())?;
            let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| ())?;
            serde_json::to_writer(&mut file, &ledger).map_err(|_| ())?;
            file.as_file().sync_all().map_err(|_| ())?;
            file.persist(path).map_err(|_| ())?;
            Ok(())
        }
    }
}

/// What the signer chose, per key, for the host tests.
#[cfg(all(test, desktop, not(feature = "mobile")))]
pub(crate) static SIGNED: Mutex<Vec<(Vec<u8>, Presence)>> = Mutex::new(Vec::new());

#[cfg(all(test, desktop, not(feature = "mobile")))]
pub(crate) fn last_signed(key: &[u8]) -> Option<Presence> {
    SIGNED.lock().unwrap().iter().rev().find(|(k, _)| k == key).map(|(_, p)| *p)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_790_000_000;
    const SAT: u64 = 1_000;
    const DAY: i64 = 86_400;
    /// When a 7-day card signed at `NOW` stops counting: its window after its
    /// `expires_at` (NOW + 300), a day for calls under way, then 7 days.
    const CARD_LAPSES: i64 = NOW + 300 + WEEK_SECS + SPEND_GRACE_SECS + WEEK_SECS;

    fn peer() -> String {
        "ab".repeat(32)
    }

    fn owner(kind: &str, recipient: &str, max_total: &str, budget: &str, per_call: &str, window: &str, tail: &str) -> String {
        format!(
            "bitsov-owner-approval-v1\nnode:fp\nkind:{kind}\nclient:requester\nclient_pubkey:AB\nepoch:2\ngrant_op:op-live\nrecipient:{recipient}\nmax_total_msat:{max_total}\nbudget_msat:{budget}\nper_call_max_msat:{per_call}\nwindow_secs:{window}\nop_id:op\nnonce:ab\nexpires_at:1790000300{tail}"
        )
    }

    /// A first contact: `cap` for the first payment, `budget` for the contact.
    fn first_contact(cap: u64, budget: u64) -> String {
        owner("first_contact", &peer(), &cap.to_string(), &budget.to_string(), "-", "-", "\nself_approval:true")
    }

    fn card(weekly: u64) -> String {
        let w = weekly.to_string();
        owner("weekly_budget", "-", &w, &w, &weekly.min(700_000).to_string(), "604800",
            &format!("\ndaily_msat:{}\nself_approval:true", weekly.min(2_500_000)))
    }

    fn intent(budget_msat: u64) -> String {
        format!(
            "bitsov-relation-intent-v1\nnode:fp\nclient:c\ndevice:k\npeer:{}\nlevel:1\nbudget_msat:{budget_msat}\nper_act_max_msat:1\nwindow_secs:86400\nissued_at:1\nnonce:ab",
            peer()
        )
    }

    fn memory(name: &str) -> Scope {
        Scope::Memory(format!("{name}-{}", std::process::id()))
    }

    #[test]
    fn each_kind_counts_its_largest_spend_and_how_long_it_lasts() {
        let pairing = "node:fp\nclient:requester\nclient_pubkey:AB\nepoch:2".to_string();
        let contact = |msat| Ask::Contact { msat, ends: NOW + 300 + WEEK_SECS, lasts: WEEK_SECS, pairing: pairing.clone() };
        assert_eq!(classify(&first_contact(100 * SAT, 500 * SAT)), Some(contact(500 * SAT)));
        assert_eq!(classify(&first_contact(100 * SAT, 50 * SAT)), Some(contact(100 * SAT)));
        assert_eq!(classify(&card(17_500 * SAT)),
            Some(Ask::Card { msat: 17_500 * SAT, ends: NOW + 300 + WEEK_SECS, lasts: WEEK_SECS, pairing: pairing.clone() }));
        let envelope = Ask::Envelope { msat: 200 * SAT, ends: 1 + 300 + DAY, lasts: 300 + DAY };
        assert_eq!(classify(&intent(200 * SAT)), Some(envelope.clone()));
        let v2 = intent(200 * SAT).replace("client:c\n", "client:c\nepoch:3\n").replace("-v1\n", "-v2\n");
        assert_eq!(classify(&v2), Some(envelope));
    }

    #[test]
    fn a_small_first_payment_cap_cannot_hide_a_large_contact_budget() {
        let scope = memory("hide");
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 25_001 * SAT), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(1, 1), NOW), Presence::Biometric);
    }

    #[test]
    fn a_missing_zero_repeated_or_unreadable_field_asks() {
        let fc = first_contact(100 * SAT, 500 * SAT);
        for message in [
            fc.replace("budget_msat:500000", "budget_msat:-"),
            fc.replace("budget_msat:500000\n", ""),
            fc.replace("budget_msat:500000", "budget_msat:0"),
            fc.replace("max_total_msat:100000", "max_total_msat:-"),
            fc.replace("budget_msat:500000", "budget_msat:500000\nbudget_msat:1"),
            fc.replace("budget_msat:500000", "budget_msat:+500000"),
            fc.replace("budget_msat:500000", "budget_msat: 500000"),
            fc.replace("budget_msat:500000", "budget_msat:99999999999999999999999"),
            fc.replace("per_call_max_msat:-", "per_call_max_msat:1000"),
            fc.replace("window_secs:-", "window_secs:600"),
            fc.replace(&peer(), "-"),
            fc.replace("expires_at:1790000300", "expires_at:-"),
            fc.replace("kind:first_contact", "kind:first_contact\nkind:spend_grant"),
            format!("{fc}\nextra:1"),
            card(10_000 * SAT).replace("budget_msat:10000000", "budget_msat:20000000"),
            card(10_000 * SAT).replace("window_secs:604800", "window_secs:604801"),
            card(10_000 * SAT).replace("recipient:-", &format!("recipient:{}", peer())),
            card(10_000 * SAT).replace("\ndaily_msat:2500000", ""),
            card(10_000 * SAT).replace("expires_at:1790000300", "expires_at:-"),
            card(10_000 * SAT).replace("expires_at:1790000300", "expires_at:0"),
            card(10_000 * SAT).replace("expires_at:1790000300", "expires_at:99999999999999999999"),
            intent(200 * SAT).replace("level:1", "level:2"),
            intent(200 * SAT).replace("window_secs:86400", "window_secs:86401"),
            intent(200 * SAT).replace("per_act_max_msat:1", "per_act_max_msat:200001"),
            intent(200 * SAT).replace("budget_msat:200000\n", ""),
            intent(200 * SAT).replace("issued_at:1", "issued_at:-"),
        ] {
            assert_eq!(classify(&message), None, "{message}");
        }
    }

    #[test]
    fn pairing_new_clients_grants_resets_and_unlock_always_ask() {
        for message in [
            owner("spend_grant", "-", "1000", "1000", "1000", "600", ""),
            owner("breaker_reset", "-", "0", "-", "-", "-", ""),
            "bitsov-device-register-v1\nnode:fp\nclient:c\npublic_key:04ab".to_string(),
            "bitsov-device-register-v2\nnode:fp\nclient:c\npublic_key:04ab\nsas_digest:55".to_string(),
            "bitsov-node-unlock-v1\nnode:fp\nclient:c\nepoch:0\nkey:k\nchallenge:n\nbox_transport:b".to_string(),
            "bitsov-ticket-v1\nnode:fp\nnonce:ab".to_string(),
            "budget_msat:1".to_string(),
            String::new(),
        ] {
            assert_eq!(classify(&message), None, "{message}");
            assert_eq!(reserve(&memory("ask"), &message, NOW), Presence::Biometric, "{message}");
        }
    }

    #[test]
    fn a_full_card_covers_its_first_contacts_but_an_envelope_on_top_asks() {
        // The 25,000-sat card, then a 500-sat first contact: no prompt. More
        // first contacts inside the card add nothing either.
        let scope = memory("card");
        assert_eq!(reserve(&scope, &card(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), NOW + 1), Presence::Unlocked);
        for i in 0..60 {
            assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), NOW + 2 + i), Presence::Unlocked, "{i}");
        }
        // An envelope is a grant of its own: on top of a full card it asks.
        assert_eq!(reserve(&scope, &intent(1), NOW + 100), Presence::Biometric);
        // Once the card's window is over, a first contact is no longer inside
        // it, and the card still fills the 7 days after.
        let over = NOW + 300 + WEEK_SECS;
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), over - 1), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), over), Presence::Biometric);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), CARD_LAPSES), Presence::Unlocked);
    }

    #[test]
    fn a_contact_above_the_card_counts_on_its_own() {
        let scope = memory("above");
        assert_eq!(reserve(&scope, &card(5_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 5_000 * SAT), NOW + 1), Presence::Unlocked);
        // 5,001 sats is more than the card covers: counted, 10,001 in all.
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 5_001 * SAT), NOW + 2), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(15_000 * SAT), NOW + 3), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(14_999 * SAT), NOW + 3), Presence::Unlocked);
    }

    #[test]
    fn two_cards_count_together_even_when_one_replaces_the_other() {
        let scope = memory("twice");
        assert_eq!(reserve(&scope, &card(20_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &card(10_000 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(5_000 * SAT), NOW + 2), Presence::Unlocked);
        assert_eq!(reserve(&scope, &card(1), NOW + 3), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(25_001 * SAT), CARD_LAPSES + WEEK_SECS * 3), Presence::Biometric);
        // A full card a week later asks: the old one could have spent all of
        // it on its last day and the new one all of it on its first.
        let weekly = memory("weekly");
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), NOW + WEEK_SECS), Presence::Biometric);
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), CARD_LAPSES - 1), Presence::Biometric);
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), CARD_LAPSES), Presence::Unlocked);
    }

    #[test]
    fn cards_envelopes_and_lone_contacts_share_one_ceiling() {
        let scope = memory("share");
        assert_eq!(reserve(&scope, &card(17_500 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(7_501 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(7_500 * SAT), NOW + 1), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW + 2), Presence::Biometric);
        // A card after an envelope counts the envelope.
        let envelope_first = memory("envelope-first");
        assert_eq!(reserve(&envelope_first, &intent(10_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&envelope_first, &card(15_001 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&envelope_first, &card(15_000 * SAT), NOW + 1), Presence::Unlocked);
        // No card: first contacts and envelopes count together.
        let none = memory("none");
        assert_eq!(reserve(&none, &first_contact(100 * SAT, 20_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&none, &intent(5_001 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&none, &intent(5_000 * SAT), NOW + 1), Presence::Unlocked);
        assert_eq!(reserve(&none, &first_contact(1, 1), NOW + 2), Presence::Biometric);
        // A first contact made before the card is not inside it.
        assert_eq!(reserve(&none, &card(1), NOW + 3), Presence::Biometric);
    }

    #[test]
    fn one_approval_over_the_ceiling_asks() {
        let scope = memory("over");
        assert_eq!(reserve(&scope, &card(WEEKLY_CEILING_MSAT + 1), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(WEEKLY_CEILING_MSAT + 1), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW), Presence::Biometric);
        let alone = memory("alone");
        assert_eq!(reserve(&alone, &intent(WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&alone, &card(1), NOW), Presence::Biometric);
    }

    #[test]
    fn the_tally_persists_and_an_unreadable_one_asks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LEDGER_FILE);
        let scope = Scope::File(path.clone());
        assert_eq!(reserve(&scope, &intent(20_000 * SAT), NOW), Presence::Unlocked);
        // A fresh read of the same file still counts the first approval.
        let again = Scope::File(path.clone());
        assert_eq!(reserve(&again, &intent(10_000 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&again, &intent(5_000 * SAT), NOW + 2), Presence::Unlocked);
        // A card is kept with the tally, and so is what it covers.
        let cards = Scope::File(dir.path().join("cards.json"));
        assert_eq!(reserve(&cards, &card(10_000 * SAT), NOW), Presence::Unlocked);
        let cards = Scope::File(dir.path().join("cards.json"));
        assert_eq!(reserve(&cards, &first_contact(100 * SAT, 10_000 * SAT), NOW + 1), Presence::Unlocked);
        assert_eq!(reserve(&cards, &intent(15_000 * SAT + 1), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&cards, &intent(15_000 * SAT), NOW + 1), Presence::Unlocked);
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(reserve(&scope, &intent(1), NOW + 3), Presence::Biometric);
        // A tally from an older layout is not trusted.
        std::fs::write(&path, br#"{"version":1,"contacts":[],"cards":[]}"#).unwrap();
        assert_eq!(reserve(&scope, &intent(1), NOW + 3), Presence::Biometric);
        // A missing folder cannot record the tally, so it asks.
        let gone = Scope::File(dir.path().join("missing").join(LEDGER_FILE));
        assert_eq!(reserve(&gone, &intent(1), NOW), Presence::Biometric);
    }

    #[test]
    fn a_clock_set_back_keeps_recent_approvals_counted() {
        let scope = memory("clock");
        assert_eq!(reserve(&scope, &intent(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW - WEEK_SECS * 2), Presence::Biometric);
        let card_scope = memory("clock-card");
        assert_eq!(reserve(&card_scope, &card(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&card_scope, &card(1), NOW - WEEK_SECS * 2), Presence::Biometric);
    }

    /// The same message signed for another pairing.
    fn for_pairing(message: &str, client: &str) -> String {
        message.replace("client:requester\n", &format!("client:{client}\n"))
    }

    #[test]
    fn a_card_covers_first_contacts_of_its_own_pairing_only() {
        let scope = memory("pairing");
        assert_eq!(reserve(&scope, &card(20_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 20_000 * SAT), NOW + 1), Presence::Unlocked);
        // Another client, key, epoch or node: not the card's grant, so it counts.
        let fc = first_contact(100 * SAT, 5_001 * SAT);
        for other in [
            for_pairing(&fc, "other"),
            fc.replace("client_pubkey:AB", "client_pubkey:CD"),
            fc.replace("epoch:2", "epoch:3"),
            fc.replace("node:fp", "node:fq"),
        ] {
            assert_eq!(reserve(&scope, &other, NOW + 2), Presence::Biometric, "{other}");
        }
        assert_eq!(reserve(&scope, &for_pairing(&first_contact(100 * SAT, 5_000 * SAT), "other"), NOW + 3), Presence::Unlocked);
        assert_eq!(reserve(&scope, &for_pairing(&first_contact(1, 1), "other"), NOW + 4), Presence::Biometric);
        // The other pairing's own card covers its contacts, but counts too.
        let both = memory("both");
        assert_eq!(reserve(&both, &card(12_500 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&both, &for_pairing(&card(12_500 * SAT), "other"), NOW + 1), Presence::Unlocked);
        assert_eq!(reserve(&both, &for_pairing(&first_contact(100 * SAT, 12_500 * SAT), "other"), NOW + 2), Presence::Unlocked);
        assert_eq!(reserve(&both, &intent(1), NOW + 3), Presence::Biometric);
    }

    #[test]
    fn different_pairings_never_share_an_identity() {
        let pairing = |message: &str| match classify(message) {
            Some(Ask::Contact { pairing, .. }) => pairing,
            other => panic!("{other:?}"),
        };
        let fc = first_contact(100 * SAT, 500 * SAT);
        let a = pairing(&fc.replace("client:requester\nclient_pubkey:AB", "client:ab\nclient_pubkey:C"));
        let b = pairing(&fc.replace("client:requester\nclient_pubkey:AB", "client:a\nclient_pubkey:bC"));
        assert_ne!(a, b);
        assert_eq!(a, "node:fp\nclient:ab\nclient_pubkey:C\nepoch:2");
        // A value cannot carry a newline: the message no longer parses.
        assert_eq!(classify(&fc.replace("client:requester", "client:requester\nclient_pubkey:AB")), None);
    }

    #[test]
    fn a_lone_first_contact_counts_for_the_longest_budget_it_can_sit_in() {
        let scope = memory("lone");
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 25_000 * SAT), NOW), Presence::Unlocked);
        // Its grant's end is not signed: up to 7 days after `expires_at`, a day
        // for calls, then the 7 days after that.
        let lapses = NOW + 300 + WEEK_SECS + SPEND_GRACE_SECS + WEEK_SECS;
        assert_eq!(reserve(&scope, &intent(1), NOW + 3 * DAY), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(1), lapses - 1), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(1), lapses), Presence::Unlocked);
    }

    #[test]
    fn asking_counts_reserves_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LEDGER_FILE);
        let scope = Scope::File(path.clone());
        for _ in 0..100 {
            assert_eq!(prompts(&scope, &card(25_000 * SAT), NOW), Presence::Unlocked);
            assert_eq!(prompts(&scope, &intent(25_000 * SAT), NOW), Presence::Unlocked);
        }
        assert!(!path.exists(), "a question writes no tally");
        assert_eq!(reserve(&scope, &card(25_000 * SAT), NOW), Presence::Unlocked);
        let written = std::fs::read(&path).unwrap();
        for _ in 0..100 {
            assert_eq!(prompts(&scope, &intent(1), NOW + 1), Presence::Biometric);
            assert_eq!(prompts(&scope, &first_contact(100 * SAT, 500 * SAT), NOW + 1), Presence::Unlocked);
        }
        assert_eq!(std::fs::read(&path).unwrap(), written);
        assert_eq!(card_pairing(&scope, "requester").as_deref(), Some("node:fp\nclient:requester\nclient_pubkey:AB\nepoch:2"));
        assert_eq!(card_pairing(&scope, "request"), None);
        assert_eq!(prompts(&scope, "not an approval", NOW), Presence::Biometric);
    }

    /// A small fixed generator, so a failing sequence can be replayed.
    struct Steps(u64);
    impl Steps {
        fn next(&mut self, below: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % below
        }
    }

    /// Money a signed approval releases on the box, and when it can be spent:
    /// any time in [from, to).
    #[derive(Debug)]
    struct Spend {
        from: i64,
        to: i64,
        msat: u64,
    }

    /// A small model of the box, written from the node's rules and not from
    /// the tally: per pairing, the weekly cards it holds (signed with or
    /// without Touch ID) and when each one's grant is live.
    #[derive(Default)]
    struct BoxModel {
        /// (pairing, live until, weekly total).
        cards: Vec<(u64, i64, u64)>,
    }

    impl BoxModel {
        /// A card applied by `expires_at`, open for `window` after it.
        fn card(&mut self, pairing: u64, now: i64, expires_at: i64, window: i64, msat: u64) -> Spend {
            self.cards.push((pairing, expires_at + window, msat));
            Spend { from: now, to: expires_at + window + SPEND_GRACE_SECS, msat }
        }

        /// An envelope: its own relation grant, live for its window after the
        /// node takes it (at most 5 minutes after `issued_at`).
        fn envelope(&self, now: i64, issued_at: i64, window: i64, msat: u64) -> Spend {
            Spend { from: now, to: issued_at + 300 + window + SPEND_GRACE_SECS, msat }
        }

        /// A first contact sits in a live grant of its own pairing, never
        /// above it, and is paid from it. Inside a live card of that pairing
        /// that covers it, it releases nothing new. Otherwise count it, for
        /// the longest budget a device can approve after `expires_at`.
        fn first_contact(&self, pairing: u64, now: i64, expires_at: i64, msat: u64) -> Spend {
            let inside = self.cards.iter().any(|&(p, live, card)| p == pairing && live > now && msat <= card);
            let released = if inside { 0 } else { msat };
            Spend { from: now, to: expires_at + WEEK_SECS + SPEND_GRACE_SECS, msat: released }
        }
    }

    /// Cards, first contacts and envelopes for three pairings, in any order
    /// over several weeks, with windows that end at different times: what was
    /// signed without a prompt and can be spent inside any 7 days never adds
    /// up to more than the ceiling.
    #[test]
    fn no_sequence_releases_more_than_the_ceiling_in_any_seven_days() {
        let amounts = [1, 100 * SAT, 500 * SAT, 2_500 * SAT, 5_000 * SAT, 12_500 * SAT,
            17_500 * SAT, 24_999 * SAT, 25_000 * SAT, 25_001 * SAT];
        let gaps = [0, 1, 600, DAY / 2, DAY, 3 * DAY, WEEK_SECS - 1, WEEK_SECS, WEEK_SECS + DAY];
        let card_windows = [DAY, 3 * DAY, WEEK_SECS];
        let envelope_windows = [60, 3_600, DAY];
        let applied_within = [1, 120, 300];
        let mut steps = Steps(0x9e37_79b9_7f4a_7c15);
        let mut prompt_free = 0;
        let mut inside = 0;
        for run in 0..4_000 {
            let scope = memory(&format!("search-{run}"));
            let mut now = NOW;
            let mut model = BoxModel::default();
            let mut spends: Vec<Spend> = Vec::new();
            let mut trail = Vec::new();
            for _ in 0..(4 + steps.next(12)) {
                now += gaps[steps.next(gaps.len() as u64) as usize];
                let msat = amounts[steps.next(amounts.len() as u64) as usize];
                let kind = steps.next(3);
                let pairing = steps.next(3);
                let client = format!("client{pairing}");
                let expires_at = now + applied_within[steps.next(3) as usize];
                let (message, spend) = match kind {
                    0 => {
                        let window = card_windows[steps.next(3) as usize];
                        let w = msat.to_string();
                        let m = owner("weekly_budget", "-", &w, &w, &msat.min(700_000).to_string(), &window.to_string(),
                            &format!("\ndaily_msat:{}", msat.min(2_500_000)))
                            .replace("expires_at:1790000300", &format!("expires_at:{expires_at}"));
                        (for_pairing(&m, &client), model.card(pairing, now, expires_at, window, msat))
                    }
                    1 => {
                        let window = envelope_windows[steps.next(3) as usize];
                        let m = intent(msat).replace("issued_at:1", &format!("issued_at:{now}"))
                            .replace("window_secs:86400", &format!("window_secs:{window}"))
                            .replace("client:c\n", &format!("client:{client}\n"));
                        (m, model.envelope(now, now, window, msat))
                    }
                    _ => {
                        let m = first_contact(1u64.max(msat.min(100 * SAT)), msat)
                            .replace("expires_at:1790000300", &format!("expires_at:{expires_at}"));
                        (for_pairing(&m, &client), model.first_contact(pairing, now, expires_at, msat))
                    }
                };
                // The read-only question answers what the signer then does.
                let question = prompts(&scope, &message, now);
                let presence = reserve(&scope, &message, now);
                assert_eq!(question, presence, "run {run}: {trail:?}");
                trail.push((kind, pairing, msat, now - NOW, presence));
                if presence == Presence::Unlocked {
                    prompt_free += 1;
                    if kind == 2 && spend.msat == 0 {
                        inside += 1;
                    }
                    spends.push(spend);
                }
            }
            // A spend can happen at any time in [from, to). The 7 days
            // [k + 0.5, k + 0.5 + 7 days) with k = from - 7 days catch every
            // spend that can fall in the same 7 days as one starting at from.
            for k in spends.iter().map(|s| s.from - WEEK_SECS) {
                let total: u64 = spends.iter().filter(|s| s.from <= k + WEEK_SECS && s.to >= k + 1)
                    .map(|s| s.msat).sum();
                assert!(total <= WEEKLY_CEILING_MSAT, "run {run}: {total} msat in 7 days after {k}: {trail:?}");
            }
        }
        // The search reached the prompt-free path and first contacts inside a
        // card, not only prompts.
        assert!(prompt_free > 4_000, "{prompt_free}");
        assert!(inside > 100, "{inside}");
    }
}

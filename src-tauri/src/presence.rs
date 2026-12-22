//! Which device-key signatures ask for Touch ID.
//!
//! Touch ID is asked once at pairing. After that, on an unlocked Mac, the
//! owner device key signs two kinds of approval without a prompt:
//!
//! - a weekly budget card of at most 25,000 sats, while the cards signed that
//!   way in the last 7 days stay within 25,000 sats in all (a card replaces the
//!   one before it, so two cards in one week could otherwise pay twice);
//! - a contact budget (first contact, contact envelope), while the contact
//!   budgets signed that way in the last 7 days stay within the active card,
//!   or within 25,000 sats when there is none. Approving a card does not use
//!   up the contacts' room.
//!
//! Everything else asks: pairing and registration, a new device or client,
//! spend grants and resets for other clients, unlocking the home node, and
//! anything over those limits.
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

/// The weekly ceiling for approvals signed without Touch ID (beta default:
/// 25,000 sats a week).
pub(crate) const WEEKLY_CEILING_MSAT: u64 = 25_000_000;
const WEEK_SECS: i64 = 7 * 86_400;
/// The longest contact envelope the node opens (24 hours).
const ENVELOPE_MAX_SECS: u64 = 86_400;
/// The tally beside the key's own storage; public figures only. Apple builds.
#[allow(dead_code)]
pub(crate) const LEDGER_FILE: &str = "approval-presence.json";
const LEDGER_MAX_BYTES: u64 = 512 * 1024;
const LEDGER_MAX_ENTRIES: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Presence {
    /// The system Touch ID sheet before the key signs.
    Biometric,
    /// No prompt: the key signs on an unlocked Mac.
    Unlocked,
}

/// Where the 7-day tally lives. Each build uses one of the two.
#[allow(dead_code)]
pub(crate) enum Scope {
    /// Next to the stored key (Apple builds).
    File(PathBuf),
    /// In memory, per key: builds whose key policy prompts on every use anyway.
    Memory(String),
}

/// What a prompt-free signature can authorise, from its signed bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ask {
    /// A weekly budget card: its weekly total.
    Card(u64),
    /// A contact budget: the most the contact can be paid under it.
    Contact(u64),
}

/// A field that must be a decimal amount above zero.
fn amount(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|v| *v > 0)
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
///   `budget_msat` (the contact's persistent cap, which covers that payment);
///   `per_call_max_msat` and `window_secs` must be `-`. Counted: the larger of
///   the two amounts. A `-` budget asks.
/// - `bitsov-owner-approval-v1`, `kind:weekly_budget`: `recipient:-`;
///   `max_total_msat` and `budget_msat` (both the weekly total, must match);
///   `per_call_max_msat`, `daily_msat` (each at most the weekly total);
///   `window_secs` (at most 7 days). A new card replaces the old one, so each
///   card counts in full against the 7-day card tally.
/// - `bitsov-relation-intent-v1`/`-v2`: one `peer`; `level:1`; `budget_msat`;
///   `per_act_max_msat` (at most the budget); `window_secs` (at most 24 h;
///   renewing is a new signature and counts again). Counted: the budget.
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
            if kind == "first_contact" {
                if !node_id(recipient) || per_call != "-" || window != "-" {
                    return None;
                }
                let (first, contact) = (amount(max_total)?, amount(budget)?);
                return Some(Ask::Contact(first.max(contact)));
            }
            let weekly = amount(max_total)?;
            let (daily, per_call, window) = (amount(f[14])?, amount(per_call)?, amount(window)?);
            let ok = recipient == "-" && amount(budget)? == weekly && daily <= weekly
                && per_call <= weekly && window <= WEEK_SECS as u64;
            ok.then_some(Ask::Card(weekly))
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
            let budget = amount(budget)?;
            let ok = node_id(peer) && level == "1" && amount(per_act)? <= budget
                && amount(window)? <= ENVELOPE_MAX_SECS;
            ok.then_some(Ask::Contact(budget))
        }
        _ => None,
    }
}

/// Decide the presence for one signature, and count it when no prompt is
/// asked. The count is written before the signature, so a crash or a refusal
/// later can only make the next approval more likely to ask.
pub(crate) fn reserve(scope: &Scope, message: &str, now_s: i64) -> Presence {
    let Some(ask) = classify(message) else { return Presence::Biometric };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut ledger) = load(scope) else { return Presence::Biometric };
    // Entries dated after now (a clock set back) stay counted.
    let recent = |at: i64| at > now_s.saturating_sub(WEEK_SECS);
    ledger.contacts.retain(|&(at, _)| recent(at));
    ledger.cards.retain(|&(at, _)| recent(at));
    if ledger.contacts.len() + ledger.cards.len() >= LEDGER_MAX_ENTRIES {
        return Presence::Biometric;
    }
    let sum = |entries: &[(i64, u64)]| entries.iter().fold(0u64, |s, &(_, m)| s.saturating_add(m));
    match ask {
        Ask::Card(weekly) => {
            if sum(&ledger.cards).saturating_add(weekly) > WEEKLY_CEILING_MSAT {
                return Presence::Biometric;
            }
            ledger.cards.push((now_s, weekly));
        }
        Ask::Contact(msat) => {
            // The latest card signed this way sets the room; none: the ceiling.
            let room = ledger.cards.iter().max_by_key(|&&(at, _)| at)
                .map_or(WEEKLY_CEILING_MSAT, |&(_, card)| card.min(WEEKLY_CEILING_MSAT));
            if sum(&ledger.contacts).saturating_add(msat) > room {
                return Presence::Biometric;
            }
            ledger.contacts.push((now_s, msat));
        }
    }
    match save(scope, ledger) {
        Ok(()) => Presence::Unlocked,
        Err(()) => Presence::Biometric,
    }
}

static LOCK: Mutex<()> = Mutex::new(());
static MEMORY: Mutex<Option<HashMap<String, Ledger>>> = Mutex::new(None);

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    version: u8,
    /// (signed at, contact budget msat), signed without a prompt.
    contacts: Vec<(i64, u64)>,
    /// (signed at, weekly card msat), signed without a prompt.
    cards: Vec<(i64, u64)>,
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
            if ledger.version != 1 {
                return Err(());
            }
            Ok(ledger)
        }
    }
}

fn save(scope: &Scope, mut ledger: Ledger) -> Result<(), ()> {
    ledger.version = 1;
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
    fn contacts_count_their_largest_spend_and_cards_their_total() {
        assert_eq!(classify(&first_contact(100 * SAT, 500 * SAT)), Some(Ask::Contact(500 * SAT)));
        assert_eq!(classify(&first_contact(100 * SAT, 50 * SAT)), Some(Ask::Contact(100 * SAT)));
        assert_eq!(classify(&card(17_500 * SAT)), Some(Ask::Card(17_500 * SAT)));
        assert_eq!(classify(&intent(200 * SAT)), Some(Ask::Contact(200 * SAT)));
        let v2 = intent(200 * SAT).replace("client:c\n", "client:c\nepoch:3\n").replace("-v1\n", "-v2\n");
        assert_eq!(classify(&v2), Some(Ask::Contact(200 * SAT)));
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
            fc.replace("kind:first_contact", "kind:first_contact\nkind:spend_grant"),
            format!("{fc}\nextra:1"),
            card(10_000 * SAT).replace("budget_msat:10000000", "budget_msat:20000000"),
            card(10_000 * SAT).replace("window_secs:604800", "window_secs:604801"),
            card(10_000 * SAT).replace("recipient:-", &format!("recipient:{}", peer())),
            card(10_000 * SAT).replace("\ndaily_msat:2500000", ""),
            intent(200 * SAT).replace("level:1", "level:2"),
            intent(200 * SAT).replace("window_secs:86400", "window_secs:86401"),
            intent(200 * SAT).replace("per_act_max_msat:1", "per_act_max_msat:200001"),
            intent(200 * SAT).replace("budget_msat:200000\n", ""),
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
    fn approving_the_card_leaves_the_contacts_their_room() {
        // The 25,000-sat card, a 500-sat first contact, contacts up to the
        // card: no prompt. The next contact asks.
        let scope = memory("card");
        assert_eq!(reserve(&scope, &card(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), NOW + 1), Presence::Unlocked);
        for i in 0..49 {
            assert_eq!(reserve(&scope, &intent(500 * SAT), NOW + 2 + i), Presence::Unlocked, "{i}");
        }
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 500 * SAT), NOW + 60), Presence::Biometric);
    }

    #[test]
    fn two_cards_in_a_week_cannot_pass_the_ceiling_without_a_prompt() {
        let scope = memory("twice");
        assert_eq!(reserve(&scope, &card(20_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &card(10_000 * SAT), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(5_000 * SAT), NOW + 2), Presence::Unlocked);
        assert_eq!(reserve(&scope, &card(1), NOW + 3), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(25_001 * SAT), NOW + WEEK_SECS * 2), Presence::Biometric);
        // A renewal at the same total fits once the old card has lapsed.
        let weekly = memory("weekly");
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), NOW + WEEK_SECS - 1), Presence::Biometric);
        assert_eq!(reserve(&weekly, &card(25_000 * SAT), NOW + WEEK_SECS), Presence::Unlocked);
    }

    #[test]
    fn a_smaller_card_lowers_the_contact_room_and_none_means_the_ceiling() {
        let scope = memory("small");
        assert_eq!(reserve(&scope, &card(17_500 * SAT), NOW), Presence::Unlocked);
        for i in 0..175 {
            assert_eq!(reserve(&scope, &first_contact(100 * SAT, 100 * SAT), NOW + i), Presence::Unlocked, "{i}");
        }
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 100 * SAT), NOW + 200), Presence::Biometric);
        // An approval Touch ID made is not counted.
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 100 * SAT), NOW + 201), Presence::Biometric);
        // A week on, the card and the first contact have lapsed: the ceiling
        // applies again and that contact's amount is free.
        assert_eq!(reserve(&scope, &first_contact(100 * SAT, 100 * SAT), NOW + WEEK_SECS), Presence::Unlocked);
        let none = memory("none");
        assert_eq!(reserve(&none, &intent(WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&none, &intent(1), NOW), Presence::Biometric);
    }

    #[test]
    fn one_approval_over_the_ceiling_asks() {
        let scope = memory("over");
        assert_eq!(reserve(&scope, &card(WEEKLY_CEILING_MSAT + 1), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &intent(WEEKLY_CEILING_MSAT + 1), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &card(WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW), Presence::Biometric);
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
        // The cards are kept with the tally.
        let cards = Scope::File(dir.path().join("cards.json"));
        assert_eq!(reserve(&cards, &card(10_000 * SAT), NOW), Presence::Unlocked);
        let cards = Scope::File(dir.path().join("cards.json"));
        assert_eq!(reserve(&cards, &intent(10_000 * SAT + 1), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&cards, &intent(10_000 * SAT), NOW + 1), Presence::Unlocked);
        assert_eq!(reserve(&cards, &card(15_001 * SAT), NOW + 2), Presence::Biometric);
        std::fs::write(&path, b"not json").unwrap();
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
    }
}

//! Which device-key signatures ask for Touch ID.
//!
//! Touch ID is asked once at pairing. After that, on an unlocked Mac, the
//! owner device key approves new contacts and the weekly budget without a
//! prompt while the approvals signed that way in the last 7 days stay within
//! the weekly ceiling. Everything else asks: pairing and registration, a new
//! device or client, spend grants and resets for other clients, unlocking the
//! home node, and anything over the ceiling.
//!
//! The amount is read from the exact bytes being signed, so the node verifies
//! the same figure the app counted. A message this module does not recognise,
//! or any doubt about the tally, asks for Touch ID.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::Mutex;

/// The weekly ceiling for approvals signed without Touch ID (beta default:
/// 25,000 sats a week).
pub(crate) const WEEKLY_CEILING_MSAT: u64 = 25_000_000;
const WEEK_SECS: i64 = 7 * 86_400;
/// The tally beside the key's own storage; public figures only. Apple builds.
#[allow(dead_code)]
pub(crate) const LEDGER_FILE: &str = "approval-presence.json";
const LEDGER_MAX_BYTES: u64 = 512 * 1024;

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

/// The amount an in-ceiling approval commits, read from the signed bytes.
/// `None` for every message that must ask for Touch ID.
pub(crate) fn in_ceiling_amount(message: &str) -> Option<u64> {
    let lines: Vec<&str> = message.split('\n').collect();
    // Exactly one line with this field, or nothing.
    let only = |name: &str| -> Option<&str> {
        let mut values = lines.iter().filter_map(|line| line.strip_prefix(name));
        let value = values.next()?;
        values.next().is_none().then_some(value)
    };
    let amount = |name: &str| -> Option<u64> {
        let value = only(name)?;
        if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        value.parse().ok().filter(|msat| *msat > 0)
    };
    match *lines.first()? {
        "bitsov-relation-intent-v1" | "bitsov-relation-intent-v2" => amount("budget_msat:"),
        "bitsov-owner-approval-v1" => match only("kind:")? {
            "first_contact" | "weekly_budget" => amount("max_total_msat:"),
            _ => None,
        },
        _ => None,
    }
}

/// Decide the presence for one signature, and count it when no prompt is
/// asked. The count is written before the signature, so a crash or a refusal
/// later can only make the next approval more likely to ask.
pub(crate) fn reserve(scope: &Scope, message: &str, now_s: i64) -> Presence {
    let Some(msat) = in_ceiling_amount(message) else { return Presence::Biometric };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let Ok(mut approvals) = load(scope) else { return Presence::Biometric };
    // Entries dated after now (a clock set back) stay counted.
    approvals.retain(|&(at, _)| at > now_s.saturating_sub(WEEK_SECS));
    let used = approvals.iter().fold(0u64, |sum, &(_, m)| sum.saturating_add(m));
    if used.saturating_add(msat) > WEEKLY_CEILING_MSAT || approvals.len() >= LEDGER_MAX_ENTRIES {
        return Presence::Biometric;
    }
    approvals.push((now_s, msat));
    match save(scope, approvals) {
        Ok(()) => Presence::Unlocked,
        Err(()) => Presence::Biometric,
    }
}

static LOCK: Mutex<()> = Mutex::new(());
static MEMORY: Mutex<Option<HashMap<String, Vec<(i64, u64)>>>> = Mutex::new(None);
const LEDGER_MAX_ENTRIES: usize = 4096;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    version: u8,
    approvals: Vec<(i64, u64)>,
}

fn load(scope: &Scope) -> Result<Vec<(i64, u64)>, ()> {
    match scope {
        Scope::Memory(key) => {
            let memory = MEMORY.lock().unwrap_or_else(|p| p.into_inner());
            Ok(memory.as_ref().and_then(|m| m.get(key)).cloned().unwrap_or_default())
        }
        Scope::File(path) => {
            let file = match std::fs::File::open(path) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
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
            Ok(ledger.approvals)
        }
    }
}

fn save(scope: &Scope, approvals: Vec<(i64, u64)>) -> Result<(), ()> {
    match scope {
        Scope::Memory(key) => {
            let mut memory = MEMORY.lock().unwrap_or_else(|p| p.into_inner());
            memory.get_or_insert_with(HashMap::new).insert(key.clone(), approvals);
            Ok(())
        }
        Scope::File(path) => {
            let directory = path.parent().ok_or(())?;
            let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| ())?;
            serde_json::to_writer(&mut file, &Ledger { version: 1, approvals }).map_err(|_| ())?;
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

    fn owner_approval(kind: &str, max_total_msat: u64) -> String {
        format!(
            "bitsov-owner-approval-v1\nnode:fp\nkind:{kind}\nclient:requester\nclient_pubkey:AB\nepoch:2\ngrant_op:-\nrecipient:02ab\nmax_total_msat:{max_total_msat}\nbudget_msat:-\nper_call_max_msat:-\nwindow_secs:-\nop_id:op\nnonce:ab\nexpires_at:1790000300\nself_approval:true"
        )
    }

    fn intent(budget_msat: u64) -> String {
        format!(
            "bitsov-relation-intent-v1\nnode:fp\nclient:c\ndevice:k\npeer:02ab\nlevel:1\nbudget_msat:{budget_msat}\nper_act_max_msat:6000\nwindow_secs:86400\nissued_at:1\nnonce:ab"
        )
    }

    fn memory(name: &str) -> Scope {
        Scope::Memory(format!("{name}-{}", std::process::id()))
    }

    #[test]
    fn contacts_and_the_weekly_budget_are_in_ceiling_kinds() {
        assert_eq!(in_ceiling_amount(&owner_approval("first_contact", 100_000)), Some(100_000));
        assert_eq!(in_ceiling_amount(&owner_approval("weekly_budget", 17_500_000)), Some(17_500_000));
        assert_eq!(in_ceiling_amount(&intent(200_000)), Some(200_000));
        assert_eq!(in_ceiling_amount(&intent(200_000).replace("-v1\n", "-v2\n")), Some(200_000));
    }

    #[test]
    fn pairing_new_clients_grants_resets_and_unlock_always_ask() {
        for message in [
            owner_approval("spend_grant", 1_000),
            owner_approval("breaker_reset", 0),
            "bitsov-device-register-v1\nnode:fp\nclient:c\npublic_key:04ab".to_string(),
            "bitsov-device-register-v2\nnode:fp\nclient:c\npublic_key:04ab\nsas_digest:55".to_string(),
            "bitsov-node-unlock-v1\nnode:fp\nclient:c\nepoch:0\nkey:k\nchallenge:n\nbox_transport:b".to_string(),
            "bitsov-pairing-ticket-v1\nnode:fp\nnonce:ab".to_string(),
            "bitsov-device-delegation-v2\nnode:fp\nclient:c\npublic_key:04ab".to_string(),
            "budget_msat:1".to_string(),
            String::new(),
        ] {
            assert_eq!(in_ceiling_amount(&message), None, "{message}");
            assert_eq!(reserve(&memory("ask"), &message, NOW), Presence::Biometric, "{message}");
        }
    }

    #[test]
    fn a_doubtful_amount_asks() {
        let twice = format!("{}\nmax_total_msat:1", owner_approval("first_contact", 1));
        let two_kinds = owner_approval("first_contact", 1).replace("kind:first_contact", "kind:first_contact\nkind:spend_grant");
        for message in [
            twice,
            two_kinds,
            owner_approval("first_contact", 1).replace("max_total_msat:1", "max_total_msat:+1"),
            owner_approval("first_contact", 1).replace("max_total_msat:1", "max_total_msat:"),
            owner_approval("first_contact", 1).replace("max_total_msat:1", "max_total_msat:99999999999999999999999"),
            intent(1).replace("budget_msat:1", "budget_msat: 1"),
        ] {
            assert_eq!(in_ceiling_amount(&message), None, "{message}");
        }
    }

    #[test]
    fn in_ceiling_first_contact_signs_without_a_prompt_until_the_week_is_full() {
        let scope = memory("week");
        let weekly = owner_approval("weekly_budget", 17_500_000);
        assert_eq!(reserve(&scope, &weekly, NOW), Presence::Unlocked);
        // 7,500 sats left: 75 first contacts of 100 sats fit, the next asks.
        for i in 0..75 {
            assert_eq!(reserve(&scope, &owner_approval("first_contact", 100_000), NOW + i), Presence::Unlocked, "{i}");
        }
        assert_eq!(reserve(&scope, &owner_approval("first_contact", 100_000), NOW + 80), Presence::Biometric);
        // An approval Touch ID made is not counted against the ceiling.
        assert_eq!(reserve(&scope, &owner_approval("first_contact", 100_000), NOW + 81), Presence::Biometric);
        // A week after the first one, its amount is free again.
        assert_eq!(reserve(&scope, &owner_approval("first_contact", 100_000), NOW + WEEK_SECS), Presence::Unlocked);
    }

    #[test]
    fn one_approval_over_the_ceiling_asks() {
        let scope = memory("over");
        assert_eq!(reserve(&scope, &owner_approval("weekly_budget", WEEKLY_CEILING_MSAT + 1), NOW), Presence::Biometric);
        assert_eq!(reserve(&scope, &owner_approval("weekly_budget", WEEKLY_CEILING_MSAT), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW), Presence::Biometric);
    }

    #[test]
    fn the_tally_persists_and_an_unreadable_one_asks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LEDGER_FILE);
        let scope = Scope::File(path.clone());
        assert_eq!(reserve(&scope, &intent(20_000_000), NOW), Presence::Unlocked);
        // A fresh read of the same file still counts the first approval.
        let again = Scope::File(path.clone());
        assert_eq!(reserve(&again, &intent(10_000_000), NOW + 1), Presence::Biometric);
        assert_eq!(reserve(&again, &intent(5_000_000), NOW + 2), Presence::Unlocked);
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(reserve(&scope, &intent(1), NOW + 3), Presence::Biometric);
        // A missing folder cannot record the tally, so it asks.
        let gone = Scope::File(dir.path().join("missing").join(LEDGER_FILE));
        assert_eq!(reserve(&gone, &intent(1), NOW), Presence::Biometric);
    }

    #[test]
    fn a_clock_set_back_keeps_recent_approvals_counted() {
        let scope = memory("clock");
        assert_eq!(reserve(&scope, &intent(25_000_000), NOW), Presence::Unlocked);
        assert_eq!(reserve(&scope, &intent(1), NOW - WEEK_SECS * 2), Presence::Biometric);
    }
}

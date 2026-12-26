//! The most a box may hold while money is added to it from this app: the
//! ceiling the app for real bitcoin is built with. The page holds a deposit,
//! an address and an invoice to it (`fundingGate.ts`). The host holds
//! all of them and a starter request to it as well, so the page is never the only place.
//!
//! One number, from the same build setting as the page's
//! (`VITE_BETA_FUNDING_CAP_SATS`), read here in the same way.

use crate::control::WalletOverview;
use crate::format::grouped_amount as amount;

/// The build's ceiling in sats; `None` when the build names none.
pub const BUILD_CAP_SATS: Option<u64> = parse(option_env!("VITE_BETA_FUNDING_CAP_SATS"));

/// A whole number of sats above zero: digits only, no leading zero, spaces
/// around it left out (vite.config.ts `betaFundingCapFlag`). At most fifteen
/// digits, so the page reads the same number exactly.
pub const fn parse(raw: Option<&str>) -> Option<u64> {
    let Some(raw) = raw else { return None };
    let bytes = raw.as_bytes();
    let (mut start, mut end) = (0, bytes.len());
    while start < end && bytes[start].is_ascii_whitespace() { start += 1; }
    while end > start && bytes[end - 1].is_ascii_whitespace() { end -= 1; }
    if start == end || end - start > 15 || bytes[start] == b'0' { return None; }
    let mut sats: u64 = 0;
    let mut i = start;
    while i < end {
        if !bytes[i].is_ascii_digit() { return None; }
        sats = sats * 10 + (bytes[i] - b'0') as u64;
        i += 1;
    }
    Some(sats)
}

/// What the box holds, wallet and channels, in whole sats rounded up: the
/// larger of the box's own total and the sum of the parts, and on-chain once
/// (its total already holds coins not yet confirmed). The page counts the
/// same way (`heldSats`).
pub fn held_sats(wallet: &WalletOverview) -> u64 {
    let channels_msat = wallet.channels.iter().fold(0u64, |sum, c| sum.saturating_add(c.local_balance_msat));
    let onchain = wallet.onchain_total_sats.unwrap_or(0).max(wallet.onchain_pending_sats.unwrap_or(0));
    let parts = onchain.saturating_add(channels_msat.div_ceil(1000));
    wallet.balance_msat.div_ceil(1000).max(parts)
}

/// What the box counts toward a deposit, or will once coins on their way confirm: all it holds
/// less what it keeps for anchor channels, never below its own balance figure (rounded down as
/// the box does). The page counts the same way (`countedSats`).
pub fn counted_sats(wallet: &WalletOverview) -> u64 {
    (wallet.balance_msat / 1000).max(held_sats(wallet).saturating_sub(wallet.anchor_reserve_sats.unwrap_or(0)))
}

/// A deposit that asks the box to hold `target_sats`. The box counts a deposit
/// by its whole balance, so that number is what the box holds when the deposit
/// is done: nothing is started that asks for more than the ceiling.
pub fn check_target(cap_sats: u64, target_sats: u64) -> Result<(), String> {
    if target_sats > cap_sats {
        return Err(format!("A deposit may bring your box to at most {}. Nothing was started.", amount(cap_sats.saturating_mul(1000))));
    }
    Ok(())
}

/// A new deposit for a box that holds `held_sats`: at the ceiling nothing is started.
pub fn check_room(cap_sats: u64, held_sats: u64) -> Result<(), String> {
    if held_sats >= cap_sats {
        return Err("Your box has reached the ceiling. Nothing was started.".into());
    }
    Ok(())
}

/// The balance could not be read: no room is known.
pub const UNREAD: &str = "The balance is not read yet, so the ceiling cannot be held. Nothing was started.";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{wallet_overview, Balance, Channel};

    #[test]
    fn the_ceiling_is_read_as_the_page_reads_it() {
        for (raw, sats) in [("50000", Some(50_000)), (" 50000\n", Some(50_000)), ("1", Some(1)), ("999999999999999", Some(999_999_999_999_999)),
            ("", None), ("   ", None), ("0", None), ("050", None), ("50k", None), ("-1", None), ("5 0", None), ("5.0", None), ("1000000000000000", None)] {
            assert_eq!(parse(Some(raw)), sats, "{raw:?}");
        }
        assert_eq!(parse(None), None);
    }

    fn wallet(balance_msat: u64, onchain_total: Option<u64>, onchain_pending: Option<u64>, channels_msat: &[u64]) -> WalletOverview {
        let balance: Balance = serde_json::from_value(serde_json::json!({
            "balance_msat": balance_msat, "onchain_total_sats": onchain_total, "onchain_pending_sats": onchain_pending })).unwrap();
        let channels = channels_msat.iter().map(|msat| Channel { channel_id: "c".into(), peer_pubkey: "p".into(),
            capacity_msat: *msat, local_balance_msat: *msat, remote_balance_msat: 0, active: true }).collect();
        wallet_overview(balance, channels)
    }

    #[test]
    fn what_the_box_holds_never_counts_too_little() {
        assert_eq!(held_sats(&wallet(0, None, None, &[])), 0);
        assert_eq!(held_sats(&wallet(20_000_001, None, None, &[])), 20_001, "rounded up");
        assert_eq!(held_sats(&wallet(1_000, Some(30_000), Some(5_000), &[2_500_000, 500])), 32_501, "the parts when they are more");
        assert_eq!(held_sats(&wallet(0, Some(1_000), Some(4_000), &[])), 4_000, "on-chain once: the larger figure");
        assert_eq!(held_sats(&wallet(90_000_000, Some(1_000), None, &[1_000_000])), 90_000, "the box's own total when it is more");
    }

    #[test]
    fn a_deposit_never_asks_the_box_to_hold_more_than_the_ceiling() {
        assert!(check_target(50_000, 50_000).is_ok());
        assert!(check_target(50_000, 1).is_ok());
        assert!(check_target(50_000, 0).is_ok(), "ended with nothing in the box");
        let over = check_target(50_000, 50_001).unwrap_err();
        assert!(over.contains("50\u{202f}000 sats") && over.ends_with("Nothing was started."), "{over}");
        assert!(check_target(50_000, u64::from(u32::MAX)).is_err());
        assert!(check_room(50_000, 49_999).is_ok());
        assert!(check_room(50_000, 0).is_ok());
        for held in [50_000, 70_000] {
            assert_eq!(check_room(50_000, held).unwrap_err(), "Your box has reached the ceiling. Nothing was started.");
        }
    }
}

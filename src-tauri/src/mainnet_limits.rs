//! The mainnet beta's spend limits. THE ONE PLACE TO CHANGE THEM: the three
//! numbers right below. The owner names the final ones. The page has no numbers
//! of its own; it shows and asks for what this file gives it (`BudgetView`).
//!
//! They start at what a box allows by itself when nobody changed its settings
//! ([`SpendBounds::DEFAULT`]). A number above that does not compile. They only
//! ever narrow: a lower number set by the person or by the box stays.

use crate::act::ActionError;
use crate::budget::Book;
use crate::format::grouped_amount as amount;
use crate::grant::SpendBounds;

/// One payment: at most 2,500 sats, network fee included.
pub const PER_PAYMENT_MSAT: u64 = 2_500_000;
/// A rolling 24 hours: at most 2,500 sats.
pub const DAY_MSAT: u64 = 2_500_000;
/// A rolling seven days: at most 17,500 sats.
pub const WEEK_MSAT: u64 = 17_500_000;
/// One call: at most 60 minutes in all, its renewals included. The app cannot
/// set a box on another computer, so it holds this itself.
pub const CALL_MINUTES: u16 = 60;

const _: () = {
    let own = SpendBounds::DEFAULT;
    assert!(PER_PAYMENT_MSAT > 0);
    assert!(PER_PAYMENT_MSAT <= own.per_payment_max_msat, "above what a box allows for one payment");
    assert!(DAY_MSAT <= own.daily_max_msat, "above what a box allows in a day");
    assert!(WEEK_MSAT <= own.weekly_max_msat, "above what a box allows in a week");
    assert!(PER_PAYMENT_MSAT <= DAY_MSAT && DAY_MSAT <= WEEK_MSAT);
};

/// The three limits as a book of this profile carries them. Never saved with
/// the book: the build decides them, each time the book is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub per_payment_msat: u64,
    pub day_msat: u64,
    pub week_msat: u64,
}

pub const LIMITS: Limits = Limits { per_payment_msat: PER_PAYMENT_MSAT, day_msat: DAY_MSAT, week_msat: WEEK_MSAT };

/// Hold a book to the limits: its day, its week and every contact's and room's
/// budget come down to them, and nothing in it goes up.
pub fn narrow_book(book: &mut Book) {
    book.limits = Some(LIMITS);
    book.week_msat = Some(book.week_msat.map_or(WEEK_MSAT, |week| week.min(WEEK_MSAT)));
    if book.ceiling_msat > DAY_MSAT { book.set_ceiling(DAY_MSAT); }
}

/// What the box allows, as this profile may ask for: never above the limits,
/// also when the box's own settings were raised. Its ten-minute stop is the
/// box's alone.
pub fn narrow_bounds(bounds: SpendBounds) -> SpendBounds {
    SpendBounds {
        per_payment_max_msat: bounds.per_payment_max_msat.min(PER_PAYMENT_MSAT),
        daily_max_msat: bounds.daily_max_msat.min(DAY_MSAT),
        weekly_max_msat: bounds.weekly_max_msat.min(WEEK_MSAT),
        max_msat_per_10_minutes: bounds.max_msat_per_10_minutes,
    }
}

/// One payment above the limit is refused before anything is asked or sent.
pub fn check_payment(limits: Option<Limits>, max_msat: u64) -> Result<(), ActionError> {
    match limits {
        Some(l) if max_msat > l.per_payment_msat => Err(ActionError::new(
            "payment_limit_per_payment",
            format!("One payment may cost at most {} in this app. Nothing was sent or paid.", amount(l.per_payment_msat)),
        )),
        _ => Ok(()),
    }
}

/// A payment on its own approval passes no budget, so the app's own day and
/// week are checked here. A build without limits checks nothing.
pub fn check_alone(book: &Book, max_msat: u64, now_ms: u64) -> Result<(), ActionError> {
    let Some(l) = book.limits else { return Ok(()) };
    check_payment(Some(l), max_msat)?;
    let refuse = |code, most: u64, days: &str| Err(ActionError::new(code,
        format!("This app pays at most {} in {days}. Nothing was sent or paid.", amount(most))));
    if book.spent_total(now_ms).saturating_add(max_msat) > l.day_msat {
        return refuse("payment_limit_daily", l.day_msat, "24 hours");
    }
    if book.spent_week(now_ms).saturating_add(max_msat) > l.week_msat {
        return refuse("payment_limit_weekly", l.week_msat, "7 days");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::{self, Autopay, PresetId, DAY_MS};

    const ME: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";

    fn ask(max_msat: u64, now_ms: u64) -> budget::Ask<'static> {
        budget::Ask { target: "x", room: false, max_msat, first_contact_msat: None, autopay: None, window: Ok(()), now_ms }
    }

    #[test]
    fn the_limits_are_the_boxs_own_ordinary_ones() {
        let own = SpendBounds::DEFAULT;
        assert_eq!((PER_PAYMENT_MSAT, DAY_MSAT, WEEK_MSAT), (own.per_payment_max_msat, own.daily_max_msat, own.weekly_max_msat));
        assert_eq!((PER_PAYMENT_MSAT, DAY_MSAT, WEEK_MSAT), (2_500_000, 2_500_000, 17_500_000));
    }

    #[test]
    fn a_new_book_starts_at_the_day_and_never_goes_above_it() {
        let dir = tempfile::tempdir().unwrap();
        let book = budget::load_in(dir.path(), ME, true).unwrap();
        assert_eq!((book.ceiling_msat, book.week_msat), (DAY_MSAT, Some(WEEK_MSAT)));
        // One call's hold on a box as it comes: 906 + 15 sats. The old 200 a day refused it.
        assert!(budget::plan(&book, ask(921_000, 0)).is_ok());
        let shown = budget::view(&book, Autopay::default().view(0), false, 0);
        assert_eq!(shown.max_daily_msat, DAY_MSAT);
        assert!(!shown.presets.is_empty() && shown.presets.iter().all(|p| p.ceiling_msat <= DAY_MSAT));
        assert_eq!(shown.week_msat, Some(WEEK_MSAT));
        assert_eq!(shown.spend_bounds.bounds, SpendBounds::DEFAULT);
    }

    #[test]
    fn a_saved_book_comes_down_and_a_lower_choice_stays() {
        let dir = tempfile::tempdir().unwrap();
        let mut book = Book::new(ME);
        book.set_ceiling(budget::MAX_DAILY_MSAT);
        book.week_msat = Some(25_000_000);
        book.set_limit("friend", false, 50_000_000).unwrap();
        budget::save(dir.path(), &book).unwrap();
        let read = budget::load_in(dir.path(), ME, true).unwrap();
        assert_eq!((read.ceiling_msat, read.week_msat, read.limit("friend", false)), (DAY_MSAT, Some(WEEK_MSAT), Some(DAY_MSAT)));
        // The limits are the build's, never the file's.
        budget::save(dir.path(), &read).unwrap();
        assert!(!std::fs::read_to_string(budget::book_path(dir.path(), ME)).unwrap().contains("limits"));
        let mut low = read.clone();
        low.set_ceiling(300_000);
        low.week_msat = Some(1_000_000);
        budget::save(dir.path(), &low).unwrap();
        let read = budget::load_in(dir.path(), ME, true).unwrap();
        assert_eq!((read.ceiling_msat, read.week_msat), (300_000, Some(1_000_000)));
        // Every other profile reads the same file as before.
        assert_eq!(budget::load(dir.path(), ME).unwrap().limits, None);
    }

    #[test]
    fn a_payment_above_the_limit_is_refused_with_its_number() {
        let mut book = Book::new(ME);
        book.preset = PresetId::Generous;
        book.set_ceiling(budget::MAX_DAILY_MSAT);
        assert!(budget::plan(&book, ask(PER_PAYMENT_MSAT + 1, 0)).is_ok(), "other profiles are not touched");
        book.limits = Some(LIMITS);
        let refused = budget::plan(&book, ask(PER_PAYMENT_MSAT + 1, 0)).unwrap_err();
        assert_eq!(refused.code, "payment_limit_per_payment");
        assert!(refused.message.contains("2\u{202f}500 sats"), "{}", refused.message);
        assert!(budget::plan(&book, ask(PER_PAYMENT_MSAT, 0)).is_ok());
    }

    #[test]
    fn a_payment_on_its_own_approval_keeps_the_day_and_the_week() {
        let mut book = Book::new(ME);
        assert!(check_alone(&book, u64::MAX, 0).is_ok(), "other profiles are not touched");
        narrow_book(&mut book);
        assert_eq!(check_alone(&book, PER_PAYMENT_MSAT + 1, 0).unwrap_err().code, "payment_limit_per_payment");
        assert!(check_alone(&book, PER_PAYMENT_MSAT, 0).is_ok());
        let day0 = 10 * DAY_MS;
        book.reserve("a", "x", false, 1_000_000, day0);
        book.settle("a", 1_000_000, day0);
        assert_eq!(check_alone(&book, 1_500_001, day0).unwrap_err().code, "payment_limit_daily");
        assert!(check_alone(&book, 1_500_000, day0).is_ok());
        for d in 1..7 {
            let id = format!("d{d}");
            book.reserve(&id, "x", false, DAY_MSAT, day0 + d * DAY_MS);
            book.settle(&id, DAY_MSAT, day0 + d * DAY_MS);
        }
        // 16,000 used in the week, and the last day's payment is over 24 hours old.
        let later = day0 + 7 * DAY_MS - 1;
        book.ledger.retain(|e| e.id != "d6");
        book.week_tally.push((day0 + 5 * DAY_MS, DAY_MSAT));
        assert_eq!(check_alone(&book, 1_500_001, later).unwrap_err().code, "payment_limit_weekly");
        assert!(check_alone(&book, 1_500_000, later).is_ok());
    }

    /// At the app's own fixed day nothing here can raise the limit: the refusal says so and when
    /// the oldest payment leaves the 24 hours, instead of telling the person to raise it. A
    /// lower day the person chose can still be raised, and every other profile keeps its words.
    #[test]
    fn at_the_fixed_day_the_refusal_says_to_wait_and_when() {
        let hour = DAY_MS / 24;
        let day0 = 10 * DAY_MS;
        let mut book = Book::new(ME);
        narrow_book(&mut book);
        book.set_ceiling(DAY_MSAT);
        for (id, msat, at) in [("a", 1_000_000, day0), ("b", 1_200_000, day0 + hour)] {
            book.reserve(id, "x", false, msat, at);
            book.settle(id, msat, at);
        }
        let now = day0 + 2 * hour;
        let refused = budget::plan(&book, ask(600_000, now)).unwrap_err();
        assert_eq!(refused.code, "ceiling_exhausted");
        assert!(!refused.message.contains("Raise"), "nothing can be raised here: {}", refused.message);
        assert!(refused.message.contains("2\u{202f}200 sats of the 2\u{202f}500 sats this app pays in 24 hours"), "{}", refused.message);
        assert!(refused.message.contains("fixed in this app") && refused.message.ends_with("Nothing was sent."), "{}", refused.message);
        // 600 fits once the first payment is a day old; a larger one only after the second.
        assert_eq!(refused.opens_at_ms, Some(day0 + DAY_MS));
        assert_eq!(budget::plan(&book, ask(1_400_000, now)).unwrap_err().opens_at_ms, Some(day0 + hour + DAY_MS));
        // A payment whose outcome is not known never leaves: no time is promised.
        book.reserve("c", "x", false, 200_000, now);
        assert_eq!(budget::plan(&book, ask(2_400_000, now)).unwrap_err().opens_at_ms, None);

        let mut lower = Book::new(ME);
        narrow_book(&mut lower);
        lower.set_ceiling(1_000_000);
        lower.reserve("a", "x", false, 900_000, day0);
        lower.settle("a", 900_000, day0);
        let refused = budget::plan(&lower, ask(200_000, now)).unwrap_err();
        assert!(refused.message.ends_with("Raise the limit to send.") && refused.opens_at_ms.is_none(), "a day the person chose can be raised");

        let mut other = Book::new(ME);
        other.reserve("a", "x", false, other.ceiling_msat, day0);
        other.settle("a", other.ceiling_msat, day0);
        let refused = budget::plan(&other, ask(1_000, now)).unwrap_err();
        assert!(refused.message.ends_with("Raise the limit to send.") && refused.opens_at_ms.is_none(), "other profiles keep their words");
    }

    #[test]
    fn a_box_with_raised_settings_is_still_asked_for_no_more() {
        for raised in [SpendBounds::BETA, SpendBounds::HARD_MAX, SpendBounds::DEFAULT] {
            let b = narrow_bounds(raised);
            assert_eq!((b.per_payment_max_msat, b.daily_max_msat, b.weekly_max_msat), (PER_PAYMENT_MSAT, DAY_MSAT, WEEK_MSAT));
            assert_eq!(b.max_msat_per_10_minutes, raised.max_msat_per_10_minutes);
        }
        let low = SpendBounds { per_payment_max_msat: 10_000, daily_max_msat: 20_000, weekly_max_msat: 30_000, max_msat_per_10_minutes: 40_000 };
        assert_eq!(narrow_bounds(low), low);
    }
}

//! Words the system shows for this app: the reason on each Touch ID sheet, and the app
//! menu. They are in the app's language, which the page tells the host (`app_language`),
//! so the sheet says what the screen said; until the page has told it, in the language
//! this Mac speaks. Every line is fixed here, and every amount or contact in one comes
//! from what the host checked. From the page only the choice of language arrives.
//!
//! A macOS sheet reads "BitSov is trying to <reason>." ("BitSov forsøger at <reason>."),
//! so each reason starts with a verb in lowercase.

use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Lang {
    En,
    Da,
}

/// 0: the page has not said; 1: English; 2: Danish.
static TOLD: AtomicU8 = AtomicU8::new(0);

impl Lang {
    /// "da", "da-DK", "da_DK": Danish; "en…": English; anything else: none.
    pub(crate) fn from_tag(tag: &str) -> Option<Lang> {
        match tag.split(['-', '_']).next().map(str::to_ascii_lowercase).as_deref() {
            Some("da") => Some(Lang::Da),
            Some("en") => Some(Lang::En),
            _ => None,
        }
    }

    /// The language for a sheet or menu shown now.
    pub(crate) fn now() -> Lang {
        Lang::chosen(TOLD.load(Ordering::Relaxed), this_mac().as_deref())
    }

    /// What the page said wins; then this Mac's first language; else English.
    fn chosen(told: u8, mac: Option<&str>) -> Lang {
        match told {
            1 => Lang::En,
            2 => Lang::Da,
            _ => mac.and_then(Lang::from_tag).filter(|l| *l == Lang::Da).unwrap_or(Lang::En),
        }
    }
}

/// The page's language, from `app_language`. Only "en" and "da" are taken.
pub(crate) fn tell(tag: &str) -> Result<Lang, String> {
    let lang = match tag {
        "en" => Lang::En,
        "da" => Lang::Da,
        _ => return Err("Unknown language.".into()),
    };
    // Tests never set it: they would change the words other tests read.
    #[cfg(not(test))]
    TOLD.store(if lang == Lang::Da { 2 } else { 1 }, Ordering::Relaxed);
    // The Swift bridge words the sheets that open the box itself, at start and while the
    // app runs: from now on in this language too, not the device's.
    #[cfg(all(not(test), any(target_os = "ios", all(target_os = "macos", not(feature = "mobile")))))]
    bitsov_ffi::home_keychain::set_sheet_language(lang == Lang::Da);
    Ok(lang)
}

fn this_mac() -> Option<String> {
    #[cfg(all(target_os = "macos", not(test)))]
    return bitsov_ffi::system_language::first();
    #[cfg(not(all(target_os = "macos", not(test))))]
    None
}

/// Every Touch ID sheet with fixed words. Each one has both languages: the match in
/// `text` has no default arm, so a new sheet does not build until it has Danish.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sheet {
    UnlockBox,
    RegisterThisMac,
    RegisterThisDevice,
    AddDeviceCode,
    ApproveNewDevice,
    PrepareThisDevice,
    ConfirmThisDevicesWords,
    SecondDeviceCode,
    ApproveSecondDevice,
    TurnAwaySecondDevice,
    // The setup on this computer (`remote_owner`) is desktop only.
    #[cfg_attr(not(all(desktop, not(feature = "mobile"))), allow(dead_code))]
    SetupWordsMatch,
    #[cfg_attr(not(all(desktop, not(feature = "mobile"))), allow(dead_code))]
    SetupStartBox,
}

impl Sheet {
    #[cfg(test)]
    pub(crate) const ALL: [Sheet; 12] = [
        Sheet::UnlockBox,
        Sheet::RegisterThisMac,
        Sheet::RegisterThisDevice,
        Sheet::AddDeviceCode,
        Sheet::ApproveNewDevice,
        Sheet::PrepareThisDevice,
        Sheet::ConfirmThisDevicesWords,
        Sheet::SecondDeviceCode,
        Sheet::ApproveSecondDevice,
        Sheet::TurnAwaySecondDevice,
        Sheet::SetupWordsMatch,
        Sheet::SetupStartBox,
    ];

    pub(crate) fn text(self, lang: Lang) -> &'static str {
        use {Lang::*, Sheet::*};
        match (self, lang) {
            (UnlockBox, En) => "unlock your box",
            (UnlockBox, Da) => "låse din boks op",
            (RegisterThisMac, En) => "let this Mac approve payments with Touch ID",
            (RegisterThisMac, Da) => "lade denne Mac godkende betalinger med Touch ID",
            (RegisterThisDevice, En) => "let this device approve payments",
            (RegisterThisDevice, Da) => "lade denne enhed godkende betalinger",
            (AddDeviceCode, En) => "make a one-time QR code to add a device to your box",
            (AddDeviceCode, Da) => "lave en QR-kode til én gang, så en enhed kan føjes til din boks",
            (ApproveNewDevice, En) => "approve the new device whose four words you compared",
            (ApproveNewDevice, Da) => "godkende den nye enhed, hvis fire ord du har sammenlignet",
            (PrepareThisDevice, En) => "set up this device to approve for your box",
            (PrepareThisDevice, Da) => "sætte denne enhed op til at godkende for din boks",
            (ConfirmThisDevicesWords, En) => "confirm the four words this device showed",
            (ConfirmThisDevicesWords, Da) => "bekræfte de fire ord, denne enhed viste",
            (SecondDeviceCode, En) => "make a one-time QR code for one more device",
            (SecondDeviceCode, Da) => "lave en QR-kode til én gang til en enhed mere",
            (ApproveSecondDevice, En) => "approve the other device whose four words you compared",
            (ApproveSecondDevice, Da) => "godkende den anden enhed, hvis fire ord du har sammenlignet",
            (TurnAwaySecondDevice, En) => "turn away the other device whose words differ",
            (TurnAwaySecondDevice, Da) => "afvise den anden enhed, hvis ord var forskellige",
            (SetupWordsMatch, En) => "confirm the four words are the ones on your box’s page",
            (SetupWordsMatch, Da) => "bekræfte, at de fire ord er dem på boksens side",
            (SetupStartBox, En) => "start your new box",
            (SetupStartBox, Da) => "starte din nye boks",
        }
    }

    /// The whole text of the sheet on a phone: Face ID shows the reason alone, so it is a
    /// sentence of its own, where a Mac puts the verb phrase after "BitSov is trying to".
    pub(crate) fn sentence(self, lang: Lang) -> &'static str {
        use {Lang::*, Sheet::*};
        match (self, lang) {
            (UnlockBox, En) => "Unlock your box.",
            (UnlockBox, Da) => "Lås din boks op.",
            (RegisterThisMac, En) => "Let this Mac approve payments with Touch ID.",
            (RegisterThisMac, Da) => "Lad denne Mac godkende betalinger med Touch ID.",
            (RegisterThisDevice, En) => "Let this device approve payments.",
            (RegisterThisDevice, Da) => "Lad denne enhed godkende betalinger.",
            (AddDeviceCode, En) => "Make a one-time QR code to add a device to your box.",
            (AddDeviceCode, Da) => "Lav en QR-kode til én gang, så en enhed kan føjes til din boks.",
            (ApproveNewDevice, En) => "Approve the new device whose four words you compared.",
            (ApproveNewDevice, Da) => "Godkend den nye enhed, hvis fire ord du har sammenlignet.",
            (PrepareThisDevice, En) => "Set up this device to approve for your box.",
            (PrepareThisDevice, Da) => "Sæt denne enhed op til at godkende for din boks.",
            (ConfirmThisDevicesWords, En) => "Confirm the four words this device showed.",
            (ConfirmThisDevicesWords, Da) => "Bekræft de fire ord, denne enhed viste.",
            (SecondDeviceCode, En) => "Make a one-time QR code for one more device.",
            (SecondDeviceCode, Da) => "Lav en QR-kode til én gang til en enhed mere.",
            (ApproveSecondDevice, En) => "Approve the other device whose four words you compared.",
            (ApproveSecondDevice, Da) => "Godkend den anden enhed, hvis fire ord du har sammenlignet.",
            (TurnAwaySecondDevice, En) => "Turn away the other device whose words differ.",
            (TurnAwaySecondDevice, Da) => "Afvis den anden enhed, hvis ord var forskellige.",
            (SetupWordsMatch, En) => "Confirm the four words are the ones on your box’s page.",
            (SetupWordsMatch, Da) => "Bekræft, at de fire ord er dem på boksens side.",
            (SetupStartBox, En) => "Start your new box.",
            (SetupStartBox, Da) => "Start din nye boks.",
        }
    }

    /// The words for a sheet shown now, as this platform shows them.
    pub(crate) fn now(self) -> String {
        let lang = Lang::now();
        if PHONE_SHEET { self.sentence(lang) } else { self.text(lang) }.into()
    }
}

/// Face ID on a phone shows the reason as the sheet's whole text; macOS puts it after
/// "BitSov is trying to" ("BitSov forsøger at").
pub(crate) const PHONE_SHEET: bool = cfg!(target_os = "ios");

/// A reason built with values (paying a contact), as a sentence of its own on a phone:
/// the Danish verb in the imperative, a capital and a full stop.
pub(crate) fn phone_sentence(lang: Lang, phrase: &str) -> String {
    let lead = match lang {
        Lang::Da => phrase.strip_prefix("godkende ").map(|rest| format!("Godkend {rest}")),
        Lang::En => None,
    };
    let mut text = lead.unwrap_or_else(|| {
        let mut chars = phrase.chars();
        chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
    });
    text.push('.');
    text
}

/// The app menu's words, in the order macOS shows them.
#[cfg(any(test, all(target_os = "macos", not(feature = "mobile"))))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MenuWord {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    File,
    CloseWindow,
    Edit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    View,
    FullScreen,
    Window,
    Minimize,
    Zoom,
    Help,
}

#[cfg(any(test, all(target_os = "macos", not(feature = "mobile"))))]
impl MenuWord {
    #[cfg(test)]
    pub(crate) const ALL: [MenuWord; 21] = [
        MenuWord::About,
        MenuWord::Services,
        MenuWord::Hide,
        MenuWord::HideOthers,
        MenuWord::ShowAll,
        MenuWord::Quit,
        MenuWord::File,
        MenuWord::CloseWindow,
        MenuWord::Edit,
        MenuWord::Undo,
        MenuWord::Redo,
        MenuWord::Cut,
        MenuWord::Copy,
        MenuWord::Paste,
        MenuWord::SelectAll,
        MenuWord::View,
        MenuWord::FullScreen,
        MenuWord::Window,
        MenuWord::Minimize,
        MenuWord::Zoom,
        MenuWord::Help,
    ];

    /// macOS's own words for these items, as its Danish menus name them.
    pub(crate) fn text(self, lang: Lang) -> &'static str {
        use {Lang::*, MenuWord::*};
        match (self, lang) {
            (About, En) => "About BitSov",
            (About, Da) => "Om BitSov",
            (Services, En) => "Services",
            (Services, Da) => "Tjenester",
            (Hide, En) => "Hide BitSov",
            (Hide, Da) => "Skjul BitSov",
            (HideOthers, En) => "Hide Others",
            (HideOthers, Da) => "Skjul andre",
            (ShowAll, En) => "Show All",
            (ShowAll, Da) => "Vis alle",
            (Quit, En) => "Quit BitSov",
            (Quit, Da) => "Afslut BitSov",
            (File, En) => "File",
            (File, Da) => "Arkiv",
            (CloseWindow, En) => "Close Window",
            (CloseWindow, Da) => "Luk vindue",
            (Edit, En) => "Edit",
            (Edit, Da) => "Rediger",
            (Undo, En) => "Undo",
            (Undo, Da) => "Fortryd",
            (Redo, En) => "Redo",
            (Redo, Da) => "Gentag",
            (Cut, En) => "Cut",
            (Cut, Da) => "Klip",
            (Copy, En) => "Copy",
            (Copy, Da) => "Kopier",
            (Paste, En) => "Paste",
            (Paste, Da) => "Sæt ind",
            (SelectAll, En) => "Select All",
            (SelectAll, Da) => "Vælg alt",
            (View, En) => "View",
            (View, Da) => "Vis",
            (FullScreen, En) => "Enter Full Screen",
            (FullScreen, Da) => "Fuld skærm",
            (Window, En) => "Window",
            (Window, Da) => "Vindue",
            (Minimize, En) => "Minimize",
            (Minimize, Da) => "Minimer",
            (Zoom, En) => "Zoom",
            (Zoom, Da) => "Zoom",
            (Help, En) => "Help",
            (Help, Da) => "Hjælp",
        }
    }
}

/// The app menu in `lang`: Tauri's default for macOS item by item (`Menu::default`), and
/// "Show All" after "Hide Others", as every Mac app menu has it.
#[cfg(all(target_os = "macos", not(feature = "mobile")))]
pub(crate) fn app_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>, lang: Lang) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem as P, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
    use MenuWord::*;
    let w = |word: MenuWord| Some(word.text(lang));
    let info = app.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        authors: app.config().bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };
    let app_items = Submenu::with_items(app, info.name.clone(), true, &[
        &P::about(app, w(About), Some(about))?,
        &P::separator(app)?,
        &P::services(app, w(Services))?,
        &P::separator(app)?,
        &P::hide(app, w(Hide))?,
        &P::hide_others(app, w(HideOthers))?,
        &P::show_all(app, w(ShowAll))?,
        &P::separator(app)?,
        &P::quit(app, w(Quit))?,
    ])?;
    let file = Submenu::with_items(app, File.text(lang), true, &[&P::close_window(app, w(CloseWindow))?])?;
    let edit = Submenu::with_items(app, Edit.text(lang), true, &[
        &P::undo(app, w(Undo))?,
        &P::redo(app, w(Redo))?,
        &P::separator(app)?,
        &P::cut(app, w(Cut))?,
        &P::copy(app, w(Copy))?,
        &P::paste(app, w(Paste))?,
        &P::select_all(app, w(SelectAll))?,
    ])?;
    let view = Submenu::with_items(app, View.text(lang), true, &[&P::fullscreen(app, w(FullScreen))?])?;
    let window = Submenu::with_id_and_items(app, WINDOW_SUBMENU_ID, Window.text(lang), true, &[
        &P::minimize(app, w(Minimize))?,
        &P::maximize(app, w(Zoom))?,
        &P::separator(app)?,
        &P::close_window(app, w(CloseWindow))?,
    ])?;
    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, Help.text(lang), true, &[])?;
    Menu::with_items(app, &[&app_items, &file, &edit, &view, &window, &help])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_chooses_and_the_mac_speaks_only_until_it_has() {
        assert_eq!(Lang::chosen(0, Some("da-DK")), Lang::Da);
        assert_eq!(Lang::chosen(0, Some("da")), Lang::Da);
        assert_eq!(Lang::chosen(0, Some("en-DK")), Lang::En);
        assert_eq!(Lang::chosen(0, Some("fr-FR")), Lang::En);
        assert_eq!(Lang::chosen(0, None), Lang::En);
        assert_eq!(Lang::chosen(1, Some("da-DK")), Lang::En);
        assert_eq!(Lang::chosen(2, Some("en-US")), Lang::Da);
        assert_eq!(Lang::chosen(2, None), Lang::Da);
    }

    #[test]
    fn the_page_can_say_only_english_or_danish() {
        assert_eq!(tell("da"), Ok(Lang::Da));
        assert_eq!(tell("en"), Ok(Lang::En));
        for other in ["", "DA", "da-DK", "de", "da\u{0}", "approve paying 1 sat"] {
            assert!(tell(other).is_err(), "{other:?}");
        }
        // A test never stores what it said.
        assert_eq!(TOLD.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn every_sheet_has_its_own_words_in_both_languages() {
        for sheet in Sheet::ALL {
            let (en, da) = (sheet.text(Lang::En), sheet.text(Lang::Da));
            assert!(!en.is_empty() && !da.is_empty(), "{sheet:?}");
            assert_ne!(en, da, "{sheet:?} has no Danish of its own");
            // "BitSov is trying to …": a verb in lowercase, no full stop of its own.
            for text in [en, da] {
                assert!(text.starts_with(|c: char| c.is_lowercase()), "{text}");
                assert!(!text.ends_with('.'), "{text}");
            }
        }
        let mut all: Vec<&str> = Sheet::ALL.iter().flat_map(|s| [s.text(Lang::En), s.text(Lang::Da)]).collect();
        let count = all.len();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), count, "two sheets share their words");
    }

    #[test]
    fn no_sheet_names_a_node_a_ticket_or_a_key() {
        for sheet in Sheet::ALL {
            for lang in [Lang::En, Lang::Da] {
                let text = sheet.text(lang).to_lowercase();
                for word in ["node", "ticket", "identity", "owner approval", "enclave", "key", "nøgle", "identitet"] {
                    assert!(!text.contains(word), "{sheet:?} {lang:?}: {text}");
                }
            }
        }
    }

    #[test]
    fn on_a_phone_every_sheet_is_a_whole_sentence_in_both_languages() {
        for sheet in Sheet::ALL {
            let (en, da) = (sheet.sentence(Lang::En), sheet.sentence(Lang::Da));
            assert_ne!(en, da, "{sheet:?}");
            for text in [en, da] {
                assert!(text.starts_with(|c: char| c.is_uppercase()) && text.ends_with('.'), "{text}");
            }
            // The same words as the Mac's phrase, as a sentence.
            let phrase = sheet.text(Lang::En);
            assert_eq!(en.to_lowercase(), format!("{}.", phrase.to_lowercase()));
        }
        assert_eq!(Sheet::UnlockBox.sentence(Lang::Da), "Lås din boks op.");
        assert_eq!(Sheet::SetupStartBox.sentence(Lang::Da), "Start din nye boks.");
        assert_eq!(PHONE_SHEET, cfg!(target_os = "ios"));
    }

    #[test]
    fn a_reason_with_values_becomes_a_phone_sentence() {
        assert_eq!(phone_sentence(Lang::Da, "godkende at betale op til 2 sats"), "Godkend at betale op til 2 sats.");
        assert_eq!(phone_sentence(Lang::En, "approve paying up to 2 sats"), "Approve paying up to 2 sats.");
    }

    #[test]
    fn the_sheets_read_in_each_language() {
        assert_eq!(Sheet::UnlockBox.text(Lang::En), "unlock your box");
        assert_eq!(Sheet::UnlockBox.text(Lang::Da), "låse din boks op");
        assert_eq!(Sheet::RegisterThisMac.text(Lang::Da), "lade denne Mac godkende betalinger med Touch ID");
        assert_eq!(Sheet::SetupStartBox.text(Lang::Da), "starte din nye boks");
    }

    /// Every call that opens a Touch ID sheet, read from the source.
    const SHEET_CALLS: [&str; 6] = ["device_sign(", "setup_signature(", "sign_stored(", "sign_stored_with(", "new_for_operation(", "device_key::sign("];

    fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// `source` without its inline `#[cfg(test)] mod … { … }` blocks.
    fn without_test_modules(source: &str) -> String {
        let mut out = String::new();
        let mut rest = source;
        while let Some(at) = rest.find("#[cfg(test)]") {
            out.push_str(&rest[..at]);
            let after = &rest[at..];
            let line_end = after.find('\n').map_or(after.len(), |i| i + 1);
            let next = after[line_end..].trim_start();
            let opens = next.find('{').filter(|b| next.starts_with("mod ") && !next[..*b].contains(';'));
            let Some(brace) = opens else {
                out.push_str(&after[..line_end]);
                rest = &after[line_end..];
                continue;
            };
            let body = &next[brace..];
            let mut depth = 0;
            let end = body.char_indices().find(|(_, c)| {
                depth += match c { '{' => 1, '}' => -1, _ => 0 };
                depth == 0
            }).map_or(body.len(), |(i, _)| i + 1);
            rest = &body[end..];
        }
        out.push_str(rest);
        out
    }

    /// The text of each call in `source` outside its test modules, with its arguments.
    fn calls(source: &str) -> Vec<String> {
        let source = &without_test_modules(source);
        let mut found = Vec::new();
        for name in SHEET_CALLS {
            for (at, _) in source.match_indices(name) {
                let before = source[..at].chars().next_back();
                if before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                    continue;
                }
                let mut depth = 0;
                let rest = &source[at + name.len() - 1..];
                let end = rest.char_indices().find(|(_, c)| {
                    depth += match c { '(' => 1, ')' => -1, _ => 0 };
                    depth == 0
                }).map_or(rest.len(), |(i, _)| i + 1);
                found.push(format!("{name}{}", &rest[1..end]));
            }
        }
        found
    }

    /// A new sheet cannot bring its own English words: every reason reaches the sheet as
    /// a variable, from `Sheet` here (both languages, by an exhaustive match) or from a
    /// builder that takes the language. A string in a sheet call fails this test.
    #[test]
    fn no_sheet_is_opened_with_words_of_its_own() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files = Vec::new();
        rust_files(&root.join("src"), &mut files);
        let mut seen = 0;
        let mut bad = Vec::new();
        for file in files {
            let name = file.to_string_lossy();
            if name.ends_with("_tests.rs") || name.ends_with("/tests.rs") || name.contains("/test_support") {
                continue;
            }
            for call in calls(&std::fs::read_to_string(&file).unwrap()) {
                seen += 1;
                if call.contains('"') {
                    bad.push(format!("{}: {call}", file.strip_prefix(root).unwrap().display()));
                }
            }
        }
        assert!(seen >= 15, "the scan found only {seen} sheet calls");
        assert!(bad.is_empty(), "a Touch ID sheet with words of its own, with no Danish:\n{}", bad.join("\n"));
        // And the scan itself sees a string.
        assert!(calls("let s = device_sign(blob, m, \"approve\".into()).await;")[0].contains('"'));
        assert!(!calls("fn x() { other_device_sign(a, \"b\") }").iter().any(|c| c.contains('"')));
        assert!(calls("#[cfg(test)]\nmod t {\n fn f() { device_sign(b, m, \"x\".into()) }\n}\nfn g() { device_sign(b, m, r) }").iter().all(|c| !c.contains('"')));
        assert_eq!(calls("#[cfg(test)]\nmod t {\n}\nfn g() { device_sign(b, m, \"y\".into()) }").len(), 1);
    }

    /// The Swift bridge sets a sheet's words itself only through a function with both.
    #[test]
    fn the_swift_bridge_sets_no_english_words_of_its_own() {
        let native = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("native");
        for entry in std::fs::read_dir(&native).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|e| e != "swift") {
                continue;
            }
            let source = std::fs::read_to_string(&path).unwrap();
            for line in source.lines().filter(|l| l.contains("localizedReason = ")) {
                assert!(!line.contains('"'), "{}: {line}", path.display());
            }
        }
        let device = std::fs::read_to_string(native.join("device_key.swift")).unwrap();
        assert!(device.contains(&format!("sheetSpeaksDanish() ? \"{}\" : \"{}\"", Sheet::UnlockBox.text(Lang::Da), Sheet::UnlockBox.text(Lang::En))));
        // Those words follow the app's language once it is said, not only the device's:
        // no reason in the bridge reads the device's languages directly.
        for file in ["device_key.swift", "client_keychain.swift"] {
            let source = std::fs::read_to_string(native.join(file)).unwrap();
            let reads = source.matches("Locale.preferredLanguages").count();
            assert_eq!(reads, usize::from(file == "device_key.swift"), "{file}");
        }
        assert!(device.contains("if lang != 0 { return lang == 2 }"));
        // On a phone Face ID shows the reason alone: the bridge's own words are sentences there.
        let client = std::fs::read_to_string(native.join("client_keychain.swift")).unwrap();
        let phone = &client[client.find("func openAppReason").unwrap()..];
        let phone = &phone[phone.find("#if os(iOS)").unwrap()..phone.find("#else").unwrap()];
        assert!(phone.contains("\"Åbn BitSov på denne enhed.\" : \"Open BitSov on this device.\""), "{phone}");
        let this = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/system_words.rs")).unwrap();
        assert!(this.contains("bitsov_ffi::home_keychain::set_sheet_language(lang == Lang::Da);"));
    }

    #[test]
    fn every_menu_word_has_danish_and_quitting_is_afslut() {
        for word in MenuWord::ALL {
            assert!(!word.text(Lang::En).is_empty() && !word.text(Lang::Da).is_empty(), "{word:?}");
        }
        assert_eq!(MenuWord::Quit.text(Lang::Da), "Afslut BitSov");
        assert_eq!(MenuWord::View.text(Lang::Da), "Vis");
        assert_eq!(MenuWord::ShowAll.text(Lang::Da), "Vis alle");
        // Each item of the menu is drawn: none of the words is left out of `app_menu`.
        let source = include_str!("system_words.rs");
        let start = source.find("pub(crate) fn app_menu").unwrap();
        let menu = &source[start..start + source[start..].find("#[cfg(test)]").unwrap()];
        for word in MenuWord::ALL {
            assert!(menu.contains(&format!("({word:?})")) || menu.contains(&format!("{word:?}.text(lang)")), "{word:?}");
        }
        assert!(MenuWord::ALL.iter().all(|w| *w == MenuWord::CloseWindow || !w.text(Lang::Da).starts_with("Luk")));
        let differ = MenuWord::ALL.iter().filter(|w| w.text(Lang::En) != w.text(Lang::Da)).count();
        // Only "Zoom" is the same word in Danish.
        assert_eq!(differ, MenuWord::ALL.len() - 1);
    }
}

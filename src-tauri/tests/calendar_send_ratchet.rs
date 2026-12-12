//! Ratchet: the app and its MCP shim send no calendar event, update or RSVP.
//!
//! The node's calendar routes pay every attendee unmetered: no all-in
//! `max_total_msat` (their request bodies have no such field), admission paid
//! again without a cap, nothing debited from a grant. Paired tokens cannot
//! reach them today. Before the app or the shim may call them, the node must
//! take `max_total_msat`, cap re-admission and debit the grant, and the app must
//! send that cap. Until then any calendar send from here is a send without
//! `max_total_msat`, so this ratchet allows none.
//!
//! It reads source text: a calendar route path, a quoted `calendar` path
//! segment, a frontend `invoke` naming calendar, or a Tauri command with
//! calendar in its name.

use std::fs;
use std::path::{Path, PathBuf};

/// Directories scanned, relative to `src-tauri`.
const ROOTS: &[&str] = &["src", "crates", "../src"];
/// Never scanned: build output, dependencies, and the in-process node mock
/// (it stands in for the node's side of a route, never sends one).
const SKIP: &[&str] = &["target", "node_modules", "dist", "mock-node"];
const EXTENSIONS: &[&str] = &["rs", "ts", "tsx", "js", "mjs"];

fn files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if !SKIP.contains(&name.as_str()) {
                files(&path, out);
            }
        } else if path
            .extension()
            .is_some_and(|ext| EXTENSIONS.contains(&ext.to_string_lossy().as_ref()))
        {
            out.push(path);
        }
    }
}

/// Every line of `text` that would send a calendar request, as `line: text`.
fn calendar_sends(text: &str, rust: bool) -> Vec<String> {
    // Built from parts so this file does not match itself.
    let word = ["cal", "endar"].concat();
    let route = format!("{word}/events");
    let segments = [format!("\"{word}\""), format!("'{word}'")];
    let lines: Vec<&str> = text.lines().collect();
    let mut hits = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let lower = line.to_lowercase();
        let path = lower.contains(&route) || segments.iter().any(|s| lower.contains(s.as_str()));
        let invoke = !rust && lower.contains("invoke") && lower.contains(&word);
        let command = rust
            && lower.trim_start().contains("fn ")
            && lower.split("fn ").nth(1).is_some_and(|rest| {
                rest.split('(').next().is_some_and(|name| name.contains(&word))
            })
            && lines[i.saturating_sub(3)..i]
                .iter()
                .any(|before| before.contains("tauri::command"));
        if path || invoke || command {
            hits.push(format!("{}: {}", i + 1, line.trim()));
        }
    }
    hits
}

#[test]
fn no_calendar_send_without_max_total_msat() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut all = Vec::new();
    for root in ROOTS {
        files(&base.join(root), &mut all);
    }
    assert!(
        all.iter().any(|p| p.ends_with("src/app.rs")),
        "the scan must reach the app's own source"
    );
    assert!(
        all.iter().any(|p| p.to_string_lossy().contains("mcp-shim")),
        "the scan must reach the MCP shim"
    );
    let mut found = Vec::new();
    for path in &all {
        let Ok(text) = fs::read_to_string(path) else { continue };
        let rust = path.extension().is_some_and(|e| e == "rs");
        for hit in calendar_sends(&text, rust) {
            found.push(format!("{}:{hit}", path.display()));
        }
    }
    assert!(
        found.is_empty(),
        "calendar send(s) found. The node's calendar routes take no max_total_msat, \
         re-admit without a cap and debit no grant; that fix comes first, then this \
         ratchet changes with it:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_ratchet_sees_each_kind_of_calendar_send() {
    let word = ["cal", "endar"].concat();
    // Route path, in Rust and TypeScript.
    assert_eq!(calendar_sends(&format!("let p = \"/api/v1/{word}/events\";"), true).len(), 1);
    assert_eq!(calendar_sends(&format!("fetch(`/api/v1/{word}/events/${{id}}/rsvp`)"), false).len(), 1);
    // A path built from segments.
    assert_eq!(calendar_sends(&format!("let s = [\"{word}\", \"events\"];"), true).len(), 1);
    // A frontend command call.
    assert_eq!(calendar_sends(&format!("await invoke('create_{word}_event', {{}})"), false).len(), 1);
    // A Tauri command.
    assert_eq!(
        calendar_sends(&format!("#[tauri::command]\nasync fn send_{word}_invite() {{}}"), true).len(),
        1
    );
    // Not sends: a price key, a plain function, prose.
    assert!(calendar_sends(&format!("KIND_{}_MSAT", word.to_uppercase()), true).is_empty());
    assert!(calendar_sends(&format!("fn formats_{word}_boundaries() {{}}"), true).is_empty());
    assert!(calendar_sends(&format!("// a rolling day, not a {word} day"), true).is_empty());
}

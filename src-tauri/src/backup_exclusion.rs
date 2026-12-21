//! Keep the box's live stores out of Time Machine on macOS.
//!
//! A backup of the live channel state is a stale copy. Restored over a running
//! box, or onto a new computer, it can broadcast an old channel state and lose
//! the channel's money. So at box start the live stores, and only they, are
//! excluded with `tmutil addexclusion` (a sticky exclusion: the
//! `com.apple.metadata:com_apple_backup_excludeItem` attribute on each item).
//!
//! The rest of the data folder stays in Time Machine. In particular
//! `backups/` (the encrypted channel backup, `scb-latest.aes` and its
//! rotations) is keyed from the phrase and made to be restored even when
//! stale, so it must be backed up. Elsewhere this does nothing.
//!
//! This crate forbids `unsafe`, so the attribute is set by Apple's own tool,
//! not by a direct `setxattr` call.

use std::path::{Path, PathBuf};

/// Apple's Time Machine tool, by absolute path: never looked up on PATH.
pub(crate) const TMUTIL: &str = "/usr/bin/tmutil";

/// The attribute `tmutil addexclusion` writes, which Time Machine reads.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const XATTR: &str = "com.apple.metadata:com_apple_backup_excludeItem";

/// LDK's channel state: `<dir of mnemonic.txt>/ldk` (node `node.rs`), and
/// `konsensus init --dir` writes `mnemonic.txt` into the data dir (node
/// `main.rs`). Created here when absent, so the exclusion holds from the first
/// start; the node's own `create_dir_all` accepts an empty folder.
pub(crate) const LIVE_DIRS: &[&str] = &["ldk"];

/// The node database (`<data_dir>/konsensus.db`, node `config.rs`
/// `default_for_tier`) and SQLite's live side files. Never created here: a file
/// the node has not made yet is excluded on the run after the node is healthy.
pub(crate) const LIVE_FILES: &[&str] = &["konsensus.db", "konsensus.db-wal", "konsensus.db-shm"];

/// The exact command for one item: `tmutil addexclusion <path>`. Never `-p`
/// (that is a fixed-path exclusion and needs root).
pub(crate) fn command(path: &Path) -> (&'static str, [PathBuf; 2]) {
    (TMUTIL, [PathBuf::from("addexclusion"), path.to_path_buf()])
}

/// The live stores under `data_dir`: each live folder, and each live file that
/// exists now. Never `data_dir` itself, never `backups/`, never outside it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn live_paths(data_dir: &Path) -> Vec<PathBuf> {
    LIVE_DIRS.iter().map(|d| data_dir.join(d))
        .chain(LIVE_FILES.iter().map(|f| data_dir.join(f)).filter(|p| p.is_file()))
        .collect()
}

/// Exclude the live stores under `data_dir` from Time Machine: create each
/// live folder if absent, then one short `tmutil` per item, no shell, output
/// discarded. Every item is tried; the first failure is returned.
#[cfg(target_os = "macos")]
pub(crate) fn exclude(data_dir: &Path) -> std::io::Result<()> {
    if !data_dir.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "the data folder does not exist"));
    }
    for dir in LIVE_DIRS {
        let mut builder = std::fs::DirBuilder::new();
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.recursive(true).create(data_dir.join(dir))?;
    }
    let mut first_error = None;
    for path in live_paths(data_dir) {
        let (program, args) = command(&path);
        let result = std::process::Command::new(program)
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .and_then(|status| if status.success() { Ok(()) } else {
                Err(std::io::Error::other(format!("tmutil addexclusion ended with {status}")))
            });
        if let Err(error) = result { first_error.get_or_insert(error); }
    }
    first_error.map_or(Ok(()), Err)
}

/// Not macOS: there is no Time Machine, so nothing runs and nothing is written.
#[cfg(not(target_os = "macos"))]
pub(crate) fn exclude(_data_dir: &Path) -> std::io::Result<()> {
    Ok(())
}

/// At box start: exclude, logging a refusal. It never stops the box.
pub(crate) fn exclude_live_stores(data_dir: &Path) {
    if let Err(error) = exclude(data_dir) {
        eprintln!("[box] could not exclude the live stores from Time Machine: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_names_exactly_one_live_path() {
        let dir = Path::new("/var/app data/box dir/ldk");
        let (program, args) = command(dir);
        assert_eq!(program, "/usr/bin/tmutil");
        assert_eq!(args, [PathBuf::from("addexclusion"), dir.to_path_buf()]);
    }

    #[test]
    fn the_live_paths_never_include_the_data_dir_or_backups() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("konsensus.db"), b"x").unwrap();
        let paths = live_paths(root.path());
        assert_eq!(paths, [root.path().join("ldk"), root.path().join("konsensus.db")]);
        assert!(paths.iter().all(|p| p.parent() == Some(root.path())));
        assert!(!paths.iter().any(|p| p.ends_with("backups")));
    }

    /// The attribute on one path, read with Apple's `xattr` tool (no unsafe here).
    #[cfg(target_os = "macos")]
    fn excluded(path: &Path) -> bool {
        std::process::Command::new("/usr/bin/xattr")
            .arg("-p")
            .arg(XATTR)
            .arg(path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    /// A box data dir as `konsensus init --dir` lays it out, plus a folder beside it.
    #[cfg(target_os = "macos")]
    fn box_layout() -> (tempfile::TempDir, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("box dir");
        std::fs::create_dir_all(data.join("backups")).unwrap();
        std::fs::create_dir_all(root.path().join("other")).unwrap();
        for f in ["konsensus.toml", "mnemonic.txt", "audit.jsonl", "konsensus.db", "konsensus.db-wal",
                  "backups/scb-latest.aes", "backups/scb-20261221T120000Z.aes"] {
            std::fs::write(data.join(f), b"x").unwrap();
        }
        (root, data)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_live_stores_are_excluded_and_the_channel_backup_is_kept() {
        let (root, data) = box_layout();
        exclude(&data).unwrap();
        // The live stores: LDK's channel state (created first, so it holds from the
        // first start) and the node database with its WAL.
        assert!(data.join("ldk").is_dir(), "ldk/ is created before the node starts");
        for live in ["ldk", "konsensus.db", "konsensus.db-wal"] {
            assert!(excluded(&data.join(live)), "{live} must be excluded");
        }
        // The encrypted channel backup is made to be restored even when stale: it stays in.
        for kept in ["backups", "backups/scb-latest.aes", "backups/scb-20261221T120000Z.aes"] {
            assert!(!excluded(&data.join(kept)), "{kept} must stay in Time Machine");
        }
        // Nothing else inside, and nothing outside, is touched.
        for kept in ["", "konsensus.toml", "mnemonic.txt", "audit.jsonl"] {
            assert!(!excluded(&data.join(kept)), "{kept:?} must not be touched");
        }
        assert!(!excluded(root.path()));
        assert!(!excluded(&root.path().join("other")));
        // Idempotent at every start.
        exclude(&data).unwrap();
        assert!(excluded(&data.join("ldk")) && !excluded(&data.join("backups")));
    }

    /// A database file that is not there yet is not created (the node makes it);
    /// the run after the node is healthy excludes it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_database_is_not_created() {
        let (_root, data) = box_layout();
        std::fs::remove_file(data.join("konsensus.db")).unwrap();
        std::fs::remove_file(data.join("konsensus.db-wal")).unwrap();
        exclude(&data).unwrap();
        assert!(!data.join("konsensus.db").exists() && !data.join("konsensus.db-wal").exists());
        assert!(excluded(&data.join("ldk")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_data_dir_is_an_error_and_touches_nothing() {
        let root = tempfile::tempdir().unwrap();
        assert!(exclude(&root.path().join("absent")).is_err());
        assert!(!root.path().join("absent").exists());
        assert!(!excluded(root.path()));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn elsewhere_nothing_runs() {
        assert!(exclude(Path::new("/definitely/absent/box")).is_ok());
    }

    /// Box start excludes the live stores right after creating the data dir, before
    /// the node is set up or started, and again once the node is healthy (when its
    /// database exists).
    #[test]
    fn box_start_excludes_the_live_stores_before_and_after_the_node_starts() {
        let app = include_str!("app.rs");
        let start = app.find("async fn run_local_node(").expect("run_local_node");
        let body = &app[start..start + app[start..].find("\n}\n").unwrap()];
        let create = body.find("std::fs::create_dir_all(data_dir);").expect("creates the data dir");
        let first = body.find("exclude_live_stores(data_dir)").expect("excludes at start");
        let init = body.find("init_node(").expect("init_node");
        let spawn = body.find("spawn_node(").expect("spawn_node");
        let health = body.find("wait_for_health(").expect("wait_for_health");
        let again = body[health..].find("exclude_live_stores(data_dir)").map(|i| i + health).expect("excludes after health");
        assert!(create < first && first < init && first < spawn && health < again);
    }
}

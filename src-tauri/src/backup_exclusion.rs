//! Keep the box's data directory out of Time Machine on macOS.
//!
//! A backup of that folder is a stale copy of channel state. Restored over a
//! running box, or onto a new computer, it can broadcast an old channel state
//! and lose the channel's money. The recovery phrase is the way back; a copy
//! of the folder never is. So at box start the data directory, and only it,
//! is excluded with `tmutil addexclusion` (a sticky exclusion: the
//! `com.apple.metadata:com_apple_backup_excludeItem` attribute on the folder,
//! kept when the folder moves). Elsewhere this does nothing.
//!
//! This crate forbids `unsafe`, so the attribute is set by Apple's own tool,
//! not by a direct `setxattr` call.

use std::path::{Path, PathBuf};

/// Apple's Time Machine tool, by absolute path: never looked up on PATH.
pub(crate) const TMUTIL: &str = "/usr/bin/tmutil";

/// The attribute `tmutil addexclusion` writes, which Time Machine reads.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const XATTR: &str = "com.apple.metadata:com_apple_backup_excludeItem";

/// The exact command: `tmutil addexclusion <data_dir>`. One path, the data
/// dir itself; never `-p` (that is a fixed-path exclusion and needs root).
pub(crate) fn command(data_dir: &Path) -> (&'static str, [PathBuf; 2]) {
    (TMUTIL, [PathBuf::from("addexclusion"), data_dir.to_path_buf()])
}

/// Exclude exactly `data_dir` from Time Machine. Runs one short `tmutil`
/// process with no shell; its output is not read or logged.
#[cfg(target_os = "macos")]
pub(crate) fn exclude(data_dir: &Path) -> std::io::Result<()> {
    if !data_dir.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "the data folder does not exist"));
    }
    let (program, args) = command(data_dir);
    let status = std::process::Command::new(program)
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("tmutil addexclusion ended with {status}")))
    }
}

/// Not macOS: there is no Time Machine, so nothing runs and nothing is written.
#[cfg(not(target_os = "macos"))]
pub(crate) fn exclude(_data_dir: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_names_exactly_the_data_dir() {
        let dir = Path::new("/var/app data/box dir");
        let (program, args) = command(dir);
        assert_eq!(program, "/usr/bin/tmutil");
        assert_eq!(args, [PathBuf::from("addexclusion"), dir.to_path_buf()]);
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

    #[cfg(target_os = "macos")]
    #[test]
    fn the_exclusion_lands_on_exactly_the_data_dir() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("box dir");
        let sibling = root.path().join("other");
        std::fs::create_dir_all(data.join("inner")).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        std::fs::write(data.join("konsensus.toml"), b"x").unwrap();
        exclude(&data).unwrap();
        assert!(excluded(&data), "the data dir carries the exclusion");
        for other in [root.path().to_path_buf(), sibling, data.join("inner"), data.join("konsensus.toml")] {
            assert!(!excluded(&other), "{} must not be touched", other.display());
        }
        // Idempotent at every start.
        exclude(&data).unwrap();
        assert!(excluded(&data));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_data_dir_is_an_error_and_touches_nothing() {
        let root = tempfile::tempdir().unwrap();
        assert!(exclude(&root.path().join("absent")).is_err());
        assert!(!excluded(root.path()));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn elsewhere_nothing_runs() {
        assert!(exclude(Path::new("/definitely/absent/box")).is_ok());
    }

    /// Box start excludes the node's data dir (the one it creates and hands to
    /// the node), right after creating it and before the node writes there.
    #[test]
    fn box_start_excludes_the_node_data_dir() {
        let app = include_str!("app.rs");
        let start = app.find("async fn run_local_node(").expect("run_local_node");
        let body = &app[start..start + app[start..].find("\n}\n").unwrap()];
        let create = body.find("std::fs::create_dir_all(data_dir);").expect("creates the data dir");
        let exclude = body.find("backup_exclusion::exclude(data_dir)").expect("excludes the data dir");
        let init = body.find("init_node(").expect("init_node");
        let spawn = body.find("spawn_node(").expect("spawn_node");
        assert!(create < exclude && exclude < init && exclude < spawn);
    }
}

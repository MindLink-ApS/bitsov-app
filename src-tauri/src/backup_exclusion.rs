//! Keep the box's live stores out of Time Machine on macOS.
//!
//! A backup of the live channel state is a stale copy. Restored over a running
//! box, or onto a new computer, it can broadcast an old channel state and lose
//! the channel's money. So after every start of the box, and again once it answers,
//! its live stores, and only they, are excluded with `tmutil addexclusion` (a sticky exclusion: the
//! `com.apple.metadata:com_apple_backup_excludeItem` attribute on each item).
//!
//! The rest of the data folder stays in Time Machine. In particular
//! `backups/` (the encrypted channel backup, `scb-latest.aes` and its
//! rotations) is keyed from the phrase and made to be restored even when
//! stale, so it must be backed up. Elsewhere this does nothing.
//!
//! Which stores are live is read from the config the box starts with (`live_stores`), and
//! the app says it is protected only once Time Machine reports every one excluded, and only
//! while every live file that exists is one of those (`Watch::holds`). SQLite makes its side
//! files when it needs them, and a file made later under the same name is a new file without
//! the attribute; a fixed-path exclusion (`addexclusion -p`) would cover a name before it
//! exists, but needs root and Full Disk Access, so the app looks again instead.
//!
//! This crate forbids `unsafe`, so the attribute is set by Apple's own tool,
//! not by a direct `setxattr` call.

use std::path::{Path, PathBuf};

/// Apple's Time Machine tool, by absolute path: never looked up on PATH.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const TMUTIL: &str = "/usr/bin/tmutil";

/// The attribute `tmutil addexclusion` writes, which Time Machine reads (the
/// tests read it back).
#[cfg(all(test, target_os = "macos"))]
pub(crate) const XATTR: &str = "com.apple.metadata:com_apple_backup_excludeItem";

/// The live stores of the box a config starts, read from that config the way the node
/// reads it (node, pinned tag and main alike):
/// - LDK's store, `<folder of [identity] mnemonic_file>/ldk` (node `node.rs`, `main.rs`):
///   `ldk_node_data.sqlite` holds the channel monitors and the on-chain wallet, beside the
///   watchtower outbox. The app's own setup puts the identity file under `identity/`, so its
///   store is `<data_dir>/identity/ldk`; `konsensus init --dir` puts it in the data dir, so
///   its store is `<data_dir>/ldk`. Only with `[lightning] backend = "ldk"`.
/// - The node database, `[storage] path` for SQLite (default `konsensus.db`, relative),
///   with SQLite's live side files.
///
/// Never `[backup] scb_dir`: the encrypted channel backup is made to be restored even when
/// stale, so it stays in Time Machine.
///
/// Relative paths follow the node's own rule: `[backup] scb_dir` is anchored at the config's
/// real folder (the node's `anchor_relative_backup_dir`); the identity file and the database
/// are opened as given, so from the node's working directory (`workdir`, the one this app
/// starts it in). A relative identity or database path with no known working directory is an
/// error, so the run says `failed`, never `excluded`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct LiveStores {
    /// Stores the box has once it runs: each is excluded, or the box is not protected.
    pub required: Vec<PathBuf>,
    /// SQLite's side files: excluded when present, never waited for.
    pub optional: Vec<PathBuf>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
/// Its errors go to the app log only (`protect`); a person sees `Protection`, never these words.
pub(crate) fn live_stores(config: &Path, workdir: Option<&Path>) -> Result<LiveStores, String> {
    let text = std::fs::read_to_string(config).map_err(|_| "cannot read the box config")?;
    let value: toml::Value = toml::from_str(&text).map_err(|_| "cannot parse the box config")?;
    let from_workdir = |p: &str| -> Result<PathBuf, String> {
        let p = Path::new(p);
        if p.is_absolute() {
            return Ok(p.to_path_buf());
        }
        match workdir {
            Some(dir) if dir.is_absolute() => Ok(dir.join(p)),
            _ => Err("the box's working folder is not known".into()),
        }
    };
    let from_config_dir = |p: &str| -> Result<PathBuf, String> {
        let p = Path::new(p);
        if p.is_absolute() {
            return Ok(p.to_path_buf());
        }
        let real = std::fs::canonicalize(config).map_err(|_| "cannot resolve the box config")?;
        Ok(real.parent().ok_or("the box config has no folder")?.join(p))
    };
    let get = |table: &str, key: &str| value.get(table).and_then(|t| t.get(key)).and_then(|v| v.as_str());
    let mut stores = LiveStores { required: Vec::new(), optional: Vec::new() };
    if get("lightning", "backend") == Some("ldk") {
        let identity = from_workdir(get("identity", "mnemonic_file").ok_or("the box config names no identity file")?)?;
        let home = identity.parent().filter(|p| !p.as_os_str().is_empty()).ok_or("the identity file has no folder")?;
        stores.required.push(home.join("ldk"));
    }
    if get("storage", "backend").is_none_or(|b| b == "sqlite") {
        let db = from_workdir(get("storage", "path").unwrap_or("konsensus.db"))?;
        for side in ["-wal", "-shm"] {
            let mut name = db.as_os_str().to_owned();
            name.push(side);
            stores.optional.push(PathBuf::from(name));
        }
        stores.required.push(db);
    }
    if let Some(scb) = get("backup", "scb_dir").map(from_config_dir).transpose()? {
        // A config that put a live store inside the channel backup, or the backup inside a
        // live store, cannot keep the one in and the other out: never say it is protected.
        if stores.required.iter().any(|p| p.starts_with(&scb) || scb.starts_with(p)) {
            return Err("the channel backup and a live store share a folder".into());
        }
    }
    Ok(stores)
}

/// What one exclusion run found, and which files it covered.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Found {
    pub protection: Protection,
    pub watch: Watch,
}

/// Every live path of the box, and the files (device and inode) the run excluded and Time
/// Machine confirmed. The attribute sits on the file, not on its name.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Watch {
    paths: Vec<PathBuf>,
    covered: Vec<(u64, u64)>,
}

impl Watch {
    /// Every live file that exists now is one the run excluded: none appeared since (a SQLite
    /// side file made after the run, or remade under its old name). Only a stat per path.
    #[cfg(target_os = "macos")]
    pub(crate) fn holds(&self) -> bool {
        use std::os::unix::fs::MetadataExt;
        self.paths.iter().all(|path| match std::fs::symlink_metadata(path) {
            Ok(m) => self.covered.contains(&(m.dev(), m.ino())),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        })
    }
    /// Not macOS: nothing was excluded, so nothing holds.
    #[cfg(not(target_os = "macos"))]
    pub(crate) fn holds(&self) -> bool {
        false
    }
}

impl Found {
    /// What the recovery page may say now: `excluded` only while the run's files are still the
    /// live ones; a live file that appeared since is not left out yet.
    pub(crate) fn shown(&self) -> &'static str {
        if self.protection == Protection::Excluded && !self.watch.holds() {
            Protection::NotYet.wire()
        } else {
            self.protection.wire()
        }
    }
    /// A later look is due: not yet protected and 30 s passed, or a live file appeared since and
    /// 5 s passed. Either way `tmutil` runs at most that often, however often the status is read.
    pub(crate) fn due(&self, since: std::time::Duration) -> bool {
        if self.protection == Protection::Excluded {
            since >= std::time::Duration::from_secs(5) && !self.watch.holds()
        } else {
            since >= std::time::Duration::from_secs(30)
        }
    }
}

/// Whether a status read runs the exclusion again now: only while this app's own box process
/// runs, ready or not (a restore or repair whose health check failed may leave it running, and
/// its live files still appear), and only when the last run is due (`Found::due`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn look_again(last: Option<&(Found, std::time::Instant)>, child_running: bool) -> bool {
    child_running && last.is_some_and(|(found, at)| found.due(at.elapsed()))
}

/// What the last exclusion run found. Only `Excluded` is protection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Protection {
    /// Every live store exists and Time Machine reports it excluded.
    Excluded,
    /// A live store does not exist yet: nothing to exclude, and nothing proven.
    NotYet,
    /// The config could not be read, or an exclusion was refused or not confirmed.
    Failed,
}

impl Protection {
    pub(crate) fn wire(self) -> &'static str {
        match self {
            Self::Excluded => "excluded",
            Self::NotYet => "not_yet",
            Self::Failed => "failed",
        }
    }
}

/// Exclude every live store of the box `config` starts that exists now, and say what that
/// proves. It creates nothing. Every store is tried; a refusal outranks a missing store.
/// Not macOS: there is no Time Machine, so there is nothing to say (`None`).
#[cfg(target_os = "macos")]
pub(crate) fn protect(config: &Path, workdir: Option<&Path>) -> Option<Found> {
    use std::os::unix::fs::MetadataExt;
    let stores = match live_stores(config, workdir) {
        Ok(stores) => stores,
        Err(error) => {
            eprintln!("[box] cannot name the live stores: {error}");
            return Some(Found { protection: Protection::Failed, watch: Watch::default() });
        }
    };
    let mut missing = false;
    let mut failed = false;
    let mut watch = Watch::default();
    let all = stores.required.iter().map(|p| (p, true)).chain(stores.optional.iter().map(|p| (p, false)));
    for (path, required) in all {
        watch.paths.push(path.clone());
        match path.try_exists() {
            Ok(true) => {}
            Ok(false) => {
                missing |= required;
                continue;
            }
            Err(_) => {
                failed = true;
                continue;
            }
        }
        match exclude_one(path).and_then(|()| confirm(path)).and_then(|()| std::fs::symlink_metadata(path)) {
            Ok(m) => watch.covered.push((m.dev(), m.ino())),
            Err(error) => {
                eprintln!("[box] could not exclude a live store from Time Machine: {error}");
                failed = true;
            }
        }
    }
    let protection = if failed { Protection::Failed } else if missing { Protection::NotYet } else { Protection::Excluded };
    Some(Found { protection, watch })
}

/// Not macOS: there is no Time Machine; nothing runs, and the app says nothing about it.
#[cfg(not(target_os = "macos"))]
pub(crate) fn protect(_config: &Path, _workdir: Option<&Path>) -> Option<Found> {
    None
}

#[cfg(target_os = "macos")]
fn tmutil(args: &[&std::ffi::OsStr]) -> std::io::Result<std::process::Output> {
    std::process::Command::new(TMUTIL)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
}

#[cfg(target_os = "macos")]
fn exclude_one(path: &Path) -> std::io::Result<()> {
    let (_, args) = command(path);
    let out = tmutil(&[args[0].as_os_str(), args[1].as_os_str()])?;
    if out.status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("tmutil addexclusion ended with {}", out.status)))
    }
}

/// Time Machine's own answer: `tmutil isexcluded` says `[Excluded]` for the item.
#[cfg(target_os = "macos")]
fn confirm(path: &Path) -> std::io::Result<()> {
    let out = tmutil(&[std::ffi::OsStr::new("isexcluded"), path.as_os_str()])?;
    if out.status.success() && String::from_utf8_lossy(&out.stdout).contains("[Excluded]") {
        Ok(())
    } else {
        Err(std::io::Error::other("Time Machine does not report the store excluded"))
    }
}

/// The exact command for one item: `tmutil addexclusion <path>`. Never `-p`
/// (that is a fixed-path exclusion and needs root).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn command(path: &Path) -> (&'static str, [PathBuf; 2]) {
    (TMUTIL, [PathBuf::from("addexclusion"), path.to_path_buf()])
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::local_owner;

    /// A box folder as the app's own setup lays it out: the config `local_owner` writes,
    /// read back by the same code that starts the node. Nothing else is assumed.
    fn setup_box() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("box dir");
        std::fs::create_dir_all(&data).unwrap();
        let config = data.join("konsensus.toml");
        local_owner::write_bootstrap_config_for_network(&config, "signet").unwrap();
        let data = std::fs::canonicalize(&data).unwrap();
        let config = data.join("konsensus.toml");
        (root, data, config)
    }

    /// What the node makes once its identity is committed (finalize or restore) and it runs:
    /// its LDK store beside the identity file, its database, and the channel backup.
    #[cfg(target_os = "macos")]
    fn node_runs(data: &Path) {
        std::fs::create_dir_all(data.join("identity/ldk/tower")).unwrap();
        std::fs::write(data.join("identity/ldk/ldk_node_data.sqlite"), b"x").unwrap();
        std::fs::create_dir_all(data.join("backups")).unwrap();
        std::fs::write(data.join("backups/scb-latest.aes"), b"x").unwrap();
        std::fs::write(data.join("backups/scb-20261221T120000Z.aes"), b"x").unwrap();
        std::fs::write(data.join("konsensus.db"), b"x").unwrap();
        std::fs::write(data.join("konsensus.db-wal"), b"x").unwrap();
    }

    #[test]
    fn the_command_names_exactly_one_live_path() {
        let dir = Path::new("/var/app data/box dir/identity/ldk");
        let (program, args) = command(dir);
        assert_eq!(program, "/usr/bin/tmutil");
        assert_eq!(args, [PathBuf::from("addexclusion"), dir.to_path_buf()]);
    }

    /// The setup writes its identity under `identity/`, so LDK's store is `identity/ldk`,
    /// not `<data_dir>/ldk`. The channel backup is never a live store.
    #[test]
    fn the_live_stores_follow_the_config_the_setup_writes() {
        let (_root, data, config) = setup_box();
        let stores = live_stores(&config, None).unwrap();
        assert_eq!(stores.required, [data.join("identity/ldk"), data.join("konsensus.db")]);
        assert_eq!(stores.optional, [data.join("konsensus.db-wal"), data.join("konsensus.db-shm")]);
        assert!(!stores.required.contains(&data.join("ldk")));
        assert!(stores.required.iter().chain(&stores.optional).all(|p| !p.starts_with(data.join("backups"))));
    }

    /// `konsensus init --dir` puts the identity file in the data dir itself: the store follows it.
    /// Relative paths are read the way the node reads them: the identity file and the database
    /// from the node's working directory, the channel backup from the config's own folder.
    #[test]
    fn an_init_layout_and_relative_paths_are_read_like_the_node_reads_them() {
        let root = tempfile::tempdir().unwrap();
        let root_path = std::fs::canonicalize(root.path()).unwrap();
        let config_dir = root_path.join("config dir");
        let workdir = root_path.join("work dir");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::create_dir_all(&workdir).unwrap();
        let config = config_dir.join("konsensus.toml");
        let identity = ["mnemonic", "txt"].join(".");
        std::fs::write(&config, format!(
            "[identity]\nmnemonic_file = {:?}\n[lightning]\nbackend = \"ldk\"\n[storage]\nbackend = \"sqlite\"\npath = \"konsensus.db\"\n[backup]\nscb_dir = \"backups\"\n",
            identity,
        )).unwrap();
        let stores = live_stores(&config, Some(&workdir)).unwrap();
        assert_eq!(stores.required, [workdir.join("ldk"), workdir.join("konsensus.db")]);
        assert!(stores.required.iter().all(|p| !p.starts_with(&config_dir)), "not the config folder");
        // A live store inside the channel backup is refused only where the node puts the
        // backup: the config's folder.
        std::fs::write(&config, "[identity]\nmnemonic_file = \"backups/id\"\n[lightning]\nbackend = \"ldk\"\n[backup]\nscb_dir = \"backups\"\n").unwrap();
        assert!(live_stores(&config, Some(&workdir)).is_ok(), "the identity is under the work dir, the backup under the config dir");
        assert!(live_stores(&config, Some(&config_dir)).is_err());
    }

    /// A relative identity or database path with no known working directory is never
    /// guessed: the run says `failed`, never `excluded`. Absolute paths need none.
    #[test]
    fn a_relative_path_without_a_known_working_directory_is_failed() {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("konsensus.toml");
        std::fs::write(&config, "[storage]\nbackend = \"sqlite\"\n").unwrap();
        assert!(live_stores(&config, None).is_err(), "the default database path is relative");
        assert!(live_stores(&config, Some(Path::new("relative/dir"))).is_err());
        std::fs::write(&config, "[identity]\nmnemonic_file = \"id.txt\"\n[lightning]\nbackend = \"ldk\"\n[storage]\nbackend = \"postgres\"\n").unwrap();
        assert!(live_stores(&config, None).is_err());
        #[cfg(target_os = "macos")]
        assert_eq!(protect(&config, None).unwrap().protection, Protection::Failed);
        let (_root, _data, setup) = setup_box();
        assert!(live_stores(&setup, None).is_ok(), "the app's own setup writes absolute paths");
    }

    /// A config that cannot be read, or that puts the channel backup and a live store in one
    /// folder, is never protection.
    #[test]
    fn a_config_that_cannot_be_trusted_is_never_protected() {
        let root = tempfile::tempdir().unwrap();
        assert!(live_stores(&root.path().join("absent.toml"), None).is_err());
        let config = root.path().join("konsensus.toml");
        std::fs::write(&config, "not = [toml").unwrap();
        assert!(live_stores(&config, None).is_err());
        std::fs::write(&config, "[identity]\nmnemonic_file = \"backups/id\"\n[lightning]\nbackend = \"ldk\"\n[backup]\nscb_dir = \"backups\"\n").unwrap();
        // Run from the config's own folder, the identity sits inside the channel backup.
        let here = std::fs::canonicalize(root.path()).unwrap();
        assert_eq!(live_stores(&config, Some(&here)), Err("the channel backup and a live store share a folder".to_string()));
        assert!(live_stores(&config, None).is_err());
        #[cfg(target_os = "macos")]
        assert_eq!(found(&config), Protection::Failed);
    }

    /// What a run proved, on macOS.
    #[cfg(target_os = "macos")]
    fn found(config: &Path) -> Protection {
        protect(config, None).expect("macOS has Time Machine").protection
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

    /// First setup: the bootstrap config exists, the identity and its store do not. Nothing
    /// is created, and nothing is said to be protected. After finalize the node made its
    /// stores: they are excluded, and the channel backup stays in.
    #[cfg(target_os = "macos")]
    #[test]
    fn bootstrap_is_not_yet_and_the_running_box_is_excluded_with_its_backup_kept() {
        let (root, data, config) = setup_box();
        assert_eq!(found(&config), Protection::NotYet);
        assert_eq!(std::fs::read_dir(&data).unwrap().count(), 1, "the exclusion created something");
        assert!(!data.join("identity").exists());
        node_runs(&data);
        assert_eq!(found(&config), Protection::Excluded);
        for live in ["identity/ldk", "konsensus.db", "konsensus.db-wal"] {
            assert!(excluded(&data.join(live)), "{live} must be excluded");
        }
        // The encrypted channel backup is made to be restored even when stale: it stays in.
        for kept in ["backups", "backups/scb-latest.aes", "backups/scb-20261221T120000Z.aes"] {
            assert!(!excluded(&data.join(kept)), "{kept} must stay in Time Machine");
        }
        for kept in ["", "identity", "konsensus.toml"] {
            assert!(!excluded(&data.join(kept)), "{kept:?} must not be touched");
        }
        assert!(!excluded(root.path()));
        // Again at every later start: still excluded, nothing more.
        assert_eq!(found(&config), Protection::Excluded);
    }

    /// A restore writes the identity, then the node makes its store: until it exists the box
    /// is not yet protected; the run after it exists is.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_restore_is_not_protected_until_its_store_exists() {
        let (_root, data, config) = setup_box();
        std::fs::create_dir_all(data.join("identity")).unwrap();
        std::fs::write(data.join("konsensus.db"), b"x").unwrap();
        assert_eq!(found(&config), Protection::NotYet, "a missing LDK store is not a success");
        assert!(!data.join("identity/ldk").exists());
        node_runs(&data);
        assert_eq!(found(&config), Protection::Excluded);
        assert!(excluded(&data.join("identity/ldk")));
    }

    /// A box from before this change: its store has been running for months under
    /// `identity/ldk`, which the old code never reached. The next start excludes it.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_existing_box_from_before_is_excluded_at_its_next_start() {
        let (_root, data, config) = setup_box();
        node_runs(&data);
        assert!(!excluded(&data.join("identity/ldk")));
        assert_eq!(found(&config), Protection::Excluded);
        assert!(excluded(&data.join("identity/ldk")) && excluded(&data.join("konsensus.db")));
        assert!(!excluded(&data.join("backups/scb-latest.aes")));
    }

    /// Windows and Linux have no Time Machine: nothing runs and nothing is said, not even
    /// "left out" (the recovery page shows the line only when the host gives a state).
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn elsewhere_nothing_runs_and_nothing_is_said() {
        let (_root, _data, config) = setup_box();
        assert_eq!(protect(&config, None), None);
        assert_eq!(protect(Path::new("/definitely/absent/box/konsensus.toml"), None), None);
    }

    /// SQLite makes `-wal` and `-shm` when it needs them, and a side file removed and made
    /// again is a new file without the attribute. Until a run has excluded it, the page never
    /// says "left out": the state shown is "not yet", and a status read looks again at once.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_live_file_that_appears_after_the_run_is_not_said_left_out_until_it_is_excluded() {
        let (_root, data, config) = setup_box();
        node_runs(&data);
        let first = protect(&config, None).unwrap();
        assert_eq!(first.protection, Protection::Excluded);
        assert!(first.watch.holds());
        assert_eq!(first.shown(), "excluded");
        assert!(!first.due(std::time::Duration::from_secs(3600)), "nothing new: no look needed");

        let shm = data.join("konsensus.db-shm");
        std::fs::write(&shm, b"x").unwrap();
        assert!(!excluded(&shm));
        assert!(!first.watch.holds());
        assert_eq!(first.shown(), "not_yet");
        assert!(!first.due(std::time::Duration::from_secs(4)), "tmutil runs at most every 5 s");
        assert!(first.due(std::time::Duration::from_secs(5)), "a new live file is looked at within 5 s");
        let again = protect(&config, None).unwrap();
        assert!(excluded(&shm) && again.watch.holds());
        assert_eq!(again.shown(), "excluded");

        // The write-ahead log removed at a checkpoint and made again: a new file, same name.
        let wal = data.join("konsensus.db-wal");
        std::fs::remove_file(&wal).unwrap();
        std::fs::write(&wal, b"y").unwrap();
        assert!(!excluded(&wal));
        assert_eq!(again.shown(), "not_yet");
        let third = protect(&config, None).unwrap();
        assert!(excluded(&wal));
        assert_eq!(third.shown(), "excluded");
        // A side file that goes away leaves nothing unprotected.
        std::fs::remove_file(&shm).unwrap();
        assert_eq!(third.shown(), "excluded");
    }

    /// The look again follows this app's own running process, not `ready`: live files that appear
    /// after the spawn, before sign-in or after a failed health check, are excluded while the process
    /// runs; once it is gone, nothing runs.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_look_again_follows_the_running_process_not_sign_in() {
        use std::time::{Duration, Instant};
        let ago = |s: u64| Instant::now().checked_sub(Duration::from_secs(s)).unwrap();
        let (_root, data, config) = setup_box();
        // Spawned, not yet ready: the store is missing (a restore whose health check then fails).
        let spawned = protect(&config, None).unwrap();
        assert_eq!(spawned.protection, Protection::NotYet);
        assert!(look_again(Some(&(spawned.clone(), ago(31))), true), "the process runs: look again");
        assert!(!look_again(Some(&(spawned.clone(), ago(10))), true), "at most every 30 s");
        assert!(!look_again(Some(&(spawned, ago(31))), false), "the process is gone: no tmutil");
        // The node made its stores while not ready: the next look excludes them.
        node_runs(&data);
        let first = protect(&config, None).unwrap();
        assert_eq!(first.shown(), "excluded");
        // A side file made later, still not ready.
        let shm = data.join("konsensus.db-shm");
        std::fs::write(&shm, b"x").unwrap();
        assert_eq!(first.shown(), "not_yet");
        assert!(look_again(Some(&(first.clone(), ago(6))), true));
        assert!(!look_again(Some(&(first.clone(), ago(6))), false));
        assert!(!look_again(None, true), "nothing was ever run: nothing to look at again");
        let again = protect(&config, None).unwrap();
        assert!(excluded(&shm));
        assert_eq!(again.shown(), "excluded");
        assert!(!look_again(Some(&(again, ago(3600))), true), "nothing new: no tmutil");
    }

    /// A run that is not protection waits 30 s between looks; a failed config shows failed.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_box_not_yet_protected_is_looked_at_again_every_30_seconds() {
        let (_root, _data, config) = setup_box();
        let bootstrap = protect(&config, None).unwrap();
        assert_eq!(bootstrap.shown(), "not_yet");
        assert!(!bootstrap.due(std::time::Duration::from_secs(29)));
        assert!(bootstrap.due(std::time::Duration::from_secs(30)));
    }

    /// Every start goes through `spawn_node` and every wait for the box through
    /// `wait_for_health_for`: first setup, finalize and restore (`restart_and_verify_with`),
    /// repair, restart and an ordinary launch. Each excludes, and a status read tries again
    /// while the box runs and is not yet protected.
    #[test]
    fn every_start_and_every_ready_box_runs_the_exclusion() {
        let app = include_str!("app.rs");
        let body = |name: &str| {
            let start = app.find(name).unwrap_or_else(|| panic!("{name}"));
            &app[start..start + app[start..].find("\n}\n").unwrap()]
        };
        let spawn = body("fn spawn_node(");
        let spawned = spawn.find("spawn_child(").expect("spawns the child");
        assert!(spawn[spawned..].contains("protect_live_stores("), "spawn_node excludes after the child starts");
        // One loop answers for every wait: an ordinary start and the longer one of a setup.
        assert!(body("async fn wait_for_health(state: &NodeState)").contains("wait_for_health_for("));
        assert!(body("async fn wait_for_setup_box(state: &NodeState").contains("wait_for_health_for("));
        let health = body("async fn wait_for_health_for(state: &NodeState");
        let ok = health.find("return Ok(());").expect("health ok");
        assert!(health[..ok].contains("protect_current_config("), "the ready box is excluded again");
        assert!(body("fn protect_current_config(").contains("protect_live_stores("));
        assert!(body("async fn node_status(").contains("protect_live_stores_again("));
        // The status says what holds now, and a new live file makes the next status read look again.
        assert!(app.contains(".map(|(found, _)| found.shown())"));
        let again = body("fn protect_live_stores_again(");
        assert!(again.contains("backup_exclusion::look_again(") && again.contains("state.child_running()"));
        assert!(!again.contains("ready"), "the look again follows the running process, not sign-in");
        let owner = include_str!("local_owner.rs");
        let restart = &owner[owner.find("pub(crate) async fn restart_and_verify_with(").unwrap()..];
        assert!(restart.find("spawn_node(").unwrap() < restart.find("wait_for_setup_box(").unwrap());
    }
}

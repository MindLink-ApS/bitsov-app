use super::*;

#[test]
fn the_times_are_five_thirty_and_a_hundred_and_twenty_seconds() {
    assert_eq!(TRY_AFTER.map(|t| t.as_secs()), [5, 30, 120]);
    assert_eq!((RAN_WELL.as_secs(), QUIET.as_secs()), (600, 10));
}

#[test]
fn a_sleep_is_a_clock_that_moved_on_without_time_awake() {
    let s = Duration::from_secs;
    assert!(!slept(s(1), s(1)), "an ordinary second");
    assert!(!slept(s(40), s(40)), "a busy computer is not asleep");
    assert!(!slept(s(0), s(1)), "a clock set back");
    assert!(slept(s(3600), s(1)));
}

#[cfg(unix)]
fn exit(code: i32) -> std::process::ExitStatus { std::os::unix::process::ExitStatusExt::from_raw(code << 8) }

/// Each as v0.3.0-rc25 prints it before an orderly exit 1.
#[cfg(unix)]
#[test]
fn every_refusal_of_the_box_is_named_and_never_a_crash() {
    let refusals: &[(End, &[&str])] = &[
        (End::Newer, &["Error: state_generation_newer: data generation 9, binary supports 3"]),
        (End::Newer, &["Error: failed to build node", "", "Caused by:", "    0: failed to open SQLite at /x/konsensus.db",
            "    1: migration error: migration 99 was previously applied but is missing in the resolved migrations"]),
        // The pairing store has a version of its own: newer while the data generation is the same.
        (End::Newer, &["Error: failed to open pairing state: pairing store error: pairing store at /x/pairing/clients.json was written by a newer node (version 10 > 9). Repair: upgrade the node, or remove the file to re-pair from scratch."]),
        // It is parsed before its version is read, and parts of it refuse what they do not know.
        (End::Newer, &["Error: failed to open pairing state: pairing store error: pairing store at /x/pairing/clients.json is unreadable (unknown field `later`, expected one of `v`, `terms` at line 1 column 90). Refusing to treat it as empty, which would reopen the pairing ceremony. Repair: restore pairing/clients.json from backup, or delete it deliberately to re-pair from scratch."]),
        (End::Data, &["Error: failed to open pairing state: pairing store error: pairing store at /x/pairing/clients.json is unreadable (EOF while parsing a value at line 1 column 0). Refusing to treat it as empty, which would reopen the pairing ceremony."]),
        (End::Busy, &["Error: state_generation_busy: Resource temporarily unavailable (os error 35)"]),
        (End::Disk, &["Error: failed to build node", "", "Caused by:", "    0: failed to open SQLite at /x/konsensus.db",
            "    1: database error: error returned from database: (code: 13) database or disk is full"]),
        (End::Disk, &["Error: cannot durably persist INSTANCE", "", "Caused by:", "    No space left on device (os error 28)"]),
        (End::Password, &["Error: failed to build node", "", "Caused by:", "    0: failed to read mnemonic from /x/words (encrypted: true)",
            "    1: decryption failed — wrong password or corrupted file"]),
        (End::Data, &["Error: state_generation_invalid"]),
        (End::Data, &["Error: failed to prepare startup from /x/konsensus.toml", "", "Caused by:",
            "    refusing to start: the node is initialized (initialized_store_corrupt). Repair: restore konsensus.db"]),
        (End::Moved, &["Error: refusing state startup: this may be a restored copy.", "", "Caused by:", "    host_binding_mismatch: machine or filesystem changed"]),
        (End::Config, &["Error: failed to prepare startup from /x/konsensus.toml", "", "Caused by:", "    TOML parse error at line 3, column 1"]),
        (End::Data, &["Error: refusing state startup: this may be a restored copy.", "", "Caused by:", "    host_binding_unavailable: cannot obtain machine/filesystem identity"]),
        (End::Config, &["Error: mainnet_not_approved: approve it first"]),
        (End::Port, &["Error: failed to build node", "", "Caused by:",
            "    0: listening_address could not be resolved or bound: Address already in use (os error 48)"]),
        (End::Port, &["Error: failed to start transport listener", "", "Caused by:", "    Address already in use (os error 48)"]),
        (End::Busy, &["Error: state_generation_busy: Address already in use (os error 48)"]),
        (End::Closed, &["Error: something this app has not heard before"]),
    ];
    for (end, lines) in refusals {
        let mut words = LastWords::default();
        for line in *lines { words.hear(line); }
        assert_eq!(end_of(&Ok(exit(1)), &words), *end, "{lines:?}");
    }
}

#[test]
fn a_key_missing_from_the_keychain_has_its_own_reason_and_no_press_where_none_can_help() {
    assert_eq!(never_started(owner_password::MISSING), Some(End::KeyMissing));
    assert_eq!(never_started("node start failed"), None);
    // Whatever number the system gives: a cancel, a closed lid and a key gone for good look alike.
    for status in [-2, -6, -7, -128, -25293] {
        assert_eq!(never_started(&format!("Keychain access was cancelled or unavailable ({status}).")), Some(End::NotOpened));
    }
    assert!(End::NotOpened.may_press());
    // The words matched here are the words said there.
    assert!(include_str!("home_keychain.rs").contains(&format!("\"{NOT_OPENED}{{status}}).\"")));
    for end in [End::Busy, End::Moved, End::KeyMissing, End::Password, End::Data, End::Config, End::Newer, End::Updated] {
        assert!(!end.may_press(), "{end:?}");
    }
}

#[cfg(unix)]
#[test]
fn only_a_fault_a_kill_or_a_panic_is_a_crash() {
    let by = |signal: i32| -> std::process::ExitStatus { std::os::unix::process::ExitStatusExt::from_raw(signal) };
    let quiet = LastWords::default();
    for signal in [libc::SIGSEGV, libc::SIGBUS, libc::SIGABRT, libc::SIGKILL, libc::SIGILL] {
        assert_eq!(end_of(&Ok(by(signal)), &quiet), End::Crashed, "{signal}");
    }
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP, libc::SIGQUIT] {
        assert_eq!(end_of(&Ok(by(signal)), &quiet), End::Closed, "somebody asked it to stop: {signal}");
    }
    assert_eq!(end_of(&Ok(exit(101)), &quiet), End::Crashed);
    // Its own words win: a panic over a full disk is not tried again.
    let mut full = LastWords::default();
    full.hear("thread 'main' panicked at src/x.rs:1:1:");
    full.hear("write failed: No space left on device (os error 28)");
    assert_eq!(end_of(&Ok(exit(101)), &full), End::Disk);
    // A port it could not take ends in order, as does a stop; other codes say nothing we know.
    for code in [0, 1, 2, 75] { assert_eq!(end_of(&Ok(exit(code)), &quiet), End::Closed, "{code}"); }
    // A word in an ordinary log line is not its last word.
    let mut log = LastWords::default();
    log.hear("WARN state_generation_newer mentioned while running");
    assert_eq!(end_of(&Ok(by(libc::SIGKILL)), &log), End::Crashed);
}

/// The new box may end at any moment, also just before the restart of the old one is closed.
#[cfg(unix)]
#[test]
fn closing_a_restart_never_hides_the_end_of_the_box_it_started() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    // Names an encrypted identity, as a finished setup does. The file itself is never made.
    std::fs::write(&config, format!("[identity]\nmnemonic_file = {:?}\n", dir.path().join("identity.enc"))).unwrap();
    for (end, shown) in [(End::Crashed, Shown::Starting), (End::Disk, Shown::Disk)] {
        let state = NodeState::for_api("http://127.0.0.1:1/api/v1");
        *state.config.lock().unwrap() = Some(config.clone());
        let ended_box = || {
            let child = state.spawn_child(std::process::Command::new("/bin/sh").args(["-c", "exit 0"])).unwrap();
            child.wait().unwrap();
            child
        };
        let old = ended_box();
        state.record_node_exit(&old, false, false, End::Crashed);
        assert!(state.box_keeper.restarts(&old));
        state.box_keeper.book.lock().unwrap().starting = true;
        let new = ended_box();
        assert!(state.box_keeper.restarts(&old), "until the new one is signed in to");
        state.record_node_exit(&new, false, false, end);
        state.box_keeper.came_back(&old);
        state.box_keeper.give_up(&state, &old);
        assert_eq!(state.box_keeper.shown(), Some(shown));
        assert_eq!(state.box_keeper.restarts(&new), end == End::Crashed, "its next try is still to come");
    }
}

// The box's restart against a stand-in process and a loopback stand-in for its API. Included
// under `control_act_tests` for its node, payments and calls. Never a real box, key or payment.
use box_restart::{press, Shown};

/// `plan`, one word per start: `kill` ends at once; `up` runs until told `die`, then is killed;
/// `words` says the file `words` and exits 1; `term` ends as if asked to; `port` exits in order;
/// `bind` says it could not take its port (and makes the address answer if `other` exists).
/// `mute` runs and never answers.
const STAND_IN: &str = r#"#!/bin/sh
cd "$(dirname "$0")" || exit 9
[ -f old-runs ] && touch two
n=$(( $(cat runs 2>/dev/null || echo 0) + 1 )); echo $n > runs
case "$(sed -n "${n}p" plan)" in
  kill) kill -KILL $$ ;;
  words) cat words >&2; exit 1 ;;
  term) kill -TERM $$ ;;
  port) exit 0 ;;
  bind) sleep 0.3; [ -f other ] && touch up
    printf 'Error: failed to build node\n\nCaused by:\n    0: listening_address could not be resolved or bound: Address already in use (os error 48)\n' >&2; exit 1 ;;
  mute) while :; do sleep 0.02; done ;;
  *) touch up; while [ ! -f die ]; do sleep 0.02; done; rm -f up die; kill -KILL $$ ;;
esac
"#;

struct Boxed { app: tauri::App<tauri::test::MockRuntime>, seen: Seen, dir: PathBuf, _dir: tempfile::TempDir }

impl Boxed {
    fn state(&self) -> State<'_, NodeState> { self.app.state::<NodeState>() }
    fn end(&self) -> Option<Shown> { self.state().status_snapshot().box_end }
    fn runs(&self) -> u32 { std::fs::read_to_string(self.dir.join("runs")).ok().and_then(|n| n.trim().parse().ok()).unwrap_or(0) }
    fn die(&self) { std::fs::write(self.dir.join("die"), "").unwrap(); }
    fn posts(&self, path: &str) -> usize {
        self.seen.lock().unwrap().iter().filter(|(m, t, ..)| m == "POST" && t.ends_with(path)).count()
    }
    async fn until(&self, what: &str, done: impl Fn(&NodeState) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(60);
        while !done(&self.state()) {
            assert!(Instant::now() < deadline, "{what}: {:?}, {} starts", self.end(), self.runs());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    async fn up(&self) { self.until("up", |_| self.dir.join("up").exists()).await; }
    async fn ready(&self, starts: u32) {
        self.until("ready", |s| self.runs() == starts && s.status_snapshot().ready && self.end().is_none()).await;
    }
    async fn ended(&self, end: Shown) { self.until("ended", |_| self.end() == Some(end)).await; }
    /// Long enough, at a test's pace, for every wait there is.
    async fn nothing_more(&self) { tokio::time::sleep(Duration::from_millis(2_000)).await; }
}

impl Drop for Boxed {
    fn drop(&mut self) { self.state().stop_for_quit(Duration::from_millis(200)); }
}

/// The app with its box as an ordinary launch leaves it: started here, not through startup.
async fn boxed(plan: &str, routes: Routes) -> Boxed {
    let b = before_start(plan, routes);
    *b.state().ready.lock().unwrap() = true;
    spawn_node(b.app.handle(), &b.dir.join("konsensus.toml")).unwrap();
    b
}

fn before_start(plan: &str, routes: Routes) -> Boxed {
    use std::os::unix::fs::PermissionsExt;
    let place = Arc::new(Mutex::new(PathBuf::new()));
    let up = place.clone();
    let Fake { state, seen, _dir } = fake(AuthMode::Local, Arc::new(move |m, p, b| match p {
        "/health" if up.lock().unwrap().join("up").exists() => (200, "{}".into()),
        "/health" | "/pair/request" => (404, "{}".into()),
        "/auth/local" => (200, r#"{"token":"tok.2"}"#.into()),
        // `identity` names another one (`none`: no identity at all). With `gate` there, the answer
        // waits for `go` once the question has come (`asked-who`).
        "/identity" => {
            let dir = up.lock().unwrap().clone();
            if dir.join("gate").exists() {
                std::fs::write(dir.join("asked-who"), "").unwrap();
                let since = Instant::now();
                while !dir.join("go").exists() && since.elapsed() < Duration::from_secs(20) { std::thread::sleep(Duration::from_millis(5)); }
            }
            match std::fs::read_to_string(dir.join("identity")).unwrap_or_else(|_| OWN.into()).as_str() {
                "none" => (404, "{}".into()),
                id => (200, serde_json::json!({"node_id": id}).to_string()),
            }
        }
        _ => routes(m, p, b),
    }));
    let dir = _dir.path().to_path_buf();
    *place.lock().unwrap() = dir.clone();
    let program = dir.join("stand-in");
    std::fs::write(&program, STAND_IN).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(dir.join("plan"), plan.replace(' ', "\n") + "\n").unwrap();
    // Names an encrypted identity, as a finished setup does. The file itself is never made.
    std::fs::write(dir.join("konsensus.toml"), format!("[identity]\nmnemonic_file = {:?}\n", dir.join("identity.enc"))).unwrap();
    *state.test_sidecar.lock().unwrap() = Some(program);
    *state.returning.lock().unwrap() = Some(true);
    state.owner.test_older_first_run.store(true, Ordering::SeqCst);
    let app = tauri::test::mock_builder().manage(state)
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    tokio::spawn(box_restart::keep_running(app.handle().clone()));
    Boxed { app, seen, dir, _dir }
}

#[tokio::test]
async fn a_box_that_crashes_once_is_back_and_was_only_said_to_start() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    b.die();
    b.until("seen", |s| !s.status_snapshot().ready).await;
    b.ended(Shown::Starting).await;
    assert_eq!(b.state().status_snapshot().error, None);
    b.ready(2).await;
    b.nothing_more().await;
    assert_eq!(b.runs(), 2);
}

#[tokio::test]
async fn three_crashes_end_in_a_box_that_runs_and_the_person_is_told_meanwhile() {
    let began = Instant::now();
    let b = boxed("kill kill kill up", happy()).await;
    b.ended(Shown::Again).await;
    b.ready(4).await;
    assert!(began.elapsed() >= Duration::from_millis(50 + 300 + 1200), "each try waited its time");
}

#[tokio::test]
async fn after_the_fourth_crash_only_a_press_starts_it_once_and_by_the_same_task() {
    let b = boxed("kill kill kill kill up", happy()).await;
    b.ended(Shown::Tries).await;
    b.nothing_more().await;
    assert_eq!(b.runs(), 4, "three tries and no more");
    let state = b.state();
    // Two windows, or a double press.
    assert!(press(&state).is_ok());
    assert!(press(&state).is_err());
    b.ready(5).await;
    assert!(press(&state).is_err(), "nothing to start");
    b.nothing_more().await;
    assert_eq!(b.runs(), 5);
}

#[tokio::test]
async fn a_second_start_is_refused_while_the_box_runs() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    let refused = spawn_node(b.app.handle(), &b.dir.join("konsensus.toml")).unwrap_err();
    assert!(refused.contains("already running"), "{refused}");
    assert_eq!(b.runs(), 1);
}

#[tokio::test]
async fn a_box_that_refuses_is_never_tried_again_and_says_why() {
    for (line, shown, again) in [
        ("Error: state_generation_newer: data generation 9, binary supports 3", Shown::Newer, false),
        ("Error: state_generation_busy: Resource temporarily unavailable (os error 35)", Shown::Busy, false),
        ("Error: state_generation_invalid", Shown::Data, false),
        ("Error: decryption failed — wrong password or corrupted file", Shown::Password, false),
        ("Error: failed to prepare startup from konsensus.toml", Shown::Config, false),
        ("Error: No space left on device (os error 28)", Shown::Disk, true),
        ("Error: anything else", Shown::Closed, true),
    ] {
        // It crashes, and the start after that refuses.
        let b = boxed("up words up", happy()).await;
        b.up().await;
        std::fs::write(b.dir.join("words"), format!("{line}\n")).unwrap();
        b.die();
        b.ended(shown).await;
        b.nothing_more().await;
        assert_eq!(b.runs(), 2, "{line}");
        assert!(!b.state().status_snapshot().ready);
        assert_eq!(press(&b.state()).is_ok(), again, "{line}");
    }
}

#[tokio::test]
async fn a_stop_somebody_asked_for_and_a_taken_port_are_no_crash() {
    for plan in ["term", "port"] {
        let b = boxed(plan, happy()).await;
        b.ended(Shown::Closed).await;
        b.nothing_more().await;
        assert_eq!(b.runs(), 1, "{plan}");
    }
}

#[tokio::test]
async fn never_while_quitting_repairing_setting_up_or_with_a_box_elsewhere() {
    type Set = fn(&NodeState);
    let cases: [(&str, Set); 7] = [
        ("quitting", |s| s.quitting.store(true, Ordering::SeqCst)),
        ("our own stop", |s| s.box_stop_expected.store(true, Ordering::SeqCst)),
        ("setup", |s| s.local_setup_running.store(true, Ordering::SeqCst)),
        ("repair", |s| *s.initialization_repair.lock().unwrap() = InitializationRepair::Repairing),
        ("restore", |s| std::mem::forget(box_restart::changing(s))),
        ("a box elsewhere", |s| s.remote_mode.store(true, Ordering::SeqCst)),
        ("no identity yet", |s| *s.config.lock().unwrap() = Some("/nowhere/konsensus.toml".into())),
    ];
    for (what, set) in cases {
        // Before the crash, and while the wait for the second try is on.
        for late in [false, true] {
            let b = boxed(if late { "kill kill up" } else { "up up" }, happy()).await;
            let starts = if late { 2 } else { 1 };
            if late {
                b.until("second try waits", |s| b.runs() == 2 && s.box_stopped()).await;
                set(&b.state());
            } else {
                b.up().await;
                set(&b.state());
                b.die();
                b.until("ended", |s| s.sidecar_terminated.load(Ordering::SeqCst)).await;
            }
            b.nothing_more().await;
            assert_eq!(b.runs(), starts, "{what}, late: {late}");
            assert!(press(&b.state()).is_err(), "{what}");
        }
    }
}

#[tokio::test]
async fn a_sleep_starts_the_wait_again_at_the_wake() {
    let b = boxed("kill kill up", happy()).await;
    b.until("second try waits", |s| b.runs() == 2 && s.box_stopped()).await;
    let state = b.state();
    let woke = Instant::now();
    state.box_keeper.pretend_sleep.store(true, Ordering::SeqCst);
    b.until("third start", |_| b.runs() == 3).await;
    // The 300 ms it was in when the sleep came, and all of it again.
    assert!(woke.elapsed() >= Duration::from_millis(550), "{:?}", woke.elapsed());
}

#[tokio::test]
async fn a_box_replaced_on_disk_waits_for_the_app_to_be_opened_again() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    std::fs::rename(b.dir.join("stand-in"), b.dir.join("old")).unwrap();
    b.die();
    b.ended(Shown::Updated).await;
    b.nothing_more().await;
    assert_eq!(b.runs(), 1);
    assert!(press(&b.state()).is_err());
}

#[tokio::test]
async fn somebody_else_at_the_boxs_address_is_never_joined() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    // The stand-in clears `up` as it ends; the address answers again before the first try.
    b.die();
    b.until("ended", |s| s.box_stopped()).await;
    std::fs::write(b.dir.join("up"), "").unwrap();
    b.ended(Shown::OtherBox).await;
    assert_eq!(b.runs(), 1);
}

#[tokio::test]
async fn a_payment_cut_off_by_the_crash_stays_unknown_and_nothing_is_sent_again() {
    let place = Arc::new(Mutex::new(PathBuf::new()));
    let dir = place.clone();
    let b = boxed("up up", Arc::new(move |m, p, body| {
        if p == "/messages/compose" {
            // The box dies with the payment in hand: no answer ever comes.
            std::fs::write(dir.lock().unwrap().join("die"), "").unwrap();
            std::thread::sleep(Duration::from_millis(100));
            panic!("the stand-in is gone, on purpose");
        }
        happy()(m, p, body)
    })).await;
    *place.lock().unwrap() = b.dir.clone();
    b.up().await;
    let state = b.state();
    spend_advance(&state, true).await.unwrap();
    assert_eq!(do_message_send(&state, A, false, "gm", 7000, None).await.unwrap_err().code, "spend_unknown");
    b.ready(2).await;
    b.nothing_more().await;
    assert_eq!(b.posts("/messages/compose"), 1, "the app sends nothing again");
    assert!(spend_journal(&state).unwrap().pending().unwrap().is_some());
    assert_eq!(do_message_send(&state, A, false, "gm", 7000, None).await.unwrap_err().code, "spend_unknown", "blocked until settled");
    assert_eq!(b.posts("/messages/compose"), 1);
}

#[tokio::test]
async fn a_payment_pressed_while_the_box_is_gone_reaches_nobody() {
    let b = boxed("up words", happy()).await;
    std::fs::write(b.dir.join("words"), "Error: state_generation_invalid\n").unwrap();
    b.up().await;
    let state = b.state();
    spend_advance(&state, true).await.unwrap();
    b.die();
    b.ended(Shown::Data).await;
    assert!(do_message_send(&state, A, false, "gm", 7000, None).await.is_err());
    assert_eq!(b.posts("/messages/compose"), 0);
    assert!(spend_journal(&state).unwrap().pending().unwrap().is_none(), "nothing is left to settle");
}

#[tokio::test]
async fn a_start_waits_for_a_payment_or_hang_up_still_being_settled() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    let state = b.state();
    let settling = state.money.lock().await;
    b.die();
    b.nothing_more().await;
    assert_eq!(b.runs(), 1);
    drop(settling);
    b.ready(2).await;
}

#[tokio::test]
async fn the_minutes_of_a_call_end_with_the_box_and_stay_ended_when_it_is_back() {
    let (routes, _) = minutes_routes("live", hold_json(8_000, 2_000, 60));
    let b = boxed("up up", routes).await;
    b.up().await;
    let state = b.state();
    spend_advance(&state, true).await.unwrap();
    state.call_consents.lock().unwrap().register(OWN.into(), A, CALL_ID, MINUTES, spend_stops(&state)).unwrap();
    state.call_consents.lock().unwrap().admit(OWN, A, CALL_ID);
    let phase = || state.call_consents.lock().unwrap().find(OWN, A, CALL_ID).unwrap().phase.clone();
    assert_eq!(phase(), ConsentPhase::Admitted);
    b.die();
    b.until("ended", |s| s.box_stopped()).await;
    assert_eq!(phase(), ConsentPhase::Ended);
    b.ready(2).await;
    assert!(do_call_block(&state, A, CALL_ID, 0).await.is_err());
    assert_eq!(b.posts("/messages/compose"), 0);
}

/// As a restore does: the box is stopped, and another is started in its place.
fn replaced_by_a_restore(b: &Boxed) {
    let state = b.state();
    let _changing = box_restart::changing(&state);
    state.stop_for_restart(Duration::from_millis(200));
    spawn_node(b.app.handle(), &b.dir.join("konsensus.toml")).unwrap();
}

impl Boxed {
    /// A box runs and nothing here is starting one: said at once, and it stays so.
    async fn left_alone(&self, runs: u32) {
        self.until("the other box", |s| self.runs() == runs && s.child_running()).await;
        for _ in 0..40 {
            assert_eq!(self.end(), None, "nothing is being started again");
            assert!(!self.state().box_keeper.restarting());
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(self.runs(), runs);
    }
}

#[tokio::test]
async fn a_restore_during_the_wait_ends_the_restart() {
    let b = boxed("kill kill up", happy()).await;
    b.until("second try waits", |s| b.runs() == 2 && s.box_stopped()).await;
    replaced_by_a_restore(&b);
    b.left_alone(3).await;
}

#[tokio::test]
async fn a_restore_just_before_the_start_ends_the_restart() {
    let b = boxed("up up", happy()).await;
    b.up().await;
    let state = b.state();
    let settling = state.money.lock().await;
    b.die();
    b.until("ended", |s| s.box_stopped()).await;
    // The wait (50 ms here) is over: the start stands at the money lock.
    tokio::time::sleep(Duration::from_millis(300)).await;
    replaced_by_a_restore(&b);
    drop(settling);
    b.left_alone(2).await;
}

#[tokio::test]
async fn a_restore_while_the_new_box_starts_ends_the_restart() {
    let b = boxed("up mute up", happy()).await;
    b.up().await;
    b.die();
    b.until("the new one is silent", |s| b.runs() == 2 && s.child_running()).await;
    replaced_by_a_restore(&b);
    b.left_alone(3).await;
}

#[tokio::test]
async fn a_change_that_starts_nothing_leaves_a_stopped_box_and_a_button() {
    let b = boxed("kill kill up", happy()).await;
    b.until("second try waits", |s| b.runs() == 2 && s.box_stopped()).await;
    let state = b.state();
    let changing = box_restart::changing(&state);
    b.ended(Shown::Closed).await;
    assert!(press(&state).is_err(), "not while it is being changed");
    drop(changing);
    b.nothing_more().await;
    assert_eq!((b.runs(), b.end()), (2, Some(Shown::Closed)));
    press(&state).unwrap();
    b.ready(3).await;
}

#[tokio::test]
async fn a_quit_or_a_stop_of_ours_while_the_new_box_starts_leaves_nothing_being_started() {
    for quit in [true, false] {
        let b = boxed("up mute", happy()).await;
        b.up().await;
        b.die();
        b.until("the new one is silent", |s| b.runs() == 2 && s.child_running()).await;
        assert!(b.state().box_keeper.restarting());
        if quit { b.state().stop_for_quit(Duration::from_millis(200)); } else { b.state().stop_for_restart(Duration::from_millis(200)); }
        assert!(!b.state().box_keeper.restarting());
        assert_eq!(b.end(), None);
        b.nothing_more().await;
        assert_eq!((b.runs(), b.end()), (2, None));
    }
}

#[tokio::test]
async fn ten_minutes_of_running_make_the_next_crash_a_first_one() {
    let b = boxed("kill kill kill up up", happy()).await;
    b.ready(4).await;
    // At a test's pace: six seconds.
    tokio::time::sleep(Duration::from_millis(6_100)).await;
    b.die();
    b.ready(5).await;
}

#[tokio::test]
async fn a_taken_port_is_named_and_another_bitsov_only_when_one_answers_at_the_address() {
    for (other, shown) in [(false, Shown::Port), (true, Shown::OtherBox)] {
        let b = boxed("bind up", happy()).await;
        if other { std::fs::write(b.dir.join("other"), "").unwrap(); }
        b.ended(shown).await;
        b.nothing_more().await;
        assert_eq!(b.runs(), 1, "never started again by itself: {shown:?}");
        // Once the other one is gone, a press starts it.
        let _ = std::fs::remove_file(b.dir.join("up"));
        assert!(press(&b.state()).is_ok(), "{shown:?}");
        b.ready(2).await;
    }
}

/// The box a restore has just started crashes before the restore is over. Nothing is started
/// beside the restore; once it is out, however it went, the box is started again.
#[tokio::test]
async fn a_box_that_crashes_while_a_restore_brings_it_up_is_started_again_after_it() {
    let b = boxed("up kill up", happy()).await;
    b.up().await;
    let state = b.state();
    {
        let _restore = box_restart::changing(&state);
        {
            // The restart inside a restore holds its own.
            let _restart = box_restart::changing(&state);
            state.stop_for_restart(Duration::from_millis(200));
            std::fs::remove_file(b.dir.join("up")).unwrap();
            spawn_node(b.app.handle(), &b.dir.join("konsensus.toml")).unwrap();
            b.until("the new one ended", |s| s.box_stopped()).await;
        }
        b.nothing_more().await;
        assert_eq!((b.runs(), b.end()), (2, None), "the restore's box while it lasts");
    }
    b.ready(3).await;
    b.nothing_more().await;
    assert_eq!(b.runs(), 3);
}

/// The same for a repair, through the repair's own start; and a box that said why it ended says so.
#[tokio::test]
async fn a_box_that_ends_while_a_repair_brings_it_up_is_not_left_down_in_silence() {
    for (plan, shown) in [("kill up", None), ("bind up", Some(Shown::Port))] {
        let b = before_start(plan, happy());
        let failed = start_after_repair(b.app.handle(), &b.state(), &b.dir.join("konsensus.toml")).await;
        assert!(failed.is_err(), "{plan}: the repair says it failed");
        if let Some(end) = shown {
            b.ended(end).await;
            press(&b.state()).unwrap();
        }
        b.ready(2).await;
        assert_eq!(b.state().status_snapshot().error, None, "{plan}");
    }
}

/// A setup is starting the box (it holds `changing`) when the box ends: nothing is said then.
/// Once the setup hands it over, the end is decided again, as for any box of this app's.
#[tokio::test]
async fn a_setup_hands_over_an_ended_box_with_its_reason() {
    let b = boxed("bind up", happy()).await;
    let state = b.state();
    *state.returning.lock().unwrap() = Some(false);
    {
        let _setup = box_restart::changing(&state);
        b.until("ended", |s| s.box_stopped()).await;
        assert_eq!(b.end(), None, "a setup's box, not the keeper's");
        state.owner.hand_over.store(true, Ordering::SeqCst);
    }
    assert_eq!(b.end(), Some(Shown::Port), "decided as the setup lets go");
    assert!(local_owner::hand_over(b.app.handle(), &state));
    assert_eq!(b.end(), Some(Shown::Port));
    assert_eq!(state.status_snapshot().returning, Some(true), "the ordinary start page, never new words");
    assert!(!local_owner::hand_over(b.app.handle(), &state), "once");
}

/// Still starting when the setup's wait is over: the ordinary start goes on and signs in.
#[tokio::test]
async fn a_setup_hands_over_a_box_still_starting_and_it_is_signed_in_when_it_answers() {
    let b = boxed("slow", happy()).await;
    let state = b.state();
    *state.ready.lock().unwrap() = false;
    *state.returning.lock().unwrap() = Some(false);
    state.owner.hand_over.store(true, Ordering::SeqCst);
    assert!(local_owner::hand_over(b.app.handle(), &state));
    assert_eq!(state.status_snapshot().returning, Some(true));
    b.ready(1).await;
    assert_eq!(state.status_snapshot().node_id.as_deref(), Some(OWN));
}

/// A first set-up whose box crashes, or is still starting after three minutes, goes over to the
/// ordinary start. That start lets in the identity of the ceremony and no other.
#[tokio::test]
async fn a_box_a_setup_hands_over_is_let_in_only_with_the_identity_of_the_ceremony() {
    for (plan, other) in [("kill up", true), ("kill up", false), ("mute", true), ("mute", false)] {
        let what = format!("{plan}, another identity: {other}");
        let b = before_start(plan, happy());
        let state = b.state();
        *state.config.lock().unwrap() = Some(b.dir.join("konsensus.toml"));
        if other { std::fs::write(b.dir.join("identity"), C).unwrap(); }
        // The three minutes pass at once; the box itself runs in real time.
        if plan == "mute" { tokio::time::pause(); }
        let setup = local_owner::restart_and_verify_with(b.app.handle(), &state, OWN, local_owner::Approvals::NoTouchId).await;
        if plan == "mute" { tokio::time::resume(); }
        assert!(setup.is_err(), "{what}");
        assert!(local_owner::hand_over(b.app.handle(), &state), "{what}: the box is set up");
        if plan == "mute" { std::fs::write(b.dir.join("up"), "").unwrap(); }
        if other {
            b.until(&what, |s| s.status_snapshot().error.as_deref() == Some(WRONG_BOX)).await;
            b.nothing_more().await;
            assert_eq!((state.token.lock().unwrap().clone(), state.status_snapshot().ready), (None, false), "{what}");
        } else {
            b.until(&what, |s| s.status_snapshot().ready).await;
            assert_eq!(state.status_snapshot().node_id.as_deref(), Some(OWN), "{what}");
        }
    }
}

/// Something that is not this app's child answers at the box's address (a stand-in here, in
/// the place of another BitSov). It is asked whether it is up and nothing else: no session,
/// no words, no phrase, no backup check, no device key.
#[tokio::test]
async fn a_box_that_is_not_this_apps_child_is_asked_only_whether_it_is_up() {
    let b = boxed("up", Arc::new(|_: &str, _: &str, _: &str| (200, r#"{"state":"bootstrap","can_restore":true}"#.into()))).await;
    b.up().await;
    let state = b.state();
    // The proof is the real one: the stand-in API is a thread of this test, not the child.
    state.test_unproven_answer_ok.store(false, Ordering::SeqCst);
    state.owner.active.store(true, Ordering::SeqCst);
    state.owner.no_touch_id.store(true, Ordering::SeqCst);
    *state.token.lock().unwrap() = Some("tok.stand-in".into());
    b.seen.lock().unwrap().clear();

    assert!(wait_for_health_for(&state, 3).await.is_err(), "its answer is not this box starting");
    finish_auth(&state, &b.dir).await;
    assert_eq!(state.status_snapshot().error.as_deref(), Some(NOT_OWN_BOX));
    assert!(!state.status_snapshot().ready);
    assert_eq!(local_owner::create(&state).await.err().as_deref(), Some(NOT_OWN_BOX));
    let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    assert_eq!(local_owner::restore(b.app.handle(), &state, phrase).await.err().as_deref(), Some(NOT_OWN_BOX));

    let asked: Vec<_> = b.seen.lock().unwrap().iter().map(|(m, t, ..)| format!("{m} {t}")).collect();
    assert!(!asked.is_empty());
    assert!(asked.iter().all(|r| r == "GET /api/v1/health"), "{asked:?}");
}

// ---- a box left behind by an app that crashed ------------------------------

/// Runs with no parent of ours. `polite` ends when asked; `paying` first settles what it has in
/// hand; `stubborn` does not end. `old-runs` is there exactly while it runs; `beats` grows meanwhile.
const LEFTOVER: &str = r#"#!/bin/bash
cd "$(dirname "$0")" || exit 9
case "$1" in
  polite) trap 'touch asked; rm -f old-runs; exit 0' TERM ;;
  paying) trap 'touch asked; sleep 0.15; touch settled; rm -f old-runs; exit 0' TERM ;;
  stubborn) trap 'touch asked' TERM ;;
esac
touch old-runs
while [ ! -f old-end ]; do sleep 0.02; echo >> beats; done
rm -f old-runs
"#;

struct Leftover { b: Boxed, pid: u32 }

impl Leftover {
    async fn new(kind: &str) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let b = before_start("up up", happy());
        let old = b.dir.join("old-box");
        std::fs::write(&old, LEFTOVER).unwrap();
        std::fs::set_permissions(&old, std::fs::Permissions::from_mode(0o700)).unwrap();
        // The shell that starts it ends at once, as the crashed app did.
        let out = std::process::Command::new("/bin/sh").args(["-c", "\"$0\" \"$1\" >/dev/null 2>&1 & echo $!"]).arg(&old).arg(kind).output().unwrap();
        let pid = String::from_utf8(out.stdout).unwrap().trim().parse().unwrap();
        b.until("leftover runs", |_| b.dir.join("old-runs").exists()).await;
        Self { b, pid }
    }
    fn config(&self) -> PathBuf { self.b.dir.join("konsensus.toml") }
    fn has(&self, name: &str) -> bool { self.b.dir.join(name).exists() }
    async fn launch(&self) { run_local_node(self.b.app.handle(), &self.b.state(), &self.b.dir, &self.config(), None).await; }
}

impl Drop for Leftover {
    fn drop(&mut self) { let _ = std::fs::write(self.b.dir.join("old-end"), ""); std::thread::sleep(Duration::from_millis(60)); }
}

#[tokio::test]
async fn a_leftover_of_ours_ends_when_asked_and_the_box_starts_after_it() {
    for kind in ["polite", "paying"] {
        let old = Leftover::new(kind).await;
        leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
        old.launch().await;
        assert!(old.has("asked") && !old.has("two"), "{kind}: never two boxes");
        assert_eq!(old.has("settled"), kind == "paying", "{kind}: what it had in hand was finished");
        assert!(old.b.state().status_snapshot().ready, "{kind}");
        assert_eq!((old.b.runs(), old.b.end()), (1, None), "{kind}");
        assert_eq!(leftover_box::test::noted(&old.config()), [old.b.state().child.lock().unwrap().as_ref().unwrap().id()], "{kind}");
    }
}

#[tokio::test]
async fn one_that_does_not_end_is_never_killed_and_no_box_is_started_beside_it() {
    let old = Leftover::new("stubborn").await;
    leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
    let began = Instant::now();
    old.launch().await;
    assert!(began.elapsed() >= Duration::from_millis(350), "as long as an ordinary quit may take");
    assert!(old.has("asked") && old.has("old-runs"), "asked, and left running");
    assert_eq!((old.b.runs(), old.b.end()), (0, Some(Shown::Busy)));
    assert!(press(&old.b.state()).is_err(), "no start in a circle");
    old.b.nothing_more().await;
    assert!(old.has("old-runs"));
    assert_eq!(old.b.runs(), 0);
}

#[tokio::test]
async fn a_process_not_proven_to_be_ours_is_never_touched() {
    type Change = fn(&mut u64, &mut PathBuf);
    let cases: [(&str, Change); 2] = [
        ("the pid is somebody else's now", |started, _| *started -= 1),
        ("another data folder", |_, data| *data = "/elsewhere".into()),
    ];
    for (what, change) in cases {
        let old = Leftover::new("polite").await;
        leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, change);
        old.launch().await;
        assert!(!old.has("asked") && old.has("old-runs"), "{what}");
        // Whether a box may run beside it is for the data lock to say, not for this app.
        assert_eq!(old.b.runs(), 1, "{what}");
    }
    // Nothing written down at all, and a note that cannot be read.
    for damaged in [false, true] {
        let old = Leftover::new("polite").await;
        if damaged {
            std::fs::create_dir_all(old.b.dir.join(PAIRING_STORE_DIR)).unwrap();
            std::fs::write(old.b.dir.join(PAIRING_STORE_DIR).join("box-start-1-1.json"), "{").unwrap();
        }
        old.launch().await;
        assert!(!old.has("asked") && old.has("old-runs"));
    }
}

/// The app crashed and the new one was put in its place, or the old one in the Trash, before it
/// was opened again. The box that was left is still known, ends when asked, and nobody is told to
/// restart the computer. Its note is not taken for one of a box that has ended.
#[tokio::test]
async fn a_leftover_whose_program_was_moved_or_deleted_is_still_known() {
    for deleted in [false, true] {
        let old = Leftover::new("polite").await;
        leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
        let program = old.b.dir.join("old-box");
        if deleted { std::fs::remove_file(&program).unwrap() } else {
            std::fs::rename(&program, old.b.dir.join("in-the-trash")).unwrap();
            std::fs::write(&program, "the new one").unwrap();
        }
        // macOS holds a program up for about a second, once, when another file stands in its place.
        // The app waits 35 s for a leftover; at a test's pace that second would be all of it.
        let beats = || std::fs::metadata(old.b.dir.join("beats")).map_or(0, |m| m.len());
        let before = beats();
        old.b.until("it goes on after the change", |_| beats() >= before + 3).await;
        // Another start notes itself meanwhile, and clears away what has ended.
        leftover_box::note(&old.config(), std::process::id());
        assert!(leftover_box::test::noted(&old.config()).contains(&old.pid), "deleted: {deleted}");
        old.launch().await;
        assert!(old.has("asked") && !old.has("old-runs") && !old.has("two"), "deleted: {deleted}");
        assert_eq!((old.b.runs(), old.b.end()), (1, None), "deleted: {deleted}");
    }
}

#[tokio::test]
async fn the_box_of_an_app_that_still_runs_is_no_leftover_and_its_note_stays() {
    let old = Leftover::new("polite").await;
    // Noted by this very process, which is alive.
    leftover_box::note(&old.config(), old.pid);
    old.launch().await;
    assert!(!old.has("asked") && old.has("old-runs"));
    // This start is noted beside the other one, so either is known if its app goes.
    assert!(leftover_box::test::noted(&old.config()).contains(&old.pid));
    assert_eq!(leftover_box::test::noted(&old.config()).len(), 2);
}

/// Two BitSov were open; the other one crashes after this one's box was refused. Its box is a
/// leftover from then on, so the press ends it and starts this one, instead of a circle.
#[tokio::test]
async fn a_press_ends_a_leftover_that_became_one_after_launch() {
    let old = Leftover::new("polite").await;
    std::fs::write(old.b.dir.join("plan"), "bind\nup\n").unwrap();
    // While its app lives it is no leftover, and is not asked.
    leftover_box::note(&old.config(), old.pid);
    old.launch().await;
    old.b.ended(Shown::Port).await;
    assert!(!old.has("asked"));
    leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
    press(&old.b.state()).unwrap();
    old.b.ready(2).await;
    assert!(old.has("asked") && !old.has("old-runs"));
}

/// The set-up's own new box is starting while a leftover is asked to end: only the leftover is
/// asked, the set-up's box goes on, and nothing else is started.
#[tokio::test]
async fn a_leftover_ends_while_a_setup_waits_and_the_setups_box_is_left_alone() {
    let old = Leftover::new("paying").await;
    let state = old.b.state();
    std::fs::write(old.b.dir.join("plan"), "mute\n").unwrap();
    let _setup = box_restart::changing(&state);
    spawn_node(old.b.app.handle(), &old.config()).unwrap();
    old.b.until("the setup's box", |s| old.b.runs() == 1 && s.child_running()).await;
    let own = state.child.lock().unwrap().clone().unwrap();
    leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
    let waiting = wait_for_setup_box(&state, true);
    let config = old.config();
    let ending = leftover_box::clear(&state, &config);
    let (waited, clear) = tokio::join!(tokio::time::timeout(Duration::from_millis(1_500), waiting), ending);
    assert!(clear && old.has("settled") && !old.has("old-runs"));
    assert!(waited.is_err(), "the setup still waits for its own box");
    assert!(state.child_running() && Arc::ptr_eq(state.child.lock().unwrap().as_ref().unwrap(), &own));
    assert_eq!((old.b.runs(), old.b.end()), (1, None));
}

/// A leftover of ours answers at the box's address with this very data folder. It is not this
/// app's child, so it is given nothing; it is still found by its note and asked to end.
#[tokio::test]
async fn a_leftover_that_answers_is_not_trusted_and_is_still_found() {
    let old = Leftover::new("polite").await;
    let state = old.b.state();
    state.test_unproven_answer_ok.store(false, Ordering::SeqCst);
    *state.config.lock().unwrap() = Some(old.config());
    std::fs::write(old.b.dir.join("up"), "").unwrap();
    assert!(health_ok(&state).await, "it answers");
    assert!(!own_answer(&state), "with no child of ours");
    finish_auth(&state, &old.b.dir).await;
    assert_eq!(state.status_snapshot().error.as_deref(), Some(NOT_OWN_BOX));
    assert!(old.b.seen.lock().unwrap().iter().all(|(_, t, ..)| t.ends_with("/health")));
    leftover_box::test::note_from_a_crashed_app(&old.config(), old.pid, |_, _| {});
    assert!(leftover_box::clear(&state, &old.config()).await);
    assert!(old.has("asked") && !old.has("old-runs"));
}

// ---- the box that comes back is the one that was here ----------------------

/// A data folder that was changed can keep the pairing and have another identity. On every way
/// back in, approvals that still stand pay nothing through such a box: a payment made at the very
/// moment it is asked who it is finds no session, and afterwards nothing stands.
#[tokio::test]
async fn a_box_with_another_identity_is_given_nothing_and_no_standing_approval_pays_through_it() {
    for way in ["restart", "repair", "attached"] {
        for identity in [C, "none"] {
            let what = format!("{way}, {identity}");
            let b = boxed("up up", happy()).await;
            b.up().await;
            let state = b.state();
            finish_auth(&state, &b.dir).await;
            assert!(state.status_snapshot().ready, "{what}");
            spend_advance(&state, true).await.unwrap();
            do_message_send(&state, A, false, "gm", 7000, None).await.unwrap_or_else(|e| panic!("{what}: {}", e.message));
            let paid = b.posts("/messages/compose");
            assert_eq!(paid, 1, "{what}: the approval stands");

            std::fs::write(b.dir.join("identity"), identity).unwrap();
            std::fs::write(b.dir.join("gate"), "").unwrap();
            let config = b.dir.join("konsensus.toml");
            let wrong = |s: &NodeState| s.status_snapshot().error.as_deref() == Some(WRONG_BOX);
            let back = async {
                match way {
                    "restart" => b.die(),
                    "repair" => {
                        state.stop_for_restart(Duration::from_millis(200));
                        std::fs::remove_file(b.dir.join("up")).unwrap();
                        let _ = start_after_repair(b.app.handle(), &state, &config).await;
                    }
                    _ => {
                        *state.external_node.lock().unwrap() = Some(b.dir.clone());
                        state.pairing_view.lock().unwrap().state = "failed";
                        let _ = pairing_retry_at(&state, &b.dir).await;
                    }
                }
                b.until(&what, wrong).await;
            };
            let pays = async {
                b.until(&what, |_| b.dir.join("asked-who").exists()).await;
                assert_eq!((state.token.lock().unwrap().clone(), state.status_snapshot().ready), (None, false), "{what}: nothing before the answer");
                let sent = do_message_send(&state, A, false, "now", 7000, None).await;
                std::fs::write(b.dir.join("go"), "").unwrap();
                sent
            };
            let ((), sent) = tokio::join!(back, pays);
            assert!(sent.is_err(), "{what}");
            assert!(do_message_send(&state, A, false, "after", 7000, None).await.is_err(), "{what}");
            assert_eq!(b.posts("/messages/compose"), paid, "{what}");
            assert_eq!((state.token.lock().unwrap().clone(), state.status_snapshot().ready), (None, false), "{what}");
            assert!(state.node_grant.lock().unwrap().is_none() && state.autopay.lock().unwrap().ceiling(now_ms()).is_none(), "{what}: no approval stands");
        }
    }
}

/// A restore names the identity it wrote. Whoever still answers with the last one is given
/// nothing; the restored box is, with no approval left from before.
#[tokio::test]
async fn after_a_restore_only_the_restored_identity_is_let_in() {
    let b = boxed("up", happy()).await;
    b.up().await;
    let state = b.state();
    finish_auth(&state, &b.dir).await;
    state.expect_box(C);
    assert_eq!(adopt_matching_identity(&state, C).await, Ok(false));
    assert_eq!((state.token.lock().unwrap().clone(), state.status_snapshot().ready), (None, false));
    std::fs::write(b.dir.join("identity"), C).unwrap();
    assert_eq!(adopt_matching_identity(&state, C).await, Ok(true));
    let now = state.status_snapshot();
    assert_eq!((now.ready, now.node_id.as_deref(), now.error), (true, Some(C), None));
}

// ---- nothing of ours goes to whoever took the box's place -------------------

/// This box's app with a paired session and spending open, and an API that answers in the
/// box's place without being its process. From here on the proof is the real one.
async fn paired_with_somebody_else_at_the_address() -> Boxed {
    let b = boxed("up", happy()).await;
    b.up().await;
    let state = b.state();
    spend_advance(&state, true).await.unwrap();
    pairing_ctx(&state, &b.dir).unwrap();
    *state.token.lock().unwrap() = Some("tok.ours".into());
    *state.auth.lock().unwrap() = AuthMode::Paired(PairedSession {
        client_id: "client".into(), scopes: vec!["read".into(), "spend".into()], token: "tok.ours".into(), expires_at: now_unix() + 3_600,
    });
    state.test_unproven_answer_ok.store(false, Ordering::SeqCst);
    b.seen.lock().unwrap().clear();
    drop(state);
    b
}

/// Every sender this app has to its box, one by one.
async fn try_every_sender(b: &Boxed) {
    let state = b.state();
    assert!(call_api(&state, reqwest::Method::GET, "/peers", None).await.is_err());
    assert!(read_file_blob(&state, FILE_ID).await.is_err());
    assert!(mint_token(&state).await.is_err());
    assert!(refresh_paired(&state).await.is_err());
    assert!(own_media_token(&state).await.is_none());
    let ctx = state.pairing.lock().unwrap().clone().unwrap();
    assert!(pairing::extra_token("client", &ctx.client, &ctx.key, true).await.is_err());
    assert!(pairing::bootstrap_state(&ctx.client).await.is_err());
    assert!(do_message_send(&state, A, false, "gm", 7000, None).await.is_err());
    assert_eq!(state.http.socket(|| control::ws_url(&state.api_base, "tok.ours")), Ok(None));
    assert_eq!(state.http.socket(|| control::media::media_url(&state.api_base, CALL_ID, A)), Ok(None));
    if let NodeAuth::Paired { token, .. } = node_auth(&state) {
        use bitsov_app::jarvis::broker::{LocalNodeRead, NodeRead, StderrAudit};
        let read = LocalNodeRead::new(&state.api_base, token, Arc::new(StderrAudit)).unwrap();
        assert!(tokio::task::spawn_blocking(move || read.read(bitsov_app::jarvis::broker::ReadRoute::PaymentsBalance).is_err()).await.unwrap());
    }
    assert!(authenticate(&state, &b.dir).await.is_err());
    assert!(health_ok(&state).await || !b.dir.join("up").exists());
}

fn only_open_questions(b: &Boxed) {
    let asked: Vec<_> = b.seen.lock().unwrap().iter().map(|(m, t, bearer, body)| (format!("{m} {t}"), bearer.clone(), body.clone())).collect();
    assert!(asked.iter().all(|(what, bearer, body)| what == "GET /api/v1/health" && bearer.is_none() && body.is_empty()), "{asked:?}");
}

#[tokio::test]
async fn no_sender_reaches_another_process_while_our_box_lives_beside_it() {
    let b = paired_with_somebody_else_at_the_address().await;
    try_every_sender(&b).await;
    only_open_questions(&b);
}

/// The reported case: the box has ended, somebody else has its port, and this app wants to
/// reconnect, refresh or read.
#[tokio::test]
async fn no_sender_reaches_whoever_has_the_port_after_our_box_has_ended() {
    let b = paired_with_somebody_else_at_the_address().await;
    std::fs::write(b.dir.join("plan"), "up\nport\n").unwrap();
    b.die();
    b.until("ended", |s| s.sidecar_terminated.load(Ordering::SeqCst)).await;
    assert!(matches!(*b.state().auth.lock().unwrap(), AuthMode::Unauthenticated), "the session ends with its box");
    // Somebody answers there now, also with what a pairing asks for.
    std::fs::write(b.dir.join("up"), "").unwrap();
    // As if a request had been under way with the old session.
    *b.state().token.lock().unwrap() = Some("tok.ours".into());
    *b.state().auth.lock().unwrap() = AuthMode::Paired(PairedSession {
        client_id: "client".into(), scopes: vec!["read".into(), "spend".into()], token: "tok.ours".into(), expires_at: 0,
    });
    try_every_sender(&b).await;
    let _ = pairing_retry_at(&b.state(), &b.dir).await;
    only_open_questions(&b);
}

/// A stop of ours keeps the session for the box that is started next.
#[tokio::test]
async fn a_stop_of_ours_keeps_the_session() {
    let b = paired_with_somebody_else_at_the_address().await;
    assert!(b.state().stop_for_restart(Duration::from_secs(2)));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(matches!(*b.state().auth.lock().unwrap(), AuthMode::Paired(_)));
    try_every_sender(&b).await;
    only_open_questions(&b);
}

/// The box goes in the last moment, after the payment was written down: nothing is sent, and
/// the payment is known to be unpaid, not unknown.
#[tokio::test]
async fn a_payment_whose_box_goes_right_before_the_send_is_known_to_be_unpaid() {
    let b = boxed("up", happy()).await;
    b.up().await;
    let state = b.state();
    spend_advance(&state, true).await.unwrap();
    let (arrived, release) = pause_points::arm(&state.api_base, "after_decision");
    let send = do_message_send(&state, A, false, "gm", 7000, None);
    let gone = async {
        arrived.notified().await;
        state.test_unproven_answer_ok.store(false, Ordering::SeqCst);
        release.notify_one();
    };
    let (sent, ()) = tokio::join!(send, gone);
    assert_eq!(sent.unwrap_err().code, "not_dispatched");
    assert_eq!(b.posts("/messages/compose"), 0);
    assert!(spend_journal(&state).unwrap().pending().unwrap().is_none(), "nothing to settle");
}

/// The proof sees who listens and runs through `lsof` and `ps`, which some sandboxes keep from a
/// test. There it cannot be tried at all; on GitHub it must be.
fn cannot_see_who_listens() -> bool {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let us = std::process::id();
    let listens = ipv4_api_listen_owners(listener.local_addr().unwrap().port()).iter().any(|o| o.pid == us);
    let runs = std::process::Command::new("ps").args(["-p", &us.to_string(), "-o", "args="]).output().is_ok_and(|out| !out.stdout.is_empty());
    if listens && runs { return false; }
    assert!(std::env::var_os("GITHUB_ACTIONS").is_none(), "lsof sees us: {listens}, ps: {runs}");
    eprintln!("SKIPPED: this sandbox hides who listens and what runs (lsof: {listens}, ps: {runs})");
    true
}

/// The real proof with a real listening child: it stands while that process lives, and not a
/// moment longer, also when somebody else has the port at once.
#[test]
fn the_proof_is_that_very_child_and_ends_with_it() {
    if cannot_see_who_listens() { return; }
    const LISTENS: &str = "import socket, sys, time\ns = socket.socket()\ns.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)\ns.bind(('127.0.0.1', int(sys.argv[1])))\ns.listen()\nopen(sys.argv[3], 'w').close()\ntime.sleep(60)\n";
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("konsensus.toml");
    let port = TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
    let state = NodeState::for_api(format!("http://127.0.0.1:{port}/api/v1"));
    state.test_unproven_answer_ok.store(false, Ordering::SeqCst);
    let proof = state.http.proof();
    assert!(!proof.stands(false), "no child, no proof");
    *state.config.lock().unwrap() = Some(config.clone());
    let started = dir.path().join("listens");
    let child = state.spawn_child(std::process::Command::new("python3").args(["-u", "-c", LISTENS, &port.to_string()]).arg(&config).arg(&started)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !started.exists() { assert!(Instant::now() < deadline, "the child listens"); std::thread::sleep(Duration::from_millis(20)); }
    assert!(proof.stands(false));
    assert!(proof.stands(true));
    state.box_stop_expected.store(true, Ordering::SeqCst);
    assert!(!proof.stands(false), "being stopped by us");
    state.box_stop_expected.store(false, Ordering::SeqCst);
    assert!(proof.stands(false));
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(!proof.stands(false), "void with the process, whatever was proven before");
    let other = TcpListener::bind(("127.0.0.1", port));
    assert!(!proof.stands(false) && !proof.stands(true));
    drop(other);
    // A box elsewhere is as before.
    state.remote_mode.store(true, Ordering::SeqCst);
    assert!(proof.stands(false) && proof.stands(true));
}

/// A launch that got no box to run (a cancelled Touch ID, a closed lid) leaves no ended process.
/// The press starts the box as the launch would have, once.
#[tokio::test]
async fn after_a_launch_without_a_box_a_press_starts_it_once() {
    let b = before_start("up", happy());
    let state = b.state();
    assert!(press(&state).is_err(), "nothing was refused: nothing to start");
    state.box_keeper.refused(box_restart::End::NotOpened);
    *state.error.lock().unwrap() = Some("it was not opened".into());
    assert_eq!(b.end(), Some(Shown::NotOpened));
    assert!(press(&state).is_ok());
    assert!(press(&state).is_err(), "a double press");
    assert_eq!(state.status_snapshot().error, None);
    b.ready(1).await;
    b.nothing_more().await;
    assert_eq!(b.runs(), 1);
}

#[tokio::test]
async fn a_press_that_gets_no_box_either_says_so_and_can_be_pressed_again() {
    let b = before_start("up", happy());
    let state = b.state();
    let program = state.test_sidecar.lock().unwrap().replace(b.dir.join("not-there"));
    state.box_keeper.refused(box_restart::End::NotOpened);
    press(&state).unwrap();
    b.ended(Shown::NotStarted).await;
    *state.test_sidecar.lock().unwrap() = program;
    press(&state).unwrap();
    b.ready(1).await;
    // A reason that a start cannot help is refused here too.
    let b = before_start("up", happy());
    b.state().box_keeper.refused(box_restart::End::KeyMissing);
    assert!(press(&b.state()).is_err());
    assert_eq!((b.end(), b.runs()), (Some(Shown::KeyMissing), 0));
}

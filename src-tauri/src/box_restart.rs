//! Starts this app's own box again after a crash: three tries, then the person's press.
//!
//! One task (`keep_running`) makes every such start, by itself or for the press, so two
//! windows or a reload cannot make two. A box that ended by its own decision is never tried
//! again: it said why, and the page says that. Nothing here sends or pays anything.
use super::*;
use std::time::SystemTime;
use tokio::time::Instant as Awake;

/// How long each try waits. Counted in time the computer is awake.
const TRY_AFTER: [Duration; 3] = [Duration::from_secs(5), Duration::from_secs(30), Duration::from_secs(120)];
/// A box that ran this long has recovered: its next crash is a first one again.
const RAN_WELL: Duration = Duration::from_secs(600);
/// Until then a crash is only "starting" to the person: most are over by then.
const QUIET: Duration = Duration::from_secs(10);

/// Tests run the same steps a hundred times faster.
pub(super) const fn paced(time: Duration) -> Duration { if cfg!(test) { Duration::from_millis(time.as_millis() as u64 / 100) } else { time } }

/// Why the box's process ended, from its exit status and its last words (v0.3.0-rc25).
/// Ordered: when an error names several, the later one says more.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum End {
    /// It ended by itself in order, or somebody asked it to. No reason known.
    Closed,
    Config,
    Data,
    Password,
    /// Nothing in this Mac's Keychain unlocks it.
    KeyMissing,
    Disk,
    /// It could not take its port: something else on this computer holds it.
    Port,
    /// It could not take its port, and another box answers at this box's address.
    OtherBox,
    /// Another box holds the data (a second BitSov, or a leftover that does not end).
    Busy,
    /// Its data came from another Mac or disk: the original may still run there.
    Moved,
    /// Its data was written by a newer box than this one.
    Newer,
    /// Killed by a signal nobody sends politely, or a panic.
    Crashed,
    /// The box's program, or this app, was replaced on disk since it was started.
    Updated,
    /// This app could not start the process.
    NotStarted,
    /// What this Mac keeps to open the box with did not open: a cancel, a closed lid, a lock, or for
    /// good. The system's answer here does not say which.
    NotOpened,
}

impl End {
    /// A press can help: what stood in the way is outside the box and may be gone now.
    fn may_press(self) -> bool {
        matches!(self, End::Closed | End::Disk | End::Port | End::OtherBox | End::Crashed | End::NotStarted | End::NotOpened)
    }
}

/// What the page shows of it (`Status::box_end`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Shown { Starting, Again, Tries, Closed, NotStarted, Busy, Disk, Port, OtherBox, Newer, Updated, Password, KeyMissing, Moved, Data, Config, NotOpened }

#[derive(Default)]
enum Phase {
    /// Nothing to say: the box runs, or its end belongs to a setup, a repair or a restore.
    #[default]
    Idle,
    /// `ended` is being started again, from its end until the new box is signed in to. About that
    /// one box only: once anybody else starts one, it is over (`Keeper::started`).
    Restarting { ended: Arc<SharedChild>, pressed: bool },
    /// Pressed after a launch that never got a box to run: there is no ended one to replace.
    Opening,
    Ended(End),
}

impl Phase {
    fn restarts(&self, box_: &Arc<SharedChild>) -> bool {
        matches!(self, Phase::Restarting { ended, .. } if Arc::ptr_eq(ended, box_))
    }
}

/// Size, time and (Unix) inode of a file.
type Print = (u64, Option<SystemTime>, u64);

#[derive(Default)]
struct Book {
    phase: Phase,
    /// The start under way is this task's own.
    starting: bool,
    tries: usize,
    started: Option<Awake>,
    first_end: Option<Awake>,
    /// An end that fell while the box was somebody else's to start: decided once it no longer is.
    undecided: Option<End>,
    program: Option<(PathBuf, [Option<Print>; 2])>,
}

#[derive(Default)]
pub(super) struct Keeper {
    book: Mutex<Book>,
    due: tokio::sync::Notify,
    /// A repair, a restore or the owner setup is starting the box itself.
    changing: std::sync::atomic::AtomicU32,
    #[cfg(all(test, desktop, not(feature = "mobile")))]
    pub(super) pretend_sleep: AtomicBool,
}

/// A setup, a repair or a restore starts the box itself. While held, the box is theirs; however
/// they get out, well or not, it is this app's again and an end that fell meanwhile is decided.
pub(super) struct Changing<'a>(&'a NodeState);
pub(super) fn changing(state: &NodeState) -> Changing<'_> {
    state.box_keeper.changing.fetch_add(1, Ordering::SeqCst);
    Changing(state)
}
impl Drop for Changing<'_> {
    fn drop(&mut self) {
        self.0.box_keeper.changing.fetch_sub(1, Ordering::SeqCst);
        decide(self.0);
    }
}

/// Nobody else may be starting the box any more: decide on an end that fell meanwhile, as for any
/// box of this app's. Nothing if there is none, or if somebody still is.
pub(super) fn decide(state: &NodeState) {
    // The slot's lock is held from the look at an end until that end is visible
    // (`record_node_exit`), so none falls between the two.
    let slot = state.child.lock().unwrap();
    let Some(child) = slot.as_ref().filter(|_| state.sidecar_terminated.load(Ordering::SeqCst)) else { return };
    let end = state.box_keeper.book.lock().unwrap().undecided;
    if let Some(end) = end { ended(state, child, end); }
}

impl Keeper {
    /// A box was started, by whomever. Under the slot's lock, so nobody sees it without this.
    pub(super) fn started(&self) {
        let mut book = self.book.lock().unwrap();
        book.started = Some(Awake::now());
        book.undecided = None;
        if !book.starting { (book.phase, book.first_end, book.tries) = (Phase::Idle, None, 0); }
    }

    /// The app itself stops the box, to quit or to start another: nothing here goes on.
    pub(super) fn stopped(&self) { self.book.lock().unwrap().phase = Phase::Idle; }

    fn restarts(&self, ended: &Arc<SharedChild>) -> bool { self.book.lock().unwrap().phase.restarts(ended) }

    /// The restart of `ended` is over without a box to show for it.
    fn give_up(&self, state: &NodeState, ended: &Arc<SharedChild>) {
        // A box that is still there, ended, can be started by a press.
        let left = state.box_stopped() && !state.quitting.load(Ordering::SeqCst)
            && state.child.lock().unwrap().as_ref().is_some_and(|current| Arc::ptr_eq(current, ended));
        let mut book = self.book.lock().unwrap();
        if book.phase.restarts(ended) { book.phase = if left { Phase::Ended(End::Closed) } else { Phase::Idle }; }
    }

    /// The files this box runs from, as they are now that it is started.
    pub(super) fn runs(&self, program: &Path) {
        self.book.lock().unwrap().program = Some((program.to_path_buf(), prints(program)));
    }

    fn replaced(&self) -> bool {
        self.book.lock().unwrap().program.as_ref().is_some_and(|(program, then)| prints(program) != *then)
    }

    pub(super) fn shown(&self) -> Option<Shown> {
        let book = self.book.lock().unwrap();
        Some(match book.phase {
            Phase::Idle => return None,
            Phase::Restarting { .. } if book.first_end.is_some_and(|at| at.elapsed() >= paced(QUIET)) => Shown::Again,
            Phase::Restarting { .. } | Phase::Opening => Shown::Starting,
            Phase::Ended(End::Crashed) => Shown::Tries,
            Phase::Ended(End::Closed) => Shown::Closed,
            Phase::Ended(End::NotStarted) => Shown::NotStarted,
            Phase::Ended(End::Busy) => Shown::Busy,
            Phase::Ended(End::Disk) => Shown::Disk,
            Phase::Ended(End::Port) => Shown::Port,
            Phase::Ended(End::OtherBox) => Shown::OtherBox,
            Phase::Ended(End::Newer) => Shown::Newer,
            Phase::Ended(End::Updated) => Shown::Updated,
            Phase::Ended(End::Password) => Shown::Password,
            Phase::Ended(End::KeyMissing) => Shown::KeyMissing,
            Phase::Ended(End::Moved) => Shown::Moved,
            Phase::Ended(End::Data) => Shown::Data,
            Phase::Ended(End::Config) => Shown::Config,
            Phase::Ended(End::NotOpened) => Shown::NotOpened,
        })
    }

    #[cfg(all(test, desktop, not(feature = "mobile")))]
    pub(super) fn undecided(&self) -> Option<End> { self.book.lock().unwrap().undecided }

    pub(super) fn restarting(&self) -> bool { matches!(self.book.lock().unwrap().phase, Phase::Restarting { .. }) }

    fn opening(&self) -> bool { matches!(self.book.lock().unwrap().phase, Phase::Opening) }

    /// The start was refused before there was a process.
    pub(super) fn refused(&self, end: End) { self.book.lock().unwrap().phase = Phase::Ended(end); }

    /// The box that replaced `ended` is signed in to. Asked and written under one lock, and by the
    /// box the restart belongs to: if the new one has ended too, its own end stands.
    fn came_back(&self, ended: &Arc<SharedChild>) {
        let mut book = self.book.lock().unwrap();
        if book.phase.restarts(ended) {
            book.phase = Phase::Idle;
            book.first_end = None;
        }
    }

    /// The restart of `ended` failed for a reason of its own, unless somebody else took over.
    fn failed(&self, ended: &Arc<SharedChild>, end: End) {
        let mut book = self.book.lock().unwrap();
        if book.phase.restarts(ended) { book.phase = Phase::Ended(end); }
    }
}

/// The box's program and this app's own, as they are on disk now.
fn prints(program: &Path) -> [Option<Print>; 2] {
    let print = |path: &Path| std::fs::metadata(path).ok().map(|m| {
        #[cfg(unix)]
        let file = std::os::unix::fs::MetadataExt::ino(&m);
        #[cfg(not(unix))]
        let file = 0;
        (m.len(), m.modified().ok(), file)
    });
    [print(program), tauri::utils::platform::current_exe().ok().and_then(|app| print(&app))]
}

/// The box's last words: what followed its final `Error:` or a panic, reduced to the reason.
/// The words themselves are never kept (they may be sensitive).
#[derive(Default)]
pub(super) struct LastWords { last: bool, reason: Option<End> }

impl LastWords {
    pub(super) fn hear(&mut self, line: &str) {
        if line.starts_with("Error: ") || line.contains(" panicked at ") { *self = Self { last: true, reason: None }; }
        if self.last { self.reason = self.reason.max(reason(line)); }
    }
}

fn reason(line: &str) -> Option<End> {
    const SAID: [(End, &[&str]); 8] = [
        (End::Newer, &["state_generation_newer", "newer than this binary", "missing in the resolved migrations",
            "was written by a newer node", "is unreadable (unknown field", "is unreadable (unknown variant"]),
        (End::Moved, &["host_binding_mismatch"]),
        (End::Busy, &["state_generation_busy", "database is locked"]),
        (End::Disk, &["(os error 28)", "database or disk is full"]),
        (End::Port, &["Address already in use", "could not be resolved or bound", "failed to start transport listener"]),
        (End::Password, &["wrong password or corrupted file", "mnemonic-file encryption password", "password descriptor", "password must be"]),
        (End::Data, &["state_generation_invalid", "refusing state startup", "host_binding_", "INSTANCE invalid",
            "(state_without_identity)", "(initialized_missing_identity)", "(initialized_store_corrupt)",
            "database disk image is malformed", "file is not a database", "move-home migration journal exists",
            "failed to read mnemonic", "has been modified", "is unreadable ("]),
        (End::Config, &["mainnet_not_approved", "chain_network_mismatch", "failed to prepare startup from", "config invalid"]),
    ];
    SAID.iter().find(|(_, words)| words.iter().any(|w| line.contains(w))).map(|(end, _)| *end)
}

/// This app could not start the process, for a reason with words of its own.
pub(super) fn never_started(error: &str) -> Option<End> {
    if error == owner_password::MISSING { return Some(End::KeyMissing); }
    error.starts_with(NOT_OPENED).then_some(End::NotOpened)
}
/// How the read of what opens the box says that it did not open (`home_keychain.rs`); a number
/// follows, which does not tell a cancel from a key that is gone for good.
const NOT_OPENED: &str = "Keychain access was cancelled or unavailable (";

/// A reason it gave wins over how it ended. Only a signal nobody sends politely (a fault, an
/// abort, a kill) or Rust's own panic exit is a crash: every refusal of the box's own is an
/// orderly exit 1, and a port it could not take or a stop somebody asked for is an exit 0.
pub(super) fn end_of(status: &std::io::Result<std::process::ExitStatus>, words: &LastWords) -> End {
    let Ok(status) = status else { return End::Closed };
    if let (false, Some(reason)) = (status.success(), words.reason) { return reason; }
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(status) {
        return if matches!(signal, libc::SIGTERM | libc::SIGINT | libc::SIGHUP | libc::SIGQUIT) { End::Closed } else { End::Crashed };
    }
    if status.code() == Some(101) { End::Crashed } else { End::Closed }
}

/// A box that could not take its port: is it another box that answers at this box's address?
/// Asked once, as the end is decided, of this app's own loopback address only. This box is
/// gone by then, so an answer there is not this box.
pub(super) fn port_end(api_base: &str) -> End {
    if other_box_answers(api_base) { End::OtherBox } else { End::Port }
}

fn other_box_answers(api_base: &str) -> bool {
    use std::io::{Read, Write};
    let Some(port) = loopback_api_port(api_base) else { return false };
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&address, Duration::from_millis(500)) else { return false };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1_000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    if stream.write_all(b"GET /api/v1/health HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").is_err() { return false; }
    let mut head = [0u8; 16];
    let mut read = 0;
    while read < head.len() {
        match stream.read(&mut head[read..]) { Ok(0) | Err(_) => break, Ok(n) => read += n }
    }
    let line = String::from_utf8_lossy(&head[..read]);
    line.starts_with("HTTP/1.") && line.get(9..12) == Some("200")
}

/// The box is this app's to start again: a finished box of its own on this computer, with
/// no quit, stop, setup, repair or restore under way.
fn ours_to_start(state: &NodeState) -> bool {
    !state.quitting.load(Ordering::SeqCst)
        && !state.box_stop_expected.load(Ordering::SeqCst)
        && !state.initialization_refused.load(Ordering::SeqCst)
        && !state.price_floor_refused.load(Ordering::SeqCst)
        && *state.initialization_repair.lock().unwrap() == InitializationRepair::None
        && !state.remote_mode.load(Ordering::SeqCst)
        && state.external_node.lock().unwrap().is_none()
        && !state.local_setup_running.load(Ordering::SeqCst)
        && state.box_keeper.changing.load(Ordering::SeqCst) == 0
        && !local_owner::busy(state)
        && state.config.lock().unwrap().as_ref().is_some_and(|config| !local_owner::awaiting_identity(config).unwrap_or(true))
}

/// The registered box has ended. Called with its slot held, before the end is visible.
pub(super) fn ended(state: &NodeState, child: &Arc<SharedChild>, end: End) {
    let ours = ours_to_start(state);
    let mut book = state.box_keeper.book.lock().unwrap();
    book.undecided = (!ours).then_some(end);
    book.phase = if !ours {
        Phase::Idle
    } else if end != End::Crashed {
        Phase::Ended(end)
    } else {
        if book.started.is_some_and(|at| at.elapsed() >= paced(RAN_WELL)) {
            book.tries = 0;
            book.first_end = None;
        }
        book.first_end.get_or_insert_with(Awake::now);
        if book.tries < TRY_AFTER.len() { Phase::Restarting { ended: child.clone(), pressed: false } } else { Phase::Ended(End::Crashed) }
    };
    drop(book);
    state.box_keeper.due.notify_one();
}

/// No call goes on being paid through a box that is gone, whatever the page does: every open
/// call's minutes end here, and a call kept past its approval sends nothing more.
pub(super) fn end_paid_minutes(state: &NodeState) {
    stop_spending(state);
    for call in state.call_consents.lock().unwrap().entries.iter_mut().filter(|c| c.phase.open()) {
        call.phase = ConsentPhase::Ended;
        call.confirmed_msat = None;
    }
}

/// "Start the box again". Claims the start for the one task; a second press is refused.
pub(super) fn press(state: &NodeState) -> Result<(), String> {
    if !ours_to_start(state) { return Err("There is no stopped box to start.".into()); }
    let Some(child) = state.child.lock().unwrap().clone() else { return press_unstarted(state) };
    if !state.box_stopped() { return Err("There is no stopped box to start.".into()); }
    let mut book = state.box_keeper.book.lock().unwrap();
    match book.phase {
        Phase::Ended(end) if end.may_press() => {
            book.phase = Phase::Restarting { ended: child, pressed: true };
            book.tries = 0;
            book.first_end = Some(Awake::now());
        }
        Phase::Ended(_) => return Err("Starting the box again cannot help here.".into()),
        _ => return Err("The box is already being started.".into()),
    }
    drop(book);
    state.box_keeper.due.notify_one();
    Ok(())
}

/// The same press after a launch that was refused before there was a process.
fn press_unstarted(state: &NodeState) -> Result<(), String> {
    {
        let mut book = state.box_keeper.book.lock().unwrap();
        match book.phase {
            Phase::Ended(end) if end.may_press() => book.phase = Phase::Opening,
            Phase::Ended(_) => return Err("Starting the box again cannot help here.".into()),
            Phase::Opening => return Err("The box is already being started.".into()),
            _ => return Err("There is no stopped box to start.".into()),
        }
    }
    *state.error.lock().unwrap() = None;
    state.box_keeper.due.notify_one();
    Ok(())
}

/// The one task that starts an ended box. Spawned once per launch; ends with the app.
pub(super) async fn keep_running(app: AppHandle<impl tauri::Runtime>) {
    let state = app.state::<NodeState>();
    while !state.quitting.load(Ordering::SeqCst) {
        state.box_keeper.due.notified().await;
        if state.box_keeper.opening() {
            let config = state.config.lock().unwrap().clone();
            if let Some(config) = config { open_own_box(&app, &state, &config).await; }
        }
        while let Some((child, after)) = next(&state) {
            if wait(&state, &child, after).await { start(&app, &child).await; }
            // Whatever way out that took, this box's restart is over. A new box that ended meanwhile
            // has a restart of its own, which stays.
            state.box_keeper.give_up(&state, &child);
        }
    }
}

fn next(state: &NodeState) -> Option<(Arc<SharedChild>, Duration)> {
    // An end is decided on under the slot's lock and visible once that is free.
    drop(state.child.lock().unwrap());
    let book = state.box_keeper.book.lock().unwrap();
    let Phase::Restarting { ended, pressed } = &book.phase else { return None };
    Some((ended.clone(), if *pressed { Duration::ZERO } else { paced(TRY_AFTER[book.tries.min(TRY_AFTER.len() - 1)]) }))
}

/// Still that very box, still ended, still ours: nothing else started or stopped one meanwhile.
fn still_due(state: &NodeState, child: &Arc<SharedChild>) -> bool {
    state.box_keeper.restarting() && state.box_stopped() && ours_to_start(state)
        && state.child.lock().unwrap().as_ref().is_some_and(|current| Arc::ptr_eq(current, child))
}

/// The computer slept between two looks: its clock moved on and the time awake did not.
fn slept(clock: Duration, awake: Duration) -> bool { clock > awake + Duration::from_secs(5) }

/// `after` in one stretch awake. A sleep in between starts the count again at the wake.
async fn wait(state: &NodeState, child: &Arc<SharedChild>, after: Duration) -> bool {
    let mut left = after;
    while !left.is_zero() {
        if !still_due(state, child) { return false; }
        let (clock, awake, step) = (SystemTime::now(), Awake::now(), left.min(Duration::from_secs(1)));
        tokio::time::sleep(step).await;
        let woke = slept(clock.elapsed().unwrap_or_default(), awake.elapsed());
        #[cfg(all(test, desktop, not(feature = "mobile")))]
        let woke = state.box_keeper.pretend_sleep.swap(false, Ordering::SeqCst) || woke;
        left = if woke { after } else { left - step };
    }
    still_due(state, child)
}

async fn start(app: &AppHandle<impl tauri::Runtime>, child: &Arc<SharedChild>) {
    let state = app.state::<NodeState>();
    let keeper = &state.box_keeper;
    if keeper.replaced() { return keeper.failed(child, End::Updated); }
    let Some(config) = state.config.lock().unwrap().clone() else { return };
    // Another BitSov may have been open at launch and have crashed since: its box ends first.
    #[cfg(unix)]
    if !leftover_box::clear(&state, &config).await { return keeper.failed(child, End::Busy); }
    // Whoever answers at this box's address now is not this box, nor one this app may end.
    if health_ok(&state).await { return keeper.failed(child, End::OtherBox); }
    let spawned = {
        // A payment or a hang-up still being settled with the box that is gone ends first.
        let _money = state.money.lock().await;
        if !still_due(&state, child) { return; }
        stop_media_session(&state);
        *state.error.lock().unwrap() = None;
        {
            let mut book = keeper.book.lock().unwrap();
            book.tries += 1;
            book.starting = true;
        }
        let spawned = spawn_node(app, &config);
        keeper.book.lock().unwrap().starting = false;
        spawned
    };
    if let Err(error) = spawned {
        let end = never_started(&error).unwrap_or(End::NotStarted);
        set_error(&state, error);
        return keeper.failed(child, end);
    }
    // If it ends again, its exit has already decided what comes next (`ended`).
    if wait_while_starting(&state).await.is_err() { return; }
    // Somebody else's box answers: signing in to it is theirs.
    if !keeper.restarts(child) { return; }
    // Signs in only to the box that stopped (`same_box`).
    finish_auth(&state, config.parent().unwrap_or(&config)).await;
    keeper.came_back(child);
}

#[cfg(test)]
#[path = "box_restart_tests.rs"]
mod tests;

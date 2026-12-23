//! A box left running by a BitSov that crashed or was forced to quit.
//!
//! An ordinary quit stops the box; a crash does not, and the box then keeps its data folder, so
//! the next start is refused. Each start is written down (process, start time, data folder, and
//! the app that made it). At launch a box that matches all of it, and whose app is gone, is asked
//! to end as an ordinary quit would and waited for. Nothing else is ever signalled, nothing is
//! ever killed, and no box is started beside one that stays.
//!
//! What protects a stranger: the pid and the kernel's start time together (`process::Process`).
//! A pid is given out again only once its process has ended, so whoever has it next started
//! later. The program's place on disk is not asked about: after a crash and an update, or with
//! the old app in the Trash, the box that was left still runs, from a file moved or gone.
use super::*;
use bitsov_ffi::process::{ask_to_end, running, Process};

/// As long as an ordinary quit may take. The box ends itself within 30 seconds of being asked.
const MAY_TAKE: Duration = Duration::from_secs(NODE_SHUTDOWN_BUDGET.as_secs() + 5);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Seen { pid: u32, started: u64 }

impl From<Process> for Seen {
    fn from(p: Process) -> Self { Self { pid: p.pid, started: p.started } }
}
impl Seen {
    fn process(&self) -> Process { Process { pid: self.pid, started: self.started } }
    /// Still that very process, wherever its program's file is by now.
    fn runs(&self) -> bool { running(self.pid) == Some(self.process()) }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Start { data: PathBuf, node: Seen, app: Seen }

impl Start {
    /// Its app is gone. One whose files were moved or replaced is still running, and its box is
    /// no leftover.
    fn app_gone(&self) -> bool { !self.app.runs() }
}

/// In the app's own folder, which the box and its freshness checks leave alone.
fn folder(config: &Path) -> Option<PathBuf> { Some(config.parent()?.join(PAIRING_STORE_DIR)) }
const NOTE: &str = "box-start-";

/// Every note that can be read, with its file.
fn read(config: &Path) -> Vec<(PathBuf, Start)> {
    let Some(entries) = folder(config).and_then(|dir| std::fs::read_dir(dir).ok()) else { return Vec::new() };
    entries.flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with(NOTE))
        .filter_map(|entry| Some((entry.path(), serde_json::from_slice(&std::fs::read(entry.path()).ok()?).ok()?)))
        .collect()
}

/// Write down the box just started, in a file of its own: two apps starting at the same moment
/// cannot take each other's note away. Notes of boxes that have ended go; one of a box still
/// running stays, also another app's: it is the one that holds the data. Best effort: without
/// the note a leftover is simply never touched.
pub(super) fn note(config: &Path, pid: u32) {
    let Some((data, node, app)) = config.parent().and_then(|dir| Some((dir.canonicalize().ok()?, running(pid)?, running(std::process::id())?))) else { return };
    for (path, start) in read(config) {
        if !start.node.runs() { let _ = std::fs::remove_file(path); }
    }
    // The kind only: an error with a path in it does not belong in the log.
    if let Err(error) = write(config, &Start { data, node: node.into(), app: app.into() }) {
        eprintln!("[node] could not write down this start: {:?}", error.kind());
    }
}

fn write(config: &Path, start: &Start) -> std::io::Result<()> {
    let dir = folder(config).ok_or(std::io::ErrorKind::NotFound)?;
    std::fs::create_dir_all(&dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    std::io::Write::write_all(&mut temp, &serde_json::to_vec(start)?)?;
    temp.persist(dir.join(format!("{NOTE}{}-{}.json", start.node.pid, start.node.started)))?;
    Ok(())
}

/// Before a box is started at launch: whether the way is clear. False only when a leftover of
/// ours was asked to end and did not.
pub(super) async fn clear(state: &NodeState, config: &Path) -> bool {
    let Some(data) = config.parent().and_then(|dir| dir.canonicalize().ok()) else { return true };
    let left: Vec<Seen> = read(config).into_iter().map(|(_, start)| start)
        .filter(|s| s.data == data && s.node.pid != std::process::id() && s.app_gone() && s.node.runs())
        .map(|s| s.node).collect();
    if left.is_empty() { return true; }
    eprintln!("[node] a box from an app that is gone still runs; asking it to end");
    for node in &left { ask_to_end(&node.process()); }
    let deadline = tokio::time::Instant::now() + box_restart::paced(MAY_TAKE);
    while left.iter().any(Seen::runs) {
        if state.quitting.load(Ordering::SeqCst) || tokio::time::Instant::now() >= deadline { return false; }
        tokio::time::sleep(box_restart::paced(Duration::from_secs(1))).await;
    }
    true
}

#[cfg(test)]
pub(super) mod test {
    use super::*;

    /// As if an earlier app had started `pid` on this config's data and then crashed.
    pub(in super::super) fn note_from_a_crashed_app(config: &Path, pid: u32, change: impl Fn(&mut u64, &mut PathBuf)) {
        note(config, pid);
        let (path, mut start) = read(config).into_iter().find(|(_, s)| s.node.pid == pid).expect("noted");
        start.app.started = 1;
        change(&mut start.node.started, &mut start.data);
        std::fs::remove_file(path).unwrap();
        write(config, &start).unwrap();
    }

    pub(in super::super) fn noted(config: &Path) -> Vec<u32> { read(config).iter().map(|(_, s)| s.node.pid).collect() }

    /// Two apps start a box on the same data at the same moment: each reads before the other
    /// has written, and both notes are there afterwards.
    #[test]
    fn two_starts_at_the_same_moment_keep_both_notes() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("konsensus.toml");
        let mut boxes: Vec<_> = (0..2).map(|_| std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap()).collect();
        for _ in 0..20 {
            let ready = std::sync::Barrier::new(boxes.len());
            std::thread::scope(|scope| for child in &boxes {
                let (ready, config, pid) = (&ready, &config, child.id());
                scope.spawn(move || { ready.wait(); note(config, pid); });
            });
            let mut both = noted(&config);
            both.sort_unstable();
            let mut pids: Vec<_> = boxes.iter().map(|c| c.id()).collect();
            pids.sort_unstable();
            assert_eq!(both, pids);
            for (path, _) in read(&config) { std::fs::remove_file(path).unwrap(); }
        }
        // One that has ended is forgotten at the next start; nothing else is.
        note(&config, boxes[0].id());
        boxes[0].kill().unwrap();
        boxes[0].wait().unwrap();
        note(&config, boxes[1].id());
        assert_eq!(noted(&config), [boxes[1].id()]);
        boxes[1].kill().unwrap();
        boxes[1].wait().unwrap();
    }
}

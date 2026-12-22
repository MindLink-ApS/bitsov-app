//! A box left running by a BitSov that crashed or was forced to quit.
//!
//! An ordinary quit stops the box; a crash does not, and the box then keeps its data folder, so
//! the next start is refused. Each start is written down (process, start time, program, data
//! folder, and the app that made it). At launch a box that matches all of it, and whose app is
//! gone, is asked to end as an ordinary quit would and waited for. Nothing else is ever
//! signalled, nothing is ever killed, and no box is started beside one that stays.
use super::*;
use bitsov_ffi::process::{ask_to_end, running, Process};

/// As long as an ordinary quit may take. The box ends itself within 30 seconds of being asked.
const MAY_TAKE: Duration = Duration::from_secs(NODE_SHUTDOWN_BUDGET.as_secs() + 5);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Seen { pid: u32, started: u64, program: PathBuf }

impl From<Process> for Seen {
    fn from(p: Process) -> Self { Self { pid: p.pid, started: p.started, program: p.program } }
}
impl Seen {
    fn process(&self) -> Process { Process { pid: self.pid, started: self.started, program: self.program.clone() } }
    /// Still that very process.
    fn runs(&self) -> bool { running(self.pid) == Some(self.process()) }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Start { data: PathBuf, node: Seen, app: Seen }

impl Start {
    /// Its app is gone. Told by pid and start time alone: a running app whose files were moved
    /// or replaced is still running, and its box is no leftover.
    fn app_gone(&self) -> bool { running(self.app.pid).is_none_or(|p| p.started != self.app.started) }
}

/// In the app's own folder, which the box and its freshness checks leave alone.
fn file(config: &Path) -> Option<PathBuf> { Some(config.parent()?.join(PAIRING_STORE_DIR).join("box-starts.json")) }

fn read(config: &Path) -> Vec<Start> {
    file(config).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Write down the box just started. Starts of boxes still running stay: another copy of the app
/// that is refused by the data lock must not hide the one that holds it. Best effort: without
/// the note a leftover is simply never touched.
pub(super) fn note(config: &Path, pid: u32) {
    let Some((data, node, app)) = config.parent().and_then(|dir| Some((dir.canonicalize().ok()?, running(pid)?, running(std::process::id())?))) else { return };
    let mut starts = read(config);
    starts.retain(|s| s.node.runs() && s.node.pid != pid);
    starts.push(Start { data, node: node.into(), app: app.into() });
    if let Err(error) = write(config, &starts) { eprintln!("[node] could not write down this start: {error}"); }
}

fn write(config: &Path, starts: &[Start]) -> std::io::Result<()> {
    let path = file(config).ok_or(std::io::ErrorKind::NotFound)?;
    let dir = path.parent().ok_or(std::io::ErrorKind::NotFound)?;
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    std::io::Write::write_all(&mut temp, &serde_json::to_vec(starts)?)?;
    temp.persist(&path)?;
    Ok(())
}

/// Before a box is started at launch: whether the way is clear. False only when a leftover of
/// ours was asked to end and did not.
pub(super) async fn clear(state: &NodeState, config: &Path) -> bool {
    let Some(data) = config.parent().and_then(|dir| dir.canonicalize().ok()) else { return true };
    let left: Vec<Seen> = read(config).into_iter()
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
    pub(in super::super) fn note_from_a_crashed_app(config: &Path, pid: u32, change: impl Fn(&mut u64, &mut PathBuf, &mut PathBuf)) {
        note(config, pid);
        let mut starts = read(config);
        let start = starts.iter_mut().find(|s| s.node.pid == pid).expect("noted");
        start.app.started = 1;
        change(&mut start.node.started, &mut start.node.program, &mut start.data);
        write(config, &starts).unwrap();
    }

    pub(in super::super) fn noted(config: &Path) -> Vec<u32> { read(config).iter().map(|s| s.node.pid).collect() }
}

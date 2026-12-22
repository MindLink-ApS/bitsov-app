//! Who a running process is, by facts the kernel keeps: never its arguments.

/// One process of this user, for as long as it runs. A pid is given out again, but only after
/// its process has ended, so the next one with it has another start time: the two together never
/// mean a stranger. The program's file is no part of it: it may be moved, replaced or deleted
/// under a running process, which stays the same process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    /// The kernel's own start time (macOS: microseconds since 1970; Linux: ticks since boot,
    /// with part of that boot's own id above them).
    pub started: u64,
}

/// The running process `pid`, if it is this user's. `None` for one that has ended (also when
/// nobody has collected it yet), another user's, or one the system says too little about.
pub fn running(pid: u32) -> Option<Process> {
    let id = libc::pid_t::try_from(pid).ok().filter(|id| *id > 0)?;
    started(id).map(|started| Process { pid, started })
}

#[cfg(target_os = "macos")]
fn started(pid: libc::pid_t) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is writable and `size` bytes long; the call keeps nothing.
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if got != size { return None; }
    // SAFETY: the kernel filled all of it (`got`), and zeroed bytes were valid before that.
    let info = unsafe { info.assume_init() };
    if info.pbi_uid != crate::effective_uid() { return None; }
    info.pbi_start_tvsec.checked_mul(1_000_000)?.checked_add(info.pbi_start_tvusec)
}

#[cfg(target_os = "linux")]
fn started(pid: libc::pid_t) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let dir = std::path::PathBuf::from(format!("/proc/{pid}"));
    if std::fs::metadata(&dir).ok()?.uid() != crate::effective_uid() { return None; }
    // Fields after the parenthesised name: state is the 1st, the start time the 20th.
    let stat = std::fs::read_to_string(dir.join("stat")).ok()?;
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    if matches!(*fields.first()?, "Z" | "X") { return None; }
    let ticks: u64 = fields.get(19)?.parse().ok()?;
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    Some(u64::from_str_radix(boot.get(..6)?, 16).ok()? << 40 | ticks & ((1 << 40) - 1))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn started(_: libc::pid_t) -> Option<u64> { None }

/// Ask exactly this process to end (SIGTERM, as an ordinary quit does). Looked up again right
/// before: if it is no longer the same process, nothing is sent and the answer is false. What
/// keeps a stranger safe is the start time, which a process that took over the pid cannot have.
/// There is no harder variant on purpose.
pub fn ask_to_end(process: &Process) -> bool {
    if running(process.pid) != Some(*process) { return false; }
    // SAFETY: kill takes two integers. The pid is positive (`running`), so never a group.
    unsafe { libc::kill(process.pid as libc::pid_t, libc::SIGTERM) == 0 }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;

    #[test]
    fn a_process_is_known_while_it_runs_and_only_as_itself() {
        let own = running(std::process::id()).unwrap();
        assert_eq!(running(std::process::id()), Some(own));
        assert_eq!(running(0), None);
        assert_eq!(running(u32::MAX), None);

        let mut child = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let known = running(child.id()).unwrap();
        assert!(!ask_to_end(&Process { started: known.started + 1, ..known }), "another process with its pid");
        assert!(child.try_wait().unwrap().is_none(), "nothing was sent");
        assert!(ask_to_end(&known));
        assert!(!child.wait().unwrap().success());
        assert_eq!(running(known.pid), None);
        assert!(!ask_to_end(&known));
    }

    /// Run by the test below, from a copy of this program.
    #[test]
    #[ignore = "waits to be asked to end"]
    fn waits() {
        if let Some(runs) = std::env::var_os("BITSOV_TEST_RUNS") { std::fs::write(runs, "").unwrap(); }
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    /// The app was put in the Trash, or a new version in its place, while its box ran on.
    #[test]
    fn a_process_stays_itself_when_its_program_is_moved_or_deleted() {
        for deleted in [false, true] {
            let dir = std::env::temp_dir().join(format!("bitsov-process-{}-{deleted}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let program = dir.join("box");
            std::fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
            let mut child = std::process::Command::new(&program).args(["--exact", "process::tests::waits", "--ignored"])
                .env("BITSOV_TEST_RUNS", dir.join("runs")).stdout(std::process::Stdio::null()).spawn().unwrap();
            // It runs its own code first: while it is still being loaded, its file is read by name.
            let since = std::time::Instant::now();
            while !dir.join("runs").exists() && child.try_wait().unwrap().is_none() && since.elapsed().as_secs() < 30 {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            if !dir.join("runs").exists() {
                assert!(std::env::var_os("GITHUB_ACTIONS").is_none(), "the copy did not run");
                eprintln!("SKIPPED: this sandbox does not run a copied program");
                let _ = child.kill();
                let _ = child.wait();
                std::fs::remove_dir_all(&dir).unwrap();
                return;
            }
            let known = running(child.id()).unwrap();
            if deleted { std::fs::remove_file(&program).unwrap() } else {
                std::fs::rename(&program, dir.join("old-box")).unwrap();
                std::fs::write(&program, "the new one").unwrap();
            }
            assert_eq!(running(child.id()), Some(known), "deleted: {deleted}");
            assert!(ask_to_end(&known), "deleted: {deleted}");
            assert!(!child.wait().unwrap().success());
            assert_eq!(running(known.pid), None);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}

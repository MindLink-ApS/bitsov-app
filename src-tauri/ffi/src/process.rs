//! Who a running process is, by facts the kernel keeps: never its arguments.
use std::path::PathBuf;

/// One process of this user. A pid alone is used again; with its start time and program it is not.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    /// The kernel's own start time (macOS: microseconds since 1970; Linux: ticks since boot).
    pub started: u64,
    pub program: PathBuf,
}

/// The running process `pid`, if it is this user's. `None` for one that has ended (also when
/// nobody has collected it yet), another user's, or one the system says too little about.
pub fn running(pid: u32) -> Option<Process> {
    let id = libc::pid_t::try_from(pid).ok().filter(|id| *id > 0)?;
    facts(id).map(|(started, program)| Process { pid, started, program })
}

#[cfg(target_os = "macos")]
fn facts(pid: libc::pid_t) -> Option<(u64, PathBuf)> {
    use std::os::unix::ffi::OsStringExt;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is writable and `size` bytes long; the call keeps nothing.
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if got != size { return None; }
    // SAFETY: the kernel filled all of it (`got`), and zeroed bytes were valid before that.
    let info = unsafe { info.assume_init() };
    if info.pbi_uid != crate::effective_uid() { return None; }
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: `path` is writable and as long as said; the call keeps nothing.
    let len = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
    let len = usize::try_from(len).ok().filter(|len| *len > 0)?;
    path.truncate(len);
    Some((info.pbi_start_tvsec.checked_mul(1_000_000)?.checked_add(info.pbi_start_tvusec)?, std::ffi::OsString::from_vec(path).into()))
}

#[cfg(target_os = "linux")]
fn facts(pid: libc::pid_t) -> Option<(u64, PathBuf)> {
    use std::os::unix::fs::MetadataExt;
    let dir = PathBuf::from(format!("/proc/{pid}"));
    if std::fs::metadata(&dir).ok()?.uid() != crate::effective_uid() { return None; }
    // Fields after the parenthesised name: state is the 1st, the start time the 20th.
    let stat = std::fs::read_to_string(dir.join("stat")).ok()?;
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    if matches!(*fields.first()?, "Z" | "X") { return None; }
    Some((fields.get(19)?.parse().ok()?, std::fs::read_link(dir.join("exe")).ok()?))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn facts(_: libc::pid_t) -> Option<(u64, PathBuf)> { None }

/// Ask exactly this process to end (SIGTERM, as an ordinary quit does). Looked up again right
/// before: if it is no longer the same process, nothing is sent and the answer is false.
/// There is no harder variant on purpose.
pub fn ask_to_end(process: &Process) -> bool {
    if running(process.pid).as_ref() != Some(process) { return false; }
    // SAFETY: kill takes two integers. The pid is positive (`running`), so never a group.
    unsafe { libc::kill(process.pid as libc::pid_t, libc::SIGTERM) == 0 }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;

    #[test]
    fn a_process_is_known_while_it_runs_and_only_as_itself() {
        let own = running(std::process::id()).unwrap();
        assert_eq!(running(std::process::id()), Some(own.clone()));
        assert_eq!(own.program, std::env::current_exe().unwrap().canonicalize().unwrap());
        assert_eq!(running(0), None);
        assert_eq!(running(u32::MAX), None);

        let mut child = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let known = running(child.id()).unwrap();
        assert!(!ask_to_end(&Process { started: known.started + 1, ..known.clone() }), "another process with its pid");
        assert!(!ask_to_end(&Process { program: "/bin/other".into(), ..known.clone() }));
        assert!(child.try_wait().unwrap().is_none(), "nothing was sent");
        assert!(ask_to_end(&known));
        assert!(!child.wait().unwrap().success());
        assert_eq!(running(known.pid), None);
        assert!(!ask_to_end(&known));
    }
}

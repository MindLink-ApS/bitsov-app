//! A switch to another box keeps the old pairing until the new box is confirmed: whatever stops it
//! before that, the old box is the one in use and the one a start opens.
use super::*;

/// Which boxes were left for good, in order.
#[derive(Default)]
struct Left(std::sync::Mutex<Vec<String>>, AtomicBool);

impl bitsov_app::home_node::BoxPinStore for Left {
    fn read(&self, _: &str) -> Result<Option<bitsov_app::home_node::BoxPin>, remote_access::RemoteError> { Ok(None) }
    fn save(&self, _: &bitsov_app::home_node::BoxPin) -> Result<(), remote_access::RemoteError> { Ok(()) }
    fn forget(&self, node: &str) -> Result<(), remote_access::RemoteError> {
        if self.1.load(Ordering::SeqCst) { return Err(remote_access::RemoteError::Local("locked".into())); }
        self.0.lock().unwrap().push(node.into());
        Ok(())
    }
}

const OLD: u8 = 42;
const NEW: u8 = 41;
const CODE: &str = "LCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCw";

fn node(seed: u8) -> String { hex::encode(SigningKey::from_bytes(&[seed; 32]).verifying_key().as_bytes()) }

/// As `ticket_for`, for a second device: four words are compared before it has any right.
fn four_word_ticket(endpoint: String) -> String {
    let link = ticket_for(endpoint, false, NEW);
    let json = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(link.strip_prefix("bitsov://pair/").unwrap()).unwrap();
    let mut value: serde_json::Value = serde_json::from_slice(&json).unwrap();
    value["code"] = format!("second_{CODE}").into();
    value["expires_at"] = (now_unix() + 300).into();
    format!("bitsov://pair/{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&value).unwrap()))
}

struct Boxes {
    dir: tempfile::TempDir,
    left: Arc<Left>,
    app: tauri::App<tauri::test::MockRuntime>,
    old: Arc<BoxControl>,
    new: Arc<BoxControl>,
    next: String,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Boxes {
    fn drop(&mut self) { for task in &self.tasks { task.abort(); } }
}

impl Boxes {
    /// An app paired with the old box, whose owner device it is, and a link to a new one.
    async fn paired(four_words: bool) -> Self {
        let left = Arc::new(Left::default());
        let app = app_with_pins(left.clone());
        let dir = tempfile::tempdir().unwrap();
        let (link, old, a) = controlled_box_of(OLD, |endpoint| ticket_for(endpoint, false, OLD)).await;
        *old.client_id.lock().unwrap() = Some("1".repeat(32));
        let (next, new, b) = controlled_box_of(NEW, |endpoint| if four_words { four_word_ticket(endpoint) } else { ticket_for(endpoint, false, NEW) }).await;
        *new.client_id.lock().unwrap() = Some("2".repeat(32));
        new.provisional.store(four_words, Ordering::SeqCst);
        let boxes = Self { dir, left, app, old, new, next, tasks: vec![a, b] };
        remote_access_connect_at(boxes.app.handle(), &boxes.state(), boxes.path(), &link).await.unwrap();
        boxes.in_use(OLD).await;
        device::save_record(&boxes.store(), &registered()).unwrap();
        boxes
    }
    fn state(&self) -> State<'_, NodeState> { self.app.state::<NodeState>() }
    fn path(&self) -> &Path { self.dir.path() }
    fn store(&self) -> PathBuf { self.path().join(PAIRING_STORE_DIR) }
    async fn switch(&self) -> Result<RemoteImportView, remote_access::ConnectionError> {
        remote_access_connect_at(self.app.handle(), &self.state(), self.path(), &self.next).await
    }
    async fn in_use(&self, seed: u8) {
        let id = node(seed);
        until("the box is in use", || self.state().status_snapshot().ready && self.state().status_snapshot().node_id.as_deref() == Some(&id)).await;
        drop(self.state().remote_recovery.lock().await);
    }
    /// The app is killed and opened again.
    async fn restart(&mut self) {
        let proxy = self.state().remote_proxy.lock().unwrap().take();
        if let Some(proxy) = proxy { proxy.stop_and_wait().await; }
        self.app = app_with_pins(self.left.clone());
        let state = self.state();
        tokio::time::timeout(Duration::from_secs(8), connect_remote_at(&state, self.path(), true)).await.unwrap().unwrap();
    }
    /// The link a start opens and the client id kept with it: always of one and the same box.
    fn saved(&self) -> (String, String) {
        let link = remote_access::load_persisted(self.path()).unwrap().unwrap();
        assert!(!link.has_code());
        let record: serde_json::Value = serde_json::from_slice(&std::fs::read(self.store().join(pairing::RECORD_FILE)).unwrap()).unwrap();
        (link.node_id().into(), record["client_id"].as_str().unwrap().into())
    }
    fn files(&self) -> Vec<(PathBuf, Vec<u8>)> { files(self.path()) }
    /// No file names the box, its address or its code.
    fn no_trace_of(&self, seed: u8) {
        for (path, bytes) in self.files() {
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains(&node(seed)) && !text.contains(CODE), "{}", path.display());
        }
    }
    async fn close(&self) {
        let proxy = self.state().remote_proxy.lock().unwrap().take();
        if let Some(proxy) = proxy { proxy.stop_and_wait().await; }
    }
}

fn files(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut found = vec![];
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        if entry.path().is_dir() { found.extend(files(&entry.path())); }
        else { found.push((entry.path(), std::fs::read(entry.path()).unwrap())); }
    }
    found.sort();
    found
}

/// The old box's own answer about this device.
fn registered() -> device::Record {
    device::Record { public_key: "04".repeat(65), key_id: Some("k".repeat(32)), registered: true, ..Default::default() }
}

fn old_pair() -> (String, String) { (node(OLD), "1".repeat(32)) }
fn new_pair() -> (String, String) { (node(NEW), "2".repeat(32)) }

// The new box is off, or it says no: the old one was never left, not for a moment.
#[tokio::test]
async fn a_new_box_that_is_off_or_refuses_changes_nothing() {
    for refuses in [true, false] {
        let boxes = Boxes::paired(false).await;
        let before = boxes.files();
        if refuses { boxes.new.refuse(true, 0); } else { boxes.tasks[1].abort(); tokio::time::sleep(Duration::from_millis(20)).await; }
        let proxy = boxes.state().remote_proxy.lock().unwrap().as_ref().unwrap().local_addr();
        let error = boxes.switch().await.unwrap_err();
        assert!(!format!("{error:?}").contains(CODE));
        assert!(boxes.state().status_snapshot().ready, "still signed in to the old box");
        assert_eq!(boxes.state().status_snapshot().node_id, Some(node(OLD)));
        assert_eq!(boxes.state().remote_proxy.lock().unwrap().as_ref().unwrap().local_addr(), proxy);
        assert_eq!(boxes.files(), before, "refuses={refuses}: nothing on disk is different");
        assert_eq!(boxes.old.handshakes.load(Ordering::SeqCst), 2, "no new dial to the old box");
        boxes.close().await;
    }
}

// Four words are on the screen and nobody has approved them. The app is killed.
#[tokio::test]
async fn an_app_killed_before_the_words_are_approved_opens_the_old_box() {
    let mut boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    assert_eq!(boxes.saved(), old_pair(), "the old pairing is the saved one");
    boxes.restart().await;
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    assert_eq!(device::load_record(&boxes.store()), Some(registered()), "this device's registration is the old box's again");
    boxes.no_trace_of(NEW);
    boxes.close().await;
}

// The version before this one wrote the new link over the old one first. Stopped between that and
// the record, it left the new box's link with the old box's client id.
#[tokio::test]
async fn a_switch_the_version_before_left_half_made_ends_as_one_pairing() {
    for with_code in [true, false] {
        let mut boxes = Boxes::paired(false).await;
        remote_access::import_pairing_link(boxes.path(), &boxes.next).unwrap();
        if !with_code {
            let path = boxes.path().join("remote-access/descriptor.json");
            let mut saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            saved.as_object_mut().unwrap().remove("code");
            std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
        }
        boxes.restart().await;
        boxes.in_use(NEW).await;
        assert_eq!(boxes.saved(), new_pair(), "with_code={with_code}");
        boxes.close().await;
    }
}

// ---- from here on the tests use what the switch itself added ----

#[tokio::test]
async fn a_confirmed_switch_leaves_one_pairing_and_nothing_of_the_old_box() {
    let mut boxes = Boxes::paired(false).await;
    std::fs::write(boxes.path().join("first-contact-armed.json"), b"{}").unwrap();
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(boxes.saved(), new_pair());
    assert_eq!(boxes.state().status_snapshot().box_switch, None);
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)], "its protected items are removed once");
    assert_eq!(device::load_record(&boxes.store()).unwrap(), device::Record { public_key: registered().public_key, ..Default::default() },
        "the old box's registration is not shown as the new one's");
    assert!(!boxes.path().join("first-contact-armed.json").exists());
    boxes.no_trace_of(OLD);
    // A later tunnel keeps its files in the usual place.
    assert_eq!(live_feed_socket(&boxes.state()).await, 404);
    assert_eq!(std::fs::read_dir(boxes.path().join("remote-access")).unwrap().count(), 1);
    boxes.restart().await;
    boxes.in_use(NEW).await;
    assert_eq!(boxes.state().status_snapshot().box_switch, None);
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)], "and never again");
    boxes.close().await;
}

#[tokio::test]
async fn words_that_differ_or_a_cancel_go_back_to_the_old_box() {
    let boxes = Boxes::paired(true).await;
    std::fs::write(boxes.path().join("first-contact-armed.json"), b"{}").unwrap();
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    assert_eq!(boxes.state().status_snapshot().box_switch, Some("pending"));
    assert_eq!(boxes.state().status_snapshot().node_id, Some(node(NEW)));
    let fresh = device::Record { public_key: registered().public_key, ..Default::default() };
    assert_eq!(device::load_record(&boxes.store()), Some(fresh.clone()), "not registered at the new box");
    // The new box's own pending request is not the old box's either.
    device::save_record(&boxes.store(), &device::Record { key_id: Some("n".repeat(32)), ..fresh }).unwrap();
    keep_old_box(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    boxes.in_use(OLD).await;
    assert_eq!(boxes.state().status_snapshot().box_switch, Some("undone"));
    assert_eq!(boxes.saved(), old_pair());
    assert_eq!(device::load_record(&boxes.store()), Some(registered()));
    assert!(boxes.path().join("first-contact-armed.json").exists(), "a one-use approval of the old box is still marked");
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(NEW)], "nothing is kept for the box that was not confirmed");
    boxes.no_trace_of(NEW);
    // Asked again it does nothing, and forgetting still forgets.
    keep_old_box(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    assert_eq!(boxes.saved(), old_pair());
    remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
    assert!(remote_access::load_persisted(boxes.path()).unwrap().is_none());
    assert_eq!(boxes.state().status_snapshot().box_switch, None);
    boxes.close().await;
}

#[tokio::test]
async fn the_words_approved_and_the_new_access_answered_settle_the_switch() {
    let mut boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    // Not approved: nothing is settled by asking.
    assert!(add_device::complete_second_join(&boxes.state()).await.is_err());
    assert_eq!(boxes.saved(), old_pair());
    boxes.new.provisional.store(false, Ordering::SeqCst);
    add_device::complete_second_join(&boxes.state()).await.unwrap();
    assert_eq!(boxes.saved(), new_pair());
    assert_eq!(boxes.state().status_snapshot().box_switch, None);
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)]);
    boxes.no_trace_of(OLD);
    boxes.restart().await;
    boxes.in_use(NEW).await;
    assert!(!add_device::has_second_ticket(&boxes.state()), "the comparison is over");
    boxes.close().await;
}

#[tokio::test]
async fn a_second_new_link_starts_from_the_old_box_again() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    boxes.new.refuse(true, 0);
    assert!(boxes.switch().await.is_err());
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    assert_eq!(device::load_record(&boxes.store()), Some(registered()));
    boxes.close().await;
}

// Every point at which the app can be stopped, as the files it leaves behind, then a start.
#[cfg(unix)]
#[tokio::test]
async fn a_stop_between_any_two_steps_leaves_one_whole_pairing() {
    const STOPS: [(&str, bool); 11] = [
        ("the folder is made", false), ("the note is written", false), ("the new link is written", false),
        ("the new record is written", false), ("the registration is set aside", false),
        ("the folder is renamed", true), ("the old box is listed", true), ("the record is moved", true),
        ("the link is moved", true), ("the note is gone", true), ("the folder is gone", true),
    ];
    for (stop, (name, decided)) in STOPS.into_iter().enumerate() {
        println!("stopped after {name}");
        let mut boxes = Boxes::paired(false).await;
        // The new pairing as the new box completed it: its link without the code, its id for this app.
        let done = tempfile::tempdir().unwrap();
        remote_access::import_pairing_link(done.path(), &boxes.next).unwrap();
        let path = done.path().join("remote-access/descriptor.json");
        let mut saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        saved.as_object_mut().unwrap().remove("code");
        std::fs::write(&path, serde_json::to_vec(&saved).unwrap()).unwrap();
        let record = std::fs::read_to_string(boxes.store().join("pairing.json")).unwrap();
        let new_record = done.path().join("pairing.json");
        device::write_private(&new_record, record.replace(&"1".repeat(32), &"2".repeat(32)).as_bytes()).unwrap();
        let remote = boxes.path().join("remote-access");
        let from = remote.join(if decided { "switch-confirmed" } else { "switch-next" });
        std::fs::create_dir(&from).unwrap();
        let copy = |from: PathBuf, to: PathBuf| { std::fs::create_dir_all(to.parent().unwrap()).unwrap(); std::fs::copy(from, to).unwrap(); };
        let note = serde_json::json!({"old_node": node(OLD), "new_node": node(NEW), "device": registered()});
        if (1..9).contains(&stop) { device::write_private(&from.join("switch.json"), &serde_json::to_vec(&note).unwrap()).unwrap(); }
        if stop >= 2 { copy(done.path().join("remote-access/descriptor.json"), if stop < 8 { from.join("remote-access/descriptor.json") } else { remote.join("descriptor.json") }); }
        if stop >= 3 { copy(new_record.clone(), if stop < 7 { from.join("app-client/pairing.json") } else { boxes.store().join("pairing.json") }); }
        if stop >= 4 { fresh_registration(&boxes.state(), &boxes.store()); }
        if stop >= 6 { remote_access::save_left_boxes(boxes.path(), &[node(OLD)]).unwrap(); }
        if stop == 10 { std::fs::remove_dir_all(&from).unwrap(); }
        boxes.restart().await;
        boxes.in_use(if decided { NEW } else { OLD }).await;
        assert_eq!(boxes.saved(), if decided { new_pair() } else { old_pair() }, "stopped after {name}");
        let record = device::load_record(&boxes.store()).unwrap();
        assert_eq!(record.registered, !decided, "stopped after {name}");
        assert_eq!(boxes.state().status_snapshot().box_switch, (!decided && stop > 0).then_some("undone"), "stopped after {name}");
        let left = boxes.left.0.lock().unwrap().clone();
        assert_eq!(left, match stop { 0 => vec![], 1..5 => vec![node(NEW)], _ => vec![node(OLD)] }, "stopped after {name}");
        assert_eq!(std::fs::read_dir(&remote).unwrap().count(), 1, "stopped after {name}: only the link in use is kept");
        boxes.no_trace_of(if decided { OLD } else { NEW });
        boxes.close().await;
    }
}

// A phone that is locked when the old box's items are to go: they go at a later start.
#[tokio::test]
async fn protected_items_that_cannot_be_removed_now_are_removed_later() {
    let mut boxes = Boxes::paired(false).await;
    boxes.left.1.store(true, Ordering::SeqCst);
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(remote_access::left_boxes(boxes.path()).unwrap(), [node(OLD)]);
    boxes.left.1.store(false, Ordering::SeqCst);
    boxes.restart().await;
    boxes.in_use(NEW).await;
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)]);
    assert!(remote_access::left_boxes(boxes.path()).unwrap().is_empty());
    // Back at a box that is still listed: it is in use, so nothing of it goes.
    remote_access::save_left_boxes(boxes.path(), &[node(NEW)]).unwrap();
    forget_left_boxes(&boxes.state(), boxes.path());
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)]);
    boxes.close().await;
}

// The disk refuses the one step that decides: the new box does not get in, the old one is kept.
#[cfg(unix)]
#[tokio::test]
async fn a_switch_that_cannot_be_saved_keeps_the_old_box() {
    use std::os::unix::fs::PermissionsExt;
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    boxes.new.provisional.store(false, Ordering::SeqCst);
    let remote = boxes.path().join("remote-access");
    std::fs::set_permissions(&remote, std::fs::Permissions::from_mode(0o500)).unwrap();
    let settled = add_device::complete_second_join(&boxes.state()).await;
    std::fs::set_permissions(&remote, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(settled.is_err());
    assert_eq!(boxes.state().status_snapshot().box_switch, Some("pending"));
    assert_eq!(boxes.saved(), old_pair());
    keep_old_box(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    // And a link that cannot even be put aside changes nothing.
    boxes.new.provisional.store(true, Ordering::SeqCst);
    let before = boxes.files();
    std::fs::set_permissions(&remote, std::fs::Permissions::from_mode(0o500)).unwrap();
    let refused = remote_access::stage_switch(boxes.path(), &boxes.next, &remote_access::SwitchNote { old_node: node(OLD), new_node: node(NEW), device: None });
    std::fs::set_permissions(&remote, std::fs::Permissions::from_mode(0o700)).unwrap();
    // `restrict_dir` opens the folder again for its owner, so the link may be put aside after all.
    if refused.is_ok() { remote_access::drop_switch(boxes.path()).unwrap(); }
    assert_eq!(boxes.files(), before);
    boxes.close().await;
}

// The other way in (a link saved for the next start) never writes over a completed pairing.
#[tokio::test]
async fn import_does_not_write_over_a_completed_pairing() {
    let boxes = Boxes::paired(false).await;
    boxes.close().await;
    let before = boxes.saved();
    let error = remote_access_import_at(boxes.app.handle(), &boxes.state(), boxes.path(), &boxes.next).await.unwrap_err();
    assert!(error.to_string().contains("Nothing was changed."));
    assert_eq!(boxes.saved(), before);
    boxes.close().await;
}

// Cancel, or the page's own time limit, while the new box has not answered: its late yes changes nothing.
#[tokio::test]
async fn a_new_box_that_answers_after_cancel_does_not_get_in() {
    let boxes = Boxes::paired(true).await;
    let before = boxes.files();
    boxes.new.auth_delay_ms.store(400, Ordering::SeqCst);
    let (switched, ()) = tokio::join!(boxes.switch(), async {
        until("the new box is asked", || boxes.new.handshakes.load(Ordering::SeqCst) > 0).await;
        end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    });
    assert!(switched.is_err());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(boxes.state().status_snapshot().box_switch, None);
    assert!(boxes.state().status_snapshot().ready, "the old box was never left");
    assert_eq!(boxes.files(), before);
    // The same choice right after the switch began gives the old box back.
    boxes.new.auth_delay_ms.store(0, Ordering::SeqCst);
    boxes.switch().await.unwrap();
    end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    boxes.close().await;
}

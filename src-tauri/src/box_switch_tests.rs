//! A switch to another box keeps the old pairing until the new box is confirmed: whatever stops it
//! before that, the old box is the one in use and the one a start opens.
use super::*;

/// Which boxes were left for good, in order, and whether that is refused; the pins that are saved, and
/// whether saving is refused.
#[derive(Default)]
struct Left(std::sync::Mutex<Vec<String>>, AtomicBool, std::sync::Mutex<Vec<bitsov_app::home_node::BoxPin>>, AtomicBool);

impl bitsov_app::home_node::BoxPinStore for Left {
    fn read(&self, node: &str) -> Result<Option<bitsov_app::home_node::BoxPin>, remote_access::RemoteError> {
        Ok(self.2.lock().unwrap().iter().find(|pin| pin.node_id == node).cloned())
    }
    fn save(&self, pin: &bitsov_app::home_node::BoxPin) -> Result<(), remote_access::RemoteError> {
        if self.3.load(Ordering::SeqCst) { return Err(remote_access::RemoteError::Local("locked".into())); }
        let mut pins = self.2.lock().unwrap();
        pins.retain(|saved| saved.node_id != pin.node_id);
        pins.push(pin.clone());
        Ok(())
    }
    fn forget(&self, node: &str) -> Result<(), remote_access::RemoteError> {
        if self.1.load(Ordering::SeqCst) { return Err(remote_access::RemoteError::Local("locked".into())); }
        self.2.lock().unwrap().retain(|pin| pin.node_id != node);
        self.0.lock().unwrap().push(node.into());
        Ok(())
    }
}

const OLD: u8 = 42;
const NEW: u8 = 41;
const CODE: &str = "LCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCw";

fn code(seed: u8) -> String { remote_access::node_id_fingerprint(&node(seed)) }
fn node(seed: u8) -> String { hex::encode(SigningKey::from_bytes(&[seed; 32]).verifying_key().as_bytes()) }

/// As `ticket_for`, for a second device: four words are compared before it has any right.
fn four_word_ticket(endpoint: String) -> String { four_words_of(endpoint, NEW) }

fn four_words_of(endpoint: String, seed: u8) -> String {
    let link = ticket_for(endpoint, false, seed);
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
        device::save_blob(&boxes.store(), b"a key in the enclave").unwrap();
        device::save_record(&boxes.store(), &registered()).unwrap();
        boxes
    }
    fn state(&self) -> State<'_, NodeState> { self.app.state::<NodeState>() }
    fn path(&self) -> &Path { self.dir.path() }
    fn store(&self) -> PathBuf { self.path().join(PAIRING_STORE_DIR) }
    async fn switch(&self) -> Result<RemoteImportView, remote_access::ConnectionError> {
        // As the page does: a plain code is compared first, four words only afterwards.
        let link = remote_access::preview_pairing_link(&self.next).unwrap();
        let compared = (!link.second_device).then_some(link.node_id_fingerprint);
        connect_box_at(self.app.handle(), &self.state(), self.path(), &self.next, compared.as_deref()).await
    }
    fn step(&self) -> Option<&'static str> { self.state().status_snapshot().box_switch }
    /// The person compared the code of this box and said yes.
    async fn yes(&self, seed: u8) -> Result<(), String> { confirm_box_at(&self.state(), self.path(), &code(seed)).await }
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
    let there = boxes.path().join("remote-access/switch-next/app-client");
    assert_eq!(device::load_record(&there), Some(fresh.clone()), "not registered at the new box");
    assert_eq!(device::load_record(&boxes.store()), Some(registered()), "and what is known of the old one is not touched");
    // The new box's own pending request is not the old box's either.
    device::save_record(&there, &device::Record { key_id: Some("n".repeat(32)), ..fresh }).unwrap();
    keep_old_box(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    boxes.in_use(OLD).await;
    assert_eq!(boxes.state().status_snapshot().box_switch, Some("undone"));
    assert_eq!(boxes.saved(), old_pair());
    assert_eq!(device::load_record(&boxes.store()), Some(registered()));
    assert!(boxes.path().join("first-contact-armed.json").exists(), "a one-use approval of the old box is still marked");
    assert!(boxes.left.0.lock().unwrap().is_empty(), "nothing was saved for the box that was not confirmed, and nothing is taken");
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
    // Approved on the computer is not enough: the person here has not said that the words match.
    assert!(add_device::complete_second_join(&boxes.state()).await.is_err());
    assert_eq!(boxes.saved(), old_pair());
    *boxes.state().add_device.lock().await = add_device::Setup::showing(["one", "two", "three", "four"]);
    for wrong in ["", "one two three five", &code(OLD)] {
        assert!(confirm_box_at(&boxes.state(), boxes.path(), wrong).await.is_err(), "a yes to {wrong:?} is none");
    }
    confirm_box_at(&boxes.state(), boxes.path(), "one two three four").await.unwrap();
    assert_eq!(boxes.saved(), old_pair(), "a yes without the approval is not enough either");
    add_device::complete_second_join(&boxes.state()).await.unwrap();
    assert_eq!(boxes.state().status_snapshot().saved_box.flatten().map(|saved| saved.code), Some(code(NEW)), "known at once");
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
    const STOPS: [(&str, bool); 14] = [
        ("the folder is made", false), ("the note is written", false), ("the new link is written", false),
        ("the new record is written", false), ("the registration there is written", false), ("the new box's pin is written", false),
        ("the folder is renamed", true), ("the old box is listed", true), ("the pin is moved", true), ("the record is moved", true),
        ("the registration is moved", true),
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
        let note = serde_json::json!({"old_node": node(OLD)});
        if (1..12).contains(&stop) { device::write_private(&from.join("switch.json"), &serde_json::to_vec(&note).unwrap()).unwrap(); }
        if stop >= 2 { copy(done.path().join("remote-access/descriptor.json"), if stop < 11 { from.join("remote-access/descriptor.json") } else { remote.join("descriptor.json") }); }
        if stop >= 3 { copy(new_record.clone(), if stop < 9 { from.join("app-client/pairing.json") } else { boxes.store().join("pairing.json") }); }
        let there = device::Record { public_key: registered().public_key, ..Default::default() };
        if stop >= 4 { device::save_record(&(if stop < 10 { from.join("app-client") } else { boxes.store() }), &there).unwrap(); }
        // Its pin is beside the new link before the step that decides, and stays until the store has it.
        let (key, signature) = box_proof_of(NEW);
        let endpoint = remote_access::parse_pairing_link(&boxes.next).unwrap().endpoint().to_owned();
        let pin = bitsov_app::home_node::BoxPin::verify(&node(NEW), &endpoint, &key, &signature).unwrap();
        if stop >= 5 { device::write_private(&(if stop < 8 { &from } else { &remote }).join("box-pin.json"), &serde_json::to_vec(&pin).unwrap()).unwrap(); }
        if stop >= 7 { remote_access::save_left_boxes(boxes.path(), &[node(OLD)]).unwrap(); }
        if stop == 13 { std::fs::remove_dir_all(&from).unwrap(); }
        boxes.restart().await;
        boxes.in_use(if decided { NEW } else { OLD }).await;
        assert_eq!(boxes.saved(), if decided { new_pair() } else { old_pair() }, "stopped after {name}");
        let record = device::load_record(&boxes.store()).unwrap();
        assert_eq!(record.registered, !decided, "stopped after {name}");
        assert_eq!(boxes.state().status_snapshot().box_switch, (!decided && stop > 0).then_some("undone"), "stopped after {name}");
        let left = boxes.left.0.lock().unwrap().clone();
        assert_eq!(left, if decided { vec![node(OLD)] } else { vec![] }, "stopped after {name}");
        let pins: Vec<_> = boxes.left.2.lock().unwrap().iter().map(|pin| pin.node_id.clone()).collect();
        assert_eq!(pins, if decided { vec![node(NEW)] } else { vec![] }, "stopped after {name}: the new box's pin");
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

// "Forget this box": its pin and what opens it go from the protected store with the link.
#[tokio::test]
async fn a_forgotten_box_keeps_nothing_in_the_protected_store() {
    use bitsov_app::home_node::{BoxPin, BoxPinStore};
    for (connected, locked) in [(true, false), (false, false), (false, true)] {
        let mut boxes = Boxes::paired(false).await;
        let (key, signature) = box_proof_of(OLD);
        let pin = BoxPin::verify(&node(OLD), "old.example:1", &key, &signature).unwrap();
        boxes.left.save(&pin).unwrap();
        if !connected { boxes.close().await; }
        boxes.left.1.store(locked, Ordering::SeqCst);
        remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
        assert!(remote_access::load_persisted(boxes.path()).unwrap().is_none());
        assert_eq!(boxes.left.read(&node(OLD)).unwrap().is_some(), locked, "connected={connected}, locked={locked}: its pin is still there");
        // A connection that Forget leaves open may save the pin once more; a locked store could not let go of it.
        boxes.left.1.store(false, Ordering::SeqCst);
        if connected { boxes.left.save(&pin).unwrap(); }
        if connected || locked {
            boxes.close().await;
            boxes.app = app_with_pins(boxes.left.clone());
            #[cfg(all(desktop, not(feature = "mobile"), unix))]
            bootstrap_node_at(boxes.app.handle(), boxes.path().to_path_buf()).await;
            #[cfg(not(all(desktop, not(feature = "mobile"), unix)))]
            let _ = connect_remote_at(&boxes.state(), boxes.path(), true).await;
            assert!(boxes.left.read(&node(OLD)).unwrap().is_none(), "connected={connected}, locked={locked}: gone at the next start");
        }
        assert!(remote_access::left_boxes(boxes.path()).unwrap().is_empty());
        boxes.close().await;
    }
}

// A no that comes while the new box's pin is being written comes before the yes is carried out: it wins.
#[tokio::test]
async fn a_no_while_the_pin_is_written_keeps_the_old_box() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    boxes.new.provisional.store(false, Ordering::SeqCst);
    boxes.yes(NEW).await.unwrap();
    NO_WHILE_SETTLING.lock().unwrap().push(boxes.path().to_path_buf());
    let settled = add_device::complete_second_join(&boxes.state()).await;
    assert!(settled.is_err(), "the no came first");
    assert_eq!(boxes.saved(), old_pair());
    assert!(end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await.kept);
    boxes.in_use(OLD).await;
    boxes.no_trace_of(NEW);
    boxes.close().await;
}

// The switch is decided, and the disk refuses a step after that. Until it is finished nothing is opened,
// neither the old box nor a mix of the two.
#[cfg(unix)]
#[tokio::test]
async fn a_decided_switch_that_cannot_be_finished_opens_no_box() {
    use std::os::unix::fs::PermissionsExt;
    let mut boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    boxes.new.provisional.store(false, Ordering::SeqCst);
    boxes.yes(NEW).await.unwrap();
    std::fs::set_permissions(boxes.store(), std::fs::Permissions::from_mode(0o500)).unwrap();
    let _ = add_device::complete_second_join(&boxes.state()).await;
    let link = remote_access::load_persisted(boxes.path());
    std::fs::set_permissions(boxes.store(), std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(link.is_err(), "it opened {:?}", link.unwrap().map(|link| link.node_id().to_owned()));
    // Finished at the next start: the new box, whole. The yes was not saved, so the code is compared again.
    boxes.restart().await;
    until("the code is to be compared", || boxes.state().status_snapshot().box_compare == Some(code(NEW))).await;
    boxes.yes(NEW).await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(boxes.saved(), new_pair());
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
    boxes.yes(NEW).await.unwrap();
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
    let refused = remote_access::stage_switch(boxes.path(), &boxes.next, &remote_access::SwitchNote { old_node: node(OLD) });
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

// ---- the person on this device decides ----

// A four-word code answered with ready-made access: a box this phone was paired with before, or one
// that wants in. No words came, so the code is compared, and only then is the old pairing replaced.
#[tokio::test]
async fn a_box_that_gives_access_at_once_waits_for_the_comparison() {
    for knows_this_app in [true, false] {
        let boxes = Boxes::paired(true).await;
        boxes.new.provisional.store(false, Ordering::SeqCst);
        boxes.new.already_paired.store(knows_this_app, Ordering::SeqCst);
        boxes.switch().await.unwrap();
        until("the code is to be compared", || boxes.step() == Some("compare")).await;
        drop(boxes.state().remote_recovery.lock().await);
        assert_eq!(boxes.saved(), old_pair(), "already_paired={knows_this_app}");
        let status = boxes.state().status_snapshot();
        assert_eq!((status.ready, status.box_compare), (false, Some(code(NEW))));
        assert_eq!(status.saved_box.flatten().map(|saved| saved.code), Some(code(OLD)));
        assert!(boxes.state().token.lock().unwrap().is_none(), "nothing is sent with its access meanwhile");
        // Asking again, as the page and the status poll do, settles nothing.
        status_poll(&boxes.state()).await;
        assert_eq!(boxes.saved(), old_pair());
        assert!(boxes.yes(OLD).await.is_err());
        boxes.yes(NEW).await.unwrap();
        boxes.in_use(NEW).await;
        assert_eq!(boxes.saved(), new_pair());
        assert_eq!(boxes.step(), None);
        boxes.close().await;
    }
}

#[tokio::test]
async fn a_no_after_ready_made_access_gives_the_old_box_back() {
    let boxes = Boxes::paired(true).await;
    boxes.new.provisional.store(false, Ordering::SeqCst);
    boxes.switch().await.unwrap();
    until("the code is to be compared", || boxes.step() == Some("compare")).await;
    assert_eq!(end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await, KeptBox { kept: true });
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    assert!(boxes.yes(NEW).await.is_err(), "a yes after the no is none");
    boxes.close().await;
}

// The words are approved on the computer and the new access is being read when the person says no.
#[tokio::test]
async fn a_no_while_the_switch_completes_stops_it() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    boxes.yes(NEW).await.unwrap();
    boxes.new.provisional.store(false, Ordering::SeqCst);
    boxes.new.identity_delay_ms.store(400, Ordering::SeqCst);
    let state = boxes.state();
    let (completed, answer) = tokio::join!(async {
        let _recovery = state.remote_recovery.lock().await;
        add_device::complete_second_join(&state).await
    }, async {
        tokio::time::sleep(Duration::from_millis(150)).await;
        end_box_switch(boxes.app.handle(), &state, boxes.path()).await
    });
    assert!(completed.is_err());
    assert_eq!(answer, KeptBox { kept: true });
    boxes.in_use(OLD).await;
    assert_eq!(boxes.saved(), old_pair());
    boxes.close().await;
}

#[tokio::test]
async fn a_no_that_comes_too_late_is_told_so() {
    let boxes = Boxes::paired(false).await;
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await, KeptBox { kept: false });
    assert_eq!(boxes.saved(), new_pair());
    assert!(boxes.state().status_snapshot().ready, "the confirmed box stays in use");
    // The next switch is its own: its no is not answered with this one's yes.
    boxes.tasks[0].abort();
    tokio::time::sleep(Duration::from_millis(20)).await;
    let back = ticket_for("127.0.0.1:1".into(), false, OLD);
    assert!(remote_access_connect_at(boxes.app.handle(), &boxes.state(), boxes.path(), &back).await.is_err());
    assert_eq!(end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await, KeptBox { kept: true });
    boxes.close().await;
}

// No password is typed for a box whose code nobody compared.
#[tokio::test]
async fn a_box_that_says_it_is_locked_is_compared_before_a_password_is_asked() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    boxes.state().home_locked.store(true, Ordering::SeqCst);
    assert_eq!((boxes.state().status_snapshot().locked, boxes.step()), (false, Some("compare")));
    assert_eq!(home_unlock::unlock(&boxes.state()).await.unwrap_err(), NOT_COMPARED);
    boxes.close().await;
}

// The registration of an earlier pairing is not the new one's: after Forget, and at the same box.
#[tokio::test]
async fn an_earlier_registration_never_stands_for_a_new_pairing() {
    let forgotten = Boxes::paired(true).await;
    remote_access_forget_at(&forgotten.state(), forgotten.path()).await.unwrap();
    assert!(!device::load_record(&forgotten.store()).unwrap().registered);
    device::save_record(&forgotten.store(), &registered()).unwrap();
    forgotten.switch().await.unwrap();
    until("the new box is provisional", || forgotten.state().status_snapshot().ready).await;
    assert!(!device::load_record(&forgotten.store()).unwrap().registered);
    assert!(do_device_key_status(&forgotten.state()).await.is_ok(), "the page can go on to the words");
    forgotten.close().await;

    // The box removed this phone and gives it a new four-word code.
    let boxes = Boxes::paired(false).await;
    boxes.old.provisional.store(true, Ordering::SeqCst);
    let endpoint = remote_access::load_persisted(boxes.path()).unwrap().unwrap().endpoint().to_owned();
    connect_box_at(boxes.app.handle(), &boxes.state(), boxes.path(), &four_words_of(endpoint, OLD), None).await.unwrap();
    until("the box waits for its words", || boxes.step() == Some("pending") && boxes.state().status_snapshot().ready).await;
    assert!(!device::load_record(&boxes.path().join("remote-access/switch-next/app-client")).unwrap().registered);
    assert!(do_device_key_status(&boxes.state()).await.unwrap().second_device);
    end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    assert_eq!(device::load_record(&boxes.store()), Some(registered()), "given back with the old pairing");
    boxes.close().await;
}

// A computer registered at its own box saves a four-word link for the next start: the words still come.
#[tokio::test]
async fn a_saved_link_does_not_inherit_the_registration_of_another_box() {
    let mut boxes = Boxes::paired(true).await;
    remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
    boxes.close().await;
    device::save_record(&boxes.store(), &registered()).unwrap();
    remote_access_import_at(boxes.app.handle(), &boxes.state(), boxes.path(), &boxes.next).await.unwrap();
    // A phone connects at once instead of at the next start.
    if cfg!(not(feature = "mobile")) { boxes.restart().await; }
    until("the new box is provisional", || { let now = boxes.state().status_snapshot(); now.ready && now.node_id == Some(node(NEW)) }).await;
    assert!(!device::load_record(&boxes.store()).unwrap().registered);
    boxes.close().await;
}

// The yes to the words comes first, then the approval: the page knows the new box at once, in both kinds of pairing.
#[tokio::test]
async fn the_box_is_known_as_soon_as_its_words_are_approved() {
    for first in [true, false] {
        let boxes = Boxes::paired(true).await;
        if first { remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap(); }
        boxes.switch().await.unwrap();
        until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
        drop(boxes.state().remote_recovery.lock().await);
        // As the join leaves it once the four words are on the page.
        boxes.state().box_switch_say.lock().unwrap().words = Some("one two three four".into());
        if !first { confirm_box_at(&boxes.state(), boxes.path(), "one two three four").await.unwrap(); }
        boxes.new.provisional.store(false, Ordering::SeqCst);
        add_device::complete_second_join(&boxes.state()).await.unwrap();
        assert_eq!(boxes.state().status_snapshot().saved_box.flatten().map(|saved| saved.code), Some(code(NEW)), "first={first}");
        assert_eq!(boxes.saved(), new_pair());
        boxes.close().await;
    }
}

// Back at a box that still lists this device's key: it is registered there, by the box's own word.
#[tokio::test]
async fn a_box_that_still_lists_this_key_is_believed() {
    let boxes = Boxes::paired(false).await;
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert!(!device::load_record(&boxes.store()).unwrap().registered);
    let id = device::key_id(&hex::decode(registered().public_key).unwrap());
    *boxes.new.device_keys.lock().unwrap() = Some(serde_json::json!({"node": "n", "client_id": "2".repeat(32), "device_keys": [{"key_id": id}]}));
    let binding = device_binding(&boxes.state()).await.unwrap();
    assert!(known_registration(&boxes.state(), &binding).unwrap().registered);
    assert!(device::load_record(&boxes.store()).unwrap().registered);
    boxes.close().await;
}

// The helper approves at the new box before the person here has said yes to the words. The box gives its
// rights at once; nothing of it can be read, sent or paid here until the switch is settled, and nothing
// that this device has with the old box is changed.
#[tokio::test]
async fn nothing_of_the_new_box_is_usable_before_the_switch_is_settled() {
    let boxes = Boxes::paired(true).await;
    let before = std::fs::read(boxes.store().join(device::RECORD_FILE)).unwrap();
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    let state = boxes.state();
    drop(state.remote_recovery.lock().await);
    state.box_switch_say.lock().unwrap().words = Some("one two three four".into());
    for approved in [false, true] {
        boxes.new.provisional.store(!approved, Ordering::SeqCst);
        refresh_paired(&state).await.unwrap();
        assert_eq!(state.ordinary_token().unwrap_err(), NOT_COMPARED, "approved={approved}");
        for path in ["/messages/conversations", "/pair/grant", "/payments/balance"] {
            assert_eq!(call_api(&state, reqwest::Method::GET, path, None).await.unwrap_err(), NOT_COMPARED, "approved={approved} {path}");
        }
        let post = call_api(&state, reqwest::Method::POST, "/pair/approval-request", Some(serde_json::json!({}))).await;
        assert_eq!(post.unwrap_err(), NOT_COMPARED);
        let sent = call_api(&state, reqwest::Method::POST, "/messages/compose", Some(serde_json::json!({"recipient": "ab"}))).await;
        assert_eq!(sent.unwrap_err(), NOT_COMPARED);
        // Who it is and this device's key there: that is how the words come.
        assert_eq!(fetch_node_id(&state).await.unwrap(), node(NEW));
        assert!(call_api(&state, reqwest::Method::GET, "/pair/device-keys", None).await.is_ok());
    }
    // A login behind the page finds the approval too, and does not open it either.
    finish_auth(&state, boxes.path()).await;
    assert!(state.ordinary_token().is_err());
    assert_eq!(*boxes.new.other_requests.lock().unwrap(), [String::new(); 0], "not one other request reached the new box");
    assert_eq!(std::fs::read(boxes.store().join(device::RECORD_FILE)).unwrap(), before, "this device at the old box, byte for byte");
    assert_eq!(boxes.saved(), old_pair());
    confirm_box_at(&state, boxes.path(), "one two three four").await.unwrap();
    add_device::complete_second_join(&state).await.unwrap();
    assert_eq!(boxes.saved(), new_pair());
    assert!(!device::load_record(&boxes.store()).unwrap().registered, "now it is what the new box knows of it");
    let settled = device::load_record(&boxes.store()).unwrap();
    device::save_record(&boxes.store(), &settled).expect("the store is the new box's, and open again");
    device::save_blob(&boxes.store(), b"a key made here later").unwrap();
    assert!(state.ordinary_token().unwrap().is_some());
    assert!(call_api(&state, reqwest::Method::GET, "/messages/conversations", None).await.is_ok());
    assert_eq!(*boxes.new.other_requests.lock().unwrap(), ["/api/v1/messages/conversations"]);
    boxes.close().await;
}

// Whatever goes wrong with this device's key at the new box, what is kept for the old one is the same,
// byte for byte, and Cancel gives that box back with this device registered.
#[tokio::test]
async fn no_failure_at_the_new_box_writes_over_what_the_old_one_knows() {
    let invalid = || device_error(device_key::DeviceKeyError::Invalid);
    // Named, never shown: the files hold keys.
    let changed = |now: &[(PathBuf, Vec<u8>)], before: &[(PathBuf, Vec<u8>)]| -> Vec<String> {
        now.iter().chain(before).filter(|one| !(now.contains(one) && before.contains(one)))
            .map(|(path, _)| path.file_name().unwrap().to_string_lossy().into_owned()).collect::<std::collections::BTreeSet<_>>().into_iter().collect()
    };
    let mut wrong = vec![];
    for failure in ["the new record is gone", "the new record is unreadable", "the key is refused when it signs",
        "the key is refused when it is read", "the key is another", "a new key is made", "the terms are accepted", "the request is withdrawn"] {
        let boxes = Boxes::paired(true).await;
        device::write_private(&boxes.store().join("device-key.public"), registered().public_key.as_bytes()).unwrap();
        let before = files(&boxes.store());
        boxes.switch().await.unwrap();
        until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
        let (state, store) = (boxes.state(), boxes.store());
        drop(state.remote_recovery.lock().await);
        let there = boxes.path().join("remote-access/switch-next/app-client");
        let record = there.join(device::RECORD_FILE);
        let public = |_: &[u8]| -> Result<[u8; device_key::PUBLIC_KEY_LEN], device_key::DeviceKeyError> { Err(device_key::DeviceKeyError::Invalid) };
        match failure {
            "the new record is gone" | "the new record is unreadable" => {
                if failure.ends_with("gone") { std::fs::remove_file(&record).unwrap(); } else { device::write_private(&record, b"broken").unwrap(); }
                // Made again, not registered, and beside the new link.
                let view = do_device_key_status(&state).await;
                if view.is_err() || device::load_record(&there).is_none_or(|made| made.registered || made.public_key != registered().public_key) {
                    wrong.push(format!("{failure}: not made again beside the new link"));
                }
            }
            "the key is refused when it signs" => { forget_invalid_signing_key(&store, &invalid()); }
            "the key is refused when it is read" => { let _ = local_key_with(&state, &store, public); }
            "the key is another" => { let _ = local_key_with(&state, &store, |_| Ok([4; device_key::PUBLIC_KEY_LEN])); }
            "a new key is made" => { let _ = device::save_blob(&store, b"another key"); }
            "the terms are accepted" => { let _ = state.acknowledge_trust(&node(NEW), true, false); }
            _ => { let _ = do_device_key_cancel(&state).await; }
        }
        let now = changed(&files(&store), &before);
        if !now.is_empty() { wrong.push(format!("{failure}: {now:?}")); }
        end_box_switch(boxes.app.handle(), &state, boxes.path()).await;
        boxes.in_use(OLD).await;
        let after = changed(&files(&store), &before);
        if !after.is_empty() { wrong.push(format!("{failure}, and Cancel: {after:?}")); }
        if device::load_record(&store) != Some(registered()) { wrong.push(format!("{failure}: not registered at the old box after Cancel")); }
        // It is the old box's again, and can be changed as before.
        if device::save_record(&store, &registered()).is_err() || device::save_blob(&store, b"another key").is_err() { wrong.push(format!("{failure}: still closed after Cancel")); }
        boxes.close().await;
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

// This computer's own box keeps its password beside the others: leaving a box never takes it.
#[cfg(all(desktop, not(feature = "mobile")))]
#[tokio::test]
async fn the_items_of_this_computers_own_box_are_never_removed() {
    for (binding, kept) in [(serde_json::to_vec(&node(OLD)).unwrap(), 0), (b"broken".to_vec(), 1)] {
        let boxes = Boxes::paired(false).await;
        device::write_private(&boxes.path().join("seed-password-node.json"), &binding).unwrap();
        boxes.switch().await.unwrap();
        boxes.in_use(NEW).await;
        assert!(boxes.left.0.lock().unwrap().is_empty());
        assert_eq!(remote_access::left_boxes(boxes.path()).unwrap().len(), kept, "asked again while it cannot be read");
        boxes.close().await;
    }
}

// The new box's pin is saved when it is confirmed, and not before: the same box may be there at another address.
#[test]
fn a_pin_waits_for_the_confirmation() {
    use bitsov_app::home_node::{BoxPin, BoxPinStore, HeldPins};
    let saved = Arc::new(SavedBoxPins::default());
    let (key, signature) = box_proof();
    let at = |endpoint: &str| BoxPin::verify(&node(OLD), endpoint, &key, &signature).unwrap();
    saved.save(&at("old.example:1")).unwrap();
    let held = HeldPins::new(saved.clone());
    assert!(held.read(&node(OLD)).unwrap().is_none());
    held.save(&at("new.example:1")).unwrap();
    assert_eq!(held.read(&node(OLD)).unwrap().unwrap().endpoint, "new.example:1");
    assert_eq!(saved.read(&node(OLD)).unwrap().unwrap().endpoint, "old.example:1");
    held.confirm().unwrap();
    assert_eq!(saved.read(&node(OLD)).unwrap().unwrap().endpoint, "new.example:1");
    held.save(&at("later.example:1")).unwrap();
    assert_eq!(saved.read(&node(OLD)).unwrap().unwrap().endpoint, "later.example:1");
}

// The pin is how a box that restarted locked is known. The store may refuse it just when the switch is
// settled (a phone that is locked): it is not lost, in this run and after a start, and saved when it can be.
#[tokio::test]
async fn a_pin_that_could_not_be_saved_is_kept_and_saved_later() {
    let known = |boxes: &Boxes| boxes.state().remote_descriptor.lock().unwrap().as_ref().unwrap().box_pin().unwrap().map(|pin| pin.node_id);
    let mut boxes = Boxes::paired(false).await;
    *boxes.new.box_proof.lock().unwrap() = Some(box_proof_of(NEW));
    boxes.left.3.store(true, Ordering::SeqCst);
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(boxes.saved(), new_pair());
    assert_eq!(known(&boxes), Some(node(NEW)), "still known in this run");
    assert_eq!(live_feed_socket(&boxes.state()).await, 404, "and each new way to the box is open");
    // From here on the box says nothing of it: what is known is what was kept.
    *boxes.new.box_proof.lock().unwrap() = None;
    boxes.restart().await;
    boxes.in_use(NEW).await;
    assert_eq!(known(&boxes), Some(node(NEW)), "and after a start");
    assert!(boxes.left.2.lock().unwrap().is_empty(), "the store refuses still");
    // The next connection saves it, and nothing waits any more.
    boxes.left.3.store(false, Ordering::SeqCst);
    connect_remote_at(&boxes.state(), boxes.path(), false).await.unwrap();
    assert_eq!(boxes.left.2.lock().unwrap().iter().map(|pin| pin.node_id.clone()).collect::<Vec<_>>(), [node(NEW)]);
    assert!(boxes.files().iter().all(|(path, _)| !path.ends_with("box-pin.json")));
    boxes.restart().await;
    boxes.in_use(NEW).await;
    assert_eq!(known(&boxes), Some(node(NEW)));
    boxes.close().await;
}

// The box in use is named from what is saved, also when it has not answered since the start.
#[tokio::test]
async fn the_saved_box_is_known_while_it_does_not_answer() {
    let mut boxes = Boxes::paired(false).await;
    boxes.tasks[0].abort();
    tokio::time::sleep(Duration::from_millis(20)).await;
    boxes.close().await;
    boxes.app = app_with_pins(boxes.left.clone());
    assert_eq!(boxes.state().status_snapshot().saved_box, None, "not read yet");
    let _ = tokio::time::timeout(Duration::from_millis(300), connect_remote_at(&boxes.state(), boxes.path(), true)).await;
    let status = boxes.state().status_snapshot();
    assert_eq!((status.node_id, status.saved_box), (None, Some(Some(SavedBox { code: code(OLD), name: None }))));
    remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
    assert_eq!(boxes.state().status_snapshot().saved_box, Some(None), "read, and there is none");
}

// ---- the same rule on every device and in every pairing ----

// A computer shows the code of the link in its form. For four words that is no comparison of words.
#[tokio::test]
async fn a_code_shown_with_a_four_word_link_is_no_yes_to_its_words() {
    for at_once in [true, false] {
        let boxes = Boxes::paired(true).await;
        boxes.new.provisional.store(!at_once, Ordering::SeqCst);
        connect_box_at(boxes.app.handle(), &boxes.state(), boxes.path(), &boxes.next, Some(&code(NEW))).await.unwrap();
        if at_once { until("the code is to be compared", || boxes.step() == Some("compare")).await; }
        else {
            until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
            boxes.new.provisional.store(false, Ordering::SeqCst);
            assert!(add_device::complete_second_join(&boxes.state()).await.is_err());
        }
        drop(boxes.state().remote_recovery.lock().await);
        assert_eq!(boxes.saved(), old_pair(), "at_once={at_once}");
        boxes.close().await;
    }
}

// "Words differ - Cancel" in the join itself, on any device: from there on nothing settles.
#[tokio::test]
async fn cancel_in_the_join_is_a_no_to_the_switch() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    boxes.yes(NEW).await.unwrap();
    // The answer to the cancel does not matter: the box may not even have the request.
    let _ = add_device::join(&boxes.state(), add_device::JoinInput::Cancel).await;
    assert_eq!(boxes.step(), Some("refused"));
    boxes.new.provisional.store(false, Ordering::SeqCst);
    assert!(add_device::complete_second_join(&boxes.state()).await.is_err());
    assert_eq!(boxes.saved(), old_pair());
    assert_eq!(end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await, KeptBox { kept: true });
    boxes.in_use(OLD).await;
    boxes.close().await;
}

// No box is saved. A four-word code answered with access is compared too, also after a restart, and a no leaves nothing.
#[tokio::test]
async fn a_first_pairing_without_words_is_compared() {
    for yes in [true, false] {
        let mut boxes = Boxes::paired(true).await;
        boxes.new.provisional.store(false, Ordering::SeqCst);
        remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
        boxes.switch().await.unwrap();
        until("the code is to be compared", || boxes.state().status_snapshot().box_compare == Some(code(NEW))).await;
        assert!(!boxes.state().status_snapshot().ready);
        boxes.restart().await;
        until("it still is after a restart", || boxes.state().status_snapshot().box_compare == Some(code(NEW))).await;
        let status = boxes.state().status_snapshot();
        assert_eq!((status.ready, status.phone_setup, status.saved_box, status.box_switch), (false, Some(true), Some(None), None));
        if yes {
            boxes.yes(NEW).await.unwrap();
            boxes.in_use(NEW).await;
            assert_eq!(boxes.saved(), new_pair());
            assert_eq!(boxes.state().status_snapshot().box_compare, None);
            assert_eq!(boxes.state().status_snapshot().saved_box.flatten().map(|saved| saved.code), Some(code(NEW)));
        } else {
            remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
            assert!(boxes.state().remote_proxy.lock().unwrap().is_none(), "left now, not at the next start");
            assert_eq!(boxes.state().status_snapshot().box_compare, None);
            assert!(remote_access::load_persisted(boxes.path()).unwrap().is_none());
        }
        boxes.close().await;
    }
}

// ---- open payments belong to one box ----

fn spend(boxes: &Boxes) -> PathBuf { boxes.path().join("app-spend") }
fn message(to: &str) -> serde_json::Value { serde_json::json!({"recipient": to, "is_room": false, "kind": 1}) }
/// A payment whose answer never came, and a paid message that was not delivered.
fn open_payments(dir: &Path, node: &str) -> (String, String) {
    let journal = Journal::open(dir).unwrap();
    let mut parked = journal.begin(node, "/messages/compose", &message(&"ab".repeat(32)), 1000).unwrap();
    parked.undelivered = Some(serde_json::from_value(serde_json::json!({"peer": "ab".repeat(32), "retry": false, "in_flight": false, "paid_msat": 1000})).unwrap());
    journal.park(&parked).unwrap();
    let slot = journal.begin(node, "/messages/compose", &message(&"cd".repeat(32)), 1000).unwrap();
    (slot.id, parked.id)
}
fn open_ids(dir: &Path, node: &str) -> (Option<String>, Vec<String>) {
    (spend_journal::read_pending(dir).unwrap().map(|p| p.id), spend_journal::read_parked(dir, Some(node)).unwrap().records.into_iter().map(|p| p.id).collect())
}
fn may_send(dir: &Path, node: &str) -> bool { // begins one and takes it back
    let journal = Journal::open(dir).unwrap();
    journal.begin(node, "/messages/compose", &message(&"ef".repeat(32)), 1000).map(|_| journal.clear().unwrap()).is_ok()
}

#[tokio::test]
async fn an_open_payment_of_the_old_box_waits_for_it_and_does_not_hold_the_new_one() {
    let boxes = Boxes::paired(false).await;
    let dir = spend(&boxes);
    assert!(!boxes.state().status_snapshot().open_payment);
    let (slot, parked) = open_payments(&dir, &node(OLD));
    assert!(boxes.state().status_snapshot().open_payment, "the question can say so");
    let before = std::fs::read(dir.join("spend-pending.json")).unwrap();
    boxes.switch().await.unwrap();
    boxes.in_use(NEW).await;
    assert_eq!(open_ids(&dir, &node(NEW)), (None, vec![]));
    assert!(!boxes.state().status_snapshot().open_payment);
    assert!(may_send(&dir, &node(NEW)), "the new box can pay");
    assert!(spend_journal::waits_for(&dir, &node(OLD)));
    assert!(!may_send(&dir, &node(OLD)), "not for the old box before they are back");
    // Paired with the old box again: it is there, as it was, and holds.
    let journal = Journal::open(&dir).unwrap();
    journal.keep_for(&node(OLD)).unwrap();
    drop(journal);
    assert_eq!(open_ids(&dir, &node(OLD)), (Some(slot), vec![parked]));
    assert_eq!(std::fs::read(dir.join("spend-pending.json")).unwrap(), before);
    assert!(!may_send(&dir, &node(OLD)), "never paid again by a new send");
    assert!(!spend_journal::waits_for(&dir, &node(OLD)));
    boxes.close().await;
}

// The outcome at the old box is not known. The same invoice is not paid once more by the new one.
#[test]
fn an_invoice_open_at_the_old_box_is_not_paid_by_the_new_one() {
    let invoice = act::TEST_INVOICE_1000;
    let hash = act::invoice_amount(invoice).unwrap().payment_hash;
    for how in ["approval", "request id", "neither"] {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path().join("app-spend");
        let journal = Journal::open(&dir).unwrap();
        let body = serde_json::json!({"bolt11": invoice, "max_routing_fee_msat": 5000});
        let mut old = journal.begin(&node(OLD), "/payments/pay", &body, 6000).unwrap();
        match how {
            "approval" => { old.target = Some(spend_journal::Target::Payment { hash: hash.clone() }); old.request_hash = "x".into(); }
            "request id" => { old.direct = Some(spend_journal::DirectRequest { request_id: "r".into(), path: "/payments/pay".into(), body: body.clone() }); old.request_hash = "x".into(); }
            _ => {}
        }
        // The first two as the version before kept them: known by what they hold, not by `pays`.
        if how != "neither" { old.pays = None; }
        journal.save(&old).unwrap();
        journal.keep_for(&node(NEW)).unwrap();
        let error = journal.begin(&node(NEW), "/payments/pay", &body, 6000).unwrap_err();
        assert!(error.message.contains(&code(OLD)), "{how}: {}", error.message);
        assert!(spend_journal::read_pending(&dir).unwrap().is_none(), "{how}: nothing begun");
        drop(journal);
        assert!(may_send(&dir, &node(NEW)), "{how}: everything else goes");
    }
}

// The same for everything else that costs money: whatever the new box would pay a second time, asked for
// again with another key, another fee or another file id, is refused, and the box that may have paid is named.
#[test]
fn nothing_open_at_the_old_box_is_paid_again_by_the_new_one() {
    use serde_json::json;
    let (to, ln, file) = ("cd".repeat(32), format!("02{}", "ab".repeat(32)), |id: &str| format!("/files/{id}/send"));
    let text = |room: bool, text: &str, fee: u64| json!({"recipient": to, "is_room": room, "kind": 1, "plaintext": text, "max_routing_fee_msat": fee});
    let keysend = |sat: u64, id: &str| json!({"dest_pubkey": ln, "amount_msat": sat * 1000, "memo": null, "request_id": id});
    let page = |path: &str, fee: u64| json!({"node_id": to, "path": path, "max_total_msat": fee});
    let sent = |hash: &str, fee: u64| json!({"recipient": to, "host_file": hash, "max_total_msat": fee});
    let bill = |id: &str| json!({"bolt11": act::TEST_INVOICE_1000, "request_id": id});
    let (compose, pay) = ("/messages/compose".to_string(), "/payments/keysend".to_string());
    // What it is, its route and body at the old box, the same again at the new one, and something else that goes.
    let cases = [
        ("a message", compose.clone(), text(false, "hi", 5), compose.clone(), text(false, "hi", 6), text(false, "hello", 5)),
        ("a room message", compose.clone(), text(true, "hi", 5), compose.clone(), text(true, "hi", 6), text(true, "hello", 5)),
        ("a keysend", pay.clone(), keysend(5, "a"), pay.clone(), keysend(5, "b"), keysend(6, "b")),
        ("an invoice", "/payments/pay".into(), bill("a"), "/payments/pay".into(), bill("b"), json!({"bolt11": "another", "request_id": "b"})),
        ("a file", file("1"), sent("aa", 5), file("2"), sent("aa", 6), sent("bb", 5)),
        ("a page", "/browse/fetch".into(), page("/a", 5), "/browse/fetch".into(), page("/a", 6), page("/b", 5)),
    ];
    let mut wrong = vec![];
    for (what, path, first, path_again, again, other) in &cases {
        // As a send with an operation of its box, without one, saved by a version before this one, and paid but not delivered.
        for how in ["plain", "with an operation", "of the version before", "undelivered"] {
            // It kept nothing to know these by: all that is known is that one of them may be paid.
            let unknown = how == "of the version before" && ["a file", "a page", "a room message"].contains(what);
            let operation = match how {
                "plain" => None,
                _ if unknown => None,
                "undelivered" | "with an operation" if *what != "a message" => continue,
                _ if *what == "a message" => Some((spend_journal::new_operation_id().unwrap(), spend_journal::operation(first))),
                _ => None,
            };
            let folder = tempfile::tempdir().unwrap();
            let dir = folder.path().join("app-spend");
            let journal = Journal::open(&dir).unwrap();
            let mut old = journal.begin_operation(&node(OLD), path, first, 6000, operation.clone()).unwrap();
            if how == "of the version before" {
                let mut value = serde_json::to_value(&old).unwrap();
                value.as_object_mut().unwrap().remove("pays");
                old = serde_json::from_value(value).unwrap();
                if operation.is_none() && !unknown { old.direct = Some(spend_journal::DirectRequest { request_id: "a".into(), path: path.clone(), body: first.clone() }); }
                journal.save(&old).unwrap();
            }
            if how == "undelivered" {
                old.undelivered = Some(serde_json::from_value(json!({"peer": to, "retry": true, "in_flight": false, "paid_msat": 1000, "op": old.op})).unwrap());
                // As the version before kept one that went without an operation: known by this alone.
                let mut value = serde_json::to_value(&old).unwrap();
                value.as_object_mut().unwrap().remove("pays");
                value["op"] = json!(null);
                old = serde_json::from_value(value).unwrap();
                journal.park(&old).unwrap();
            }
            journal.keep_for(&node(NEW)).unwrap();
            let operation = operation.map(|(_, op)| (spend_journal::new_operation_id().unwrap(), op));
            match journal.begin_operation(&node(NEW), path_again, again, 6000, operation) {
                Err(e) if e.code == "not_dispatched" && e.message.contains(&code(OLD)) => {}
                Err(e) => wrong.push(format!("{what}, {how}: refused, but not said why: {}", e.message)),
                Ok(_) => { wrong.push(format!("{what}, {how}: paid again")); journal.clear().unwrap(); }
            }
            if spend_journal::read_pending(&dir).unwrap().is_some() { wrong.push(format!("{what}, {how}: something was begun")); continue; }
            match journal.begin(&node(NEW), path_again, other, 6000) {
                Ok(_) if unknown => { wrong.push(format!("{what}, {how}: the app cannot know this is another")); journal.clear().unwrap(); }
                Err(e) if unknown && e.message.contains("cannot tell") => {}
                Ok(_) => journal.clear().unwrap(),
                Err(e) => wrong.push(format!("{what}, {how}: something else is held too: {}", e.message)),
            }
            // The box that may have paid holds it as before.
            journal.keep_for(&node(OLD)).unwrap();
            assert_eq!(serde_json::to_value(journal.pending().unwrap().or_else(|| journal.parked(&node(OLD)).unwrap().records.pop()).unwrap()).unwrap()["id"], old.id.as_str());
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

// The way on: the person lets go of the one thing that is held, after its box is gone. Nothing else is freed,
// and back at that box its record is there and holds as before.
#[test]
fn what_another_box_holds_can_be_let_go_by_the_person() {
    use serde_json::json;
    let folder = tempfile::tempdir().unwrap();
    let dir = folder.path().join("app-spend");
    let (slot, parked) = open_payments(&dir, &node(OLD));
    let journal = Journal::open(&dir).unwrap();
    journal.keep_for(&node(NEW)).unwrap();
    let (paid, open) = (message(&"ab".repeat(32)), message(&"cd".repeat(32)));
    let begin = |body: &serde_json::Value| journal.begin(&node(NEW), "/messages/compose", body, 1000).map(|p| { journal.clear().unwrap(); p.id });
    for (body, id, words) in [(&paid, &parked, "may still deliver it"), (&open, &slot, "a new code from it")] {
        let held = begin(body).unwrap_err();
        assert_eq!((held.code, held.reason.as_deref(), held.pending_id.as_ref()), ("not_dispatched", Some("another_box"), Some(id)));
        assert!(held.message.contains(words) && held.message.contains(&code(OLD)), "{}", held.message);
    }
    assert!(journal.let_go("something else").is_err());
    journal.let_go(&parked).unwrap();
    begin(&paid).expect("the person let go of it");
    assert_eq!(begin(&open).unwrap_err().pending_id, Some(slot.clone()), "that one alone");
    assert!(journal.let_go(&parked).is_err(), "it holds nothing any more");
    drop(journal);
    let journal = Journal::open(&dir).unwrap();
    assert!(journal.begin(&node(NEW), "/messages/compose", &paid, 1000).is_ok(), "also after a restart");
    journal.clear().unwrap();
    journal.keep_for(&node(OLD)).unwrap();
    assert_eq!(open_ids(&dir, &node(OLD)), (Some(slot), vec![parked]));
    assert!(!journal.begin(&node(OLD), "/messages/compose", &paid, 1000).is_ok());
    // Also when the app cannot tell what it was for, or cannot read it: everything goes again, and it stays on disk.
    for how in ["unknown", "broken slot", "broken parked", "one missing"] {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path().join("app-spend");
        open_payments(&dir, &node(OLD));
        let journal = Journal::open(&dir).unwrap();
        if how == "unknown" {
            let mut old = journal.pending().unwrap().unwrap();
            old.pays = None;
            journal.save(&old).unwrap();
        }
        if how == "one missing" { journal.clear().unwrap(); }
        journal.keep_for(&node(NEW)).unwrap();
        let place = std::fs::read_dir(dir.join("other-boxes")).unwrap().next().unwrap().unwrap().path();
        let one = std::fs::read_dir(place.join("parked")).unwrap().next().unwrap().unwrap().path();
        match how {
            "broken slot" => std::fs::write(place.join("spend-pending.json"), b"broken").unwrap(),
            "broken parked" => std::fs::write(one, b"broken").unwrap(),
            "one missing" => std::fs::remove_file(one).unwrap(),
            _ => {}
        }
        let before = files(&place);
        let send = |body: serde_json::Value| journal.begin(&node(NEW), "/messages/compose", &body, 1000).map(|_| journal.clear().unwrap());
        let held = send(message(&"ef".repeat(32))).expect_err(how);
        assert_eq!((held.code, held.reason.as_deref()), ("not_dispatched", Some("another_box")), "{how}");
        assert!(held.message.contains("cannot tell"), "{how}: {}", held.message);
        assert!(held.message.contains(&code(OLD)), "{how}: {}", held.message);
        journal.let_go(&held.pending_id.unwrap()).unwrap();
        send(message(&"ef".repeat(32))).unwrap_or_else(|e| panic!("{how}: {}", e.message));
        // What can still be read holds the same thing as before.
        if how == "broken slot" { assert!(send(message(&"ab".repeat(32))).is_err(), "{how}: the paid one is known"); }
        assert!(before.iter().all(|file| files(&place).contains(file)), "{how}: changed on disk");
        // Another fault is another question.
        std::fs::write(place.join("parked").join(format!("{}.json", "9".repeat(64))), b"broken").unwrap();
        assert!(send(json!({"recipient": "ee".repeat(32), "is_room": false, "kind": 1})).is_err(), "{how}: a new fault");
        let held = send(message(&"ef".repeat(32))).unwrap_err();
        journal.let_go(&held.pending_id.unwrap()).unwrap();
        std::fs::write(place.join("spend-pending.json"), b"broken in another way").unwrap();
        assert!(send(message(&"ef".repeat(32))).is_err(), "{how}: a new fault in the one that was open");
    }
}

// A record that only waiting made free keeps its operation: its box may still carry it out.
#[test]
fn a_message_the_old_box_may_still_carry_out_is_not_dropped() {
    for proven in [false, true] {
        let folder = tempfile::tempdir().unwrap();
        let journal = Journal::open(&folder.path().join("app-spend")).unwrap();
        let text = message(&"cd".repeat(32));
        let mut old = journal.begin_operation(&node(OLD), "/messages/compose", &text, 1000, Some((spend_journal::new_operation_id().unwrap(), spend_journal::operation(&text)))).unwrap();
        (old.resumable, old.non_dispatch_proven) = (true, proven);
        journal.save(&old).unwrap();
        journal.keep_for(&node(NEW)).unwrap();
        assert_eq!(journal.begin(&node(NEW), "/messages/compose", &text, 1000).is_ok(), proven, "proven={proven}");
    }
}

// Forget while a new box waits for its words. Nobody confirmed it: it is left, and nothing of either box stays.
#[tokio::test]
async fn forget_during_a_switch_leaves_the_new_box_too() {
    let boxes = Boxes::paired(true).await;
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    drop(boxes.state().remote_recovery.lock().await);
    assert_eq!(boxes.step(), Some("pending"));
    assert_eq!(remote_access::linked_boxes(boxes.path()), [node(OLD), node(NEW)]);
    remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
    assert!(boxes.state().remote_proxy.lock().unwrap().is_none(), "still connected to a box nobody confirmed");
    assert!(boxes.state().node_id.lock().unwrap().is_none() && boxes.state().token.lock().unwrap().is_none());
    assert_eq!(boxes.step(), None);
    let mut left = boxes.left.0.lock().unwrap().clone();
    left.sort(); left.dedup();
    let mut both = vec![node(OLD), node(NEW)];
    both.sort();
    assert_eq!(left, both, "whose items were taken from the protected store");
    assert!(remote_access::load_persisted(boxes.path()).unwrap().is_none());
    assert!(remote_access::left_boxes(boxes.path()).unwrap().is_empty());
}

// A link this version cannot read whole still names its box.
#[tokio::test]
async fn a_box_whose_link_cannot_be_read_is_forgotten_whole() {
    let mut boxes = Boxes::paired(false).await;
    boxes.close().await;
    // Opened again: only the file knows which box it was.
    boxes.app = app_with_pins(boxes.left.clone());
    let link = boxes.path().join("remote-access").join("descriptor.json");
    let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&link).unwrap()).unwrap();
    value["v"] = 250.into();
    std::fs::write(&link, value.to_string()).unwrap();
    assert!(remote_access::load_persisted(boxes.path()).is_err());
    remote_access_forget_at(&boxes.state(), boxes.path()).await.unwrap();
    assert_eq!(*boxes.left.0.lock().unwrap(), [node(OLD)]);
}

// A record of another box that cannot be read may be of anything.
#[test]
fn an_unreadable_record_of_another_box_holds_every_payment() {
    for parked in [false, true] {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path().join("app-spend");
        open_payments(&dir, &node(OLD));
        let journal = Journal::open(&dir).unwrap();
        journal.keep_for(&node(NEW)).unwrap();
        let place = std::fs::read_dir(dir.join("other-boxes")).unwrap().next().unwrap().unwrap().path();
        let file = if parked { std::fs::read_dir(place.join("parked")).unwrap().next().unwrap().unwrap().path() } else { place.join("spend-pending.json") };
        std::fs::write(file, b"broken").unwrap();
        assert!(journal.begin(&node(NEW), "/messages/compose", &message(&"ef".repeat(32)), 1000).is_err(), "parked={parked}");
        assert!(journal.pending().unwrap().is_none());
    }
}

#[tokio::test]
async fn a_no_leaves_the_open_payment_where_it_is() {
    let boxes = Boxes::paired(true).await;
    let dir = spend(&boxes);
    open_payments(&dir, &node(OLD));
    let before = files(&dir);
    boxes.switch().await.unwrap();
    until("the new box shows its words", || boxes.state().status_snapshot().ready).await;
    end_box_switch(boxes.app.handle(), &boxes.state(), boxes.path()).await;
    boxes.in_use(OLD).await;
    assert_eq!(files(&dir), before);
    boxes.close().await;
}

// Stopped between any two records, in both directions: until it is finished nobody can pay, and the
// next sign-in finishes it with every record in its place.
#[test]
fn a_stop_while_open_payments_change_place_never_frees_a_payment() {
    let (a, b) = (node(OLD), node(NEW));
    for stop in ["aside_parked", "aside_slot", "back_parked", "back_slot"] {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path().join("app-spend");
        let (slot, parked) = open_payments(&dir, &a);
        let keep = |node: &str, stop: Option<&'static str>| {
            spend_journal::STOP_AT.with(|s| s.set(stop));
            let kept = Journal::open(&dir).unwrap().keep_for(node);
            spend_journal::STOP_AT.with(|s| s.set(None));
            kept
        };
        let aside = stop.starts_with("aside");
        if !aside { keep(&b, None).unwrap(); }
        let (to, other) = if aside { (&b, &a) } else { (&a, &b) };
        assert!(keep(to, Some(stop)).is_err(), "{stop}");
        assert!(spend_journal::needs_own_records(&dir, to) || (aside && stop == "aside_slot"), "{stop}: known to be unfinished");
        if !aside { assert!(spend_journal::waits_for(&dir, to), "{stop}: the sign-in to its box does not go on without them"); }
        // The other box may be the one signed in to next.
        keep(other, None).unwrap();
        keep(to, None).unwrap();
        keep(&a, None).unwrap();
        assert_eq!(open_ids(&dir, &a), (Some(slot), vec![parked]), "{stop}");
        assert!(!may_send(&dir, &a), "{stop}");
    }
}

#[test]
fn a_record_without_a_payment_is_dropped_and_an_unreadable_one_holds() {
    let folder = tempfile::tempdir().unwrap();
    let dir = folder.path().join("app-spend");
    let journal = Journal::open(&dir).unwrap();
    let mut free = journal.begin(&node(OLD), "/messages/compose", &message(&"cd".repeat(32)), 1000).unwrap();
    free.resumable = true;
    journal.save(&free).unwrap();
    assert!(!spend_journal::has_open_payment(&dir));
    journal.keep_for(&node(NEW)).unwrap();
    assert!(!dir.join("spend-pending.json").exists() && !spend_journal::waits_for(&dir, &node(OLD)));
    // The same beside a parked one: that comes back alone, with the mark that holds an older app.
    let (_, parked) = { drop(journal); open_payments(&dir, &node(OLD)) };
    let journal = Journal::open(&dir).unwrap();
    let mut free = journal.pending().unwrap().unwrap();
    free.resumable = true;
    journal.save(&free).unwrap();
    journal.keep_for(&node(NEW)).unwrap();
    journal.keep_for(&node(OLD)).unwrap();
    assert_eq!(open_ids(&dir, &node(OLD)), (None, vec![parked]));
    assert!(dir.join("spend-pending.json").exists());
    journal.keep_for(&node(NEW)).unwrap();
    std::fs::write(dir.join("spend-pending.json"), b"broken").unwrap();
    assert!(journal.keep_for(&node(NEW)).is_err());
    drop(journal);
    assert!(spend_journal::needs_own_records(&dir, &node(NEW)) && spend_journal::has_open_payment(&dir));
    assert_eq!(std::fs::read(dir.join("spend-pending.json")).unwrap(), b"broken");
}

// This box's own record cannot come back: the sign-in stops there, and nothing is paid without it.
#[cfg(unix)]
#[tokio::test]
async fn a_box_is_not_used_without_its_own_open_payment() {
    use std::os::unix::fs::PermissionsExt;
    let mut boxes = Boxes::paired(false).await;
    let dir = spend(&boxes);
    let (slot, _) = open_payments(&dir, &node(OLD));
    Journal::open(&dir).unwrap().keep_for(&node(NEW)).unwrap();
    boxes.close().await;
    let others = dir.join("other-boxes");
    std::fs::set_permissions(&others, std::fs::Permissions::from_mode(0o000)).unwrap();
    boxes.restart().await;
    assert!(!boxes.state().status_snapshot().ready);
    std::fs::set_permissions(&others, std::fs::Permissions::from_mode(0o700)).unwrap();
    boxes.restart().await;
    boxes.in_use(OLD).await;
    assert_eq!(open_ids(&dir, &node(OLD)).0, Some(slot));
    boxes.close().await;
}

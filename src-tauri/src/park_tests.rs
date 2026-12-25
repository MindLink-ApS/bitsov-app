// A paid, booked, undelivered message holds only its own contact (`parked/`).
// Included in `control_act_tests`: its helpers are used as they are.

use std::sync::atomic::AtomicUsize;

fn parked_dir(node: &Fake) -> PathBuf { node._dir.path().join("app-spend").join("parked") }

fn parked_ids(node: &Fake) -> Vec<String> {
    spend_journal(&node.state).unwrap().parked(OWN).unwrap().records.into_iter().map(|p| p.id).collect()
}

/// The slot file as it is on disk, the sentinel included.
fn slot_raw(node: &Fake) -> Option<serde_json::Value> {
    std::fs::read(journal_file(node)).ok().map(|b| serde_json::from_slice(&b).unwrap())
}

fn peer(n: u8) -> String { format!("{n:02x}").repeat(32) }

fn row(node: &Fake, id: &str) -> Option<budget::Entry> {
    with_book(&node.state, false, |b| Ok(b.ledger.iter().rev().find(|e| e.id == id).cloned())).unwrap()
}

/// A asleep: the record is parked, the slot holds the sentinel, the row is settled.
#[tokio::test]
async fn a_paid_booked_undelivered_first_attempt_parks() {
    let (node, _ops, record) = a_asleep().await;
    assert!(slot(&node).is_none());
    assert_eq!(parked_ids(&node), [record.id.clone()]);
    assert_eq!(slot_raw(&node).unwrap()["id"], "parked-v2:1");
    let r = row(&node, record.charge_id()).unwrap();
    assert!(r.settled && Some(r.msat) == record.accounting_msat);
}

#[tokio::test]
async fn park_then_other_recipient_sends_and_clears_only_its_own() {
    let (node, _ops, record) = a_asleep().await;
    let receipt = do_message_send(&node.state, C, false, "hi B", 14000, None).await.unwrap();
    assert!(receipt.delivered);
    assert_eq!(serde_json::to_value(pending(&node).unwrap()).unwrap(), serde_json::to_value(&record).unwrap(), "A's record is untouched");
    assert_eq!(parked_ids(&node), [record.id.clone()]);
}

/// P1-1: an ordinary send's clear() must leave the sentinel while anything is parked.
#[tokio::test]
async fn clear_after_other_send_leaves_sentinel_while_parked_exists() {
    let (node, _ops, _) = a_asleep().await;
    for text in ["hi B", "again B"] {
        do_message_send(&node.state, C, false, text, 14000, None).await.unwrap();
        let raw = slot_raw(&node).expect("the slot file is never absent while a record is parked");
        assert_eq!(raw["id"], "parked-v2:1");
        assert_eq!(raw["over_budget"], true);
        assert!(raw["operation_id"].is_null());
    }
}

#[tokio::test]
async fn park_then_same_recipient_new_text_holds_zero_posts() {
    let (node, _ops, record) = a_asleep().await;
    let before = (whole_book(&node), node.posts().len());
    for to in [A.to_string(), A.to_ascii_uppercase(), format!(" {A} ")] {
        for text in ["gm", "something else"] {
            let err = do_message_send(&node.state, &to, false, text, 14000, None).await.unwrap_err();
            assert_eq!((err.code, err.message.as_str()), ("not_dispatched", spend_journal::HELD_FOR_CONTACT), "{to} {text}");
        }
    }
    assert_eq!((whole_book(&node), node.posts().len()), before, "nothing posted or booked");
    assert_eq!(parked_ids(&node), [record.id]);
}

/// Every way a new record is made meets the fence: begin (porch), begin_operation
/// (every money_post_with send) and unsaved (pay once), and pay once's preflight.
#[tokio::test]
async fn every_sender_path_hits_fence_for() {
    let (node, _ops, _) = a_asleep().await;
    let journal = spend_journal(&node.state).unwrap();
    let compose = |to: &str, kind: u64, room: bool| serde_json::json!({"recipient": to, "kind": kind, "is_room": room, "plaintext": "x"});
    let cases: Vec<(&str, serde_json::Value, Option<&str>)> = vec![
        ("/messages/compose", compose(C, 1, false), None),
        ("/messages/compose", compose(C, 400, false), None),
        ("/messages/compose", compose(C, 401, false), None),
        ("/messages/compose", compose(C, 403, false), None),
        ("/messages/compose", compose(C, 404, false), None),
        ("/messages/compose", compose(A, 1, false), Some(spend_journal::HELD_FOR_CONTACT)),
        ("/messages/compose", compose(A, 400, false), Some(spend_journal::HELD_FOR_CONTACT)),
        ("/messages/compose", compose("0e1f2a3b-0000-4000-8000-000000000000", 1, true), Some(spend_journal::HELD_BY_UNDELIVERED)),
        ("/messages/compose", compose(C, 1, true), Some(spend_journal::HELD_BY_UNDELIVERED)),
        ("/payments/pay", serde_json::json!({"invoice": "lnbc1"}), Some(spend_journal::HELD_BY_UNDELIVERED)),
        ("/payments/keysend", serde_json::json!({"destination": C}), Some(spend_journal::HELD_BY_UNDELIVERED)),
        (porch::ROUTE, serde_json::json!({"node_id": C}), Some(spend_journal::HELD_BY_UNDELIVERED)),
        ("/files/send", serde_json::json!({"recipient": C}), Some(spend_journal::HELD_BY_UNDELIVERED)),
    ];
    for (path, body, refused) in cases {
        let begun = journal.begin_operation(OWN, path, &body, 1000, None).map(|_| ());
        // A record begun here holds no payment; free the slot for the next check.
        if journal.pending().unwrap().is_some() { journal.free_slot().unwrap(); }
        let unsaved = journal.unsaved(OWN, path, &body, 1000).map(|_| ());
        for (how, got) in [("begin", begun), ("unsaved", unsaved)] {
            match refused {
                None => assert!(got.is_ok(), "{how} {path} {body}: {got:?}"),
                Some(words) => {
                    let e = got.unwrap_err();
                    assert_eq!((e.code, e.message.as_str()), ("not_dispatched", words), "{how} {path} {body}");
                }
            }
        }
    }
    drop(journal);
    let held = pay_once::before_asking(&node.state, "x").err().expect("pay once is held before anything is asked");
    assert_eq!(ActionError::from(held).message, spend_journal::HELD_BY_UNDELIVERED);
}

/// Deliver again for a parked record: found under the money lock, the same
/// operation, the row booked at park untouched; a send to B holding the lock
/// first is waited for, and the two never share the slot.
#[tokio::test]
async fn retry_of_parked_finds_it_inside_the_lock_and_other_send_cannot_interleave() {
    let (node, ops, record) = a_asleep().await;
    let booked = row(&node, record.charge_id()).unwrap();
    let (arrived, release) = pause_points::arm(&node.state.api_base, "before_dispatch");
    let (to_b, receipt) = tokio::join!(do_message_send(&node.state, C, false, "hi B", 14000, None), async {
        tokio::time::timeout(Duration::from_secs(10), arrived.notified()).await.expect("B's send reached its POST");
        // Read from the snapshot: B's send holds the journal.
        assert_ne!(slot_raw(&node).unwrap()["id"], serde_json::json!(record.id), "B's record holds the slot");
        let again = do_message_retry(&node.state, A, "gm", None);
        tokio::pin!(again);
        tokio::select! {
            _ = &mut again => panic!("Deliver again must wait for the money lock"),
            _ = tokio::time::sleep(Duration::from_millis(100)) => {}
        }
        release.notify_one();
        again.await
    });
    to_b.unwrap();
    let receipt = receipt.unwrap();
    assert!(receipt.delivered);
    let ids = op_ids(&node);
    assert_eq!(ids.len(), 3);
    assert_eq!(ids[2], record.operation_id, "the same operation, never a new one");
    assert_eq!(ops.lock().unwrap().pays, 2, "A once, B once");
    assert_eq!(row(&node, record.charge_id()).unwrap().paid, booked.paid, "the parked row's evidence is kept");
    assert!(pending(&node).is_none() && slot_raw(&node).is_none() && parked_ids(&node).is_empty());
}

/// A retry refused before it pays: the record is parked again exactly as it was.
#[tokio::test]
async fn retry_refused_before_paying_leaves_p_parked() {
    let (routes, ops) = ops_node();
    { let mut n = ops.lock().unwrap(); n.script = vec![("paid", false)]; n.settled_incomplete = true; }
    let composes = Arc::new(AtomicUsize::new(0));
    let c = composes.clone();
    let mut node = fake(AuthMode::Local, Arc::new(move |m, p, b| {
        if p == "/messages/compose" && c.fetch_add(1, Ordering::SeqCst) == 1 {
            return (400, serde_json::json!({"code": "not_dispatched", "error": "not now"}).to_string());
        }
        routes(m, p, b)
    }));
    node.state.spend_timeout = Duration::from_millis(60);
    spend_advance(&node.state, true).await.unwrap();
    do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
    let record = pending(&node).unwrap();
    let file = parked_dir(&node).join(format!("{}.json", record.id));
    let bytes = std::fs::read(&file).unwrap();
    assert_eq!(do_message_retry(&node.state, A, "gm", None).await.unwrap_err().code, "not_dispatched");
    assert_eq!(std::fs::read(&file).unwrap(), bytes, "the parked copy is untouched");
    assert!(slot(&node).is_none());
    assert_eq!(slot_raw(&node).unwrap()["id"], "parked-v2:1");
    do_message_send(&node.state, C, false, "hi B", 14000, None).await.unwrap();
}

/// A retry that ends undelivered again stays in the slot (no re-park): it holds
/// everything, as before.
#[tokio::test]
async fn retry_undelivered_again_stays_in_slot() {
    let (routes, ops) = ops_node();
    { let mut n = ops.lock().unwrap(); n.script = vec![("paid", false)]; n.settled_incomplete = true; }
    let composes = Arc::new(AtomicUsize::new(0));
    let c = composes.clone();
    let mut node = fake(AuthMode::Local, Arc::new(move |m, p, b| {
        if p == "/messages/compose" && c.fetch_add(1, Ordering::SeqCst) == 1 {
            let id = serde_json::from_str::<serde_json::Value>(b).unwrap()["operation_id"].clone();
            return (502, serde_json::json!({"error": "payment settled but send did not complete", "code": "payment_settled_send_incomplete",
                "amount_msat": 0, "operation_id": id, "state": "paid", "payment_hash": OP_HASH, "accepted": false, "retry_allowed": true}).to_string());
        }
        routes(m, p, b)
    }));
    node.state.spend_timeout = Duration::from_millis(60);
    spend_advance(&node.state, true).await.unwrap();
    do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
    let record = pending(&node).unwrap();
    assert_eq!(do_message_retry(&node.state, A, "gm", None).await.unwrap_err().code, "payment_settled_undelivered");
    assert_eq!(slot(&node).unwrap().id, record.id, "back in the slot");
    assert!(parked_ids(&node).is_empty(), "its older copy is never listed while the slot holds it");
    assert_eq!(do_message_send(&node.state, C, false, "hi B", 14000, None).await.unwrap_err().code, "spend_unknown");
    drop(ops);
}

#[tokio::test]
async fn dismiss_parked_ends_only_it() {
    let (node, _ops, record) = a_asleep().await;
    let booked = whole_book(&node);
    do_spend_dismiss_undelivered(&node.state, &record.id).unwrap();
    assert!(pending(&node).is_none() && slot_raw(&node).is_none());
    assert_eq!(std::fs::read_dir(parked_dir(&node)).unwrap().count(), 0);
    assert_eq!(whole_book(&node), booked, "nothing booked again");
    assert_eq!(ledger_record(&node, record.operation_id.as_ref().unwrap())["state"], "settled");
    assert_eq!(do_spend_dismiss_undelivered(&node.state, &record.id).unwrap_err().code, "retry_unavailable");
}

/// After a restart the page learns the parked record from a check.
#[tokio::test]
async fn check_with_empty_slot_names_the_parked_record() {
    let (node, _ops, record) = a_asleep().await;
    let state = state_of(&node);
    let err = do_spend_reconcile(&state).await.unwrap_err();
    assert_eq!((err.code, err.pending_id.as_deref()), ("undelivered_pending", Some(record.id.as_str())));
    assert_eq!(parked_ids(&node), [record.id]);
}

#[tokio::test]
async fn watch_then_press_deliver() {
    let (node, ops, record) = a_asleep().await;
    let booked = whole_book(&node);
    box_delivers(&ops, record.operation_id.as_ref().unwrap());
    let (mut rx, task) = watching(state_of(&node));
    let (said, told) = heard(&mut rx).await;
    task.abort();
    assert_eq!((said.unwrap().as_str(), told.as_str()), (DELIVERED_BY_BOX, record.id.as_str()));
    assert!(pending(&node).is_none() && slot_raw(&node).is_none());
    let posts = node.posts().len();
    assert_eq!(do_message_retry(&node.state, A, "gm", None).await.unwrap_err().code, "retry_unavailable");
    assert_eq!(node.posts().len(), posts, "nothing sent");
    assert_eq!(whole_book(&node), booked, "booked once");
}

#[tokio::test]
async fn press_deliver_then_watch() {
    let (node, ops, record) = a_asleep().await;
    do_message_retry(&node.state, A, "gm", None).await.unwrap();
    assert!(pending(&node).is_none());
    let (mut rx, task) = watching(state_of(&node));
    tokio::time::sleep(Duration::from_millis(300)).await;
    task.abort();
    assert!(rx.try_recv().is_err(), "nothing left to tell");
    assert_eq!(ops.lock().unwrap().pays, 1);
    assert_eq!(ledger_record(&node, record.operation_id.as_ref().unwrap())["state"], "settled");
}

/// P2-1: a book write long after keeps the parked record's settled row.
#[tokio::test]
async fn parked_b_row_survives_a_book_write_after_two_days() {
    let (node, _ops, record) = a_asleep().await;
    with_book(&node.state, true, |b| {
        for e in b.ledger.iter_mut() { e.at_ms = e.at_ms.saturating_sub(2 * 24 * 3600 * 1000); }
        Ok(())
    }).unwrap();
    do_message_send(&node.state, C, false, "hi B", 14000, None).await.unwrap();
    let r = row(&node, record.charge_id()).expect("kept while parked");
    assert!(r.settled && Some(r.msat) == record.accounting_msat);
    // Once it ends, the next book write may let it go into the week's total.
    do_spend_dismiss_undelivered(&node.state, &record.id).unwrap();
    do_message_send(&node.state, C, false, "and again", 14000, None).await.unwrap();
    assert!(row(&node, record.charge_id()).is_none());
}

/// P2-3: a parked record of another box identity holds everything and is never touched.
#[tokio::test]
async fn parked_of_other_identity_holds_all_and_never_books() {
    let (node, _ops, record) = a_asleep().await;
    let other = peer(0x22);
    let state = restarted(&node);
    *state.node_id.lock().unwrap() = Some(other.clone());
    let journal = spend_journal(&state).unwrap();
    let e = journal.begin_operation(&other, "/messages/compose", &serde_json::json!({"recipient": C, "is_room": false, "kind": 1}), 1000, None).unwrap_err();
    assert_eq!(e.message, spend_journal::HELD_FOREIGN, "it says what to do");
    drop(journal);
    assert!(do_spend_reconcile(&state).await.is_err());
    assert_eq!(do_spend_dismiss_undelivered(&state, &record.id).unwrap_err().code, "retry_unavailable");
    assert_eq!(budget_view(&state).unwrap().open_record, Some(String::new()));
    // 543 P2-2: no card the page could only fail to stop.
    assert_eq!(budget_view(&state).unwrap().parked, Some(vec![]), "another box's record is not listed");
    assert_eq!(parked_ids(&node), [record.id], "kept, for its own box");
}

/// One more than six stays in the slot and holds everything, as before.
#[tokio::test]
async fn seventh_parked_holds_globally() {
    let (node, _ops) = ops_fake(|n| { n.script = vec![("paid", false); 7]; n.settled_incomplete = true; });
    spend_advance(&node.state, true).await.unwrap();
    for n in 0..7u8 {
        let err = do_message_send(&node.state, &peer(0xd0 + n), false, "gm", 14000, None).await.unwrap_err();
        assert_eq!(err.code, "payment_settled_undelivered", "{n}: {}", err.message);
    }
    assert_eq!(parked_ids(&node).len(), spend_journal::MAX_PARKED);
    assert!(slot(&node).is_some(), "the seventh stays in the slot");
    assert_eq!(do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap_err().code, "spend_unknown");
}

#[tokio::test]
async fn damaged_parked_file_holds_all_and_is_kept() {
    let (node, _ops, _) = a_asleep().await;
    let bad = parked_dir(&node).join(format!("{}.json", "0f".repeat(32)));
    std::fs::write(&bad, "not a record").unwrap();
    let err = do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap_err();
    assert_eq!((err.code, err.message.as_str()), ("not_dispatched", spend_journal::HELD_UNREADABLE));
    assert!(bad.exists());
    assert_eq!(budget_view(&node.state).unwrap().open_record, Some(String::new()));
}

#[tokio::test]
async fn close_charge_never_runs_on_a_parked_copy() {
    let (node, _ops, record) = a_asleep().await;
    let before = whole_book(&node);
    for paid in [record.accounting_msat, Some(1), None] {
        assert!(close_charge(&node.state, record.charge_id(), paid, record.target.as_ref()).is_err());
    }
    assert_eq!(whole_book(&node), before);
}

/// Kinds that never park: they stay in the slot and hold everything.
#[tokio::test]
async fn only_paid_booked_undelivered_first_attempts_park() {
    let (node, _ops, record) = a_asleep().await;
    let journal = spend_journal(&node.state).unwrap();
    assert!(!journal.may_park(&record, OWN).unwrap(), "one per contact");
    let mut fresh = record.clone();
    fresh.undelivered.as_mut().unwrap().peer = C.into();
    assert!(journal.may_park(&fresh, OWN).unwrap(), "another contact may park");
    type Edit = fn(&mut spend_journal::Pending);
    for (what, edit) in [
        ("over budget", (|p: &mut spend_journal::Pending| p.over_budget = true) as Edit),
        ("in flight", |p| p.undelivered.as_mut().unwrap().in_flight = true),
        ("not accounted", |p| p.accounting_msat = None),
        ("evidence", |p| p.evidence_reservation_msat = Some(1)),
        ("approval payment", |p| p.approval_op = Some("x".into())),
        ("a call", |p| p.operation_record.as_mut().unwrap().kind = "call_offer".into()),
        ("no operation record", |p| p.operation_record = None),
        ("unbudgeted", |p| p.budgeted = false),
        ("no operation id", |p| p.operation_id = None),
        ("resumable", |p| p.resumable = true),
        ("another box", |p| p.node_id = peer(0x33)),
    ] {
        let mut p = fresh.clone();
        edit(&mut p);
        assert!(!journal.may_park(&p, OWN).unwrap(), "{what}");
    }
}

/// B1/B2: a stop between the parked copy and the slot's sentinel: the slot wins.
#[tokio::test]
async fn crash_between_park_file_and_slot_clear() {
    for step in ["park_file", "park_scratch"] {
        spend_journal::STOP_AT.with(|s| s.set(Some(step)));
        let (node, _ops) = ops_fake(|n| { n.script = vec![("paid", false)]; n.settled_incomplete = true; });
        spend_advance(&node.state, true).await.unwrap();
        let err = do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
        spend_journal::STOP_AT.with(|s| s.set(None));
        assert_eq!(err.code, "payment_settled_undelivered", "{step}");
        let record = slot(&node).expect("still in the slot");
        assert!(parked_ids(&node).is_empty(), "{step}: a copy of the slot's record is the slot's");
        assert_eq!(do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap_err().code, "spend_unknown", "{step}");
        do_spend_dismiss_undelivered(&node.state, &record.id).unwrap();
        assert!(slot_raw(&node).is_none(), "{step}");
        assert!(std::fs::read_dir(parked_dir(&node)).unwrap().all(|e| e.unwrap().file_name().to_string_lossy().ends_with(".next")), "{step}");
        do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap();
    }
}

/// B3-B5, and a stop between dropping the older copy and freeing the slot, at
/// each point: a record that ended (settled) never comes back as undelivered
/// after a restart; one copy, one settlement.
#[tokio::test]
async fn crash_after_swap_in_before_unpark_delete() {
    // A lost Deliver again: the slot holds it in flight, its older copy waits behind.
    let (node, ops, record) = a_asleep().await;
    ops.lock().unwrap().drop_next = true;
    assert_eq!(do_message_retry(&node.state, A, "gm", None).await.unwrap_err().code, "spend_unknown");
    assert!(slot(&node).unwrap().undelivered.unwrap().in_flight);
    assert!(parked_ids(&node).is_empty(), "the older copy is never listed");
    assert!(parked_dir(&node).join(format!("{}.json", record.id)).exists());
    // It did arrive. The check ends it, stopping after the older copy is dropped.
    box_delivers(&ops, record.operation_id.as_ref().unwrap());
    for stop in [Some("shadow_dropped"), None] {
        spend_journal::STOP_AT.with(|s| s.set(stop));
        let said = do_spend_reconcile(&restarted(&node)).await;
        spend_journal::STOP_AT.with(|s| s.set(None));
        assert!(!parked_dir(&node).join(format!("{}.json", record.id)).exists(), "{stop:?}: the older copy goes first");
        assert!(parked_ids(&node).is_empty(), "{stop:?}");
        if stop.is_some() { assert!(said.is_err()); assert!(slot(&node).is_some(), "the slot still has it"); }
        else { said.unwrap(); }
    }
    let state = restarted(&node);
    assert_eq!(do_spend_reconcile(&state).await.unwrap(), NO_PENDING_SPEND, "it never comes back as undelivered");
    assert_eq!(ledger_record(&node, record.operation_id.as_ref().unwrap())["state"], "settled");
    assert_eq!(ops.lock().unwrap().pays, 1);
}

/// The same with another record still parked: the stop between dropping the
/// copy and writing the sentinel leaves the other parked and fenced.
#[tokio::test]
async fn crash_between_shadow_drop_and_sentinel_keeps_the_other_parked() {
    let (node, ops) = ops_fake(|n| { n.script = vec![("paid", false), ("paid", false)]; n.settled_incomplete = true; });
    spend_advance(&node.state, true).await.unwrap();
    do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
    do_message_send(&node.state, C, false, "gm", 14000, None).await.unwrap_err();
    let ids = parked_ids(&node);
    assert_eq!(ids.len(), 2);
    let first = spend_journal(&node.state).unwrap().parked(OWN).unwrap().records.remove(0);
    // Delivered again by a press; the clear stops after the copy is dropped.
    spend_journal::STOP_AT.with(|s| s.set(Some("shadow_dropped")));
    let pressed = do_message_retry(&node.state, &first.undelivered.as_ref().unwrap().peer, "gm", None).await;
    spend_journal::STOP_AT.with(|s| s.set(None));
    assert!(pressed.is_err());
    assert_eq!(parked_ids(&node).len(), 1, "only the other is parked");
    assert_eq!(slot(&node).unwrap().id, first.id, "the delivered one is still in the slot, settled");
    let state = restarted(&node);
    do_spend_reconcile(&state).await.unwrap();
    assert_eq!(slot_raw(&node).unwrap()["id"], "parked-v2:1");
    assert_eq!(parked_ids(&node).len(), 1);
    assert_eq!(ops.lock().unwrap().pays, 2);
}

/// C: the sentinel is a record the 630a8c6c struct reads, with every field the
/// older code checks set so that it refuses to send and never clears it. Its
/// twin under an ordinary id runs today's (unchanged) code for such a record.
#[tokio::test]
async fn sentinel_parses_with_the_old_struct_and_old_reconcile_refuses() {
    let (node, _ops, _) = a_asleep().await;
    let raw = slot_raw(&node).unwrap();
    // The 630a8c6c field list, exactly: no field was added to the record.
    let fields: std::collections::BTreeSet<&str> = ["id", "rollback_charge_id", "node_id", "request_hash", "max_msat", "target",
        "over_budget", "accounting_msat", "evidence_reservation_msat", "paid", "undelivered", "charge_id", "budgeted", "all_in",
        "operation_id", "dispatched_at", "op", "peer", "resumable", "non_dispatch_proven", "admission_resume", "compose_fee_msat",
        "first_contact_msat", "failure_final_on", "operation_record", "direct", "unpaid_release", "approval_op"].into();
    assert!(raw.as_object().unwrap().keys().all(|k| fields.contains(k.as_str())), "{raw}");
    let sentinel: spend_journal::Pending = serde_json::from_value(raw.clone()).unwrap();
    assert!(sentinel.over_budget && !sentinel.resumable && !sentinel.admission_resume);
    assert!(sentinel.operation_id.is_none() && sentinel.target.is_none() && sentinel.undelivered.is_none()
        && sentinel.accounting_msat.is_none() && sentinel.direct.is_none() && sentinel.approval_op.is_none()
        && sentinel.unpaid_release.is_none() && sentinel.evidence_reservation_msat.is_none());
    assert_eq!(sentinel.node_id, OWN);
    assert!(pay_once::watched(&sentinel).is_none(), "never asked about");
    // The twin, as an older app sees the sentinel: every send refused, the check never clears it.
    std::fs::remove_dir_all(parked_dir(&node)).unwrap();
    let mut twin = sentinel.clone();
    twin.id = "f".repeat(64);
    twin.request_hash = twin.id.clone();
    spend_journal(&node.state).unwrap().save(&twin).unwrap();
    let posts = node.posts().len();
    assert_eq!(do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap_err().code, "spend_unknown");
    assert_eq!(do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err().code, "spend_unknown");
    let said = do_spend_reconcile(&node.state).await.unwrap_err();
    assert!(said.message.contains("No node-issued receipt ID"), "{}", said.message);
    assert_eq!(do_spend_dismiss_undelivered(&node.state, &twin.id).unwrap_err().code, "spend_unknown");
    assert_eq!(slot(&node).unwrap().id, twin.id, "still there");
    assert_eq!(node.posts().len(), posts);
}

/// Two parked records, `a` first: A's and C's messages, neither delivered.
async fn two_parked() -> (Fake, Arc<Mutex<OpsNode>>, spend_journal::Pending, spend_journal::Pending) {
    let (node, ops) = ops_fake(|n| { n.script = vec![("paid", false), ("paid", false)]; n.settled_incomplete = true; });
    spend_advance(&node.state, true).await.unwrap();
    do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
    do_message_send(&node.state, C, false, "gm", 14000, None).await.unwrap_err();
    let parked = spend_journal(&node.state).unwrap().parked(OWN).unwrap().records;
    let of = |to: &str| parked.iter().find(|p| p.undelivered.as_ref().unwrap().peer == to).unwrap().clone();
    let (a, c) = (of(A), of(C));
    (node, ops, a, c)
}

/// 542 P2-1: a stop (or a full disk) between the two writes that end a parked
/// record never holds everybody for good: the next read heals it, and no
/// record that is still open loses its fence.
#[tokio::test]
async fn a_stop_while_a_parked_record_ends_heals_by_itself() {
    for (others, stop) in [(false, "parked_slot"), (true, "parked_slot"), (false, "parked_ended"), (true, "parked_ended")] {
        let (node, ops) = ops_fake(|n| { n.script = vec![("paid", false); 1 + others as usize]; n.settled_incomplete = true; });
        spend_advance(&node.state, true).await.unwrap();
        do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
        if others { do_message_send(&node.state, C, false, "gm", 14000, None).await.unwrap_err(); }
        let a = spend_journal(&node.state).unwrap().parked(OWN).unwrap().records.into_iter()
            .find(|p| p.undelivered.as_ref().unwrap().peer == A).unwrap();
        box_delivers(&ops, a.operation_id.as_ref().unwrap());
        spend_journal::STOP_AT.with(|s| s.set(Some(stop)));
        let _ = do_spend_reconcile(&node.state).await;
        spend_journal::STOP_AT.with(|s| s.set(None));
        // A still holds A until it is ended for good (one file more than counted, at most).
        assert!(!spend_journal(&node.state).unwrap().parked(OWN).unwrap().hold_all, "{stop} others={others}");
        // Not held for good: another contact can be written to at once.
        do_message_send(&node.state, &peer(0xd5), false, "hi", 14000, None).await.unwrap();
        // The open record (C's) keeps its fence.
        if others {
            let e = do_message_send(&node.state, C, false, "again", 14000, None).await.unwrap_err();
            assert_eq!(e.message, spend_journal::HELD_FOR_CONTACT);
        }
        // The next check ends A for good, once: ending it twice books nothing more.
        let booked = whole_book(&node);
        let _ = do_spend_reconcile(&node.state).await;
        let _ = do_spend_reconcile(&node.state).await;
        assert_eq!(whole_book(&node), booked, "{stop} others={others}: booked once");
        assert!(!parked_ids(&node).contains(&a.id), "{stop} others={others}");
        assert_eq!(ledger_record(&node, a.operation_id.as_ref().unwrap())["state"], "settled");
        assert_eq!(slot_raw(&node).map(|v| v["id"].clone()), others.then(|| serde_json::json!("parked-v2:1")), "{stop} others={others}");
    }
}

/// The count only guards against parked files that vanished: fewer files than it says holds.
#[tokio::test]
async fn a_vanished_parked_folder_holds_all() {
    let (node, _ops, _) = a_asleep().await;
    std::fs::remove_dir_all(parked_dir(&node)).unwrap();
    let e = do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap_err();
    assert_eq!(e.message, spend_journal::HELD_MISSING, "it names no file that is not there");
}

/// A file the app never writes (Finder's `.DS_Store`) is not a record.
#[tokio::test]
async fn a_stray_dot_file_in_parked_is_ignored() {
    let (node, _ops, record) = a_asleep().await;
    std::fs::write(parked_dir(&node).join(".DS_Store"), "x").unwrap();
    do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap();
    assert_eq!(parked_ids(&node), [record.id]);
}

/// 542 P2-2: every parked record is asked about in turn; one delivered ends
/// although an older one is still open.
#[tokio::test]
async fn two_parked_the_second_delivered_ends_without_the_first() {
    let (node, ops, a, c) = two_parked().await;
    box_delivers(&ops, c.operation_id.as_ref().unwrap());
    // One record per check: A first (still waiting), then C (delivered).
    let said = do_spend_reconcile(&node.state).await.unwrap_err();
    assert_eq!((said.code, said.pending_id.as_deref()), ("undelivered_pending", Some(a.id.as_str())));
    assert_eq!(do_spend_reconcile(&node.state).await.unwrap(), DELIVERED_BY_BOX);
    assert_eq!(parked_ids(&node), [a.id.clone()]);
    let said = do_spend_reconcile(&node.state).await.unwrap_err();
    assert_eq!((said.code, said.pending_id.as_deref()), ("undelivered_pending", Some(a.id.as_str())));
    do_message_send(&node.state, C, false, "hi again", 14000, None).await.unwrap();
}

/// The host's own watch tells the page about each record it ended, by its own
/// id, one request at a time and at the slow pace for the round.
#[tokio::test]
async fn the_watch_ends_a_later_parked_record_and_names_it() {
    let (node, ops, a, c) = two_parked().await;
    box_delivers(&ops, c.operation_id.as_ref().unwrap());
    let (mut rx, task) = watching(state_of(&node));
    let (said, told) = heard(&mut rx).await;
    assert_eq!((said.unwrap().as_str(), told.as_str()), (DELIVERED_BY_BOX, c.id.as_str()));
    tokio::time::sleep(Duration::from_millis(100)).await;
    task.abort();
    assert!(rx.try_recv().is_err(), "nothing told about A, still open");
    assert_eq!(parked_ids(&node), [a.id]);
}

/// 542 P2-3: the budget read names each parked record with what the page needs for its card.
#[tokio::test]
async fn the_budget_read_names_each_parked_record_for_its_card() {
    let (node, _ops, record) = a_asleep().await;
    let view = serde_json::to_value(budget_view(&restarted(&node)).unwrap()).unwrap();
    assert_eq!(view["parked"], serde_json::json!([{"id": record.id, "peer": A, "paid_msat": 2000}]));
    assert!(view["open_record"].is_null());
}

/// 542 P3-1: a Stop retrying that fails after the record came back to the slot
/// leaves the slot as it was: the record stays parked, holding only its contact.
/// Unix only: the failure is made with a read-only folder mode, which Windows does not have.
#[cfg(unix)]
#[tokio::test]
async fn a_failed_stop_leaves_the_record_parked() {
    let (node, _ops, record) = a_asleep().await;
    let (dir, node_id) = budget_dir(&node.state).unwrap();
    let blocker = budget::book_path(&dir, &node_id).with_extension("json.tmp");
    std::fs::create_dir(&blocker).unwrap();
    let ledger = journal_file(&node).parent().unwrap().join("ops").join(format!("{}.json", record.operation_id.as_ref().unwrap()));
    let before = std::fs::read(&ledger).unwrap();
    std::fs::set_permissions(ledger.parent().unwrap(), std::os::unix::fs::PermissionsExt::from_mode(0o500)).unwrap();
    let failed = do_spend_dismiss_undelivered(&node.state, &record.id);
    std::fs::set_permissions(ledger.parent().unwrap(), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    std::fs::remove_dir(&blocker).unwrap();
    assert!(failed.is_err());
    assert_eq!(std::fs::read(&ledger).unwrap(), before);
    assert!(slot(&node).is_none(), "nothing extra in the slot");
    assert_eq!(parked_ids(&node), [record.id.clone()]);
    do_message_send(&node.state, C, false, "hi", 14000, None).await.unwrap();
    do_spend_dismiss_undelivered(&node.state, &record.id).unwrap();
}

/// Two parked records on a box whose answers are counted: the operation ids
/// asked, in order. `answers`: false = the box fails every ask.
async fn two_parked_counted(answers: bool) -> (Fake, Arc<Mutex<OpsNode>>, spend_journal::Pending, spend_journal::Pending, Arc<Mutex<Vec<String>>>) {
    let (routes, ops) = ops_node();
    { let mut n = ops.lock().unwrap(); n.script = vec![("paid", false), ("paid", false)]; n.settled_incomplete = true; }
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let (seen, failing) = (asked.clone(), Arc::new(std::sync::atomic::AtomicBool::new(false)));
    let fail = failing.clone();
    let mut node = fake(AuthMode::Local, Arc::new(move |m, p, b| {
        if let Some(id) = p.strip_prefix("/messages/operations/").filter(|_| m == "GET") {
            seen.lock().unwrap().push(id.to_string());
            if fail.load(std::sync::atomic::Ordering::SeqCst) { return (503, "{}".into()); }
        }
        routes(m, p, b)
    }));
    node.state.spend_timeout = Duration::from_millis(60);
    spend_advance(&node.state, true).await.unwrap();
    do_message_send(&node.state, A, false, "gm", 14000, None).await.unwrap_err();
    do_message_send(&node.state, C, false, "gm", 14000, None).await.unwrap_err();
    let parked = spend_journal(&node.state).unwrap().parked(OWN).unwrap().records;
    let of = |to: &str| parked.iter().find(|p| p.undelivered.as_ref().unwrap().peer == to).unwrap().clone();
    let (a, c) = (of(A), of(C));
    failing.store(!answers, std::sync::atomic::Ordering::SeqCst);
    asked.lock().unwrap().clear();
    (node, ops, a, c, asked)
}

/// 543 P2-1: one check asks one parked record, so the money lock is held for
/// one request at a time; the next check asks the next one, then a new round.
#[tokio::test]
async fn one_check_asks_one_parked_record() {
    let (node, _ops, a, c, asked) = two_parked_counted(true).await;
    let op = |p: &spend_journal::Pending| p.operation_id.clone().unwrap();
    for _ in 0..3 { let _ = do_spend_reconcile(&node.state).await; }
    assert_eq!(*asked.lock().unwrap(), [op(&a), op(&c), op(&a)]);
}

/// The round stops at the first ask the box did not answer: the next check starts again at the oldest.
#[tokio::test]
async fn a_failed_ask_ends_the_round() {
    let (node, _ops, a, _c, asked) = two_parked_counted(false).await;
    for _ in 0..2 { let _ = do_spend_reconcile(&node.state).await; }
    let op = a.operation_id.clone().unwrap();
    assert_eq!(*asked.lock().unwrap(), [op.clone(), op]);
}

/// 543 P3: after the watch ends one record (or asks one still waiting) it asks
/// about the next at once, not a slow wait later.
#[tokio::test]
async fn the_watch_after_an_end_asks_the_next_at_once() {
    for first_waits in [false, true] {
    let (node, ops, a, c) = two_parked().await;
    if !first_waits { box_delivers(&ops, a.operation_id.as_ref().unwrap()); }
    box_delivers(&ops, c.operation_id.as_ref().unwrap());
    let state = state_of(&node);
    *state.ready.lock().unwrap() = true;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let slow = pay_once::Pace { slow: Duration::from_secs(60), ..QUICK };
    let task = tokio::spawn(async move { pay_once::watch(&state, slow, move |said, id, _| { let _ = tx.send((said, id.to_string())); }).await });
    let mut told = Vec::new();
    for _ in 0..if first_waits { 1 } else { 2 } {
        let (said, id) = tokio::time::timeout(Duration::from_secs(3), rx.recv()).await.expect("told at once").unwrap();
        assert_eq!(said.unwrap(), DELIVERED_BY_BOX);
        told.push(id);
    }
    task.abort();
    told.sort();
    let mut want = if first_waits { vec![c.id] } else { vec![a.id, c.id] };
    want.sort();
    assert_eq!(told, want);
    }
}

/// A parked record with no booked amount ends the round as a failed ask does:
/// the watch never asks again without a rest.
#[tokio::test]
async fn a_record_without_its_booking_ends_the_round() {
    let (node, _ops, a, c, asked) = two_parked_counted(true).await;
    let _ = do_spend_reconcile(&node.state).await;
    assert_eq!(*node.state.pay_watch.asked.lock().unwrap(), [a.id.clone()]);
    let file = parked_dir(&node).join(format!("{}.json", c.id));
    let mut v: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    v["accounting_msat"] = serde_json::Value::Null;
    std::fs::write(&file, serde_json::to_vec(&v).unwrap()).unwrap();
    assert!(do_spend_reconcile(&node.state).await.unwrap_err().message.contains(spend_journal::HELD_UNREADABLE));
    assert!(node.state.pay_watch.asked.lock().unwrap().is_empty(), "the round ended");
    assert_eq!(asked.lock().unwrap().len(), 1, "no request for it");
}

/// An ordinary clear ends the slot's own record: a sentinel alone, or nothing,
/// is never success, and the sentinel and the parked record stay as they were.
#[tokio::test]
async fn clearing_a_sentinel_or_nothing_is_not_success() {
    let (node, _ops, record) = a_asleep().await;
    let before = slot_raw(&node);
    assert!(spend_journal(&node.state).unwrap().clear().is_err(), "a sentinel is not a record of its own");
    assert_eq!(slot_raw(&node), before);
    assert_eq!(parked_ids(&node), [record.id.clone()]);
    do_spend_dismiss_undelivered(&node.state, &record.id).unwrap();
    assert!(slot_raw(&node).is_none());
    assert!(spend_journal(&node.state).unwrap().clear().is_err(), "clearing nothing is not success");
}

/// The open record becomes one of another box, and this one is signed in to its own.
fn moved_to_another_box(node: &Fake) -> String {
    let other = "e7".repeat(32);
    let file = journal_file(node);
    let mut record: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    record["node_id"] = serde_json::json!(other);
    std::fs::write(&file, serde_json::to_vec(&record).unwrap()).unwrap();
    let journal = spend_journal(&node.state).unwrap();
    journal.keep_for(OWN).unwrap();
    assert!(journal.pending().unwrap().is_none());
    remote_access::node_id_fingerprint(&other)
}

// Through the app's own commands: the answer was lost at another box, and the same press here sends nothing.
#[tokio::test]
async fn what_another_box_may_have_paid_is_not_sent_again_by_this_one() {
    let mut wrong = vec![];
    for what in ["message", "room", "keysend", "file"] {
        let inner = happy();
        let uploads = AtomicUsize::new(0);
        let node = fake(AuthMode::Local, Arc::new(move |m, p, b| {
            if m == "POST" && p == "/files" {
                // Every upload gets an id of its own, as at another box.
                let id = format!("0f8e2b7a-1c3d-4e5f-8a9b-{:012}", uploads.fetch_add(1, Ordering::SeqCst));
                return (200, serde_json::json!({"file_id": id, "size_bytes": 2, "blake3_hash": "bb"}).to_string());
            }
            if m == "POST" && (p == "/messages/compose" || p == "/payments/keysend" || p.ends_with("/send")) {
                return (502, r#"{"error":"payment unresolved; do not retry automatically","code":502}"#.into());
            }
            inner(m, p, b)
        }));
        all_in_node(&node);
        spend_advance(&node.state, true).await.unwrap();
        let ln = format!("02{}", "ab".repeat(32));
        let press = || async { match what {
            "message" => do_message_send(&node.state, A, false, "hi", 8_000, None).await.map(|_| ()),
            "room" => do_message_send(&node.state, ROOM, true, "hi", 13_000, Some(std::collections::HashMap::from([(A.into(), 7_000), (C.into(), 6_000)]))).await.map(|_| ()),
            "keysend" => do_payment_keysend(&node.state, &ln, 2_000, None, 7_000).await.map(|_| ()),
            _ => do_file_send(&node.state, A, "hi.txt", "text/plain", "aGk=", 8_000, None).await.map(|_| ()),
        } };
        let uploaded = || node.posts().iter().filter(|(p, _)| p == "/files").count();
        let paid = || node.posts().iter().filter(|(p, _)| p == "/messages/compose" || p == "/payments/keysend" || p.ends_with("/send")).count();
        let first = press().await.unwrap_err();
        assert!(["spend_unknown", "payment_unknown"].contains(&first.code), "{what}: {} {}", first.code, first.message);
        assert_eq!(paid(), 1, "{what}");
        assert!(node.posts().iter().all(|(_, b)| !b.to_string().contains("host_")), "{what}: what only the app keeps is not sent");
        let other = moved_to_another_box(&node);
        let again = press().await.unwrap_err();
        if paid() != 1 { wrong.push(format!("{what}: sent {} times", paid())); }
        else if !again.message.contains(&other) { wrong.push(format!("{what}: held, but not said why: {} {}", again.code, again.message)); }
        if uploaded() > 1 { wrong.push(format!("{what}: sent to the box before the no")); }
        // The person lets it go: the next press is a new payment, and no press before that.
        if let Err(e) = do_spend_let_go(&node.state, again.pending_id.as_deref().unwrap_or("none")) { wrong.push(format!("{what}: cannot be let go: {}", e.message)); continue; }
        assert_eq!(paid(), 1, "{what}: letting go sends nothing");
        let _ = press().await;
        if paid() != 2 { wrong.push(format!("{what}: still held")); }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

// The same invoice, open at another box, is refused before the box is asked or the person is prompted.
#[tokio::test]
async fn an_invoice_another_box_may_have_paid_is_refused_before_the_prompt() {
    let node = fake(AuthMode::Local, happy());
    let journal = locked_spend_journal(&node.state).unwrap();
    journal.begin("02cd", "/payments/pay", &serde_json::json!({"bolt11": act::TEST_INVOICE_1000}), 5).unwrap();
    journal.keep_for(OWN).unwrap();
    drop(journal);
    let held = ActionError::from(pay_once::before_asking(&node.state, act::TEST_INVOICE_1000).err().unwrap());
    assert_eq!(held.reason.as_deref(), Some("another_box"), "{}", held.message);
}

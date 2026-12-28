use super::*;
use crate::app::weekly_budget::tests::{keys, line, scripted, status_with};
use serde_json::json;
use std::sync::{Arc, Mutex};

const OP: &str = "12345678-1234-1234-1234-123456789abc";
const KEY: &str = "abababababababababababababababab";

fn payment() -> Payment {
    let quote = act::payment_quote(1_000).unwrap();
    Payment::decode_at(act::TEST_INVOICE_1000, 1_000, quote.total_msat, 0).unwrap()
}

/// The box's answer and view: its reading of the invoice and the bytes it signs.
fn statement(p: &Payment) -> Value {
    let mut v = json!({
        "op_id": OP, "node": "fp", "client_id": "requester", "client_pubkey": "ABCDEF000000123456",
        "epoch": 2, "grant_op": null,
        "request": {"kind": KIND, "terms": {"invoice": p.bolt11, "max_fee_msat": p.max_fee_msat}},
        "nonce": "ab".repeat(16), "expires_at": 1_790_000_300,
        "self_approval": true, "approval_message": "", "status": "pending",
        "payment": {
            "payment_hash": p.payment_hash, "payee": p.payee, "amount_msat": p.amount_msat,
            "max_fee_msat": p.max_fee_msat, "max_total_msat": p.amount_msat + p.max_fee_msat,
            "invoice_expires_at": p.expires_at,
        },
    });
    v["approval_message"] = json!(signed(&v));
    v
}

/// The box's bytes, written out here as the box writes them.
fn signed(v: &Value) -> String {
    let p = &v["payment"];
    format!(
        "bitsov-owner-approval-v1\nnode:fp\nkind:pay_invoice\nclient:requester\nclient_pubkey:ABCDEF000000123456\nepoch:2\ngrant_op:-\nrecipient:{}\nmax_total_msat:{}\nbudget_msat:-\nper_call_max_msat:-\nwindow_secs:-\nop_id:{OP}\nnonce:{}\nexpires_at:1790000300\npayment_amount_msat:{}\npayment_max_fee_msat:{}\npayment_hash:{}\npayment_expires_at:{}\nself_approval:true",
        p["payee"].as_str().unwrap(), p["max_total_msat"], "ab".repeat(16), p["amount_msat"], p["max_fee_msat"],
        p["payment_hash"].as_str().unwrap(), p["invoice_expires_at"],
    )
}

fn settled(p: &Payment) -> Value {
    let mut v = statement(p);
    v["status"] = json!("consumed");
    v["result"] = json!({"status": "settled", "payment_hash": p.payment_hash, "amount_msat": p.amount_msat, "fee_paid_msat": 12, "preimage": "00"});
    v
}

fn caps() -> (String, u16, Value) {
    status_with(&["owner_device_approval_v1", CAPABILITY])
}

fn approval() -> String {
    line("GET", &format!("/pair/approval/{OP}"))
}

fn approve() -> String {
    line("POST", &format!("/pair/approval/{OP}/approve"))
}

/// The box up to the signature: capability, one owner device, the ask, the re-read.
fn up_to_signature(p: &Payment) -> Vec<(String, u16, Value)> {
    vec![
        caps(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        (line("POST", "/pair/approval-request"), 200, statement(p)),
        (approval(), 200, statement(p)),
    ]
}

fn by_hash_line(p: &Payment) -> String {
    line("GET", &format!("/payments/{}", p.payment_hash))
}

fn wallet(p: &Payment, status: &str, fee: Option<u64>) -> Value {
    let mut row = json!({"payment_hash": p.payment_hash, "status": status, "direction": "Outgoing", "amount_msat": p.amount_msat});
    if let Some(f) = fee { row["fee_paid_msat"] = json!(f); }
    row
}

fn with_journal(state: &NodeState) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    *state.app_dir.lock().unwrap() = Some(dir.path().to_path_buf());
    *state.node_id.lock().unwrap() = Some("02".to_owned() + &"cd".repeat(32));
    dir
}

fn no_prompt(_: String, _: String) -> std::future::Ready<Result<String, ActionError>> {
    panic!("Touch ID was asked for a payment the box did not take as stated");
}

fn pending(state: &NodeState) -> Option<spend_journal::Pending> {
    spend_journal(state).unwrap().pending().unwrap()
}

/// This app's book rows for request payments: (msat, settled).
fn book(state: &NodeState) -> Vec<(u64, bool)> {
    with_book(state, false, |b| Ok(b.ledger.iter().filter(|e| e.target == budget::INVOICE_PAYMENTS).map(|e| (e.msat, e.settled)).collect()))
        .unwrap()
}

#[test]
fn the_host_reads_the_invoice_and_holds_it_to_the_reviewed_cost() {
    let p = payment();
    assert_eq!(p.amount_msat, 1_000);
    assert_eq!(p.max_fee_msat, act::routing_fee(1_000));
    assert!(p.payee.starts_with("0324653e"));
    // Another amount or another cap than the review showed: refused before the box is asked.
    assert!(Payment::decode_at(act::TEST_INVOICE_1000, 2_000, p.amount_msat + p.max_fee_msat, 0).is_err());
    assert!(Payment::decode_at(act::TEST_INVOICE_1000, 1_000, p.amount_msat + p.max_fee_msat + 1, 0).is_err());
    // An expired request is never asked for.
    let late = Payment::decode_at(act::TEST_INVOICE_1000, 1_000, p.amount_msat + p.max_fee_msat, u64::MAX).unwrap_err();
    assert!(late.message.contains("expired"));
    // The ask carries the invoice and the reviewed fee ceiling; the box decodes it itself.
    assert_eq!(p.request(), json!({"kind": "pay_invoice", "terms": {"invoice": p.bolt11, "max_fee_msat": p.max_fee_msat}}));
}

#[test]
fn the_touch_id_text_is_the_host_decode_and_never_the_payees_words() {
    let p = payment();
    let s = statement(&p);
    let (_, stated) = checked(&s, "requester", OP, &p).unwrap();
    let text = prompt(&p, &stated, None, Lang::En);
    let most = bitsov_app::format::grouped_amount(stated.max_total_msat);
    let short = format!("0324653e…{}", &p.payee[p.payee.len() - 4..]);
    assert_eq!(text, format!("Pay 1 sat to {short}, at most {most} with the fee. This payment only."));
    // In the app's language, amount first, then who, then the most it can cost.
    assert_eq!(prompt(&p, &stated, None, Lang::Da), format!("Betal 1 sat til {short}, højst {most} med gebyr. Kun denne betaling."));
    // A name, which only the page gives, goes beside the key the box stated, never in its place.
    assert_eq!(prompt(&p, &stated, Some("Anna"), Lang::Da), format!("Betal 1 sat til Anna ({short}), højst {most} med gebyr. Kun denne betaling."));
    assert_eq!(prompt(&p, &stated, Some("Anna"), Lang::En), format!("Pay 1 sat to Anna ({short}), at most {most} with the fee. This payment only."));
    assert_eq!(Lang::from_tag(Some("da")), Lang::Da);
    assert_eq!(Lang::from_tag(Some("da-DK")), Lang::Da);
    for tag in [Some("en"), Some("de"), Some(""), None, Some("da\nPay")] {
        assert_eq!(Lang::from_tag(tag), Lang::En, "{tag:?}");
    }
    // The description is the payee's text: never in what Touch ID says.
    if let Some(d) = act::invoice_amount(act::TEST_INVOICE_1000).unwrap().description.filter(|d| !d.is_empty()) {
        assert!(!text.contains(&d), "{text}");
    }
    for word in ["budget", "window", "week"] {
        assert!(!text.to_lowercase().contains(word), "{text}");
    }
}

/// A name in the Touch ID text is the owner's own name for a contact, and only
/// letters: it can never read as an amount, a line break or another sentence.
#[test]
fn only_a_plain_name_is_ever_said() {
    for ok in ["Anna", "Jens-Ole", "O'Brien", "Åse Ørum", "Dr. Who", "Аnna", "李雷"] {
        assert_eq!(plain_name(ok).as_deref(), Some(ok), "{ok}");
    }
    assert_eq!(plain_name("  Anna  ").as_deref(), Some("Anna"));
    for bad in ["", " ", "Anna 405", "405 sats", "Anna, højst", "Anna\nPay 1 sat", "Anna\u{202e}stna", "Anna\u{200b}", "٤٠٥",
        "Anna  Bo", "Anna Ⅳ", "Anna: Pay", "Anna (Bo)", "abcdefghijklmnopqrstuvwxyzabcdefg", "-", "'"] {
        assert_eq!(plain_name(bad), None, "{bad:?}");
    }
}

/// The name only when the payee is the Lightning key the box proved for that
/// contact (its identity signed it, and the key signed the identity). A key
/// the contact merely claims, or none, gives the short key.
#[tokio::test]
async fn the_touch_id_text_names_the_contact_only_for_the_key_the_box_proved() {
    let p = payment();
    let peer = "a".repeat(64);
    let cases = [
        (json!([{"node_id": peer, "proven_ln_pubkey": p.payee}]), true),
        (json!([{"node_id": peer.to_uppercase(), "proven_ln_pubkey": p.payee.to_uppercase()}]), true),
        (json!([{"node_id": peer, "proven_ln_pubkey": format!("02{}", "5a".repeat(32))}]), false),
        (json!([{"node_id": peer, "ln_pubkey": p.payee}]), false),
        (json!([{"node_id": "b".repeat(64), "proven_ln_pubkey": p.payee}]), false),
        (json!([]), false),
        (json!({"error": "x"}), false),
    ];
    for (peers, named) in cases {
        let mut replies = up_to_signature(&p);
        replies.push((line("GET", "/peers"), 200, peers.clone()));
        replies.push((approve(), 200, settled(&p)));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        let said = Arc::new(Mutex::new(String::new()));
        let keep = said.clone();
        let who = Who { contact: Some(peer.clone()), name: Some("Anna".into()), lang: Lang::Da };
        approve_and_pay_as(&state, "requester", KEY, &p, &who, move |_, reason| {
            *keep.lock().unwrap() = reason;
            std::future::ready(Ok("3045".to_string()))
        })
        .await
        .unwrap();
        server.await.unwrap();
        let said = said.lock().unwrap().clone();
        assert!(said.starts_with("Betal 1 sat til "), "{said}");
        assert_eq!(said.contains("til Anna ("), named, "{peers} → {said}");
        // The payee's own key, from the box's statement, named or not.
        let short = format!("0324653e…{}", &p.payee[p.payee.len() - 4..]);
        assert!(said.contains(&format!(" {short}")) || said.contains(&format!("({short})")), "{said}");
    }
    // A name that is not plain is never looked up and never said.
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 200, settled(&p)));
    let (state, seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let who = Who { contact: Some(peer.clone()), name: Some("Anna 9 sats".into()), lang: Lang::En };
    approve_and_pay_as(&state, "requester", KEY, &p, &who, |_, reason| {
        assert!(reason.starts_with("Pay 1 sat to 0324653e…"), "{reason}");
        std::future::ready(Ok("3045".to_string()))
    })
    .await
    .unwrap();
    server.await.unwrap();
    assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.contains("/peers")));
}

#[test]
fn a_statement_that_names_anything_else_is_not_signed() {
    let p = payment();
    let good = statement(&p);
    assert_eq!(checked(&good, "requester", OP, &p).unwrap().0, good["approval_message"].as_str().unwrap());
    // The box lowers the fee ceiling: taken, and signed as the box states it.
    let mut lower = good.clone();
    lower["payment"]["max_fee_msat"] = json!(p.max_fee_msat - 1);
    lower["payment"]["max_total_msat"] = json!(p.amount_msat + p.max_fee_msat - 1);
    lower["approval_message"] = json!(signed(&lower));
    assert_eq!(checked(&lower, "requester", OP, &p).unwrap().1.max_total_msat, p.amount_msat + p.max_fee_msat - 1);
    let other_key = "02".to_owned() + &"11".repeat(32);
    let edits: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
        ("amount", Box::new(|v| v["payment"]["amount_msat"] = json!(2_000))),
        ("fee above the review", Box::new(|v| {
            v["payment"]["max_fee_msat"] = json!(20_000);
            v["payment"]["max_total_msat"] = json!(21_000);
        })),
        ("total not amount plus fee", Box::new(|v| v["payment"]["max_total_msat"] = json!(1))),
        ("payee", Box::new(move |v| v["payment"]["payee"] = json!(other_key.clone()))),
        ("hash", Box::new(|v| v["payment"]["payment_hash"] = json!("00".repeat(32)))),
        // This invoice's hash is digits only: its upper case is itself. The payee has letters.
        ("upper-case payee", Box::new(|v| {
            let up = v["payment"]["payee"].as_str().unwrap().to_ascii_uppercase();
            v["payment"]["payee"] = json!(up);
        })),
        ("expiry", Box::new(|v| v["payment"]["invoice_expires_at"] = json!(1))),
        ("extra payment field", Box::new(|v| v["payment"]["note"] = json!("x"))),
        ("kind", Box::new(|v| v["request"]["kind"] = json!("weekly_budget"))),
        ("grant op", Box::new(|v| v["grant_op"] = json!("op"))),
        ("pairing", Box::new(|v| v["client_id"] = json!("someone-else"))),
        ("status", Box::new(|v| v["status"] = json!("approved"))),
        ("not self", Box::new(|v| v["self_approval"] = json!(false))),
        ("operation", Box::new(|v| v["op_id"] = json!("87654321-1234-1234-1234-123456789abc"))),
        ("no payment", Box::new(|v| { v.as_object_mut().unwrap().remove("payment"); })),
    ];
    for (what, edit) in &edits {
        // The box's bytes follow its fields: the fields are what is refused.
        let mut v = good.clone();
        edit(&mut v);
        if v.get("payment").is_some() && v["payment"].get("note").is_none() {
            v["approval_message"] = json!(signed(&v).replace("client:requester", &format!("client:{}", v["client_id"].as_str().unwrap())));
        }
        assert_eq!(checked(&v, "requester", OP, &p).unwrap_err().code, "approval_changed", "{what}");
    }
    // An upper-case hash, on a request whose hash has letters (this invoice's has none).
    let mut q = p.clone();
    q.payment_hash = "ab".repeat(32);
    assert!(checked(&statement(&q), "requester", OP, &q).is_ok(), "the same request in lower case is taken");
    let mut up = statement(&q);
    up["payment"]["payment_hash"] = json!("AB".repeat(32));
    up["approval_message"] = json!(signed(&up));
    assert_eq!(checked(&up, "requester", OP, &q).unwrap_err().code, "approval_changed", "upper-case hash");
    // The fields agree, the bytes do not.
    let mut forged = good.clone();
    forged["approval_message"] = json!(good["approval_message"].as_str().unwrap().replace("payment_amount_msat:1000", "payment_amount_msat:9000000"));
    assert_eq!(checked(&forged, "requester", OP, &p).unwrap_err().code, "approval_changed");
    let mut description = good.clone();
    description["approval_message"] = json!(format!("{}\ndescription:lunch", good["approval_message"].as_str().unwrap()));
    assert_eq!(checked(&description, "requester", OP, &p).unwrap_err().code, "approval_changed");
}

#[tokio::test]
async fn one_touch_id_pays_exactly_this_request_and_the_box_pays_it() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 200, settled(&p)));
    let (state, seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let signed_with = Arc::new(Mutex::new(Vec::new()));
    let record = signed_with.clone();
    let journal_at_sign = Arc::new(Mutex::new(None));
    let at_sign = journal_at_sign.clone();
    let s2 = state.clone();
    let receipt = approve_and_pay(&state, "requester", KEY, &p, move |message, reason| {
        record.lock().unwrap().push((message, reason));
        *at_sign.lock().unwrap() = Some(pending(&s2).is_some());
        std::future::ready(Ok("3045".to_string()))
    })
    .await
    .unwrap();
    server.await.unwrap();
    let s = statement(&p);
    let signed_with = signed_with.lock().unwrap().clone();
    assert_eq!(signed_with.len(), 1, "one Touch ID");
    assert_eq!(signed_with[0].0.as_bytes(), s["approval_message"].as_str().unwrap().as_bytes());
    assert!(signed_with[0].1.starts_with("Pay 1 sat to 0324653e"));
    let seen = seen.lock().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&seen[2].1).unwrap(), p.request());
    assert_eq!(serde_json::from_str::<Value>(&seen[4].1).unwrap(), json!({"approver_key_id": KEY, "signature": "3045"}));
    // No `/payments/pay`, no spend request, no token refresh: five requests, the last one pays.
    assert_eq!(seen.len(), 5);
    assert!(seen.iter().all(|(l, _)| !l.contains("/payments") && !l.contains("/pair/spend") && !l.contains("/pair/token")));
    assert_eq!(receipt.status, "settled");
    assert_eq!(receipt.amount_msat, 1_000);
    assert_eq!(receipt.fee_paid_msat, Some(12));
    // Nothing was journaled before the signature; the settled payment leaves nothing behind.
    assert_eq!(*journal_at_sign.lock().unwrap(), Some(false));
    assert!(pending(&state).is_none());
    // The app's own book counts it as the box does: amount and the fee paid.
    assert_eq!(book(&state), vec![(1_012, true)]);
}

#[tokio::test]
async fn the_attempt_is_saved_before_the_approval_leaves_and_a_lost_answer_stays_unknown() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    // The approval's answer is unreadable, and the box's record has no result yet.
    replies.push((approve(), 502, json!({})));
    replies.push((approval(), 200, statement(&p)));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "spend_unknown");
    assert!(err.message.contains("Do not pay again"), "{}", err.message);
    let kept = pending(&state).expect("the attempt stays until the box settles it");
    assert!(matches!(&kept.target, Some(spend_journal::Target::Payment { hash }) if *hash == p.payment_hash), "{:?}", kept.target);
    assert_eq!(kept.max_msat, p.amount_msat + p.max_fee_msat);
    assert!(kept.dispatched_at.is_some());
    // Fenced: no other payment goes until it is settled, and the book holds it at its most.
    assert!(no_pending_spend(&state).is_err());
    assert_eq!(kept.approval_op.as_deref(), Some(OP));
    assert_eq!(book(&state), vec![(p.amount_msat + p.max_fee_msat, false)]);
}

/// After a restart: the box's record of the approval settles the attempt,
/// also one that never reached the wallet; a missing record proves nothing.
#[tokio::test]
async fn an_open_attempt_is_settled_from_the_boxs_record_after_a_restart() {
    let p = payment();
    let open_attempt = |result: Option<Value>, status: &str| {
        let mut replies = up_to_signature(&p);
        replies.push((approve(), 502, json!({})));
        replies.push((approval(), 200, statement(&p)));
        let mut later = statement(&p);
        later["status"] = json!(status);
        if let Some(r) = result { later["result"] = r; }
        (replies, later)
    };
    let cases: Vec<(&str, Option<Value>, &str, Option<(u64, bool)>)> = vec![
        ("settled", Some(json!({"status": "settled", "payment_hash": p.payment_hash, "amount_msat": 1_000, "fee_paid_msat": 7})), "consumed", Some((1_007, true))),
        ("failed", Some(json!({"status": "failed", "payment_hash": p.payment_hash, "amount_msat": 1_000})), "consumed", None),
        // Never approved, and it ran out: it never reached the wallet.
        ("expired unused", None, "expired", None),
    ];
    for (what, result, status, booked) in cases {
        let (mut replies, later) = open_attempt(result, status);
        replies.push((approval(), 200, later));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
        // The app restarts: the reconcile reads the box's record.
        let journal = spend_journal(&state).unwrap();
        let mut open = journal.pending().unwrap().unwrap();
        let said = settle(&state, &journal, &mut open).await.unwrap();
        server.await.unwrap();
        // The reconcile lets go of the journal when it returns; so does this test.
        drop(journal);
        assert!(said.is_some(), "{what}");
        assert!(pending(&state).is_none(), "{what}");
        assert_eq!(book(&state), booked.into_iter().collect::<Vec<_>>(), "{what}");
    }
    // Still pending, or no record and a wallet that cannot tell: nothing is proven, the attempt stays.
    for later in [Some(statement(&p)), None] {
        let (mut replies, _) = open_attempt(None, "pending");
        match later {
            Some(v) => replies.push((approval(), 200, v)),
            None => {
                replies.push((approval(), 404, json!({"error": "unknown"})));
                replies.push((by_hash_line(&p), 502, json!({"error": format!("payment not found: {}", p.payment_hash)})));
            }
        }
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
        let journal = spend_journal(&state).unwrap();
        let mut open = journal.pending().unwrap().unwrap();
        assert_eq!(settle(&state, &journal, &mut open).await.unwrap(), None);
        server.await.unwrap();
        // The reconcile lets go of the journal when it returns; so does this test.
        drop(journal);
        assert!(pending(&state).is_some());
        assert_eq!(book(&state), vec![(p.amount_msat + p.max_fee_msat, false)]);
    }
}

/// An attempt the box's record cannot settle never goes to the old payment
/// list: there an earlier failed try at the same invoice would read as proof
/// that nothing was paid, while this approval may still go through.
#[tokio::test]
async fn an_open_attempt_is_never_settled_by_an_earlier_failed_row_in_the_payment_list() {
    let p = payment();
    let earlier_failed = json!([{"payment_hash": p.payment_hash, "direction": "outgoing", "status": "failed", "amount_msat": 1_000}]);
    let mut consumed_silent = statement(&p);
    consumed_silent["status"] = json!("consumed");
    let cases: Vec<(&str, Vec<(String, u16, Value)>)> = vec![
        ("still pending", vec![(approval(), 200, statement(&p))]),
        ("no record, wallet cannot tell", vec![
            (approval(), 404, json!({"error": "unknown"})),
            (by_hash_line(&p), 502, json!({"error": "unavailable"})),
        ]),
        ("used, no result, the wallet shows only a failure", vec![
            (approval(), 200, consumed_silent.clone()),
            (by_hash_line(&p), 200, earlier_failed[0].clone()),
        ]),
    ];
    for (what, reads) in cases {
        let mut replies = up_to_signature(&p);
        // The approval's answer is lost.
        replies.push((approve(), 502, json!({})));
        replies.push((approval(), 200, statement(&p)));
        // Check pending (or a restart): the box's record, then the old list, which would hold an earlier failed try.
        replies.extend(reads);
        replies.push((line("GET", "/payments?limit=100"), 200, earlier_failed.clone()));
        let (state, seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
        let err = do_spend_reconcile(&state).await.unwrap_err();
        server.abort();
        assert_eq!(err.code, "spend_unknown", "{what}: {}", err.message);
        assert!(seen.lock().unwrap().iter().all(|(l, _)| !l.contains("/payments?limit")), "{what}: the old list was read");
        let kept = pending(&state).unwrap_or_else(|| panic!("{what}: the attempt was released"));
        assert_eq!(kept.approval_op.as_deref(), Some(OP), "{what}");
        assert_eq!(book(&state), vec![(p.amount_msat + p.max_fee_msat, false)], "{what}");
        assert!(no_pending_spend(&state).is_err(), "{what}: Pay must stay fenced");
    }
}

#[test]
fn the_record_proves_only_this_payment_at_most_its_cost() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    let with = |r: Value| { let mut v = statement(&p); v["status"] = json!("consumed"); v["result"] = r; v };
    let h = p.payment_hash.as_str();
    assert_eq!(proven(&with(json!({"status": "settled", "payment_hash": h, "amount_msat": 1_000, "fee_paid_msat": 3})), OP, h, max), Proven::Settled { msat: 1_003, fee_known: true });
    assert_eq!(proven(&with(json!({"status": "settled", "payment_hash": h, "amount_msat": 1_000})), OP, h, max), Proven::Settled { msat: max, fee_known: false });
    assert_eq!(proven(&with(json!({"status": "settled", "payment_hash": h, "amount_msat": 1_000, "fee_paid_msat": max})), OP, h, max), Proven::Open);
    assert_eq!(proven(&with(json!({"status": "failed", "payment_hash": "00".repeat(32)})), OP, h, max), Proven::Open);
    assert_eq!(proven(&with(json!({"status": "in_flight", "payment_hash": h, "amount_msat": 1_000})), OP, h, max), Proven::Open);
    assert_eq!(proven(&statement(&p), OP, h, max), Proven::Open);
    // Another approval's record, even for the same payment, proves nothing about this one.
    let failed = with(json!({"status": "failed", "payment_hash": h}));
    assert_eq!(proven(&failed, OP, h, max), Proven::Unpaid);
    assert_eq!(proven(&failed, "87654321-4321-4321-4321-cba987654321", h, max), Proven::Open);
    // A fee too large to add is never read as a fee not said.
    assert_eq!(proven(&with(json!({"status": "settled", "payment_hash": h, "amount_msat": 1_000, "fee_paid_msat": u64::MAX})), OP, h, max), Proven::Open);
}

#[tokio::test]
async fn a_lost_answer_is_settled_from_the_boxs_record_of_the_approval() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 504, json!({"error": "timeout"})));
    replies.push((approval(), 200, settled(&p)));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let receipt = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(receipt.status, "settled");
    assert!(pending(&state).is_none());
}

#[tokio::test]
async fn in_flight_stays_fenced_until_the_payment_record_settles_it() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    let mut flying = settled(&p);
    flying["result"]["status"] = json!("in_flight");
    flying["result"]["fee_paid_msat"] = Value::Null;
    replies.push((approve(), 202, flying));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let receipt = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(receipt.status, "inflight");
    assert!(pending(&state).is_some());
}

/// The box says from when an open payment can end as unknown, and whether it
/// is this app's own: carried as the box's time, never guessed here.
#[tokio::test]
async fn a_held_back_payment_names_the_open_one_and_from_when_it_can_end() {
    for (body, from, own) in [
        (json!({"reason": "payment_unresolved", "unknown_from": 1_800_000_000, "open_op_id": "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0"}), Some(1_800_000_000_000), Some("0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0")),
        (json!({"reason": "payment_unresolved", "unknown_from": 1_800_000_000, "open_op_id": null}), Some(1_800_000_000_000), None),
        (json!({"reason": "payment_unresolved"}), None, None),
        (json!({"reason": "payment_unresolved", "unknown_from": -5, "open_op_id": "../x"}), None, None),
        (json!({"reason": "payment_unresolved", "unknown_from": "soon", "open_op_id": 7}), None, None),
    ] {
        let (state, _seen, server) = scripted(vec![
            caps(),
            (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
            (line("POST", "/pair/approval-request"), 409, body.clone()),
        ])
        .await;
        let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
        server.await.unwrap();
        assert_eq!((err.code, err.reason.as_deref()), ("pay_refused", Some("payment_unresolved")), "{body}");
        assert_eq!(err.opens_at_ms, from, "{body}");
        assert_eq!(err.operation_id.as_deref(), own, "{body}");
    }
}

#[tokio::test]
async fn an_in_flight_result_carries_from_when_it_can_end_as_unknown() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    let mut flying = settled(&p);
    flying["result"]["status"] = json!("in_flight");
    flying["result"]["fee_paid_msat"] = Value::Null;
    flying["result"]["unknown_from"] = json!(1_800_000_000);
    replies.push((approve(), 202, flying));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let receipt = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(receipt.status, "inflight");
    assert_eq!(receipt.unknown_from_ms, Some(1_800_000_000_000));
}

#[tokio::test]
async fn a_result_for_another_payment_is_not_this_ones() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    let mut other = settled(&p);
    other["result"]["payment_hash"] = json!("00".repeat(32));
    // A readable answer from the box: the host does not ask its record again.
    replies.push((approve(), 200, other));
    let (state, seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "spend_unknown");
    assert_eq!(seen.lock().unwrap().len(), 5, "no other read, and never the wallet's list");
    assert!(pending(&state).is_some());
    assert_eq!(book(&state), vec![(p.amount_msat + p.max_fee_msat, false)]);
}

#[tokio::test]
async fn a_refusal_at_the_signature_proves_nothing_paid_and_approval_used_does_not() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 409, json!({"error": "x", "reason": "payment_limit_daily"})));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.reason.as_deref()), ("pay_refused", Some("payment_limit_daily")));
    assert!(pending(&state).is_none());
    // Proven unpaid: its hold in the book is gone.
    assert!(book(&state).is_empty(), "{:?}", book(&state));

    // Failed after the approval, and the box's record does not say so yet: unknown, kept.
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 409, json!({"error": "payment failed", "reason": "approval_used"})));
    replies.push((approval(), 200, statement(&p)));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "spend_unknown");
    assert!(err.message.contains("approval is used up"), "{}", err.message);
    assert!(pending(&state).is_some(), "a failure after the approval is proven by the box's record, not assumed");

    // The box's record says `failed`: proven that nothing left; the request may be paid again.
    let mut failed = settled(&p);
    failed["result"] = json!({"status": "failed", "payment_hash": p.payment_hash, "amount_msat": p.amount_msat});
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 409, json!({"error": "payment failed", "reason": "approval_used"})));
    replies.push((approval(), 200, failed));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let receipt = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
        .await
        .unwrap();
    server.await.unwrap();
    assert_eq!(receipt.status, "failed");
    assert!(pending(&state).is_none());
}

#[tokio::test]
async fn a_box_without_the_capability_is_never_asked_and_no_touch_id_is_shown() {
    let (state, seen, server) = scripted(vec![status_with(&["owner_device_approval_v1"])]).await;
    let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "pay_once_unavailable");
    assert_eq!(err.message, "Your box can't pay requests yet. Nothing was paid.");
    assert_eq!(seen.lock().unwrap().len(), 1);
}

/// The mainnet beta's day holds a payment on its own approval too: refused
/// before the box is asked (none answers here) and before Touch ID.
#[tokio::test]
async fn the_mainnet_beta_keeps_its_own_day_before_the_box_is_asked() {
    for mainnet in [true, false] {
        let mut state = NodeState::for_api("http://127.0.0.1:9/api/v1");
        state.mainnet_only = mainnet;
        *state.token.lock().unwrap() = Some("test-pairing-token".into());
        let _dir = with_journal(&state);
        with_book(&state, true, |b| { b.reserve("earlier", "x", false, crate::mainnet_limits::DAY_MSAT, now_ms()); Ok(()) }).unwrap();
        let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
        assert_eq!(err.message.contains("sats in 24 hours. Nothing was sent or paid."), mainnet, "{}: {}", err.code, err.message);
    }
}

/// Two presses at once, with room in the day for one: the second is paid while the first still waits
/// at Touch ID. The first is counted again under the money lock, and never leaves.
#[tokio::test]
async fn two_payments_at_once_never_pass_the_mainnet_betas_day() {
    let p = payment();
    let most = p.amount_msat + p.max_fee_msat;
    let mut replies = up_to_signature(&p);
    replies.extend(up_to_signature(&p));
    replies.push((approve(), 200, settled(&p)));
    let (scripted_state, seen, server) = scripted(replies).await;
    let mut state = NodeState::for_api(scripted_state.api_base.clone());
    state.mainnet_only = true;
    *state.token.lock().unwrap() = scripted_state.token.lock().unwrap().clone();
    std::mem::swap(&mut *state.auth.lock().unwrap(), &mut *scripted_state.auth.lock().unwrap());
    let state = Arc::new(state);
    let _dir = with_journal(&state);
    with_book(&state, true, |b| { b.reserve("earlier", "x", false, crate::mainnet_limits::DAY_MSAT - most, now_ms()); Ok(()) }).unwrap();
    let (other, q) = (state.clone(), payment());
    let err = approve_and_pay(&state, "requester", KEY, &p, move |_, _| async move {
        approve_and_pay(&other, "requester", KEY, &q, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap();
        Ok("3045".to_string())
    })
    .await
    .unwrap_err();
    assert!(err.message.contains("sats in 24 hours. Nothing was sent or paid."), "{}: {}", err.code, err.message);
    server.await.unwrap();
    assert_eq!(seen.lock().unwrap().len(), 9, "one approval reached the box");
    assert_eq!(book(&state), vec![(1_012, true)], "one payment booked");
    assert!(pending(&state).is_none(), "nothing left open");
}

#[tokio::test]
async fn a_payment_the_box_could_not_make_is_refused_in_plain_words_before_any_touch_id() {
    let reasons = [
        (400, "payment_invoice_invalid"), (400, "payment_no_amount"), (400, "payment_invoice_expired"),
        (400, "payment_own_invoice"), (400, "payment_wrong_network"), (403, "local_app_required"),
        (409, "payment_unresolved"), (409, "payment_already_made"), (409, "payment_invoice_used"), (409, "payment_records_unreadable"), (409, "payment_limit_per_payment"),
        (409, "payment_limit_10_minutes"), (409, "payment_limit_daily"), (409, "payment_limit_weekly"),
    ];
    let mut words = std::collections::HashSet::new();
    for (status, reason) in reasons {
        let (state, seen, server) = scripted(vec![
            caps(),
            (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
            (line("POST", "/pair/approval-request"), status, json!({"error": "raw box text", "reason": reason})),
        ])
        .await;
        let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, "pay_refused", "{reason}");
        assert_eq!(err.reason.as_deref(), Some(reason));
        assert!(!err.message.contains("raw box text") && !err.message.contains('_'), "{}", err.message);
        if reason == "payment_records_unreadable" {
            assert_eq!(err.message, RECORDS_UNREADABLE_WORDS);
            assert!(err.message.contains("may already be paid") && err.message.contains("Don't pay it anywhere else"));
        } else if reason == "payment_invoice_used" {
            // The box gives it when an earlier payment ended without an answer: it may have arrived.
            assert!(err.message.contains("may already be paid. Ask the recipient") && err.message.ends_with("Nothing was sent now."), "{}", err.message);
            assert!(!err.message.contains("Nothing was paid"), "{}", err.message);
        } else {
            assert!(err.message.ends_with("Nothing was paid.") || err.message.ends_with("Nothing was paid again."), "{}", err.message);
        }
        assert!(words.insert(err.message.clone()) || reason == "payment_invoice_expired", "{reason}");
        assert_eq!(seen.lock().unwrap().len(), 3);
    }
    // A refusal without a known reason: one plain line, still no Touch ID.
    let (state, _seen, server) = scripted(vec![
        caps(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        (line("POST", "/pair/approval-request"), 409, json!({"error": "something new"})),
    ])
    .await;
    let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!(err.message, "Your box can't make this payment now. Nothing was paid.");
}

/// The box's approval key was replaced recently: it refuses to open the
/// approval (409 `approval_key_cooldown`) before anybody signs. The app's own
/// words, never the box's; no Touch ID; nothing held. The same when the app
/// sees the pause itself in the device list.
#[tokio::test]
async fn a_recent_key_change_refuses_before_touch_id_in_the_apps_own_words() {
    let (state, seen, server) = scripted(vec![
        caps(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        (line("POST", "/pair/approval-request"), 409, json!({"error": "raw box text", "reason": "approval_key_cooldown"})),
    ])
    .await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.message.as_str(), err.reason.as_deref()), ("approval_key_cooldown", KEY_CHANGED, Some("approval_key_cooldown")));
    assert_eq!(seen.lock().unwrap().len(), 3);
    assert!(pending(&state).is_none() && book(&state).is_empty());

    let later = (now_ms() / 1000) as i64 + 3 * 86_400;
    let (state, _seen, server) = scripted(vec![caps(), (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], Some(later)))]).await;
    let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.message.as_str()), ("approval_key_cooldown", KEY_CHANGED));
}

#[tokio::test]
async fn a_second_owner_device_or_a_changed_statement_never_reaches_touch_id() {
    let (state, _seen, server) = scripted(vec![caps(), (line("GET", "/pair/device-keys"), 200, keys(2, &[KEY, "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"], None))]).await;
    assert!(approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.is_err());
    server.await.unwrap();

    let p = payment();
    let mut other = statement(&p);
    other["nonce"] = json!("cd".repeat(16));
    other["approval_message"] = json!(signed(&other));
    let (state, _seen, server) = scripted(vec![
        caps(),
        (line("GET", "/pair/device-keys"), 200, keys(1, &[KEY], None)),
        (line("POST", "/pair/approval-request"), 200, statement(&p)),
        (approval(), 200, other),
    ])
    .await;
    let err = approve_and_pay(&state, "requester", KEY, &p, no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!(err.code, "approval_changed");
}

/// Every payment asks for Touch ID. A prompt-free signature (the unlocked
/// weekly allowance) may release budgets and contacts, never this kind: if
/// anyone teaches the prompt-free path to read it, this fails.
#[test]
fn a_payment_approval_is_never_one_that_skips_touch_id() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if !name.ends_with(".rs") || name.starts_with("pay_once") {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        // The prompt-free path: whatever can decide a signature needs no prompt.
        if text.contains("Presence::Unlocked") || name.starts_with("presence") {
            for word in [KIND, "payment_amount_msat", "payment_hash", "pay_once", "PayInvoice"] {
                assert!(!text.contains(word), "{name} reads `{word}`: a payment must always ask for Touch ID");
            }
        }
    }
    // This path signs only through the prompting device signer.
    let own = include_str!("pay_once.rs");
    assert!(own.contains("device_sign(blob, message, reason)"));
    assert!(!own.contains("presence::") && !own.contains("Unlocked"));
}

/// The box refused the approval at the signature for a reason of its own (it
/// ran out during Touch ID, a key-change pause, too many attempts, a revoked
/// key, a removed pairing): its record proves the approval unused, so the
/// attempt ends cleared with plain words. A used approval is never cleared.
#[tokio::test]
async fn a_box_refusal_of_the_approval_itself_ends_cleared_unless_the_approval_was_used() {
    let p = payment();
    let unused = |status: &str| {
        let mut v = statement(&p);
        v["status"] = json!(status);
        v
    };
    let cases: Vec<(&str, (u16, Value), (u16, Value), &str, Option<&str>)> = vec![
        ("ran out during Touch ID", (409, json!({"error": "expired"})), (200, unused("expired")), "pay_refused", Some(RAN_OUT)),
        ("ran out and pruned", (404, json!({"error": "unknown operation"})), (404, json!({"error": "unknown operation"})), "pay_refused", Some(RAN_OUT)),
        ("key-change pause", (409, json!({"error": "paused", "reason": "approval_key_cooldown"})), (200, unused("pending")), "approval_key_cooldown", Some(KEY_CHANGED)),
        ("too many attempts", (429, json!({"error": "too many"})), (200, unused("pending")), "pay_refused", Some(TOO_MANY)),
        ("revoked key", (403, json!({"error": "unknown key"})), (200, unused("pending")), "pay_refused", Some(NOT_THIS_DEVICE)),
        ("removed pairing", (401, json!({"error": "unauthorized"})), (401, json!({"error": "unauthorized"})), "pay_refused", Some(NOT_THIS_DEVICE)),
        ("not saved", (500, json!({"error": "x", "reason": "not_saved"})), (200, unused("pending")), "pay_refused", Some(CANT_NOW)),
        ("records unreadable, approval unused", (409, json!({"error": "x", "reason": "payment_records_unreadable"})), (200, unused("pending")), "pay_refused", Some(RECORDS_UNREADABLE_WORDS)),
        ("wallet not ready", (503, json!({"error": "not ready"})), (200, unused("pending")), "pay_refused", Some(CANT_NOW)),
    ];
    for (case, refused, record, code, words) in cases {
        let mut replies = up_to_signature(&p);
        replies.push((approve(), refused.0, refused.1));
        replies.push((approval(), record.0, record.1));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
            .await
            .unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, code, "{case}: {}", err.message);
        if let Some(words) = words {
            assert_eq!(err.message, words, "{case}");
        }
        if err.message == RECORDS_UNREADABLE_WORDS {
            // It may be paid from before: it says only that nothing was sent now.
            assert!(err.message.ends_with("Nothing was sent now.") && !err.message.contains("Nothing was paid"));
            assert_eq!(err.reason.as_deref(), Some("payment_records_unreadable"));
        } else {
            assert!(err.message.contains("Nothing was paid") || code == "approval_key_cooldown", "{case}: {}", err.message);
        }
        assert!(pending(&state).is_none(), "{case}: a clear way out, nothing left fencing");
        assert!(book(&state).is_empty(), "{case}: {:?}", book(&state));
        assert!(no_pending_spend(&state).is_ok(), "{case}");
    }

    // Never cleared while the approval may have been used, or no box refusal came back.
    let mut used = statement(&p);
    used["status"] = json!("consumed");
    let kept: Vec<(&str, (u16, Value), (u16, Value))> = vec![
        ("maybe saved, now used", (500, json!({"error": "x", "reason": "maybe_saved"})), (200, used.clone())),
        ("refused, yet the record says used", (409, json!({"error": "expired"})), (200, used.clone())),
        ("revoked key, yet the record says used", (403, json!({"error": "x"})), (200, used.clone())),
        ("records unreadable, yet the record says used", (409, json!({"error": "x", "reason": "payment_records_unreadable"})), (200, used.clone())),
        ("a gateway, not the box", (502, json!({})), (200, unused("pending"))),
        ("a refusal, but the record unread", (429, json!({"error": "x"})), (500, json!({"error": "x"}))),
        ("pruned, but the record not proven gone", (404, json!({"error": "x"})), (500, json!({"error": "x"}))),
        ("a record of another payment", (409, json!({"error": "expired"})), (200, {
            let mut v = unused("expired");
            v["payment"]["payment_hash"] = json!("ff".repeat(32));
            v
        })),
    ];
    for (case, refused, record) in kept {
        let mut replies = up_to_signature(&p);
        replies.push((approve(), refused.0, refused.1));
        let silent = record.1["status"] == "consumed";
        replies.push((approval(), record.0, record.1));
        if silent {
            // Used without its result: the wallet's record is asked, and cannot tell.
            replies.push((by_hash_line(&p), 502, json!({"error": "lightning error: timed out"})));
        }
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string())))
            .await
            .unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, "spend_unknown", "{case}: {}", err.message);
        assert!(pending(&state).is_some(), "{case}: kept until the box's record settles it");
        assert_eq!(book(&state), vec![(p.amount_msat + p.max_fee_msat, false)], "{case}");
    }
}

/// The approval's record cannot say (used without its result: no wallet
/// read; or not found: paired again under a new id, or a restart): the
/// wallet's own record of the hash decides, and only when that cannot tell
/// either does the attempt stay unknown (the check stays offered).
#[tokio::test]
async fn a_silent_approval_record_falls_back_to_the_wallets_record_of_the_hash() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    let mut used = statement(&p);
    used["status"] = json!("consumed");
    // (case, approve answer, approval record, wallet row, outcome: Some(book) cleared / None kept)
    let cases: Vec<(&str, (u16, Value), (u16, Value), (u16, Value), Option<Vec<(u64, bool)>>, &str)> = vec![
        ("used, wallet settled", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (200, wallet(&p, "Settled", Some(9))), Some(vec![(p.amount_msat + 9, true)]), "settled"),
        ("used, wallet settled, no fee", (200, used.clone()), (0, json!(null)), (200, wallet(&p, "Settled", None)), Some(vec![(max, true)]), "settled"),
        ("paired again, wallet settled", (409, json!({"error": "x", "reason": "approval_used"})), (404, json!({"error": "unknown"})), (200, wallet(&p, "Settled", Some(3))), Some(vec![(p.amount_msat + 3, true)]), "settled"),
        // That route names no time: its "failed" may be an earlier attempt's, never this one's proof.
        ("used, wallet failed", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (200, wallet(&p, "Failed", None)), None, ""),
        ("used, wallet expired", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (200, wallet(&p, "Expired", None)), None, ""),
        ("used, wallet still in flight", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (200, wallet(&p, "InFlight", None)), None, ""),
        ("used, wallet cannot tell", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (502, json!({"error": "timed out"})), None, ""),
        ("settled over the reviewed cost", (409, json!({"error": "x", "reason": "approval_used"})), (200, used.clone()), (200, wallet(&p, "Settled", Some(max))), None, ""),
    ];
    for (case, answer, record, row, cleared, status) in cases {
        let mut replies = up_to_signature(&p);
        let direct = answer.0 == 200;
        replies.push((approve(), answer.0, answer.1));
        if !direct { replies.push((approval(), record.0, record.1)); }
        replies.push((by_hash_line(&p), row.0, row.1));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        let got = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await;
        server.await.unwrap();
        match cleared {
            Some(booked) => {
                assert_eq!(got.unwrap().status, status, "{case}");
                assert!(pending(&state).is_none(), "{case}");
                assert_eq!(book(&state), booked, "{case}");
            }
            None => {
                assert_eq!(got.unwrap_err().code, "spend_unknown", "{case}");
                assert!(pending(&state).is_some(), "{case}");
                assert_eq!(book(&state), vec![(max, false)], "{case}");
            }
        }
    }

    // After a restart: the same fallback. A wallet `failed` without a time
    // is never proof, however long ago the attempt left.
    for (case, row, aged, cleared) in [
        ("settled", wallet(&p, "Settled", Some(4)), false, true),
        ("failed, just sent", wallet(&p, "Failed", None), false, false),
        ("failed, long ago", wallet(&p, "Failed", None), true, false),
    ] {
        let mut replies = up_to_signature(&p);
        replies.push((approve(), 502, json!({})));
        replies.push((approval(), 200, statement(&p)));
        replies.push((approval(), 404, json!({"error": "unknown"})));
        replies.push((by_hash_line(&p), 200, row));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
        let journal = spend_journal(&state).unwrap();
        let mut open = journal.pending().unwrap().unwrap();
        if aged {
            open.dispatched_at = Some(now_ms() - 86_400_000);
        }
        let said = settle(&state, &journal, &mut open).await.unwrap();
        server.await.unwrap();
        // The reconcile lets go of the journal when it returns; so does this test.
        drop(journal);
        assert_eq!(said.is_some(), cleared, "{case}");
        assert_eq!(pending(&state).is_none(), cleared, "{case}");
    }
}

#[test]
fn a_wallet_row_proves_only_this_sent_payment_at_most_its_cost() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    assert_eq!(wallet_row(&wallet(&p, "Settled", Some(2)), &p.payment_hash, max), Proven::Settled { msat: p.amount_msat + 2, fee_known: true });
    // Never "unpaid": the route names no time, so its failure may be an earlier attempt's.
    assert_eq!(wallet_row(&wallet(&p, "Failed", None), &p.payment_hash, max), Proven::Open);
    assert_eq!(wallet_row(&wallet(&p, "Expired", None), &p.payment_hash, max), Proven::Open);
    let mut incoming = wallet(&p, "Settled", Some(2));
    incoming["direction"] = json!("Incoming");
    assert_eq!(wallet_row(&incoming, &p.payment_hash, max), Proven::Open);
    assert_eq!(wallet_row(&wallet(&p, "Settled", Some(2)), &"ff".repeat(32), max), Proven::Open);
    assert!(record_silent(None, Some(404)) && !record_silent(None, Some(500)) && !record_silent(None, None));
}

/// The box's final "unknown" (it stopped looking, after 14 days): never
/// unpaid, counted at its most, and other payments are free again.
#[tokio::test]
async fn a_final_unknown_frees_other_payments_but_is_never_unpaid() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    let mut unknown = settled(&p);
    unknown["result"] = json!({"status": "unknown", "payment_hash": p.payment_hash, "amount_msat": p.amount_msat});
    assert_eq!(proven(&unknown, OP, &p.payment_hash, max), Proven::Unknown);

    // Live: the approval's answer says unknown.
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 202, unknown.clone()));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.message.as_str()), ("payment_unknown_final", UNKNOWN_FINAL));
    assert!(pending(&state).is_none(), "other payments are free again");
    assert!(no_pending_spend(&state).is_ok());
    assert_eq!(book(&state), vec![(max, true)], "counted at its most, never released");

    // After a restart: the same.
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 502, json!({})));
    replies.push((approval(), 200, statement(&p)));
    replies.push((approval(), 200, unknown));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
    let journal = spend_journal(&state).unwrap();
    let mut open = journal.pending().unwrap().unwrap();
    let err = settle(&state, &journal, &mut open).await.unwrap_err();
    server.await.unwrap();
    // The reconcile lets go of the journal when it returns; so does this test.
    drop(journal);
    assert_eq!(err.code, "payment_unknown_final");
    assert!(pending(&state).is_none());
    assert_eq!(book(&state), vec![(max, true)]);
}

/// The wallet sends first and writes its record after: its silence about a
/// hash (not found) is never read as unpaid, live or after a restart.
#[tokio::test]
async fn the_wallets_silence_is_never_unpaid() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    let mut used = statement(&p);
    used["status"] = json!("consumed");
    let not_found = json!({"error": format!("payment not found: {}", p.payment_hash), "code": 502});
    for record in [(200, used.clone()), (404, json!({"error": "unknown"}))] {
        let mut replies = up_to_signature(&p);
        replies.push((approve(), 409, json!({"error": "x", "reason": "approval_used"})));
        replies.push((approval(), record.0, record.1));
        replies.push((by_hash_line(&p), 502, not_found.clone()));
        let (state, _seen, server) = scripted(replies).await;
        let _dir = with_journal(&state);
        let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, "spend_unknown");
        assert!(pending(&state).is_some());
        assert_eq!(book(&state), vec![(max, false)]);
    }
    // Long after it left, the wallet still does not know the hash: kept.
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 502, json!({})));
    replies.push((approval(), 200, statement(&p)));
    replies.push((approval(), 200, used));
    replies.push((by_hash_line(&p), 404, json!({"error": "not found"})));
    let (state, _seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
    let journal = spend_journal(&state).unwrap();
    let mut open = journal.pending().unwrap().unwrap();
    open.dispatched_at = Some(now_ms() - 86_400_000);
    assert_eq!(settle(&state, &journal, &mut open).await.unwrap(), None);
    server.await.unwrap();
    // The reconcile lets go of the journal when it returns; so does this test.
    drop(journal);
    assert!(pending(&state).is_some());
    assert_eq!(wallet_row(&json!({}), &p.payment_hash, max), Proven::Open);
}

/// The same box data after the app restarts: a fresh host on the same folder.
fn restarted(dir: &tempfile::TempDir) -> NodeState {
    let fresh = NodeState::for_api("http://127.0.0.1:9/api/v1");
    *fresh.app_dir.lock().unwrap() = Some(dir.path().to_path_buf());
    *fresh.node_id.lock().unwrap() = Some("02".to_owned() + &"cd".repeat(32));
    fresh
}

fn not_sent_code(code: &str) -> bool {
    code == "not_dispatched" || NOT_SENT_KEPT.contains(&code)
}

/// Every failure before the signed approval leaves for the box proves that
/// nothing was sent: a code the page reads as unpaid, nothing journaled,
/// nothing held in the book, Pay free again, and so after a restart too. A
/// connection lost on the way (the ask, or the re-read after it) is such a failure.
#[tokio::test]
async fn every_failure_before_the_approval_is_sent_proves_nothing_was_sent_also_after_a_restart() {
    let p = payment();
    let full = up_to_signature(&p);
    type Sign = fn(String, String) -> std::future::Ready<Result<String, ActionError>>;
    let signs: Sign = |_, _| std::future::ready(Ok("3045".to_string()));
    let cancelled: Sign = |_, _| std::future::ready(Err(ActionError::new("device_cancelled", "Biometric approval was cancelled. Nothing was approved.")));
    let odd: Sign = |_, _| std::future::ready(Err(ActionError::node("The signer stopped.")));
    let mut ask_502 = full[..2].to_vec();
    ask_502.push((line("POST", "/pair/approval-request"), 502, json!({})));
    let mut reread_502 = full[..3].to_vec();
    reread_502.push((approval(), 502, json!({})));
    let cases: Vec<(&str, Vec<(String, u16, Value)>, Sign)> = vec![
        // The box stops answering at the next request: the connection is gone.
        ("the capability read is lost", vec![], signs),
        ("the device list read is lost", full[..1].to_vec(), signs),
        ("the ask is lost", full[..2].to_vec(), signs),
        ("the ask gets a gateway error", ask_502, signs),
        ("the re-read after the ask is lost", full[..3].to_vec(), signs),
        ("the re-read gets a gateway error", reread_502, signs),
        ("Touch ID is cancelled", full.clone(), cancelled),
        ("the signer fails with another code", full.clone(), odd),
    ];
    for (what, replies, sign) in cases {
        let (state, seen, server) = scripted(replies).await;
        let dir = with_journal(&state);
        let err = approve_and_pay(&state, "requester", KEY, &p, sign).await.unwrap_err();
        server.abort();
        assert!(not_sent_code(err.code), "{what}: {} ({})", err.code, err.message);
        assert!(!err.message.contains("Do not pay again"), "{what}: {}", err.message);
        assert!(seen.lock().unwrap().iter().all(|(l, _)| *l != approve()), "{what}: the approval was sent");
        assert!(pending(&state).is_none(), "{what}: journaled");
        assert_eq!(book(&state), vec![], "{what}: held in the book");
        assert!(no_pending_spend(&state).is_ok(), "{what}: Pay stays fenced");
        let fresh = restarted(&dir);
        assert!(pending(&fresh).is_none(), "{what}: journaled after a restart");
        assert_eq!(book(&fresh), vec![], "{what}: held after a restart");
        assert!(no_pending_spend(&fresh).is_ok(), "{what}: fenced after a restart");
    }
}

/// The host's own checks before the box is asked are on the same side.
#[tokio::test]
async fn the_hosts_own_checks_before_asking_prove_nothing_was_sent() {
    // An earlier payment still open: this one is not sent, and says so.
    let (state, _seen, _server) = scripted(vec![]).await;
    let _dir = with_journal(&state);
    let journal = spend_journal(&state).unwrap();
    let body = json!({"bolt11": "x"});
    let mut open = journal.begin_operation("02cd", "/payments/pay", &body, 5, None).unwrap();
    open.dispatched_at = Some(now_ms());
    journal.save(&open).unwrap();
    drop(journal);
    let err = ActionError::from(before_asking(&state).map(|_| ()).unwrap_err());
    assert!(not_sent_code(err.code), "{} ({})", err.code, err.message);
    // Said as what it is: this payment never left, an earlier one holds it. Never "outcome unknown".
    assert_eq!(err.message, spend_journal::HELD_BY_PAYMENT);
    // Not paired: not sent.
    let unpaired = NodeState::for_api("http://127.0.0.1:9/api/v1");
    let err = ActionError::from(before_asking(&unpaired).map(|_| ()).unwrap_err());
    assert!(not_sent_code(err.code), "{} ({})", err.code, err.message);
}

/// From the send onwards nothing is proven by a lost answer: the attempt
/// stays journaled and fenced, also after a restart.
#[tokio::test]
async fn a_connection_lost_at_the_send_stays_uncertain_also_after_a_restart() {
    let p = payment();
    // The box stops answering at the approval itself, and its record cannot be read.
    let (state, seen, server) = scripted(up_to_signature(&p)).await;
    let dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &p, |_, _| std::future::ready(Ok("3045".to_string()))).await.unwrap_err();
    server.abort();
    assert!(!not_sent_code(err.code), "{} ({})", err.code, err.message);
    assert_eq!(err.code, "spend_unknown");
    assert_eq!(seen.lock().unwrap().len(), 4, "the approval itself got no answer");
    assert!(pending(&state).is_some());
    let fresh = restarted(&dir);
    assert!(pending(&fresh).is_some(), "the attempt outlives a restart");
    assert!(no_pending_spend(&fresh).is_err(), "Pay stays fenced after a restart");
    assert_eq!(book(&fresh), vec![(p.amount_msat + p.max_fee_msat, false)]);
}

/// Another owner device is enrolled: the box would make an operation only that
/// device may approve, so the host says why and never asks the box to pay.
#[tokio::test]
async fn another_owner_device_is_said_as_such_and_the_box_is_not_asked() {
    let (state, seen, server) = scripted(vec![
        caps(),
        (line("GET", "/pair/device-keys"), 200, keys(2, &[KEY, "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"], None)),
    ])
    .await;
    let _dir = with_journal(&state);
    let err = approve_and_pay(&state, "requester", KEY, &payment(), no_prompt).await.unwrap_err();
    server.await.unwrap();
    assert_eq!((err.code, err.message.as_str()), ("approval_forbidden", NOT_ONLY_OWNER));
    assert!(!err.message.contains("weekly"), "{}", err.message);
    assert!(not_sent_code(err.code));
    assert_eq!(seen.lock().unwrap().len(), 2, "the box was asked to pay");
}

fn signs(_: String, _: String) -> std::future::Ready<Result<String, ActionError>> {
    std::future::ready(Ok("3045".to_string()))
}

/// A host on the same folder after a restart, talking to `replies`.
async fn restarted_with(dir: &tempfile::TempDir, replies: Vec<(String, u16, Value)>) -> (Arc<NodeState>, tokio::task::JoinHandle<()>) {
    let (state, _seen, server) = scripted(replies).await;
    *state.app_dir.lock().unwrap() = Some(dir.path().to_path_buf());
    *state.node_id.lock().unwrap() = Some("02".to_owned() + &"cd".repeat(32));
    (state, server)
}

/// Each write before the send failing, its undo failing too, and the app
/// stopping right before each write: nothing is sent, what stays on disk is at
/// most this attempt's own row without `dispatched_at`, the next check clears
/// it asking nobody, and then a new payment goes through.
#[tokio::test]
async fn a_failed_write_a_failed_undo_or_a_stop_before_the_send_never_blocks_spending() {
    use faults::Fault::*;
    let p = payment();
    for fault in [Fail(1), Fail(2), Fail(3), UndoFails(1), UndoFails(2), UndoFails(3), Stop(1), Stop(2), Stop(3)] {
        let (state, seen, server) = scripted(up_to_signature(&p)).await;
        let dir = with_journal(&state);
        faults::AT.with(|f| f.set(Some(fault)));
        let err = approve_and_pay(&state, "requester", KEY, &p, signs).await.unwrap_err();
        faults::AT.with(|f| f.set(None));
        server.await.unwrap();
        assert!(not_sent_code(err.code), "{fault:?}: {} ({})", err.code, err.message);
        assert!(seen.lock().unwrap().iter().all(|(l, _)| *l != approve()), "{fault:?}: sent");
        if let Some(left) = pending(&state) {
            assert!(left.dispatched_at.is_none(), "{fault:?}: a row that looks sent");
            assert_eq!(left.approval_op.as_deref(), Some(OP), "{fault:?}: a half-made row");
        }
        if matches!(fault, Fail(_)) {
            assert!(pending(&state).is_none(), "{fault:?}: the undo left the row");
            assert_eq!(book(&state), vec![], "{fault:?}: the undo left the book entry");
        }
        // The next start: the check clears what never left, and asks nobody.
        let fresh = restarted(&dir);
        do_spend_reconcile(&fresh).await.unwrap();
        assert!(pending(&fresh).is_none(), "{fault:?}: still pending after the check");
        assert_eq!(book(&fresh), vec![], "{fault:?}: still held after the check");
        // A new payment goes through.
        let mut replies = up_to_signature(&p);
        replies.push((approve(), 200, settled(&p)));
        let (next, server) = restarted_with(&dir, replies).await;
        let receipt = approve_and_pay(&next, "requester", KEY, &p, signs).await.unwrap();
        server.await.unwrap();
        assert_eq!(receipt.status, "settled", "{fault:?}");
        assert!(pending(&next).is_none(), "{fault:?}");
        assert_eq!(book(&next), vec![(1_012, true)], "{fault:?}");
    }
}

/// A stop after the last save, right before the send: it may have been sent
/// as far as anyone can tell later, so only the box's record of the approval
/// settles it, never the start-up check.
#[tokio::test]
async fn a_stop_after_the_last_save_is_settled_only_by_the_boxs_record() {
    use faults::Fault::*;
    let p = payment();
    let (state, seen, server) = scripted(up_to_signature(&p)).await;
    let dir = with_journal(&state);
    faults::AT.with(|f| f.set(Some(Stop(4))));
    approve_and_pay(&state, "requester", KEY, &p, signs).await.unwrap_err();
    faults::AT.with(|f| f.set(None));
    server.await.unwrap();
    assert!(seen.lock().unwrap().iter().all(|(l, _)| *l != approve()));
    assert!(pending(&state).is_some_and(|k| k.dispatched_at.is_some()));
    // The box still holds the approval open: nothing is proven, the attempt stays.
    let (fresh, server) = restarted_with(&dir, vec![(approval(), 200, statement(&p))]).await;
    do_spend_reconcile(&fresh).await.unwrap_err();
    server.await.unwrap();
    assert!(pending(&fresh).is_some(), "cleared without the box's word");
    assert!(no_pending_spend(&fresh).is_err());
    assert_eq!(book(&fresh), vec![(p.amount_msat + p.max_fee_msat, false)]);
    // The box says it ran out unused: now it goes.
    let mut expired = statement(&p);
    expired["status"] = json!("expired");
    let (later, server) = restarted_with(&dir, vec![(approval(), 200, expired)]).await;
    do_spend_reconcile(&later).await.unwrap();
    server.await.unwrap();
    assert!(pending(&later).is_none());
    assert_eq!(book(&later), vec![]);
}

/// What can happen between the press and the bytes leaving, while the host
/// waits there (taking its credential, or after a new one).
#[derive(Debug, Clone, Copy)]
enum Gap {
    PauseAll, SpendingStopped, OtherBox, Reconnected,
    /// Only a computer has a box of its own that can be gone.
    #[cfg(all(desktop, not(feature = "mobile")))]
    BoxGone,
}

fn happens(state: &NodeState, gap: Gap) {
    match gap {
        Gap::PauseAll => { do_budget_pause(state).unwrap(); }
        Gap::SpendingStopped => stop_spending(state),
        Gap::OtherBox => *state.node_id.lock().unwrap() = Some("03".to_owned() + &"ef".repeat(32)),
        Gap::Reconnected => *state.network_auth_epoch.lock().unwrap() += 1,
        // Past every check here: the sender itself finds no box of ours (`box_http`).
        #[cfg(all(desktop, not(feature = "mobile")))]
        Gap::BoxGone => state.test_unproven_answer_ok.store(false, Ordering::SeqCst),
    }
}

/// Not sent, and nothing kept: no row, no book entry, Pay free again, also
/// after a restart. When another box came in, the attempt is the press-time
/// box's: kept as never sent, and that box's next check clears it asking nobody.
async fn nothing_kept(state: &NodeState, dir: &tempfile::TempDir, gap: Gap, what: &str) {
    let fresh = restarted(dir);
    if matches!(gap, Gap::OtherBox) {
        let kept = pending(state).expect("kept for the press-time box");
        assert!(kept.dispatched_at.is_none(), "{what}: a row that looks sent");
        do_spend_reconcile(&fresh).await.unwrap();
    } else {
        assert!(pending(state).is_none(), "{what}: journaled");
        assert_eq!(book(state), vec![], "{what}: held in the book");
    }
    assert!(pending(&fresh).is_none(), "{what}: journaled after a restart");
    assert_eq!(book(&fresh), vec![], "{what}: held after a restart");
    assert!(no_pending_spend(&fresh).is_ok(), "{what}: fenced after a restart");
}

async fn reaches(arrived: &tokio::sync::Notify, what: &str) {
    tokio::time::timeout(std::time::Duration::from_secs(10), arrived.notified())
        .await
        .unwrap_or_else(|_| panic!("{what}: the send was never checked right before it left"));
}

/// Pause all, a stop of spending, another box, a new connection or no box at all,
/// landing after the last check under the money lock and before the signed approval
/// leaves: it never leaves, and the attempt is taken back as never sent.
#[tokio::test]
async fn a_stop_or_a_change_right_before_the_send_keeps_the_approval_here() {
    let p = payment();
    for gap in [
        Gap::PauseAll, Gap::SpendingStopped, Gap::OtherBox, Gap::Reconnected,
        #[cfg(all(desktop, not(feature = "mobile")))]
        Gap::BoxGone,
    ] {
        let what = format!("{gap:?}");
        let (state, seen, server) = scripted(up_to_signature(&p)).await;
        let dir = with_journal(&state);
        let (arrived, release) = pause_points::arm(&state.api_base, "gated_before_send");
        let paying = { let state = state.clone(); let p = p.clone(); tokio::spawn(async move { approve_and_pay(&state, "requester", KEY, &p, signs).await }) };
        reaches(&arrived, &what).await;
        happens(&state, gap);
        release.notify_one();
        let err = paying.await.unwrap().unwrap_err();
        server.await.unwrap();
        assert!(not_sent_code(err.code), "{what}: {} ({})", err.code, err.message);
        let words = match gap {
            Gap::PauseAll => "Payments are paused. Resume them to send.",
            #[cfg(all(desktop, not(feature = "mobile")))]
            Gap::BoxGone => NOT_PROVEN,
            _ => STOPPED_BEFORE_SEND,
        };
        assert_eq!(err.message, words, "{what}");
        assert!(seen.lock().unwrap().iter().all(|(l, _)| *l != approve()), "{what}: the approval was sent");
        nothing_kept(&state, &dir, gap, &what).await;
    }
}

/// The box refuses the first try for its token; the app gets a new one and
/// tries again. The same check runs before that second try, so Pause all (or
/// any change) during the re-authentication keeps the approval here too.
#[tokio::test]
async fn a_stop_or_a_change_during_the_re_authentication_keeps_the_approval_here() {
    let p = payment();
    for gap in [Gap::PauseAll, Gap::SpendingStopped, Gap::OtherBox, Gap::Reconnected] {
        let what = format!("{gap:?}");
        let mut replies = up_to_signature(&p);
        replies.push((approve(), 401, json!({"error": "unauthorized"})));
        replies.push((line("POST", "/auth/local"), 200, json!({"token": "test-new-token"})));
        // This app's credential is a local one here, so the retry gets a new token from the box.
        let hook: Box<dyn FnOnce(&NodeState) + Send> = Box::new(|state| *state.auth.lock().unwrap() = AuthMode::Local);
        let (state, seen, server) = crate::app::weekly_budget::tests::scripted_hook(replies, Some((4, hook))).await;
        let dir = with_journal(&state);
        let (_, first) = pause_points::arm(&state.api_base, "gated_before_send");
        first.notify_one();
        let (arrived, release) = pause_points::arm(&state.api_base, "gated_before_send");
        let paying = { let state = state.clone(); let p = p.clone(); tokio::spawn(async move { approve_and_pay(&state, "requester", KEY, &p, signs).await }) };
        reaches(&arrived, &what).await;
        happens(&state, gap);
        release.notify_one();
        let err = paying.await.unwrap().unwrap_err();
        server.await.unwrap();
        assert!(not_sent_code(err.code), "{what}: {} ({})", err.code, err.message);
        let sent = seen.lock().unwrap().iter().filter(|(l, _)| *l == approve()).count();
        assert_eq!(sent, 1, "{what}: only the try the box refused for its token");
        nothing_kept(&state, &dir, gap, &what).await;
    }
}

/// A page that names someone else for a payee: the name is the page's and the
/// host cannot know it is wrong, so Touch ID always says the key the box
/// stated beside it. Whatever name or contact the page sends, the key said is
/// the payee's, and no other key is ever said.
#[tokio::test]
async fn a_forged_name_never_hides_whom_the_payment_goes_to() {
    let p = payment();
    let short = format!("{}…{}", &p.payee[..8], &p.payee[p.payee.len() - 4..]);
    let other = format!("02{}", "5a".repeat(32));
    let contact = "a".repeat(64);
    for name in ["Robin", "Mum", "Anna-Marie O'Neil", "Zoë"] {
        for lang in [Lang::En, Lang::Da] {
            let mut replies = up_to_signature(&p);
            // The box proved this contact's key is the payee: the page's name is said.
            replies.push((line("GET", "/peers"), 200, json!([{"node_id": contact, "proven_ln_pubkey": p.payee}])));
            replies.push((approve(), 200, settled(&p)));
            let (state, _seen, server) = scripted(replies).await;
            let _dir = with_journal(&state);
            let said = Arc::new(Mutex::new(String::new()));
            let keep = said.clone();
            let who = Who { contact: Some(contact.clone()), name: Some(name.into()), lang };
            approve_and_pay_as(&state, "requester", KEY, &p, &who, move |_, reason| {
                *keep.lock().unwrap() = reason;
                std::future::ready(Ok("3045".to_string()))
            })
            .await
            .unwrap();
            server.await.unwrap();
            let said = said.lock().unwrap().clone();
            assert!(said.contains(&format!("{name} ({short}),")), "{said}");
            assert!(!said.contains(&other[..8]), "{said}");
            assert_eq!(said.matches('…').count(), 1, "one key only: {said}");
        }
    }
}

/// One reader for the answer to the send and for the check after a restart:
/// every status, with its amount present, missing or another, its fee within
/// or above the most, for this hash or another, comes to the same book and
/// journal both ways. `failed` for this approval and hash is unpaid with or
/// without an amount; `settled` needs all of it; anything unclear stays open.
#[tokio::test]
async fn the_answer_and_the_later_check_read_the_box_the_same_way() {
    let p = payment();
    let max = p.amount_msat + p.max_fee_msat;
    let outcome = |state: &NodeState| (pending(state).is_some(), book(state));
    for status in ["settled", "failed", "in_flight", "unknown", "odd"] {
        for amount in ["present", "missing", "another"] {
            for fee_ok in [true, false] {
                for same in [true, false] {
                    let what = format!("{status} amount {amount} fee {} hash {}", if fee_ok { "ok" } else { "above" }, if same { "same" } else { "other" });
                    let fee = if fee_ok { 3 } else { p.max_fee_msat + 1 };
                    let mut view = settled(&p);
                    view["result"]["status"] = json!(status);
                    view["result"]["fee_paid_msat"] = json!(fee);
                    match amount {
                        "missing" => { view["result"].as_object_mut().unwrap().remove("amount_msat"); }
                        "another" => view["result"]["amount_msat"] = json!(p.amount_msat - 1),
                        _ => {}
                    }
                    if !same { view["result"]["payment_hash"] = json!("00".repeat(32)); }
                    let want = match (same, status) {
                        (false, _) => (true, vec![(max, false)]),
                        (true, "failed") => (false, vec![]),
                        (true, "unknown") => (false, vec![(max, true)]),
                        (true, "settled") if amount == "present" && fee_ok => (false, vec![(p.amount_msat + 3, true)]),
                        _ => (true, vec![(max, false)]),
                    };
                    // The box answers the send.
                    let mut replies = up_to_signature(&p);
                    replies.push((approve(), 200, view.clone()));
                    let (state, _seen, server) = scripted(replies).await;
                    let _dir = with_journal(&state);
                    let said = approve_and_pay(&state, "requester", KEY, &p, signs).await;
                    server.await.unwrap();
                    assert_eq!(outcome(&state), want, "{what}: the answer");
                    if status == "failed" && same {
                        assert_eq!(said.map(|r| r.status).ok().as_deref(), Some("failed"), "{what}");
                    }
                    // The answer is lost; after a restart the box's record says the same.
                    let (lost, _seen, server) = scripted(up_to_signature(&p)).await;
                    let dir = with_journal(&lost);
                    approve_and_pay(&lost, "requester", KEY, &p, signs).await.unwrap_err();
                    server.abort();
                    let (later, server) = restarted_with(&dir, vec![(approval(), 200, view.clone())]).await;
                    let _ = do_spend_reconcile(&later).await;
                    server.await.unwrap();
                    assert_eq!(outcome(&later), want, "{what}: the later check");
                }
            }
        }
    }
}

/// While this Mac's own payment by one approval has no final result, nothing
/// paid leaves this Mac: a message, a Ring, another payment. Each is refused
/// before anything is sent, as not sent, in words that name the open
/// payment, never "unknown" about the new one.
#[tokio::test]
async fn while_a_payment_is_open_nothing_paid_leaves_and_each_refusal_says_why() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 502, json!({})));
    replies.push((approval(), 200, statement(&p)));
    let (state, seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    approve_and_pay(&state, "requester", KEY, &p, signs).await.unwrap_err();
    server.await.unwrap();
    assert!(pending(&state).is_some_and(|k| k.approval_op.is_some()), "the payment stays open");
    let asked = seen.lock().unwrap().len();
    let held = |what: &str, err: ActionError| {
        assert_eq!((err.code, err.message.as_str()), ("not_dispatched", spend_journal::HELD_BY_PAYMENT), "{what}");
        assert!(not_sent_code(err.code), "{what}");
    };
    let peer = "a".repeat(64);
    let message = json!({"kind": 1, "recipient": peer, "plaintext": "hi", "is_room": false});
    held("a message", money_post_with(&state, Auth::Window(0), "/messages/compose", message, 10, None, None).await.map(|_| ()).unwrap_err());
    let ring = json!({"kind": 400, "recipient": peer, "plaintext": "{}", "is_room": false});
    held("a Ring", money_post_with(&state, Auth::Window(0), "/messages/compose", ring, 10, None, None).await.map(|_| ()).unwrap_err());
    held("another payment", ActionError::from(before_asking(&state).map(|_| ()).unwrap_err()));
    held("a new record", spend_journal(&state).unwrap().begin("02cd", "/messages/compose", &json!({}), 5).unwrap_err());
    held("the fence", no_pending_spend(&state).unwrap_err());
    assert_eq!(seen.lock().unwrap().len(), asked, "something was sent");
    assert!(pending(&state).is_some_and(|k| k.approval_op.is_some()), "the open payment is untouched");
}

/// Any other open record keeps today's words: it may be the very send asked about.
#[tokio::test]
async fn another_open_record_still_says_unknown() {
    let (state, _seen, _server) = scripted(vec![]).await;
    let _dir = with_journal(&state);
    let journal = spend_journal(&state).unwrap();
    let mut open = journal.begin_operation("02cd", "/messages/compose", &json!({"kind": 1}), 5, None).unwrap();
    open.dispatched_at = Some(now_ms());
    journal.save(&open).unwrap();
    assert_eq!(journal.begin("02cd", "/messages/compose", &json!({}), 5).unwrap_err().code, "spend_unknown");
    drop(journal);
    assert_eq!(no_pending_spend(&state).unwrap_err().code, "spend_unknown");
}

// ---- the host asks by itself ------------------------------------------------

fn quick(step: usize) -> std::time::Duration {
    std::time::Duration::from_millis(20 * (step as u64 + 1))
}

/// The same pace, in milliseconds: the clock these tests run on.
const FAST: Pace = Pace {
    next: quick,
    slow: std::time::Duration::from_millis(200),
    look: std::time::Duration::from_millis(10),
    idle: std::time::Duration::from_millis(50),
    busy: std::time::Duration::from_millis(10),
    wake: std::time::Duration::from_secs(3600),
};

fn in_flight_view(p: &Payment) -> Value {
    let mut v = settled(p);
    v["result"]["status"] = json!("in_flight");
    v["result"]["fee_paid_msat"] = Value::Null;
    v
}

fn failed_view(p: &Payment) -> Value {
    let mut v = settled(p);
    v["result"] = json!({"status": "failed", "payment_hash": p.payment_hash});
    v
}

type Told = tokio::sync::mpsc::UnboundedReceiver<Result<String, ActionError>>;

/// The watcher on `state`, with what it tells the page.
fn watching(state: &Arc<NodeState>) -> (Told, tokio::task::JoinHandle<()>) {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let s = state.clone();
    let task = tokio::spawn(async move { watch(&s, FAST, move |said, _, _| { let _ = tx.send(said); }).await });
    (rx, task)
}

async fn told(rx: &mut Told) -> Result<String, ActionError> {
    tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv()).await.expect("the page was never told").unwrap()
}

/// A payment the box answered "in flight": the record stays open. `then`: the box's record, ask by ask.
async fn open_payment(p: &Payment, then: Vec<Value>) -> (Arc<NodeState>, Arc<Mutex<Vec<(String, String)>>>, tokio::task::JoinHandle<()>, tempfile::TempDir) {
    let mut replies = up_to_signature(p);
    replies.push((approve(), 202, in_flight_view(p)));
    replies.extend(then.into_iter().map(|v| (approval(), 200, v)));
    let (state, seen, server) = scripted(replies).await;
    let dir = with_journal(&state);
    assert_eq!(approve_and_pay(&state, "requester", KEY, p, signs).await.unwrap().status, "inflight");
    assert!(pending(&state).is_some());
    *state.ready.lock().unwrap() = true;
    (state, seen, server, dir)
}

/// The host's own asks: reads of the approval's record after the send (the
/// first five requests are the payment itself).
fn asks(seen: &Arc<Mutex<Vec<(String, String)>>>) -> usize {
    seen.lock().unwrap().iter().skip(5).filter(|(l, _)| *l == approval()).count()
}

/// It only reads the box's record of this approval: never the approve route, a payment or a send.
fn only_reads(seen: &Arc<Mutex<Vec<(String, String)>>>) {
    let seen = seen.lock().unwrap();
    assert_eq!(seen.iter().filter(|(l, _)| *l == approve()).count(), 1, "approved again");
    assert!(seen.iter().skip(5).all(|(l, _)| *l == approval()), "{seen:?}");
}

#[test]
fn it_asks_soon_after_the_send_then_every_half_minute_then_every_five_minutes() {
    let at: Vec<u64> = (0..4).scan(0, |t, s| { *t += next_ask(s).as_secs(); Some(*t) }).collect();
    assert_eq!(at, vec![3, 5, 10, 20]);
    assert!((4..24).all(|s| next_ask(s).as_secs() == 30));
    assert!((24..40).all(|s| next_ask(s).as_secs() == 300));
}

/// In flight, then settled on the third ask: the page is told without a
/// press, and a message or a new payment goes again.
#[tokio::test]
async fn a_payment_in_flight_settled_on_the_third_ask_frees_everything_without_a_press() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![in_flight_view(&p), in_flight_view(&p), settled(&p)]).await;
    assert!(no_pending_spend(&state).is_err(), "held while open");
    let (mut rx, task) = watching(&state);
    let said = told(&mut rx).await.unwrap();
    task.abort();
    server.await.unwrap();
    assert!(said.contains("settled"), "{said}");
    assert_eq!(asks(&seen), 3);
    only_reads(&seen);
    assert!(pending(&state).is_none());
    assert_eq!(book(&state), vec![(1_012, true)]);
    assert!(no_pending_spend(&state).is_ok(), "a message would wait still");
    // (No device key in this test: a new payment stops later, never at the open one.)
    let next = before_asking(&state).err().map(|e| ActionError::from(e).message);
    assert_ne!(next.as_deref(), Some(spend_journal::HELD_BY_PAYMENT), "a new payment would wait still");
}

#[tokio::test]
async fn a_failed_payment_is_told_as_not_paid_and_frees_everything() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![failed_view(&p)]).await;
    let (mut rx, task) = watching(&state);
    let said = told(&mut rx).await.unwrap();
    task.abort();
    server.await.unwrap();
    assert!(said.starts_with("Not paid"), "{said}");
    only_reads(&seen);
    assert!(pending(&state).is_none());
    assert_eq!(book(&state), vec![]);
}

/// The box does not know yet: nothing is told, the record stays, and it keeps asking.
#[tokio::test]
async fn while_the_box_does_not_know_the_record_stays_and_it_keeps_asking() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![in_flight_view(&p); 5]).await;
    let (mut rx, task) = watching(&state);
    tokio::time::timeout(std::time::Duration::from_secs(10), async { while asks(&seen) < 5 { tokio::time::sleep(std::time::Duration::from_millis(5)).await } }).await.unwrap();
    task.abort();
    server.await.unwrap();
    assert!(rx.try_recv().is_err(), "told while nothing is known");
    only_reads(&seen);
    assert!(pending(&state).is_some());
    assert!(no_pending_spend(&state).is_err());
}

/// After a restart the open record is asked about at once.
#[tokio::test]
async fn after_a_restart_it_asks_at_once() {
    let p = payment();
    let (state, _seen, server, dir) = open_payment(&p, vec![]).await;
    server.await.unwrap();
    drop(state);
    let (fresh, server) = restarted_with(&dir, vec![(approval(), 200, settled(&p))]).await;
    *fresh.ready.lock().unwrap() = true;
    let (mut rx, task) = watching(&fresh);
    assert!(told(&mut rx).await.is_ok());
    task.abort();
    server.await.unwrap();
    assert!(pending(&fresh).is_none());
}

/// The box gone: no asks. Back: an ask at once.
#[tokio::test]
async fn while_the_box_is_gone_it_does_not_ask_and_asks_at_once_when_it_is_back() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![settled(&p)]).await;
    *state.ready.lock().unwrap() = false;
    let (mut rx, task) = watching(&state);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(asks(&seen), 0, "asked a box that is not ready");
    *state.ready.lock().unwrap() = true;
    assert!(told(&mut rx).await.is_ok());
    task.abort();
    server.await.unwrap();
    assert!(pending(&state).is_none());
}

/// Another box: its record is not this box's, so nothing is asked. This box back: asked.
#[tokio::test]
async fn another_box_is_never_asked_about_this_boxs_payment() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![settled(&p)]).await;
    let own = state.node_id.lock().unwrap().clone();
    *state.node_id.lock().unwrap() = Some("03".to_owned() + &"ef".repeat(32));
    let (mut rx, task) = watching(&state);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(asks(&seen), 0, "asked another box");
    assert!(pending(&state).is_some());
    *state.node_id.lock().unwrap() = own;
    assert!(told(&mut rx).await.is_ok());
    task.abort();
    server.await.unwrap();
}

/// A press on Check at the same moment: one ask between them, settled once,
/// and the page is never told "nothing pending" by the host's own check.
#[tokio::test]
async fn a_press_on_check_at_the_same_moment_asks_once() {
    let p = payment();
    for _ in 0..5 {
        let (state, seen, server, _dir) = open_payment(&p, vec![settled(&p)]).await;
        let (mut rx, task) = watching(&state);
        let pressed = do_spend_reconcile(&state).await;
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        task.abort();
        server.await.unwrap();
        assert_eq!(asks(&seen), 1);
        assert!(pending(&state).is_none());
        let heard: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        assert!(heard.len() <= 1, "{heard:?}");
        assert!(heard.iter().all(|h| !matches!(h, Ok(t) if t == NO_PENDING_SPEND)), "{heard:?}");
        // Whoever asked, the person hears it once with the box's word.
        let words: Vec<String> = heard.into_iter().map(|h| h.unwrap()).chain([pressed.unwrap()]).filter(|t| t != NO_PENDING_SPEND).collect();
        assert_eq!(words.len(), 1, "{words:?}");
    }
}

/// Never beside a send: while the money lock is held, it waits.
#[tokio::test]
async fn it_never_asks_while_a_send_is_under_way() {
    let p = payment();
    let (state, seen, server, _dir) = open_payment(&p, vec![settled(&p)]).await;
    let sending = state.money.lock().await;
    let (mut rx, task) = watching(&state);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(asks(&seen), 0, "asked beside a send");
    drop(sending);
    assert!(told(&mut rx).await.is_ok());
    task.abort();
    server.await.unwrap();
}

/// A send that just returned is followed up soon, from the start of the pace.
#[tokio::test]
async fn a_send_that_leaves_a_record_open_is_asked_about_soon() {
    let p = payment();
    let mut replies = up_to_signature(&p);
    replies.push((approve(), 202, in_flight_view(&p)));
    replies.push((approval(), 200, settled(&p)));
    let (state, seen, server) = scripted(replies).await;
    let _dir = with_journal(&state);
    *state.ready.lock().unwrap() = true;
    let (mut rx, task) = watching(&state);
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    approve_and_pay(&state, "requester", KEY, &p, signs).await.unwrap();
    state.pay_watch.sent();
    assert!(told(&mut rx).await.is_ok());
    task.abort();
    server.await.unwrap();
    only_reads(&seen);
}

/// Pause all and a stop of spending stop paying, never reading: the open
/// payment is still asked about and settled.
#[tokio::test]
async fn pause_all_and_a_stop_of_spending_do_not_stop_the_reading() {
    let p = payment();
    for gap in [Gap::PauseAll, Gap::SpendingStopped] {
        let (state, seen, server, _dir) = open_payment(&p, vec![settled(&p)]).await;
        happens(&state, gap);
        let (mut rx, task) = watching(&state);
        assert!(told(&mut rx).await.is_ok(), "{gap:?}");
        task.abort();
        server.await.unwrap();
        only_reads(&seen);
        assert!(pending(&state).is_none(), "{gap:?}");
    }
}

/// A box that is away while an ask is long due is looked at with a rest in between.
#[test]
fn an_ask_that_is_due_never_spins_while_the_box_is_away() {
    use std::time::Duration;
    let pace = Pace::LIVE;
    assert_eq!(rest(true, false, Some(Duration::ZERO), pace), pace.look, "due, box away");
    assert_eq!(rest(true, false, None, pace), pace.look);
    assert_eq!(rest(true, true, Some(Duration::from_millis(500)), pace), Duration::from_millis(500), "due soon, box ready");
    assert_eq!(rest(true, true, Some(Duration::from_secs(300)), pace), pace.look);
    assert_eq!(rest(false, true, None, pace), pace.idle, "nothing open");
}

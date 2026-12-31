//! Real local SQLite, filesystem and receipt code. No CLI, app window or network.
use super::*;

const REMOTE: &str = "e9cecd82-7d24-4d64-a19c-2df52785cfad";
const SUBMIT: &str = "149b6543-25c2-44d1-92cd-ca39a5783eee";

fn shot() -> Value {
    json!({"id":"s","platform":"dreamina","mode":"raw","originals":{"dreamina/test":"원문"},
        "refs":[],"model":"test","aspect":"9:16","cuts":[{"frames":96}]})
}

fn order() -> Value {
    json!({"scope":ws::sha(b"account"),"submit":SUBMIT,"remote":REMOTE,"node":"node1",
        "state":"unknown","model":"test","version":"v1","scene":"s","input":source("v1",&shot()).unwrap(),
        "request":"request1","ceiling":4,"frames":96,"aspect":"9:16","image":false})
}

fn operation() -> Value {
    json!({"operationRef":SUBMIT,"state":"succeeded",
        "resources":[{"resourceId":"result1","state":"succeeded"}]})
}
fn item(n: Value) -> Value {
    json!({"resourceId":"result1","submitId":SUBMIT,"creditsAmount":n})
}
fn spec(n: u64) -> Value {
    json!({"resourceId":"result1","type":"video","status":"succeeded","generationKind":"sample",
        "creditsAmount":n,"video":{"resolution":"480p","width":432,"height":768,"fps":24,"durationSeconds":4}})
}

struct Fixture {
    db: Connection,
    w: Workspace,
    project: String,
    root: PathBuf,
    dir: tempfile::TempDir,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("studio-orders-")
            .tempdir()
            .unwrap();
        let mut db = storage::open(&dir.path().join("stage19.sqlite")).unwrap();
        let p = ws::blank(&db, dir.path(), "검증실").unwrap();
        ws::store(&db, &p).unwrap();
        let (project, _) = ws::create_project(
            &db,
            &p,
            &ws::NewWork {
                title: "수령 시험".into(),
                area: String::new(),
                series: false,
                parent: None,
                summary: String::new(),
            },
        )
        .unwrap();
        let w = Workspace::index(&db, p).unwrap();
        let root = w.locate(&db, Some(&project)).unwrap();
        db.execute(
            "INSERT INTO blocks VALUES('b',?,'B01','시작',0,1,0)",
            [&project],
        )
        .unwrap();
        db.execute_batch(
            "INSERT INTO scenes(id,block_id,code,title,order_index)
            VALUES ('s','b','S01','첫째',0), ('s2','b','S02','둘째',1)",
        )
        .unwrap();
        for (id, scene, number) in [("v1", "s", 1), ("v2", "s", 2), ("v3", "s2", 1)] {
            let file = format!("{}/{id}.json", ws::SLOTS[1]);
            let report = json!({"file":file});
            let mut s = shot();
            s["id"] = json!(scene);
            let doc = json!({"id":id,"scene":scene,"draft":s,"receipt":report}).to_string();
            fs::write(root.join(&file), &doc).unwrap();
            db.execute("INSERT INTO prompt_versions(id,scene_id,version_no,mode,raw_text,target_model,
                target_platform,preflight_report_json,created_at) VALUES(?,?,?,'raw','원문','test','dreamina',?,0)",
                params![id,scene,number,report.to_string()]).unwrap();
            storage::audit(
                &db,
                &project,
                "prompt_versioned",
                id,
                "시험 발행",
                &json!({}),
                Some(&ws::sha(doc.as_bytes())),
            )
            .unwrap();
        }
        credit_budget::set_limit(&mut db, &project, Some("6")).unwrap();
        Self {
            db,
            w,
            project,
            root,
            dir,
        }
    }
    fn reserve(&mut self) {
        credit_budget::reserve_with(&mut self.db, &self.project, OWNER, "request1", "4", |tx| {
            storage::cas(
                tx,
                &self.project,
                &format!("dreamina/{SUBMIT}"),
                &order(),
                0,
            )?;
            Ok(())
        })
        .unwrap();
    }
    fn reload(&mut self) {
        self.db = Connection::open_in_memory().unwrap();
        self.db = storage::open(&self.dir.path().join("stage19.sqlite")).unwrap();
        self.w = Workspace::index(&self.db, self.w.profile.clone()).unwrap();
    }
    fn job(&self) -> Value {
        receipts::receipt(&self.db, &self.project, SUBMIT).unwrap()
    }
    fn budget(&mut self) -> Value {
        credit_budget::view(&mut self.db, &self.project).unwrap()
    }
}

#[test]
fn restart_holds_unknown_and_settles_actual_zero_once() {
    let mut f = Fixture::new();
    f.reserve();
    f.reload();
    assert_eq!(f.budget()["reserved"], "4");
    assert!(receipts::unused(&f.db, &f.project, "v1", REMOTE, "another").is_err());
    assert!(ensure_unique(&f.db, &f.project, &REMOTE.to_ascii_uppercase(), "node1").is_err());
    assert!(receipts::receipt(&f.db, "other", SUBMIT).is_err());
    assert!(credit_budget::unresolved(&f.db, &f.project, "another-provider", "request1").is_err());
    let job = f.job();
    let unknown = reconcile(
        &job["value"],
        &operation(),
        &[item(Value::Null)],
        |_| panic!(),
    )
    .unwrap();
    assert_eq!(unknown["issue"], "cost_missing");
    persist(&mut f.db, &f.project, &job, &unknown).unwrap();
    assert_eq!(f.budget()["reserved"], "4");
    let job = f.job();
    let free = reconcile(&job["value"], &operation(), &[item(json!(0))], |_| {
        Ok(spec(0))
    })
    .unwrap();
    persist(&mut f.db, &f.project, &job, &free).unwrap();
    f.reload();
    let saved = f.job();
    assert_eq!(saved["value"]["settled"], 0);
    persist(&mut f.db, &f.project, &saved, &free).unwrap();
    assert_eq!(f.budget()["spent"], "0");
    assert_eq!(f.budget()["reserved"], "0");
    assert_eq!(f.budget()["pending"], 0);
    assert!(receipts::unused(&f.db, &f.project, "v1", REMOTE, "node1").is_err());
}

#[test]
fn stale_receipt_rolls_back_settlement_and_allows_one_recovery() {
    let mut f = Fixture::new();
    f.reserve();
    let stale = f.job();
    let next = reconcile(&stale["value"], &operation(), &[item(json!(2))], |_| {
        Ok(spec(2))
    })
    .unwrap();
    receipts::accepted(&f.db, &f.project, SUBMIT).unwrap();
    assert!(persist(&mut f.db, &f.project, &stale, &next).is_err());
    f.reload();
    assert_eq!(f.budget()["spent"], "0");
    assert_eq!(f.budget()["reserved"], "4");
    let latest = f.job();
    assert_eq!(latest["value"]["state"], "submitted");
    persist(&mut f.db, &f.project, &latest, &next).unwrap();
    assert_eq!(f.budget()["spent"], "2");
    assert_eq!(f.budget()["reserved"], "0");
    assert!(persist(&mut f.db, &f.project, &stale, &next).is_err());
    assert_eq!(f.budget()["spent"], "2");
}

#[test]
fn failed_ambiguous_conflicting_and_wrong_ids_never_become_paid_results() {
    let data = order();
    let row = item(json!(2));
    for status in ["failed", "queued", "unknown", "cancelled"] {
        let reply = json!({"operationRef":SUBMIT,"state":status});
        let next = reconcile(&data, &reply, &[], |_| panic!()).unwrap();
        assert!(next["settled"].is_null());
    }
    for rows in [vec![], vec![row.clone(), row.clone()], vec![item(json!(5))]] {
        let next = reconcile(&data, &operation(), &rows, |_| panic!()).unwrap();
        assert!(next["settled"].is_null() && next["video"].is_null());
    }
    let rows = [row];
    let conflict = reconcile(&data, &operation(), &rows, |_| Ok(spec(3))).unwrap();
    assert!(conflict["settled"].is_null() && conflict["video"].is_null());
    assert_eq!(conflict["issue"], "cost_conflict");
    for key in ["projectId", "nodeId", "operationRef"] {
        let mut op = operation();
        op[key] = json!("other");
        assert!(reconcile(&data, &op, &rows, |_| panic!()).is_err());
    }
    for key in ["projectId", "nodeId", "submitId"] {
        let mut op = operation();
        op["resources"][0][key] = json!("other");
        assert!(reconcile(&data, &op, &rows, |_| panic!()).is_err());
    }
    for key in ["projectId", "nodeId"] {
        let mut row = item(json!(2));
        row[key] = json!("other");
        assert!(reconcile(&data, &operation(), &[row], |_| panic!()).is_err());
    }
    for key in ["projectId", "nodeId", "resourceId", "submitId"] {
        let mut video = spec(2);
        video[key] = json!("other");
        assert!(reconcile(&data, &operation(), &rows, |_| Ok(video)).is_err());
    }
}

#[test]
fn receipts_never_copy_credentials_or_resource_links_from_provider_responses() {
    let mut op = operation();
    op["creditConfirmationToken"] = json!("private-test-value");
    let mut row = item(json!(2));
    row["url"] = json!("private-test-value");
    let mut video = spec(2);
    video["video"]["url"] = json!("private-test-value");
    let saved = reconcile(&order(), &op, &[row], |_| Ok(video)).unwrap();
    assert!(!saved.to_string().contains("private-test-value"));
    let public = receipts::report(&saved);
    assert!(public["scope"].is_null() && public["request"].is_null());
    assert_eq!(public["authScope"].as_str().unwrap().len(), 10);
    assert_eq!(public["settled"], 2);
    assert_eq!(public["video"]["fps"], 24.0);
}

#[test]
fn drafts_and_orders_combine_only_inside_the_original_edition() {
    let mut f = Fixture::new();
    for (version, scene, node, verified) in [
        ("v1", "s", "node1", true),
        ("v2", "s", "node2", true),
        ("v3", "s2", "node3", false),
    ] {
        let draft = json!({"scope":order()["scope"],"scene":scene,"version":version,"node":node,
            "remote":REMOTE.to_ascii_uppercase(),"verified":verified,"draftVersion":7,"update":"private"});
        storage::cas(
            &f.db,
            &f.project,
            &format!("dreamina-draft/{REMOTE}/{version}"),
            &draft,
            0,
        )
        .unwrap();
    }
    assert_eq!(ledger::list(&f.db, &f.project, false).unwrap(), json!([]));
    f.reserve();
    f.reload();
    let list = ledger::list(&f.db, &f.project, true).unwrap();
    let rows = items(&list).unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["submit"], SUBMIT);
    assert_eq!(rows[1]["state"], "unverified");
    assert_eq!(rows[1]["scene"], "s2");
    assert_eq!(rows[2]["number"], 2);
    assert_eq!(rows[2]["state"], "saved");
    assert!(rows
        .iter()
        .all(|r| r["scope"].is_null() && r["request"].is_null() && r["update"].is_null()));
    let scope = ws::sha(b"account");
    assert!(ledger::check_draft(&f.db, &f.project, "v1", REMOTE, "node1", &scope).is_ok());
    assert!(ledger::check_draft(&f.db, &f.project, "v1", REMOTE, "node1", "other").is_err());
    assert!(ledger::check_draft(&f.db, &f.project, "v2", REMOTE, "node1", &scope).is_err());
    assert!(ledger::check_draft(&f.db, &f.project, "v3", REMOTE, "node3", &scope).is_err());
    assert!(ledger::check_draft(&f.db, "elsewhere", "v1", REMOTE, "node1", &scope).is_err());
}

#[test]
fn receipt_survives_spec_retry_and_rejects_tampering_after_reopen() {
    let mut f = Fixture::new();
    f.reserve();
    let job = f.job();
    let missing = reconcile(&job["value"], &operation(), &[item(json!(2))], |_| {
        Err(BAD.into())
    })
    .unwrap();
    persist(&mut f.db, &f.project, &job, &missing).unwrap();
    assert_eq!(f.budget()["spent"], "2");
    f.reload();
    let job = f.job();
    assert_eq!(job["value"]["issue"], "spec");
    assert!(
        reconcile(&job["value"], &operation(), &[item(json!(1))], |_| Ok(
            spec(1)
        ))
        .is_err()
    );
    let next = reconcile(&job["value"], &operation(), &[item(json!(2))], |_| {
        Ok(spec(2))
    })
    .unwrap();
    persist(&mut f.db, &f.project, &job, &next).unwrap();
    assert_eq!(f.budget()["spent"], "2");
    let job = f.job();
    let rel = format!("{}/result.mp4", ws::SLOTS[2]);
    let path = f.root.join(&rel);
    // Metadata fixture, deliberately no codec or test rendering.
    fs::write(&path, b"original").unwrap();
    let info = media::Info {
        width: 432,
        height: 768,
        duration: 4.,
        fps: 24.,
        kind: "video".into(),
        hash: file_hash(&path).unwrap(),
    };
    let mut wrong = job["value"].clone();
    wrong["version"] = json!("v2");
    assert!(ledger::published(&f.db, &f.w, &f.project, &wrong).is_err());
    assert!(takes::register_with(
        &mut f.db,
        &f.w,
        &f.project,
        "v2",
        &rel,
        &info,
        "mcp_cli",
        |tx, id| receipts::link(tx, &f.project, &job, id, "user_confirmed"),
    )
    .is_err());
    assert!(f.job()["value"]["take"].is_null());
    assert_eq!(
        f.db.query_row("SELECT COUNT(*) FROM takes", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    let received = takes::register_with(
        &mut f.db,
        &f.w,
        &f.project,
        "v1",
        &rel,
        &info,
        "mcp_cli",
        |tx, id| receipts::link(tx, &f.project, &job, id, "user_confirmed"),
    )
    .unwrap();
    f.reload();
    let checked = ledger::verify_received(&f.db, &f.w, &f.project, SUBMIT).unwrap();
    assert_eq!(checked["id"], received["id"]);
    assert_eq!(checked["version"], "v1");
    let list = ledger::list(&f.db, &f.project, true).unwrap();
    assert_eq!(list[0]["qa"], "pending");
    assert_eq!(list[0]["method"], "user_confirmed");
    assert!(receipts::link(&f.db, &f.project, &job, "other", "official").is_err());
    fs::write(&path, b"changed").unwrap();
    assert!(ledger::verify_received(&f.db, &f.w, &f.project, SUBMIT).is_err());
    fs::write(&path, b"original").unwrap();
    fs::write(f.root.join(ws::SLOTS[1]).join("v1.json"), b"changed").unwrap();
    assert!(ledger::verify_received(&f.db, &f.w, &f.project, SUBMIT).is_err());
}

#[test]
fn authentication_input_and_candidate_binding_are_distinct() {
    let mut auth = json!({"profile":"work","loggedIn":true,"expiresAt":"before"});
    let details = json!({"userId":1});
    let first = login_tag(&identity(&auth, &details).unwrap());
    auth["expiresAt"] = json!("after");
    assert_ne!(first, login_tag(&identity(&auth, &details).unwrap()));
    let scope = ws::sha(b"account");
    assert!(receipts::same_account(&scope, &scope).is_ok());
    assert!(receipts::same_account(&scope, &ws::sha(b"other")).is_err());
    assert!(receipts::same_account("", "").is_err());
    let mut s = shot();
    s["refs"] = json!([{"id":"one"},{"id":"two"}]);
    let before = source("v1", &s).unwrap();
    s["refs"].as_array_mut().unwrap().reverse();
    assert_ne!(before, source("v1", &s).unwrap());
    let mut changed = shot();
    changed["originals"]["dreamina/test"] = json!("다른 원문");
    assert_ne!(
        source("v1", &shot()).unwrap(),
        source("v1", &changed).unwrap()
    );
    let data = order();
    let selected = receipts::selection(&data, "one.mp4", "hash");
    for field in ["scene", "scope", "version", "submit", "resource", "video"] {
        let mut other = data.clone();
        other[field] = json!("other");
        assert_ne!(selected, receipts::selection(&other, "one.mp4", "hash"));
    }
    assert_ne!(selected, receipts::selection(&data, "two.mp4", "hash"));
    assert_ne!(selected, receipts::selection(&data, "one.mp4", "changed"));
}

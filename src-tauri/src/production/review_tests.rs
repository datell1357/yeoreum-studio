//! Isolated work, real schema and append-only audit. Payloads are test bytes,
//! not video decodes. The player tests cover the visual presentation separately.
use super::*;

struct Fixture {
    db: Connection,
    w: Workspace,
    project: String,
    dir: PathBuf,
    meta: Value,
    tmp: tempfile::TempDir,
}

const SOURCE: &[u8] = b"take";
const PREVIEW: &[u8] = b"preview";
const SCORES: &str =
    r#"{"consistency":5,"reality_coherence":4,"controllability":3,"notes":[],"comment":""}"#;

impl Fixture {
    fn new(left: usize, right: usize) -> Self {
        let tmp = tempfile::Builder::new()
            .prefix("studio-review-")
            .tempdir()
            .unwrap();
        let db = storage::open(&tmp.path().join("review.sqlite")).unwrap();
        let p = ws::blank(&db, tmp.path(), "검수실").unwrap();
        ws::store(&db, &p).unwrap();
        let (project, _) = ws::create_project(
            &db,
            &p,
            &ws::NewWork {
                title: "검수 시험".into(),
                area: String::new(),
                series: false,
                parent: None,
                summary: String::new(),
            },
        )
        .unwrap();
        let w = Workspace::index(&db, p).unwrap();
        let root = w.locate(&db, Some(&project)).unwrap();
        let source = format!("{}/take.mp4", ws::SLOTS[2]);
        fs::create_dir(root.join(ws::SLOTS[2]).join("previs")).unwrap();
        let preview = format!("{}/previs/preview.mp4", ws::SLOTS[2]);
        let prompt = format!("{}/version.json", ws::SLOTS[1]);
        let folder = format!("{}/proof", ws::SLOTS[4]);
        let dir = root.join(&folder);
        fs::create_dir(&dir).unwrap();
        fs::write(root.join(&source), SOURCE).unwrap();
        let mut report = json!({"file":prompt});
        if left > 0 {
            fs::write(root.join(&preview), PREVIEW).unwrap();
            report["preview"] = json!({"file":preview,"frames":left,"scene":"s","fps":24,"digest":ws::sha(PREVIEW)});
        }
        let preview_digest = &report["preview"]["digest"];
        let snapshot =
            json!({"id":"v","scene":"s","draft":{"id":"s","refs":[]},"receipt":report}).to_string();
        fs::write(root.join(prompt), &snapshot).unwrap();
        db.execute(
            "INSERT INTO blocks VALUES('b',?,'B01','시작',0,1,0)",
            [&project],
        )
        .unwrap();
        db.execute(
            "INSERT INTO scenes(id,block_id,code,title,order_index) VALUES('s','b','S01','컷',0)",
            [],
        )
        .unwrap();
        db.execute("INSERT INTO prompt_versions(id,scene_id,version_no,mode,raw_text,target_model,target_platform,preflight_report_json,created_at) VALUES('v','s',1,'raw','대사','m','p',?,0)",[report.to_string()]).unwrap();
        storage::audit(
            &db,
            &project,
            "prompt_versioned",
            "v",
            "발행",
            &json!({}),
            Some(&ws::sha(snapshot.as_bytes())),
        )
        .unwrap();
        db.execute("INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,adapter_kind,media_kind,file_rel_path,file_sha256,resolution_tier)
            VALUES('t','s','v','T1','fresh_root','manual_import','video',?,?,'other')",params![source,ws::sha(SOURCE)]).unwrap();
        let track = |name: &str, n: usize| {
            (0..n)
                .map(|i| {
                    let bytes = format!("{name}{i}");
                    fs::write(dir.join(format!("{name}{i:05}.png")), &bytes).unwrap();
                    ws::sha(bytes.as_bytes())
                })
                .collect::<Vec<_>>()
        };
        let hashes =
            json!({"id":"t","version":"v","source":ws::sha(SOURCE),"preview":preview_digest,
            "a":track("a",left),"b":track("b",right),"s":track("s",right),"fps":24,"scan":{}})
            .to_string();
        fs::write(dir.join("frames.json"), &hashes).unwrap();
        let meta = json!({"folder":folder,"id":"t","version":"v","hash":ws::sha(SOURCE),"preview":preview_digest,
            "left":left,"right":right,"count":if left==0 {right} else {left.min(right)},"fps":24,"scan":{},"blocking":null,"proof":ws::sha(hashes.as_bytes())});
        storage::cas(&db, &project, "proof/t", &meta, 0).unwrap();
        Self {
            db,
            w,
            project,
            dir,
            meta,
            tmp,
        }
    }

    fn take(&self) -> Take {
        Take::get(&self.db, &self.w, &self.project, "t").unwrap()
    }
    fn images(&self, frames: &[usize], strip: bool) -> Res<Value> {
        review::images(
            &self.db,
            &self.w,
            &self.project,
            "t",
            self.meta["proof"].as_str().unwrap(),
            frames.to_vec(),
            strip,
        )
    }
    fn record(&mut self, tail: Value) -> Res<()> {
        let t = self.take();
        let mut scores: review::Scores = serde_json::from_str(SCORES).unwrap();
        scores.notes.push(review::Note {
            frame: self.meta["right"].as_u64().unwrap() as u32 - 1,
            text: "끝".into(),
        });
        let v = review::Verdict {
            proof: self.meta["proof"].as_str().unwrap().into(),
            scores,
            status: "passed".into(),
            tail: serde_json::from_value(tail).map_err(msg)?,
            failure: None,
            refund: None,
        };
        review::record(&mut self.db, &self.w, &self.project, &t, v)
    }
    fn change(&mut self, locked: bool, review: Value) -> Res<()> {
        let change:LockChange = serde_json::from_value(json!({"id":"t","hash":self.meta["hash"],"locked":locked,"approved":true,"review":review})).unwrap();
        lock(&mut self.db, &self.w, &self.project, &change)
    }
    fn range(&self) -> Value {
        let scores: String = self
            .db
            .query_row("SELECT qa_scores_json FROM takes WHERE id='t'", [], |r| {
                r.get(0)
            })
            .unwrap();
        serde_json::from_str::<Value>(&scores).unwrap()["range"].take()
    }
    fn end(&self) -> Res<u32> {
        review::allowed_end(
            &self.db,
            &self.project,
            &self.take(),
            self.meta["right"].as_u64().unwrap() as u32,
        )
    }
    fn legacy_lock(&self) {
        let mut scores: Value = serde_json::from_str(SCORES).unwrap();
        let body = json!({"take":"t","version":"v","digest":self.meta["hash"],"frames":self.meta,
            "review":{"proof":self.meta["proof"],"status":"passed","scores":scores},"at":1})
        .to_string();
        fs::write(self.dir.join("legacy.json"), &body).unwrap();
        scores["proof"] = self.meta["proof"].clone();
        scores["at"] = json!(1);
        storage::audit(&self.db,&self.project,"take_reviewed","t","채택",
            &json!({"status":"passed","scores":scores,"file":format!("{}/legacy.json",self.meta["folder"].as_str().unwrap())}), Some(&ws::sha(body.as_bytes()))).unwrap();
        storage::audit(
            &self.db,
            &self.project,
            "take_locked",
            "t",
            "잠금",
            &json!({"unlock":false,"code":"T1","at":2}),
            Some(&ws::sha(SOURCE)),
        )
        .unwrap();
        self.db.execute("UPDATE takes SET qa_status='passed',qa_scores_json=?,is_locked=1,locked_sha256=file_sha256,locked_at=2 WHERE id='t'",[scores.to_string()]).unwrap();
    }
}

#[test]
fn standalone_review_requires_the_last_frame_and_survives_reopening() {
    let mut f = Fixture::new(0, 97);
    assert!(f.images(&[95, 96], false).unwrap()[1]["endReceipt"].is_null());
    assert!(f.images(&[96], true).unwrap()[0]["endReceipt"].is_null());
    assert!(f.record(Value::Null).is_err());
    assert!(f.record(json!({"choice":"exclude"})).is_err());
    assert!(f
        .record(json!({"choice":"standalone","frame":96,"receipt":"invalid"}))
        .is_err());
    let receipt = f.images(&[96], false).unwrap()[0]["endReceipt"].take();
    assert!(receipt.is_string());
    assert!(f
        .record(json!({"choice":"include","frame":96,"receipt":receipt}))
        .is_err());
    assert!(f
        .record(json!({"choice":"standalone","frame":95,"receipt":receipt}))
        .is_err());
    let decision = json!({"choice":"standalone","frame":96,"receipt":receipt});
    f.record(decision.clone()).unwrap();
    assert!(f.record(decision).is_err());
    let range = f.range();
    assert_eq!(range["choice"], "standalone");
    assert_eq!(range["common"], 0);
    assert_eq!(range["last"], json!({"frame":96,"hash":ws::sha(b"b96")}));
    assert_eq!(range["end"], 97);
    assert!(f.end().is_err());
    assert!(f.change(true, Value::Null).is_err());
    assert!(f.change(true, json!("stale")).is_err());
    f.change(true, range["id"].clone()).unwrap();
    f.db = storage::open(&f.tmp.path().join("review.sqlite")).unwrap();
    assert_eq!(f.end().unwrap(), 97);
    assert!(review::cut_frame(&f.db, &f.w, &f.project, "t", 96, false).is_ok());
    assert!(review::cut_frame(&f.db, &f.w, &f.project, "t", 97, false).is_err());
    fs::write(f.dir.join("b00096.png"), b"changed").unwrap();
    assert!(f.end().is_err());
}

#[test]
fn standalone_cannot_replace_a_lost_comparison_or_inherit_a_legacy_lock() {
    let mut paired = Fixture::new(2, 3);
    let receipt = paired.images(&[2], false).unwrap()[0]["endReceipt"].take();
    assert!(paired
        .record(json!({"choice":"standalone","frame":2,"receipt":receipt}))
        .is_err());
    let t = paired.take();
    let preview = paired
        .w
        .locate(&paired.db, Some(&paired.project))
        .unwrap()
        .join(t.report["preview"]["file"].as_str().unwrap());
    fs::rename(&preview, preview.with_extension("missing")).unwrap();
    assert!(paired.record(json!({"choice":"exclude"})).is_err());
    fs::write(preview, b"changed").unwrap();
    assert!(paired.record(json!({"choice":"exclude"})).is_err());
    let legacy = Fixture::new(0, 3);
    legacy.legacy_lock();
    assert!(legacy.end().is_err());
}

#[test]
fn one_frame_standalone_rechecks_source_and_verdict_at_lock() {
    let mut f = Fixture::new(0, 1);
    let receipt = f.images(&[0], false).unwrap()[0]["endReceipt"].take();
    f.record(json!({"choice":"standalone","frame":0,"receipt":receipt}))
        .unwrap();
    let id = f.range()["id"].clone();
    fs::write(f.take().path, b"changed").unwrap();
    assert!(f.change(true, id.clone()).is_err());
    fs::write(f.take().path, SOURCE).unwrap();
    let file = fs::read_dir(&f.dir)
        .unwrap()
        .flatten()
        .find(|e| {
            e.file_name().to_string_lossy().ends_with(".json") && e.file_name() != "frames.json"
        })
        .unwrap()
        .path();
    fs::write(file, b"{}").unwrap();
    assert!(f.change(true, id).is_err());
}

#[test]
fn image_review_has_no_video_receipt_or_range() {
    let mut f = Fixture::new(0, 1);
    fs::write(f.w.profile.assets_root.join("sheet.png"), SOURCE).unwrap();
    f.db.execute(
        "UPDATE takes SET media_kind='image', file_rel_path='sheet.png' WHERE id='t'",
        [],
    )
    .unwrap();
    assert!(f.images(&[0], false).unwrap()[0]["endReceipt"].is_null());
    f.record(Value::Null).unwrap();
    assert!(f.range().is_null());
    f.change(true, Value::Null).unwrap();
    review::validate_record(&f.db, &f.w, &f.project, &f.take()).unwrap();
}

#[test]
fn only_the_actual_last_result_can_authorize_inclusion() {
    let mut f = Fixture::new(60, 72);
    let rows = f.images(&[59, 60, 71], false).unwrap();
    assert!(rows[0]["left"].is_string());
    assert!(rows[1]["left"].is_null() && rows[2]["left"].is_null());
    assert!(rows[2]["endReceipt"].is_null());
    assert!(f.images(&[71], true).unwrap()[0]["endReceipt"].is_null());
    assert!(f.images(&[72], false).is_err());
    assert!(f.record(Value::Null).is_err());
    assert!(f
        .record(json!({"choice":"include","frame":71,"receipt":"forged"}))
        .is_err());
    assert!(f.record(json!({"choice":"exclude","end":72})).is_err());
    let last = f.images(&[71], false).unwrap()[0]["endReceipt"].take();
    assert!(last.is_string());
    assert!(f
        .record(json!({"choice":"include","frame":70,"receipt":last}))
        .is_err());
    let include = json!({"choice":"include","frame":71,"receipt":last});
    f.record(include.clone()).unwrap();
    assert!(f.record(include).is_err());
    let range = f.range();
    assert_eq!(range["last"]["frame"], 71);
    assert_eq!(range["last"]["hash"], ws::sha(b"b71"));
    assert_eq!(range["end"], 72);
    assert!(f.end().is_err());
    assert!(f.change(true, Value::Null).is_err());
    assert!(f.change(true, json!("stale")).is_err());
    f.change(true, range["id"].clone()).unwrap();
    assert_eq!(f.end().unwrap(), 72);
    assert!(review::cut_frame(&f.db, &f.w, &f.project, "t", 71, false).is_ok());
    assert!(f.images(&[71], false).unwrap()[0]["endReceipt"].is_null());
    assert!(review::allowed_end(&f.db, "other", &f.take(), 72).is_err());
    assert!(review::allowed_end(&f.db, &f.project, &f.take(), 73).is_err());
    fs::write(f.dir.join("b00071.png"), b"changed").unwrap();
    assert!(f.end().is_err());
}

#[test]
fn exclusion_survives_restart_and_cannot_be_extended_by_an_old_receipt() {
    let mut f = Fixture::new(2, 3);
    let receipt = f.images(&[2], false).unwrap()[0]["endReceipt"].take();
    f.record(json!({"choice":"exclude"})).unwrap();
    let range = f.range();
    assert_eq!(range["end"], 2);
    assert!(f
        .record(json!({"choice":"include","frame":2,"receipt":receipt}))
        .is_err());
    f.change(true, range["id"].clone()).unwrap();
    f.db = storage::open(&f.tmp.path().join("review.sqlite")).unwrap();
    assert_eq!(f.end().unwrap(), 2);
    assert!(review::cut_frame(&f.db, &f.w, &f.project, "t", 2, true).is_err());
    assert!(review::cut_frame(&f.db, &f.w, &f.project, "t", 2, false).is_err());
    f.change(false, Value::Null).unwrap();
    let receipt = f.images(&[2], false).unwrap()[0]["endReceipt"].take();
    f.record(json!({"choice":"include","frame":2,"receipt":receipt}))
        .unwrap();
    assert!(f.change(true, range["id"].clone()).is_err());
    fs::write(f.take().path, b"changed").unwrap();
    assert!(f.change(true, f.range()["id"].clone()).is_err());
}

#[test]
fn last_frame_receipts_expire_on_lock_change_and_restart() {
    let mut f = Fixture::new(2, 3);
    f.record(json!({"choice":"exclude"})).unwrap();
    let last = f.images(&[2], false).unwrap()[0]["endReceipt"].take();
    f.change(true, f.range()["id"].clone()).unwrap();
    f.change(false, Value::Null).unwrap();
    assert!(f
        .record(json!({"choice":"include","frame":2,"receipt":last}))
        .is_err());
    let second = f.images(&[2], false).unwrap()[0]["endReceipt"].take();
    assert_ne!(last, second);
    f.db = storage::open(&f.tmp.path().join("review.sqlite")).unwrap();
    assert!(f
        .record(json!({"choice":"include","frame":2,"receipt":second}))
        .is_err());
    let third = f.images(&[2], false).unwrap()[0]["endReceipt"].take();
    fs::write(f.dir.join("b00002.png"), b"changed").unwrap();
    assert!(f.images(&[2], false).is_err());
    assert!(f
        .record(json!({"choice":"include","frame":2,"receipt":third}))
        .is_err());
    assert_eq!(f.range()["choice"], "exclude");
}

#[test]
fn incoming_videos_exclude_registered_takes() {
    let f = Fixture::new(2, 3);
    fs::write(f.take().path.with_file_name("camera.MP4"), b"camera").unwrap();
    assert_eq!(
        incoming_files(&f.db, &f.w, &f.project).unwrap(),
        json!(["camera.MP4"])
    );
}

#[test]
fn legacy_locks_preserve_the_common_range_without_writing_history() {
    for (left, right) in [(60, 72), (3, 3), (4, 2)] {
        let mut f = Fixture::new(left, right);
        f.legacy_lock();
        let before = f.db.total_changes();
        assert_eq!(f.end().unwrap(), left.min(right) as u32);
        assert_eq!(f.db.total_changes(), before);
        f.change(false, Value::Null).unwrap();
        if left < right {
            assert!(f.change(true, Value::Null).is_err());
        } else {
            f.change(true, Value::Null).unwrap();
            assert_eq!(f.end().unwrap(), right as u32);
        }
    }
}

#[test]
fn a_lock_flag_alone_or_an_edited_proof_is_not_an_approval() {
    let mut f = Fixture::new(3, 3);
    f.record(Value::Null).unwrap();
    f.db.execute(
        "UPDATE takes SET is_locked=1,locked_sha256=file_sha256,locked_at=2",
        [],
    )
    .unwrap();
    assert!(f.end().is_err());
    let f = Fixture::new(2, 3);
    f.legacy_lock();
    let mut meta = f.meta.clone();
    meta["count"] = json!(3);
    storage::cas(&f.db, &f.project, "proof/t", &meta, 1).unwrap();
    assert!(f.end().is_err());
    storage::cas(&f.db, &f.project, "proof/t", &f.meta, 2).unwrap();
    fs::write(f.dir.join("legacy.json"), b"{}").unwrap();
    assert!(f.end().is_err());
}

#[test]
fn existing_request_shapes_work_and_an_end_cannot_be_supplied_by_the_caller() {
    let lock = json!({"kind":"lock","id":"t","locked":true,"hash":"raw","approved":true});
    let record = json!({"kind":"record","id":"t","proof":"raw","status":"passed","scores":serde_json::from_str::<Value>(SCORES).unwrap()});
    for mut request in [lock, record] {
        assert!(serde_json::from_value::<Request>(request.clone()).is_ok());
        request["end"] = json!(72);
        assert!(serde_json::from_value::<Request>(request).is_err());
    }
}

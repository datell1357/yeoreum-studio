//! Recovery and ownership tests use only local fixture bytes, never a server or codec.
use super::*;

#[test]
fn requests_do_not_accept_a_path_or_workflow() {
    for key in ["path", "graph", "url", "model"] {
        let mut request =
            json!({"kind":"submit","version":uid(),"hash":ws::sha(b"a"),"approved":true});
        assert!(serde_json::from_value::<Request>(request.clone()).is_ok());
        request[key] = json!("override");
        assert!(serde_json::from_value::<Request>(request).is_err());
    }
    assert!(serde_json::from_value::<Request>(json!({"kind":"collect","job":uid()})).is_err());
}

#[test]
fn restart_and_single_receipt_preserve_source() {
    let tmp = tempfile::Builder::new()
        .prefix("studio-upscale-")
        .tempdir()
        .unwrap();
    let file = tmp.path().join("state.sqlite");
    let db = storage::open(&file).unwrap();
    let p = ws::blank(&db, tmp.path(), "시험실").unwrap();
    ws::store(&db, &p).unwrap();
    let (project, _) = ws::create_project(
        &db,
        &p,
        &ws::NewWork {
            title: "영상 보정".into(),
            area: String::new(),
            series: false,
            parent: None,
            summary: String::new(),
        },
    )
    .unwrap();
    let mut w = Workspace::index(&db, p).unwrap();
    let root = w.locate(&db, Some(&project)).unwrap();
    let preview = format!("{}/previs/preview.mp4", ws::SLOTS[2]);
    let hash = ws::sha(b"source");
    fs::create_dir(root.join(ws::SLOTS[2]).join("previs")).unwrap();
    fs::write(root.join(&preview), b"source").unwrap();
    let prompt = format!("{}/v.json", ws::SLOTS[1]);
    let fields: Value = draft::HEADINGS
        .iter()
        .map(|(k, _)| (*k, json!("검사")))
        .collect();
    let shot = json!({"id":"s","refs":[],"aspect":"9:16","cuts":[{"frames":60}],"fields":fields,"mode":"blocks"});
    let report = json!({"file":prompt,"preview":{"file":preview,"scene":"s","digest":hash,"fps":24,"frames":60,
        "width":432,"height":768,"stamp":draft::output_stamp(&shot).unwrap()}});
    let snapshot = json!({"id":"v","scene":"s","draft":shot,"receipt":report}).to_string();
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
    db.execute("INSERT INTO prompt_versions(id,scene_id,version_no,mode,raw_text,target_model,target_platform,preflight_report_json,created_at)
        VALUES('v','s',1,'blocks','검사','m','local',?,0)",[report.to_string()]).unwrap();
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
    let id = uid();
    let mut job = Job {
        job: id.clone(),
        input: Input {
            version: "v".into(),
            take: None,
            hash,
        },
        scene: "s".into(),
        clip: Clip::new(432, 768, 60).unwrap(),
        created: now(),
        state: State::Unknown,
        output: None,
        result: None,
    };
    job.gate(&db, &w, &project, &shot).unwrap();
    let rev = job.save(&db, &project, 0).unwrap();
    assert!(job.input.existing(&db, &w, &project).unwrap().is_some());
    assert!(job.input.existing(&db, &w, "other").unwrap().is_none());
    assert!(Job::load(&db, &w, "other", &id).is_err());
    job.state = State::Ready;
    job.output = Some(format!("ys_ai_{id}_00001_.mp4"));
    job.save(&db, &project, rev).unwrap();
    drop(db);
    let mut db = storage::open(&file).unwrap();
    let (mut job, rev) = Job::load(&db, &w, &project, &id).unwrap();
    assert_eq!(job.state, State::Ready);
    assert_eq!(list(&db, &project).unwrap().len(), 1);
    fs::write(root.join(&preview), b"change").unwrap();
    assert!(job
        .register(&mut db, &mut w, &project, rev, b"output")
        .is_err());
    fs::write(root.join(&preview), b"source").unwrap();
    let dst = root.join(ws::SLOTS[2]).join(format!("AI화질개선_{id}.mp4"));
    fs::write(&dst, b"other").unwrap();
    assert!(job
        .register(&mut db, &mut w, &project, rev, b"output")
        .is_err());
    assert_eq!(fs::read(&dst).unwrap(), b"other");
    // Simulate a crash after the no-clobber write and before SQLite commit.
    fs::write(&dst, b"output").unwrap();
    let (mut job, rev) = Job::load(&db, &w, &project, &id).unwrap();
    let result = job
        .register(&mut db, &mut w, &project, rev, b"output")
        .unwrap();
    let (saved, _) = Job::load(&db, &w, &project, &id).unwrap();
    assert_eq!(saved.value(), result);
    assert_eq!(
        saved.input.existing(&db, &w, &project).unwrap(),
        Some(result)
    );
    let video = Input {
        version: saved.input.version.clone(),
        take: Some(saved.result.as_ref().unwrap().id.clone()),
        hash: ws::sha(b"output"),
    };
    assert_eq!(video.resolve(&db, &w, &project).unwrap().2, saved.clip);
    assert!(job
        .register(&mut db, &mut w, &project, rev, b"output")
        .is_err());
    assert_eq!(fs::read(root.join(&preview)).unwrap(), b"source");
    assert_eq!(db.query_row("SELECT count(*) FROM takes WHERE adapter_kind='local_comfyui' AND qa_status='pending' AND is_locked=0",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM audit_events WHERE event_type='take_generated'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    fs::write(dst, b"changed").unwrap();
    assert!(Job::load(&db, &w, &project, &id).is_err());
    assert!(saved.input.existing(&db, &w, &project).is_err());
    assert!(video.resolve(&db, &w, &project).is_err());
}

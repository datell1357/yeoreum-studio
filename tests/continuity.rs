//! Isolated SQLite + work roots. No app window or external service.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

fn setup() -> (tempfile::TempDir, Connection, Workspace, String) {
    let tmp = tempfile::Builder::new()
        .prefix("studio-continuity-")
        .tempdir()
        .unwrap();
    let db = storage::open(&tmp.path().join("test.sqlite")).unwrap();
    let p = ws::blank(&db, tmp.path(), "검수실").unwrap();
    ws::store(&db, &p).unwrap();
    let (project, _) = ws::create_project(
        &db,
        &p,
        &ws::NewWork {
            title: "연속성 검수".into(),
            area: String::new(),
            series: false,
            parent: None,
            summary: String::new(),
        },
    )
    .unwrap();
    let w = Workspace::index(&db, p).unwrap();
    db.execute(
        "INSERT INTO blocks VALUES('b',?,'B01','시작',0,1,0)",
        [&project],
    )
    .unwrap();
    (tmp, db, w, project)
}

fn decode(video: &Path, dir: &Path, track: &str, count: usize) -> Vec<String> {
    let scale = if track == "s" { 144 } else { 576 };
    let filter = format!("setpts=PTS-STARTPTS,fps=24,scale={scale}:{scale}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1");
    let status =
        std::process::Command::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("media/ffmpeg"))
            .current_dir(dir)
            .args([
                "-n",
                "-nostdin",
                "-v",
                "error",
                "-threads",
                "1",
                "-filter_threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-i",
            ])
            .arg(video)
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-vf",
                &filter,
                "-frames:v",
                &count.to_string(),
                "-threads",
                "1",
                "-c:v",
                "png",
                "-start_number",
                "0",
                &format!("{track}%05d.png"),
            ])
            .status()
            .unwrap();
    assert!(status.success());
    (0..count)
        .map(|i| file_hash(&dir.join(format!("{track}{i:05}.png"))).unwrap())
        .collect()
}

fn register(
    db: &Connection,
    w: &Workspace,
    project: &str,
    n: usize,
    movie: Option<&Path>,
) -> Value {
    let root = w.locate(db, Some(project)).unwrap();
    let scene = format!("scene{n}");
    let id = format!("t{n}");
    let version = format!("v{n}");
    let file = format!("{}/{id}.mp4", ws::SLOTS[2]);
    let prompt = format!("{}/{version}.json", ws::SLOTS[1]);
    let folder = format!("{}/{id}", ws::SLOTS[4]);
    let dir = root.join(&folder);
    fs::create_dir(&dir).unwrap();
    let path = root.join(&file);
    let count = if let Some(src) = movie {
        assert!(src.is_file() && !src.is_symlink());
        fs::copy(src, &path).unwrap();
        96
    } else {
        fs::write(&path, b"fixture").unwrap();
        6
    };
    let hash = file_hash(&path).unwrap();
    let track = |name: &str| {
        if movie.is_some() {
            return decode(&path, &dir, name, count);
        }
        let png = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAC0lEQVR4nGNgAAMAAAcAAbKGrPQAAAAASUVORK5CYII=").unwrap();
        (0..count)
            .map(|i| {
                fs::write(dir.join(format!("{name}{i:05}.png")), &png).unwrap();
                ws::sha(&png)
            })
            .collect()
    };
    let report = json!({"file":prompt});
    let draft = json!({"id":scene,"refs":[],"cuts":[
        {"frames":2,"actors":[{"name":"봄","from":[0,0,0],"to":[1,0,0],"pose":"walk"}]},
        {"frames":3,"actors":[]}
    ]});
    let snapshot = json!({"id":version,"scene":scene,"draft":draft,"receipt":report}).to_string();
    fs::write(root.join(&prompt), &snapshot).unwrap();
    db.execute(
        "INSERT INTO scenes(id,block_id,code,title,order_index) VALUES(?,'b',?,'컷',?)",
        params![scene, scene, n as i64],
    )
    .unwrap();
    db.execute("INSERT INTO prompt_versions(id,scene_id,version_no,mode,raw_text,target_model,target_platform,preflight_report_json,created_at) VALUES(?,?,1,'raw','대사','m','p',?,0)",params![version,scene,report.to_string()]).unwrap();
    storage::audit(
        db,
        project,
        "prompt_versioned",
        &version,
        "발행",
        &json!({}),
        Some(&ws::sha(snapshot.as_bytes())),
    )
    .unwrap();
    db.execute("INSERT INTO takes(id,scene_id,prompt_version_id,take_code,lineage_kind,adapter_kind,media_kind,file_rel_path,file_sha256,resolution_tier)
        VALUES(?,?,?,?,'fresh_root','manual_import','video',?,?,'other')",params![id,scene,version,id,file,hash]).unwrap();
    let hashes = json!({"id":id,"version":version,"source":hash,"preview":null,
        "a":[],"b":track("b"),"s":track("s"),"fps":24,"scan":{}});
    let bytes = serde_json::to_vec(&hashes).unwrap();
    let proof = ws::sha(&bytes);
    fs::write(dir.join("frames.json"), &bytes).unwrap();
    let meta = json!({"folder":folder,"id":id,"version":version,"hash":hash,"preview":null,
        "left":0,"right":count,"count":count,"fps":24,"scan":{},"blocking":null,"proof":proof});
    storage::cas(db, project, &format!("proof/{id}"), &meta, 0).unwrap();
    json!({"scene":scene,"version":version,"id":id,"hash":hash,"proof":proof})
}

fn request(
    db: &Connection,
    w: &Workspace,
    project: &str,
    pair: &Value,
    action: Value,
) -> Res<Value> {
    let input = json!({"op":"changes","request":{"kind":"continuity","pair":pair,"action":action}});
    let task: Task = serde_json::from_value(input).map_err(msg)?;
    let Task::Changes {
        request: review_changes::Request::Continuity { pair, action },
    } = task
    else {
        panic!()
    };
    compare(db, w, project, &pair, &action)
}

fn mark(r: &Value, decision: &str) -> Value {
    json!({"kind":"mark","rev":r["rev"],"run":r["run"],"cue":"costume","decision":decision})
}

fn scan(r: &Value, settings: &Value) -> Value {
    json!({"kind":"scan","rev":r["rev"],"settings":settings})
}

#[test]
fn continuity_decisions_survive_reopen_only_for_the_ordered_pair_and_settings() {
    let (tmp, db, w, p) = setup();
    let a = register(&db, &w, &p, 1, None);
    let b = register(&db, &w, &p, 2, None);
    let c = register(&db, &w, &p, 3, None);
    let pair = json!([a, b]);
    let open = json!({"kind":"open"});
    let initial = request(&db, &w, &p, &pair, open.clone()).unwrap();
    assert_eq!(initial["settings"]["frames"], json!([5, 0]));
    assert_eq!(initial["sides"][1]["direction"]["local"], 0);
    assert!(initial["sides"][0]["direction"].is_null());
    let saved = request(&db, &w, &p, &pair, mark(&initial, "allow")).unwrap();
    assert_eq!(saved["marks"]["costume"], "allow");
    assert!(request(&db, &w, &p, &pair, mark(&initial, "recheck")).is_err());
    drop(db);
    let db = storage::open(&tmp.path().join("test.sqlite")).unwrap();
    let w = Workspace::index(&db, w.profile).unwrap();
    let send = |pair: &Value, act: Value| request(&db, &w, &p, pair, act);
    assert_eq!(send(&pair, open.clone()).unwrap(), saved);
    for other in [json!([a, c]), json!([b, a])] {
        let report = send(&other, open.clone()).unwrap();
        assert_eq!(report["marks"], json!({}));
        assert_ne!(report["run"], saved["run"]);
        assert!(send(&other, mark(&initial, "allow")).is_err());
    }
    let base = &saved["settings"];
    let mut prior = saved.clone();
    for field in ["threshold", "frames", "parallel", "step", "region"] {
        let mut next = base.clone();
        match field {
            "threshold" => next[field] = json!(13),
            "frames" => next[field] = json!([4, 1]),
            "parallel" => next[field] = json!(true),
            "step" => next[field] = json!(2),
            _ => next["regions"]["costume"][1][0] = json!(25),
        }
        prior = send(&pair, scan(&prior, &next)).unwrap();
        assert_ne!(prior["run"], saved["run"]);
        assert_eq!(prior["marks"], json!({}));
        let mut wrong = mark(&prior, "allow");
        wrong["run"] = saved["run"].clone();
        assert!(send(&pair, wrong).is_err());
    }
    prior = send(&pair, scan(&prior, base)).unwrap();
    assert_eq!(prior["marks"]["costume"], "allow");
    let checked = send(&pair, mark(&prior, "recheck")).unwrap();
    assert_eq!(checked["marks"]["costume"], "recheck");
    assert_eq!(
        send(&pair, mark(&checked, "clear")).unwrap()["marks"],
        json!({})
    );
    let count: i64 = db.query_row("SELECT COUNT(*) FROM takes WHERE is_locked=0 AND qa_status='pending' AND qa_scores_json IS NULL",[],|r|r.get(0)).unwrap();
    assert_eq!(count, 3);
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM audit_events WHERE event_type IN ('take_reviewed','take_locked')",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn continuity_invalid_pairs_settings_and_unobserved_motion_cannot_be_allowed() {
    let (_tmp, db, w, p) = setup();
    let a = register(&db, &w, &p, 1, None);
    let b = register(&db, &w, &p, 2, None);
    let pair = json!([a, b]);
    let send = |pair: &Value, act: Value| request(&db, &w, &p, pair, act);
    let open = json!({"kind":"open"});
    assert!(send(&json!([a, a]), open.clone()).is_err());
    assert!(request(&db, &w, "other", &pair, open.clone()).is_err());
    for field in ["scene", "version", "id", "hash", "proof"] {
        let mut other = pair.clone();
        other[1][field] = json!("changed");
        assert!(send(&other, open.clone()).is_err());
    }
    let r = send(&pair, open).unwrap();
    for (field, invalid) in [
        ("frames", json!([6, 0])),
        ("step", json!(0)),
        ("step", json!(25)),
        ("results", json!({})),
        ("threshold", json!(0)),
        ("regions", json!({})),
    ] {
        let mut input = r["settings"].clone();
        input[field] = invalid;
        assert!(send(&pair, scan(&r, &input)).is_err());
    }
    let mut input = r["settings"].clone();
    input["regions"]["person"][1] = json!([99, 5, 12, 50]);
    assert!(send(&pair, scan(&r, &input)).is_err());
    assert!(send(&pair, mark(&r, "lock")).is_err());
    let mut input = r["settings"].clone();
    input["frames"] = json!([0, 5]);
    let empty = send(&pair, scan(&r, &input)).unwrap();
    assert!(
        empty["results"]["motion"]["score"].is_null()
            && empty["results"]["motion"]["alert"].is_null()
    );
    let mut m = mark(&empty, "allow");
    m["cue"] = json!("motion");
    assert!(send(&pair, m).is_err());
    assert_eq!(empty["results"]["space"]["score"], 0.0);
}

#[test]
fn continuity_rechecks_manifest_picture_strip_and_published_draft_before_marking() {
    let (_tmp, db, w, p) = setup();
    let pair = json!([
        register(&db, &w, &p, 1, None),
        register(&db, &w, &p, 2, None)
    ]);
    let open = json!({"kind":"open"});
    let r = request(&db, &w, &p, &pair, open.clone()).unwrap();
    let root = w.locate(&db, Some(&p)).unwrap();
    for rel in [
        "05_검수/t1/frames.json",
        "05_검수/t1/b00005.png",
        "05_검수/t2/s00000.png",
        "05_검수/t2/b00004.png",
        "05_검수/t1/s00001.png",
        "02_프롬프트/v2.json",
        "03_테이크/t1.mp4",
    ] {
        let file = root.join(rel);
        let original = fs::read(&file).unwrap();
        fs::write(&file, b"changed").unwrap();
        assert!(
            request(&db, &w, &p, &pair, mark(&r, "allow")).is_err(),
            "{rel}"
        );
        assert!(request(&db, &w, &p, &pair, open.clone()).is_err(), "{rel}");
        fs::write(file, original).unwrap();
    }
    assert_eq!(request(&db, &w, &p, &pair, open).unwrap(), r);
}

// Existing, labelled local footage is intentionally outside the source distribution.
#[test]
#[ignore = "로컬 96프레임 시험 원본 경로 필요"]
fn continuity_local_movies() {
    let clips = PathBuf::from(std::env::var_os("STUDIO_CONTINUITY_CLIPS").unwrap());
    let (tmp, db, w, p) = setup();
    let inputs = ["결과A.mp4", "원본복제.mp4", "결과B.mp4", "변화 대조.mp4"];
    let [a, b, c, d] =
        std::array::from_fn(|i| register(&db, &w, &p, i + 1, Some(&clips.join(inputs[i]))));
    assert_eq!(a["hash"], b["hash"]);
    assert_ne!(a["hash"], c["hash"]);
    println!("영상 SHA-256 {} {} {}", a["hash"], c["hash"], d["hash"]);
    let open = json!({"kind":"open"});
    let same = json!([a, b]);
    let distinct = json!([a, c]);
    let known = json!([a, d]);
    let start = request(&db, &w, &p, &same, open.clone()).unwrap();
    let mut conditions = start["settings"].clone();
    conditions["frames"] = json!([0, 0]);
    conditions["parallel"] = json!(true);
    conditions["step"] = json!(1);
    conditions["threshold"] = json!(10);
    let equal = request(&db, &w, &p, &same, scan(&start, &conditions)).unwrap();
    for cue in ["person", "costume", "space", "motion"] {
        assert_eq!(equal["results"][cue]["score"], 0.0);
    }
    assert_eq!(equal["sides"][0]["image"], equal["sides"][1]["image"]);
    let different = request(&db, &w, &p, &distinct, open.clone()).unwrap();
    println!(
        "다른 씬 95→0 {} 이동 {} {}",
        different["results"], different["sides"][0]["movement"], different["sides"][1]["movement"]
    );
    assert_ne!(
        different["sides"][0]["image"],
        different["sides"][1]["image"]
    );
    assert!(different["results"]
        .as_object()
        .unwrap()
        .values()
        .any(|v| v["score"].as_f64().unwrap() > 0.));

    // 6단계에서 미리 정한 반전 시작 13, 24, 72번. 55번은 의도한 변화.
    // 화면은 그 프레임, 동작은 직전에서 그 프레임으로 넘어가는 변화량을 비교한다.
    let mut prior = request(&db, &w, &p, &known, open.clone()).unwrap();
    let mut matrix = [[0usize; 4]; 4];
    for (frame, positive) in [
        (2, false),
        (13, true),
        (24, true),
        (55, false),
        (72, true),
        (92, false),
    ] {
        for temporal in [false, true] {
            conditions["frames"] = json!([0, if temporal { frame - 1 } else { frame }]);
            prior = request(&db, &w, &p, &known, scan(&prior, &conditions)).unwrap();
            for (i, cue) in ["person", "costume", "space", "motion"].iter().enumerate() {
                if temporal != (*cue == "motion") {
                    continue;
                }
                let row = &prior["results"][cue];
                let alert = row["alert"].as_bool().unwrap();
                let column = match (positive, alert) {
                    (true, true) => 0,
                    (true, false) => 1,
                    (false, true) => 2,
                    (false, false) => 3,
                };
                matrix[i][column] += 1;
                print!("{frame} {cue} {:.4}  ", row["score"].as_f64().unwrap());
            }
        }
        println!();
    }
    println!("적중/누락/오경보/정상 {matrix:?}");
    assert_eq!(matrix, [[3, 0, 1, 2]; 4]);
    let saved = request(&db, &w, &p, &known, mark(&prior, "recheck")).unwrap();
    drop(db);
    let db = storage::open(&tmp.path().join("test.sqlite")).unwrap();
    let w = Workspace::index(&db, w.profile).unwrap();
    assert_eq!(request(&db, &w, &p, &known, open.clone()).unwrap(), saved);
    assert_eq!(request(&db, &w, &p, &same, open.clone()).unwrap(), equal);
    let dir = w.locate(&db, Some(&p)).unwrap().join(ws::SLOTS[2]);
    // Move only our isolated input aside. The repository fixtures stay read-only.
    let original = dir.join("t4.mp4");
    fs::rename(&original, dir.join("held.mp4")).unwrap();
    assert!(request(&db, &w, &p, &known, open.clone()).is_err());
    fs::copy(dir.join("t3.mp4"), &original).unwrap();
    assert!(request(&db, &w, &p, &known, open).is_err());
    assert!(request(&db, &w, &p, &known, mark(&saved, "allow")).is_err());
    for (file, endpoint) in inputs.iter().zip([a, b, c, d]) {
        assert_eq!(file_hash(&clips.join(file)).unwrap(), endpoint["hash"]);
    }
}

// The frozen test workspace already contains three locked, approved scenes.
// Copy only the database checkpoint. Both processes read the original media.
#[test]
#[ignore = "잠금 테이크 3개가 있는 로컬 검수 사본 필요"]
fn continuity_locked_archive() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("_검수/앱-P3-s8prev01")
        .canonicalize()
        .unwrap();
    let tmp = tempfile::Builder::new()
        .prefix("studio-locked-")
        .tempdir()
        .unwrap();
    let archive = root.join("studio.sqlite");
    let digest = file_hash(&archive).unwrap();
    let copy = tmp.path().join("copy.sqlite");
    let restart = std::env::var_os("STUDIO_CONTINUITY_REOPEN").map(PathBuf::from);
    fs::copy(restart.as_ref().unwrap_or(&archive), &copy).unwrap();
    let db = storage::open(&copy).unwrap();
    let profile = ws::by_id(&db, None).unwrap().unwrap();
    for dir in [
        &profile.assets_root,
        &profile.works_root,
        &profile.wiki_root,
    ] {
        assert!(dir.canonicalize().unwrap().starts_with(&root));
    }
    let w = Workspace::index(&db, profile).unwrap();
    let p = &w.projects[0].id;
    let locked = || {
        let mut q = db.prepare("SELECT t.id,t.scene_id,t.prompt_version_id,t.file_sha256,t.qa_scores_json,t.locked_at
            FROM takes t JOIN scenes s ON s.id=t.scene_id
            WHERE t.is_locked=1 AND t.locked_sha256=t.file_sha256 AND t.qa_status='passed' ORDER BY s.code").unwrap();
        q.query_map([], |r| Ok(json!({
            "id":r.get::<_,String>(0)?,"scene":r.get::<_,String>(1)?,"version":r.get::<_,String>(2)?,
            "hash":r.get::<_,String>(3)?,"scores":r.get::<_,String>(4)?,"at":r.get::<_,i64>(5)?
        }))).unwrap().collect::<Result<Vec<Value>,_>>().unwrap()
    };
    let before = locked();
    assert_eq!(before.len(), 3);
    let endpoints:Vec<_> = before.iter().map(|t| {
        let id = t["id"].as_str().unwrap();
        let meta = metadata(&db,p,id).unwrap();
        json!({"id":id,"scene":t["scene"],"version":t["version"],"hash":t["hash"],"proof":meta["proof"]})
    }).collect();
    let pair = json!([endpoints[0], endpoints[1]]);
    let r = request(&db, &w, p, &pair, json!({"kind":"open"})).unwrap();
    assert_eq!(r["settings"]["frames"], json!([59, 0]));
    for side in r["sides"].as_array().unwrap() {
        assert_eq!(side["refs"].as_array().unwrap().len(), 3);
        assert!(side["direction"]["actors"][0]["from"].is_array());
    }
    println!(
        "잠금 씬 59→0 {} {} {}",
        r["results"], r["sides"][0]["movement"], r["sides"][1]["movement"]
    );
    if restart.is_none() {
        assert_eq!(r["rev"], 0);
        let marked = request(&db, &w, p, &pair, mark(&r, "allow")).unwrap();
        assert_eq!(marked["marks"]["costume"], "allow");
    } else {
        assert_eq!(r["rev"], 1);
        assert_eq!(r["marks"], json!({"costume":"allow"}));
        let other = json!([endpoints[0], endpoints[2]]);
        let second = request(&db, &w, p, &other, json!({"kind":"open"})).unwrap();
        assert_eq!(second["marks"], json!({}));
        assert_ne!(second["run"], r["run"]);
        assert_eq!(
            request(&db, &w, p, &pair, json!({"kind":"open"})).unwrap(),
            r
        );
        // The subject is smaller and further left in S02. Reframe the head,
        // torso, left window and walking area separately in the verified shots.
        let mut aligned = r["settings"].clone();
        aligned["regions"] = json!({
            "person":[[56,38,10,7],[35,44,6,5]],
            "costume":[[56,45,9,7],[36,47,5,5]],
            "space":[[0,32,18,15],[0,39,18,11]],
            "motion":[[40,35,41,38],[29,42,20,18]]
        });
        let focus = request(&db, &w, p, &pair, scan(&r, &aligned)).unwrap();
        assert_eq!(focus["marks"], json!({}));
        assert_ne!(focus["run"], r["run"]);
        assert_eq!(focus["sides"][0]["hash"], r["sides"][0]["hash"]);
        assert_eq!(focus["sides"][1]["hash"], r["sides"][1]["hash"]);
        assert_eq!(focus["sides"][0]["movement"]["shift"], json!([5.0, 0.0]));
        assert!(focus["sides"][1]["movement"]["shift"].is_null());
        assert_eq!(r["results"]["costume"]["alert"], false);
        assert_eq!(focus["results"]["costume"]["alert"], true);
        println!(
            "영역 조정 59→0 {} {} {}",
            focus["results"], focus["sides"][0]["movement"], focus["sides"][1]["movement"]
        );
        aligned["step"] = json!(8);
        let longer = request(&db, &w, p, &pair, scan(&focus, &aligned)).unwrap();
        assert!(longer["sides"][0]["movement"]["shift"].is_null());
        assert_eq!(longer["sides"][1]["movement"]["shift"], json!([-5.0, 0.0]));
        println!(
            "8프레임 간격 {} {} {}",
            longer["results"]["motion"],
            longer["sides"][0]["movement"],
            longer["sides"][1]["movement"]
        );
        let restored = request(&db, &w, p, &pair, scan(&longer, &r["settings"])).unwrap();
        assert_eq!(restored["marks"], r["marks"]);
        assert_eq!(restored["results"], r["results"]);
    }
    assert_eq!(before, locked());
    assert_eq!(file_hash(&archive).unwrap(), digest);
    drop(db);
    if restart.is_none() {
        let binary = std::env::current_exe().unwrap();
        let child = std::process::Command::new(binary)
            .args([
                "--ignored",
                "--exact",
                "production::review::continuity::tests::continuity_locked_archive",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("STUDIO_CONTINUITY_REOPEN", &copy)
            .output()
            .unwrap();
        let output = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && output.contains("1 passed"),
            "{output} {}",
            String::from_utf8_lossy(&child.stderr)
        );
        println!("새 시험 프로세스 · 1→2, 1→3, 1→2 복귀 확인\n{output}");
    }
}

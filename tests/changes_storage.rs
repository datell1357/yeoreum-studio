use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

// 2x1 RGB PNGs. Only the left pixel changes. Files off the 0.1 s grid do not exist.
fn fixture(dir: &Path) -> Vec<String> {
    let base = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAC0lEQVR4nGNgAAMAAAcAAbKGrPQAAAAASUVORK5CYII=").unwrap();
    let changed = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4//8/AwMDAA74Av7Ji4P1AAAAAElFTkSuQmCC").unwrap();
    let subtle = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQERFhYGAAAAEzAD32hsKVAAAAAElFTkSuQmCC").unwrap();
    let mut hashes = vec![String::new(); 24];
    for i in [0, 2, 5, 7, 10, 12, 14, 17, 19, 22] {
        let bytes = match i {
            5 | 7 | 17 => &changed,
            12 => &subtle,
            _ => &base,
        };
        fs::write(dir.join(format!("s{i:05}.png")), bytes).unwrap();
        hashes[i] = ws::sha(bytes);
    }
    hashes
}

fn requests() -> Value {
    serde_json::from_str(include_str!("changes_requests.json")).unwrap()
}

fn settings() -> Settings {
    serde_json::from_value(requests()["scan"]["request"]["settings"].take()).unwrap()
}

#[test]
fn request_examples_match_dispatch_and_reject_supplied_results() {
    let mut examples = requests();
    for example in examples.as_object().unwrap().values() {
        serde_json::from_value::<Task>(example.clone()).unwrap();
    }
    examples["mark"]["request"]["decision"] = json!("lock");
    examples["scan"]["request"]["settings"]["events"] = json!([]);
    for name in ["mark", "scan"] {
        assert!(serde_json::from_value::<Task>(examples[name].clone()).is_err());
    }
}

#[test]
fn sampled_pngs_scope_and_truth() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let strip = fixture(&dir);
    let mut rule = settings();
    for target in [
        Category::Face,
        Category::Costume,
        Category::Background,
        Category::Prop,
    ] {
        rule.category = target;
        let report = rule.scan(&dir, &strip, "proof").unwrap();
        assert_eq!(report["samples"], 10);
        assert_eq!(
            report["metrics"],
            json!({"source":"controlled","hits":1,"misses":1,"false_alarms":1})
        );
        assert_eq!(report["events"][0]["frame"], 5);
        assert_eq!(report["events"][1]["frame"], 17);
    }
    rule.region = [50, 0, 50, 100];
    rule.labels = None;
    let clean = rule.scan(&dir, &strip, "proof").unwrap();
    assert_eq!(clean["events"], json!([]));
    assert!(clean["metrics"].is_null());
    let mut timing: Settings =
        serde_json::from_value(requests()["motion"]["request"]["settings"].take()).unwrap();
    let early = timing.scan(&dir, &strip, "proof").unwrap();
    assert_eq!(early["delta"], -7);
    assert_eq!(early["metrics"]["hits"], 1);
    timing.labels.as_mut().unwrap().source = Source::Human;
    let labelled = timing.scan(&dir, &strip, "proof").unwrap();
    assert_eq!(labelled["metrics"]["source"], "human");
    assert_ne!(labelled["run"], early["run"]);
    timing.start = 7;
    assert!(timing.validate(24).is_err()); // prior truth out of range
    rule.reference = Some(4);
    assert!(rule.validate(24).is_err());
    fs::write(dir.join("s00005.png"), b"changed").unwrap();
    assert!(settings().scan(&dir, &strip, "proof").is_err());
}

#[test]
fn marks_survive_reopen_but_never_transfer_to_changed_evidence() {
    let tmp = tempfile::Builder::new()
        .prefix("studio-changes-")
        .tempdir()
        .unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let strip = fixture(&dir);
    let file = dir.join("marks.sqlite");
    let db = storage::open(&file).unwrap();
    let p = ws::blank(&db, &dir, "검수실").unwrap();
    ws::store(&db, &p).unwrap();
    let (project, _) = ws::create_project(
        &db,
        &p,
        &ws::NewWork {
            title: "변화 검사".into(),
            area: String::new(),
            series: false,
            parent: None,
            summary: String::new(),
        },
    )
    .unwrap();
    let key = "changes/v1/test/proof";
    let mut state = load(&db, &project, key).unwrap();
    let report = settings().scan(&dir, &strip, "proof").unwrap();
    let run = report["run"].as_str().unwrap();
    update(&mut state, report.clone()).unwrap();
    assert!(mark(&mut state, run, 7, &Decision::Allow, &dir, &strip).is_err());
    for decision in [Decision::Problem, Decision::FalseAlarm, Decision::Allow] {
        mark(&mut state, run, 5, &decision, &dir, &strip).unwrap();
        state = save(&db, &project, key, state).unwrap();
        assert_eq!(state["reports"]["face"]["marks"]["5"], json!(decision));
    }
    drop(db);
    let db = storage::open(&file).unwrap();
    let mut reopened = load(&db, &project, key).unwrap();
    assert_eq!(reopened, state);
    update(&mut reopened, report.clone()).unwrap();
    assert_eq!(reopened["reports"]["face"]["marks"]["5"], "allow");
    save(&db, &project, key, reopened).unwrap();
    assert!(save(&db, &project, key, state.clone()).is_err());
    for change in ["proof", "region", "range", "reference", "threshold"] {
        let mut rule = settings();
        match change {
            "region" => rule.region = [50, 0, 50, 100],
            "range" => rule.end = 22,
            "reference" => rule.reference = Some(2),
            "threshold" => rule.threshold = 30,
            _ => {}
        }
        let proof = if change == "proof" { "new" } else { "proof" };
        let mut next = state.clone();
        update(&mut next, rule.scan(&dir, &strip, proof).unwrap()).unwrap();
        assert_eq!(next["reports"]["face"]["marks"], json!({}));
        assert!(mark(&mut next, run, 5, &Decision::Allow, &dir, &strip).is_err());
    }
}

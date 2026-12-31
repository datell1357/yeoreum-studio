use super::*;
use std::time::Instant;
fn spec(id: &str, op: &str, params: Value, hard: bool) -> Value {
    json!({"id":id,"title":id,"severity":if hard{"hard"}else{"soft"},"override_policy":"forbidden",
        "scope":{"steps":[1]},"check":{"engine":"deterministic","op":op,"params":params},"message":"다시 확인하세요."})
}
fn pack(rules: Vec<Value>) -> Res<Pack> {
    let data = json!({"pack_id":"test","pack_name":"검수","version":1,"description":"검사","enabled":true,"rules":rules});
    parse("rules/test.yaml", &data.to_string())
}
fn good_board() -> Board {
    Board {
        nodes: (1..=6)
            .map(|step| Node {
                id: step.to_string(),
                x: col(step) as f64 * 170.,
                y: if step == 2 { 140. } else { 0. },
                width: 120.,
                height: 100.,
                step,
            })
            .collect(),
        edges: [["1", "3"], ["2", "3"], ["3", "4"], ["4", "5"], ["5", "6"]]
            .map(|x| x.map(String::from))
            .to_vec(),
    }
}
#[test]
fn eleven_operators_block_repair_then_recheck() {
    let mut limit = spec(
        "tier",
        "param_lte",
        json!({"key":"resolution","value":480}),
        true,
    );
    limit["scope"]["models"] = json!(["model-*"]);
    let mut adapter = spec(
        "adapter",
        "platform_adapter_forbid",
        json!({"adapters":["api","mcp"]}),
        true,
    );
    adapter["scope"]["platforms"] = json!(["site"]);
    let pack = pack(vec![
        limit,
        adapter,
        spec(
            "draft",
            "param_eq",
            json!({"key":"mode","value":"draft"}),
            true,
        ),
        spec(
            "name",
            "wordlist_forbid",
            json!({"words":["재사용금지"]}),
            true,
        ),
        spec("board", "canvas_geometry_valid", json!({}), true),
        spec("files", "asset_ssot_only", json!({}), true),
        spec(
            "copy",
            "regex_forbid",
            json!({"pattern":"[가-힣]+오류","replacement":"대사"}),
            false,
        ),
        spec(
            "read",
            "required_wiki_read",
            json!({"model_guide":true,"paths":["guides/기본.md"]}),
            false,
        ),
        spec("cut", "cut_duration_max", json!({"max_seconds":2}), false),
        spec(
            "silence",
            "silence_gap_max",
            json!({"max_seconds":0.5}),
            false,
        ),
        spec(
            "blocks",
            "prompt_block_required",
            json!({"blocks":["sound","acting"]}),
            false,
        ),
    ])
    .unwrap();
    let packs = [pack];
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    std::fs::write(root.join("a.png"), b"dummy").unwrap();
    let mut i = Input {
        step: 1,
        text: "재사용금지 원고오류".into(),
        platform: "SITE".into(),
        adapter: "api".into(),
        model: "Model-1".into(),
        options: json!({"resolution":999,"mode":"other"}),
        cuts: vec![2.1],
        silence: vec![0.51],
        assets: vec!["../a.png".into()],
        blocks: json!({"sound":"박수"}),
        ..Default::default()
    };
    let mut f = Facts {
        assets_root: Some(&root),
        ..Default::default()
    };
    let bad = evaluate(&packs, &i, &f);
    assert_eq!((bad.hard, bad.soft), (6, 5));
    assert!(bad.suggestion.is_none() && bad.correction(&i).is_err());
    i.board = Some(good_board());
    i.adapter = "web_bridge".into();
    i.options = json!({"resolution":480,"mode":"draft"});
    i.assets = vec!["a.png".into()];
    i.text = "원고오류".into();
    let soft = evaluate(&packs, &i, &f);
    assert_eq!((soft.hard, soft.soft), (0, 5));
    assert!(soft.correction(&i).is_ok());
    i.text = soft.suggestion.unwrap();
    assert_eq!(i.text, "대사");
    i.cuts = vec![1., 2.];
    i.silence = vec![0.5];
    i.blocks["acting"] = json!("걷는다");
    assert_eq!(evaluate(&packs, &i, &f).soft, 1);
    let guides = [
        "guides/기본.md".into(),
        "raw/guides/model-1-official.md".into(),
    ];
    f.read = &guides;
    let mut micros = vec![];
    for _ in 0..100 {
        let start = Instant::now();
        assert!(evaluate(&packs, &i, &f).passed);
        micros.push(start.elapsed().as_micros());
    }
    micros.sort();
    eprintln!(
        "측정 | 규칙 11종 hard 6/6 soft 5/5 재검사 11/11 · 100회 p50 {}µs p95 {}µs max {}µs",
        micros[49], micros[94], micros[99]
    );
    assert!(micros[94] < 10000);
}
#[test]
fn system_cannot_be_disabled_or_excused() {
    for id in ["SECRET", "LOCK", "BUDGET", "HUMAN"] {
        let name = format!("SYSTEM_{id}");
        let mut i = Input {
            step: 1,
            ..Default::default()
        };
        let mut f = Facts {
            disabled: std::slice::from_ref(&name),
            exceptions: &[Exception {
                id: name.clone(),
                reason: "보호".into(),
                checked: true,
            }],
            ..Default::default()
        };
        match id {
            "SECRET" => i.text = "token = placeholder".into(),
            "LOCK" => f.locked = true,
            "BUDGET" => {
                i.paid = true;
                f.reserved = true;
            }
            _ => {
                i.submit = true;
                i.adapter = "WEB_BRIDGE".into()
            }
        }
        let r = evaluate(&[], &i, &f);
        assert!(!r.passed && r.hard == 1 && !r.issues[0].can_override && r.issues[0].id == name);
        if id == "BUDGET" {
            f.approved = true;
            f.reserved = false;
            assert!(!evaluate(&[], &i, &f).passed);
        }
        assert!(
            evaluate(
                &[],
                &Input {
                    step: 1,
                    ..Default::default()
                },
                &Facts::default()
            )
            .passed
        );
    }
}
#[test]
fn no_cross_scope_leaks_or_persistent_exceptions() {
    let mut item = spec("name", "wordlist_forbid", json!({"words":["등장"]}), true);
    item["override_policy"] = json!("explicit_confirm");
    item["scope"]["genres"] = json!(["드라마"]);
    let packs = [pack(vec![item]).unwrap()];
    let mut i = Input {
        step: 1,
        text: "등장".into(),
        genre: "광고".into(),
        ..Default::default()
    };
    assert!(evaluate(&packs, &i, &Facts::default()).passed);
    i.genre = "드라마".into();
    for (reason, checked, passes) in [
        (" ", true, false),
        ("리허설", false, false),
        ("리허설", true, true),
    ] {
        let r = evaluate(
            &packs,
            &i,
            &Facts {
                exceptions: &[Exception {
                    id: "test.name".into(),
                    reason: reason.into(),
                    checked,
                }],
                ..Default::default()
            },
        );
        assert_eq!(r.passed, passes);
        assert_eq!(r.overrides.len(), usize::from(passes))
    }
    assert!(!evaluate(&packs, &i, &Facts::default()).passed);
    assert!(
        evaluate(
            &packs,
            &i,
            &Facts {
                disabled: &["test.name".into()],
                ..Default::default()
            }
        )
        .passed
    );
}
#[test]
fn malformed_packs_are_not_silently_skipped() {
    let bad = spec("x", "regex_forbid", json!({"pattern":"["}), true);
    let good = spec("x", "wordlist_forbid", json!({"words":["검사"]}), true);
    for items in [
        vec![bad],
        vec![good.clone(), good],
        vec![spec("x", "run", json!({}), true)],
        vec![spec("SYSTEM_A", "asset_ssot_only", json!({}), true)],
    ] {
        assert!(pack(items).is_err())
    }
}
#[test]
fn board_rejects_overlap_reversal_and_isolation() {
    let base = good_board();
    assert!(geometry(&base));
    let mut b = base.clone();
    b.nodes[1].y = 80.;
    assert!(!geometry(&b));
    let mut b = base.clone();
    b.edges[0].reverse();
    assert!(!geometry(&b));
    let mut b = base.clone();
    b.edges.pop();
    assert!(!geometry(&b));
    let mut b = base;
    b.nodes[3].x -= 80.;
    assert!(!geometry(&b));
}
#[test]
fn one_rubric_batch_full_coverage_and_second_pass() {
    let mut a = spec("acting", "action", json!({"instruction":"동작"}), false);
    a["check"]["engine"] = json!("llm_rubric");
    let mut b = a.clone();
    b["id"] = json!("speech");
    let packs = [pack(vec![a, b]).unwrap()];
    let i = Input {
        step: 1,
        text: "검사용 원고".into(),
        ..Default::default()
    };
    let mut r = evaluate(&packs, &i, &Facts::default());
    assert!(!r.passed);
    let prompt = r.rubric_request(&i).unwrap();
    for rule in ["test.acting", "test.speech", "동작"] {
        assert!(prompt.contains(rule))
    }
    for bad in ["{}", "[]", "true", r#"{"test.acting":true}"#] {
        assert!(r.adjudicate(bad).is_err())
    }
    r.adjudicate(r#"{"test.acting":false,"test.speech":true}"#)
        .unwrap();
    assert_eq!(r.soft, 1);
    assert!(r.correction(&i).is_ok());
    assert!(!r.passed);
    let mut next = evaluate(&packs, &i, &Facts::default());
    next.adjudicate(r#"{"test.acting":true,"test.speech":true}"#)
        .unwrap();
    assert!(next.passed)
}
#[test]
#[ignore = "개인 위키 규칙 파일을 지정한 경우에만 검사"]
fn imported_rules_are_external_scoped_and_read_only() {
    let file = std::path::PathBuf::from(std::env::var_os("STUDIO_RULES_TEST").unwrap());
    let loaded = import(&file).unwrap();
    let pack = parse("rules/import.yaml", loaded["body"].as_str().unwrap()).unwrap();
    assert_eq!(pack.rules.len(), 14);
    let facts = Facts::default();
    let apply = |i: &Input| evaluate(std::slice::from_ref(&pack), i, &facts);
    let names = pack
        .rules
        .iter()
        .find(|r| r.check.op == "wordlist_forbid")
        .unwrap();
    let terms = strings(&names.check.params["words"]).unwrap();
    for term in &terms {
        let result = apply(&Input {
            step: 1,
            text: term.to_string(),
            ..Default::default()
        });
        assert_eq!(result.hard, 1);
        assert!(!result.issues[0].can_override);
    }
    let mut text = Input {
        step: 1,
        text: "아침\u{2014}바다".into(),
        ..Default::default()
    };
    let report = apply(&text);
    assert_eq!(report.soft, 1);
    text.text = report.suggestion.unwrap();
    assert!(apply(&text).passed);
    let mut req = Input {
        step: 4,
        model: "Seedance 2.5".into(),
        platform: "XBRUSH".into(),
        adapter: "api".into(),
        genre: "숏폼".into(),
        options: json!({"resolution":1080,"mode":"full","segment_duration_sec":15.01,"prompt_unabridged":false}),
        cuts: vec![2.01],
        silence: vec![0.5],
        ..Default::default()
    };
    let invalid = apply(&req);
    assert_eq!(invalid.hard, 3);
    req.adapter = "web_bridge".into();
    req.options =
        json!({"resolution":480,"mode":"draft","segment_duration_sec":15,"prompt_unabridged":true});
    req.cuts = vec![2.0];
    req.silence = vec![0.499];
    let report = apply(&req);
    assert_eq!(report.hard, 0);
    assert_eq!(report.soft, 1);
    assert_eq!(report.rubrics.len(), 3);
    let read = vec!["raw/guides/seedance-2.5/guide.md".into()];
    let mut approved = evaluate(
        std::slice::from_ref(&pack),
        &req,
        &Facts {
            read: &read,
            ..Default::default()
        },
    );
    assert_eq!(approved.soft, 0);
    let answers = Value::Object(
        approved
            .rubrics
            .iter()
            .map(|r| (r.id.clone(), json!(true)))
            .collect(),
    );
    approved.adjudicate(&answers.to_string()).unwrap();
    assert!(approved.passed);
    let mut bad = req.clone();
    bad.options["segment_duration_sec"] = json!(16);
    bad.options["prompt_unabridged"] = json!(false);
    bad.silence = vec![0.5];
    bad.cuts = vec![2.01];
    assert_eq!(apply(&bad).soft, 5);
    println!(
        "측정 개인 규칙 {}건, 폐기 항목 {}건, 구간·무음·컷·해상도 경계 통과",
        pack.rules.len(),
        terms.len()
    );
}

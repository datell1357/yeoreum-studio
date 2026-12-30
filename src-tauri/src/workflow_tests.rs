use super::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Instant,
};
use wiki_engine::{Query, Wiki};
use workspace_sync as ws;
fn sample() -> (tempfile::TempDir, Connection, ws::WorkspaceProfile) {
    let tmp = tempfile::Builder::new()
        .prefix("studio-")
        .tempdir()
        .unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let db = storage::open(&root.join("studio.sqlite")).unwrap();
    let p = ws::blank(&db, &root, "새 작업").unwrap();
    ws::store(&db, &p).unwrap();
    (tmp, db, p)
}
fn exercise(root: &Path, new: bool) {
    let now = Instant::now();
    let mut wiki = Wiki::new(root).unwrap();
    let initial = now.elapsed();
    let query = if new {
        Query {
            text: "촬영 원칙".into(),
            project: "가을".into(),
            status: "대본 작성".into(),
            guides: vec!["guides/모델_가이드_안내.md".into()],
            focus: vec!["entities/캐릭터/캐릭터_바이블.md".into()],
            ..Default::default()
        }
    } else {
        Query {
            text: "여름스튜디오".into(),
            project: "여름스튜디오".into(),
            model: "Seedance 2.5".into(),
            focus: vec!["wiki/playbooks/영상_캔버스_정렬_규약.md".into()],
            ..Default::default()
        }
    };
    let t = Instant::now();
    let context = wiki.context(&query).unwrap();
    let duration = t.elapsed();
    assert!(
        context.l0.contains("스타일") && context.l0.contains("금기") && context.l0.contains("작품")
    );
    assert!(context.l1.contains(if new {
        "제작 핵심"
    } else {
        "여름스튜디오"
    }));
    assert!(context.l2.contains(" L") && context.read.len() == 2);
    if !new {
        assert!(context.read[0].contains("seedance-2.5-official-guide"))
    }
    assert!(context
        .bounds
        .iter()
        .zip([750, 500, 4000])
        .all(|(&n, max)| n > 0 && n <= max));
    assert!((1..=5).contains(&context.hits.len()));
    assert!(!context.hits[0].neighbors.is_empty());
    let t = Instant::now();
    wiki.update(&context.hits[0].rel).unwrap();
    let elapsed = t.elapsed();
    println!("측정 wiki={} nodes={} initial={initial:?} query={duration:?} upper={:?} hits={} read={} update={elapsed:?}",if new{"starter"}else{"linked"},wiki.len(),context.bounds,context.hits.len(),context.read.len());
    assert!(elapsed.as_millis() < 50);
}
#[test]
fn starter_context_and_korean() {
    let (_t, _db, p) = sample();
    exercise(&p.wiki_root, true);
    let t = wiki_engine::tokens("시댄스2.5 Seedance를 해상도 구도 480p로 영상에서는");
    for w in [
        "시댄스",
        "2.5",
        "seedance",
        "해상도",
        "구도",
        "480p",
        "영상",
    ] {
        assert!(t.contains(&w.to_string()), "{w}")
    }
    let body="---\ntitle: 페이지\naliases: [한국어질의]\n---\n# 제목\n## 앞\n역할\n~~~\n## 무시\n숨은목차\n~~~\n### 대본\n행동 고정\n행동 정정\n";
    let rel = "projects/공연.md";
    let mut wiki = Wiki::new(&p.wiki_root).unwrap();
    fs::write(p.wiki_root.join(rel), body).unwrap();
    wiki.update(rel).unwrap();
    assert_eq!(wiki.search("한국어질의").unwrap()[0].rel, rel);
    assert!(wiki.search("숨은목차").unwrap().is_empty());
    let hit = wiki.search("행동").unwrap().remove(0);
    assert_eq!(hit.heading, "대본");
    assert_eq!(hit.line, 12);
    assert_eq!(hit.decision.unwrap().0, 14);
    assert!(ws::write_atomic(&p.wiki_root.join("existing.md"), "Bearer ignored", None).is_err());
    assert!(wiki.search("Bearer ignored").is_err());
}
#[test]
#[ignore = "외부 작업 공간 세 경로가 필요한 읽기 전용 검사"]
fn linked_workspace_read_only() {
    let wiki = std::env::var_os("STUDIO_WIKI_TEST").unwrap();
    let root = PathBuf::from(wiki).canonicalize().unwrap();
    exercise(&root, false);
    let tmp = tempfile::tempdir().unwrap();
    let db = storage::open(&tmp.path().join("studio.sqlite")).unwrap();
    let p = ws::make_profile(
        &db,
        ws::Setup {
            name: "외부".into(),
            wiki_root: root,
            assets_root: std::env::var_os("STUDIO_ASSETS_TEST").unwrap().into(),
            works_root: std::env::var_os("STUDIO_WORKS_TEST").unwrap().into(),
            starter: false,
            asset_server_url: None,
            work_layout_preset: None,
        },
    )
    .unwrap();
    ws::store(&db, &p).unwrap();
    let start = Instant::now();
    let inventory = asset_watcher::sync(&db, &p).unwrap();
    let (assets, linked) = (inventory.ready, inventory.linked);
    let projects = ws::scan_projects(&db, &p).unwrap();
    let complete = projects.iter().filter(|p| p.covers.len() == 4).count();
    println!(
        "측정 linked projects={} assets={assets} hardlinks={linked} series={} four={} elapsed={:?}",
        projects.len(),
        projects.iter().filter(|p| p.episode_code.is_some()).count(),
        complete,
        start.elapsed()
    );
    assert!(assets > 0 && complete > 0);
    let one = projects.iter().find(|p| p.covers.len() == 4).unwrap();
    let path = ws::project_root(&db, &p, &one.id).unwrap();
    assert!(!ws::read_doc(&path, ws::STATUS, false)
        .unwrap()
        .text
        .is_empty());
    assert_eq!(ws::by_id(&db, None).unwrap().unwrap().id, p.id)
}
#[test]
fn create_episode_conflict_move() {
    let (_t, db, p) = sample();
    let mut input = ws::NewWork {
        title: "오후 네 시".into(),
        area: String::new(),
        series: true,
        parent: None,
        summary: "창가의 고양이".into(),
    };
    let (id, projects) = ws::create_project(&db, &p, &input).unwrap();
    assert_eq!(projects[0].episode_code.as_deref(), Some("01화"));
    let root = ws::project_root(&db, &p, &id).unwrap();
    assert_eq!(fs::read_dir(&root).unwrap().count(), 7);
    input.parent = Some(id.clone());
    let (_, projects) = ws::create_project(&db, &p, &input).unwrap();
    assert_eq!(projects.len(), 2);
    assert!(projects
        .iter()
        .any(|p| p.episode_code.as_deref() == Some("02화")));
    let mut writes = ws::RecentWrites::default();
    let rel = "01_기획/대본.md";
    let doc = ws::save(
        &db,
        &p,
        &mut writes,
        ws::Save {
            project: Some(&id),
            rel,
            text: "초안",
            expected: None,
        },
    )
    .unwrap();
    assert!(writes.is_self(&root.join(rel)));
    fs::write(root.join(rel), "외부").unwrap();
    assert!(!writes.is_self(&root.join(rel)));
    assert!(ws::save(
        &db,
        &p,
        &mut writes,
        ws::Save {
            project: Some(&id),
            rel,
            text: "변경",
            expected: Some(&doc.hash)
        }
    )
    .is_err());
    assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), "외부");
    assert_eq!(storage::history(&db, &id).unwrap().len(), 2);
    let dir = p.assets_root.join("단편/오후 네 시/시트");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("고양이.png"), include_bytes!("../icons/icon.png")).unwrap();
    let protected = p.assets_root.parent().unwrap().join("링크원본.png");
    fs::write(&protected, include_bytes!("../icons/icon.png")).unwrap();
    fs::hard_link(&protected, dir.join("연결.png")).unwrap();
    fs::hard_link(&protected, root.join("06_최종/연결.png")).unwrap();
    let count = asset_watcher::sync(&db, &p).unwrap();
    assert_eq!((count.ready, count.linked), (1, 1));
    assert!(asset_watcher::preview(&dir.join("연결.png"), false).is_err());
    let cards = ws::scan_projects(&db, &p).unwrap();
    assert!(cards
        .iter()
        .flat_map(|c| &c.covers)
        .all(|c| !c.rel.ends_with("연결.png")));
    let rel = "단편/오후 네 시/시트/고양이.png";
    asset_watcher::enrich(&db, &p, rel).unwrap();
    let files = asset_watcher::search(&db, &p, "고양이", None, 0).unwrap();
    assert_eq!(files[0]["width"], 128);
    assert_eq!(files[0]["sha256"].as_str().unwrap().len(), 64);
    assert!(asset_watcher::preview(&dir.join("고양이.png"), false)
        .unwrap()
        .starts_with("data:image/jpeg;"));
    fs::rename(dir.join("고양이.png"), dir.join("오후.png")).unwrap();
    asset_watcher::sync(&db, &p).unwrap();
    asset_watcher::enrich(&db, &p, "단편/오후 네 시/시트/오후.png").unwrap();
    assert_eq!(
        asset_watcher::search(&db, &p, "오후", None, 0).unwrap()[0]["id"],
        files[0]["id"]
    );
    assert_eq!(ws::scan_projects(&db, &p).unwrap()[0].asset_count, 1);
    assert_eq!(ws::scan_projects(&db, &p).unwrap()[0].covers.len(), 1);
    assert_eq!(storage::doc(&db, &id, "chat").unwrap()["rev"], json!(0))
}
#[test]
fn cli_fixture_from_rubrics_through_correction_and_recheck() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::Builder::new()
        .prefix("studio-cli-test-")
        .tempdir()
        .unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let tool = dir.join("claude");
    // The binary exists only in this temporary profile. No account or network is involved.
    fs::write(
        &tool,
        r#"#!/bin/sh
set -eu
test "$1" = "--print"
request="$(/bin/cat)"
case "$request" in
  *판정누락*) echo '{"fixture.VOICE":true}' ;;
  *편집자*잘못된교정*) echo '{"text":"반입금지"}' ;;
  *편집자*) echo '{"text":"문을 닫고 숨을 고른다."}' ;;
  *문을\ 닫고*) echo '{"fixture.VOICE":true,"fixture.ACTION":true}' ;;
  *fixture.VOICE*fixture.ACTION*) echo '{"fixture.VOICE":false,"fixture.ACTION":true}' ;;
  *) exit 3 ;;
esac
"#,
    )
    .unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o700)).unwrap();
    let backend = studio::Backend::new(dir.join("studio.sqlite")).unwrap();
    let profile = {
        let mut session = backend.lock().unwrap();
        let mut p = ws::blank(&session.db, &dir, "시나리오").unwrap();
        let rule = |id: &str, engine: &str, severity: &str, op: &str, params: Value| {
            json!({
                "id":id,"title":id,"severity":severity,"override_policy":"forbidden",
                "scope":{"steps":[1]},"check":{"engine":engine,"op":op,"params":params},"message":"원고 확인"
            })
        };
        let pack = json!({"pack_id":"fixture","pack_name":"기획 원고","description":"테스트","version":1,"enabled":true,"rules":[
            rule("VOICE","llm_rubric","soft","voice",json!({})),
            rule("ACTION","llm_rubric","soft","action",json!({})),
            rule("BLOCK","deterministic","hard","wordlist_forbid",json!({"words":["반입금지"]}))
        ]});
        fs::write(p.wiki_root.join("rules/fixture.yaml"), pack.to_string()).unwrap();
        p.prefs.provider = Some("claude".into());
        p.prefs.bins.insert("claude".into(), tool.clone());
        assert_eq!(addon_probe::executable(&p, "claude").as_ref(), Some(&tool));
        session.workspace = Some(studio::Workspace::index(&session.db, p.clone()).unwrap());
        p
    };
    let out = backend
        .local(
            "main",
            Some(&profile.id),
            commands::Action::Create {
                input: ws::NewWork {
                    title: "정오".into(),
                    summary: "한낮의 정류장".into(),
                    series: false,
                    parent: None,
                    area: String::new(),
                },
            },
        )
        .unwrap();
    let check = |op: &str, text: &str| {
        backend.inspect("main",Some(&profile.id),serde_json::from_value(json!({
        "project":out["project"],"document":"01_기획/대본.md","input":{"step":1,"text":text},"op":op
    })).unwrap())
    };
    assert_eq!(
        check("inspect", "초고").unwrap()["rubrics"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(check("correct", "초고").is_err());
    assert!(check("judge", "판정누락").unwrap_err().contains("누락"));
    assert_eq!(check("judge", "잘못된교정").unwrap()["soft"], 1);
    assert!(check("correct", "잘못된교정")
        .unwrap_err()
        .contains("필수 규칙"));
    assert_eq!(check("judge", "초고").unwrap()["soft"], 1);
    assert!(check("correct", "바뀐 초고").is_err());
    let result = check("correct", "초고").unwrap();
    let revised = result["suggestion"].as_str().unwrap();
    assert_eq!(revised, "문을 닫고 숨을 고른다.");
    assert_eq!(check("judge", revised).unwrap()["passed"], true);
    assert_eq!(check("inspect", "반입금지").unwrap()["hard"], 1);
}

#[test]
fn desktop_commands_isolate_profiles_and_expire_approved_exception() {
    use commands::Action;
    let temp = tempfile::Builder::new()
        .prefix("studio-session-")
        .tempdir()
        .unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let path = dir.join("studio.sqlite");
    let b = studio::Backend::new(path.clone()).unwrap();
    let (profile, other) = {
        let mut s = b.lock().unwrap();
        let mut p = ws::blank(&s.db, &dir, "제작실").unwrap();
        let yaml = include_str!("../starter_rules.yaml")
            .replacen("severity: soft", "severity: hard", 1)
            .replacen(
                "override_policy: forbidden",
                "override_policy: explicit_confirm",
                1,
            );
        fs::write(p.wiki_root.join("rules/starter_rules.yaml"), yaml).unwrap();
        p = studio::Workspace::index(&s.db, p).unwrap().profile;
        let other = ws::blank(&s.db, &dir, "다른 공간").unwrap();
        ws::store(&s.db, &other).unwrap();
        s.workspace = Some(studio::Workspace::index(&s.db, p.clone()).unwrap());
        (p, other)
    };
    let host = |action| b.local("main", Some(&profile.id), action);
    let req = host(Action::Create {
        input: ws::NewWork {
            title: "새벽".into(),
            summary: "여름밤의 바닷가".into(),
            series: false,
            parent: None,
            area: String::new(),
        },
    })
    .unwrap();
    let id = req["project"].as_str().unwrap();
    let text = "장면 [미정]";
    let rel = "01_기획/대본.md";
    let submit = |value: &str, hash: Option<&str>| {
        host(Action::Save {
            project: Some(id.into()),
            rel: rel.into(),
            text: value.into(),
            expected: hash.map(str::to_string),
        })
    };
    assert!(submit(text, None).is_err());
    let inspect = |exceptions: Value| {
        b.inspect("main",Some(&profile.id),serde_json::from_value(json!({"project":id,"document":rel,"input":{"step":1,"text":text},"op":"inspect","exceptions":exceptions})).unwrap()).unwrap()
    };
    assert_eq!(inspect(json!([]))["hard"], 1);
    assert_eq!(
        inspect(json!([{"id":"starter.DRAFT_NOTES","reason":"리허설","checked":true}]))["passed"],
        true
    );
    assert!(submit("다른 [미정]", None).is_err());
    assert!(host(Action::Save {
        project: Some(id.into()),
        rel: "01_기획/콘티.md".into(),
        text: text.into(),
        expected: None
    })
    .is_err());
    let saved = submit(text, None).unwrap();
    let hash = saved["file"]["hash"].as_str().unwrap();
    assert!(submit(text, Some(hash)).is_err());
    assert!(host(Action::RuleToggle {
        id: "SYSTEM_BUDGET".into(),
        enabled: false
    })
    .is_err());
    assert!(host(Action::Read {
        project: Some(id.into()),
        rel: "../누출.md".into()
    })
    .is_err());
    assert!(b.local("main", Some(&other.id), Action::Snapshot).is_err());
    assert!(host(Action::Select {
        project: Some(id.into()),
        document: Some(rel.into())
    })
    .is_ok());
    assert_eq!(
        host(Action::History { project: id.into() })
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let guarded=b.inspect("main",Some(&profile.id),serde_json::from_value(json!({"project":id,"input":{"step":1,"text":"개요","submit":true,"paid":true,"adapter":"web_bridge","assets":["../out.png"]},"op":"inspect"})).unwrap()).unwrap();
    assert_eq!(guarded["hard"], 3);
    assert_eq!(
        host(Action::SetBudget {
            project: id.into(),
            limit: Some("1.123456".into())
        })
        .unwrap()["remaining"],
        "1.123456"
    );
    let restored = storage::open(&path).unwrap();
    let prefs = ws::by_id(&restored, None).unwrap().unwrap().prefs;
    assert_eq!(prefs.project.as_deref(), Some(id));
    assert_eq!(prefs.document.as_deref(), Some(rel));
    assert!(commands_reject_extra_fields());
    fn commands_reject_extra_fields() -> bool {
        serde_json::from_value::<commands::Request>(
            json!({"profile":null,"action":{"type":"budget","project":"p","approved":true}}),
        )
        .is_err()
    }
}

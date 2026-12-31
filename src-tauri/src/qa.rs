//! Explicitly enabled native window tests. This module is absent from product builds.
use crate::{commands::Action, storage::msg, studio::Backend, Res};
use serde_json::{json, Value};
use std::{env, ffi::CString, fs, io, os::unix::ffi::OsStrExt, path::PathBuf, time::Duration};
use tauri::{
    webview::{PageLoadEvent, PageLoadPayload},
    Manager, Webview, WebviewWindow,
};

pub fn background_context(mut context: tauri::Context<tauri::Wry>) -> tauri::Context<tauri::Wry> {
    for w in &mut context.config_mut().app.windows {
        // No window may be ordered in until its native off-screen guard is installed.
        w.visible = false;
        w.focus = false;
        w.focusable = false;
        w.skip_taskbar = true;
        w.center = false;
        w.x = Some(-32000.);
        w.y = Some(120.);
        w.background_throttling = Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    context
}
#[path = "qa_orders.rs"]
pub mod orders;
pub fn local_orders() -> bool {
    matches!(
        case().as_str(),
        "orders" | "s6receipt" | "s6resume" | "s6linked"
    )
}
pub fn live_canvas() -> Option<String> {
    if case() != "s6live" {
        return None;
    }
    let id = env::var("STUDIO_QA_CANVAS").ok()?;
    uuid::Uuid::parse_str(&id).ok().map(|v| v.to_string())
}
// Isolated update scenarios exercise the production release parser without opening a browser.
static LOOKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static REQUESTS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

pub fn release_fixture() -> Result<String, u16> {
    let turn = LOOKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let version = match (case().as_str(), turn) {
        ("updates", 0 | 1) => env!("CARGO_PKG_VERSION").to_owned(),
        ("updates", 2) => return Err(404),
        ("updates", 3) | ("updatenew", 1..) => return Err(503),
        ("updates" | "updatenew", _) => format!(
            "{}.{}.0",
            env!("CARGO_PKG_VERSION_MAJOR"),
            env!("CARGO_PKG_VERSION_MINOR").parse::<u64>().unwrap() + 1
        ),
        _ => return Err(404),
    };
    let name = format!("Yeoreum-Studio-{version}-macOS-arm64.zip");
    Ok(json!({
        "tag_name":format!("v{version}"), "draft":false, "prerelease":false,
        "assets":[{"name":name, "state":"uploaded","size":10485760,
        "browser_download_url":format!("https://github.com/datell1357/yeoreum-studio/releases/download/v{version}/{name}")}]
    }).to_string())
}
pub fn record_update(url: &str) -> Res<()> {
    if !matches!(case().as_str(), "updates" | "updatenew") {
        return Err("업데이트 시험 전용입니다.".into());
    }
    REQUESTS.lock().map_err(msg)?.push(url.to_owned());
    Ok(())
}

fn case() -> String {
    env::var("STUDIO_QA_CASE").unwrap_or_default()
}
pub fn external() -> bool {
    case() == "linked"
}
fn name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 40
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
pub fn folder() -> io::Result<PathBuf> {
    let run = env::var("STUDIO_QA_RUN").unwrap_or_default();
    if !name(&run)
        || !matches!(
            case().as_str(),
            "create"
                | "studiofirst"
                | "studioreopen"
                | "studiodamaged"
                | "studioorder"
                | "studioordercheck"
                | "studiocontinuitycheck"
                | "studiocontinuity"
                | "studioledger"
                | "updates"
                | "updatenew"
                | "reopen"
                | "linked"
                | "stage"
                | "sheets"
                | "restore"
                | "services"
                | "ratios"
                | "chat"
                | "faults"
                | "bridge"
                | "review"
                | "reviewrestart"
                | "modes"
                | "disarmed"
                | "orders"
                | "s6live"
                | "s6receipt"
                | "s6resume"
                | "s6linked"
                | "s6local"
                | "s6restore"
                | "s6changes"
                | "s6marks"
                | "s6revision"
                | "s6external"
                | "s6probe"
                | "recheck"
                | "editbenchreal"
                | "editbenchsame"
                | "editbenchpair"
                | "editbenchchange"
                | "editbenchreopen"
                | "editbenchspot"
                | "editbenchtalk"
                | "editbenchreading"
                | "editbenchone"
                | "editbenchtwo"
                | "editbenchthree"
                | "editbenchsize"
                | "editbenchlost"
                | "editbenchcheck"
                | "editbenchlong"
                | "editbenchstop"
                | "editupgrade"
                | "editprep"
                | "editlock"
                | "editmovie"
                | "editcheck"
                | "editschedule"
                | "editrestart"
                | "editguards"
                | "editextra"
                | "editlong"
                | "editscale"
                | "editpro"
                | "editresume"
                | "editfootage"
                | "edittail"
                | "editeditions"
                | "editdamaged"
                | "editunlock"
                | "editreceipt"
                | "editinvalid"
                | "editseek"
                | "editcancel"
                | "editrace"
                | "editempty"
                | "editkeepsplit"
                | "editkeepback"
                | "editkeeplong"
                | "editkeepaudio"
                | "editkeepsound"
                | "editkeeptrim"
                | "editkeepburn"
                | "editkeepsend"
                | "editkeeprace"
                | "editkeepguards"
                | "editkeepcancel"
                | "editkeepbad"
                | "editkeeprepeat"
                | "editkeepsimple"
                | "editgetnew"
                | "editgetmake"
                | "editgetback"
                | "editgetlong"
                | "editgetrender"
                | "editgetdone"
                | "editgetempty"
                | "editgetblocked"
                | "editgetdirty"
                | "editgetguards"
                | "editgetrace"
                | "editgetcancel"
                | "editgetreplace"
                | "editgetbad"
                | "editpackmake"
                | "editpackback"
                | "editpacklong"
                | "editpackcross"
                | "editpacklegacy"
                | "editpackboth"
                | "editpackmissing"
                | "editpackguard"
                | "editpackunlock"
                | "editpackdirty"
                | "editpackduring"
                | "editpackrace"
                | "editpackstop"
                | "editpackreplace"
                | "editpackbad"
                | "editpackcorrupt"
                | "editpackko"
                | "editpacken"
                | "editpackja"
                | "editpackkoen"
                | "editpackenja"
                | "editpackall"
                | "editpacknone"
                | "editgiveduring"
                | "editgivesheet"
                | "editgivemake"
                | "editgiveback"
                | "editgiveguard"
                | "editgiveunlock"
                | "editgivebad"
                | "editgiverace"
                | "editgivedirty"
                | "editgivestop"
                | "editgivelegacy"
                | "editgivereplace"
                | "editgiveprepare"
                | "editgiveoriginal"
                | "editnotemake"
                | "editnoteback"
                | "editnotelong"
                | "editnotemap"
                | "editnotelangs"
                | "editnotelegacy"
                | "editnoterelease"
                | "editnotepersist"
                | "editnoteguard"
                | "editnoterace"
                | "editnoteinactive"
                | "editnoteunlock"
                | "editnoteseed"
                | "editnotebad"
                | "editnotedirty"
                | "editrestoreall"
                | "editrestoreback"
                | "editrestorepicture"
                | "editrestoreverify"
                | "editrestoresound"
                | "editrestorecaptions"
                | "editrestorebad"
                | "editrestoreunlock"
                | "editrestorerace"
                | "editrestoreguard"
                | "editrestoreequal"
                | "editrestoreempty"
                | "editrestoredirty"
                | "editrestoredifferent"
                | "editrestoreswitch"
                | "editrecord"
                | "editrecordprep"
                | "editrecordbad"
                | "editrecordunlock"
                | "editrecordstop"
                | "editrecordrace"
                | "editalignmix"
                | "editalignshort"
                | "editalignends"
                | "editalignequal"
                | "editalignnone"
                | "editalign"
                | "editalignbad"
                | "editalignunlock"
                | "editaligninsert"
                | "editalignstretch"
                | "editalignlong"
                | "editalignstop"
                | "editalignrace"
                | "editchanges"
                | "editchangeprep"
                | "editchangebad"
                | "editchangeunlock"
                | "editchangelong"
                | "editchangestop"
                | "editchangerace"
                | "editload"
                | "editbroken"
                | "editfx"
                | "editstart"
        )
    {
        return Err(io::Error::other("검증 실행 이름을 확인하세요."));
    }
    let root = env::current_dir()?.join("_검수");
    if root.is_symlink() || !root.is_dir() {
        return Err(io::Error::other("검수 폴더가 필요합니다."));
    }
    let sub = root.join(format!("앱-{run}"));
    if sub.is_symlink() {
        return Err(io::Error::other("검수 폴더를 확인하세요."));
    }
    Ok(sub)
}
pub fn prepare(backend: &Backend) -> Res<()> {
    let s = backend.lock()?;
    let profile = crate::workspace_sync::by_id(&s.db, None)?;
    if !matches!(
        case().as_str(),
        "create" | "linked" | "updates" | "updatenew" | "studiofirst"
    ) {
        let p = profile.ok_or("저장한 테스트 작업 공간이 없습니다.")?;
        let root = folder().map_err(msg)?.canonicalize().map_err(msg)?;
        if [&p.works_root, &p.assets_root, &p.wiki_root]
            .iter()
            .any(|d| !d.canonicalize().is_ok_and(|v| v.starts_with(&root)))
        {
            return Err("격리된 테스트 작업 공간만 여세요.".into());
        }
    } else if profile.is_some() {
        return Err("이미 사용한 검증 폴더입니다. 새 이름이 필요합니다.".into());
    }
    Ok(())
}
pub fn pick(kind: &str) -> Option<PathBuf> {
    if !external() {
        return (kind == "parent").then(|| folder().ok()).flatten();
    }
    let key = match kind {
        "works" => "STUDIO_WORKS_TEST",
        "wiki" => "STUDIO_WIKI_TEST",
        "rule" => "STUDIO_RULES_TEST",
        "assets" => "STUDIO_ASSETS_TEST",
        _ => return None,
    };
    env::var_os(key).map(PathBuf::from)
}
pub fn allowed(a: &Action) -> bool {
    use Action::*;
    match a {
        Production { task, .. } => !external() && task.allowed_in_qa(),
        Key { .. } | Message { .. } | Executable { .. } | OpenAssetViewer => false,
        Inspect { check } => matches!(check.op, crate::inspection::Operation::Inspect),
        Link { setup } => external() && !setup.starter,
        Blank { .. } | Save { .. } | Create { .. } | VoiceModel { .. } => !external(),
        _ => true,
    }
}
pub fn page(web: &Webview<tauri::Wry>, event: &PageLoadPayload<'_>) {
    if web.label() != "main" || event.event() != PageLoadEvent::Finished {
        return;
    }
    let handle = web.app_handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(
            if matches!(case().as_str(), "editlong" | "editscale" | "editbenchlong") {
                3600
            } else if case().starts_with("edit") || case().starts_with("s6") {
                360
            } else {
                160
            },
        ));
        eprintln!("검증 창 응답 제한 시간 초과");
        handle.exit(2);
    });
    let script = format!(
        "window.__studioCase={};\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        json!(case()),
        include_str!("../../tests/generation-qa.js"),
        include_str!("../../tests/production-qa.js"),
        include_str!("../../tests/review-qa.js"),
        include_str!("../../tests/benchmark-qa.js"),
        include_str!("../../tests/editions-qa.js"),
        include_str!("../../tests/changes-qa.js"),
        include_str!("../../tests/alignment-qa.js"),
        include_str!("../../tests/portable-qa.js"),
        include_str!("../../tests/receive-qa.js"),
        include_str!("../../tests/retain-qa.js"),
        include_str!("../../tests/handoff-qa.js"),
        include_str!("../../tests/notes-qa.js"),
        include_str!("../../tests/restore-qa.js"),
        include_str!("../../tests/record-qa.js"),
        include_str!("../../tests/timeline-qa.js"),
        include_str!("../../tests/update-qa.js"),
        include_str!("../../tests/studio-flow-qa.js"),
        include_str!("../../tests/desktop-qa.js")
    );
    if let Err(e) = web.eval(script) {
        eprintln!("{e}");
        web.app_handle().exit(2);
    }
}

extern "C" {
    fn ys_quick_verify(mode: i32) -> i32;
    fn ys_qa_background(handle: *mut std::ffi::c_void) -> bool;
    fn ys_snapshot(handle: *mut std::ffi::c_void, path: *const std::ffi::c_char);
}
#[tauri::command]
pub async fn verify(window: WebviewWindow, op: String, value: Value) -> Res<Value> {
    let root = folder().map_err(msg)?;
    if window.label() != "main" {
        return Err("검증 창이 아닙니다.".into());
    }
    match op.as_str() {
        "release_log" if matches!(case().as_str(), "updates" | "updatenew") => {
            return Ok(json!({
                "current": env!("CARGO_PKG_VERSION"),
                "checks": LOOKS.load(std::sync::atomic::Ordering::SeqCst),
                "urls": &*REQUESTS.lock().map_err(msg)?
            }))
        }
        "pair" if case() == "bridge" => {
            use std::io::Write;
            use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
            let code = value.as_str().ok_or("연결 코드 없음")?;
            if !regex::Regex::new(r"^\d{4,5}\.[0-9a-f]{32}$")
                .unwrap()
                .is_match(code)
            {
                return Err("연결 값 오류".into());
            }
            let path = root.join("pair.fifo");
            if !path
                .symlink_metadata()
                .is_ok_and(|m| m.file_type().is_fifo())
            {
                return Err("전용 파이프가 필요합니다.".into());
            }
            let mut pipe = fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(path)
                .map_err(msg)?;
            if !pipe.metadata().is_ok_and(|m| m.file_type().is_fifo()) {
                return Err("검증 파이프 오류".into());
            }
            writeln!(&mut pipe, "{code}").map_err(msg)?;
        }
        "integrity" if local_orders() => {
            let backend = window.state::<Backend>();
            let mut s = backend.lock()?;
            let id = s
                .workspace
                .as_ref()
                .ok_or("알 수 없는 작업실")?
                .profile
                .id
                .clone();
            let (db, w) = s.active(Some(&id))?;
            let project = w.profile.prefs.project.clone().ok_or("작품 선택 필요")?;
            return crate::production::integrity(
                db,
                w,
                &project,
                value.as_str().ok_or("테이크 필요")?,
            );
        }
        "live_canvas" if case() == "s6live" => return Ok(json!(live_canvas())),
        "order_fixture" if live_canvas().is_some() && value == "scene" => {
            return orders::fixture(&value)
        }
        "order_fixture" if local_orders() => return orders::fixture(&value),
        "local_ledger" if case() == "modes" => {
            use crate::credit_budget as ledger;
            let backend = window.state::<Backend>();
            let mut s = backend.lock()?;
            let id = s
                .workspace
                .as_ref()
                .ok_or("알 수 없는 작업실")?
                .profile
                .id
                .clone();
            let (db, w) = s.active(Some(&id))?;
            let project = w.profile.prefs.project.clone().ok_or("작품 선택 필요")?;
            if w.policy.view(db, &project)?["mode"] != "auto" {
                return Err("자동 한도 미설정".into());
            }
            let key = "qa-first";
            let owner = "qa-local";
            match value.as_str() {
                Some("reserve") => ledger::reserve_with(db, &project, owner, key, "6", |_| Ok(()))?,
                Some("excess") => {
                    ledger::reserve_with(db, &project, owner, "qa-second", "1", |_| Ok(()))?
                }
                Some("settle") => ledger::settle(db, &project, owner, key, "6")?,
                _ => return Err("격리 시험 범위를 확인하세요.".into()),
            }
            return ledger::view(db, &project);
        }
        "quick" if case() == "chat" => {
            if value == "open" {
                crate::quick_chat::toggle(window.app_handle());
                return Ok(Value::Null);
            }
            let mode = match value.as_str() {
                Some("ready") => 0,
                Some("insert") => 1,
                Some("transfer") => 2,
                Some("speech") => 3,
                _ => return Err("지원하지 않는 검증 요청".into()),
            };
            let (send, receive) = std::sync::mpsc::channel();
            window
                .run_on_main_thread(move || {
                    let result = unsafe { ys_quick_verify(mode) };
                    let _ = send.send(result);
                })
                .map_err(msg)?;
            return receive
                .recv_timeout(Duration::from_secs(2))
                .map(|r| json!(r))
                .map_err(msg);
        }
        "size" => {
            let w = value[0].as_u64().unwrap_or(1280).clamp(768, 1800);
            let h = value[1].as_u64().unwrap_or(800).clamp(600, 1100);
            window
                .set_size(tauri::LogicalSize::new(w as f64, h as f64))
                .map_err(msg)?;
        }
        "snap" | "ready" => {
            let label = value
                .as_str()
                .filter(|s| name(s))
                .ok_or("잘못된 화면 이름")?;
            let dest = root.join(format!("{label}.png"));
            if op == "ready" {
                return Ok(json!(dest.is_file()));
            }
            let path = CString::new(dest.as_os_str().as_bytes()).map_err(msg)?;
            window
                .with_webview(move |view| unsafe {
                    ys_snapshot(view.inner().cast(), path.as_ptr())
                })
                .map_err(msg)?;
        }
        "change" if case() == "create" => {
            let base = root.canonicalize().map_err(msg)?;
            let doc = base.join("봄날 작업실/작품/01_파도_우체국/01화/01_기획/대본.md");
            if !doc.canonicalize().map_err(msg)?.starts_with(&base) {
                return Err("잘못된 검증 경로".into());
            }
            fs::write(doc, "# 대본\n\n외부에서 수정한 문장입니다.\n").map_err(msg)?;
        }
        "finish" => {
            let (send, receive) = std::sync::mpsc::channel();
            let main = window.clone();
            window
                .run_on_main_thread(move || {
                    let offscreen = main
                        .ns_window()
                        .is_ok_and(|raw| unsafe { ys_qa_background(raw) });
                    let _ = send.send(offscreen);
                })
                .map_err(msg)?;
            let background = receive.recv_timeout(Duration::from_secs(2)).map_err(msg)?;
            let mut value = value;
            value["background"] = json!(background);
            if !background {
                value["ok"] = json!(false);
                value["failure"] = json!("검증 창의 화면 격리 확인 실패");
            }
            let bytes = serde_json::to_vec_pretty(&value).map_err(msg)?;
            fs::write(root.join(format!("{}.json", case())), bytes).map_err(msg)?;
            let ok = value["ok"] == true;
            eprintln!(
                "{} / 성공 {} / 확인 {}건",
                case(),
                ok,
                value["checks"].as_array().map_or(0, Vec::len)
            );
            window.app_handle().exit(if ok { 0 } else { 1 });
        }
        _ => return Err("지원하지 않는 검증 요청".into()),
    }
    Ok(Value::Null)
}

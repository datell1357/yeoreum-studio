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
                | "reopen"
                | "linked"
                | "stage"
                | "sheets"
                | "restore"
                | "services"
                | "ratios"
                | "chat"
                | "faults"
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
    if !matches!(case().as_str(), "create" | "linked") {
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
        Blank { .. } | Save { .. } | Create { .. } => !external(),
        _ => true,
    }
}
pub fn page(web: &Webview<tauri::Wry>, event: &PageLoadPayload<'_>) {
    if web.label() != "main" || event.event() != PageLoadEvent::Finished {
        return;
    }
    let handle = web.app_handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(160));
        eprintln!("검증 창 응답 제한 시간 초과");
        handle.exit(2);
    });
    let script = format!(
        "window.__studioCase={};\n{}\n{}",
        json!(case()),
        include_str!("../../tests/production-qa.js"),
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

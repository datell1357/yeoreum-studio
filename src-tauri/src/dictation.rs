//! One microphone, one originating chat channel. No transcript broadcast or persistence.
use serde::Serialize;
use std::{
    ffi::{c_char, CStr},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::ipc::Channel;

type Sink = extern "C" fn(u64, i32, *const c_char, f32);
extern "C" {
    fn ys_dictate(id: u64, sink: Sink);
    fn ys_end_dictation(id: u64, cancel: bool);
}
#[derive(Clone, Serialize)]
pub(crate) struct Update {
    kind: &'static str,
    text: String,
    level: f32,
}

struct Session {
    id: u64,
    owner: String,
    key: uuid::Uuid,
    events: Channel<Update>,
}
static ACTIVE: Mutex<Option<Session>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
const UNAVAILABLE: &str = "음성 입력 상태 확인";

extern "C" fn receive(id: u64, event: i32, raw: *const c_char, level: f32) {
    let kind = match event {
        0 => "ready",
        1 => "partial",
        2 => "level",
        3 => "final",
        4 => "error",
        _ => return,
    };
    let channel = {
        let Ok(mut active) = ACTIVE.lock() else {
            return;
        };
        let Some(s) = active.as_ref().filter(|s| s.id == id) else {
            return;
        };
        let events = s.events.clone();
        if event >= 3 {
            *active = None;
        }
        events
    };
    // Swift guarantees the C string lifetime for this synchronous call only.
    let text = if raw.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(raw) }
            .to_string_lossy()
            .into_owned()
    };
    if channel.send(Update { kind, text, level }).is_err() {
        cancel_matching(|s| s.id == id);
    }
}

fn cancel_matching(matches: impl FnOnce(&Session) -> bool) {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(s) = active.as_ref().filter(|s| matches(s)) {
            // Swift schedules the operation and never calls back inline.
            unsafe { ys_end_dictation(s.id, true) };
            *active = None;
        }
    }
}

pub fn close(owner: &str) {
    cancel_matching(|s| s.owner == owner);
}

#[tauri::command]
pub fn dictation_start(
    window: tauri::Window,
    session: String,
    events: Channel<Update>,
) -> Result<(), String> {
    let key = uuid::Uuid::parse_str(&session).map_err(|_| UNAVAILABLE)?;
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return Err("채팅창을 열고 다시 시도하세요".into());
    }
    let mut active = ACTIVE.lock().map_err(|_| UNAVAILABLE)?;
    if active.is_some() {
        return Err("이미 음성 입력 중입니다".into());
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    *active = Some(Session {
        id,
        owner: window.label().into(),
        key,
        events,
    });
    if cfg!(feature = "app-qa") {
        // Exercise the same callback and Tauri channel without microphone access.
        drop(active);
        receive(id, 0, c"".as_ptr(), 0.);
        receive(id, 1, c"오십".as_ptr(), 0.);
    } else {
        unsafe { ys_dictate(id, receive) };
    }
    Ok(())
}

#[tauri::command]
pub fn dictation_control(
    window: tauri::Window,
    session: String,
    cancel: bool,
) -> Result<(), String> {
    let key = uuid::Uuid::parse_str(&session).map_err(|_| UNAVAILABLE)?;
    let mut active = ACTIVE.lock().map_err(|_| UNAVAILABLE)?;
    let Some(s) = active
        .as_ref()
        .filter(|s| s.owner == window.label() && s.key == key)
    else {
        return Ok(());
    };
    if cfg!(feature = "app-qa") && !cancel {
        let id = s.id;
        drop(active);
        receive(id, 3, c"50밀리".as_ptr(), 0.);
        receive(id, 3, c"중복".as_ptr(), 0.);
        return Ok(());
    }
    unsafe { ys_end_dictation(s.id, cancel) };
    if cancel {
        *active = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::CString, sync::mpsc};
    use tauri::ipc::InvokeResponseBody;

    #[test]
    fn dictation_channel_ignores_foreign_and_duplicate_finals() {
        let (tx, rx) = mpsc::channel();
        let events = Channel::<Update>::new(move |body| {
            if let InvokeResponseBody::Json(value) = body {
                tx.send(value).unwrap();
            }
            Ok(())
        });
        *ACTIVE.lock().unwrap() = Some(Session {
            id: 33,
            owner: "main".into(),
            key: uuid::Uuid::nil(),
            events,
        });
        let sample = CString::new("다음 장면").unwrap();
        close("other");
        for (id, kind) in [(32, 3), (33, 0), (33, 2), (33, 1), (33, 3), (33, 3)] {
            receive(id, kind, sample.as_ptr(), 0.5);
        }
        let output: Vec<serde_json::Value> = rx
            .try_iter()
            .map(|s| serde_json::from_str(&s).unwrap())
            .collect();
        let kinds: Vec<_> = output.iter().map(|v| v["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["ready", "level", "partial", "final"]);
        assert_eq!(output[3]["text"], "다음 장면");
        assert!(ACTIVE.lock().unwrap().is_none());
    }
}

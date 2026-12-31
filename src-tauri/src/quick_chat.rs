use crate::storage::{msg, uid, Res};
use serde_json::Value;
use std::{
    ffi::{c_char, CStr, CString},
    sync::OnceLock,
};
use tauri::{AppHandle, Emitter, Manager, Window};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" {
    fn ys_quick_toggle(owner: *const c_char, token: *const c_char);
    fn ys_quick_update(owner: *const c_char, payload: *const c_char) -> bool;
}

// The panel is native and has no webview, account handle or IPC capability.
// Address only the owning local workspace, never a remote child webview.
pub fn toggle(app: &AppHandle) {
    APP.get_or_init(|| app.clone());
    let window = app
        .webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| app.get_webview_window("main"))
        .or_else(|| app.webview_windows().into_values().next());
    let Some(window) = window else { return };
    let Ok(owner) = CString::new(window.label()) else {
        return;
    };
    let token = CString::new(uid()).expect("uuid");
    let _ = app.run_on_main_thread(move || unsafe {
        ys_quick_toggle(owner.as_ptr(), token.as_ptr());
    });
}

// Both strings are owned by AppKit for this synchronous callback.
#[no_mangle]
unsafe extern "C" fn ys_quick_event(owner: *const c_char, payload: *const c_char) {
    let Some(app) = APP.get() else { return };
    let Ok(label) = CStr::from_ptr(owner).to_str() else {
        return;
    };
    if label != "main" && !label.starts_with("workspace-") {
        return;
    }
    if let Ok(event) = serde_json::from_slice::<Value>(CStr::from_ptr(payload).to_bytes()) {
        let _ = app.emit_to(label, "quick-chat", event);
    }
}

#[tauri::command]
pub fn quick_chat(window: Window, state: Value) -> Res<()> {
    let owner = CString::new(window.label()).map_err(msg)?;
    let payload = CString::new(state.to_string()).map_err(msg)?;
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            // Only an open, matching panel may request a foreground transition.
            if unsafe { ys_quick_update(owner.as_ptr(), payload.as_ptr()) }
                && !cfg!(feature = "app-qa")
            {
                let _ = target.unminimize();
                let _ = target.show();
                let _ = target.set_focus();
            }
        })
        .map_err(msg)
}

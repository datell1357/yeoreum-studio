#[cfg(all(feature = "app-qa", not(debug_assertions)))]
compile_error!("검증 전용 기능을 제품에 포함할 수 없습니다.");
mod addon_probe;
mod agents;
mod api;
mod asset_watcher;
mod chat;
mod commands;
mod inspection;
mod rule_gate;
mod studio;
mod watcher;
mod wiki_engine;
mod workspace_sync;
// Quote dispatch and settlement are private until generation adapters are enabled.
#[cfg_attr(not(test), allow(dead_code))]
mod credit_budget;
mod dictation;
mod knowledge;
#[cfg(feature = "app-qa")]
mod qa;
mod quick_chat;
mod storage;
#[cfg(test)]
mod workflow_tests;
use storage::Res;
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

extern "C" {
    fn ys_fit_workspace(window: *mut std::ffi::c_void);
}
fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            #[cfg(not(feature = "app-qa"))]
            let data = app.path().app_data_dir()?;
            #[cfg(feature = "app-qa")]
            let data = qa::folder()?;
            std::fs::create_dir_all(&data)?;
            let backend =
                studio::Backend::new(data.join("studio.sqlite")).map_err(std::io::Error::other)?;
            #[cfg(feature = "app-qa")]
            qa::prepare(&backend).map_err(std::io::Error::other)?;
            app.manage(backend);
            let window = app
                .get_webview_window("main")
                .ok_or("메인 창을 찾을 수 없습니다.")?;
            unsafe { ys_fit_workspace(window.ns_window()?) };
            if let Some(icon) = app.default_window_icon() {
                TrayIconBuilder::new()
                    .icon(icon.clone())
                    .show_menu_on_left_click(false)
                    .tooltip("여름스튜디오 빠른 채팅")
                    .on_tray_icon_event(|tray, ev| {
                        if matches!(
                            ev,
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            }
                        ) {
                            quick_chat::toggle(tray.app_handle())
                        }
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                dictation::close(window.label());
                window.state::<studio::Backend>().turns.stop(window.label());
            }
        });
    #[cfg(not(feature = "app-qa"))]
    let app = app.invoke_handler(tauri::generate_handler![
        commands::studio,
        dictation::dictation_start,
        dictation::dictation_control,
        quick_chat::quick_chat
    ]);
    #[cfg(feature = "app-qa")]
    let app = app
        .on_page_load(qa::page)
        .invoke_handler(tauri::generate_handler![
            commands::studio,
            dictation::dictation_start,
            dictation::dictation_control,
            quick_chat::quick_chat,
            qa::verify
        ]);
    app.run(tauri::generate_context!())
        .expect("여름스튜디오 시작 실패");
}

#[cfg(all(feature = "app-qa", not(debug_assertions)))]
compile_error!("검증 전용 기능을 제품에 포함할 수 없습니다.");
mod addon_probe;
mod agents;
mod api;
mod asset_watcher;
mod chat;
mod commands;
mod credit_budget;
mod dictation;
mod inspection;
mod knowledge;
mod production;
#[cfg(feature = "app-qa")]
mod qa;
mod quick_chat;
mod release;
mod rule_gate;
mod storage;
mod studio;
mod watcher;
mod wiki_engine;
#[cfg(test)]
mod workflow_tests;
mod workspace_sync;
use storage::Res;
#[cfg(not(feature = "app-qa"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

extern "C" {
    fn ys_fit_workspace(window: *mut std::ffi::c_void);
}
fn self_check() -> bool {
    !cfg!(feature = "app-qa")
        && std::env::args_os()
            .nth(1)
            .is_some_and(|a| a == "--self-check")
}

fn main() {
    let mut builder = tauri::Builder::default();
    if cfg!(feature = "app-qa") || self_check() {
        builder = builder.activate_ignoring_other_apps(false);
    }
    let app = builder
        .manage(release::Updates::default())
        .register_asynchronous_uri_scheme_protocol("studio-video", production::timeline::protocol)
        .setup(|app| {
            if cfg!(feature = "app-qa") || self_check() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            #[cfg(not(feature = "app-qa"))]
            let data = if self_check() {
                let dir = tempfile::tempdir()?;
                let path = dir.path().to_owned();
                app.manage(dir);
                path
            } else {
                app.path().app_data_dir()?
            };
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
            if self_check() {
                if window.is_visible()? || window.is_focused()? {
                    return Err("비표시 시작 실패".into());
                }
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(45));
                    handle.exit(2);
                });
                return Ok(());
            }
            unsafe { ys_fit_workspace(window.ns_window()?) };
            #[cfg(not(feature = "app-qa"))]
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
                window
                    .state::<studio::Backend>()
                    .turns
                    .stop(&format!("{}/edit", window.label()));
            }
        });
    #[cfg(not(feature = "app-qa"))]
    let app = app.invoke_handler(tauri::generate_handler![
        commands::studio,
        dictation::dictation_start,
        dictation::dictation_control,
        quick_chat::quick_chat,
        release::check_update,
        release::open_update
    ]);
    #[cfg(feature = "app-qa")]
    let app = app
        .on_page_load(qa::page)
        .invoke_handler(tauri::generate_handler![
            commands::studio,
            dictation::dictation_start,
            dictation::dictation_control,
            quick_chat::quick_chat,
            release::check_update,
            release::open_update,
            qa::verify
        ]);
    let mut context = tauri::generate_context!();
    if self_check() {
        for w in &mut context.config_mut().app.windows {
            w.visible = false;
            w.focus = false;
            w.focusable = false;
            w.skip_taskbar = true;
            w.center = false;
            w.x = Some(-32000.);
            w.y = Some(120.);
            w.incognito = true;
        }
    }
    #[cfg(feature = "app-qa")]
    let context = qa::background_context(context);
    app.run(context).expect("여름스튜디오 시작 실패");
}

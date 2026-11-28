mod sidecar;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, State, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use sidecar::{BackendConfigInfo, SidecarManager};

struct DesktopState {
    sidecar: Mutex<SidecarManager>,
    close_pending: AtomicBool,
}

#[tauri::command]
fn get_backend_config(state: State<'_, DesktopState>) -> BackendConfigInfo {
    state.sidecar.lock().unwrap().config()
}

#[tauri::command]
fn get_sidecar_logs(state: State<'_, DesktopState>) -> Vec<String> {
    state.sidecar.lock().unwrap().logs()
}

#[tauri::command]
async fn restart_sidecar(app: AppHandle) -> Result<BackendConfigInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let mut manager = state.sidecar.lock().unwrap();
        manager.stop();
        manager.start();
        manager.config()
    })
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
async fn pick_directory(
    window: Window,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<PathBuf>, String> {
    let mut dialog = window.dialog().file().set_parent(&window);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    if let Some(dir) = default_path.filter(|p| Path::new(p).is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |folder| {
        let _ = send.send(folder);
    });
    receive
        .await
        .map_err(|err| err.to_string())?
        .map(|folder| folder.into_path().map_err(|err| err.to_string()))
        .transpose()
}

#[tauri::command]
async fn pick_file(
    window: Window,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<PathBuf>, String> {
    let mut dialog = window.dialog().file().set_parent(&window);
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    if let Some(path) = default_path.as_deref().map(Path::new) {
        if path.is_dir() {
            dialog = dialog.set_directory(path);
        } else if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
            dialog = dialog.set_directory(parent);
        }
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    dialog.pick_file(move |file| {
        let _ = send.send(file);
    });
    receive
        .await
        .map_err(|err| err.to_string())?
        .map(|file| file.into_path().map_err(|err| err.to_string()))
        .transpose()
}

#[tauri::command]
async fn open_app_bin_dir(state: State<'_, DesktopState>) -> Result<PathBuf, String> {
    let bin_dir = state.sidecar.lock().unwrap().config().data_dir.join("bin");
    std::fs::create_dir_all(&bin_dir).map_err(|err| err.to_string())?;
    open_existing_path(bin_dir.clone()).await?;
    Ok(bin_dir)
}

#[tauri::command]
async fn open_path_in_os(path: String) -> Result<(), String> {
    if path.trim().is_empty() || !Path::new(&path).exists() {
        return Err("路径不存在".into());
    }
    open_existing_path(path.into()).await
}

async fn open_existing_path(path: PathBuf) -> Result<(), String> {
    // 使用绝对路径单独传参，文件名中的空格和选项字符按字面量处理。
    let path = std::env::current_dir()
        .map_err(|err| err.to_string())?
        .join(path);
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer.exe";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let program = "xdg-open";
    tauri::async_runtime::spawn_blocking(move || {
        let status = Command::new(program)
            .arg(path)
            .status()
            .map_err(|err| err.to_string())?;
        // Explorer 在成功复用已有资源管理器窗口时也可能返回 1。
        if status.success() || (cfg!(windows) && status.code() == Some(1)) {
            Ok(())
        } else {
            Err(format!("系统无法打开路径（{status}）"))
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

fn request_close(window: Window) {
    let state = window.state::<DesktopState>();
    if state.close_pending.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<DesktopState>();
        let manager = state.sidecar.lock().unwrap();
        let warning = match manager.has_active_tasks() {
            Some((0, 0, 0)) => None,
            Some(_) => {
                Some("当前仍有进行中的分析或导出任务，关闭桌面端将中止这些任务，确定退出吗？")
            }
            None if manager.config().status == "ready" => {
                Some("无法获取本地任务状态，关闭桌面端可能中止任务，确定退出吗？")
            }
            None => None,
        };
        drop(manager);
        if let Some(message) = warning {
            let dialog = window
                .dialog()
                .message(message)
                .parent(&window)
                .title("退出桌面端")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "退出".into(),
                    "取消".into(),
                ));
            dialog.show(move |confirmed| {
                if !confirmed || window.destroy().is_err() {
                    window
                        .state::<DesktopState>()
                        .close_pending
                        .store(false, Ordering::Release);
                }
            });
        } else if window.destroy().is_err() {
            state.close_pending.store(false, Ordering::Release);
        }
    });
}

pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let mut manager =
                SidecarManager::new(app.path().app_data_dir()?, app.path().resource_dir()?);
            manager.start();
            app.manage(DesktopState {
                sidecar: Mutex::new(manager),
                close_pending: AtomicBool::new(false),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_config,
            get_sidecar_logs,
            restart_sidecar,
            pick_directory,
            pick_file,
            open_app_bin_dir,
            open_path_in_os
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                request_close(window.clone());
            }
        })
        .build(tauri::generate_context!())
        .expect("无法初始化桌面端")
        .run(|app, event| match event {
            RunEvent::ExitRequested { api, .. } => {
                if let Some(window) = app.get_webview_window("main") {
                    api.prevent_exit();
                    let _ = window.close();
                } else if let Some(state) = app.try_state::<DesktopState>() {
                    state.sidecar.lock().unwrap().stop();
                }
            }
            RunEvent::Exit => {
                if let Some(state) = app.try_state::<DesktopState>() {
                    state.sidecar.lock().unwrap().stop();
                }
            }
            _ => {}
        });
}

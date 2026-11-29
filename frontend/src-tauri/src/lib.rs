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
    let resolved = normalize_existing_os_path(&path)?;
    open_existing_path(resolved).await
}

#[tauri::command]
async fn reveal_path_in_os(path: String) -> Result<(), String> {
    let resolved = normalize_existing_os_path(&path)?;
    reveal_existing_path(resolved).await
}

fn normalize_existing_os_path(raw: &str) -> Result<PathBuf, String> {
    if raw.trim().is_empty() {
        return Err("文件或文件夹不存在".into());
    }
    let joined = std::env::current_dir()
        .map_err(|err| err.to_string())?
        .join(raw);
    if !joined.exists() {
        return Err("文件或文件夹不存在".into());
    }
    #[cfg(target_os = "windows")]
    {
        let normalized = joined
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('/', "\\");
        return Ok(PathBuf::from(normalized));
    }
    #[cfg(not(target_os = "windows"))]
    Ok(joined)
}

async fn open_existing_path(path: PathBuf) -> Result<(), String> {
    // 使用绝对路径单独传参，文件名中的空格和选项字符按字面量处理。
    let path = normalize_existing_os_path(&path.to_string_lossy())?;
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

async fn reveal_existing_path(path: PathBuf) -> Result<(), String> {
    let abs_path = normalize_existing_os_path(&path.to_string_lossy())?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let status = Command::new("open")
                .arg("-R")
                .arg(&abs_path)
                .status()
                .map_err(|err| err.to_string())?;
            return if status.success() {
                Ok(())
            } else {
                Err(format!("访达无法定位该路径（{status}）"))
            };
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;

            let clean = abs_path
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .replace('/', "\\");
            if clean.contains('"')
                || clean.contains('\0')
                || clean.contains('\r')
                || clean.contains('\n')
            {
                return Err("路径包含不支持的特殊字符".into());
            }
            let status = Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{clean}\""))
                .status()
                .map_err(|err| err.to_string())?;
            return if status.success() || status.code() == Some(1) {
                Ok(())
            } else {
                Err(format!("资源管理器无法定位该路径（{status}）"))
            };
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let target = if abs_path.is_file() {
                abs_path.parent().unwrap_or(&abs_path).to_path_buf()
            } else {
                abs_path
            };
            let status = Command::new("xdg-open")
                .arg(target)
                .status()
                .map_err(|err| err.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("文件管理器无法定位该路径（{status}）"))
            }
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
            open_path_in_os,
            reveal_path_in_os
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

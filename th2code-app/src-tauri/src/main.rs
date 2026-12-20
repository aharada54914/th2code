#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
#[cfg(target_os = "linux")]
mod media_linux;
#[cfg(target_os = "macos")]
mod media_mac;
#[cfg(target_os = "windows")]
mod media_windows;
mod pipe;
mod preferences;
use pipe::Host;
use serde_json::Value;
use std::{
    env, fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicI32, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

type Grant = Arc<Mutex<Option<Instant>>>;

#[derive(Default)]
struct Initialized(AtomicBool);

fn local(url: &tauri::Url) -> bool {
    let origin = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    url.as_str() == origin.trim_end_matches('/')
        || url.as_str() == origin
        || url.as_str().strip_prefix(origin) == Some("index.html")
}

#[tauri::command]
async fn dispatch(
    window: tauri::WebviewWindow,
    host: tauri::State<'_, Host>,
    raw: Value,
    action: Option<String>,
    audio: Option<String>,
) -> Result<Value, String> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local(&url)) {
        return Err("送信元拒否".into());
    }
    let grant = window.state::<Grant>();
    let start = action.as_deref() == Some("startVoice");
    if action.is_some() {
        *grant.lock().unwrap() = None;
    }
    let requested = Instant::now();
    let result = host.invoke(raw, action, audio).await;
    let initialized = window.state::<Initialized>();
    if result.is_ok() {
        initialized.0.store(true, Ordering::Release);
    } else if !initialized.0.load(Ordering::Acquire) && host.is_closed() {
        // Another shell may already own sessions.lock. Leave no unusable window.
        // Never discard a running session's unsaved editor on a later host error.
        eprintln!("ホストを起動できません。プロファイルの使用状況を確認してください。");
        window.app_handle().exit(1);
    }
    if start && result.is_ok() {
        *grant.lock().unwrap() = Some(requested);
    }
    result
}

#[tauri::command]
fn painted(window: tauri::WebviewWindow) -> Result<(), String> {
    let dir = benchmark().ok_or("計測モードではありません")?;
    if window.label() != "main" || !window.url().is_ok_and(|url| local(&url)) {
        return Err("送信元拒否".into());
    }
    fs::File::create_new(dir.join("ready"))
        .map(|_| ())
        .map_err(|err| err.to_string())
}

fn benchmark() -> Option<PathBuf> {
    env::var_os("TH2_BENCH_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir())
}

fn main() {
    let import = preferences::script().unwrap_or_else(|_| {
        eprintln!("設定ファイルを読み込めません。絶対パス、サイズとアクセス権を確認してください。");
        std::process::exit(1);
    });
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![dispatch, painted])
        .setup(move |app| {
            // Linux looks under lib/<package name>. Keep the installation path
            // tied to the executable even when the displayed product name changes.
            let mut installation = app.package_info().clone();
            installation.name = installation.crate_name.to_owned();
            let root =
                tauri::utils::platform::resource_dir(&installation, &app.env())?.join("runtime");
            let node = root.join(if cfg!(windows) { "node.exe" } else { "node" });
            let measuring = env::var_os("TH2_BENCH_DIR").is_some();
            let profile = if measuring {
                let dir = benchmark().ok_or("計測先が不正です")?;
                if !dir.symlink_metadata()?.is_dir() || dir.read_dir()?.next().is_some() {
                    return Err("計測には空のディレクトリが必要です".into());
                }
                dir
            } else {
                app.path().config_dir()?.join("th2code")
            };
            fs::create_dir_all(&profile)?;
            let host = Host::spawn(&node, &root.join("dist/sidecar.cjs"), &profile)?;
            app.manage(host);
            app.manage(Initialized::default());
            let mut builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(app.package_info().name.as_str())
                    .inner_size(1370., 880.)
                    .min_inner_size(760., 560.)
                    .disable_drag_drop_handler()
                    .on_navigation(local)
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .initialization_script(include_str!("bridge.js"));
            if measuring {
                builder = builder
                    .data_directory(profile.join("webview"))
                    .initialization_script(
                        "window.__th2Painted = () => window.__TAURI_INTERNALS__.invoke('painted');",
                    );
            }
            if let Some(script) = import {
                builder = builder.initialization_script(script);
            }
            let grant: Grant = Arc::new(Mutex::new(None));
            app.manage(grant.clone());
            let _window = builder.build()?;
            #[cfg(target_os = "linux")]
            media_linux::install(&_window, grant)?;
            #[cfg(target_os = "macos")]
            media_mac::install(&_window, grant)?;
            #[cfg(target_os = "windows")]
            media_windows::install(&_window, grant)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("デスクトップを起動できません");
    // Wry passes the requested code to ExitRequested but uses ControlFlow::Exit
    // (zero) for the loop. Preserve startup failures for desktop launchers.
    let requested = Arc::new(AtomicI32::new(0));
    let status = requested.clone();
    let code = app.run_return(move |app, event| match event {
        tauri::RunEvent::ExitRequested {
            code: Some(code), ..
        } => {
            status.store(code, Ordering::Release);
        }
        // Wry sends None after the last window is destroyed. On noninteractive
        // desktops Tao can wait indefinitely for a final WM_PAINT. End the GUI
        // message loop here so RunEvent::Exit still shuts down the host.
        #[cfg(target_os = "windows")]
        tauri::RunEvent::ExitRequested { code: None, .. } => unsafe {
            windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
        },
        tauri::RunEvent::Exit => app.state::<Host>().shutdown(),
        _ => {}
    });
    std::process::exit(if code == 0 {
        requested.load(Ordering::Acquire)
    } else {
        code
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn navigation_stays_local() {
        #[cfg(not(windows))]
        assert!(local(&"tauri://localhost".parse().unwrap()));
        for url in [
            "https://example.com/",
            "tauri://localhost/other",
            "http://tauri.localhost.evil/",
            "tauri://localhost/?remote=1",
            "file:///tmp/index.html",
        ] {
            assert!(!local(&url.parse().unwrap()));
        }
        assert!(local(
            &if cfg!(windows) {
                "http://tauri.localhost/"
            } else {
                "tauri://localhost/"
            }
            .parse()
            .unwrap()
        ));
    }
}

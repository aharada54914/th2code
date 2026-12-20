use super::Grant;
use std::{
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs3, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    },
    PermissionRequestedEventHandler,
};
use windows::{
    core::{Interface, PWSTR},
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            DestroyIcon, GetSystemMetrics, LoadImageW, SendMessageW, HICON, ICON_BIG, ICON_SMALL,
            IDI_APPLICATION, IMAGE_ICON, LR_DEFAULTSIZE, LR_SHARED, SM_CXSMICON, SM_CYSMICON,
            WM_SETICON,
        },
    },
};

fn set_large_icon(hwnd: HWND, module: Option<HINSTANCE>) -> windows::core::Result<()> {
    // tauri-build 2.6.3 embeds the ICO group at 32512 (IDI_APPLICATION).
    // Passing the EXE module selects our resource, at the system's large icon size.
    unsafe {
        let icon = LoadImageW(
            module,
            IDI_APPLICATION,
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        )?;
        // LR_SHARED keeps the handle valid across window recreation. Do not
        // destroy it or the previous owner's handle.
        let _ = SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(icon.0 as isize)),
        );
    }
    Ok(())
}

// Only for private handles. The previous small icon still belongs to Tao.
struct SmallIcon(isize);

impl SmallIcon {
    fn install(&self, hwnd: HWND) {
        unsafe {
            let _ = SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_SMALL as usize)),
                Some(LPARAM(self.0)),
            );
        }
    }
}

impl Drop for SmallIcon {
    fn drop(&mut self) {
        let _ = unsafe { DestroyIcon(HICON(self.0 as *mut _)) };
    }
}

fn set_window_icons(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let hwnd = window.hwnd()?;
    let module = Some(HINSTANCE(unsafe { GetModuleHandleW(None)? }.0));
    set_large_icon(hwnd, module)?;
    // LR_SHARED caches by resource name, so it can return the large icon.
    let icon = unsafe {
        LoadImageW(
            module,
            IDI_APPLICATION,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXSMICON),
            GetSystemMetrics(SM_CYSMICON),
            Default::default(),
        )?
    };
    let icon = SmallIcon(icon.0 as isize);
    icon.install(hwnd);
    let small = Mutex::new(Some(icon));
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            drop(small.lock().unwrap().take());
        }
    });
    Ok(())
}

fn allow(
    grant: &Grant,
    kind: COREWEBVIEW2_PERMISSION_KIND,
    source: &str,
    uri: &str,
    now: Instant,
) -> bool {
    kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
        && [source, uri]
            .iter()
            .all(|s| tauri::Url::parse(s).is_ok_and(|url| super::local(&url)))
        && grant
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
            .and_then(|start| now.checked_duration_since(start))
            .is_some_and(|elapsed| elapsed < Duration::from_secs(5))
}

fn register(view: ICoreWebView2, grant: Grant) -> windows::core::Result<()> {
    // WebView2 retains this handler. Use the supplied sender to avoid a COM cycle.
    let handler = PermissionRequestedEventHandler::create(Box::new(move |sender, args| {
        let Some(args) = args else { return Ok(()) };
        // The COM callback runs on the WebView's UI thread. Default to denial
        // even when an older runtime cannot disable profile persistence.
        unsafe {
            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            let Ok(options) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() else {
                return Ok(());
            };
            options.SetSavesInProfile(false)?;
            let Some(sender) = sender else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            let mut source = PWSTR::null();
            sender.Source(&mut source)?;
            let source = take_pwstr(source);
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            if allow(&grant, kind, &source, &take_pwstr(uri), Instant::now()) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
        }
        Ok(())
    }));
    // Installed after Wry's optional clipboard handler, for this view's lifetime.
    unsafe { view.add_PermissionRequested(&handler, &mut 0) }
}

pub fn install(
    window: &tauri::WebviewWindow,
    grant: Grant,
) -> Result<(), Box<dyn std::error::Error>> {
    if window.label() != "main" {
        return Err("Unexpected WebView for microphone permissions".into());
    }
    set_window_icons(window)?;
    // Called during setup on the UI thread, where Wry dispatches synchronously.
    let (tx, rx) = mpsc::channel();
    window.with_webview(move |platform| {
        let result =
            unsafe { platform.controller().CoreWebView2() }.and_then(|view| register(view, grant));
        let _ = tx.send(result);
    })?;
    rx.try_recv()??;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND_CAMERA;
    use windows::{
        core::w,
        Win32::UI::WindowsAndMessaging::{
            CopyIcon, CreateWindowExW, DestroyWindow, LoadIconW, IDI_WARNING, WM_GETICON,
            WS_OVERLAPPED,
        },
    };

    #[test]
    fn large_and_small_icons_are_independent_across_recreation() {
        // Cargo test binaries may lack the EXE resources. Use a shared system
        // icon to exercise the same native message path on two hidden windows.
        unsafe {
            let small = LoadIconW(None, IDI_WARNING).unwrap();
            for _ in 0..2 {
                let hwnd = CreateWindowExW(
                    Default::default(),
                    w!("STATIC"),
                    w!(""),
                    WS_OVERLAPPED,
                    0,
                    0,
                    32,
                    32,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
                let _ = SendMessageW(
                    hwnd,
                    WM_SETICON,
                    Some(WPARAM(ICON_SMALL as usize)),
                    Some(LPARAM(small.0 as isize)),
                );
                let result = set_large_icon(hwnd, None);
                let read_icons = || {
                    [ICON_BIG, ICON_SMALL].map(|kind| {
                        SendMessageW(hwnd, WM_GETICON, Some(WPARAM(kind as usize)), None).0
                    })
                };
                let [big, retained] = read_icons();
                let private = SmallIcon(CopyIcon(small).unwrap().0 as isize);
                private.install(hwnd);
                let [big_after, replaced] = read_icons();
                DestroyWindow(hwnd).unwrap();
                result.unwrap();
                assert_ne!(big, 0);
                assert_eq!(retained, small.0 as isize);
                assert_eq!(big_after, big);
                assert_ne!(replaced, retained);
                assert_eq!(replaced, private.0);
            }
        }
    }

    #[test]
    fn only_local_microphone_once_before_deadline() {
        let now = Instant::now();
        let grant = Grant::default();
        let local = "http://tauri.localhost/";
        let remote = "http://tauri.localhost.example/";
        let mic = COREWEBVIEW2_PERMISSION_KIND_MICROPHONE;
        assert!(!allow(&grant, mic, local, local, now));
        *grant.lock().unwrap() = Some(now);
        assert!(!allow(
            &grant,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            local,
            local,
            now
        ));
        assert!(!allow(&grant, mic, local, remote, now));
        assert!(!allow(&grant, mic, remote, local, now));
        let before = now + Duration::from_millis(4999);
        assert!(allow(&grant, mic, local, local, before));
        assert!(!allow(&grant, mic, local, local, before));
        *grant.lock().unwrap() = Some(now);
        assert!(!allow(
            &grant,
            mic,
            local,
            local,
            now + Duration::from_secs(5)
        ));
    }
}

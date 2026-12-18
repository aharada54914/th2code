use super::Grant;
use std::{
    sync::mpsc,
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
use windows::core::{Interface, PWSTR};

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

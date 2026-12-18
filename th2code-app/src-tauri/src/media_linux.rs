use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use webkit2gtk::{
    glib::{prelude::Cast, translate::ToGlibPtr},
    PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt,
    WebViewExt,
};

fn microphone_only(request: &UserMediaPermissionRequest) -> bool {
    // WebKit reports display-with-audio separately from camera capture. The
    // typed bindings omit this getter. The signal owns the request for this call.
    let display = unsafe {
        webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(
            request.to_glib_none().0,
        )
    };
    request.is_for_audio_device() && !request.is_for_video_device() && display == 0
}

fn consume(grant: &Mutex<Option<Instant>>, now: Instant) -> bool {
    grant
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
        .and_then(|start| now.checked_duration_since(start))
        .is_some_and(|elapsed| elapsed < Duration::from_secs(5))
}

pub fn install(
    window: &tauri::WebviewWindow,
    grant: Arc<Mutex<Option<Instant>>>,
) -> tauri::Result<()> {
    let main = window.label() == "main";
    window.with_webview(move |platform| {
        let view = platform.inner();
        view.connect_permission_request(move |view, request| {
            // This signal has no requesting frame. The packaged CSP forbids
            // subframes (frame-src 'none') and navigation is restricted to local().
            let allowed = main
                && view
                    .uri()
                    .and_then(|uri| tauri::Url::parse(&uri).ok())
                    .is_some_and(|url| super::local(&url))
                && request
                    .downcast_ref::<UserMediaPermissionRequest>()
                    .is_some_and(microphone_only)
                && consume(&grant, Instant::now());
            if allowed {
                request.allow();
            } else {
                request.deny();
            }
            true
        });
        if main {
            if let Some(settings) = view.settings() {
                settings.set_enable_media_stream(true);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_grant_expires_and_cannot_be_reused() {
        let now = Instant::now();
        let grant = Mutex::new(Some(now));
        assert!(consume(&grant, now + Duration::from_millis(4999)));
        assert!(!consume(&grant, now + Duration::from_millis(4999)));
        *grant.lock().unwrap() = Some(now);
        assert!(!consume(&grant, now + Duration::from_secs(5)));
    }
}

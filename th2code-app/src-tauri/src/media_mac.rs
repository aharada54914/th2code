use super::Grant;
use block2::DynBlock;
use objc2::{
    define_class, ffi, msg_send,
    rc::Retained,
    runtime::{NSObject, NSObjectProtocol, ProtocolObject, Sel},
    ClassType, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_foundation::NSURL;
use objc2_web_kit::{
    WKFrameInfo, WKMediaCaptureType, WKPermissionDecision, WKSecurityOrigin, WKUIDelegate,
    WKWebView,
};
use std::{
    ptr,
    sync::mpsc,
    time::{Duration, Instant},
};

struct DelegateState {
    original: Retained<ProtocolObject<dyn WKUIDelegate>>,
    grant: Grant,
}

fn local_url(url: Option<Retained<NSURL>>) -> bool {
    url.and_then(|url| url.absoluteString())
        .and_then(|url| tauri::Url::parse(&url.to_string()).ok())
        .is_some_and(|url| super::local(&url))
}

fn decision(
    grant: &Grant,
    capture: WKMediaCaptureType,
    trusted: bool,
    now: Instant,
) -> WKPermissionDecision {
    if trusted
        && capture == WKMediaCaptureType::Microphone
        && grant
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
            .and_then(|start| now.checked_duration_since(start))
            .is_some_and(|elapsed| elapsed < Duration::from_secs(5))
    {
        WKPermissionDecision::Grant
    } else {
        WKPermissionDecision::Deny
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateState]
    struct Th2MediaDelegate;

    unsafe impl NSObjectProtocol for Th2MediaDelegate {}

    impl Th2MediaDelegate {
        // WebKit checks optional methods when the delegate is installed. Forward
        // Wry's file picker and new-window handling without modifying its class.
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, selector: Sel) -> bool {
            Self::class().responds_to(selector) || self.ivars().original.respondsToSelector(selector)
        }

        #[unsafe(method_id(forwardingTargetForSelector:))]
        fn forward(&self, selector: Sel) -> Option<Retained<ProtocolObject<dyn WKUIDelegate>>> {
            let original = &self.ivars().original;
            original.respondsToSelector(selector).then(|| original.clone())
        }
    }

    unsafe impl WKUIDelegate for Th2MediaDelegate {
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn capture(
            &self,
            view: &WKWebView,
            origin: &WKSecurityOrigin,
            frame: &WKFrameInfo,
            kind: WKMediaCaptureType,
            handler: &DynBlock<dyn Fn(WKPermissionDecision)>,
        ) {
            // SAFETY: WebKit invokes WKUIDelegate on the main thread and owns
            // these objects for the duration of this synchronous callback.
            let trusted = unsafe {
                frame.isMainFrame()
                    && frame.webView().is_some_and(|owner| ptr::eq(&*owner, view))
                    && local_url(view.URL())
                    && local_url(frame.request().URL())
                    && origin.protocol().to_string() == "tauri"
                    && origin.host().to_string() == "localhost"
                    && origin.port() == 0
            };
            handler.call((decision(&self.ivars().grant, kind, trusted, Instant::now()),));
        }
    }
);

fn attach(view: &WKWebView, grant: Grant) -> Result<(), &'static str> {
    static KEY: u8 = 0;
    let mtm = MainThreadMarker::new().ok_or("UI スレッドが必要です")?;
    // SAFETY: WKWebView's UIDelegate property is weak. Retain the wrapper on
    // this view only, with a unique key. It retains Wry's original delegate
    // and no reference back to the view.
    unsafe {
        let original = view
            .UIDelegate()
            .ok_or("WebView のデリゲートがありません")?;
        let wrapper = mtm
            .alloc::<Th2MediaDelegate>()
            .set_ivars(DelegateState { original, grant });
        let wrapper: Retained<Th2MediaDelegate> = msg_send![super(wrapper), init];
        let proxy = ProtocolObject::from_ref(&*wrapper);
        ffi::objc_setAssociatedObject(
            ptr::from_ref(view).cast_mut().cast(),
            ptr::addr_of!(KEY).cast(),
            Retained::as_ptr(&wrapper).cast_mut().cast(),
            ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        view.setUIDelegate(Some(proxy));
        if !view
            .UIDelegate()
            .is_some_and(|delegate| ptr::eq(&*delegate, proxy))
        {
            return Err("マイクのアクセス制御を設定できません");
        }
    }
    Ok(())
}

pub fn install(
    window: &tauri::WebviewWindow,
    grant: Grant,
) -> Result<(), Box<dyn std::error::Error>> {
    if window.label() != "main" || MainThreadMarker::new().is_none() {
        return Err("メインウィンドウが必要です".into());
    }
    let (tx, rx) = mpsc::sync_channel(1);
    window.with_webview(move |platform| {
        // SAFETY: Tauri exposes a borrowed WKWebView for this callback on macOS.
        let view = unsafe { platform.inner().cast::<WKWebView>().as_ref() };
        let _ = tx.send(
            view.ok_or("WebView がありません")
                .and_then(|view| attach(view, grant)),
        );
    })?;
    // Wry runs with_webview inline on the main thread. Fail closed if this
    // changes, rather than entering the event loop with an unguarded view.
    rx.try_recv()??;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delegate_handles_capture_directly_and_forwards_ui_selectors() {
        let class = Th2MediaDelegate::class();
        assert!(class.responds_to(objc2::sel!(
            webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:
        )));
        assert!(class.responds_to(objc2::sel!(forwardingTargetForSelector:)));
        assert!(!class.responds_to(objc2::sel!(
            webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:
        )));
        assert!(!class.responds_to(objc2::sel!(
            webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:
        )));
    }

    #[test]
    fn native_url_must_be_the_local_entry_point() {
        use objc2_foundation::NSString;
        let url = |value| NSURL::URLWithString(&NSString::from_str(value));
        assert!(local_url(url("tauri://localhost/index.html")));
        assert!(local_url(url("tauri://localhost/")));
        assert!(!local_url(None));
        for external in [
            "tauri://localhost.evil/",
            "tauri://localhost/?remote",
            "https://localhost/",
            "file:///index.html",
        ] {
            assert!(!local_url(url(external)));
        }
    }

    #[test]
    fn only_trusted_microphone_consumes_a_fresh_grant_once() {
        let now = Instant::now();
        let grant: Grant = Default::default();
        let mic = WKMediaCaptureType::Microphone;
        let deny = WKPermissionDecision::Deny;
        assert_eq!(decision(&grant, mic, true, now), deny);
        *grant.lock().unwrap() = Some(now);
        assert_eq!(decision(&grant, mic, false, now), deny);
        for capture in [
            WKMediaCaptureType::Camera,
            WKMediaCaptureType::CameraAndMicrophone,
            WKMediaCaptureType(99),
        ] {
            assert_eq!(decision(&grant, capture, true, now), deny);
        }
        let before = now + Duration::from_millis(4999);
        assert_eq!(
            decision(&grant, mic, true, before),
            WKPermissionDecision::Grant
        );
        assert_eq!(decision(&grant, mic, true, before), deny);
        *grant.lock().unwrap() = Some(now);
        assert_eq!(
            decision(&grant, mic, true, now + Duration::from_secs(5)),
            deny
        );
        assert!(grant.lock().unwrap().is_none());
    }
}

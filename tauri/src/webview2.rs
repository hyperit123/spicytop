//! What Tauri has no function for, done with WebView2 itself. Loading uBlock Origin Lite, saving memory and coming back after a crash
//! are adapted from Rustify (MIT, see THIRD-PARTY.md).
use std::path::Path;
use tauri::{webview::PlatformWebview, Webview};
use webview2_com::{
    take_pwstr, BrowserExtensionEnableCompletedHandler, CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler, ProcessFailedEventHandler,
    ProfileAddBrowserExtensionCompletedHandler,
};
use windows::core::{w, Interface, Result, HSTRING, PWSTR};

/// Runs f with the browser, on the main thread
fn with(view: &Webview, what: &'static str, f: impl FnOnce(ICoreWebView2) -> Result<()> + Send + 'static) {
    let _ = view.with_webview(move |w: PlatformWebview| {
        if let Err(e) = unsafe { w.controller().CoreWebView2() }.and_then(f) {
            eprintln!("[spicytop] {what}: {e}");
        }
    });
}

/// Loads the extension and switches it on or off. `done` hears whether that worked.
pub fn blocker(view: &Webview, dir: &Path, on: bool, done: impl Fn(bool) + Clone + Send + 'static) {
    let dir = HSTRING::from(dir.as_os_str());
    let failed = done.clone();
    let _ = view.with_webview(move |w| {
        let load = || unsafe {
            let profile: ICoreWebView2Profile7 = w.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast()?;
            let loaded = ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |result, extension: Option<ICoreWebView2BrowserExtension>| {
                let Some(extension) = extension.filter(|_| result.is_ok()) else {
                    eprintln!("[spicytop] uBlock Origin Lite: {result:?}");
                    done(false);
                    return Ok(());
                };
                extension.Enable(on, &BrowserExtensionEnableCompletedHandler::create(Box::new(move |result| {
                    done(result.is_ok());
                    Ok(())
                })))
            }));
            profile.AddBrowserExtension(&dir, &loaded)
        };
        if let Err(e) = load() {
            eprintln!("[spicytop] uBlock Origin Lite: {e}");
            failed(false);
        }
    });
}

/// Extensions load code from other hosts, which Spotify's Content-Security-Policy forbids. From the next page load.
pub fn bypass_csp(view: &Webview, on: bool) {
    with(view, "security policy", move |core| unsafe {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|result, _| result));
        core.CallDevToolsProtocolMethod(w!("Page.setBypassCSP"), &HSTRING::from(format!("{{\"enabled\":{on}}}")), &done)
    });
}

/// While the window is minimised and nothing plays, WebView2 can give most of its memory back
pub fn save_memory(view: &Webview, on: bool) {
    with(view, "memory", move |core| unsafe {
        core.cast::<ICoreWebView2_19>()?.SetMemoryUsageTargetLevel(if on { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL })
    });
}

/// `offline` runs when a page can't be loaded
pub fn watch(view: &Webview, offline: impl Fn() + Send + 'static) {
    with(view, "events", move |core| unsafe {
        let mut token = 0;
        let loaded = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let (mut ok, mut why, mut url) = (Default::default(), Default::default(), PWSTR::null());
            args.IsSuccess(&mut ok)?;
            args.WebErrorStatus(&mut why)?;
            core.Source(&mut url)?;
            let gone = matches!(
                why, // and not an error page from the site itself, or replaced by another navigation
                COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED
                    | COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
                    | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE
                    | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED
                    | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
                    | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET
                    | COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT
            );
            if !ok.as_bool() && gone && take_pwstr(url).starts_with("https:") {
                offline();
            }
            Ok(())
        }));
        core.add_NavigationCompleted(&loaded, &mut token)?;
        let crashed = ProcessFailedEventHandler::create(Box::new(|core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let mut kind = Default::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED { core.Reload() } else { Ok(()) }
        }));
        core.add_ProcessFailed(&crashed, &mut token)
    });
}

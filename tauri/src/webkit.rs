//! What Tauri has no function for on macOS. Ads and trackers: uBlock Origin Lite's lists in the filtering that WebKit has built in
//! (scripts/webkit-rules.js converts them). And placing one view over another.
use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_app_kit::NSView;
use objc2_foundation::{NSArray, NSError, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKUserContentController};
use std::{fs, path::Path};
use tauri::Webview;

/// Puts a view over a part of the page, given in the page's real pixels. The page's view also lies under the title bar, and macOS moves
/// its content down by that much. Tauri's set_bounds doesn't know, so it ends up too high.
pub fn place(over: &Webview, view: &Webview, rect: [u32; 4]) {
    let view = view.clone();
    let _ = over.with_webview(move |page| {
        let page = page.inner() as usize; // both live as long as the window
        let _ = view.with_webview(move |w| unsafe {
            let (page, view) = (&*(page as *const NSView), &*(w.inner() as *const NSView));
            let (Some(window), Some(parent)) = (page.window(), view.superview()) else { return };
            let [x, y, w, h] = rect.map(|v| v as f64 / window.backingScaleFactor());
            let (under, free) = (page.convertRect_toView(page.bounds(), None), window.contentLayoutRect()); // both from the window's bottom left
            let top = (under.origin.y + under.size.height).min(free.origin.y + free.size.height);
            view.setFrame(parent.convertRect_fromView(NSRect::new(NSPoint::new(under.origin.x + x, top - y - h), NSSize::new(w, h)), None));
        });
    });
}
/// Where a view really is in its window, title bar included, and the window's height: [x, y, width, height, window height]
#[cfg(feature = "smoke")]
pub fn placed(view: &Webview, tell: impl FnOnce([f64; 5]) + Send + 'static) {
    let _ = view.with_webview(move |w| unsafe {
        let view = &*(w.inner() as *const NSView);
        let r = view.convertRect_toView(view.bounds(), None);
        let height = view.window().map_or(0.0, |w| w.frame().size.height);
        tell([r.origin.x, height - r.origin.y - r.size.height, r.size.width, r.size.height, height]);
    });
}

/// Switches the lists on or off, from the next request. `done` hears whether that worked.
pub fn blocker(view: &Webview, dir: &Path, on: bool, done: impl Fn(bool) + Clone + Send + 'static) {
    let file = dir.join("rules.json");
    let _ = view.with_webview(move |w| unsafe {
        let (Some(main), Some(page)) = (MainThreadMarker::new(), Retained::retain(w.controller().cast::<WKUserContentController>())) else { return done(false) };
        page.removeAllContentRuleLists();
        if !on {
            return done(true);
        }
        let Some(store) = WKContentRuleListStore::defaultStore(main) else { return done(false) };
        // Reading the lists in takes WebKit a few seconds. It keeps the result under this name, for the next starts.
        let size = fs::metadata(&file).map_or(0, |m| m.len());
        let name = NSString::from_str(&format!("ublock-{}-{size}", env!("CARGO_PKG_VERSION")));
        let found = {
            let (store, name) = (store.clone(), name.clone());
            RcBlock::new(move |list: *mut WKContentRuleList, _: *mut NSError| {
                if let Some(list) = list.as_ref() {
                    page.addContentRuleList(list);
                    return done(true);
                }
                forget_others(&store, &name);
                let (page, done) = (page.clone(), done.clone());
                let made = RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
                    if let Some(list) = list.as_ref() {
                        page.addContentRuleList(list);
                    } else if let Some(e) = error.as_ref() {
                        eprintln!("[spicytop] blocker: {}", e.localizedDescription());
                    }
                    done(!list.is_null());
                });
                let rules = NSString::from_str(&fs::read_to_string(&file).unwrap_or_default());
                store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(Some(&name), Some(&rules), Some(&made));
            })
        };
        store.lookUpContentRuleListForIdentifier_completionHandler(Some(&name), Some(&found));
    });
}

/// The results of older lists
unsafe fn forget_others(store: &Retained<WKContentRuleListStore>, keep: &NSString) {
    let (from, keep) = (store.clone(), keep.to_string());
    store.getAvailableContentRuleListIdentifiers(Some(&RcBlock::new(move |names: *mut NSArray<NSString>| {
        for name in names.as_ref().into_iter().flat_map(|n| n.iter()).filter(|n| n.to_string() != keep) {
            from.removeContentRuleListForIdentifier_completionHandler(Some(&name), Some(&RcBlock::new(|_: *mut NSError| {})));
        }
    })));
}

/// (temporary: which of these does this macOS have?)
pub fn clear_memory(view: &Webview) {
    use objc2::{msg_send, runtime::{AnyObject, Bool}, sel};
    let _ = view.with_webview(|w| unsafe {
        let page = &*(w.inner() as *const AnyObject);
        let config: Retained<AnyObject> = msg_send![page, configuration];
        let pool: Retained<AnyObject> = msg_send![&config, processPool];
        let own: Bool = msg_send![&pool, respondsToSelector: sel!(_sendMemoryPressureEventToWebProcessesForTesting:)];
        let collect: Bool = msg_send![&pool, respondsToSelector: sel!(_garbageCollectJavaScriptObjectsForTesting)];
        println!("[memory] pressure {} collect {}", own.as_bool(), collect.as_bool());
        if own.as_bool() {
            let _: () = msg_send![&pool, _sendMemoryPressureEventToWebProcessesForTesting: Bool::YES];
        } else if collect.as_bool() {
            let _: () = msg_send![&pool, _garbageCollectJavaScriptObjectsForTesting];
        }
    });
}

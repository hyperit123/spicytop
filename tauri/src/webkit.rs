//! What Tauri has no function for on macOS. Ads and trackers: uBlock Origin Lite's lists in the filtering that WebKit has built in
//! (scripts/webkit-rules.js converts them). And placing one view over another.
use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_app_kit::NSView;
use objc2_foundation::{NSArray, NSError, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKUserContentController};
use std::{fs, path::Path};
use tauri::Webview;

/// Puts a view over a part of the page, given in the page's real pixels. Tauri's set_bounds counts the title bar as part of the page,
/// so the view ends up too high.
pub fn place(over: &Webview, view: &Webview, rect: [u32; 4]) {
    let view = view.clone();
    let _ = over.with_webview(move |page| {
        let page = page.inner() as usize; // both live as long as the window
        let _ = view.with_webview(move |w| unsafe {
            let (page, view) = (&*(page as *const NSView), &*(w.inner() as *const NSView));
            let (Some(window), Some(parent)) = (page.window(), view.superview()) else { return };
            let [x, y, w, h] = rect.map(|v| v as f64 / window.backingScaleFactor());
            view.setFrame(parent.convertRect_fromView(NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)), Some(page)));
        });
    });
}
/// Where a view really is on the page: [x, y, width, height]
#[cfg(feature = "smoke")]
pub fn placed(over: &Webview, view: &Webview, tell: impl FnOnce([f64; 4]) + Send + 'static) {
    let view = view.clone();
    let _ = over.with_webview(move |page| {
        let page = page.inner() as usize;
        let _ = view.with_webview(move |w| unsafe {
            let (page, view) = (&*(page as *const NSView), &*(w.inner() as *const NSView));
            let r = view.convertRect_toView(view.bounds(), Some(page));
            tell([r.origin.x, r.origin.y, r.size.width, r.size.height]);
        });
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

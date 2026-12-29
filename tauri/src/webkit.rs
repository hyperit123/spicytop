//! Ads and trackers on macOS: uBlock Origin Lite's lists in the filtering that WebKit has built in (scripts/webkit-rules.js converts them).
use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_foundation::{NSArray, NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKUserContentController};
use std::{fs, path::Path};
use tauri::Webview;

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

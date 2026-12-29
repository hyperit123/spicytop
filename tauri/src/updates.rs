//! Is there a newer version? This app can't replace itself yet (updater.js does that in the Electron app), so it only points to the download.
use crate::net::{self, Opts, Res};
use serde_json::{json, Value};
use std::{sync::Mutex, thread};
use tauri::{AppHandle, Manager};

const API: &str = "https://api.github.com/repos/hyperit123/spicytop/releases?per_page=20";
const PAGE: &str = "https://github.com/hyperit123/spicytop/releases";

#[derive(Default, Clone)]
struct State {
    status: String,
    error: String,
    latest: Option<(String, String)>, // version, page
}
#[derive(Default)]
pub struct Updates(Mutex<State>);

/// Tags look like v0.0.2-beta while the app itself is 0.0.2, so only the numbers count
fn numbers(tag: &str) -> Option<[u64; 3]> {
    let mut parts = tag.trim_start_matches('v').splitn(3, '.');
    let mut next = || {
        let p = parts.next()?;
        p[..p.find(|c: char| !c.is_ascii_digit()).unwrap_or(p.len())].parse().ok()
    };
    Some([next()?, next()?, next()?])
}

fn find(version: &str) -> Res<Option<(String, String)>> {
    let releases: Value = serde_json::from_str(&net::text(API, Opts { github: true, ..Default::default() })?)?;
    let newest = releases.as_array().into_iter().flatten().filter(|r| r["draft"] != true).filter_map(|r| Some((numbers(r["tag_name"].as_str()?)?, r["html_url"].as_str()?))).max_by_key(|r| r.0);
    Ok(newest.filter(|r| Some(r.0) > numbers(version)).map(|([a, b, c], page)| (format!("{a}.{b}.{c}"), page.to_string())))
}

impl Updates {
    /// The same fields as updater.js, for the store
    pub fn view(&self, app: &AppHandle) -> Value {
        let s = self.0.lock().unwrap().clone();
        json!({
            "status": if s.status.is_empty() { "idle" } else { &s.status }, "asked": true, "progress": 0, "error": s.error,
            "version": app.package_info().version.to_string(), "latest": s.latest.map(|l| l.0), "kind": "other", "automatic": false
        })
    }
    /// The number for the dot on the store button
    pub fn dot(&self) -> Option<String> {
        self.0.lock().unwrap().latest.clone().map(|l| l.0)
    }
    pub fn page(&self) -> String {
        self.0.lock().unwrap().latest.clone().map_or(PAGE.into(), |l| l.1)
    }
    fn set(&self, app: &AppHandle, s: State) {
        *self.0.lock().unwrap() = s;
        crate::emit(app, "store", "app:update", self.view(app));
        crate::emit(app, "main", "update:dot", self.dot());
    }
}

pub fn check(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let updates = &app.state::<crate::App>().updates;
        updates.set(&app, State { status: "checking".into(), ..Default::default() });
        updates.set(&app, match find(&app.package_info().version.to_string()) {
            Ok(Some(latest)) => State { status: "available".into(), latest: Some(latest), ..Default::default() },
            Ok(None) => State { status: "up_to_date".into(), ..Default::default() },
            Err(e) => State { status: "error".into(), error: e.to_string(), ..Default::default() },
        });
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn numbers() {
        assert_eq!(super::numbers("v0.0.12-beta"), Some([0, 0, 12]));
        assert!(super::numbers("v0.1.0") > super::numbers("0.0.9"));
        assert_eq!(super::numbers("nightly"), None);
    }
}

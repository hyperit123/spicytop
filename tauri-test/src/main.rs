// Does Spotify play in the browser engine that the system already has (WebView2 on Windows, WKWebView on macOS)?
// Opens the web player with a small panel (page.js) that answers that.
//   --check <file>   no login needed: tests what it can by itself, writes the results to <file> and quits
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::{
    fs,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{WebviewUrl, WebviewWindowBuilder};

const SPOTIFY: &str = "https://open.spotify.com/";
// castlabs' test page: plays DRM content and shows what Widevine's licence server thinks of this app (as in scripts/smoke.js)
const VMP_LAB: &str = "https://castlabs.github.io/wv-vmp-lab/";
// page.js can't call into the app (Spotify's page gets no access to it), so in --check it reports through the page title
const REPORT: &str = "spicytop-check:";

// WKWebView leaves the "Version/… Safari/…" part out of its user agent, and Spotify goes by that to recognise Safari
#[cfg(target_os = "macos")]
const SAFARI: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

fn finish(file: &str, results: &[Value], complete: bool) -> ! {
    let text = serde_json::to_string_pretty(&json!({ "complete": complete, "results": results })).unwrap();
    println!("{text}");
    let written = fs::write(file, text).is_ok();
    std::process::exit(if complete && written { 0 } else { 1 })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let check = args.iter().position(|a| a == "--check").map(|i| args.get(i + 1).cloned().unwrap_or("check.json".into()));
    let script = format!("{{\nconst CHECK = {}\n{}\n}}", check.is_some(), include_str!("page.js"));

    tauri::Builder::default()
        .setup(move |app| {
            let results = Arc::new(Mutex::new(Vec::<Value>::new()));
            if let Some(file) = check.clone() {
                let results = results.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(180));
                    finish(&file, &results.lock().unwrap(), false)
                });
            }

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(SPOTIFY.parse()?))
                .title("spicytop Tauri test")
                .inner_size(1200.0, 800.0)
                .initialization_script(script)
                .on_document_title_changed(move |window, title| {
                    let Some(file) = &check else { return };
                    let Some(report) = title.strip_prefix(REPORT).and_then(|t| serde_json::from_str::<Value>(t).ok()) else { return };
                    let mut results = results.lock().unwrap();
                    if results.iter().any(|r| r["step"] == report["step"]) { return }
                    let lab = report["step"] == "spotify" && report["drm"]["Widevine"] == "ok";
                    results.push(report);
                    if !lab { finish(file, &results, true) }
                    let _ = window.navigate(VMP_LAB.parse().unwrap());
                });
            #[cfg(target_os = "macos")]
            let window = window.user_agent(SAFARI);
            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not start");
}

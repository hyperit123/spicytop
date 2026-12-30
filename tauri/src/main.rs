//! spicytop as a Rust app: Spotify's web player in the browser engine that Windows and macOS already have, instead of a Chromium of its own.
//! Not for Linux, whose system engine has no DRM. It only builds there for development.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod lyrics;
mod net;
mod page;
mod store;
mod updates;
#[cfg(target_os = "macos")]
mod webkit;
#[cfg(windows)]
mod webview2;

use net::Res;
use regex::Regex;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        LazyLock, Mutex,
    },
    thread,
    time::Duration,
};
use store::Store;
use tauri::{
    menu::{ContextMenu, Menu, MenuItemBuilder, SubmenuBuilder},
    webview::{Color, NewWindowResponse, PageLoadEvent, PermissionResponse},
    AppHandle, Manager, State, Url, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_window_state::StateFlags;

const SPOTIFY: &str = "https://open.spotify.com/";
const DARK: Color = Color(0x12, 0x12, 0x12, 0xff);
/// What logging in can lead through (from Rustify, MIT). Google also uses its country domains (accounts.google.de).
const LOGIN_HOSTS: [&str; 8] =
    ["challenges.cloudflare.com", "www.google.com", "accounts.youtube.com", "appleid.apple.com", "www.facebook.com", "m.facebook.com", "web.facebook.com", "graph.facebook.com"];
/// 0.0.1 put this in every new themes folder, and its dark green won over any store theme. Skip it unless it was edited.
const OLD_EXAMPLE: &str = "/* Test theme: green scrollbar + tinted background. Edit, then Ctrl+R. */
::-webkit-scrollbar-thumb { background: #1db954 !important; }
:root { --background-base: #0b1a12 !important; }
.encore-dark-theme { --background-base: #0b1a12 !important; }";
/// WKWebView leaves the "Version/… Safari/…" part out of its user agent, and Spotify goes by that to recognise Safari
#[cfg(target_os = "macos")]
const SAFARI: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

struct App {
    user_data: PathBuf, // the Electron app's folder, so themes, snippets and extensions are the same in both
    store: Store,
    updates: updates::Updates,
    colour: Mutex<Color>,
    licence: Mutex<String>,
    blocker: Mutex<bool>,
    store_shown: Mutex<bool>,
    store_placed: AtomicBool,
    on_player: AtomicBool, // is the web player open, or the login page?
    offline: AtomicBool, // status.html is open
    playing: AtomicBool,
    login_retried: AtomicBool,
    warned: AtomicBool,
}

fn has_arg(name: &str) -> bool {
    std::env::args().any(|a| a == name)
}
fn main_view(app: &AppHandle) -> Option<Webview> {
    app.get_webview("main")
}
/// Sends an event to a page: ipcRenderer.on() there
fn emit(app: &AppHandle, view: &str, name: &str, data: impl Into<Value>) {
    if let Some(v) = app.get_webview(view) {
        let _ = v.eval(format!("window.__spicytop?.({}, {})", json!(name), data.into()));
    }
}
/// Name shown in Spotify Connect: "spicytop (<this computer's name>)"
fn device_name() -> String {
    let mac = if cfg!(target_os = "macos") { Command::new("scutil").args(["--get", "ComputerName"]).output().ok() } else { None };
    let name = mac.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|n| !n.is_empty());
    let name = name.unwrap_or_else(|| gethostname::gethostname().to_string_lossy().trim_end_matches(".local").to_string());
    if name.is_empty() { "spicytop".into() } else { format!("spicytop ({name})") }
}

// ---------- pages ----------
/// Opens a page of the web player. Logged out, that's a preview of itself: open the login page instead, like the desktop app does.
fn open_spotify(app: &AppHandle, url: &str) {
    let (app, url) = (app.clone(), url.to_string());
    thread::spawn(move || {
        let Some(view) = main_view(&app) else { return };
        let logged_in = has_arg("--no-login") || has_login(&view);
        go(&app, &if logged_in { url } else { login_page(&url) });
    });
}
fn has_login(view: &Webview) -> bool {
    view.cookies_for_url(SPOTIFY.parse().unwrap()).map_or(true, |all| all.iter().any(|c| c.name() == "sp_dc"))
}
fn login_page(next: &str) -> String {
    Url::parse_with_params("https://accounts.spotify.com/login", [("continue", next)]).unwrap().into()
}
fn go(app: &AppHandle, url: &str) {
    let state = app.state::<App>();
    state.offline.store(false, SeqCst);
    if let (Some(view), Ok(url)) = (main_view(app), url.parse()) {
        let _ = view.navigate(url);
    }
    // Windows tells when a page can't be loaded (webview2::watch), other systems just stay where they are
    if !cfg!(windows) {
        thread::sleep(Duration::from_secs(10));
        // Asked from the page: the system's own "can't open this page" goes by the address that failed
        let (tell, told) = std::sync::mpsc::channel();
        if let Some(view) = main_view(app) {
            let _ = view.eval_with_callback("location.protocol", move |p| {
                let _ = tell.send(p.contains("https:"));
            });
        }
        let there = told.recv_timeout(Duration::from_secs(5)).unwrap_or(false);
        if !there && !net::reachable(SPOTIFY) {
            show_offline(app);
        }
    }
}
fn show_offline(app: &AppHandle) {
    app.state::<App>().offline.store(true, SeqCst);
    let page = if cfg!(windows) { "http://tauri.localhost/status.html#offline" } else { "tauri://localhost/status.html#offline" };
    if let Some(view) = main_view(app) {
        let _ = view.navigate(page.parse().unwrap());
    }
}
/// May a new window open inside the app? Only for Spotify itself, or while logging in.
fn stays(url: &Url, on_player: bool) -> bool {
    let h = url.host_str().unwrap_or("");
    let google = h.strip_prefix("accounts.google.").is_some_and(|tld| (2..=6).contains(&tld.len()) && tld.split('.').all(|p| p.len() < 4));
    url.scheme() == "https" && (h == "spotify.com" || h.ends_with(".spotify.com") || (!on_player && (google || LOGIN_HOSTS.contains(&h))))
}
fn open_outside(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://") {
        let _ = tauri_plugin_opener::open_url(url, None::<&str>);
    }
}

/// "spicytop", or "spicytop — Song • Artist" while something plays, instead of Spotify's page title
fn window_title(page: &str) -> String {
    static END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s*[|–-]\s*Spotify\b.*$").unwrap()); // "Flow | Spotify Playlist" -> "Flow"
    static OURS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(spotify|spicytop)\b").unwrap());
    let t = END.replace(page, "");
    let t = t.trim();
    if t.is_empty() || OURS.is_match(t) { "spicytop".into() } else { format!("spicytop — {t}") }
}

// ---------- themes folder ----------
fn themes_dir(app: &App) -> PathBuf {
    app.user_data.join("themes")
}
fn load_themes(app: &App) -> Res<Vec<String>> {
    let dir = themes_dir(app);
    if !dir.exists() {
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("example.css"), include_str!("../../themes/example.css"))?;
    }
    let mut files: Vec<PathBuf> = fs::read_dir(dir)?.filter_map(|f| Some(f.ok()?.path())).filter(|p| p.extension().is_some_and(|e| e == "css")).collect();
    files.sort();
    let css = files.iter().filter_map(|f| Some(String::from_utf8_lossy(&fs::read(f).ok()?).trim_start_matches('\u{feff}').to_string()));
    Ok(css.filter(|c| c.replace('\r', "").trim() != OLD_EXAMPLE).collect())
}

// ---------- ads and trackers: uBlock Origin Lite itself, as an extension in WebView2, and its lists in WebKit's own filtering ----------
/// Does what the setting says. Waits for that, so never call it on the main thread.
#[cfg(target_os = "macos")]
fn apply_blocker(app: &AppHandle) -> Res<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one_at_a_time = ONE.lock().unwrap();
    let (Some(dir), Some(view)) = (blocker_dir(app), main_view(app)) else { return Ok(()) };
    let (done, wait) = std::sync::mpsc::channel();
    webkit::blocker(&view, &dir, *app.state::<App>().blocker.lock().unwrap(), move |ok| done.send(ok).unwrap_or(()));
    if wait.recv_timeout(Duration::from_secs(20))? { Ok(()) } else { Err("the ad and tracker blocker didn't start".into()) }
}
/// The extension stays loaded, and gets told to filter or not by a page of its own: see webview2::load_blocker
#[cfg(windows)]
fn apply_blocker(app: &AppHandle) -> Res<()> {
    static ID: Mutex<Option<String>> = Mutex::new(None); // also lets only one run at a time
    let (state, mut id) = (app.state::<App>(), ID.lock().unwrap());
    let (Some(dir), Some(view), Some(window)) = (blocker_dir(app), main_view(app), app.get_window("main")) else { return Ok(()) };
    if id.is_none() {
        let (done, wait) = std::sync::mpsc::channel();
        webview2::load_blocker(&view, &dir, move |result| done.send(result.map_err(|e| e.to_string())).unwrap_or(()));
        *id = Some(wait.recv_timeout(Duration::from_secs(20))??);
    }
    // After quick clicks, only the last one counts
    let (on, file) = (*state.blocker.lock().unwrap(), state.user_data.join("blocker.json"));
    let applied = json!({ "on": on, "applied": true }).to_string();
    if fs::read_to_string(&file).is_ok_and(|t| t == applied) {
        return Ok(());
    }
    let level = if on { 2 } else { 0 }; // "optimal", its default, or "no filtering"
    let (done, wait) = std::sync::mpsc::channel();
    let url = WebviewUrl::External(format!("chrome-extension://{}/web_accessible_resources/noop.html", id.as_deref().unwrap_or_default()).parse()?);
    // uBlock's rule for "no filtering" only counts for pages opened after it. The extra rule lets everything through at once, until the app closes.
    let extra = if on { json!([]) } else { json!([{ "id": 1000000000, "priority": 1000000000, "action": { "type": "allow" }, "condition": {} }]) };
    let ask = format!(
        "addEventListener('load', async () => {{
            try {{
                const level = await chrome.runtime.sendMessage({{ what: 'setDefaultFilteringMode', level: {level} }})
                await chrome.declarativeNetRequest.updateSessionRules({{ removeRuleIds: [1000000000], addRules: {extra} }})
                document.title = 'level ' + level
            }} catch (e) {{ document.title = 'level: ' + e }}
        }})"
    );
    let page = tauri::webview::WebviewBuilder::new("ublock", url).initialization_script(ask).browser_extensions_enabled(true).on_document_title_changed(move |_, title| {
        if title.starts_with("level") {
            let _ = done.send(title);
        }
    });
    let page = window.add_child(page, tauri::PhysicalPosition::new(-9, -9), tauri::PhysicalSize::new(1u32, 1u32))?;
    let answer = page.hide().map_err(|e| e.to_string()).and_then(|_| wait.recv_timeout(Duration::from_secs(15)).map_err(|e| e.to_string()));
    page.close()?;
    let answer = answer?;
    if answer != format!("level {level}") {
        return Err(format!("uBlock Origin Lite: {answer}").into());
    }
    fs::create_dir_all(&state.user_data)?;
    Ok(fs::write(file, applied)?)
}
#[cfg(target_os = "linux")]
fn apply_blocker(_: &AppHandle) -> Res<()> {
    Ok(())
}
fn blocker_dir(app: &AppHandle) -> Option<PathBuf> {
    let (dir, file) = if cfg!(windows) { ("ublock", "manifest.json") } else { ("webkit", "rules.json") };
    let dir = app.path().resource_dir().ok()?.join(dir);
    dir.join(file).exists().then_some(dir)
}
fn blocker_view(app: &AppHandle) -> Value {
    let there = blocker_dir(app).is_some();
    json!({ "on": there && *app.state::<App>().blocker.lock().unwrap(), "available": there })
}
fn set_blocker(app: &AppHandle, on: bool) -> Res<Value> {
    let state = app.state::<App>();
    *state.blocker.lock().unwrap() = on;
    fs::create_dir_all(&state.user_data)?;
    fs::write(state.user_data.join("blocker.json"), json!({ "on": on }).to_string())?;
    apply_blocker(app)?;
    Ok(blocker_view(app))
}

// ---------- the store, over Spotify's centre area ----------
fn store_view(app: &AppHandle) -> Res<Webview> {
    if let Some(v) = app.get_webview("store") {
        return Ok(v);
    }
    let url = WebviewUrl::App("index.html".into());
    let stays = |url: &Url| matches!(url.scheme(), "tauri") || url.host_str() == Some("tauri.localhost");
    let colour = *app.state::<App>().colour.lock().unwrap();
    #[cfg(not(target_os = "linux"))]
    {
        let window = app.get_window("main").ok_or("no window")?;
        // both views share one browser, so they need the same settings for it
        let view = tauri::webview::WebviewBuilder::new("store", url).initialization_script(page::store()).browser_extensions_enabled(true).background_color(colour).on_navigation(stays);
        let view = window.add_child(view, tauri::PhysicalPosition::new(0, 0), tauri::PhysicalSize::new(1u32, 1u32))?;
        view.hide()?;
        Ok(view)
    }
    #[cfg(target_os = "linux")] // GTK can't lay one view over another
    Ok(WebviewWindowBuilder::new(app, "store", url).initialization_script(page::store()).background_color(colour).on_navigation(stays).visible(false).build()?.as_ref().clone())
}
fn open_store(app: &AppHandle) -> Res<()> {
    let state = app.state::<App>();
    let view = store_view(app)?;
    state.store_placed.store(false, SeqCst);
    *state.store_shown.lock().unwrap() = true;
    if state.on_player.load(SeqCst) {
        emit(app, "main", "store:shown", true); // the page answers with store:rect
    } else {
        let size = view.window().inner_size()?;
        place_store(app, [0, 0, size.width, size.height])?;
    }
    Ok(())
}
fn place_store(app: &AppHandle, [x, y, w, h]: [u32; 4]) -> Res<()> {
    let state = app.state::<App>();
    let Some(view) = app.get_webview("store").filter(|_| *state.store_shown.lock().unwrap()) else { return Ok(()) };
    #[cfg(windows)]
    view.set_bounds(tauri::Rect { position: tauri::PhysicalPosition::new(x, y).into(), size: tauri::PhysicalSize::new(w, h).into() })?;
    #[cfg(target_os = "macos")]
    webkit::place(&main_view(app).ok_or("no window")?, &view, [x, y, w, h]);
    #[cfg(target_os = "linux")]
    let _ = [x, y, w, h];
    if !state.store_placed.swap(true, SeqCst) {
        if cfg!(target_os = "linux") { view.window().show()? } else { view.show()? }
        view.set_focus()?;
    }
    Ok(())
}
fn close_store(app: &AppHandle) -> Res<()> {
    if !std::mem::replace(&mut *app.state::<App>().store_shown.lock().unwrap(), false) {
        return Ok(());
    }
    emit(app, "main", "store:shown", false);
    if let Some(view) = app.get_webview("store") {
        if cfg!(target_os = "linux") { view.window().hide()? } else { view.hide()? }
    }
    if let Some(view) = main_view(app) {
        view.set_focus()?;
    }
    Ok(())
}
fn toggle_store(app: &AppHandle) -> Res<()> {
    let shown = *app.state::<App>().store_shown.lock().unwrap();
    if shown { close_store(app) } else { open_store(app) }
}

// ---------- what the pages ask for ----------
/// From Spotify's page (page/spotify.js, spotify-preload.js). Extensions run there too, so nothing here may touch the store or files.
#[tauri::command(async)]
fn page(app: AppHandle, state: State<App>, name: String, args: Vec<Value>) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).cloned().unwrap_or_default();
    let text = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or("").to_string();
    let answer: Res<Value> = (|| {
        match name.as_str() {
            "css" => {
                let mut css = state.store.css();
                css["files"] = json!(load_themes(&state).unwrap_or_default());
                css["lyrics"] = page::LYRICS_CSS.into();
                css["blocker"] = blocker_view(&app)["on"].clone();
                css["map"] = state.store.class_map();
                return Ok(css);
            }
            "look" => {
                let hex = u32::from_str_radix(text(0).trim_start_matches('#'), 16).unwrap_or(0x121212);
                let colour = Color((hex >> 16) as u8, (hex >> 8) as u8, hex as u8, 0xff);
                *state.colour.lock().unwrap() = colour;
                if let Some(v) = app.get_webview("store") {
                    v.set_background_color(Some(colour))?;
                }
                if let Some(w) = app.get_window("main").filter(|_| !cfg!(target_os = "macos")) {
                    w.set_theme(Some(if arg(1) == true { tauri::Theme::Light } else { tauri::Theme::Dark }))?;
                }
            }
            "ready" => {
                emit(&app, "main", "update:dot", state.updates.dot());
                if *state.store_shown.lock().unwrap() {
                    emit(&app, "main", "store:shown", true); // the page was reloaded under it
                }
            }
            "lyrics:get" => return Ok(lyrics::for_track(&arg(0))),
            "lyrics:toggle" => emit(&app, "main", "lyrics:toggle", Value::Null),
            "store:toggle" => toggle_store(&app)?,
            "store:closeFromPage" => close_store(&app)?,
            "store:rect" => {
                let n = |i: usize| arg(i).as_f64().unwrap_or(0.0) as u32;
                place_store(&app, [n(0), n(1), n(2), n(3)])?;
            }
            "menu" => show_menu(&app)?,
            "open" => open_outside(&text(0)),
            "login:needed" => {
                // The preview showed up after all. If there is a login, Spotify no longer accepts it, or it had a hiccup. The login page
                // sorts out both, but may send us straight back: try that once, not in a loop.
                let again = main_view(&app).is_some_and(|v| has_login(&v)) && state.login_retried.swap(true, SeqCst);
                if !again && !has_arg("--no-login") {
                    let app = app.clone();
                    thread::spawn(move || go(&app, &login_page(SPOTIFY)));
                }
            }
            "licence" => {
                *state.licence.lock().unwrap() = format!("HTTP {}", arg(0));
                if arg(0) == 403 && !state.warned.swap(true, SeqCst) {
                    app.dialog().message("Spotify refused the playback licence (403), so songs won't play here.").title("spicytop").show(|_| {});
                }
            }
            // WebKit can block an audio ad but not put silence in its place, so the page does that
            "audio-ads" => {
                let dir = blocker_dir(&app).filter(|_| !cfg!(windows) && *state.blocker.lock().unwrap());
                return Ok(dir.and_then(|d| fs::read(d.join("audio-ads.json")).ok()).and_then(|f| serde_json::from_slice(&f).ok()).unwrap_or_default());
            }
            "ext:active" => {
                let ids: Vec<String> = state.store.active_extensions().into_iter().map(|e| e.0).collect();
                let theme = &state.store.state()["theme"];
                return Ok(json!({ "ids": ids, "theme": { "name": theme["name"], "scheme": theme["scheme"] } }));
            }
            "ext:boot" => {
                let view = main_view(&app).ok_or("no window")?;
                for code in page::SPICETIFY {
                    view.eval(format!("{code}\n;void 0"))?;
                }
            }
            "ext:run" => {
                let (_, name, code) = state.store.active_extensions().into_iter().find(|e| e.0 == text(0)).ok_or("Extension not found")?;
                main_view(&app).ok_or("no window")?.eval(store::runner(&name, &code))?;
            }
            "ext:fetch" => {
                if !state.store.has_extensions() {
                    return Err("No extension is on".into());
                }
                return net::for_extension(&arg(0));
            }
            _ => return Err(format!("Unknown request: {name}").into()),
        }
        Ok(Value::Null)
    })();
    answer.map_err(|e| e.to_string())
}

/// From the store (preload.js): the same requests that store-view.js answers in the Electron app
#[tauri::command(async)]
fn store(app: AppHandle, state: State<App>, name: String, args: Vec<Value>) -> Value {
    let arg = |i: usize| args.get(i).cloned().unwrap_or_default();
    let text = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or("").to_string();
    let on = |i: usize| args.get(i) == Some(&json!(true));
    let (s, page) = (&state.store, arg(0).as_u64().unwrap_or(1));
    let nothing = Ok(Value::Null);
    // what Spotify's page must apply again afterwards: "css", "ext" (scripts) or "theme" (both)
    let (answer, changes) = match name.as_str() {
        "store:state" => (Ok(s.state()), ""),
        "store:themes" => (s.fetch_themes(page), ""),
        "store:snippets" => (s.fetch_snippets(), ""),
        "store:installTheme" => (s.install_theme(&text(0), &text(1)), "theme"),
        "store:removeTheme" => (s.remove_theme(), "theme"),
        "store:setThemeScripts" => (s.set_theme_scripts(on(0)), "ext"),
        "store:setScheme" => (s.set_scheme(&text(0)), "css"),
        "store:setSnippet" => (s.set_snippet(&text(0), on(1)), "css"),
        "store:saveCustom" => (s.save_custom(&arg(0)), "css"),
        "store:setCustom" => (s.set_custom(&text(0), on(1)), "css"),
        "store:deleteCustom" => (s.delete_custom(&text(0)), "css"),
        "store:extensions" => (s.fetch_extensions(page), ""),
        "store:installExtension" => (s.install_extension(&text(0)), "ext"),
        "store:removeExtension" => (s.remove_extension(&text(0)), "ext"),
        "store:setExtension" => (s.set_extension(&text(0), on(1)), "ext"),
        "store:openRepo" => (s.repo_url(&text(0)).map(|u| open_outside(&u).into()), ""),
        "store:close" => (close_store(&app).map(Value::from), ""),
        "store:toggle" => (toggle_store(&app).map(Value::from), ""),
        "lyrics:toggle" => {
            emit(&app, "main", "lyrics:toggle", Value::Null);
            (nothing, "")
        }
        "menu" => (show_menu(&app).map(Value::from), ""),
        "app:updateState" => (Ok(state.updates.view(&app)), ""),
        "app:checkUpdates" => {
            updates::check(&app);
            (nothing, "")
        }
        "app:installUpdate" => {
            updates::install(&app);
            (nothing, "")
        }
        "app:setAutoUpdate" => (updates::set_automatic(&app, on(0)), ""),
        "app:openReleases" => (Ok(open_outside(&state.updates.page()).into()), ""),
        "app:blocker" => (Ok(blocker_view(&app)), ""),
        "app:setBlocker" => (set_blocker(&app, on(0)), "css"),
        _ => (Err("Not allowed".into()), ""),
    };
    match answer {
        Ok(data) => {
            if matches!(changes, "css" | "theme") {
                emit(&app, "main", "css:changed", Value::Null);
            }
            if matches!(changes, "ext" | "theme") {
                allow_extensions(&app);
                emit(&app, "main", "ext:changed", Value::Null);
            }
            json!({ "ok": true, "data": data })
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

/// Spotify's security policy is only off while an extension is on. On macOS there's no way to switch it off.
fn allow_extensions(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(view) = main_view(app) {
        webview2::bypass_csp(&view, app.state::<App>().store.has_extensions());
    }
    #[cfg(not(windows))]
    let _ = app;
}

// ---------- menu ----------
fn spicytop_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Submenu<tauri::Wry>> {
    let item = |id: &str, label: &str, keys: &str| {
        let i = MenuItemBuilder::with_id(id, label);
        if keys.is_empty() { i.build(app) } else { i.accelerator(keys).build(app) }
    };
    let updates = &app.state::<App>().updates;
    let (text, on) = updates.label();
    let update = MenuItemBuilder::with_id("updates", text).enabled(on).build(app)?;
    updates.follow(update.clone());
    SubmenuBuilder::new(app, "spicytop")
        .items(&[&item("store", "Theme store", "CmdOrCtrl+Shift+S")?, &item("lyrics", "Synced lyrics", "CmdOrCtrl+Shift+L")?, &item("themes", "Open themes folder", "")?])
        .separator()
        .items(&[&item("reload", "Reload Spotify", "CmdOrCtrl+R")?, &item("test", "Test playback", "")?])
        .separator()
        .items(&[&update, &item("report", "Troubleshooting info…", "")?, &item("licences", "Licences", "")?])
        .separator()
        .item(&item("quit", "Quit", if cfg!(target_os = "macos") { "" } else { "Ctrl+Q" })?)
        .build()
}
/// Windows has no menu bar in this app: Alt opens the menu
fn show_menu(app: &AppHandle) -> Res<()> {
    let window = app.get_window("main").ok_or("no window")?;
    let menu = spicytop_menu(app)?;
    Ok(menu.popup_at(window, tauri::LogicalPosition::new(8.0, 8.0))?)
}
fn on_menu(app: &AppHandle, id: &str) {
    let (app, id) = (app.clone(), id.to_string());
    thread::spawn(move || {
        let state = app.state::<App>();
        let run = |js: &str| if let Some(v) = main_view(&app) { let _ = v.eval(js); };
        let _ = match id.as_str() {
            "store" => toggle_store(&app),
            "lyrics" => { emit(&app, "main", "lyrics:toggle", Value::Null); Ok(()) }
            "themes" => { let _ = load_themes(&state); tauri_plugin_opener::open_path(themes_dir(&state), None::<&str>).map_err(Into::into) }
            "reload" => { run("location.reload()"); Ok(()) }
            "test" => { run("sessionStorage.getItem('spicytop-test') ? sessionStorage.removeItem('spicytop-test') : sessionStorage.setItem('spicytop-test', '1'); location.reload()"); Ok(()) }
            "updates" if state.updates.ready() => { updates::install(&app); Ok(()) }
            "updates" => { updates::check(&app); open_store(&app) } // the store shows what comes out of it
            "report" => { app.dialog().message(report(&app)).title("Troubleshooting info").show(|_| {}); Ok(()) }
            "licences" => app.path().resource_dir().map_err(Into::into).and_then(|d| tauri_plugin_opener::open_path(d.join("licenses"), None::<&str>).map_err(Into::into)),
            "quit" => { app.exit(0); Ok(()) }
            _ => Ok(()),
        }
        .map_err(|e: Box<dyn std::error::Error + Send + Sync>| eprintln!("[spicytop] {id}: {e}"));
    });
}
fn report(app: &AppHandle) -> String {
    let state = app.state::<App>();
    let b = blocker_view(app);
    [
        format!("spicytop {}", app.package_info().version),
        format!("System: {} {}", std::env::consts::OS, std::env::consts::ARCH),
        format!("Browser engine: {}", tauri::webview_version().unwrap_or_else(|e| e.to_string())),
        format!("Last playback licence: {}", state.licence.lock().unwrap()),
        format!("Ad and tracker blocking: {}", if b["on"] == true { "on" } else if b["available"] == true { "off" } else { "not available" }),
    ]
    .join("\n")
}

/// Minimised with nothing playing for a while: give memory back. Showing it or playing takes it again.
fn check_memory(app: &AppHandle) {
    #[cfg(windows)]
    {
        let idle = |app: &AppHandle| !app.state::<App>().playing.load(SeqCst) && app.get_window("main").is_some_and(|w| w.is_minimized().unwrap_or(false));
        let app = app.clone();
        thread::spawn(move || {
            let Some(view) = main_view(&app) else { return };
            if !idle(&app) {
                return webview2::save_memory(&view, false);
            }
            thread::sleep(Duration::from_secs(25));
            if idle(&app) {
                webview2::save_memory(&view, true);
            }
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// For scripts/smoke-rust.js: lines like {"id": 1, "view": "main", "js": "…"} on stdin
#[cfg(feature = "smoke")]
fn listen_for_tests(app: AppHandle) {
    thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            let Ok(q) = serde_json::from_str::<Value>(&line) else { continue };
            let id = q["id"].clone();
            #[cfg(target_os = "macos")]
            if let ("place", Some(store)) = (q["view"].as_str().unwrap_or(""), app.get_webview("store")) {
                webkit::placed(&store, move |r| println!("{}", json!({ "id": id, "result": json!(r).to_string() })));
                continue;
            }
            #[cfg(target_os = "macos")]
            if let (Some("clear"), Some(page)) = (q["view"].as_str(), main_view(&app)) {
                webkit::clear_memory_cache(&page);
                continue;
            }
            match app.get_webview(q["view"].as_str().unwrap_or("main")) {
                Some(v) => drop(v.eval_with_callback(q["js"].as_str().unwrap_or(""), move |r| println!("{}", json!({ "id": id, "result": r })))),
                None => println!("{}", json!({ "id": id, "result": "null" })),
            }
        }
        app.exit(0);
    });
}

fn setup(app: &AppHandle) -> Res<()> {
    let config = app.path().config_dir()?; // the same place as Electron's userData; the app used to be called spictfy
    let user_data = std::env::var_os("SPICYTOP_DATA").map(PathBuf::from).unwrap_or_else(|| if config.join("spictfy").exists() { config.join("spictfy") } else { config.join("spicytop") });
    let blocker = fs::read_to_string(user_data.join("blocker.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_none_or(|b| b["on"] != false);
    app.manage(App {
        store: Store::new(user_data.clone()),
        user_data,
        updates: Default::default(),
        colour: Mutex::new(DARK),
        licence: Mutex::new("none requested yet".into()),
        blocker: Mutex::new(blocker),
        store_shown: Default::default(),
        store_placed: Default::default(),
        on_player: Default::default(),
        offline: Default::default(),
        playing: Default::default(),
        login_retried: Default::default(),
        warned: Default::default(),
    });

    if cfg!(target_os = "macos") {
        let menu = Menu::default(app)?;
        menu.insert(&spicytop_menu(app)?, 1)?;
        app.set_menu(menu)?;
    }
    app.on_menu_event(|app, e| on_menu(app, e.id().as_ref()));

    let nav = app.clone();
    let popup = app.clone();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse()?))
        .title("spicytop")
        .inner_size(1200.0, 800.0)
        .background_color(DARK)
        .theme((!cfg!(target_os = "macos")).then_some(tauri::Theme::Dark)) // the title bar, until the page says it's light ("look")
        .initialization_script(page::spotify(&device_name()))
        .zoom_hotkeys_enabled(true)
        .browser_extensions_enabled(true)
        .on_navigation(move |url| {
            // "Try again" on status.html
            let retry = url.as_str().starts_with(SPOTIFY) && nav.state::<App>().offline.swap(false, SeqCst);
            if retry {
                open_spotify(&nav, url.as_str());
            }
            !retry
        })
        .on_page_load(|window, load| {
            let state = window.state::<App>();
            if load.event() == PageLoadEvent::Started {
                let player = load.url().as_str().starts_with(SPOTIFY);
                state.on_player.store(player, SeqCst);
                if !player {
                    let app = window.app_handle().clone();
                    thread::spawn(move || close_store(&app));
                }
            }
        })
        .on_new_window(move |url, _| {
            if url.as_str() == "about:blank" || stays(&url, popup.state::<App>().on_player.load(SeqCst)) {
                return NewWindowResponse::Allow; // a login window; blank ones are filled in by the page itself
            }
            open_outside(url.as_str());
            NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&window_title(&title));
            let app = window.app_handle();
            app.state::<App>().playing.store(title.contains(" • "), SeqCst);
            check_memory(app);
        })
        .on_permission_request(|_, _| PermissionResponse::Deny) // camera, microphone, location, notifications, …
        .on_download(|_, _| false);
    #[cfg(target_os = "macos")]
    let window = window.user_agent(SAFARI);
    let window = window.build()?;

    let events = app.clone();
    window.on_window_event(move |e| match e {
        WindowEvent::Resized(_) => check_memory(&events),
        WindowEvent::Destroyed => events.exit(0),
        _ => {}
    });

    #[cfg(feature = "smoke")]
    listen_for_tests(app.clone());

    let app = app.clone();
    thread::spawn(move || {
        allow_extensions(&app);
        #[cfg(windows)]
        if let Some(view) = main_view(&app) {
            let handle = app.clone();
            webview2::watch(&view, move || show_offline(&handle));
        }
        // waits, or the first page loads without it
        if let Err(e) = apply_blocker(&app) {
            eprintln!("[spicytop] blocking ads and trackers: {e}");
        }
        open_spotify(&app, SPOTIFY);
        updates::start(&app);
        if has_arg("--store") {
            let _ = open_store(&app);
        }
        let store = &app.state::<App>().store;
        if store.refresh_class_map().unwrap_or(false) | store.refresh_imports().unwrap_or(false) {
            emit(&app, "main", "css:changed", Value::Null);
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(w) = app.get_window("main") {
                let _ = w.unminimize().and(w.show()).and(w.set_focus());
            }
            if args.iter().any(|a| a == "--store") {
                on_menu(app, "store");
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::new().with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED).with_denylist(&["store"]).build())
        .invoke_handler(tauri::generate_handler![page, store])
        .setup(|app| setup(app.handle()).map_err(|e| e as _))
        .run(tauri::generate_context!())
        .expect("could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles() {
        for (page, want) in [
            ("Spotify – Web Player: Music for everyone", "spicytop"),
            ("Flow | Spotify Playlist", "spicytop — Flow"),
            ("Song • Artist", "spicytop — Song • Artist"),
            ("Album - Album by X | Spotify", "spicytop — Album - Album by X"),
            ("İstanbul | Spotify", "spicytop — İstanbul"),
            ("", "spicytop"),
        ] {
            assert_eq!(window_title(page), want, "{page}");
        }
    }

    #[test]
    fn windows_inside() {
        for (url, player, want) in [
            ("https://accounts.spotify.com/x", true, true),
            ("https://accounts.google.de/x", false, true),
            ("https://accounts.google.co.uk/x", false, true),
            ("https://accounts.google.evil.com/", false, false),
            ("https://www.facebook.com/artist", true, false),
            ("https://www.facebook.com/login", false, true),
            ("https://open.spotify.com.evil.com/", false, false),
            ("http://open.spotify.com/", true, false),
        ] {
            assert_eq!(stays(&url.parse().unwrap(), player), want, "{url}");
        }
    }
}

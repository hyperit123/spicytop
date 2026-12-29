//! Updates from the GitHub releases, the way updater.js does it in the Electron app: check in the background, download, and wait until
//! the user clicks "Restart to update". Nothing is installed without that click. The file has to match the checksum GitHub lists for it,
//! both after the download and right before installing.
use crate::net::{self, Opts, Res};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{menu::MenuItem, AppHandle, Manager, Wry};

const API: &str = "https://api.github.com/repos/hyperit123/spicytop/releases?per_page=20";
const PAGE: &str = "https://github.com/hyperit123/spicytop/releases";
const FIRST_CHECK: Duration = Duration::from_secs(15); // let Spotify load first
const HOUR: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Debug, PartialEq)]
struct Asset {
    name: String,
    url: String,
    size: u64,
    sha256: String,
}
#[derive(Clone, Debug, PartialEq)]
struct Release {
    version: String,
    page: String,
    asset: Option<Asset>,
}
#[derive(Clone, Default)]
struct State {
    status: &'static str, // the same as in updater.js; "" is idle
    asked: bool,          // the user started this, so also show that there's nothing new or that it didn't work
    progress: f64,
    error: String,
    release: Option<Release>, // the newer version, once there is one
}
impl State {
    fn busy(&self) -> bool {
        matches!(self.status, "checking" | "downloading" | "installing")
    }
}
#[derive(Default)]
pub struct Updates {
    state: Mutex<State>,
    item: Mutex<Option<MenuItem<Wry>>>,
}

// ---------- state, shown in the store and the menu ----------
fn settings(app: &AppHandle) -> PathBuf {
    app.state::<crate::App>().user_data.join("updates.json")
}
fn automatic(app: &AppHandle) -> bool {
    let saved = fs::read_to_string(settings(app)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    saved.is_none_or(|s| s["automatic"] != false)
}

impl Updates {
    /// The same fields as updater.js, for the store
    pub fn view(&self, app: &AppHandle) -> Value {
        let s = self.state.lock().unwrap().clone();
        json!({
            "status": if s.status.is_empty() { "idle" } else { s.status }, "asked": s.asked, "progress": s.progress, "error": s.error,
            "version": app.package_info().version.to_string(), "latest": s.release.map(|r| r.version), "kind": installed().0, "automatic": automatic(app)
        })
    }
    /// The number for the dot on the store button
    pub fn dot(&self) -> Option<String> {
        let s = self.state.lock().unwrap();
        s.release.as_ref().filter(|_| matches!(s.status, "available" | "ready")).map(|r| r.version.clone())
    }
    pub fn page(&self) -> String {
        self.state.lock().unwrap().release.as_ref().map_or(PAGE.into(), |r| r.page.clone())
    }
    pub fn ready(&self) -> bool {
        self.state.lock().unwrap().status == "ready"
    }
    /// The text of the menu item, and can it be clicked?
    pub fn label(&self) -> (String, bool) {
        let s = self.state.lock().unwrap();
        match (s.status, &s.release) {
            ("ready", Some(r)) => (format!("Restart to update to {}", r.version), true),
            ("checking", _) => ("Checking for updates…".into(), false),
            ("downloading", _) => ("Downloading the update…".into(), false),
            ("installing", _) => ("Installing the update…".into(), false),
            _ => ("Check for updates".into(), true),
        }
    }
    pub fn follow(&self, item: MenuItem<Wry>) {
        *self.item.lock().unwrap() = Some(item);
    }
}
fn set(app: &AppHandle, change: impl FnOnce(&mut State)) {
    let updates = &app.state::<crate::App>().updates;
    let same_status = {
        let mut s = updates.state.lock().unwrap();
        let before = s.status;
        change(&mut s);
        before == s.status
    };
    crate::emit(app, "store", "app:update", updates.view(app));
    if same_status {
        return; // the menu and the dot only change with that
    }
    crate::emit(app, "main", "update:dot", updates.dot());
    let item = updates.item.lock().unwrap().clone();
    if let Some(item) = item {
        let (text, on) = updates.label();
        let _ = item.set_text(text).and(item.set_enabled(on));
    }
}

// ---------- finding a newer release ----------
/// Tags look like v0.0.2-beta while the app itself is 0.0.2, so only the numbers count
fn numbers(tag: &str) -> Option<[u64; 3]> {
    let mut parts = tag.trim_start_matches('v').splitn(3, '.');
    let mut next = || {
        let p = parts.next()?;
        p[..p.find(|c: char| !c.is_ascii_digit()).unwrap_or(p.len())].parse().ok()
    };
    Some([next()?, next()?, next()?])
}

/// How this copy was installed, and the end of the file name that updates it.
/// No file: it can't update itself, only point to the download.
fn installed() -> (&'static str, Option<&'static str>) {
    let arm = cfg!(target_arch = "aarch64");
    let exe = std::env::current_exe().unwrap_or_default();
    if cfg!(windows) && exe.with_file_name("uninstall.exe").exists() {
        ("nsis", Some(if arm { "-win-arm64.exe" } else { "-win-x64.exe" }))
    } else if cfg!(target_os = "macos") && bundle().is_some() {
        ("mac", Some(if arm { "-mac-arm64.dmg" } else { "-mac-x64.dmg" }))
    } else {
        ("other", None)
    }
}

/// The newest release above this version that has a file for this computer.
/// Not /releases/latest: that one leaves out betas.
fn newest(releases: &Value, version: &str, file: Option<&str>) -> Option<Release> {
    let all = releases.as_array().into_iter().flatten().filter(|r| r["draft"] != true);
    let newer = all.filter_map(|r| {
        let tag = r["tag_name"].as_str()?;
        let n = numbers(tag).filter(|n| Some(*n) > numbers(version))?;
        let asset = r["assets"].as_array().into_iter().flatten().find(|a| a["state"] == "uploaded" && file.is_some_and(|f| a["name"].as_str().unwrap_or("").ends_with(f)));
        if file.is_some() && asset.is_none() {
            return None; // still being uploaded, or not made for this system
        }
        let text = |a: &Value, k: &str| a[k].as_str().unwrap_or("").to_string();
        let asset = asset.map(|a| Asset {
            name: text(a, "name"),
            url: text(a, "browser_download_url"),
            size: a["size"].as_u64().unwrap_or(0),
            sha256: text(a, "digest").strip_prefix("sha256:").unwrap_or("").to_string(),
        });
        Some((n, Release { version: n.map(|n| n.to_string()).join("."), page: format!("{PAGE}/tag/{tag}"), asset }))
    });
    newer.max_by_key(|r| r.0).map(|r| r.1)
}

/// Waits for the answer, and for the download if that happens by itself
fn check_now(app: &AppHandle, asked: bool) {
    let updates = &app.state::<crate::App>().updates;
    {
        let mut s = updates.state.lock().unwrap();
        if s.busy() {
            return;
        }
        s.asked = asked || (s.status == "ready" && s.asked);
    }
    if updates.ready() {
        return set(app, |_| {});
    }
    set(app, |s| (s.status, s.error) = ("checking", String::new()));
    let version = app.package_info().version.to_string();
    let answer = net::text(API, Opts { github: true, ..Default::default() }).and_then(|t| Ok(newest(&serde_json::from_str(&t)?, &version, installed().1)));
    match answer {
        Err(e) => set(app, |s| (s.status, s.error) = ("error", format!("No answer from GitHub ({e})"))),
        Ok(None) => {
            clean_up(app);
            set(app, |s| (s.status, s.release) = ("up_to_date", None));
        }
        Ok(Some(release)) => {
            let own = release.asset.is_some();
            set(app, |s| (s.status, s.release) = ("available", Some(release)));
            if own && automatic(app) {
                download(app);
            }
        }
    }
}
pub fn check(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || check_now(&app, true));
}

// ---------- downloading ----------
fn folder(app: &AppHandle) -> PathBuf {
    app.state::<crate::App>().user_data.join("update")
}
fn file_for(app: &AppHandle, asset: &Asset) -> PathBuf {
    folder(app).join(Path::new(&asset.name).file_name().unwrap_or_default())
}
fn clean_up(app: &AppHandle) {
    let _ = fs::remove_dir_all(folder(app)); // Windows: the installer may still be running
}
fn intact(file: &Path, asset: &Asset) -> bool {
    let Ok(bytes) = fs::read(file) else { return false };
    asset.sha256.len() == 64 && Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>() == asset.sha256
}

/// Is the new version ready to install?
fn download(app: &AppHandle) -> bool {
    let Some(asset) = app.state::<crate::App>().updates.state.lock().unwrap().release.clone().and_then(|r| r.asset) else { return false };
    set(app, |s| (s.status, s.progress, s.error) = ("downloading", 0.0, String::new()));
    let get = || -> Res<()> {
        if asset.sha256.is_empty() || !asset.url.starts_with(&format!("{PAGE}/download/")) {
            return Err("GitHub lists no checksum for this file".into());
        }
        let file = file_for(app, &asset);
        if intact(&file, &asset) {
            return Ok(()); // the app was closed before updating
        }
        clean_up(app);
        fs::create_dir_all(folder(app))?;
        let mut shown = 0;
        net::download(&asset.url, &file, asset.size, |done| {
            let percent = done * 100 / asset.size.max(1);
            if percent > shown {
                shown = percent;
                set(app, |s| s.progress = percent as f64 / 100.0);
            }
        })?;
        if intact(&file, &asset) { Ok(()) } else { Err("The downloaded file is damaged: its checksum doesn't match".into()) }
    };
    match get() {
        Ok(()) => {
            set(app, |s| s.status = "ready");
            true
        }
        Err(e) => {
            eprintln!("[spicytop] update download: {e}");
            clean_up(app);
            set(app, |s| (s.status, s.error) = ("error", e.to_string()));
            false
        }
    }
}

// ---------- installing ----------
/// …/spicytop.app, if this runs from one
fn bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors().nth(3).filter(|b| b.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf)
}
/// On the same disk, so that renaming is instant
fn near(bundle: &Path, name: &str) -> PathBuf {
    bundle.with_file_name(format!(".{}-{name}.app", bundle.file_stem().unwrap_or_default().to_string_lossy()))
}
fn run(command: &str, args: &[&std::ffi::OsStr]) -> Res<()> {
    let out = Command::new(command).args(args).output()?;
    if out.status.success() { Ok(()) } else { Err(format!("{command}: {}", String::from_utf8_lossy(&out.stderr).trim()).into()) }
}

/// Shows a small progress window, waits for this copy to close, installs and starts the new one
fn install_windows(file: &Path) -> Res<()> {
    let own: Vec<String> = std::env::args().skip(1).collect();
    let mut installer = Command::new(file);
    installer.args(["/P", "/R", "/UPDATE"]).current_dir(file.parent().unwrap_or(file)); // not in the folder it replaces
    if !own.is_empty() {
        installer.arg("/ARGS").args(own);
    }
    installer.spawn()?;
    Ok(())
}
fn install_mac(file: &Path, disk: &Path) -> Res<()> {
    // Started from the .dmg, or from Downloads without being moved: macOS then runs a read-only copy
    let bundle = bundle().filter(|b| !b.starts_with("/Volumes") && !b.to_string_lossy().contains("/AppTranslocation/"));
    let bundle = bundle.ok_or("Move spicytop to your Applications folder, open it from there and try again")?;
    let (fresh, old) = (near(&bundle, "new"), near(&bundle, "old"));
    let _ = (fs::remove_dir_all(&fresh), fs::remove_dir_all(&old));
    fs::create_dir(&fresh).map_err(|_| format!("Your user account can't change files in {}", bundle.parent().unwrap_or(&bundle).display()))?;
    fs::create_dir_all(disk)?;
    run("hdiutil", &["attach".as_ref(), "-nobrowse".as_ref(), "-readonly".as_ref(), "-noautoopen".as_ref(), "-mountpoint".as_ref(), disk.as_ref(), file.as_ref()])?;
    let copied = run("ditto", &[disk.join("spicytop.app").as_ref(), fresh.as_ref()]);
    let _ = run("hdiutil", &["detach".as_ref(), "-force".as_ref(), disk.as_ref()]);
    if let Err(e) = copied {
        let _ = fs::remove_dir_all(&fresh);
        return Err(e);
    }
    fs::rename(&bundle, &old)?; // the new version removes it once it runs (start)
    if let Err(e) = fs::rename(&fresh, &bundle) {
        fs::rename(&old, &bundle)?;
        return Err(e.into());
    }
    // starts the new one once this copy is gone
    let wait = r#"while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; shift; exec "$@""#;
    Command::new("/bin/sh").args(["-c", wait, "spicytop-restart", &std::process::id().to_string(), "open", "-n"]).arg(bundle).arg("--args").args(std::env::args().skip(1)).current_dir("/").spawn()?;
    Ok(())
}

pub fn install(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let updates = &app.state::<crate::App>().updates;
        let s = updates.state.lock().unwrap().clone();
        let Some(release) = s.release.clone().filter(|_| !s.busy()) else { return };
        let Some(asset) = release.asset else { return crate::open_outside(&release.page) };
        if s.status != "ready" && !download(&app) {
            return; // automatic downloads are off, or the last one failed
        }
        set(&app, |s| (s.status, s.error) = ("installing", String::new()));
        let file = file_for(&app, &asset);
        let done = if !intact(&file, &asset) {
            Err("The downloaded file changed on the disk".into())
        } else if cfg!(windows) {
            install_windows(&file)
        } else {
            install_mac(&file, &folder(&app).join("disk"))
        };
        match done {
            Ok(()) => {
                app.exit(0);
                thread::sleep(Duration::from_secs(5)); // in case something keeps it open
                std::process::exit(0);
            }
            Err(e) => {
                eprintln!("[spicytop] update install: {e}");
                set(&app, |s| (s.status, s.asked, s.error) = ("error", true, e.to_string())); // this version keeps working
            }
        }
    });
}

pub fn set_automatic(app: &AppHandle, on: bool) -> Res<Value> {
    fs::create_dir_all(&app.state::<crate::App>().user_data)?;
    fs::write(settings(app), json!({ "automatic": on }).to_string())?;
    set(app, |_| {});
    if on {
        let app = app.clone();
        thread::spawn(move || check_now(&app, false));
    }
    Ok(Value::Null)
}

/// Shortly after the start and then every 6 hours, or after an hour if it didn't work.
/// Copies that can't update themselves only check when asked.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK);
        // the last update worked
        if let Some(b) = bundle() {
            let _ = fs::remove_dir_all(near(&b, "old"));
        }
        // What Chromium kept in this folder while spicytop was an Electron app: hundreds of megabytes that nothing uses any more
        let left = if cfg!(target_os = "linux") { &[][..] } else { &["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "Service Worker", "WidevineCdm"][..] };
        for d in left {
            let _ = fs::remove_dir_all(app.state::<crate::App>().user_data.join(d));
        }
        while installed().1.is_some() {
            if automatic(&app) {
                check_now(&app, false);
            }
            let failed = app.state::<crate::App>().updates.state.lock().unwrap().status == "error";
            thread::sleep(if failed { HOUR } else { 6 * HOUR });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert_eq!(numbers("v0.0.12-beta"), Some([0, 0, 12]));
        assert!(numbers("v0.1.0") > numbers("0.0.9"));
        assert_eq!(numbers("nightly"), None);
    }

    #[test]
    fn releases() {
        let release = |tag: &str, files: &[&str]| {
            let assets: Vec<_> = files.iter().map(|f| json!({ "name": f, "state": "uploaded", "size": 5, "digest": "sha256:ab", "browser_download_url": "x" })).collect();
            json!({ "tag_name": tag, "draft": false, "assets": assets })
        };
        let list = json!([release("v0.0.7-beta", &["spicytop-0.0.7-linux-amd64.deb"]), release("v0.0.5-beta", &["spicytop-0.0.5-win-x64.exe"]), release("v0.0.6-beta", &["a-win-arm64.exe", "a-win-x64.exe"])]);
        let found = newest(&list, "0.0.4", Some("-win-x64.exe")).unwrap();
        assert_eq!((found.version.as_str(), found.asset.unwrap().name.as_str()), ("0.0.6", "a-win-x64.exe"));
        assert_eq!(newest(&list, "0.0.6", Some("-win-x64.exe")), None); // 0.0.7 has no file for Windows yet
        assert_eq!(newest(&list, "0.0.4", None).unwrap().version, "0.0.7");
    }

    #[test]
    fn checksums() {
        let file = std::env::temp_dir().join(format!("spicytop-checksum-{}", std::process::id()));
        fs::write(&file, "abc").unwrap();
        let asset = |sum: &str| Asset { name: "x".into(), url: String::new(), size: 3, sha256: sum.into() };
        assert!(intact(&file, &asset("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")));
        assert!(!intact(&file, &asset("ca7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")));
        assert!(!intact(&file, &asset("")));
        fs::remove_file(file).unwrap();
    }
}

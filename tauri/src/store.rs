//! Theme, snippet and extension store. A port of store.js: the same catalogue (Spicetify Marketplace's), and the same files in the
//! same folder, so both apps share what's installed. Everything fetched is treated as untrusted data.
use crate::net::{self, Opts, Res, MAX_BYTES};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Url;

const RAW: &str = "https://raw.githubusercontent.com";
const MARKETPLACE: &str = "https://raw.githubusercontent.com/spicetify/marketplace/main";
const MAP_URL: &str = "https://raw.githubusercontent.com/spicetify/cli/main/css-map.json";
const PER_PAGE: u64 = 30;
const MAX_EXT: u64 = 8 * 1024 * 1024;
const MAX_CUSTOM: usize = 200 * 1024;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

macro_rules! re {
    ($name:ident, $re:literal) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($re).unwrap());
    };
}
re!(NAME, r"^[\w.-]+$");
re!(BRANCH, r"^[\w./-]+$");
re!(NOT_NAME, r"[^\w.-]+");
re!(SPACES, r"\s+");
re!(INI_SECTION, r"^\s*\[\s*([^\]]*?)\s*\]\s*$");
re!(INI_LINE, r"^\s*([^=]+?)\s*=\s*(.*?)\s*$");
re!(CSS_URL, r#"(?i)url\(\s*(?:"([^'")]+)"|'([^'")]+)'|([^'")]+))\s*\)"#);
re!(CSS_IMPORT, r#"(?i)@import\s+(?:"([^'"]+)"|'([^'"]+)')"#);
re!(CSS_COMMENT, r"(?s)/\*.*?\*/");
re!(CSS_FILE, r#"(?i)@import\s+(?:url\(\s*["']?(https://[^"')?#]+\.css)["']?\s*\)|["'](https://[^"'?#]+\.css)["'])\s*;"#);
re!(LEFT_ALONE, r"(?i)^(data:|https?:|#|//)");
re!(RAW_FILE, r"^https://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)$");
re!(MODULE, r#"(?m)^\s*(import\s+[\w{*"']|export\s)"#);

/// A theme or extension from the catalogue, with its download addresses (these never go to the store page)
#[derive(Clone)]
struct Item {
    public: Value,
    main: String, // the CSS or the script
    scripts: Vec<String>,
    schemes: Option<String>,
}

pub struct Store {
    dir: PathBuf,
    files: Mutex<()>, // one change at a time
    themes: Mutex<HashMap<String, Item>>,
    extensions: Mutex<HashMap<String, Item>>,
    snippets: Mutex<Option<(Instant, Vec<Value>)>>,
    blacklist: Mutex<Option<Vec<String>>>,
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("").trim()
}

/// Runs f over all items, n at a time, keeping their order
fn map_limit<T: Sync, R: Send>(items: &[T], n: usize, f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let out: Mutex<Vec<(usize, R)>> = Mutex::new(vec![]);
    thread::scope(|s| {
        for _ in 0..n.min(items.len()) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i) else { break };
                let r = f(item);
                out.lock().unwrap().push((i, r));
            });
        }
    });
    let mut out = out.into_inner().unwrap();
    out.sort_by_key(|x| x.0);
    out.into_iter().map(|x| x.1).collect()
}

/// Preview images: only from hosts that the store page's own policy allows
fn safe_img(url: &str) -> String {
    match Url::parse(url) {
        Ok(u) if u.scheme() == "https" => {
            let h = u.host_str().unwrap_or("");
            if h == "github.com" || h == "cdn.jsdelivr.net" || h.ends_with(".githubusercontent.com") { u.to_string() } else { String::new() }
        }
        _ => String::new(),
    }
}

/// The same patterns that the Marketplace uses
fn is_blacklisted(url: &str, list: &[String]) -> bool {
    let u = url.to_lowercase();
    list.iter().any(|p| {
        let p = p.to_lowercase();
        if !p.contains('*') {
            return u == p;
        }
        let re = p.split('*').map(regex::escape).collect::<Vec<_>>().join("[^/]+");
        Regex::new(&format!("^{re}$")).is_ok_and(|r| r.is_match(&u))
    })
}

/// color.ini -> { scheme: { key: "hex" } }
fn parse_ini(data: &str) -> Map<String, Value> {
    let mut out = Map::new();
    let mut section: Option<String> = None;
    for line in data.split(['\r', '\n']) {
        if line.trim_start().starts_with(';') {
            continue;
        }
        if let Some(s) = INI_SECTION.captures(line) {
            out.insert(s[1].to_string(), json!({}));
            section = Some(s[1].to_string());
        } else if let (Some(kv), Some(s)) = (INI_LINE.captures(line), &section) {
            if !line.contains("xrdb") {
                out[s][&kv[1]] = kv[2].split(';').next().unwrap_or("").trim().into();
            }
        }
    }
    out
}

/// Some themes are one line that loads the real CSS from elsewhere. It has to be adapted to the web player like any other CSS
/// (spicetify-css.js), so it's fetched here: when a theme is installed, and again once a day, because their authors count on that.
fn imports_of(css: &str) -> Vec<String> {
    CSS_FILE.captures_iter(&CSS_COMMENT.replace_all(css, "")).filter_map(|c| Some(c.iter().skip(1).flatten().next()?.as_str().to_string())).collect()
}
fn fetch_imports(css: &str, old: &Map<String, Value>) -> Map<String, Value> {
    let mut files = Map::new();
    let mut queue: VecDeque<String> = imports_of(css).into();
    while let Some(url) = queue.pop_front().filter(|_| files.len() < 20) {
        if files.contains_key(&url) {
            continue;
        }
        let got = net::text(&url, Opts { any_host: true, ..Default::default() }).map(|t| absolutize_urls(&t, &url));
        let Some(got) = got.ok().or_else(|| old.get(&url)?.as_str().map(String::from)) else { continue };
        queue.extend(imports_of(&got));
        files.insert(url, got.into());
    }
    files
}

/// Makes relative url() and @import paths absolute, served from jsDelivr so their types are right
fn absolutize_urls(css: &str, base: &str) -> String {
    let Ok(base) = Url::parse(base) else { return css.to_string() };
    let fix = |c: &regex::Captures| -> Option<String> {
        let p = c.iter().skip(1).flatten().next()?.as_str().trim();
        if p.is_empty() || LEFT_ALONE.is_match(p) {
            return None;
        }
        let u = base.join(p).ok()?.to_string();
        Some(RAW_FILE.replace(&u, "https://cdn.jsdelivr.net/gh/$1/$2@$3/$4").to_string())
    };
    let css = CSS_URL.replace_all(css, |c: &regex::Captures| fix(c).map_or(c[0].to_string(), |u| format!("url(\"{u}\")")));
    CSS_IMPORT.replace_all(&css, |c: &regex::Captures| fix(c).map_or(c[0].to_string(), |u| format!("@import \"{u}\""))).to_string()
}

fn ext_file(id: &str) -> String {
    format!("ext-{}.js", NOT_NAME.replace_all(id, "_"))
}
fn script_file(i: usize) -> String {
    format!("theme-script-{i}.js")
}

/// Static import/export means ES module; everything else is a classic script (see ext-host.js)
pub fn runner(name: &str, code: &str) -> String {
    if !MODULE.is_match(code) {
        return format!("{code}\n;void 0");
    }
    format!(
        "(async () => {{
          const u = URL.createObjectURL(new Blob([{}], {{ type: 'text/javascript' }}))
          try {{ await import(u) }} finally {{ setTimeout(() => URL.revokeObjectURL(u), 60000) }}
        }})().catch(e => console.error('[spicytop] extension', {}, 'failed:', e)); void 0",
        json!(code),
        json!(name)
    )
}

impl Store {
    pub fn new(user_data: PathBuf) -> Self {
        let empty = Default::default;
        Store { dir: user_data.join("store"), files: empty(), themes: Default::default(), extensions: Default::default(), snippets: Default::default(), blacklist: Default::default() }
    }

    // ---------- state (store/state.json) ----------
    fn write(&self, name: &str, text: &str) -> Res<()> {
        fs::create_dir_all(&self.dir)?;
        Ok(fs::write(self.dir.join(name), text)?)
    }
    fn read(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.dir.join(name)).ok()
    }
    fn state_file(&self) -> Value {
        let s: Value = self.read("state.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let part = |k: &str| if s[k].is_object() { s[k].clone() } else { json!({}) };
        json!({ "theme": if s["theme"].is_object() { s["theme"].clone() } else { Value::Null }, "snippets": part("snippets"), "custom": part("custom"), "extensions": part("extensions") })
    }
    /// Changes the state and returns what the store page shows afterwards
    fn change(&self, f: impl FnOnce(&mut Value) -> Res<()>) -> Res<Value> {
        {
            let _one = self.files.lock().unwrap();
            let mut s = self.state_file();
            f(&mut s)?;
            self.write("state.json", &serde_json::to_string_pretty(&s)?)?;
        }
        Ok(self.state())
    }
    fn active_scheme(&self, s: &Value) -> Value {
        let name = s["theme"]["scheme"].as_str().unwrap_or("");
        let all: Value = self.read("schemes.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        if s["theme"].is_null() { Value::Null } else { all[name].clone() }
    }
    pub fn state(&self) -> Value {
        let s = self.state_file();
        let values = |k: &str| s[k].as_object().cloned().unwrap_or_default();
        json!({
            "theme": s["theme"],
            "scheme": self.active_scheme(&s), // electron.js turns it into the store's colours
            "snippets": values("snippets").keys().collect::<Vec<_>>(),
            "custom": values("custom").iter().map(|(id, c)| json!({ "id": id, "title": c["title"], "code": c["code"], "enabled": c["enabled"] == true })).collect::<Vec<_>>(),
            "extensions": values("extensions").values().map(|e| json!({ "id": e["id"], "name": e["name"], "enabled": e["enabled"] == true })).collect::<Vec<_>>()
        })
    }
    /// The input for page-css.js
    pub fn css(&self) -> Value {
        let s = self.state_file();
        let mut snippets: Vec<Value> = s["snippets"].as_object().into_iter().flat_map(|m| m.values().cloned()).collect();
        snippets.extend(s["custom"].as_object().into_iter().flat_map(|m| m.values().filter(|c| c["enabled"] == true).cloned()));
        let theme = if s["theme"].is_null() { None } else { self.read("theme.css") };
        json!({ "scheme": self.active_scheme(&s), "theme": theme, "imports": self.imports(), "snippets": snippets })
    }

    // ---------- catalogue ----------
    fn blacklist(&self) -> Vec<String> {
        let mut known = self.blacklist.lock().unwrap();
        known
            .get_or_insert_with(|| {
                let list: Value = net::text(&format!("{MARKETPLACE}/resources/blacklist.json"), Opts::default()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
                list["repos"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|r| !r.starts_with("//")).map(String::from).collect()
            })
            .clone()
    }

    fn search(&self, topic: &str, page: u64) -> Res<(Vec<Value>, Option<u64>)> {
        let page = page.max(1);
        let list = self.blacklist();
        let url = format!("https://api.github.com/search/repositories?q=topic%3A{topic}&per_page={PER_PAGE}&sort=stars&order=desc&page={page}");
        let res: Value = serde_json::from_str(&net::text(&url, Opts { github: true, ..Default::default() })?)?;
        let repos = res["items"].as_array().into_iter().flatten().filter(|r| r["archived"] != true && !is_blacklisted(str_of(r, "html_url"), &list)).cloned().collect();
        Ok((repos, if page * PER_PAGE < res["total_count"].as_u64().unwrap_or(0) { Some(page + 1) } else { None }))
    }

    /// A page of the catalogue. `key` is the manifest entry that says which file it's about: "usercss" for themes, "main" for extensions.
    fn catalogue(&self, topic: &str, key: &str, page: u64, index: &Mutex<HashMap<String, Item>>) -> Res<Value> {
        let (repos, next) = self.search(topic, page)?;
        let found: Vec<Item> = map_limit(&repos, 6, |r| repo_entries(r, key)).into_iter().flatten().collect();
        let items: Vec<Value> = found.iter().map(|i| i.public.clone()).collect();
        index.lock().unwrap().extend(found.into_iter().map(|i| (str_of(&i.public, "id").to_string(), i)));
        Ok(json!({ "items": items, "next": next }))
    }
    pub fn fetch_themes(&self, page: u64) -> Res<Value> {
        self.catalogue("spicetify-themes", "usercss", page, &self.themes)
    }
    pub fn fetch_extensions(&self, page: u64) -> Res<Value> {
        self.catalogue("spicetify-extensions", "main", page, &self.extensions)
    }
    pub fn repo_url(&self, id: &str) -> Res<String> {
        let item = self.themes.lock().unwrap().get(id).or(self.extensions.lock().unwrap().get(id)).cloned().ok_or("Unknown item")?;
        Ok(format!("https://github.com/{}/{}", str_of(&item.public, "user"), str_of(&item.public, "repo")))
    }

    // ---------- themes ----------
    pub fn install_theme(&self, id: &str, scheme: &str) -> Res<Value> {
        let item = self.themes.lock().unwrap().get(id).cloned().ok_or("Theme not in the current list. Reload the store and try again.")?;
        let any = Opts { any_host: true, ..Default::default() };
        // a theme can do without usable schemes
        let schemes = item.schemes.as_ref().and_then(|u| net::text(u, any).ok()).map(|t| parse_ini(&t)).unwrap_or_default();
        let css = match net::text(&item.main, any) {
            Ok(t) => absolutize_urls(&t, &item.main),
            Err(e) if !schemes.is_empty() && e.to_string().starts_with("HTTP 404") => String::new(), // only colours, like Spicetify's own "Default"
            Err(e) => return Err(e),
        };
        let imports = fetch_imports(&css, &Map::new());
        let chosen = if schemes.contains_key(scheme) { Some(scheme) } else { schemes.keys().next().map(String::as_str) };
        self.change(|s| {
            self.write("theme.css", &css)?;
            self.write("theme-imports.json", &Value::Object(imports).to_string())?;
            self.write("schemes.json", &Value::Object(schemes.clone()).to_string())?;
            self.drop_theme_scripts();
            let i = &item.public;
            s["theme"] = json!({ "id": i["id"], "name": i["name"], "user": i["user"], "repo": i["repo"], "scheme": chosen, "schemes": schemes.keys().collect::<Vec<_>>(), "scripts": item.scripts, "scriptsOn": false });
            Ok(())
        })
    }
    pub fn remove_theme(&self) -> Res<Value> {
        self.change(|s| {
            s["theme"] = Value::Null;
            for f in ["theme.css", "theme-imports.json", "schemes.json"] {
                let _ = fs::remove_file(self.dir.join(f));
            }
            self.drop_theme_scripts();
            Ok(())
        })
    }
    pub fn set_scheme(&self, name: &str) -> Res<Value> {
        self.change(|s| {
            if !s["theme"]["schemes"].as_array().is_some_and(|a| a.iter().any(|n| n == name)) {
                return Err("Unknown scheme".into());
            }
            s["theme"]["scheme"] = name.into();
            Ok(())
        })
    }

    /// A theme's own JavaScript can do anything in the Spotify session, so it isn't even downloaded until it's switched on for that theme
    pub fn set_theme_scripts(&self, on: bool) -> Res<Value> {
        let theme = self.state_file()["theme"].clone();
        let urls: Vec<String> = theme["scripts"].as_array().into_iter().flatten().filter_map(|u| u.as_str().map(String::from)).collect();
        if urls.is_empty() {
            return Err("This theme has no scripts".into());
        }
        let code: Vec<String> = if on { map_limit(&urls, 6, |u| net::text(u, Opts { any_host: true, max: Some(MAX_EXT), ..Default::default() })).into_iter().collect::<Res<_>>()? } else { vec![] };
        self.change(|s| {
            if s["theme"]["id"] != theme["id"] {
                return Err("The theme changed meanwhile".into());
            }
            self.drop_theme_scripts();
            for (i, c) in code.iter().enumerate() {
                self.write(&script_file(i), c)?;
            }
            s["theme"]["scriptsOn"] = on.into();
            Ok(())
        })
    }
    fn drop_theme_scripts(&self) {
        for i in 0.. {
            if fs::remove_file(self.dir.join(script_file(i))).is_err() {
                break;
            }
        }
    }

    // ---------- Spicetify's class names (see spicetify-css.js) ----------
    pub fn class_map(&self) -> Value {
        let mut map: Value = serde_json::from_str(include_str!("../../vendor/css-map.json")).unwrap();
        if let Some(Value::Object(newer)) = self.read("css-map.json").and_then(|t| serde_json::from_str(&t).ok()) {
            map.as_object_mut().unwrap().extend(newer);
        }
        map
    }
    /// Spotify renames its classes now and then and Spicetify's list follows, so look for a new one once a day. True if there is one.
    pub fn refresh_class_map(&self) -> Res<bool> {
        let changed = fs::metadata(self.dir.join("css-map.json")).and_then(|m| m.modified());
        if changed.is_ok_and(|t| t.elapsed().unwrap_or_default() < DAY) {
            return Ok(false);
        }
        let t = net::text(MAP_URL, Opts::default())?;
        if serde_json::from_str::<Map<String, Value>>(&t)?.len() < 1000 {
            return Ok(false);
        }
        self.write("css-map.json", &t)?;
        Ok(true)
    }

    fn imports(&self) -> Map<String, Value> {
        self.read("theme-imports.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }
    /// Once a day, looks for a new version of the CSS that the theme loads. Is there one?
    pub fn refresh_imports(&self) -> Res<bool> {
        let changed = fs::metadata(self.dir.join("theme-imports.json")).and_then(|m| m.modified());
        let theme = self.css()["theme"].as_str().unwrap_or("").to_string();
        let old = self.imports(); // none when that failed the last time
        if imports_of(&theme).is_empty() || (!old.is_empty() && changed.is_ok_and(|t| t.elapsed().unwrap_or_default() < DAY)) {
            return Ok(false);
        }
        let new = fetch_imports(&theme, &old);
        let _one = self.files.lock().unwrap();
        if new.is_empty() || self.read("theme.css").as_deref() != Some(&theme) {
            return Ok(false); // offline, or another theme meanwhile
        }
        self.write("theme-imports.json", &Value::Object(new.clone()).to_string())?;
        Ok(new != old)
    }

    // ---------- snippets ----------
    pub fn fetch_snippets(&self) -> Res<Value> {
        let mut cache = self.snippets.lock().unwrap();
        if !cache.as_ref().is_some_and(|c| c.0.elapsed() < Duration::from_secs(600)) {
            let list: Value = serde_json::from_str(&net::text(&format!("{MARKETPLACE}/resources/snippets.json"), Opts::default())?)?;
            let mut by_id = Map::new();
            for s in list.as_array().into_iter().flatten() {
                let (Some(title), Some(code)) = (s["title"].as_str(), s["code"].as_str()) else { continue };
                let id = SPACES.replace_all(title.trim(), "-").to_string();
                let preview = match str_of(s, "preview") {
                    "" => String::new(),
                    p if p.to_lowercase().starts_with("https://") => p.to_string(),
                    p => format!("{MARKETPLACE}/{}", p.trim_start_matches("./").trim_start_matches('/')),
                };
                by_id.insert(id.clone(), json!({ "id": id, "title": title.trim(), "description": str_of(s, "description"), "code": code, "preview": safe_img(&preview) }));
            }
            *cache = Some((Instant::now(), by_id.into_iter().map(|x| x.1).collect()));
        }
        Ok(json!(cache.as_ref().unwrap().1))
    }
    pub fn set_snippet(&self, id: &str, on: bool) -> Res<Value> {
        let all = if on { self.fetch_snippets()? } else { Value::Null };
        self.change(|s| {
            let list = s["snippets"].as_object_mut().unwrap();
            if on {
                let sn = all.as_array().into_iter().flatten().find(|x| x["id"] == id).ok_or("Snippet not found")?;
                list.insert(id.into(), json!({ "title": sn["title"], "code": sn["code"] }));
            } else {
                list.shift_remove(id);
            }
            Ok(())
        })
    }

    // ---------- your own snippets ----------
    /// Without an id it's a new one, which starts switched on
    pub fn save_custom(&self, c: &Value) -> Res<Value> {
        let title: String = str_of(c, "title").chars().take(80).collect();
        let title = if title.is_empty() { "Untitled".to_string() } else { title };
        let code = c["code"].as_str().unwrap_or("");
        if code.len() > MAX_CUSTOM {
            return Err("Snippet too large (200 KB max)".into());
        }
        self.change(|s| {
            match c["id"].as_str().filter(|i| !i.is_empty()) {
                Some(id) => {
                    let old = s["custom"].get_mut(id).ok_or("Snippet not found")?;
                    old["title"] = title.into();
                    old["code"] = code.into();
                }
                None => {
                    let id = format!("c{:x}", SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos());
                    s["custom"][&id] = json!({ "title": title, "code": code, "enabled": true });
                }
            }
            Ok(())
        })
    }
    pub fn set_custom(&self, id: &str, on: bool) -> Res<Value> {
        self.change(|s| {
            s["custom"].get_mut(id).ok_or("Snippet not found")?["enabled"] = on.into();
            Ok(())
        })
    }
    pub fn delete_custom(&self, id: &str) -> Res<Value> {
        self.change(|s| {
            s["custom"].as_object_mut().unwrap().shift_remove(id);
            Ok(())
        })
    }

    // ---------- extensions (Spicetify JS) ----------
    // Downloaded once when installing. It gets full access to the Spotify session: only the user's explicit install ever puts anything here.
    pub fn install_extension(&self, id: &str) -> Res<Value> {
        let item = self.extensions.lock().unwrap().get(id).cloned().ok_or("Extension not in the current list. Reload the store and try again.")?;
        let code = net::text(&item.main, Opts { max: Some(MAX_EXT), ..Default::default() })?;
        self.change(|s| {
            self.write(&ext_file(id), &code)?;
            let i = &item.public;
            s["extensions"][id] = json!({ "id": id, "name": i["name"], "user": i["user"], "repo": i["repo"], "enabled": true });
            Ok(())
        })
    }
    pub fn remove_extension(&self, id: &str) -> Res<Value> {
        self.change(|s| {
            if s["extensions"].as_object_mut().unwrap().shift_remove(id).is_some() {
                let _ = fs::remove_file(self.dir.join(ext_file(id)));
            }
            Ok(())
        })
    }
    pub fn set_extension(&self, id: &str, on: bool) -> Res<Value> {
        self.change(|s| {
            s["extensions"].get_mut(id).ok_or("Extension not found")?["enabled"] = on.into();
            Ok(())
        })
    }
    pub fn has_extensions(&self) -> bool {
        let s = self.state_file();
        s["theme"]["scriptsOn"] == true || s["extensions"].as_object().is_some_and(|m| m.values().any(|e| e["enabled"] == true))
    }
    /// What should run in the page: (id, name, code). The theme's own scripts come first.
    pub fn active_extensions(&self) -> Vec<(String, String, String)> {
        let s = self.state_file();
        let theme = &s["theme"];
        let mut out = vec![];
        if theme["scriptsOn"] == true {
            for i in 0..theme["scripts"].as_array().map_or(0, Vec::len) {
                if let Some(code) = self.read(&script_file(i)) {
                    out.push((format!("theme:{}#{i}", str_of(theme, "id")), format!("{} (theme script)", str_of(theme, "name")), code));
                }
            }
        }
        for e in s["extensions"].as_object().into_iter().flat_map(|m| m.values()).filter(|e| e["enabled"] == true) {
            let id = str_of(e, "id");
            if let Some(code) = self.read(&ext_file(id)) {
                out.push((id.into(), str_of(e, "name").into(), code));
            }
        }
        out
    }
}

/// The entries in a catalogue repo's manifest.json that have a `key`
fn repo_entries(repo: &Value, key: &str) -> Vec<Item> {
    let mut parts = str_of(repo, "full_name").split('/');
    let (user, name) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let good_branch = |b: &str| BRANCH.is_match(b) && !b.contains("..");
    let branch = str_of(repo, "default_branch");
    if !NAME.is_match(user) || !NAME.is_match(name) || !good_branch(branch) {
        return vec![];
    }
    let manifest = net::text(&format!("{RAW}/{user}/{name}/{branch}/manifest.json"), Opts { max: Some(MAX_BYTES), ..Default::default() });
    let manifests = match manifest.ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        Some(Value::Array(a)) => a,
        Some(v) => vec![v],
        None => return vec![],
    };
    let theme = key == "usercss";
    let wanted = |m: &&Value| !str_of(m, "name").is_empty() && !str_of(m, "description").is_empty() && !str_of(m, key).is_empty() && (theme || !m["usercss"].is_string());
    manifests
        .iter()
        .filter(wanted)
        .map(|m| {
            let b = Some(str_of(m, "branch")).filter(|b| good_branch(b)).unwrap_or(branch);
            let abs = |rel: &str| if rel.to_lowercase().starts_with("https://") { rel.to_string() } else { format!("{RAW}/{user}/{name}/{b}/{}", rel.trim_start_matches("./").trim_start_matches('/')) };
            let mut authors: Vec<&str> = m["authors"].as_array().into_iter().flatten().map(|a| str_of(a, "name")).filter(|a| !a.is_empty()).collect();
            if authors.is_empty() {
                authors.push(user);
            }
            let scripts: Vec<String> = if theme { m["include"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|u| !u.trim().is_empty()).map(abs).collect() } else { vec![] };
            let path = m[key].as_str().unwrap_or("");
            let preview = str_of(m, "preview");
            Item {
                public: json!({
                    "id": format!("{user}/{name}/{path}"), "name": str_of(m, "name"), "description": str_of(m, "description"), "authors": authors, "user": user, "repo": name,
                    "stars": repo["stargazers_count"].as_u64().unwrap_or(0), "preview": if preview.is_empty() { String::new() } else { safe_img(&abs(preview)) }, "scripts": scripts.len()
                }),
                main: abs(path),
                scripts,
                schemes: Some(str_of(m, "schemes")).filter(|s| !s.is_empty()).map(abs),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(name: &str) -> Store {
        let dir = std::env::temp_dir().join(format!("spicytop-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Store::new(dir)
    }

    #[test]
    fn css_paths() {
        let base = "https://raw.githubusercontent.com/me/theme/main/src/user.css";
        let css = r##"@import "x.css"; a{b:url( ../a.png )} c{d:url('data:x')} e{f:url("https://x.y/z")} g{h:url(#i)} @import url(fonts/f.css);"##;
        assert_eq!(
            absolutize_urls(css, base),
            r##"@import "https://cdn.jsdelivr.net/gh/me/theme@main/src/x.css"; a{b:url("https://cdn.jsdelivr.net/gh/me/theme@main/a.png")} c{d:url('data:x')} e{f:url("https://x.y/z")} g{h:url(#i)} @import url("https://cdn.jsdelivr.net/gh/me/theme@main/src/fonts/f.css");"##
        );
    }

    #[test]
    fn css_imports() {
        let css = "/* @import 'https://a.b/no.css'; */ @import url(\"https://a.b/c.css\"); @import 'https://a.b/d.css'; @import url(https://fonts.googleapis.com/css2?family=A);";
        assert_eq!(imports_of(css), ["https://a.b/c.css", "https://a.b/d.css"]);
    }

    #[test]
    fn ini() {
        let got = parse_ini("; note\r\nstray = 1\n[ Base ]\ntext = FFF ; white\n main=000000\nsub = ${xrdb:color1}\n[Two]\n");
        assert_eq!(Value::Object(got), json!({ "Base": { "text": "FFF", "main": "000000" }, "Two": {} }));
    }

    #[test]
    fn blacklist_patterns() {
        let list = ["https://github.com/Bad/*".to_string(), "https://github.com/a/b".to_string()];
        assert!(is_blacklisted("https://github.com/bad/thing", &list) && is_blacklisted("https://github.com/A/B", &list));
        assert!(!is_blacklisted("https://github.com/bad/thing/x", &list) && !is_blacklisted("https://github.com/a/bc", &list));
    }

    #[test]
    fn custom_snippets_and_order() {
        let s = store("custom");
        for t in ["one", "two", "three"] {
            s.save_custom(&json!({ "title": t, "code": "x" })).unwrap();
        }
        let ids: Vec<String> = s.state()["custom"].as_array().unwrap().iter().map(|c| str_of(c, "id").to_string()).collect();
        s.set_custom(&ids[1], false).unwrap();
        s.save_custom(&json!({ "id": ids[0], "title": " ", "code": "y" })).unwrap();
        assert_eq!(s.css()["snippets"], json!([{ "title": "Untitled", "code": "y", "enabled": true }, { "title": "three", "code": "x", "enabled": true }]));
        s.delete_custom(&ids[0]).unwrap();
        assert_eq!(s.state()["custom"].as_array().unwrap().len(), 2);
        assert!(s.set_custom("nope", true).is_err() && s.set_scheme("x").is_err() && s.install_theme("x", "").is_err());
        assert_eq!(s.css()["theme"], Value::Null);
    }

    #[test]
    fn scripts() {
        assert!(runner("x", "import a from 'b'").contains("await import(u)"));
        assert_eq!(runner("x", "const imported = import('b')"), "const imported = import('b')\n;void 0");
    }

    /// Needs the network: cargo test -- --ignored
    #[test]
    #[ignore]
    fn real_catalogue() {
        let s = store("catalogue");
        let themes = s.fetch_themes(1).unwrap();
        let list = themes["items"].as_array().unwrap();
        println!("{} themes, next {}", list.len(), themes["next"]);
        assert!(list.len() > 15);
        let id = str_of(list.iter().find(|t| str_of(t, "repo") == "spicetify-themes" || t["scripts"] == 0).unwrap(), "id").to_string();
        let st = s.install_theme(&id, "").unwrap();
        println!("{id}: scheme {} of {}, css {} bytes", st["theme"]["scheme"], st["theme"]["schemes"].as_array().unwrap().len(), str_of(&s.css(), "theme").len());
        assert!(s.fetch_snippets().unwrap().as_array().unwrap().len() > 50);
        assert!(s.refresh_class_map().unwrap() && !s.refresh_class_map().unwrap());
        assert!(s.fetch_extensions(1).unwrap()["items"].as_array().unwrap().len() > 15);
    }
}

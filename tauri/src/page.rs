//! The JavaScript that runs in Spotify's page and in the store. Most of it is the Electron app's own code, unchanged.
use serde_json::json;

const PAGE_CODE: [(&str, &str); 9] = [
    ("electron", include_str!("page/electron.js")),
    ("spotify", include_str!("page/spotify.js")),
    ("test-panel", include_str!("page/test-panel.js")),
    ("spotify-preload", include_str!("../../spotify-preload.js")),
    ("page-css", include_str!("../../page-css.js")),
    ("spicetify-css", include_str!("../../spicetify-css.js")),
    ("theme-bridge", include_str!("../../theme-bridge.js")),
    ("ext/class-names", include_str!("../../ext/class-names.js")),
    ("preload", include_str!("../../preload.js")),
];
pub const LYRICS_CSS: &str = include_str!("../../lyrics.css");
/// The `Spicetify` API for extensions, and what connects it to the web player
pub const SPICETIFY: [&str; 2] = [include_str!("../../vendor/spicetifyWrapper.js"), include_str!("../../ext/bootstrap.js")];

/// One script with a small require(), like Node's. It only runs `on` that origin (a JavaScript condition).
fn bundle(on: &str, start: &str, device: &str) -> String {
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        os => os,
    };
    let files: String = PAGE_CODE.iter().map(|(name, code)| format!("{}: (module, require, process) => {{\n{code}\n}},\n", json!(name))).collect();
    format!(
        "(() => {{
if (!({on})) return
const process = {}
const files = {{\n{files}}}
const loaded = {{}}
const require = path => {{
  const name = path.replace('./', '')
  if (!loaded[name]) files[name](loaded[name] = {{ exports: {{}} }}, require, process)
  return loaded[name].exports
}}
require('{start}')
}})()",
        json!({ "platform": platform, "deviceName": device })
    )
}

pub fn spotify(device: &str) -> String {
    bundle("location.origin === 'https://open.spotify.com'", "spotify", device)
}
pub fn store() -> String {
    bundle("true", "preload", "")
}

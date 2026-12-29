# Other people's work in spicytop

spicytop's own code is MIT licensed (`LICENSE`). It comes with, or is partly based on, the projects below, which keep their own licences.
Installed copies have all of these texts in their `licenses` folder (menu → spicytop → Licences).

| What | Licence | Used for |
|---|---|---|
| [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home) by Raymond Hill and contributors, with the filter lists in it (uBlock filters, EasyList, EasyPrivacy, Peter Lowe's list, URLhaus) | GPL-3.0: `vendor/ublock/LICENSE.txt` | Blocking ads and trackers |
| [Rustify](https://github.com/new-Sinote/Rustify) by the Rustify contributors | MIT: `vendor/LICENSE-rustify.txt` | Taking uBlock Origin Lite along as a pinned, checked download; the list of hosts and the permission rule in `privacy.js`; hiding Spotify's Premium buttons. In the Rust app also: loading the extension into WebView2, saving memory while minimised |
| [Spicetify](https://github.com/spicetify/cli) | LGPL-2.1: `vendor/LICENSE-spicetify.txt` | The `Spicetify` API for extensions and the list of class names. Source and changes: `vendor/README.md` |
| Rust app only: [Tauri](https://tauri.app) and about 250 other Rust libraries | Mostly MIT or Apache-2.0: `LICENSES-rust.txt` in the `licenses` folder, made by `scripts/rust-licences.js` | The app itself |
| Rust app only: [WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2) by Microsoft | BSD-style: `vendor/LICENSE-webview2.txt` | Connecting to Windows' browser engine |
| Electron app only: [Electron](https://github.com/castlabs/electron-releases) (castlabs' version) with Chromium | MIT and others: `LICENSE.electron.txt` and `LICENSES.chromium.html` in the app's folder | The app itself |

**uBlock Origin Lite** is not changed. `scripts/fetch-ublock.js` downloads the official release and copies files out of it as they are;
`vendor/ublock/SOURCE.txt` says which version and where its source is. `blocker-rules.js`, which reads the filter lists in the Electron app, is spicytop's own code. The Rust app comes with the whole extension on Windows, and on macOS with the lists converted to WebKit's format by `scripts/webkit-rules.js`.

**Not included, only downloaded while the app runs:** Widevine (from Google, under Google's terms), themes, snippets and extensions
(from their authors) and lyrics (from [LRCLIB](https://lrclib.net)).

spicytop is not affiliated with or endorsed by Spotify or any of these projects.

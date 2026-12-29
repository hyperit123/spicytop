# spicytop in Rust

spicytop for Windows and macOS, in the browser engine that these systems already have (WebView2 and WKWebView) instead of a Chromium of its own.
That makes the download 7 to 9 MB instead of about 120, and it needs no playback signature: the systems' engines have one.
Not for Linux: the engine there (WebKitGTK) has no DRM, so Linux has the Electron app in the main folder.

To see whether the DRM works on your computer: menu → **Test playback** adds a panel that says so while a song plays; choose it again to remove it.
On Windows, Alt opens the menu.

## What's in it

| | Windows | macOS |
|---|---|---|
| Login page first, device name, themes folder, store (themes, snippets, custom CSS), synced lyrics, shortcuts | yes | yes |
| Ads and trackers | yes, with uBlock Origin Lite itself | yes, with uBlock Origin Lite's lists in the system's own filtering |
| Extensions and theme scripts | yes | only ones that don't load code from elsewhere: Spotify's security policy can't be switched off there |
| Updates | downloads them, installs when you click | same |

It uses the same folder as the Electron app before it, so themes, snippets, extensions and settings carry over. The Spotify login doesn't.

## How it's made

- `src/main.rs`: window, menu, login, store view. `store.rs`, `lyrics.rs` and `updates.rs` are ports of the `.js` files with those names, `net.rs` does the
  downloads, `webview2.rs` is for Windows only and `webkit.rs` for macOS only. `replace-electron.nsh` lets the Windows installer replace the Electron version.
- The code for Spotify's page and the store is the Electron app's, unchanged. `src/page/electron.js` stands in for `require('electron')` there, and
  `src/page/spotify.js` does what Electron's main process did from the outside.
- `capabilities/`: Spotify's page can only ask for a few harmless things, other pages for nothing.

Building needs [Rust](https://rustup.rs) and Node.js. On Windows, from the main folder:

```bash
node scripts/fetch-ublock.js --all tauri/ublock
```
```bash
node scripts/rust-licences.js
```
```bash
cd tauri && npx @tauri-apps/cli@2 build
```

On macOS, this comes instead of the first one:

```bash
node scripts/fetch-ublock.js && node scripts/webkit-rules.js
```

`cargo test` runs the unit tests, and `scripts/smoke-rust.js` starts a build made with `--features smoke` and checks it.

# spicytop in Rust

The same spicytop, but in the browser engine that Windows and macOS already have (WebView2 and WKWebView) instead of a Chromium of its own.
That makes it a lot smaller, and it needs no playback signature: Windows' engine already has one. It installs next to the Electron app as **spicytop-rust**.

**Test version.** Not for Linux: the system engine there (WebKitGTK) has no DRM, so Linux stays on Electron.

## Try it

1. [Actions → Rust app](https://github.com/hyperit123/spicytop/actions/workflows/tauri.yml) → the newest run → Artifacts (you have to be signed in to GitHub). Unpack the zip.
   - Windows 10/11: run the installer. SmartScreen may warn: **More info → Run anyway**.
   - macOS: open the `.dmg` and drag the app to Applications. The first start needs System Settings → Privacy & Security → **Open Anyway**.
2. Log in and play a song. Menu → **Test playback** adds a panel that says whether the DRM really works; choose it again to remove it.
   On Windows, Alt opens the menu.

## What's in it

| | Windows | macOS |
|---|---|---|
| Login page first, device name, themes folder, store (themes, snippets, custom CSS), synced lyrics, shortcuts | yes | yes |
| Ads and trackers | yes, with uBlock Origin Lite itself | yes, with uBlock Origin Lite's lists in the system's own filtering |
| Extensions and theme scripts | yes | only ones that don't load code from elsewhere: Spotify's security policy can't be switched off there |
| Updates | tells you about a new version, doesn't install it | same |

Themes, snippets, extensions and settings are shared with the Electron app, if that's installed too. The Spotify login isn't.

## How it's made

- `src/main.rs`: window, menu, login, store view. `store.rs`, `lyrics.rs` and `updates.rs` are ports of the `.js` files with those names, `net.rs` does the
  downloads, `webview2.rs` is for Windows only and `webkit.rs` for macOS only.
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

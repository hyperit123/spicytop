# Tauri test

Would spicytop work as a Rust app that uses the browser engine Windows and macOS already have, instead of shipping Electron?
That depends on one thing: whether Spotify's DRM accepts that engine. This app only answers that. It has no themes, lyrics or store.

1. Get it: [Actions → Tauri test](https://github.com/hyperit123/spicytop/actions/workflows/tauri-test.yml) → the newest run → Artifacts
   (you have to be signed in to GitHub). Unpack the zip.
   - Windows 10/11: start the `.exe`. SmartScreen may warn: **More info → Run anyway**.
   - macOS: open the `.dmg`. The first start needs System Settings → Privacy & Security → **Open Anyway**.
2. Log in to Spotify and play a normal song (not an ad) for 30 seconds.
3. The panel in the top right gives the answer. Its text can be selected and copied.

Not for Linux: the system engine there (WebKitGTK) has no Widevine, so Linux stays on Electron.

Building it yourself needs [Rust](https://rustup.rs) and Node.js. In this folder:

```bash
npx @tauri-apps/cli@2 build
```

`--check <file>` tests what it can without a login, writes the results to that file and quits. `.github/workflows/tauri-test.yml` runs it on both systems.

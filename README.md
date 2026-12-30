# spicytop

A Vesktop-style desktop wrapper for the Spotify web player, with themes, extensions and synced lyrics.
Runs on Windows, macOS and Linux (x64 and ARM). Not on phones.

It's two apps with the same page code: on Windows and macOS a small [Rust app](tauri/README.md) that uses the browser engine the system already has,
and on Linux an Electron app, because the engine there can't play protected songs.

## Installers

Download from [Releases](https://github.com/hyperit123/spicytop/releases). This is a beta, so expect rough edges.

| System | File | First start |
|---|---|---|
| Windows 10/11 | `spicytop-…-win-x64.exe` (`-win-arm64` for ARM PCs) | SmartScreen may warn about an unknown publisher: **More info → Run anyway** |
| macOS 12 or newer | `spicytop-…-mac-arm64.dmg` (or `-x64`: they're the same) | System Settings → Privacy & Security → **Open Anyway** |
| Debian, Ubuntu, Mint | `spicytop-…-linux-amd64.deb` (or `-arm64`) | |
| Other Linux | `spicytop-…-linux-x86_64.AppImage` (or `-arm64`) | `chmod +x` it first |

- Those warnings are there because the app has no paid Microsoft/Apple certificate.
- **Updates:** from 0.0.3 on, spicytop checks these releases itself, shortly after it starts and then every 6 hours, and downloads
  a new one in the background. A green dot on the store button means it's ready: open the store and press **Restart to update**. Nothing is installed without that click.
  - The bottom of the store has **Check for updates** (also in the spicytop menu) and a switch for the automatic part.
  - Your login, themes and settings stay. The `.deb` asks for your password.
  - From 0.0.4 or older to 0.0.5 or newer on Windows and macOS, the app changes from Electron to Rust: themes, extensions and settings come along, but you log in to Spotify once more.
  - A copy that runs from source only tells you about a new version; `git pull` updates it.
- Linux: the first start downloads Widevine from Google (a few seconds) and restarts the app once after that.
- **Something not working?** Menu → spicytop → **Troubleshooting info…** shows what playback depends on.
  On Windows and Linux, press Alt to show the menu.

## Building

Pushing a tag like `v0.0.5-beta` builds everything on GitHub's machines, tests it and puts it in a draft release (`.github/workflows/release.yml`).
On your own computer: [tauri/README.md](tauri/README.md) for Windows and macOS, `npm run dist:linux` for Linux.

## Running the Electron app from source

Needs [Node.js](https://nodejs.org) 22.12 or newer. This is the Linux app, but it also runs on Windows and macOS:

```bash
npm install
```
```bash
npm start
```

- On Windows and macOS, songs skip after a few seconds until you sign it: Spotify only sends songs to a program file with a production Widevine (VMP) signature.
  That takes a free castlabs EVS account and Python 3. Set it up once (on Windows, type `py -3` instead of `python3`), then run `npm run vmp-sign`, and again whenever
  Electron is reinstalled or upgraded. If it says your login expired, use `reauth` instead of `signup`.

  ```bash
  python3 -m pip install --upgrade castlabs-evs
  ```
  ```bash
  python3 -m castlabs_evs.account signup
  ```
- `npm run smoke` starts the app with an empty profile and checks the login page, the web player without an account (`--no-login`), Widevine, shortcuts, store and DRM licence. No Spotify login needed.
  `npm run smoke -- <path to the app>` does the same for a finished build.
- `.github/workflows/build.yml` builds the Linux packages, starts them and tries an update from 0.0.4 (Actions tab → Build → Run workflow, or a pull request). `tauri.yml` does the same for Windows and macOS.
  `test-release.yml` installs the published release files on Windows, macOS and Linux and starts them.
- pnpm works too; `pnpm-workspace.yaml` allows Electron's build script, which pnpm blocks by default.

**Mac app for development (Electron):** `npm run mac-app` builds `dist/spicytop.app`, which runs this folder's code, so code changes need no
rebuild. Open it with `npm run app`. Rebuild after moving this folder or after re-installing / re-signing Electron
(run `npm run vmp-sign` first). The first launch may ask for Keychain access to "spicytop Safe Storage": allow it,
or you'll be logged out of Spotify.

**Icon:** `assets/icon.svg` (original artwork); `npm run icons` renders `icon.png`, `icon.ico` and `assets/linux/` from it.

On Linux, playback uses Widevine through [castlabs Electron](https://github.com/castlabs/electron-releases). Windows and macOS bring their own DRM.

## Features

- **Spotify Connect name:** this player shows up as "spicytop (<your computer's name>)" on your other devices and in the Connect menu.
- **Synced lyrics** (built in, no extension needed): the two-notes button at the start of the player bar's buttons (right side), or Ctrl+Shift+L (⇧⌘L on macOS).
  While it's open, Spotify's own lyrics button is greyed out, and opening it closes the store.
  Opens over the centre area: lines highlight in time with the song, click a line to jump there, scroll to look around
  (auto-scroll resumes after a few seconds). Esc, X or opening any page (Home, a playlist, search, …) closes it. Lyrics come from [LRCLIB](https://lrclib.net), a free open
  lyrics database (no account); songs it doesn't have show "No lyrics found", unsynced ones show as plain text.
- Themes: `.css` files in the themes folder (menu → spicytop → Open themes folder). Ctrl+R (⌘R on macOS) reloads.
- Logged out, spicytop opens on Spotify's login page instead of the web player's preview. Themes and extensions stay off that page.
- Spotify's "Install App", "Download" and "Open in Desktop app" buttons are gone, and the top bar has back and forward buttons.
- **Ads and trackers** are blocked with [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home)'s filter lists, on Spotify Free and Premium. Audio ads become a second of silence.
  On macOS, some of them still play: they come from the same addresses as songs.
  Spotify can change how it serves ads at any time, so some may get through. The switch is at the bottom of the store: turn it off if something stops loading or playing.
  Blocking ads is against Spotify's terms, and Spotify can act against accounts that do it.
- **Privacy:** spicytop collects nothing itself. Pages don't get the camera, microphone, location or notifications, and links to other sites open in your normal browser.
- Store: the bag button in the top bar (next to Home), Ctrl+Shift+S (⇧⌘S on macOS), or `npm start -- --store` opens it over Spotify's centre area (the library, top bar, Now Playing panel and player stay usable); Esc or the X closes it. It browses the Spicetify Marketplace catalog. Themes (one active at a time, with colour scheme picker) and CSS snippets apply live. State is kept in `store/` under the app's userData folder, separate from your themes folder.
  - **Custom CSS** tab: write your own snippets, switch them on/off, edit, delete.
  - The active colour scheme also colours the parts a theme's own CSS misses (top bar, buttons, text, player bar), the store and the lyrics view.
  - Spicetify themes are written for the desktop app's class names. `spicetify-css.js` translates them to the web player's, using Spicetify's own list (`vendor/css-map.json`, refreshed once a day).
  - Many themes also have a script (`theme.js`). It stays off until you press **Turn script on** next to the active theme: it's the author's code running in your Spotify session, so the same warning as for extensions applies. A few themes (SpoTUI, AmbientGlass, PioneerVFD, Appletify) are hardly usable without it.
  - A few themes don't fit the web player, with or without a script (WMPotify, Pocket).
  - Theme/extension lists come from GitHub's search API, unauthenticated: ~10 searches/min.
- **Extensions** tab (experimental): Spicetify extensions such as Spicy Lyrics. They are other people's code running inside your Spotify session, so only install ones you trust.
  - Needs Spicetify's wrapper (`vendor/`, LGPL-2.1) plus `ext/bootstrap.js`, which finds the web player's internals at runtime instead of patching Spotify's code like the desktop CLI does. Some of the `Spicetify` API is missing on the web player, so not every extension will work.
  - macOS: only extensions that don't load code from elsewhere work, because Spotify's Content-Security-Policy can't be removed there. That leaves out Spicy Lyrics, for one.
  - While an extension is enabled, Spotify's Content-Security-Policy is removed from the page (extensions load code and call APIs from other hosts), and CORS headers are rewritten for requests the Spotify page makes to other public https hosts (extension backends usually only allow Spotify's desktop origin). Turning every extension off restores both. The same goes for a theme's script.
  - Spicy Lyrics installs and its UI shows up, but its lyrics API (api.spicylyrics.org) answers "Request blocked" to the web player, so no lyrics load. That's the service refusing the client, nothing to fix here. Other extensions depend on their own backends; only Spicy Lyrics was tried.
  - Installing the first one, or turning any off, reloads Spotify (playback stops). Custom apps (`spicetify-apps`) aren't supported.
- Modding Spotify likely breaks its ToS.

## License

spicytop is MIT licensed, see [LICENSE](LICENSE). `vendor/spicetifyWrapper.js` is Spicetify's code under the
LGPL-2.1 ([vendor/LICENSE-spicetify.txt](vendor/LICENSE-spicetify.txt), source and changes in [vendor/README.md](vendor/README.md)).
The ad and tracker lists are uBlock Origin Lite's (GPL-3.0), and some ideas and code come from Rustify (MIT). [THIRD-PARTY.md](THIRD-PARTY.md) lists everything.
Themes, snippets, extensions and lyrics are downloaded at runtime and stay under their own authors' terms.
Not affiliated with or endorsed by Spotify.

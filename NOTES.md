# Status notes (2026-12-22)

## Done
- Store overlay covers only Spotify's centre area (`<main>`), tracked every 300 ms while open (`store-view.js`).
- Store button: Home-style round button right next to Home (`spotify-preload.js`).
- Store tabs: Themes, Snippets, Custom CSS, Extensions.
- Extensions: Spicetify wrapper (`vendor/`, patched for the web player) + `ext/bootstrap.js` (finds the web player's platform at runtime, shims `showNotification` / `CosmosAsync`). Loader in `ext-host.js`.
  While an extension is on: page CSP removed, and CORS headers rewritten for the page's requests to other public https hosts.

## Windows and Linux with Electron (2026-12-29; Windows and macOS up to 0.0.4)
- **Why Windows didn't work:** no signed Windows build existed. The VMP signature (`<exe>.sig`) covers the .exe itself, `vmp-sign` called
  `python3` (on Windows usually a Microsoft Store stub), and the only packager was the Mac shell script. castlabs releases from
  December 2026 on, ours included, ship without any signature, so an unsigned start always fails.
- `electron-builder.cjs` (as `.js`, Windows ran the config itself instead of the command) + `scripts/vmp.js` now build and sign everything from one Mac. Signing runs in `afterSign` on Windows (after the
  icon/name edit) and `afterPack` on macOS (before code signing). `disableAsarIntegrity` keeps the .exe identical between code changes,
  so EVS answers from its local cache instead of a 240 MB upload. Don't set fuses: EVS only signs builds with castlabs' fixed set.
- App fixes: single-instance lock (a second copy fights over the shared profile; macOS prevents that by itself), AppUserModelID, dark title bar,
  shortcuts caught in `before-input-event` (the window menu doesn't get keys from the store view), Chrome user agent app-wide,
  BOM-safe themes, themes seeded without `cpSync` (can't read the asar), setup/offline page (`status.html`), Widevine retry dialog.
- Linux loads Widevine only at startup, so `playback.js` restarts the app once after the first install.
  Electron sets `CHROME_DESKTOP` in its own environment, and a copy that inherits it crashes on startup while the sandbox is on
  (seen on Ubuntu, Electron 45.5.0), so that is removed first. With `--no-sandbox` it doesn't show, so CI tests the installed app.
- `playback.js` warns when the build is unsigned or the licence server answers 403, and makes the Troubleshooting info text.
- `scripts/smoke.js` tests a build with a temporary profile, including the licence from castlabs' VMP Lab. DevTools key events don't
  trigger app shortcuts, so it sends them from the main process over `--inspect`.
- Tested on macOS: source, `dist/spicytop.app`, and the Windows/Linux code paths with `process.platform` faked.
- Tested on real machines by `.github/workflows/`: `build.yml` (own Linux builds), `tauri.yml` (Windows and macOS) and `test-release.yml` (the published files).

## Updates (`updater.js`, 2026-12-29)
- Same flow as DashHub: background check and download, then "Restart to update". DashHub uses Tauri's updater; the Electron counterpart
  (electron-updater) needs a paid Apple certificate on macOS, hence our own.
- It reads the GitHub releases API, because `/releases/latest` leaves out prereleases. Only the numbers in the tag count, so **every release needs a
  higher number**: `v0.0.3-beta` → `v0.0.3` is not an update.
- It picks the file by the end of its name. Renaming the installers (`artifactName`) cuts off every installed copy. A release without a file for a system is skipped there.
- The file must match the SHA-256 that GitHub lists. That catches damaged downloads, not someone who controls the GitHub account; DashHub signs its updates with a separate key for that.
- Per system: NSIS `--updated /S --force-run`; macOS swaps the .app (the old one stays as `.spicytop-old.app` until the new one has run for 15 s);
  AppImage is replaced in place; .deb through `pkexec apt-get`.
- `restart.js` replaces `app.relaunch()`: on Linux the copy that one starts has "no new privileges", so `pkexec` and mounting an AppImage fail in it.
  It also closes inherited files, or the new copy holds on to the old one's open ports.
- The Windows installer takes 10-30 s (about a minute on GitHub's ARM machine), mostly because it starts PowerShell a few times. It shows its progress window.
  With the extra `PSModulePath` folders of GitHub's machines it took 8 minutes on ARM, so `update-test.js` starts the app with the normal ones.
- `original-fs`, because Electron's `fs` treats the `app.asar` in the new version as a folder.
- Tested for real: a build calling itself 0.0.1 updated to the public 0.0.2 on macOS, Linux and Windows, and kept its cookies (macOS). Offline, rate limit, wrong or changed file,
  lost connection and a write-protected folder all leave the old version running (macOS).
- `scripts/update-test.js <app>` lets an installed older copy update to the newest release. `test-update.yml` does that with the published 0.0.4 on
  Windows, macOS and Linux (x64 and ARM, .deb and AppImage), by hand or after each release.

## Login page and "get the app" buttons (0.0.4, 2026-12-29)
- Every "get the app" button in the web player hangs on one value, `preferredAppToInstall`, which is "none" when the page runs as an installed
  app. So `spotify-preload.js` answers `matchMedia('(display-mode: standalone)')` with yes. That works in every language, and:
  - adds Spotify's back/forward buttons, and removes the Friends button (without the desktop app it only opens a "get the app" popup);
  - leaves 135 px for window buttons on Windows, hidden by `ownCss` in `main.js`;
  - makes the player call itself `…;desktopinstall`. The device request is changed back to `…;desktop`, so nothing changes for playback.
- `login.js`: without an `sp_dc` cookie it opens accounts.spotify.com instead of the web player. Page and server navigations into the web player are
  stopped and go through the same check, which reads the cookie at that moment. If the preview shows up anyway (its "Log in" button exists),
  the preload reports it. Spotify's server itself drops a login it no longer accepts and sends us to the login page.
- No theme CSS or extensions on the login page: CSS can leak what's typed in a field.
- `--no-login` shows the web player without an account, for `scripts/smoke.js`.
- Not tested: a real login and logout from start to finish (needs someone's password).

## Ads, trackers and privacy (2026-12-29)
- uBlock Origin Lite itself doesn't run in Electron 45: its service worker stops at the missing `chrome.commands`, and there is no `declarativeNetRequest`
  either, so it loads but blocks nothing. `blocker-rules.js` applies its rule files instead, `blocker.js` connects that to `webRequest.onBeforeRequest`.
- `npm install` boils the lists down to `vendor/ublock/spotify.txt`: only rules that can apply to Spotify's pages, sorted by domain, so a request looks up its
  few rules instead of going through all of them (10 ms to load and 0.02 ms per request; it was 64-173 ms and 0.3 ms). Compared with the plain way on 77,000 requests: same answers.
- Only one `onBeforeRequest` listener can exist per session. Anything else that needs it has to go through `blocker.js`.
- Left out: rules that change headers or remove tracking parameters, and hiding elements.
- Audio ads load as `media` and songs through `fetch`, and the lists rely on that difference. If Spotify ever plays songs as plain `media` (on macOS it does, see below), they turn into
  a second of silence: switch the blocker off to check. `npm run test-blocker` has the addresses that must get through; add new ones there.
- `redirectURL` can't be a `data:` address; a custom scheme works, with `bypassCSP` because of Spotify's own policy.
- Not tested: a real ad on a Spotify Free account.
- Electron grants every permission by default. `privacy.js` allows only what playback, full screen and copying need.

## Rust app (`tauri/`, 2026-12-29)
- Why: smaller, and WebView2 already has a playback signature. Linux stays on Electron because WebKitGTK has no DRM.
- Both apps share the page code: `page-css.js`, `theme-bridge.js`, `ext/`, `store/`, the preload scripts. `tauri/src/page.rs` bundles them with a small `require`.
  A change there needs both tests: `npm run smoke` and `scripts/smoke-rust.js`.
- Spotify's security policy refuses Tauri's `ipc:` addresses. The page's `fetch` turns them down at once, so Tauri goes back to `postMessage`.
- What a page may ask for is in `tauri/capabilities/`: Spotify's page gets `page`, the store gets `store`, the login page nothing.
- Windows: uBlock Origin Lite is loaded as a real extension. While a Spicetify extension is on, Spotify's security policy is off (`Page.setBypassCSP`).
- macOS: `scripts/webkit-rules.js` turns the lists into rules for WebKit's own filtering (`WKContentRuleList`). About 114,000; the limit is 150,000.
  Reading them in takes a few seconds, once per version. WebKit can block but not replace, so the page puts the silence in place of audio ads
  (`audioAds` in `tauri/src/page/spotify.js`). Checked with WebKitGTK, which has the same engine: `scripts/test-blocker.js`'s addresses all come out right.
- macOS: Spotify plays songs as plain `media` there, from addresses that audio ads also come from (`/audio/` on scdn.co, spotifycdn.com and akamaized.net).
  The lists' rules for those stopped every song in 0.0.5, which was taken back within minutes. `webkit-rules.js` leaves them out, so those ads play, and it
  refuses to make rules that block something Spotify needs. `smoke-rust.js` checks the same in the app.
- macOS: the security policy can't be switched off.
- macOS: the page's view also lies under the title bar, and macOS moves its content down. Tauri's `set_bounds` doesn't know that, so `webkit::place`
  places the store. Look at the screenshot in the Actions log too: a check that measures from the same wrong spot agrees with it.
- Windows: never disable, enable or load uBlock Origin Lite while a page is open. Once Chromium has put its background part to sleep (30 seconds),
  disabling it stopped all of Spotify's requests for good. So the switch uses uBlock's own "no filtering" setting, through a hidden page of its own. That only counts for pages opened
  after it, so an extra rule lets everything through until the app closes.
- To check the Mac code on Linux: `cargo check --target x86_64-apple-darwin`, with `CC_x86_64_apple_darwin` set to a script that only creates the output file.
- WebKitGTK shows its own error page when a load fails, and the webview then gives the address that failed. Ask the page (`location`) instead.
- It uses the Electron app's data folder, so themes and extensions carry over.
- On a Mac, Tauri's icon list only takes sizes that exist in an `.icns`: no 1024 px PNG at normal scale.
- Not tested: a real login and a real song.

## From Electron to Rust on Windows and macOS (0.0.5)
- The Rust app's files have the names that the old updater looks for, so 0.0.4 installs it like any update. Keep those names (`tauri.yml`), and `spicytop.app` as the name inside the `.dmg`.
- macOS: the old updater swaps the app itself, nothing special needed. Both Mac files are the same universal app.
- Windows: the old updater starts the installer with `--updated`, which Tauri's installer doesn't know. `tauri/replace-electron.nsh` starts it again with `/P /R` (only a
  progress window, then start the app), and runs the old uninstaller first. That one waits for the old app to close, and keeps `%APPDATA%\spicytop`.
- The new app removes what Chromium kept in that folder (its cache and Widevine), 15 seconds after a start.
- `tauri/src/updates.rs` is `updater.js` in Rust. On Windows it starts its own installer with `/P /R /UPDATE`.
- Testing an update before it's published: `scripts/fake-github.js` makes a test machine believe it's GitHub. `tauri.yml` updates a real 0.0.4 and an older
  Rust build with it on every kind of machine; `build.yml` does that for Linux.
- Releases: push a tag, `release.yml` builds, tests and makes a draft. Linux needs no EVS signature, so nothing needs a Mac or a castlabs account any more.

## How heavy is it? (measured on GitHub's machines, web player without an account)
| | page opens | Spotify shown | own memory |
|---|---|---|---|
| Linux, Electron 0.0.4 (3 machines) | 199-260 ms | 1.0-1.2 s | 533-538 MB |
| Linux, Electron 0.0.5 (same machines) | 209-273 ms | 1.1-1.3 s | 480-524 MB |
| Windows, Electron (2 runs) | 158-216 ms | 1.0-1.2 s | 278-300 MB |
| Windows, Rust (2 runs) | 358-507 ms | 1.7-2.0 s | 303-375 MB |

- `scripts/measure.js` does this. Two runs of the same thing easily differ by 50 MB or 0.2 s, so only compare apps that took turns on the same machine. macOS wasn't measured.
- The Rust app isn't lighter while it runs: WebView2 is Chromium too, and it runs all of uBlock Origin Lite. What it saves is the download (7-9 MB instead of about 120) and the signature.
- Linux has about 73 MB of drawing without a graphics card in it, which a normal PC doesn't have, and 81 MB for Widevine's own process.
- Tried on Linux, with nothing to show for it: keeping compiled code sooner (`v8CacheOptions`), `session.preconnect`, `--js-flags=--optimize-for-size`, no spare page process,
  the network in the main process, and asking Chromium to give memory back (5-10 MB).
- No other engine for Linux: the CEF builds have no AAC, and WebKitGTK has no Widevine.
- The store's page goes away a minute after it's closed (`store-view.js`), unless there's unsaved CSS in it.

## Memory while someone uses it (2026-12-30, GitHub's machines, `THEME=hazy USE=4 node scripts/measure.js`, web player without an account)
Goal: at most 500 MB with a theme on, and steady. 4 minutes of opening playlists, albums and artists:
| | most | moves by |
|---|---|---|
| Linux before | 626-656 MB | 198-215 MB |
| Linux with `memory.js` | 474-490 MB | 56-75 MB |
| Windows | 378-421 MB | 124-185 MB, mostly down: Windows takes back what isn't used |
| macOS | 520-600 MB | 180-236 MB |

- Themes aren't what costs memory: without one it's the same, give or take 20 MB. It's Spotify's page growing: images and compiled code of pages that were left.
- Linux: `memory.js` clears that as soon as the page has grown. It takes both `webFrame.clearCache()` and the debugger's memory pressure; either one alone still ends at 508-608 MB.
  Buffered audio stays (tried with MediaSource, not with a real song). Theme CSS also went into the page twice; now only `@import` and `@font-face` do.
- Tried on Linux: `--enable-low-end-device-mode` (515 MB), a smaller GPU limit, smaller young heap, no back/forward cache (619-632 MB).
- macOS: clearing WebKit's memory cache or collecting garbage gives back 1 MB. Its low-memory test signal (`notifyutil -p org.WebKit.lowMemory`) gives back 110-130 MB, but goes to
  every app with web pages in it. One for our own pages only (`_sendMemoryPressureEventToWebProcessesForTesting:`) is in WebKit's source, not in macOS 26 yet. Suspending the page stops media from loading.

## Open bugs

### Audio cuts out / songs skip: CAUSE FOUND (2026-12-23, macOS)
- `widevine-license/v1/audio/license` answers **403** for every track; the player plays the clear lead for a few seconds,
  then moves on to the next track, which fails the same way. Seen with CDP on a local-device play.
- Cause: the castlabs build is only VMP-signed for development; Spotify's production license server rejects it.
  Fix: production VMP signing via castlabs EVS (`npm run vmp-sign`, see README). Verified 2026-12-23 after signing
  ("streaming" signature): license 200, key `usable`, a track played 0:00 → 0:22 without skipping (Spicy Lyrics on).
- Also found: the Electron binary was missing (pnpm skipped Electron's postinstall). `pnpm-workspace.yaml` now allows it.
- The CORS theory below was wrong (audio CDN is `audio-fa-tls13.spotifycdn.com`, `acao=*`, untouched).

### (old) Audio cuts out after ~12 s / songs skip
- Reported: it skips 5 times. (Several skips in a row fits the web player moving on after each track fails to play,
  i.e. an audio/DRM fetch failure, more than random skipping.)
- Suspected cause: the CORS rewrite in `ext-host.js` also hit Spotify's audio CDN responses (`*.akamaized.net` isn't on the
  Spotify-host list) and replaced their `Access-Control-Expose-Headers` with `*`, which can hide `Content-Range` from the player.
- Changed: the rewrite now only touches responses whose `Access-Control-Allow-Origin` would block the page; responses that
  already allow it (`*` or `https://open.spotify.com`) are left untouched.
- Not tested: when checked, playback was on another Spotify Connect device, so local playback in spicytop wasn't exercised.
  Widevine EME check in the page: OK.
- Next:
  1. Play a song with spicytop itself as the device (Connect menu, bottom right), Spicy Lyrics on. Does it still stop at ~12 s?
  2. If yes: turn Spicy Lyrics off (store, Extensions tab; Spotify reloads) and retry. Fixed means it's still the extension
     path (CSP/CORS/wrapper); not fixed means a castlabs/Widevine problem (look at VMP signing via castlabs EVS).
  3. Watch with `npx electron . --remote-debugging-port=9222` and log the audio requests' status/CORS headers and the
     player position (a CDP script, as during development). Close the port again afterwards (`npm start`).

### Branding (2026-12-23)
- Connect device name: `spotify-preload.js` rewrites `device.name` in `POST /track-playback/v1/devices` (fetch/XHR hook
  in the main world via `contextBridge.executeInMainWorld`) to "spicytop (<ComputerName>)" (`scutil --get ComputerName`,
  from main.js over sync IPC). The local picker's hardcoded "This web browser" text is relabelled too (English UI only).
  Verified: registration body and the Connect panel show the new name.
- `scripts/make-mac-app.sh` -> `dist/spicytop.app`: copy of Electron.app, CFBundleName/DisplayName "spicytop",
  CFBundleIdentifier `app.spicytop`, icns from assets/icon.png, `Resources/app` launcher requiring this folder's main.js,
  outer bundle re-signed ad hoc (not --deep). The VMP sig lives in Electron Framework, untouched: EVS verify-pkg says valid,
  and playback (license 200) works in the app. `codesign --verify --deep --strict` complains about Electron Framework's
  resources, but the stock castlabs Electron.app does the same.
- `npm start` also sets the fire icon in the Dock (`app.dock.setIcon`); the name there stays "Electron" (bundle plist).
- Lyrics CSS uses !important + extra specificity for sizes because themes like "text" force font-size on `*`.

### Store -> Home got stuck (fixed 2026-12-23)
- Clicking Home (or a library item) left the store view on top, so nothing seemed to happen, above all when already on Home.
- Now: the store closes when Spotify's path changes (`did-navigate-in-page`, not reloads), and when Home or search is
  clicked/focused (`store:closeFromPage` from `spotify-preload.js`). Player controls leave it open. `fit()` no longer
  falls back to covering the whole window (top bar included) once it has had real bounds. Tested with CDP, all 5 flows OK.

### Built-in lyrics (added 2026-12-23)
- Our button is a copy of Spotify's lyrics button, which is greyed out while ours are open. When Spotify redrew the player bar in that
  state, the new copy stayed greyed out and unclickable. So the copy drops `style`, `disabled` and `aria-disabled`.
- Any page that opens takes over: `currententrychange` closes the lyrics when the path changes, and `opensCurrentPage()` handles clicks on the page that's already open
  (Home, search, the same playlist in the library), which don't navigate. The store closes on those clicks too.
- `lyrics.js` (main: LRCLIB `/api/get`, then `/api/search` fallback, in-memory cache), `lyrics.css`, view in `spotify-preload.js`.
- Track from `navigator.mediaSession.metadata`; position from the progress slider's `value` *attribute* (exact ms; the
  `.value` property snaps to the 5 s step), extrapolated between its ~1 s updates. Seek = set value with step="any" + input/change events.
- Tested on "Die For You" (Joji): sync, gap dots, click-to-seek all OK. Not tested: playback on another Connect device,
  non-English UI, very long titles.

### Spicy Lyrics shows no lyrics (won't fix)
- Its API (`api.spicylyrics.org/query`) answers 418; its own notice says "Client check: required, no pass". The service only
  accepts Spotify's desktop client. Getting past that would mean impersonating the desktop app, so this is left alone.
- Its UI loads fine (playbar button, fullscreen, Now Playing card). It also throws its own `setContent` TypeError.
- Spicy Lyrics is still installed and ON. It loosens CSP/CORS while on, so turn it off if it stays broken.
- Untried alternatives in the Extensions tab: Beautiful Lyrics, Lyrics Plus, etc.

## Known noise (harmless)
- `No registration was found for token 'Cosmos'`: the wrapper's Cosmos proxy, not on the web player.
- 404s on `timesynced-text-distribution/.../spotify:episode:*`: Spotify's own, episodes without transcripts.

## Spicetify themes and snippets on the web player (2026-12-29)
- Their CSS uses Spicetify's readable class names, which only exist in a desktop app patched by its CLI. `spicetify-css.js` turns each name into
  `:is(.name, .every-known-hash, :where(<stable selector>))`, which still weighs one class. The hashes come from `vendor/css-map.json`;
  the stable selectors (table `WEB`) cover parts whose hash differs on the web player. Only add names there whose element still exists on desktop.
- On a playlist page the rules of the 91 most popular themes that match something went from 5% to 17%, snippets from 8% to 47%. The rest is for other
  pages, states and old Spotify versions, so 100% isn't the goal.
- `compat()` handles themes that lay out the page grid themselves: the web player has an extra `top-banner` row that they don't know.
- Themes leave room for the window buttons that Spotify's own window has inside the page on Windows and macOS: Hazy an empty strip of 68 px and a
  light box in the corner, others alike. spicytop has a normal title bar, so theme CSS and scripts always see the Linux layout (`FRAME`), and
  `compat()` takes back a tall padding above the top bar.
- Some themes are one `@import` of the real CSS (Hazy, from jsDelivr). The store fetches that when it installs the theme and once a day after that
  (`theme-imports.json`), so that it gets translated like other CSS. Before, most of Hazy's rules matched nothing.
- `npm run test-css` checks all of this without starting the app; `scripts/themes.js` looks for strips and boxes on the real page.
- Theme scripts are opt-in (`setThemeScripts`) and run through `ext-host.js`. There `document.querySelector` etc. understand the readable names too.
- `themes/example.css` used to force a dark green background over every theme on each new install. It only has comments now, and `loadThemes` skips the old one.
- `SPICYTOP_THEMES=1 npm run smoke` tries the most popular themes and all snippets; so does the Build workflow with `themes` ticked.
- Broken without their script: SpoTUI, AmbientGlass, PioneerVFD, Appletify. Broken either way: Pocket (old layout), WMPotify (no top bar). Script has a syntax error: ktnaOS.
- Chromium keeps painting the last theme's shadows on the player buttons, so `applyCss` redraws the player bar.

## Theme consistency
- Cause 1: `insertCSS` ranks below the page's own stylesheets, so themes lost every specificity tie to Spotify. `applyCss` now also adds the CSS as adopted stylesheets, which rank above. `insertCSS` stays because adopted sheets ignore `@import`.
- Cause 2: the Spicetify CLI rewrites Spotify's CSS to read `--spice-*`; the web player can't be patched, so Spotify's own colour variables kept their defaults. `theme-bridge.js` maps them onto the active scheme, and fills in keys a scheme leaves out. It goes in before the theme, so the theme wins.
- Hard-coded Spotify colours are matched by `data-testid`/id, never by hashed class names. Don't paint all children of the frame: some are invisible full-size layers that then hide the page.
- Text on cover art, coloured headers and Browse tiles stays white on purpose.
- When testing with `document.adoptedStyleSheets`, restore from `window.__spicytopSheets`: the getter returns a live list, not a copy.

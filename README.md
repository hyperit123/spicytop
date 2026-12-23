# spicytop

Test version of a Vesktop-style desktop wrapper for the Spotify web player.

```bash
npm install
npm start
```

**Icon:** `assets/icon.svg` (original artwork); `npm run icons` renders `icon.png` + `icon.ico` from it.

**Mac app:** `npm run mac-app` builds `dist/spicytop.app` (name "spicytop" in the Dock, menu bar and Cmd+Tab, fire icon).
Open it with `npm run app` or double-click it; drag it to the Dock to keep it there. It runs this folder's code, so
code changes need no rebuild. Rebuild after moving this folder or after re-installing / re-signing Electron
(run `npm run vmp-sign` first). The first launch may ask for Keychain access to "spicytop Safe Storage": allow it,
or you'll be logged out of Spotify.

- Playback needs Widevine, via [castlabs Electron](https://github.com/castlabs/electron-releases). Untested on Linux.
- **macOS/Windows: the Electron binary must be VMP-signed with a free castlabs EVS account**, or Spotify's license server
  answers 403 and every track stops after a few seconds / skips. The stock castlabs build only has a development signature.
  Once (quit spicytop first):
  ```bash
  python3 -m pip install --upgrade castlabs-evs
  python3 -m castlabs_evs.account signup   # or: reauth
  npm run vmp-sign
  ```
  Re-run `npm run vmp-sign` after every reinstall/upgrade of Electron.
- pnpm blocks dependency build scripts by default; `pnpm-workspace.yaml` allows Electron's, which downloads the binary.
- **Spotify Connect name:** this player shows up as "spicytop (<your computer's name>)" on your other devices and in the Connect menu.
- **Synced lyrics** (built in, no extension needed): the two-notes button at the start of the player bar's buttons (right side), or Ctrl+Shift+L.
  While it's open, Spotify's own lyrics button is greyed out, and opening it closes the store.
  Opens over the centre area: lines highlight in time with the song, click a line to jump there, scroll to look around
  (auto-scroll resumes after a few seconds), Esc or X closes. Lyrics come from [LRCLIB](https://lrclib.net), a free open
  lyrics database (no account); songs it doesn't have show "No lyrics found", unsynced ones show as plain text.
- Themes: `.css` files in the themes folder printed at startup. Ctrl+R reloads.
- `themes/hide-install-app.css` hides the "Install App" button (seeded on first run only; copy it into an existing themes folder by hand).
- Store: the bag button in the top bar (next to Home), Ctrl+Shift+S, or `npm start -- --store` opens it over Spotify's centre area (the library, top bar, Now Playing panel and player stay usable); Esc or the X closes it. It browses the Spicetify Marketplace catalog. Themes (one active at a time, with colour scheme picker) and CSS snippets apply live. State is kept in `store/` under the app's userData folder, separate from your themes folder.
  - **Custom CSS** tab: write your own snippets, switch them on/off, edit, delete.
  - The active colour scheme also colours the parts a theme's own CSS misses (top bar, buttons, text, player bar), the store and the lyrics view.
  - Themes get their `user.css` + `color.ini` only; `theme.js` is ignored, so JS-heavy themes (e.g. Dribbblish) look partial.
  - Theme/extension lists come from GitHub's search API, unauthenticated: ~10 searches/min.
- **Extensions** tab (experimental): Spicetify extensions such as Spicy Lyrics. They are other people's code running inside your Spotify session, so only install ones you trust.
  - Needs Spicetify's wrapper (`vendor/`, LGPL-2.1) plus `ext/bootstrap.js`, which finds the web player's internals at runtime instead of patching Spotify's code like the desktop CLI does. Some of the `Spicetify` API is missing on the web player, so not every extension will work.
  - While an extension is enabled, Spotify's Content-Security-Policy is removed from the page (extensions load code and call APIs from other hosts), and CORS headers are rewritten for requests the Spotify page makes to other public https hosts (extension backends usually only allow Spotify's desktop origin). Turning every extension off restores both.
  - Spicy Lyrics installs and its UI shows up, but its lyrics API (api.spicylyrics.org) answers "Request blocked" to the web player, so no lyrics load. That's the service refusing the client, nothing to fix here. Other extensions depend on their own backends; only Spicy Lyrics was tried.
  - Installing the first one, or turning any off, reloads Spotify (playback stops). Custom apps (`spicetify-apps`) aren't supported.
- Modding Spotify likely breaks its ToS.

## License

spicytop is MIT licensed, see [LICENSE](LICENSE). `vendor/spicetifyWrapper.js` is Spicetify's code under the
LGPL-2.1 ([vendor/LICENSE-spicetify.txt](vendor/LICENSE-spicetify.txt), source and changes in [vendor/README.md](vendor/README.md)).
Themes, snippets, extensions and lyrics are downloaded at runtime and stay under their own authors' terms.
Not affiliated with or endorsed by Spotify.

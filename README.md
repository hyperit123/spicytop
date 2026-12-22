# spicytop

Test version of a Vesktop-style desktop wrapper for the Spotify web player.

```bash
npm install
npm start
```

- Playback needs Widevine, via [castlabs Electron](https://github.com/castlabs/electron-releases). Untested on Linux.
- Themes: `.css` files in the themes folder printed at startup. Ctrl+R reloads.
- `themes/hide-install-app.css` hides the "Install App" button (seeded on first run only; copy it into an existing themes folder by hand).
- Store: the bag button in the top bar (next to Home), Ctrl+Shift+S, or `npm start -- --store` opens it over Spotify's centre area (the library, top bar, Now Playing panel and player stay usable); Esc or the X closes it. It browses the Spicetify Marketplace catalog. Themes (one active at a time, with colour scheme picker) and CSS snippets apply live. State is kept in `store/` under the app's userData folder, separate from your themes folder.
  - **Custom CSS** tab: write your own snippets, switch them on/off, edit, delete.
  - Themes get their `user.css` + `color.ini` only; `theme.js` is ignored, so JS-heavy themes (e.g. Dribbblish) look partial.
  - Theme/extension lists come from GitHub's search API, unauthenticated: ~10 searches/min.
- **Extensions** tab (experimental): Spicetify extensions such as Spicy Lyrics. They are other people's code running inside your Spotify session, so only install ones you trust.
  - Needs Spicetify's wrapper (`vendor/`, LGPL-2.1) plus `ext/bootstrap.js`, which finds the web player's internals at runtime instead of patching Spotify's code like the desktop CLI does. Some of the `Spicetify` API is missing on the web player, so not every extension will work.
  - While an extension is enabled, Spotify's Content-Security-Policy is removed from the page (extensions load code and call APIs from other hosts), and CORS headers are rewritten for requests the Spotify page makes to other public https hosts (extension backends usually only allow Spotify's desktop origin). Turning every extension off restores both.
  - Spicy Lyrics installs and its UI shows up, but its lyrics API (api.spicylyrics.org) answers "Request blocked" to the web player, so no lyrics load. That's the service refusing the client, nothing to fix here. Other extensions depend on their own backends; only Spicy Lyrics was tried.
  - Installing the first one, or turning any off, reloads Spotify (playback stops). Custom apps (`spicetify-apps`) aren't supported.
- Modding Spotify likely breaks its ToS.

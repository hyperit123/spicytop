# Status notes (2026-12-22)

## Done
- Store overlay covers only Spotify's centre area (`<main>`), tracked every 300 ms while open (`store-view.js`).
- Store button: Home-style round button right next to Home (`spotify-preload.js`).
- Store tabs: Themes, Snippets, Custom CSS, Extensions.
- Extensions: Spicetify wrapper (`vendor/`, patched for the web player) + `ext/bootstrap.js` (finds the web player's platform at runtime, shims `showNotification` / `CosmosAsync`). Loader in `ext-host.js`.
  While an extension is on: page CSP removed, and CORS headers rewritten for the page's requests to other public https hosts.

## Open bugs

### Audio cuts out after ~12 s / songs skip (reported, NOT verified fixed)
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

### Spicy Lyrics shows no lyrics (won't fix)
- Its API (`api.spicylyrics.org/query`) answers 418; its own notice says "Client check: required, no pass". The service only
  accepts Spotify's desktop client. Getting past that would mean impersonating the desktop app, so this is left alone.
- Its UI loads fine (playbar button, fullscreen, Now Playing card). It also throws its own `setContent` TypeError.
- Spicy Lyrics is still installed and ON. It loosens CSP/CORS while on, so turn it off if it stays broken.
- Untried alternatives in the Extensions tab: Beautiful Lyrics, Lyrics Plus, etc.

## Known noise (harmless)
- `No registration was found for token 'Cosmos'`: the wrapper's Cosmos proxy, not on the web player.
- 404s on `timesynced-text-distribution/.../spotify:episode:*`: Spotify's own, episodes without transcripts.

## Not tested
- Ctrl+Shift+S accelerator (the button and `npm start -- --store` work).

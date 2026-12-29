# vendor/

`spicetifyWrapper.js` is Spicetify's wrapper script (the `Spicetify` JS API that extensions use), built from
https://github.com/spicetify/cli at commit b86c277d1bbd51ef6dfedd0eba7d4287943bb3ce (`src/jsHelper/spicetifyWrapper/`) with one small patch,
`web-player.patch` (skip cross-origin Window objects when scanning webpack module exports, which the web player has and
desktop doesn't; without it the scan throws a SecurityError and most of the API never gets set up).
Licensed LGPL-2.1, see LICENSE-spicetify.txt. The licence comment at the top of `spicetifyWrapper.js` is added by hand after building
(the build drops legal comments); keep it when rebuilding.

Rebuild: copy that folder, apply the patch to `webpack/module-inventory.js`, then
`esbuild src/jsHelper/spicetifyWrapper/index.js --bundle --format=iife --minify --legal-comments=none --target=chrome108 --outfile=spicetifyWrapper.js`
(same options as scripts/build-wrapper.mjs upstream).

`css-map.json` is Spicetify's list of Spotify's class names (hash -> readable name), `css-map.json` from
https://github.com/spicetify/cli at commit 1246195f8ea5d3c4d4233643e81422cff7a54c23, unchanged apart from the whitespace. Same licence.
`spicetify-css.js` uses it backwards. The app looks for a newer one once a day and keeps it in `store/` under its userData folder.

On desktop Spicetify patches Spotify's minified code to give the wrapper its platform object; on the web player
`ext/bootstrap.js` finds it at runtime instead.

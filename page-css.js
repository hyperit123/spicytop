// Every stylesheet spicytop puts in the Spotify page, in order. No Electron or Node in here: the Rust app (tauri/) runs it inside the page.
const { palette, fillScheme, bridgeCss, schemeVars } = require('./theme-bridge')
const spicetifyCss = require('./spicetify-css')

// spotify-preload.js already makes Spotify leave out its "get the app" buttons; the links are here in case that stops working.
// The empty box is room for window buttons that we don't have (Windows only).
const ownCss = `#global-nav-bar a[href="/download"], a[role="menuitem"][href*="spotify.com/download"],
#global-nav-bar > :last-child > div:last-child:empty { display: none !important; }`
// Spotify's own ads for Premium, with the blocker on (selectors from Rustify)
const noUpsells = `#global-nav-bar button[data-testid="upgrade-button"],
a[role="menuitem"][href*="/premium/?ref=web_loggedin_upgrade_menu"] { display: none !important; }`

// scheme: the store theme's colours or null, theme: its CSS or null, imports: { address: CSS } that the theme loads, snippets: [{ title, code }] that are on,
// files: the themes folder, lyrics: lyrics.css, blocker: is it on?
function sheets({ scheme, theme, imports, snippets, files, lyrics, blocker }) {
  const own = snippets.map(s => `/* ${String(s.title).replace(/\*\//g, '')} */\n${s.code}`)
  if (theme != null) own.unshift(schemeVars(fillScheme(scheme)), spicetifyCss.inline(theme, imports))
  // the bridge goes in before any theme or snippet, so they can all override it
  return [bridgeCss(palette(scheme)), ownCss, blocker && noUpsells, lyrics, spicetifyCss.compat(own), ...[...files, ...own].map(spicetifyCss.translate)].filter(Boolean)
}

// Adopted stylesheets ignore @import (mostly fonts), so those have to go in another way. On Linux, @font-face goes with them.
const plain = css => css.replace(/\/\*[\s\S]*?\*\//g, '')
const imports = sheets => sheets.flatMap(css => plain(css).match(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;{}]*;/g) || [])
const fonts = sheets => sheets.flatMap(css => plain(css).match(/@font-face\s*\{[^}]*\}/g) || [])

// Runs in the page, replacing the last ones. Adopted stylesheets rank above the page's own, like Spicetify themes expect.
function adopt(sheets) {
  const mine = window.__spicytopSheets || []
  const next = sheets.map(css => { const s = new CSSStyleSheet(); s.replaceSync(css); return s })
  document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(s => !mine.includes(s)), ...next]
  window.__spicytopSheets = next
  // Chromium can keep the last theme's shadows on the player buttons until they're drawn again
  const bar = document.querySelector('[data-testid="now-playing-bar"]')
  if (bar) { bar.style.display = 'none'; void bar.offsetHeight; bar.style.display = '' }
}

module.exports = { sheets, adopt, imports, fonts }

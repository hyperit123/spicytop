// Checks how themes are adapted to the web player, without starting the app: npm run test-css
const assert = require('assert')
const css = require('../spicetify-css')
css.use(require('../vendor/css-map.json'))
const never = s => /:not\(\*\)/.test(css.translate(s)) // such a rule can't match anything

// Room for window buttons: only the Linux layout counts
assert(never('.spotify__os--is-windows .Root__globalNav::after{width:135px}'))
assert(never('html:not(.spotify__container--is-desktop.fullscreen) body.windows:not(.video-full-window)::after{width:135px}'))
assert(!never('.spotify__os--is-linux.spotify__container--is-desktop .Root__top-container{padding-top:8px}'))
assert(!never('.windowsill{color:red}'))

// The empty strip above the top bar
const strip = s => css.compat([s]).includes('padding-top:')
assert(strip('.Root__top-container {\n  padding-top: max(var(--topbar-height, 68px) / var(--zoom, 1), 8px);\n}'))
assert(strip('.Root__top-container{gap:0;padding:4rem 8px 8px}'))
assert(strip('.spotify__container--is-desktop .Root__top-container{padding-top: calc(24px + 8px * 2)}'))
assert(!strip('.Root__top-container{padding:16px}'))
assert(strip('.a, .Root__top-container, .b{padding-top:calc(1px + var(--x, 50px))}'))
assert(!strip('.Root__top-container{padding:8px 8px 40px !important;gap:8px}'))
assert(!strip('.Root__top-container{padding:8px !important;gap:64px}'))
assert(!strip('.Root__top-container .x{padding-top:64px}'))
assert(!strip('.Root__top-container{padding-top:64px;grid-template-areas:"global-nav main-view"}')) // the top bar is elsewhere there

// CSS that a theme loads from elsewhere
const files = { 'https://a.b/x.css': '@import "https://a.b/y.css";\n.x{}', 'https://a.b/y.css': '@import url(https://fonts.c/css2?family=A:wght@400;500);\n@import "https://a.b/x.css";.y{}' }
assert.equal(css.inline('/* @import "https://a.b/x.css"; */ @import url("https://a.b/x.css"); .z{}', files).replace(/\s+/g, ''), '@importurl(https://fonts.c/css2?family=A:wght@400;500);.y{}.x{}.z{}')
assert.equal(css.inline('@import "https://a.b/gone.css";.z{}', files), '@import "https://a.b/gone.css";.z{}')
console.log('ok   theme CSS')

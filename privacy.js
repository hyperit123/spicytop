// Spotify's window is a browser without the browser around it, so decide here what a page may ask for and where it may go.
// Both rules, and the list of hosts, are adapted from Rustify (MIT, see THIRD-PARTY.md).
const { session, shell } = require('electron')

// Electron says yes to every permission by itself: camera, microphone, location, notifications, …
const ALLOWED = new Set(['mediaKeySystem', 'fullscreen', 'clipboard-sanitized-write', 'screen-wake-lock', 'storage-access', 'top-level-storage-access'])

function setup() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, answer) => answer(ALLOWED.has(permission)))
  session.defaultSession.setPermissionCheckHandler((wc, permission) => ALLOWED.has(permission))
}

// What logging in can lead through. Google also uses its country domains (accounts.google.de).
const HOSTS = new Set(['challenges.cloudflare.com', 'www.google.com', 'accounts.youtube.com', 'appleid.apple.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'graph.facebook.com'])
// `from`: the page it's on. In the web player itself, a link to Facebook is an artist's page and not a login.
function stays(url, from = '') {
  try {
    const { protocol, hostname: h } = new URL(url)
    return protocol === 'https:' && (h === 'spotify.com' || h.endsWith('.spotify.com') ||
      (!from.startsWith('https://open.spotify.com/') && (HOSTS.has(h) || /^accounts\.google\.(com?\.)?[a-z]{2,3}$/.test(h))))
  } catch {
    return false
  }
}
const openOutside = url => { if (/^https?:\/\//i.test(url)) shell.openExternal(url) }

// Links to anywhere else open in the normal browser. Only clicks: redirects while logging in are left alone.
function guard(win) {
  win.webContents.on('will-navigate', e => {
    if (!e.isMainFrame || stays(e.url, win.webContents.getURL())) return
    e.preventDefault()
    openOutside(e.url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (stays(url, win.webContents.getURL()) || url === 'about:blank') return { action: 'allow' } // a login window; blank ones are filled in by the page itself
    openOutside(url)
    return { action: 'deny' }
  })
}

module.exports = { setup, guard, stays }

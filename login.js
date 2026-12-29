// Logged out, the web player shows a preview of itself. Open Spotify's login page instead, like the desktop app does.
const { app, ipcMain, session } = require('electron')

const SPOTIFY = 'https://open.spotify.com'
const loginPage = next => `https://accounts.spotify.com/login?continue=${encodeURIComponent(next)}` // returns to `next` afterwards
const PREVIEW = app.commandLine.hasSwitch('no-login') // for scripts/smoke.js: the web player without an account

const hasLogin = async () => (await session.defaultSession.cookies.get({ url: SPOTIFY, name: 'sp_dc' })).length > 0

async function open(win, url = `${SPOTIFY}/`) {
  const ok = PREVIEW || await hasLogin().catch(() => true)
  if (!win.isDestroyed()) win.loadURL(ok ? url : loginPage(url)).catch(() => {}) // failures: did-fail-load in main.js
}

function guard(win) {
  // Entering the web player from another page: after logging in or out, "Try again" on status.html, …
  const enter = e => {
    if (!e.isMainFrame || !e.url.startsWith(SPOTIFY + '/')) return
    e.preventDefault()
    open(win, e.url)
  }
  win.webContents.on('will-navigate', enter)
  win.webContents.on('will-redirect', enter)

  // The preview showed up after all (spotify-preload.js saw its login button). If there is a login, Spotify no longer accepts it,
  // or it had a hiccup. The login page sorts out both, but may send us straight back: try that once, not in a loop.
  let retried = false
  ipcMain.on('login:needed', async e => {
    if (PREVIEW || win.isDestroyed() || e.sender !== win.webContents) return
    if (await hasLogin().catch(() => true)) {
      if (retried) return
      retried = true
    }
    if (!win.isDestroyed()) win.loadURL(loginPage(`${SPOTIFY}/`)).catch(() => {})
  })
}

module.exports = { open, guard }

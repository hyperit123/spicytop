// The store lives in the Spotify window: a view laid over it, closed with the X, Esc or the same button/shortcut.
// Only the store view may call the store IPC; only the Spotify page (via its preload) may ask to toggle it.
const { WebContentsView, ipcMain, shell } = require('electron')
const path = require('path')
const store = require('./store')
const updater = require('./updater')
const blocker = require('./blocker')

let getHost = () => null // () => the Spotify BrowserWindow
let view = null
let shown = false
let fitTimer = null
let dropTimer = null
let watched = null // the window whose changes we follow
let lastBounds = ''

// Cover only Spotify's centre area (the <main> element), so the library, top bar, Now Playing panel
// and player stay usable. Falls back to the whole window if the page isn't ready.
async function centreRect(host) {
  try {
    return await host.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('main')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return r.width > 200 && r.height > 200 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null
    })()`)
  } catch {
    return null
  }
}

async function fit() {
  const host = getHost()
  if (!view || !host || host.isDestroyed() || view.webContents.isDestroyed()) return
  const [W, H] = host.getContentSize()
  const r = await centreRect(host)
  if (!r && lastBounds) return // centre area briefly missing (Spotify re-rendering): keep the last bounds, never cover the top bar
  let b = { x: 0, y: 0, width: W, height: H }
  if (r) {
    const z = host.webContents.getZoomFactor()
    const x = Math.max(0, Math.round(r.x * z)), y = Math.max(0, Math.round(r.y * z))
    b = { x, y, width: Math.min(W - x, Math.round(r.w * z)), height: Math.min(H - y, Math.round(r.h * z)) }
  }
  const key = JSON.stringify(b)
  if (key === lastBounds) return
  lastBounds = key
  view.setBounds(b)
}

// Shown while the store page loads; the page colours itself from store:state
const paint = () => view.setBackgroundColor(store.activePalette()?.main || '#121212')

function ensureView(host) {
  if (view && !view.webContents.isDestroyed()) return view
  view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  paint()
  const wc = view.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', e => e.preventDefault())
  wc.loadFile(path.join(__dirname, 'store', 'index.html'))
  if (watched !== host) follow(host)
  return view
}

function follow(host) {
  watched = host
  host.on('resize', fit)
  // Only real page changes inside Spotify (not a reload after installing an extension, not query/hash tweaks)
  let lastPath = null
  const pathOf = url => { try { return new URL(url).pathname } catch { return url } }
  host.webContents.on('did-navigate-in-page', (e, url, isMainFrame) => {
    if (!isMainFrame) return
    const p = pathOf(url)
    if (shown && lastPath !== null && p !== lastPath) close()
    lastPath = p
  })
  host.webContents.on('did-navigate', (e, url) => { lastPath = pathOf(url) })
  lastPath = pathOf(host.webContents.getURL())
  host.once('closed', () => {
    clearInterval(fitTimer)
    clearTimeout(dropTimer)
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
    view = null
    shown = false
  })
}

// The store's page takes about 50 MB, so it goes a minute after it was closed. Not while there's unsaved CSS in it.
async function drop() {
  const old = view
  if (!old || shown || old.webContents.isDestroyed()) return
  const unsaved = await old.webContents.executeJavaScript("!!document.querySelector('#c-code').value.trim()").catch(() => false)
  if (unsaved || shown || view !== old) return
  view = null
  old.webContents.close()
}

async function open() {
  const host = getHost()
  if (!host || host.isDestroyed()) return
  clearTimeout(dropTimer)
  ensureView(host)
  lastBounds = ''
  await fit() // size it before it appears
  if (!view || host.isDestroyed()) return
  host.contentView.addChildView(view) // (re)adding puts it on top
  shown = true
  view.webContents.focus()
  // the centre area moves when the sidebar is dragged or the Now Playing panel is toggled
  clearInterval(fitTimer)
  fitTimer = setInterval(fit, 300)
}

function close() {
  const host = getHost()
  clearInterval(fitTimer)
  clearTimeout(dropTimer)
  dropTimer = setTimeout(drop, 60000)
  if (view && host && !host.isDestroyed()) host.contentView.removeChildView(view)
  shown = false
  if (host && !host.isDestroyed()) host.webContents.focus()
}

const toggle = () => (shown ? close() : open())
const send = (...args) => { if (view && !view.webContents.isDestroyed()) view.webContents.send(...args) }

// onChange runs after every change so the Spotify page can re-apply CSS live
function register({ host, onChange }) {
  getHost = host

  const fromStore = e => view && !view.webContents.isDestroyed() && e.sender === view.webContents
  // changes: 'css', 'ext' (scripts) or 'theme' (both) = what the Spotify page must re-apply afterwards
  const handle = (name, fn, changes = null) =>
    ipcMain.handle(name, async (e, ...args) => {
      if (!fromStore(e)) return { ok: false, error: 'Not allowed' }
      try {
        const data = await fn(...args)
        if (changes) await onChange(changes)
        if (changes === 'css' || changes === 'theme') paint()
        return { ok: true, data }
      } catch (err) {
        return { ok: false, error: err.message }
      }
    })

  handle('store:state', () => store.state())
  handle('store:themes', page => store.fetchThemes(Number(page) || 1))
  handle('store:snippets', () => store.fetchSnippets())
  handle('store:installTheme', (id, scheme) => store.installTheme(id, scheme), 'theme')
  handle('store:removeTheme', () => store.removeTheme(), 'theme')
  handle('store:setThemeScripts', on => store.setThemeScripts(!!on), 'ext')
  handle('store:setScheme', name => store.setScheme(String(name)), 'css')
  handle('store:setSnippet', (id, on) => store.setSnippet(id, !!on), 'css')
  handle('store:saveCustom', s => store.saveCustom(s || {}), 'css')
  handle('store:setCustom', (id, on) => store.setCustomEnabled(String(id), !!on), 'css')
  handle('store:deleteCustom', id => store.deleteCustom(String(id)), 'css')
  handle('store:extensions', page => store.fetchExtensions(Number(page) || 1))
  handle('store:installExtension', id => store.installExtension(String(id)), 'ext')
  handle('store:removeExtension', id => store.removeExtension(String(id)), 'ext')
  handle('store:setExtension', (id, on) => store.setExtension(String(id), !!on), 'ext')
  handle('store:openRepo', id => shell.openExternal(store.repoUrl(id)))
  handle('store:close', () => close())
  handle('app:updateState', () => updater.view())
  handle('app:checkUpdates', () => { updater.check(true) }) // the answers come as app:update
  handle('app:installUpdate', () => { updater.install(getHost()) })
  handle('app:setAutoUpdate', on => updater.setAutomatic(!!on))
  handle('app:openReleases', () => updater.openPage())
  handle('app:blocker', () => blocker.view())
  handle('app:setBlocker', on => blocker.set(!!on), 'css')

  // The button spictfy puts in Spotify's top bar (spotify-preload.js)
  ipcMain.on('store:toggle', e => {
    const h = getHost()
    if (h && !h.isDestroyed() && e.sender === h.webContents) toggle()
  })
  ipcMain.on('store:closeFromPage', e => {
    const h = getHost()
    if (shown && h && !h.isDestroyed() && e.sender === h.webContents) close()
  })
}

module.exports = { register, open, close, toggle, send }

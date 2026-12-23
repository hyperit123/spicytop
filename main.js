const { app, BrowserWindow, Menu, components, ipcMain } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const store = require('./store')
const storeView = require('./store-view')
const extHost = require('./ext-host')
const lyrics = require('./lyrics')

// The app used to be called spictfy: keep using that data folder (Spotify login, themes, store) if it exists
const oldData = path.join(app.getPath('appData'), 'spictfy')
if (fs.existsSync(oldData)) app.setPath('userData', oldData)

const themeDir = () => path.join(app.getPath('userData'), 'themes')

function loadThemes() {
  const dir = themeDir()
  if (!fs.existsSync(dir)) fs.cpSync(path.join(__dirname, 'themes'), dir, { recursive: true })
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.css'))
    .sort()
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8'))
}

// Name shown in Spotify Connect: "spicytop (<this computer's name>)" (spotify-preload.js applies it)
function computerName() {
  if (process.platform === 'darwin') {
    try { return execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim() } catch {}
  }
  return os.hostname().replace(/\.local$/i, '')
}
const deviceName = (() => { const n = computerName(); return n ? `spicytop (${n})` : 'spicytop' })()
ipcMain.on('app:deviceName', e => { e.returnValue = deviceName })

let mainWin = null
let cssKeys = []

// (Re)inject the themes folder + whatever the store has switched on, without reloading the page
async function applyCss() {
  if (!mainWin || mainWin.isDestroyed()) return
  const wc = mainWin.webContents
  for (const key of cssKeys) await wc.removeInsertedCSS(key).catch(() => {})
  cssKeys = []
  const lyricsCss = fs.readFileSync(path.join(__dirname, 'lyrics.css'), 'utf8') // built-in lyrics view
  const sheets = [store.baseCss(), lyricsCss, ...loadThemes(), ...store.activeCss()].filter(Boolean)
  // insertCSS ranks below the page's own stylesheets, so on equal specificity Spotify beats the theme. Spicetify themes
  // expect to load last, hence the same CSS again as adopted stylesheets, which rank above them.
  // insertCSS stays for @import, which adopted stylesheets ignore.
  for (const css of sheets) cssKeys.push(await wc.insertCSS(css))
  await wc.executeJavaScript(`(() => {
    const mine = window.__spicytopSheets || []
    const next = ${JSON.stringify(sheets)}.map(css => { const s = new CSSStyleSheet(); s.replaceSync(css); return s })
    document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(s => !mine.includes(s)), ...next]
    window.__spicytopSheets = next
  })()`).catch(e => console.error('[spicytop] theme order:', e.message))
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'spicytop',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'spotify-preload.js') } // adds the store button
  })
  mainWin = win
  // Spotify may reject user agents that mention Electron
  win.webContents.userAgent = win.webContents.userAgent
    .replace(/ (Electron|spicytop|spictfy)\/\S+/gi, '')
  win.webContents.on('did-finish-load', () => {
    cssKeys = [] // a fresh page has none of the old injections
    applyCss()
    extHost.onPageLoad(win.webContents).catch(e => console.error('[spictfy] extensions:', e.message))
  })
  // Title bar: "spicytop", or "spicytop — Song • Artist" while something plays, instead of Spotify's page title
  win.on('page-title-updated', (e, title) => {
    e.preventDefault()
    const t = String(title || '').replace(/\s*[|–-]\s*Spotify\b.*$/i, '').trim() // "Flow | Spotify Playlist" -> "Flow"
    win.setTitle(!t || /^spotify\b/i.test(t) ? 'spicytop' : `spicytop — ${t}`)
  })
  win.on('closed', () => { mainWin = null })
  win.loadURL('https://open.spotify.com')
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'spicytop',
      submenu: [
        { label: 'Theme store', accelerator: 'CmdOrCtrl+Shift+S', click: () => storeView.toggle() },
        { label: 'Synced lyrics', accelerator: 'CmdOrCtrl+Shift+L', click: () => mainWin && mainWin.webContents.send('lyrics:toggle') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' } // includes Reload (Ctrl+R)
  ]))
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(path.join(__dirname, 'assets', 'icon.png')) // fire icon in the Dock under `npm start` too
  // Widevine, needed for playback. Still open the window if the download fails
  await components.whenReady().catch(e => console.error("Widevine install failed:", e.message))
  console.log('components:', components.status())
  console.log('themes:', themeDir())
  extHost.setup(() => mainWin)
  lyrics.setup(() => mainWin)
  storeView.register({
    host: () => mainWin,
    onChange: kind => (kind === 'ext' ? extHost.onChange(mainWin.webContents) : applyCss())
  })
  buildMenu()
  createWindow()
  if (process.argv.includes('--store')) storeView.open() // npm start -- --store
})

app.on('window-all-closed', () => app.quit())

const { app, BrowserWindow, Menu, components } = require('electron')
const fs = require('fs')
const path = require('path')
const store = require('./store')
const storeView = require('./store-view')
const extHost = require('./ext-host')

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

let mainWin = null
let cssKeys = []

// (Re)inject the themes folder + whatever the store has switched on, without reloading the page
async function applyCss() {
  if (!mainWin || mainWin.isDestroyed()) return
  const wc = mainWin.webContents
  for (const key of cssKeys) await wc.removeInsertedCSS(key).catch(() => {})
  cssKeys = []
  for (const css of [...loadThemes(), ...store.activeCss()]) cssKeys.push(await wc.insertCSS(css))
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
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
  win.on('closed', () => { mainWin = null })
  win.loadURL('https://open.spotify.com')
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'spicytop',
      submenu: [
        { label: 'Theme store', accelerator: 'CmdOrCtrl+Shift+S', click: () => storeView.toggle() },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' } // includes Reload (Ctrl+R)
  ]))
}

app.whenReady().then(async () => {
  // Widevine, needed for playback. Still open the window if the download fails
  await components.whenReady().catch(e => console.error("Widevine install failed:", e.message))
  console.log('components:', components.status())
  console.log('themes:', themeDir())
  extHost.setup(() => mainWin)
  storeView.register({
    host: () => mainWin,
    onChange: kind => (kind === 'ext' ? extHost.onChange(mainWin.webContents) : applyCss())
  })
  buildMenu()
  createWindow()
  if (process.argv.includes('--store')) storeView.open() // npm start -- --store
})

app.on('window-all-closed', () => app.quit())

const { app, BrowserWindow, Menu, ipcMain, nativeTheme, shell } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const store = require('./store')
const storeView = require('./store-view')
const extHost = require('./ext-host')
const lyrics = require('./lyrics')
const playback = require('./playback')
const spicetifyCss = require('./spicetify-css')
const updater = require('./updater')
const login = require('./login')
const blocker = require('./blocker')
const privacy = require('./privacy')

const SPOTIFY = 'https://open.spotify.com'
const isMac = process.platform === 'darwin'

// The app used to be called spictfy: keep using that data folder (Spotify login, themes, store) if it exists
const oldData = path.join(app.getPath('appData'), 'spictfy')
if (!app.commandLine.hasSwitch('user-data-dir') && fs.existsSync(oldData)) app.setPath('userData', oldData)

// macOS only ever starts an app once; elsewhere a second copy would fight over the same login and cache files.
// Hand over to the running window instead.
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', (e, argv) => {
  if (!mainWin || mainWin.isDestroyed()) return
  if (mainWin.isMinimized()) mainWin.restore()
  mainWin.show()
  mainWin.focus()
  if (argv.includes('--store')) storeView.open()
})

// Windows files the taskbar button and media controls under this id; the installer's shortcut has the same one
if (process.platform === 'win32') app.setAppUserModelId('app.spicytop')

// Spotify may reject user agents that mention Electron. App-wide, so login popups and workers get it too.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|spicytop|spictfy)\/\S+/gi, '')

const themeDir = () => path.join(app.getPath('userData'), 'themes')

// 0.0.1 put this in every new themes folder, and its dark green won over any store theme. Skip it unless it was edited.
const OLD_EXAMPLE = `/* Test theme: green scrollbar + tinted background. Edit, then Ctrl+R. */
::-webkit-scrollbar-thumb { background: #1db954 !important; }
:root { --background-base: #0b1a12 !important; }
.encore-dark-theme { --background-base: #0b1a12 !important; }`

function loadThemes() {
  const dir = themeDir()
  if (!fs.existsSync(dir)) {
    // file by file: cpSync can't read out of the packaged app's archive
    const from = path.join(__dirname, 'themes')
    fs.mkdirSync(dir, { recursive: true })
    for (const f of fs.readdirSync(from)) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(from, f)))
  }
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.css'))
    .sort()
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '')) // Notepad's BOM would break the first rule
    .filter(css => css.replace(/\r/g, '').trim() !== OLD_EXAMPLE)
}

// Name shown in Spotify Connect: "spicytop (<this computer's name>)" (spotify-preload.js applies it)
function computerName() {
  if (isMac) {
    try { return execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim() } catch {}
  }
  return os.hostname().replace(/\.local$/i, '')
}
const deviceName = (() => { const n = computerName(); return n ? `spicytop (${n})` : 'spicytop' })()
ipcMain.on('app:deviceName', e => { e.returnValue = deviceName })

let mainWin = null
let cssKeys = []
const onSpotify = () => !!mainWin && !mainWin.isDestroyed() && mainWin.webContents.getURL().startsWith(SPOTIFY + '/')

// Title bar and menu follow the theme; macOS keeps following the system
function matchTitleBar() {
  if (!isMac) nativeTheme.themeSource = store.activePalette()?.light ? 'light' : 'dark'
}

// spotify-preload.js already makes Spotify leave out its "get the app" buttons; the links are here in case that stops working.
// The empty box is room for window buttons that we don't have (Windows only).
const ownCss = `#global-nav-bar a[href="/download"], a[role="menuitem"][href*="spotify.com/download"],
#global-nav-bar > :last-child > div:last-child:empty { display: none !important; }`
// Spotify's own ads for Premium, with the blocker on (selectors from Rustify)
const noUpsells = `#global-nav-bar button[data-testid="upgrade-button"],
a[role="menuitem"][href*="/premium/?ref=web_loggedin_upgrade_menu"] { display: none !important; }`

// (Re)inject the themes folder + whatever the store has switched on, without reloading the page
async function applyCss() {
  if (!mainWin || mainWin.isDestroyed()) return
  const wc = mainWin.webContents
  matchTitleBar()
  if (!onSpotify()) return // status.html, or the login page: themes and extensions have no business near a password
  for (const key of cssKeys) await wc.removeInsertedCSS(key).catch(() => {})
  cssKeys = []
  const lyricsCss = fs.readFileSync(path.join(__dirname, 'lyrics.css'), 'utf8') // built-in lyrics view
  const own = store.activeCss()
  const sheets = [store.baseCss(), ownCss, blocker.view().on && noUpsells, lyricsCss, spicetifyCss.compat(own), ...[...loadThemes(), ...own].map(spicetifyCss.translate)].filter(Boolean)
  // insertCSS ranks below the page's own stylesheets, so on equal specificity Spotify beats the theme. Spicetify themes
  // expect to load last, hence the same CSS again as adopted stylesheets, which rank above them.
  // insertCSS stays for @import, which adopted stylesheets ignore.
  for (const css of sheets) cssKeys.push(await wc.insertCSS(css))
  await wc.executeJavaScript(`(() => {
    const mine = window.__spicytopSheets || []
    const next = ${JSON.stringify(sheets)}.map(css => { const s = new CSSStyleSheet(); s.replaceSync(css); return s })
    document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(s => !mine.includes(s)), ...next]
    window.__spicytopSheets = next
    // Chromium can keep the last theme's shadows on the player buttons until they're drawn again
    const bar = document.querySelector('[data-testid="now-playing-bar"]')
    if (bar) { bar.style.display = 'none'; void bar.offsetHeight; bar.style.display = '' }
  })()`).catch(e => console.error('[spicytop] theme order:', e.message))
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'spicytop',
    backgroundColor: '#121212', // no white flash while loading
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'spotify-preload.js') } // adds the store button
  })
  mainWin = win
  win.webContents.on('did-finish-load', () => {
    cssKeys = [] // a fresh page has none of the old injections
    applyCss()
    if (!onSpotify()) return
    sendUpdateDot()
    extHost.onPageLoad(win.webContents).catch(e => console.error('[spictfy] extensions:', e.message))
  })
  win.webContents.on('did-fail-load', (e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !url.startsWith('https:')) return // -3: replaced by another navigation
    console.error('[spicytop] could not load', url, description)
    showStatus(win, 'offline')
  })
  // Title bar: "spicytop", or "spicytop — Song • Artist" while something plays, instead of Spotify's page title
  win.on('page-title-updated', (e, title) => {
    e.preventDefault()
    const t = String(title || '').replace(/\s*[|–-]\s*Spotify\b.*$/i, '').trim() // "Flow | Spotify Playlist" -> "Flow"
    win.setTitle(!t || /^(spotify|spicytop)\b/i.test(t) ? 'spicytop' : `spicytop — ${t}`)
  })
  login.guard(win)
  privacy.guard(win)
  win.on('closed', () => { mainWin = null })
  return win
}

// Failures are handled by did-fail-load
const showStatus = (win, page) => win.loadFile(path.join(__dirname, 'status.html'), { hash: page }).catch(() => {})

const toggleLyrics = () => { if (onSpotify()) mainWin.webContents.send('lyrics:toggle') }

function updateItem() {
  const { status, latest } = updater.view()
  if (status === 'ready') return { label: `Restart to update to ${latest}`, click: () => updater.install(mainWin) }
  const label = { checking: 'Checking for updates…', downloading: 'Downloading the update…', installing: 'Installing the update…' }[status]
  // the store shows what comes out of it
  return label ? { label, enabled: false } : { label: 'Check for updates', click: () => { updater.check(true); storeView.open() } }
}

// Progress goes to the store; the menu and the dot on the store button only change with the status
let updateStatus = ''
function showUpdate() {
  const u = updater.view()
  storeView.send('app:update', u)
  if (u.status === updateStatus) return
  updateStatus = u.status
  buildMenu()
  sendUpdateDot()
}
function sendUpdateDot() {
  if (!mainWin || mainWin.isDestroyed()) return
  const { status, latest } = updater.view()
  mainWin.webContents.send('update:dot', ['available', 'ready'].includes(status) ? latest : null)
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'spicytop',
      submenu: [
        { label: 'Theme store', accelerator: 'CmdOrCtrl+Shift+S', click: () => storeView.toggle() },
        { label: 'Synced lyrics', accelerator: 'CmdOrCtrl+Shift+L', click: toggleLyrics },
        { label: 'Open themes folder', click: () => shell.openPath(themeDir()) },
        { type: 'separator' },
        updateItem(),
        { label: 'Troubleshooting info…', click: () => mainWin && playback.showReport(mainWin) },
        { label: 'Licences', click: () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'licenses') : path.join(__dirname, 'THIRD-PARTY.md')) },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' } // includes Reload (Ctrl+R)
  ]))
}

// Outside macOS the menu belongs to the window and doesn't reliably get keys while the store view has focus,
// so catch our own shortcuts in whichever view they land. preventDefault keeps the menu from firing as well.
if (!isMac) {
  app.on('web-contents-created', (e, wc) => wc.on('before-input-event', (ev, k) => {
    if (k.type !== 'keyDown' || !k.control || !k.shift || k.alt || k.meta) return
    const letter = /^[a-z]$/i.test(k.key) ? k.key : k.code.slice(3) // non-Latin layouts: go by position
    const run = { s: () => storeView.toggle(), l: toggleLyrics }[letter.toLowerCase()]
    if (!run) return
    ev.preventDefault()
    if (!k.isAutoRepeat) run()
  }))
}

app.whenReady().then(async () => {
  spicetifyCss.use(store.classMap())
  store.refreshClassMap().then(fresh => { if (fresh) { spicetifyCss.use(store.classMap()); return applyCss() } }).catch(() => {}) // offline: the last one works
  if (isMac && app.dock) app.dock.setIcon(path.join(__dirname, 'assets', 'icon.png')) // fire icon in the Dock under `npm start` too
  console.log('themes:', themeDir())
  privacy.setup()
  blocker.setup()
  extHost.setup(() => mainWin)
  lyrics.setup(() => mainWin)
  playback.setup(() => mainWin)
  storeView.register({
    host: () => mainWin,
    onChange: async kind => {
      if (kind !== 'ext') await applyCss()
      if (kind !== 'css') await extHost.onChange(mainWin.webContents)
    }
  })
  updater.onChange(showUpdate)
  buildMenu()
  matchTitleBar()
  const win = createWindow()
  if (!playback.widevineInstalled()) showStatus(win, 'setup') // the first start downloads it: show that something is happening
  if (!(await playback.prepare(win)) || win.isDestroyed()) return
  login.open(win)
  playback.checkSignature(win)
  updater.start()
  if (process.argv.includes('--store')) storeView.open() // npm start -- --store
})

app.on('window-all-closed', () => app.quit())

// The Spotify page in the Rust app: what main.js, ext-host.js, privacy.js and store-view.js do from the outside in the Electron app.
const { ipcRenderer } = require('./electron')
const names = require('./spicetify-css')
const pageCss = require('./page-css')
const { palette } = require('./theme-bridge')

const SPOTIFY = /(^|\.)(spotify\.com|spotifycdn\.com|scdn\.co|spotilocal\.com)$/

// ---------- network ----------
const licence = (url, status) => { if (/-license\/v\d/.test(url)) ipcRenderer.send('licence', status) }
const direct = window.fetch
let throughApp = null // set while an extension is on

window.fetch = function (input, init) {
  // Tauri first tries a protocol of its own, which Spotify's security policy refuses and reports. Skip to its other way.
  if (/^(ipc:|https?:\/\/ipc\.localhost\/)/.test(input?.url || input)) return Promise.reject(new TypeError('Not from this page'))
  if (!throughApp) {
    const answer = direct.apply(this, arguments)
    answer.then(r => licence(r.url, r.status), () => {})
    return answer
  }
  const spare = input instanceof Request ? input.clone() : input
  return direct.apply(this, arguments).then(r => { licence(r.url, r.status); return r }, e => throughApp(e, spare, init))
}
const open = XMLHttpRequest.prototype.open
XMLHttpRequest.prototype.open = function () {
  this.addEventListener('load', () => licence(this.responseURL, this.status))
  return open.apply(this, arguments)
}

// Extension backends usually only allow Spotify's desktop app. When the browser refused such a request, the app makes it instead.
async function askApp(error, input, init) {
  const r = new Request(input, init)
  const { protocol, hostname } = new URL(r.url)
  if (r.signal.aborted || protocol !== 'https:' || SPOTIFY.test(hostname)) throw error
  // A request that uBlock Origin Lite stopped looks the same from here, and has to stay stopped. That one also fails without CORS.
  if (process.platform !== 'linux') await direct.call(window, r.url, { mode: 'no-cors', method: 'HEAD', credentials: 'omit' }).catch(() => { throw error })
  const sent = new Uint8Array(await r.arrayBuffer())
  let got
  try {
    got = await ipcRenderer.invoke('ext:fetch', { url: r.url, method: r.method, headers: [...r.headers], body: sent.length ? sent.toBase64() : '' })
  } catch { throw error }
  const empty = [204, 205, 304].includes(got.status)
  const answer = new Response(empty ? null : Uint8Array.fromBase64(got.body), { status: got.status, headers: got.headers })
  return Object.defineProperty(answer, 'url', { value: got.url })
}

// ---------- audio ads, macOS ----------
// uBlock Origin Lite's lists want a second of silence there, so that the player moves on. WebKit's filtering can only block.
let ads = null
const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(url) { src.set.call(this, ads?.from.some(a => a.test(url)) ? ads.silence : url) } })
async function audioAds() {
  const got = await ipcRenderer.invoke('audio-ads')
  ads = got && {
    from: got.ads.map(a => new RegExp(a, 'i')),
    silence: ads?.silence || URL.createObjectURL(new Blob([Uint8Array.from(atob(got.silence), c => c.charCodeAt(0))], { type: 'video/mp4' }))
  }
}
if (process.platform !== 'win32') {
  audioAds()
  ipcRenderer.on('css:changed', audioAds) // also sent when the blocker is switched
}

// ---------- themes ----------
// Adopted stylesheets ignore @import (mostly fonts), so those go into a normal one
let imports = null
function addImports(sheets) {
  const found = sheets.flatMap(css => css.replace(/\/\*[\s\S]*?\*\//g, '').match(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;{}]*;/g) || [])
  imports?.remove()
  imports = null
  if (!found.length) return
  imports = document.createElement('style')
  imports.textContent = found.join('\n')
  document.documentElement.append(imports)
}

async function applyCss() {
  const c = await ipcRenderer.invoke('css')
  names.use(c.map)
  const sheets = pageCss.sheets(c)
  pageCss.adopt(sheets)
  addImports(sheets)
  const p = palette(c.scheme)
  ipcRenderer.send('look', p ? p.main : '#121212', !!p?.light)
}
ipcRenderer.on('css:changed', () => applyCss().catch(e => console.error('[spicytop] theme:', e)))
const themed = applyCss().catch(e => console.error('[spicytop] theme:', e))

// ---------- extensions ----------
const running = new Set()
let ready = null // the Spicetify API, only on pages that start with an extension on

async function run(ids) {
  if (!(await ready)) return console.error('[spicytop] Spicetify API never became ready; extensions skipped')
  for (const id of ids) {
    if (running.has(id)) continue
    running.add(id)
    await ipcRenderer.invoke('ext:run', id)
  }
}
async function startExtensions() {
  const { ids, theme } = await ipcRenderer.invoke('ext:active')
  if (!ids.length) return
  throughApp = askApp
  await themed // loads the class names
  require('./ext/class-names')(names)
  window.__spicytopTheme = theme
  await ipcRenderer.invoke('ext:boot')
  ready = (async () => {
    for (let i = 0; i < 600 && !window.__spictfyPlatformReady; i++) await new Promise(r => setTimeout(r, 100))
    return !!window.__spictfyPlatformReady
  })()
  await run(ids)
}
// New ones can start right away if this page has the API; the first one, and stopping one, needs a fresh page
ipcRenderer.on('ext:changed', async () => {
  const { ids } = await ipcRenderer.invoke('ext:active')
  const added = ids.filter(id => !running.has(id))
  if ([...running].some(id => !ids.includes(id)) || (added.length && !ready)) location.reload()
  else if (added.length) run(added)
})
addEventListener('load', () => {
  startExtensions().catch(e => console.error('[spicytop] extensions:', e))
  ipcRenderer.send('ready')
})

// ---------- links ----------
// Anything that isn't Spotify opens in the normal browser
addEventListener('click', e => {
  const a = e.target instanceof Element && e.target.closest('a[href]')
  if (!a || !/^https?:$/.test(a.protocol) || /(^|\.)spotify\.com$/.test(a.hostname)) return
  e.preventDefault()
  e.stopPropagation()
  ipcRenderer.send('open', a.href)
}, true)

// ---------- store ----------
// It covers Spotify's centre area (<main>), so the library, top bar, Now Playing panel and player stay usable. That area moves when
// the sidebar is dragged or a panel opens. Going to another page closes the store.
let fit = null
let timer = 0
ipcRenderer.on('store:shown', (e, shown) => {
  clearInterval(timer)
  if (fit) removeEventListener('resize', fit)
  fit = null
  if (!shown) return
  const path = location.pathname
  let last = ''
  fit = () => {
    if (location.pathname !== path) return ipcRenderer.send('store:closeFromPage')
    let r = document.querySelector('main')?.getBoundingClientRect()
    if (!(r?.width > 200 && r.height > 200)) {
      if (last) return // Spotify is redrawing it: keep the last size, never cover the top bar
      r = { x: 0, y: 0, width: innerWidth, height: innerHeight }
    }
    const [x, y] = [Math.max(0, r.x), Math.max(0, r.y)]
    const rect = [x, y, Math.min(innerWidth - x, r.width), Math.min(innerHeight - y, r.height)].map(v => Math.round(v * devicePixelRatio))
    if (String(rect) === last) return
    last = String(rect)
    ipcRenderer.send('store:rect', ...rect)
  }
  fit()
  addEventListener('resize', fit)
  timer = setInterval(fit, 300)
})

require('./test-panel')
require('./spotify-preload')

// Starts a build with an empty, temporary profile and checks what has to work on every OS. No Spotify login needed.
//   npm run smoke                     the Electron from node_modules (what `npm start` runs)
//   npm run smoke -- <path to app>    a finished build: spicytop.exe, spicytop.app/Contents/MacOS/spicytop, ...
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'
const exe = process.argv[2] ? path.resolve(process.argv[2]) : require('electron')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spicytop-smoke-'))
fs.writeFileSync(path.join(profile, 'updates.json'), '{"automatic":false}') // no 120 MB download in the middle of the test
const args = [
  ...(process.argv[2] ? [] : [path.join(__dirname, '..')]),
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--inspect=0',
  ...(isMac ? ['--use-mock-keychain', '--store'] : []) // macOS: its shortcuts live in the system menu, out of reach here
]
const sleep = ms => new Promise(r => setTimeout(r, ms))

let log = ''
let failed = 0
const check = (name, ok, info = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ': ' + info : ''}`)
}
async function until(fn, ms, step = 250) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  return null
}

const devtoolsPort = () => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
const targets = async () => (await fetch(`http://127.0.0.1:${devtoolsPort()}/json`)).json()
async function connect({ webSocketDebuggerUrl }) {
  const ws = new WebSocket(webSocketDebuggerUrl)
  await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = no })
  const waiting = new Map()
  let id = 0
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id) }
  const send = (method, params = {}) => new Promise(yes => { waiting.set(++id, yes); ws.send(JSON.stringify({ id, method, params })) })
  const run = async expression => {
    const { result, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (error || result.exceptionDetails) throw new Error(error?.message || result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  return { send, run }
}
// The app's main process, over Node's inspector
const mainProcess = async () => {
  const url = await until(() => log.match(/Debugger listening on (ws:\S+)/)?.[1], 10000)
  const main = await connect({ webSocketDebuggerUrl: url })
  return code => main.run(`(() => { const { app, webContents } = process.mainModule.require('electron'); ${code} })()`)
}
const pageAt = part => until(async () => (await targets()).find(t => t.type === 'page' && t.url.includes(part)), 45000)
const storeOpen = async () => (await targets()).some(t => t.url.endsWith('store/index.html'))

let app, exited
function start() {
  exited = false
  log = ''
  app = spawn(exe, args)
  app.on('error', e => { exited = true; log += e.message })
  app.on('exit', code => { exited = true; log += `\n[exit ${code}]` })
  for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d })
}

// What a new user gets: the login page. Linux first restarts by itself to load Widevine, and that copy isn't our child process.
// Then carry on without an account, in a copy that is.
async function firstStart() {
  if (isLinux) check('restarts after installing Widevine', await until(() => exited, 60000))
  const target = await pageAt('accounts.spotify.com')
  const page = target && await connect(target)
  check('opens on the login page', page && await until(() => page.run('!!document.querySelector("input")'), 20000), !target && exited && !isLinux ? 'the app quit' : '')
  if (!page) return false
  await sleep(1000)
  check('themes stay off the login page', !(await page.run('(window.__spicytopSheets || []).length')))
  const port = devtoolsPort()
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  const browser = await connect({ webSocketDebuggerUrl })
  browser.send('Browser.close')
  await until(() => exited && fetch(`http://127.0.0.1:${port}/json/version`).then(() => false, () => true), 10000)
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true })
  args.push('--no-login')
  start()
  return true
}

// The player bar only exists with an account, so this brings its own. Spotify redraws the real one now and then, also while
// the lyrics are open and its own lyrics button is greyed out. Our button must not come back greyed out as well.
const lyricsTest = `(async () => {
  const wait = async f => { for (let i = 0; i < 50; i++) { if (f()) return true; await new Promise(r => setTimeout(r, 100)) } return false }
  const open = () => !!document.querySelector('.stl-view')
  const button = () => bar.querySelector('[data-spicytop-lyrics]')
  const bar = document.createElement('div')
  bar.innerHTML = '<button data-testid="lyrics-button"><svg viewBox="0 0 16 16" width="16" height="16"></svg></button><button></button><button></button>'
  document.body.append(bar)
  try {
    if (!(await wait(button))) return false
    button().click()
    if (!(await wait(open))) return false
    button().remove()
    if (!(await wait(button))) return false
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    if (!(await wait(() => !open())) || getComputedStyle(button()).pointerEvents === 'none' || button().getAttribute('aria-disabled')) return false
    button().click()
    const again = await wait(open)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    return again && await wait(() => !open())
  } finally { bar.remove() }
})()`

async function main() {
  start()
  try {
    if (!(await firstStart())) return
    const target = await pageAt('open.spotify.com')
    check('Spotify opens', target, exited ? 'the app quit' : '')
    if (!target) return
    const page = await connect(target)
    await until(() => page.run('document.readyState === "complete" && !!document.querySelector("main")'), 20000)

    const ua = await page.run('navigator.userAgent')
    check('user agent looks like Chrome', /Chrome\/\d/.test(ua) && !/electron|spicytop/i.test(ua), ua)
    check('themes folder created', await until(() => fs.readdirSync(path.join(profile, 'themes')).some(f => f.endsWith('.css')), 30000))
    check('theme CSS applied', await until(() => page.run('(window.__spicytopSheets || []).length'), 10000))
    check('no "get the app" buttons', !(await page.run(`!!document.querySelector('a[href="/download"]') || !document.querySelector('[data-testid="top-bar-back-button"]')`)))
    check('Widevine loads', await page.run(`navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'],
      audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"', robustness: 'SW_SECURE_CRYPTO' }] }])
      .then(a => a.createMediaKeys()).then(() => true)`).catch(e => { console.log('    ', e.message); return false }))

    check('the lyrics open again after the player bar is redrawn', await page.run(lyricsTest))

    const inMain = await mainProcess()
    const blocked = await inMain(`return process.mainModule.require('./blocker').report()`)
    check('blocks ads and trackers', /^on \([1-9]/.test(blocked), blocked) // Spotify's page always sends some tracking by itself
    check('no camera, microphone or location', await page.run(`Promise.all(['camera', 'microphone', 'geolocation'].map(name => navigator.permissions.query({ name }).then(p => p.state))).then(s => s.every(x => x === 'denied'))`))
    // DevTools can't trigger app shortcuts; sendInputEvent takes the same route as a real key press
    const press = (letter, url) => inMain(`const wc = webContents.getAllWebContents().find(w => w.getURL().includes('${url}'))
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: '${letter}', modifiers: ['control', 'shift'] })`)

    if (!isMac) {
      await press('L', 'open.spotify.com')
      check('Ctrl+Shift+L opens the lyrics', await until(() => page.run('!!document.querySelector(".stl-view")'), 5000))
      await press('S', 'open.spotify.com')
    }
    check(isMac ? 'store opens' : 'Ctrl+Shift+S opens the store', await until(storeOpen, 8000))
    const view = await connect((await targets()).find(t => t.url.endsWith('store/index.html')))
    check('store page works', await until(() => view.run('document.querySelectorAll("#active span").length > 0'), 8000))
    if (process.env.SPICYTOP_THEMES) await require('./themes')({ view, page, check })
    if (!isMac) {
      // The shortcut has to work from inside the store too
      const attached = () => inMain('return process.mainModule.require("electron").BrowserWindow.getAllWindows()[0].contentView.children.some(v => v.webContents?.getURL().endsWith("store/index.html"))')
      const before = await attached()
      await press('S', 'store/index.html')
      check('Ctrl+Shift+S closes it again', before && await until(async () => !(await attached()), 5000))
    }

    // A second start must hand over to the first one
    const second = spawn(exe, args, { stdio: 'ignore' })
    const code = await Promise.race([new Promise(r => second.on('exit', r)), sleep(15000).then(() => 'still running')])
    if (code === 'still running') second.kill()
    check('only one copy runs', code === 0 && !exited, `second copy: ${code}`)

    // castlabs' test page plays DRM content and logs what Widevine's licence server thinks of this build
    const lab = await connect(target)
    await lab.send('Page.navigate', { url: 'https://castlabs.github.io/wv-vmp-lab/' })
    await until(() => lab.run('location.host === "castlabs.github.io" && document.readyState === "complete"'), 15000)
    await lab.run('document.getElementById("loadContentBtn").click()')
    const status = await until(() => lab.run('(document.body.innerText.match(/<<[^\\n]*(PLATFORM_\\w+)/) || [])[1]'), 25000)
    check('DRM licence', status && (isLinux || process.env.SPICYTOP_UNSIGNED || /^PLATFORM_(SECURE_STORAGE_)?SOFTWARE_VERIFIED$/.test(status)), status || 'no answer')
  } finally {
    app.kill()
    await until(() => exited, 8000)
    if (failed) console.log('\n--- app output ---\n' + log.slice(-4000))
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

main().catch(e => { console.error(e); failed++ }).finally(() => process.exit(failed ? 1 : 0))

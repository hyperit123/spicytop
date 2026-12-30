// Starts the Rust app (tauri/, built with --features smoke) with an empty, temporary data folder and checks what doesn't need a Spotify login.
//   node scripts/smoke-rust.js <path to the app>
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const exe = path.resolve(process.argv[2])
const isWindows = process.platform === 'win32'
const isLinux = process.platform === 'linux' // only for development: no DRM, and the store is a window of its own
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spicytop-smoke-'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const check = (name, ok, info = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info === '' ? '' : ': ' + (typeof info === 'string' ? info : JSON.stringify(info))}`)
}
async function until(fn, ms, step = 250) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  return null
}

let app, exited, log
const waiting = new Map()
let count = 0
function start(...args) {
  exited = false
  log = ''
  app = spawn(exe, args, { env: { ...process.env, SPICYTOP_DATA: data } })
  app.on('exit', code => { exited = true; log += `\n[exit ${code}]` })
  app.stderr.on('data', d => { log += d })
  let rest = ''
  app.stdout.on('data', d => {
    const lines = (rest + d).split('\n')
    rest = lines.pop()
    for (const line of lines) {
      try { const { id, result } = JSON.parse(line); waiting.get(id)?.(result); waiting.delete(id) } catch { log += line + '\n' }
    }
  })
}
async function stop() {
  app.stdin.end()
  if (!(await until(() => exited, 8000))) app.kill()
}
const raw = (view, js) => new Promise((yes, no) => {
  const id = ++count
  waiting.set(id, result => { try { const v = JSON.parse(result); yes(typeof v === 'string' ? JSON.parse(v) : v) } catch (e) { no(e) } })
  setTimeout(() => { if (waiting.delete(id)) no(new Error('no answer')) }, 8000)
  app.stdin.write(JSON.stringify({ id, view, js }) + '\n')
})
// The value of an expression in a page; it may be a promise
async function run(view, js, ms = 20000) {
  const id = ++count
  await raw(view, `(window.__t ||= {})[${id}] = 'busy'; (async () => (${js}))().then(v => { __t[${id}] = { v } }, e => { __t[${id}] = { e: String(e) } }); '0'`)
  let got = 'busy'
  for (const end = Date.now() + ms; got === 'busy' && Date.now() < end; await sleep(100)) got = await raw(view, `JSON.stringify(window.__t?.[${id}] || 'gone')`).catch(() => got)
  if (got === 'gone') throw new Error('the page was reloaded') // so the answer won't come
  if (got === 'busy') throw new Error('timeout: ' + js.slice(0, 80))
  if (got.e) throw new Error(got.e)
  return got.v
}
const main = (js, ms) => run('main', js, ms)
const store = (js, ms) => run('store', js, ms)
const url = () => raw('main', 'JSON.stringify(location.href)')
const spotifyOpen = () => until(async () => (await url()).startsWith('https://open.spotify.com/') && main('document.readyState === "complete" && !!document.querySelector("main")'), 45000)
const ask = (name, ...args) => `__TAURI_INTERNALS__.invoke('page', ${JSON.stringify({ name, args })})`
// macOS handles the shortcuts in its menu bar, which a page can't press: ask for the same thing there
const key = letter => process.platform === 'darwin' ? `void ${ask({ s: 'store:toggle', l: 'lyrics:toggle' }[letter])}`
  : `void dispatchEvent(new KeyboardEvent('keydown', { key: '${letter.toUpperCase()}', code: 'Key${letter.toUpperCase()}', ctrlKey: true, shiftKey: true }))`
const colour = "getComputedStyle(document.documentElement).getPropertyValue('--spice-main').trim()"

// A stand-in for an extension: does the Spicetify API work, and can it reach a site that doesn't allow Spotify?
const ID = 'smoke/test/ext.js'
const EXTENSION = `(async () => {
  window.__smoke = { api: typeof Spicetify?.Platform, className: 'none' }
  for (let i = 0; i < 50 && window.__smoke.className === 'none'; i++) {
    if (document.querySelector('.main-globalNav-searchSection')) window.__smoke.className = 'found after ' + i * 200 + ' ms'
    else await new Promise(r => setTimeout(r, 200))
  }
  window.__smoke.other = await fetch('https://example.com/').then(async r => r.status + ' ' + (await r.text()).includes('Example Domain'), String)
  window.__smoke.tracker = await fetch('https://bat.bing.com/bat.js').then(r => 'loaded ' + r.status, () => 'stopped')
  // the lists don't stop this one, but put a harmless file of uBlock Origin's in its place
  window.__smoke.standIn = await fetch('https://www.google-analytics.com/analytics.js').then(r => r.text()).then(t => t.includes('uBlock Origin') ? 'yes' : 'no: ' + t.slice(0, 80), String)
  window.__smoke.done = true
})()`

async function smoke() {
  start()
  check('opens on the login page', await until(async () => (await url()).startsWith('https://accounts.spotify.com/') && main('!!document.querySelector("input")'), 60000), await url().catch(() => log))
  check('themes stay off the login page', !(await main('(window.__spicytopSheets || []).length')))
  check('the login page gets nothing from the app', /not allowed/i.test(await main(ask('css')).catch(String)))
  await stop()

  start('--no-login')
  check('Spotify opens', await spotifyOpen())
  check('user agent', !/tauri|wry/i.test(await main('navigator.userAgent')), await main('navigator.userAgent'))
  check('themes folder created', fs.existsSync(path.join(data, 'themes', 'example.css')))
  check('own CSS applied', await until(() => main('window.__spicytopSheets?.length > 1 && document.adoptedStyleSheets.includes(__spicytopSheets[0])'), 10000))
  await sleep(2000) // the top bar comes in parts
  // The page without an account also has a "Download" button, with nothing to tell it by. People get the login page instead of that one.
  check('no "get the app" links', await main('![...document.querySelectorAll(\'a[href*="/download"]\')].some(a => a.checkVisibility())'))
  check('the page can\'t use the store', /not allowed/i.test(await main("__TAURI_INTERNALS__.invoke('store', { name: 'store:state', args: [] })").catch(String)))
  if (!process.env.MOCK) check('no camera, microphone or location', await main("navigator.mediaDevices?.getUserMedia ? navigator.mediaDevices.getUserMedia({ audio: true }).then(() => false, () => true) : true"))
  const drm = `(async () => { for (const [k, type] of [['com.widevine.alpha', 'cenc'], ['com.apple.fps', 'sinf']]) { try {
    const a = await navigator.requestMediaKeySystemAccess(k, [{ initDataTypes: [type], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }]); await a.createMediaKeys(); return k } catch {} } })()`
  if (!isLinux) check('DRM loads', await until(() => main(drm), 90000, 3000), await main(drm).catch(String))
  const lyrics = await main(ask('lyrics:get', { title: 'Bohemian Rhapsody', artist: 'Queen', album: 'A Night at the Opera', durationMs: 354000 }), 30000)
  if (!process.env.MOCK) check('synced lyrics load', lyrics.kind === 'synced', `${lyrics.kind}, ${lyrics.lines?.length || lyrics.message} lines`)
  const button = '<button data-testid="lyrics-button"><svg viewBox="0 0 16 16"></svg></button><button></button><button></button>' // the player bar needs a login
  await main(`{ const bar = document.createElement('div'); bar.id = 'smoke'; bar.innerHTML = '${button}'; document.body.append(bar) }`.replace(/^\{(.*)\}$/s, '(() => {$1})()'))
  await until(() => main("!!document.querySelector('#smoke [data-spicytop-lyrics]')"), 5000)
  await main("void document.querySelector('#smoke [data-spicytop-lyrics]')?.click()")
  check('lyrics button opens the lyrics', await until(() => main("!!document.querySelector('.stl-view.stl-shown')"), 5000))
  await main(key('l'))
  check('Ctrl+Shift+L closes them', await until(() => main("!document.querySelector('.stl-view')"), 5000))
  await main("void document.querySelector('#smoke')?.remove()")

  if (!isWindows && (!isLinux || process.env.AUDIO_ADS)) { // on Windows, the extension does this
    const ad = `new Promise(r => { const a = new Audio(); a.onloadedmetadata = () => r('silence of ' + a.duration.toFixed(1) + ' s'); a.onerror = () => r('error'); a.src = 'https://adstudio-assets.scdn.co/smoke.mp3' })`
    const got = await main(ad)
    check('silence in place of an audio ad', /^silence of 1\.\d s$/.test(got), got)
    // Songs come as `media` here, from addresses that the lists take for ads. There's nothing at this one, but it has to be asked for.
    for (const host of ['audio-fa.scdn.co', 'audio-fa-tls13.spotifycdn.com', 'audio-ak-spotify-com.akamaized.net']) {
      const song = await main(`new Promise(r => { const a = new Audio(), url = 'https://${host}/audio/smoke' + Date.now()
        const done = what => setTimeout(() => r(what + (performance.getEntriesByName(url).length ? ', asked for' : ', never asked for')), 300)
        a.onloadedmetadata = () => done('silence'); a.onerror = () => done('error'); a.src = url })`)
      check(`songs from ${host} aren't stopped`, song === 'error, asked for', song)
    }
  }

  // the store
  await main(key('s'))
  check('Ctrl+Shift+S opens the store', await until(() => store('!!window.spictfy && document.querySelectorAll("#grid .card").length > 10'), 60000), await store('document.querySelector("#msg").textContent').catch(String))
  if (!isLinux) {
    // Windows only tells the size. macOS also tells the place in the window, which was wrong once: there, the title bar comes on top.
    const area = await main("(r => [r.x, r.y, r.width, r.height].map(Math.round))(document.querySelector('main').getBoundingClientRect())")
    const view = isWindows ? [area[0], area[1], ...await store('[innerWidth, innerHeight]')] : await raw('place', '')
    if (!isWindows) area[1] += view.pop() - await main('innerHeight')
    check('it covers the centre area', view.every((v, i) => Math.abs(v - area[i]) < 4), { view, area })
  }
  const card = '[...document.querySelectorAll("#grid .card")].find(c => !/script/.test(c.querySelector(".meta").textContent))'
  const theme = await store(`${card}.querySelector('h3').textContent`)
  await store(`void ${card}.querySelector('.primary').click()`)
  check('installs a theme', await until(() => store('!!document.querySelector(".card.active")'), 20000), theme)
  check('Spotify gets its colours', await until(() => main(colour), 10000), await main(colour))
  const state = JSON.parse(fs.readFileSync(path.join(data, 'store', 'state.json')))
  check('saved like the Electron app does', state.theme?.name === theme, state.theme?.id)
  await store('spictfy.saveCustom({ title: "smoke", code: "body { --smoke: 42 }" })')
  check('own CSS works', await until(() => main("getComputedStyle(document.body).getPropertyValue('--smoke').trim() === '42'"), 5000))
  await store('void document.querySelector("#close").click()')
  check('the store closes', await until(() => store('document.visibilityState === "hidden"'), 5000) || !isWindows)
  await store('spictfy.removeTheme()')
  check('removes the theme', await until(async () => !(await main(colour)), 5000))

  // extensions
  fs.writeFileSync(path.join(data, 'store', 'state.json'), JSON.stringify({ ...state, theme: null, extensions: { [ID]: { id: ID, name: 'smoke', enabled: false } } }))
  fs.writeFileSync(path.join(data, 'store', 'ext-smoke_test_ext.js.js'), EXTENSION)
  await main('void (window.__old = true)')
  await store(`spictfy.setExtension('${ID}', true)`)
  check('switching on an extension reloads Spotify', await until(() => main('!window.__old'), 20000) && await spotifyOpen())
  if (!process.env.MOCK) {
    const got = await until(() => main('window.__smoke?.done && window.__smoke'), 60000)
    check('extension runs with the Spicetify API', got?.api === 'object', got || await main('({ boot: !!window.__spictfyBoot, ready: !!window.__spictfyPlatformReady })'))
    check('it finds elements by Spicetify\'s names', got?.className !== 'none', got?.className)
    check('it can reach other sites', got?.other === '200 true', got?.other)
    if (!isLinux) {
      check('blocks ads and trackers', got?.tracker === 'stopped', got?.tracker)
      if (isWindows) check('harmless files in place of some', got?.standIn === 'yes', got?.standIn)
      // Chromium puts uBlock's background part to sleep after 30 seconds. Disabling the extension then once stopped all of Spotify's requests.
      if (isWindows) await sleep(40000)
      await store('spictfy.setBlocker(false)')
      const tracker = "fetch('https://bat.bing.com/bat.js', { mode: 'no-cors' }).then(() => 'loaded', () => 'stopped')"
      check('the switch turns that off', await until(async () => (await main(tracker)) === 'loaded', 10000))
      await store('spictfy.setBlocker(true)')
      check('and on again', await until(async () => (await main(tracker)) === 'stopped', 10000))
      for (let i = 0; i < 6; i++) await store(`spictfy.setBlocker(${i % 2 === 1})`)
      check('also after flipping it six times quickly', await until(async () => (await main(tracker)) === 'stopped', 10000))
      await raw('main', "window.__old = true; location.reload(); '0'")
      check('Spotify still loads after that', await until(() => main('!window.__old'), 20000) && await spotifyOpen())
    }
  }
  await store(`spictfy.removeExtension('${ID}')`)
  await until(() => main('!window.__spictfyBoot'), 20000)

  if (isWindows) {
    const second = spawn(exe, [], { env: { ...process.env, SPICYTOP_DATA: data } })
    check('only one copy runs', await Promise.race([new Promise(r => second.on('exit', () => r(true))), sleep(10000)]) && !exited)
    second.kill()
    // castlabs' test page plays DRM content and shows what Widevine's licence server thinks of this app
    await spotifyOpen()
    await raw('main', "location.href = 'https://castlabs.github.io/wv-vmp-lab/'; '0'") // main() would wait for an answer from the page that's gone
    await until(() => main("location.host === 'castlabs.github.io' && !!document.getElementById('loadContentBtn')"), 20000)
    await main("void document.getElementById('loadContentBtn').click()")
    const status = await until(() => main("(document.body.innerText.match(/<<[^\\n]*(PLATFORM_\\w+)/) || [])[1]"), 40000)
    check('DRM licence', /^PLATFORM_(SECURE_STORAGE_)?SOFTWARE_VERIFIED$/.test(status), status || `no answer, the page says: ${await main('document.body.innerText.slice(-1500)').catch(e => e.message)}`)
  }
}

const limit = setTimeout(() => { console.log('FAIL took too long'); end(1) }, 6 * 60000)
function end(code) {
  clearTimeout(limit)
  if (code) console.log('\n--- app output ---\n' + (log || '').slice(-4000))
  app?.kill()
  setTimeout(() => { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); process.exit(code) }, 500)
}
smoke().catch(e => { console.error(e); failed++ }).finally(() => end(failed ? 1 : 0))

// TEMPORARY: pictures of themes on the real page, pretending to be Windows. node scripts/look.js <old|new> theme …
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'look-'))
fs.writeFileSync(path.join(profile, 'updates.json'), '{"automatic":false}')
const [label, ...want] = process.argv.slice(2)
let app, log = ''
const start = () => { log = ''; app = spawn(require('electron'), ['.', '--no-sandbox', '--no-login', '--store', `--user-data-dir=${profile}`, '--remote-debugging-port=9555', '--inspect=9556'], { stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d }) }
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((y, n) => { ws.onopen = y; ws.onerror = n })
  let id = 0; const w = new Map(); ws.onmessage = m => { const d = JSON.parse(m.data); w.get(d.id)?.(d); w.delete(d.id) }
  const send = (method, params = {}) => new Promise(y => { w.set(++id, y); ws.send(JSON.stringify({ id, method, params })) })
  return { send, run: async e => { const { result, error } = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (error || result.exceptionDetails) throw new Error(JSON.stringify(error || result.exceptionDetails.exception?.description)); return result.result.value } }
}
const list = async p => (await fetch(`http://127.0.0.1:${p}/json`)).json()
const until = async (f, ms) => { for (const e = Date.now() + ms; Date.now() < e; await sleep(300)) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v } throw new Error('timeout ' + f) }
;(async () => {
  start(); await sleep(25000); try { process.kill(app.pid) } catch {} ; require('child_process').spawnSync('pkill', ['-f', profile]); await sleep(2500)
  start()
  const page = await connect(await until(async () => (await list(9555)).find(t => t.url.startsWith('https://open.spotify.com')), 40000))
  const node = await connect((await list(9556))[0])
  await node.run(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].setContentSize(1078, 645)`)
  const v = /Chrome\/(\d+)/.exec(await page.run('navigator.userAgent'))[1]
  await page.send('Network.enable')
  await page.send('Emulation.setUserAgentOverride', { userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`, platform: 'Win32', userAgentMetadata: { platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', model: '', mobile: false, brands: [{ brand: 'Chromium', version: v }] } })
  const go = async u => { await page.run(`void (location.href = '${u}')`); await sleep(9000) }
  await go('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')
  const view = await connect(await until(async () => (await list(9555)).find(t => t.url.endsWith('store/index.html')), 20000))
  const call = async e => { const r = await view.run(`(async () => window.spictfy.${e})()`); if (!r.ok) throw new Error(r.error); return r.data }
  const themes = []
  for (let n = 1; n && n < 4;) { const r = await call(`themes(${n})`); themes.push(...r.items); n = r.next }
  await view.run('window.spictfy.close()').catch(() => {})
  const info = `(() => { const q = s => document.querySelector(s); const nav = q('#global-nav-bar'), top = nav?.parentElement.closest('[class*="top-container"]') || nav?.parentElement; const c = e => e && getComputedStyle(e); const r = e => { const b = e?.getBoundingClientRect(); return b && [b.x, b.y, b.width, b.height].map(Math.round).join(',') }
    return JSON.stringify({ html: document.documentElement.className, body: document.body.className, nav: r(nav), top: top?.className, topBox: r(top), padding: c(top)?.padding, gap: c(top)?.gap, grid: c(top)?.gridTemplateAreas, rows: c(top)?.gridTemplateRows, panelGap: c(top)?.getPropertyValue('--panel-gap'), kids: [...(top?.children || [])].map(k => k.tagName + '#' + k.id + '.' + String(k.className).slice(0, 60) + ' ' + r(k)), after: [document.body, document.documentElement, nav].map(e => { const a = getComputedStyle(e, '::after'); return a.content === 'none' ? '' : a.width + 'x' + a.height + ' ' + a.backdropFilter }), rules: (window.__spicytopSheets || []).map(s => s.cssRules.length) }) })()`
  const shot = async name => {
    console.log('INFO', label, name, await page.run(info))
    const { result } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 55 })
    console.log(`PIC:${label}-${name}:start`); for (const l of result.data.match(/.{1,4000}/g)) console.log(`PIC:${label}-${name}:${l}`)
  }
  await shot('none')
  for (const w of want) {
    const [name, script] = w.split('+')
    const t = themes.find(t => t.name.toLowerCase() === name.toLowerCase())
    if (!t) { console.log('INFO no theme', name); continue }
    try {
      await call(`installTheme(${JSON.stringify(t.id)})`)
      if (script) { await call('setThemeScripts(true)'); await sleep(13000) } else { await page.run("document.body.classList.add('windows', 'global-nav-centered')"); await sleep(2500) }
      await shot(w.replace(/\W+/g, '_'))
      if (script) { await call('removeTheme()'); await sleep(8000) } else await page.run("document.body.classList.remove('windows', 'global-nav-centered')")
    } catch (e) { console.log('INFO', name, e.message) }
  }
})().catch(e => console.log('FAIL', e.stack, log.slice(-2000))).finally(() => { app.kill('SIGKILL'); process.exit() })

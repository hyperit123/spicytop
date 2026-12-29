// Temporary: what hangs when uBlock Origin Lite is switched off on Windows?
const { spawn } = require('child_process'); const fs = require('fs'), os = require('os'), path = require('path')
const sleep = ms => new Promise(r => setTimeout(r, ms)); const t0 = Date.now(); const say = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a)
const limit = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error('timeout ' + (what || '')) })])
async function round(n, ext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-')), port = 9300 + n
  if (ext) { // like the real test: an extension on, so Spotify's security policy is off
    fs.mkdirSync(path.join(data, 'store'), { recursive: true })
    fs.writeFileSync(path.join(data, 'store', 'state.json'), JSON.stringify({ theme: null, snippets: {}, extensions: { 'smoke/test/ext.js': { id: 'smoke/test/ext.js', name: 'smoke', enabled: true } } }))
    fs.writeFileSync(path.join(data, 'store', 'ext-smoke_test_ext.js.js'), 'window.__smoke = 1')
  }
  const app = spawn(path.resolve(process.argv[2]), ['--no-login'], { env: { ...process.env, SPICYTOP_DATA: data, SPICYTOP_BROWSER: `--remote-debugging-port=${port}` } })
  app.stderr.on('data', d => say('stderr', String(d).trim())); app.on('exit', c => say('exit', c))
  let rest = ''; const waiting = new Map(); let id = 0
  app.stdout.on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) try { const { id, result } = JSON.parse(x); waiting.get(id)?.(result) } catch {} })
  const raw = (view, js) => limit(new Promise(y => { waiting.set(++id, y); app.stdin.write(JSON.stringify({ id, view, js }) + '\n') }), 5000, 'raw').catch(e => e.message)
  await sleep(9000)
  const targets = () => fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())
  let list; for (let i = 0; i < 20 && !list; i++) { list = await targets().catch(() => null); if (!list) await sleep(500) }
  if (!list) say('no debugging port')
  const page = list?.find(t => t.url.startsWith('https://open.spotify.com')); say(`round ${n}`, (list || []).map(t => t.type + ' ' + t.url.slice(0, 70)).join(' | '))
  const ws = page ? new WebSocket(page.webSocketDebuggerUrl) : { send() {}, close() {} }; if (page) await new Promise(r => { ws.onopen = r }); let k = 0; const open = new Map(), net = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) return open.get(d.id)?.(d.result || d.error); const p = d.params
    if (d.method === 'Network.requestWillBeSent') net.set(p.requestId, p.request.url); if (/loadingFinished|loadingFailed|responseReceived$/.test(d.method)) net.delete(p.requestId)
    if (/crash|Inspector|frameStarted|dialog|Navigated/i.test(d.method)) say('  event', d.method, JSON.stringify(p).slice(0, 150)) }
  const cdp = (method, params = {}) => limit(new Promise(y => { open.set(++k, y); ws.send(JSON.stringify({ id: k, method, params })) }), 5000, method).catch(e => e.message)
  if (page) { await cdp('Network.enable'); await cdp('Page.enable'); await cdp('Inspector.enable') }
  const ev = async e => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return typeof r === 'string' ? r : r?.result?.value ?? JSON.stringify(r).slice(0, 150) }
  const f = (u, o = '') => `Promise.race([fetch('${u}', {mode:'no-cors'${o}}).then(()=>'loaded',e=>'stopped'), new Promise(r=>setTimeout(()=>r('PENDING'),3500))])`
  say('extension:', ext, await ev('typeof window.__smoke + typeof window.__spictfyBoot'))
  await raw('main', "__TAURI_INTERNALS__.invoke('page', { name: 'store:toggle', args: [] });0"); await sleep(3000)
  for (let i = 0; i < 6; i++) {
    const on = i % 2 === 1
    say(on ? 'ON ' : 'OFF', 'store says', await raw('store', `window.__r = 'waiting'; spictfy.setBlocker(${on}).then(r => { __r = JSON.stringify(r) }, e => { __r = String(e) }); 0`))
    await sleep(700)
    const [a, b, c, d, e] = await Promise.all([raw('store', '__r'), raw('main', '1+1'), ev('2+2'), ev(f('https://bat.bing.com/bat.js?' + i)), ev(f('https://example.com/?' + i))])
    say('   ', { store: a, evalInApp: b, evalByPort: c, bing: d, example: e, open: [...net.values()].map(u => u.slice(0, 80)).slice(0, 8) })
    if (d === 'PENDING' || /timeout/.test(String(b) + c)) { say('    again after 6 s'); await sleep(6000); say('   ', { evalInApp: await raw('main', '1+1'), evalByPort: await ev('2+2'), example: await ev(f('https://example.com/?x' + i)), targets: (await targets().catch(e => [])).map(t => t.type + ' ' + t.url.slice(0, 60)) }) }
  }
  ws.close(); app.stdin.end(); await sleep(1500); app.kill()
}
;(async () => { for (const n of [1, 2, 3, 4]) await round(n, n % 2 === 0).catch(e => say('round', n, e.message)); process.exit() })()
setTimeout(() => process.exit(), 280000)

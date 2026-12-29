// (also after the change to uBlock's own setting)
// Temporary: what hangs when uBlock Origin Lite is switched off on Windows?
// node debug-blocker.js <app> <port|-> <open|closed> <ext|noext> <seconds to wait before each flip…>
const { spawn, execFileSync } = require('child_process'); const fs = require('fs'), os = require('os'), path = require('path')
const sleep = ms => new Promise(r => setTimeout(r, ms)); const t0 = Date.now(); const say = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a)
const [exe, port, shown, ext, ...waits] = process.argv.slice(2)
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-')), ID = 'smoke/test/ext.js'
fs.mkdirSync(path.join(data, 'store'), { recursive: true })
if (ext === 'ext') {
  fs.writeFileSync(path.join(data, 'store', 'state.json'), JSON.stringify({ theme: null, snippets: {}, extensions: { [ID]: { id: ID, name: 'smoke', enabled: true } } }))
  fs.writeFileSync(path.join(data, 'store', 'ext-smoke_test_ext.js.js'), eval(fs.readFileSync(path.join(__dirname, 'smoke-rust.js'), 'utf8').match(/const EXTENSION = (`[\s\S]*?`)\r?\n/)[1]))
}
let app, rest = '', id = 0; const waiting = new Map()
function start() {
  app = spawn(path.resolve(exe), ['--no-login'], { env: { ...process.env, SPICYTOP_DATA: data, SPICYTOP_BROWSER: port === '-' ? '' : '--remote-debugging-port=' + port } })
  app.stderr.on('data', d => say('stderr', String(d).trim())); app.on('exit', c => say('exit', c))
  app.stdout.on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) try { const { id, result } = JSON.parse(x); waiting.get(id)?.(result) } catch {} })
}
const raw = (view, js, ms = 5000) => Promise.race([new Promise(y => { waiting.set(++id, y); app.stdin.write(JSON.stringify({ id, view, js }) + '\n') }), sleep(ms).then(() => 'NO ANSWER')])
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(100) } return false }
const targets = async () => port === '-' ? '' : fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).then(l => l.map(t => t.type + ' ' + t.url.slice(0, 45)).join(' | '), String)
const ps = c => { try { return execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8', timeout: 20000 }).trim() } catch (e) { return String(e.message).slice(0, 200) } }
const cpu = () => ps("Get-Process msedgewebview2 | % { \"$($_.Id):$([math]::Round($_.CPU,1))\" } | Join-String -Separator ' '".replace("| Join-String -Separator ' '", '')).replace(/\s+/g, ' ')
const tracker = "window.__r = 'pending'; fetch('https://bat.bing.com/bat.js?" + "N', { mode: 'no-cors' }).then(() => { __r = 'loaded' }, () => { __r = 'stopped' }); 0"
;(async () => {
  if (ext === 'off') { // starts with the blocker off, then restarts, on, restarts
    const ready = async what => { await until(async () => (await raw('main', "!!document.querySelector('main') && document.readyState")) === '"complete"', 40000); await sleep(1000); await raw('main', tracker.replace('N', Math.random())); await sleep(2000); say(what, await raw('main', '__r'), fs.readFileSync(path.join(data, 'blocker.json'), 'utf8')) }
    const again = async () => { app.stdin.end(); await sleep(3000); app.kill(); await sleep(3000); start() }
    fs.writeFileSync(path.join(data, 'blocker.json'), '{"on":false}')
    start(); await ready('off at first start, expect loaded:')
    await again(); await ready('restarted, expect loaded:')
    await raw('main', "__TAURI_INTERNALS__.invoke('page', { name: 'store:toggle', args: [] });0"); await sleep(3000)
    await raw('store', "spictfy.setBlocker(true).then(r => { __b = JSON.stringify(r) }, e => { __b = String(e) }); 0"); await sleep(3000); say(await raw('store', '__b')); await ready('switched on, expect stopped:')
    await again(); await ready('restarted, expect stopped:')
    app.stdin.end(); await sleep(1500); app.kill(); process.exit()
  }
  start()
  await until(async () => (await raw('main', "!!document.querySelector('main') && document.readyState")) === '"complete"', 40000)
  await sleep(4000)
  await raw('main', "__TAURI_INTERNALS__.invoke('page', { name: 'store:toggle', args: [] });0"); await sleep(3000)
  if (shown === 'closed') { await raw('store', 'document.querySelector("#close").click();0'); await sleep(500) }
  say('ready;', await targets())
  let hangs = 0
  for (const [i, w] of waits.entries()) {
    await raw('store', 'spictfy.setBlocker(true);0'); await sleep(2000)
    if (i) { await raw('main', tracker.replace('N', 'on' + i)); await sleep(1500); say('  on again, expect stopped:', await raw('main', '__r')) }
    await raw('main', 'window.__old = 1; location.reload(); 0')
    await until(async () => (await raw('main', "!window.__old && !!document.querySelector('main') && document.readyState" + (ext === 'ext' ? " + !!window.__smoke?.done" : ''))).startsWith('"complete'), 20000)
    if (ext === 'ext') await until(async () => (await raw('main', '!!window.__smoke?.done')) === 'true', 15000)
    await sleep(w * 1000)
    const before = await targets()
    await raw('store', 'window.__b = null; window.__t0 = Date.now(); spictfy.setBlocker(false).then(r => { __b = JSON.stringify(r) + " after " + (Date.now() - __t0) + " ms" }, e => { __b = String(e) });0')
    await until(async () => (await raw('store', '__b')) !== 'null', 16000); say('  switch:', await raw('store', '__b'))
    const first = await raw('main', tracker.replace('N', i)); await sleep(1500)
    const after = await raw('main', '__r'); const hung = first === 'NO ANSWER' || after === 'NO ANSWER'
    say(`flip ${i}, ${w} s after loading:`, hung ? 'HANGS' : 'fine', first, after, port === '-' ? '' : /background/.test(before) ? 'extension awake' : 'extension asleep')
    if (!hung) continue
    say('  targets:', await targets(), '| store:', await raw('store', '1+1'))
    const a = cpu(); await sleep(3000); say('  cpu before:', a); say('  cpu 3+ s on:', cpu())
    say(ps("Get-CimInstance Win32_Process -Filter \"name='msedgewebview2.exe'\" | % { \"$($_.ProcessId) $(if ($_.CommandLine -match '--type=([a-z-]+)') { $matches[1] }) $(if ($_.CommandLine -match '--extension-process') { 'ext' }) $(if ($_.CommandLine -match 'utility-sub-type=(\\S+)') { $matches[1] })\" }").replace(/\r?\n/g, ' ; '))
    say('  later:', await raw('main', '1+1')); await raw('store', 'spictfy.setBlocker(true);0'); await sleep(2000)
    say('  blocker on again:', await raw('main', '1+1'))
    if (++hangs === 2) break
    await raw('store', `spictfy.setExtension('${ID}', true);0`); await sleep(8000); say('  after reload:', await raw('main', '1+1'))
  }
  app.stdin.end(); await sleep(1000); app.kill(); process.exit()
})()
setTimeout(() => { say('time is up'); app.kill(); process.exit() }, 330000)

// How long does the app take to show Spotify, and how much memory and processor time does it use? No Spotify login needed.
//   node scripts/measure.js <path to app> [name=--switch,--other-switch …]      (RUST=1 for the Rust app, ROUNDS=3, REST=20 seconds before it measures)
//   THEME=hazy installs that theme first (or none, dribbblish, text). USE=5 also goes from page to page for 5 minutes like a listener would, samples all the way,
//   then leaves the app alone for a minute: "most" is what counts for a limit, and "moves" is how far it gets from its lowest value.
// Every name is one variant with extra switches; "base" always runs. name=/path is another app. The Rust app needs a build with --features smoke.
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const exe = path.resolve(process.argv[2])
const isWindows = process.platform === 'win32', isMac = process.platform === 'darwin'
const rust = !!process.env.RUST
const variants = [['base', []], ...process.argv.slice(3).map(v => { const i = v.indexOf('='); return [v.slice(0, i), v.slice(i + 1).split(',').filter(Boolean)] })]
const ROUNDS = Number(process.env.ROUNDS || 3), REST = Number(process.env.REST || 20)
const USE = Number(process.env.USE || 0), THEME = process.env.THEME || 'none'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] })

// [{ pid, parent, type, memory (MB, its own part), cpu (seconds) }] of the app and everything it started
function processes(root) {
  let all
  if (isWindows) {
    all = JSON.parse(sh('powershell', ['-NoProfile', '-Command', `$m = @{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | % { $m[[int]$_.IDProcess] = $_.WorkingSetPrivate }
      Get-CimInstance Win32_Process | % { [pscustomobject]@{ pid = $_.ProcessId; parent = $_.ParentProcessId; cmd = $_.CommandLine; memory = $m[[int]$_.ProcessId] / 1MB; cpu = ($_.KernelModeTime + $_.UserModeTime) / 1e7 } } | ConvertTo-Json -Compress`]))
  } else {
    all = sh('ps', ['-axww', '-o', 'pid=,ppid=,time=,args=']).trim().split('\n').map(l => {
      const [, pid, parent, time, cmd] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)
      const cpu = isMac ? time.split(':').reduce((s, p) => s * 60 + parseFloat(p), 0) : 0
      return { pid: Number(pid), parent: Number(parent), cmd, cpu }
    })
  }
  const mine = [], find = pid => { const p = all.find(p => p.pid === pid); if (p) mine.push(p); all.filter(c => c.parent === pid && c.pid !== pid).forEach(c => find(c.pid)) }
  find(root)
  if (isMac && rust) mine.push(...all.filter(p => /com\.apple\.WebKit\.(WebContent|GPU|Networking)/.test(p.cmd)))
  for (const p of mine) {
    p.type = /--type=([\w-]+)/.exec(p.cmd)?.[1] || /com\.apple\.WebKit\.(\w+)/.exec(p.cmd)?.[1] || 'main'
    if (p.type === 'utility') p.type = /utility-sub-type=(\w+)/.exec(p.cmd)?.[1] || p.type
    if (process.platform === 'linux') {
      try {
        const s = sh('sudo', ['cat', `/proc/${p.pid}/smaps_rollup`]), kb = k => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)?.[1] || 0)
        p.memory = (kb('Private_Clean') + kb('Private_Dirty')) / 1024
        p.pss = kb('Pss') / 1024
        const t = fs.readFileSync(`/proc/${p.pid}/stat`, 'utf8').split(') ')[1].split(' ')
        p.cpu = (Number(t[11]) + Number(t[12])) / 100
      } catch { p.memory = p.pss = 0 } // gone already
    } else if (isMac) {
      try {
        const [, n, unit] = /phys_footprint:\s+([\d.]+)\s*(\w+)/i.exec(sh('sudo', ['footprint', String(p.pid)])) // "phys_footprint: 123 MB", what Activity Monitor shows
        p.memory = n * { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 }[unit]
      } catch { p.memory = 0 }
    }
  }
  return mine
}

// What the store writes when someone installs a theme (store.js)
const RAW = 'https://raw.githubusercontent.com', OFFICIAL = `${RAW}/spicetify/spicetify-themes/master`
const THEMES = {
  hazy: { css: `${RAW}/Astromations/Hazy/main/user.css`, imports: ['https://cdn.jsdelivr.net/gh/astromations/hazy/app.css'], colours: `${RAW}/Astromations/Hazy/main/color.ini` },
  dribbblish: { css: `${OFFICIAL}/Dribbblish/user.css`, colours: `${OFFICIAL}/Dribbblish/color.ini` },
  text: { css: `${OFFICIAL}/text/user.css`, colours: `${OFFICIAL}/text/color.ini` }
}
async function installTheme(data) {
  if (THEME === 'none') return
  const t = THEMES[THEME]
  const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} for ${url}`); return r.text() }
  const schemes = {}
  let section
  for (const line of (await get(t.colours)).split(/\r?\n/)) {
    const [, name] = /^\s*\[\s*(.+?)\s*\]/.exec(line) || [], [, k, v] = /^\s*([^=;]+?)\s*=\s*([^;]*?)\s*(;|$)/.exec(line) || []
    if (name) section = schemes[name] = {}
    else if (k && section) section[k] = v
  }
  const imports = {}
  for (const u of t.imports || []) imports[u] = await get(u)
  const dir = path.join(data, 'store'), names = Object.keys(schemes)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'theme.css'), await get(t.css))
  fs.writeFileSync(path.join(dir, 'theme-imports.json'), JSON.stringify(imports))
  fs.writeFileSync(path.join(dir, 'schemes.json'), JSON.stringify(schemes))
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ theme: { id: THEME, name: THEME, user: 'x', repo: 'x', scheme: names[0], schemes: names, scripts: [], scriptsOn: false }, snippets: {}, custom: {}, extensions: {} }))
}

// One step of someone looking around: scroll, open a playlist, album or artist that wasn't open yet, go Home when there's none
const STEP = `(() => {
  const seen = window.__been ||= [], main = document.querySelector('main')
  const box = [...document.querySelectorAll('main [data-overlayscrollbars-viewport], main .main-view-container__scroll-node, main *')].find(e => e.scrollHeight > e.clientHeight + 300 && /auto|scroll/.test(getComputedStyle(e).overflowY)) || main?.closest('[data-overlayscrollbars-viewport]')
  if (box) box.scrollTop += box.clientHeight * 2
  if ((window.__steps = (window.__steps || 0) + 1) % 3) return JSON.stringify([location.pathname, seen.length])
  const next = [...document.querySelectorAll('main a[href^="/playlist/"], main a[href^="/album/"], main a[href^="/artist/"]')].find(a => !seen.includes(a.getAttribute('href')))
  if (next) { seen.push(next.getAttribute('href')); next.click() } else document.querySelector('[data-testid="home-button"], a[href="/"]')?.click()
  return JSON.stringify([location.pathname, seen.length])
})()`

async function open(data, extra) {
  let use = exe
  const env = Object.fromEntries(extra.filter(e => /^[A-Z_0-9]+=/.test(e)).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1).replaceAll('+', ' ')])) // name=SETTING=value
  extra = extra.filter(e => !/^[A-Z_0-9]+=/.test(e))
  if (extra[0]?.startsWith('/')) [use, extra] = [extra[0], extra.slice(1)]
  const t0 = Date.now()
  const port = 9400 + Math.floor(Math.random() * 500)
  const args = rust ? ['--no-login'] : [`--user-data-dir=${data}`, `--remote-debugging-port=${port}`, '--no-login', ...(isMac ? ['--use-mock-keychain'] : []), ...extra]
  const app = spawn(use, args, { env: { ...process.env, ...env, SPICYTOP_DATA: data }, stdio: ['pipe', 'pipe', 'ignore'] })
  let id = 0, rest = ''
  const waiting = new Map()
  app.stdout.on('data', d => { if (!rust) return String(d).split('\n').filter(l => l.startsWith('[memory]')).forEach(l => console.log(l)); const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) try { const { id, result } = JSON.parse(x); waiting.get(id)?.(JSON.parse(result)) } catch {} })
  const ask = js => rust
    ? Promise.race([new Promise(y => { waiting.set(++id, y); app.stdin.write(JSON.stringify({ id, view: 'main', js }) + '\n') }), sleep(3000)])
    : (async () => {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('open.spotify.com'))
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((y, n) => { ws.onopen = y; ws.onerror = n })
      const answer = new Promise(y => { ws.onmessage = m => y(JSON.parse(m.data).result?.result?.value) })
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: js, returnByValue: true } }))
      const v = await answer
      ws.close()
      return v
    })()
  // when Spotify's own code has drawn the page, by the page's own clock
  const ready = `(() => { const m = document.querySelector('main'); if (location.host !== 'open.spotify.com' || !m) return 0; window.__seen ||= Date.now(); return JSON.stringify([Math.round(performance.timeOrigin), window.__seen]) })()`
  let shown
  while (!shown && Date.now() - t0 < 60000) { try { shown = JSON.parse(await ask(ready)) || null } catch {} if (!shown) await sleep(50) }
  return { app, ask, command: view => app.stdin.write(JSON.stringify({ id: ++id, view }) + '\n'), port: rust ? 9333 : port, page: shown ? shown[0] - t0 : NaN, shown: shown ? shown[1] - t0 : NaN }
}
// PROBE=1: what is it that grew, and what gives it back? Asks Chromium through its debugging port.
async function probe(run, total) {
  if (isMac) {
    const state = what => {
      console.log(`probe ${what}: ${total().map(([k, v]) => `${k} ${v}`).join(', ')}`)
      const page = processes(run.app.pid).filter(p => /WebContent|GPU/.test(p.type)).sort((a, b) => b.memory - a.memory).slice(0, 2)
      for (const p of page) console.log(`probe   ${p.type}: ` + sh('sudo', ['footprint', String(p.pid)]).split('\n').map(l => /^\s*([\d.]+ [KMG]B)\s+.*?\s{2,}\d+\s+(.+?)\s*$/.exec(l)).filter(m => m && /MB|GB/.test(m[1])).map(m => `${m[2]} ${m[1]}`).join(', '))
    }
    state('before')
    run.command('clear')
    await sleep(6000)
    state('memory cache cleared')
    sh('notifyutil', ['-p', 'org.WebKit.lowMemory'])
    await sleep(6000)
    state('told that memory is low')
    return
  }
  const page = (await (await fetch(`http://127.0.0.1:${run.port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('open.spotify.com'))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((y, n) => { ws.onopen = y; ws.onerror = n })
  let id = 0
  const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result || d.error) }
  const send = (method, params = {}) => new Promise(y => { waiting.set(++id, y); ws.send(JSON.stringify({ id, method, params })) })
  await send('Performance.enable')
  const state = async what => {
    await sleep(6000)
    const m = Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
    console.log(`probe ${what}: ${total().map(([k, v]) => `${k} ${v}`).join(', ')} | JS ${(m.JSHeapUsedSize / 1048576).toFixed(0)} of ${(m.JSHeapTotalSize / 1048576).toFixed(0)} MB, ${m.Nodes} nodes, ${m.JSEventListeners} listeners, ${m.Documents} documents`)
  }
  await state('before')
  console.log('  ', JSON.stringify(await send('Memory.simulatePressureNotification', { level: 'moderate' })))
  await state('pressure moderate')
  console.log('  ', JSON.stringify(await send('Memory.simulatePressureNotification', { level: 'critical' })))
  await state('pressure critical')
  await send('HeapProfiler.collectGarbage')
  await state('garbage collected')
  await send('Memory.forciblyPurgeJavaScriptMemory')
  await state('purged')
  await send('Page.reload')
  await sleep(15000)
  await state('reloaded')
  ws.close()
}
async function close({ app }) {
  const gone = new Promise(r => app.on('exit', r))
  if (isWindows) try { sh('taskkill', ['/PID', String(app.pid)]) } catch {}
  else app.kill()
  await Promise.race([gone, sleep(6000)])
  if (app.exitCode === null) { try { if (isWindows) sh('taskkill', ['/F', '/T', '/PID', String(app.pid)]); else app.kill('SIGKILL') } catch {} }
  await sleep(1500)
}
const middle = l => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]

;(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spicytop-measure-'))
  fs.writeFileSync(path.join(data, 'updates.json'), '{"automatic":false}')
  await installTheme(data)
  // the first start downloads Widevine and fills the cache; Linux starts again by itself after that
  for (let i = 0; i < 3; i++) {
    const first = await open(data, [])
    await sleep(8000)
    await close(first)
    if (process.platform === 'linux') try { sh('pkill', ['-f', data]) } catch {}
    await sleep(2000)
  }
  const got = new Map(variants.map(([n]) => [n, []]))
  for (let round = 0; round < ROUNDS; round++) {
    for (const [name, extra] of variants) {
      const run = await open(data, extra)
      await sleep(REST * 1000)
      const a = processes(run.app.pid)
      await sleep(15000)
      const b = processes(run.app.pid)
      const sum = (l, k) => l.reduce((s, p) => s + (p[k] || 0), 0)
      const types = {}
      for (const p of b) types[p.type] = Math.round((types[p.type] || 0) + (p.memory || 0))
      const r = { page: run.page, shown: run.shown, memory: sum(b, 'memory'), pss: sum(b, 'pss'), start: sum(a, 'cpu'), idle: (sum(b, 'cpu') - sum(a, 'cpu')) / 15 * 100, n: b.length }
      if (USE) {
        const seen = [r.memory], parts = {}
        let where
        for (const end = Date.now() + USE * 60000; Date.now() < end;) {
          for (let i = 0; i < 3; i++) { where = await run.ask(STEP).then(JSON.parse).catch(e => String(e)); await sleep(3500) }
          const now = processes(run.app.pid)
          seen.push(sum(now, 'memory'))
          if (seen.at(-1) >= Math.max(...seen)) { for (const k in parts) delete parts[k]; for (const p of now) parts[p.type] = Math.round((parts[p.type] || 0) + (p.memory || 0)) }
        }
        await sleep(60000)
        if (process.env.PROBE) await probe(run, () => { const t = {}; for (const p of processes(run.app.pid)) t[p.type] = Math.round((t[p.type] || 0) + (p.memory || 0)); return Object.entries({ all: Object.values(t).reduce((a, b) => a + b, 0), ...t }) }).catch(e => console.log('probe:', e))
        const after = sum(processes(run.app.pid), 'memory')
        Object.assign(r, { most: Math.max(...seen), usual: middle(seen), after, moves: Math.max(...seen, after) - Math.min(...seen, after) })
        console.log(`use ${name}: ${[...seen, after].map(v => v.toFixed(0)).join(' ')} | at most: ${JSON.stringify(parts)} | pages: ${where}`)
      }
      got.get(name).push(r)
      console.log(`run ${name}:`, Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(k === 'start' || k === 'idle' ? 1 : 0)}`).join(', '), JSON.stringify(types))
      await close(run)
    }
  }
  console.log(`\n${'variant'.padEnd(18)} page opens (ms)  Spotify shown (ms)  own memory (MB)  with shared (MB)  cpu to start (s)  idle cpu (%)`)
  for (const [name, l] of got) {
    const m = k => middle(l.map(r => r[k]))
    console.log(`RESULT ${name.padEnd(18)} ${String(m('page')).padStart(8)} ${String(m('shown')).padStart(14)} ${m('memory').toFixed(0).padStart(16)} ${m('pss').toFixed(0).padStart(16)} ${m('start').toFixed(1).padStart(16)} ${m('idle').toFixed(1).padStart(14)}`)
    if (USE) console.log(`USE    ${name.padEnd(18)} most ${m('most').toFixed(0)} MB, usual ${m('usual').toFixed(0)} MB, a minute after ${m('after').toFixed(0)} MB, moves ${m('moves').toFixed(0)} MB (${THEME})`)
  }
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  process.exit()
})()

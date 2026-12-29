// How long does the app take to show Spotify, and how much memory and processor time does it use? No Spotify login needed.
//   node scripts/measure.js <path to app> [name=--switch,--other-switch …]
// Every name is one variant with extra switches; "base" always runs. name=/path is another app, name=@x sets SPICYTOP_TRY. The Rust app needs a build with --features smoke.
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const exe = path.resolve(process.argv[2])
const isWindows = process.platform === 'win32', isMac = process.platform === 'darwin'
const rust = !!process.env.RUST
const variants = [['base', []], ...process.argv.slice(3).map(v => { const i = v.indexOf('='); return [v.slice(0, i), v.slice(i + 1).split(',').filter(Boolean)] })]
const ROUNDS = Number(process.env.ROUNDS || 3), REST = Number(process.env.REST || 20)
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
    p.type = /--type=([\w-]+)/.exec(p.cmd)?.[1] || /WebKit\.(\w+)/.exec(p.cmd)?.[1] || 'main'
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
      try { p.memory = parseFloat(/phys_footprint:\s+([\d.]+)\s*KB/i.exec(sh('sudo', ['footprint', '-f', 'bytes', String(p.pid)]))?.[1] || 0) || Number(/phys_footprint:\s+(\d+)/.exec(sh('sudo', ['footprint', '-f', 'bytes', String(p.pid)]))?.[1] || 0) / 1048576 } catch { p.memory = 0 }
    }
  }
  return mine
}

async function open(data, extra) {
  let use = exe, env = {}
  if (extra[0]?.startsWith('/')) [use, extra] = [extra[0], extra.slice(1)]
  if (extra[0]?.startsWith('@')) [env, extra] = [{ SPICYTOP_TRY: extra[0].slice(1) }, extra.slice(1)]
  const t0 = Date.now()
  const port = 9400 + Math.floor(Math.random() * 500)
  const args = rust ? ['--no-login'] : [`--user-data-dir=${data}`, `--remote-debugging-port=${port}`, '--no-login', ...(isMac ? ['--use-mock-keychain'] : []), ...extra]
  const app = spawn(use, args, { env: { ...process.env, ...env, SPICYTOP_DATA: data }, stdio: ['pipe', 'pipe', 'ignore'] })
  let id = 0, rest = ''
  const waiting = new Map()
  app.stdout.on('data', d => { if (!rust) return; const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) try { const { id, result } = JSON.parse(x); waiting.get(id)?.(JSON.parse(result)) } catch {} })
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
  const purge = async () => {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('open.spotify.com'))
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((y, n) => { ws.onopen = y; ws.onerror = n })
    for (const [id, [method, params]] of [['Memory.simulatePressureNotification', { level: 'critical' }], ['HeapProfiler.collectGarbage', {}]].entries()) {
      const answer = new Promise(y => { ws.onmessage = m => y(m.data) })
      ws.send(JSON.stringify({ id: id + 1, method, params }))
      console.log(method, String(await answer).slice(0, 200))
    }
    ws.close()
  }
  return { app, purge, t0, page: shown ? shown[0] - t0 : NaN, shown: shown ? shown[1] - t0 : NaN }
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
      if (process.env.PURGE && !rust) {
        await run.purge()
        await sleep(4000)
        const c = processes(run.app.pid), t = {}
        for (const p of c) t[p.type] = Math.round((t[p.type] || 0) + (p.memory || 0))
        console.log(`run ${name} after giving memory back:`, sum(c, 'memory').toFixed(0), JSON.stringify(t))
      }
      const types = {}
      for (const p of b) types[p.type] = Math.round((types[p.type] || 0) + (p.memory || 0))
      const r = { page: run.page, shown: run.shown, memory: sum(b, 'memory'), pss: sum(b, 'pss'), start: sum(a, 'cpu'), idle: (sum(b, 'cpu') - sum(a, 'cpu')) / 15 * 100, n: b.length }
      got.get(name).push(r)
      console.log(`run ${name}:`, Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(k === 'start' || k === 'idle' ? 1 : 0)}`).join(', '), JSON.stringify(types))
      await close(run)
    }
  }
  console.log(`\n${'variant'.padEnd(18)} page opens (ms)  Spotify shown (ms)  own memory (MB)  with shared (MB)  cpu to start (s)  idle cpu (%)`)
  for (const [name, l] of got) {
    const m = k => middle(l.map(r => r[k]))
    console.log(`RESULT ${name.padEnd(18)} ${String(m('page')).padStart(8)} ${String(m('shown')).padStart(14)} ${m('memory').toFixed(0).padStart(16)} ${m('pss').toFixed(0).padStart(16)} ${m('start').toFixed(1).padStart(16)} ${m('idle').toFixed(1).padStart(14)}`)
  }
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  process.exit()
})()

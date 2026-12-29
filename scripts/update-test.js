// Starts an installed older copy, clicks "Restart to update" and checks that the newest version comes back in its place.
//   node scripts/update-test.js <path to app>
// The workflows test-update.yml (published versions) and tauri.yml (before publishing, with scripts/fake-github.js) install such copies.
// Works with every kind of old copy: Electron (up to 0.0.4 on Windows and macOS, and Linux) and the Rust app built with --features smoke.
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const isWindows = process.platform === 'win32', isMac = process.platform === 'darwin'
const exe = path.resolve(process.argv[2])
const isRust = isWindows ? !fs.existsSync(path.join(exe, '..', 'resources', 'app.asar')) : isMac && !fs.existsSync(path.join(exe, '../../Resources/app.asar'))
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spicytop-update-'))
const [PAGES, MAIN] = [9790, 9791]
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = false
const check = (name, ok, info = '') => {
  if (!ok) failed = true
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? `: ${info}` : ''}`)
}
async function until(what, fn, ms, step = 300) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  throw new Error(`Gave up waiting: ${what}`)
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const powershell = code => sh('powershell', ['-NoProfile', '-Command', code])

// ---------- talking to the old copy ----------
async function evaluate(url, expression) {
  const ws = new WebSocket(url)
  await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = () => no(new Error('no connection')) })
  try {
    const answer = new Promise((yes, no) => { ws.onmessage = m => yes(JSON.parse(m.data)); ws.onclose = () => no(new Error('closed')) })
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    const { result } = await answer
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  } finally { ws.close() }
}
const list = async port => (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })).json()
const inMain = async code => evaluate((await list(MAIN))[0].webSocketDebuggerUrl,
  `(() => { const load = process.mainModule.require, { app } = load('electron'); ${code} })()`)

// Test machines share their address, and GitHub only allows a few anonymous questions per address: ask with their token
const useToken = () => process.env.GH_TOKEN && inMain(`const { net } = load('electron'), real = net.fetch.bind(net)
  if (net.withToken) return
  net.withToken = true
  net.fetch = (url, o = {}) => real(url, String(url).startsWith('https://api.github.com/') ? { ...o, headers: { ...o.headers, Authorization: 'Bearer ${process.env.GH_TOKEN}' } } : o)`)

const electron = {
  args: [`--user-data-dir=${profile}`, `--remote-debugging-port=${PAGES}`, `--inspect=${MAIN}`, '--store', ...(isMac ? ['--use-mock-keychain'] : [])],
  state: async () => { await useToken(); return JSON.parse(await inMain(`return JSON.stringify(load(app.getAppPath() + '/updater.js').view())`)) },
  store: async code => evaluate((await list(PAGES)).find(t => t.url.endsWith('store/index.html')).webSocketDebuggerUrl, code),
  running: async () => JSON.parse(await inMain('return JSON.stringify({ pid: process.pid, version: app.getVersion() })'))
}
// scripts/smoke-rust.js explains these
let count = 0
const waiting = new Map()
const ask = js => new Promise((yes, no) => {
  waiting.set(++count, r => { try { yes(JSON.parse(JSON.parse(r))) } catch (e) { no(e) } })
  setTimeout(no, 5000, new Error('no answer'))
  app.stdin.write(JSON.stringify({ id: count, view: 'store', js }) + '\n')
})
const rust = {
  args: ['--store'],
  state: async () => { await ask("spictfy.updateState().then(s => { window.__state = s.data }); 'null'"); await sleep(200); return ask('JSON.stringify(window.__state)') },
  store: async code => ask(`JSON.stringify(${code} ?? null)`),
  running: async () => ({ pid: app.pid, version: '' })
}
const old = isRust ? rust : electron

// ---------- the new copy, seen from the outside: installers start it without our debugging ports ----------
function outside(oldPid) {
  if (isWindows) {
    const found = powershell(`Get-Process spicytop -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne ${oldPid} } | Select-Object -First 1 | ForEach-Object { "$($_.Id)|$($_.Path)|$((Get-Item $_.Path).VersionInfo.ProductVersion)" }`)
    const [pid, file, version] = found.split('|')
    return version ? { pid: Number(pid), file, version: version.split('.').slice(0, 3).join('.') } : null
  }
  const pid = sh('pgrep', ['-x', 'spicytop']).split('\n').map(Number).find(p => p !== oldPid)
  return pid ? { pid, file: exe, version: sh('defaults', ['read', path.join(exe, '../../Info'), 'CFBundleShortVersionString']) } : null
}
const processes = () => (isWindows
  ? powershell('Get-CimInstance Win32_Process | Where-Object { $_.Name -match "spicytop|powershell|uninst" } | ForEach-Object { "$($_.ProcessId) < $($_.ParentProcessId) $($_.CreationDate) $($_.CommandLine)" }')
  : execFileSync('sh', ['-c', 'ps -axo pid,ppid,etime,args | grep -i "[s]picytop"; ls -d /tmp/.mount_* /tmp/appimage_extracted_* 2>/dev/null; true'], { encoding: 'utf8' })).slice(0, 6000)

// Up to 0.0.4, spicytop was another program in another folder on Windows. Nothing of that may stay, except for the user's own things.
function checkWindows(file) {
  const [local, roaming] = [process.env.LOCALAPPDATA, process.env.APPDATA]
  check('installed in its own folder', file.toLowerCase() === path.join(local, 'spicytop', 'spicytop.exe').toLowerCase(), file)
  check('the Electron version is gone', !fs.existsSync(path.join(local, 'Programs', 'spicytop', 'spicytop.exe')))
  const apps = powershell("Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object { $_.DisplayName -like 'spicytop*' } | ForEach-Object { $_.DisplayName + ' ' + $_.DisplayVersion }")
  check('Windows lists it once', apps.split('\n').length === 1, apps.replace(/\s+/g, ' '))
  const target = link => powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut('${link}').TargetPath`)
  for (const link of [path.join(roaming, 'Microsoft/Windows/Start Menu/Programs/spicytop.lnk'), path.join(powershell('[Environment]::GetFolderPath("Desktop")'), 'spicytop.lnk')]) {
    check(`${path.basename(path.dirname(link))} shortcut`, fs.existsSync(link) && target(link).toLowerCase() === file.toLowerCase(), target(link))
  }
}

// The Windows installer uses PowerShell, which looks through every module folder it knows. GitHub's machines add huge ones
// that turn seconds into minutes, so start the app with the folders a normal PC has.
const env = { ...process.env }
if (isWindows) {
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k]
  env.PSModulePath = `${env.ProgramFiles}\\WindowsPowerShell\\Modules;${env.SystemRoot || env.SYSTEMROOT}\\system32\\WindowsPowerShell\\v1.0\\Modules`
}

let app
async function main() {
  // something of the user's, where the app keeps it
  const data = path.join(isMac ? path.join(os.homedir(), 'Library/Application Support') : process.env.APPDATA || path.join(os.homedir(), '.config'), 'spicytop')
  const mine = path.join(data, 'themes', 'mine.css')
  fs.mkdirSync(path.dirname(mine), { recursive: true })
  fs.writeFileSync(mine, '/* mine */')

  let log = '', rest = '', now
  app = spawn(exe, old.args, { env })
  for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d })
  app.stdout.on('data', d => {
    const lines = (rest + d).split('\n')
    rest = lines.pop()
    for (const l of lines) try { const { id, result } = JSON.parse(l); waiting.get(id)?.(result) } catch {}
  })
  try {
    // Nothing is clicked up to here: it has to find and download the new version by itself. Linux restarts once for Widevine.
    const view = await until('the update is ready', async () => { const v = await old.state(); return v.status === 'ready' && v }, 150000)
      .catch(async e => { throw new Error(`${e.message}; now ${JSON.stringify(await old.state().catch(() => 'not running'))}`) })
    const { pid } = await old.running()
    check(`${view.version} (${isRust ? 'Rust' : 'Electron'}, ${view.kind}) found and downloaded ${view.latest}`, true)

    await until('the button', () => old.store("document.querySelector('#update .primary').textContent === 'Restart to update'"), 20000)
    await old.store("document.querySelector('#update .primary').click()").catch(() => {})
    const clicked = Date.now()
    let error
    await until('the old version closes', async () => {
      error = (await old.state().catch(() => null))?.error
      return error || !alive(pid)
    }, 120000)
    if (error) throw new Error(error)
    check('the old version closed', true)

    now = await until('the new version starts', async () => {
      const v = isWindows || isMac ? outside(pid) : await old.running()
      return v && v.pid !== pid && v
    }, isWindows ? 480000 : 120000, isWindows ? 3000 : 300) // the installer is slow on ARM; don't compete with it
    check(`${now.version} started ${Math.round((Date.now() - clicked) / 1000)} s after the click`, now.version === view.latest)
    if (process.platform === 'linux') {
      await until('Spotify opens', async () => (await list(PAGES)).some(t => t.url.includes('.spotify.com/')), 60000)
      check('Spotify opens in it', true)
    }
    if (isWindows) checkWindows(now.file)
    if (isMac) check('no copies left behind', !fs.readdirSync(path.join(exe, '../../../..')).some(f => /^\.spicytop-new/.test(f)))
    check("the user's own theme is still there", fs.existsSync(mine))
    await sleep(15000)
    check('it keeps running', alive(now.pid))
  } catch (e) {
    failed = true
    console.log('FAIL', e.message, '\n--- processes ---\n' + processes(), '\n--- app output ---\n' + log.slice(-3000))
  } finally {
    if (process.env.KEEP_RUNNING) return // for a picture
    if (isWindows) try { execFileSync('taskkill', ['/F', '/T', '/IM', 'spicytop.exe'], { stdio: 'ignore' }) } catch {}
    else for (const pid of [app.pid, now?.pid]) if (pid && alive(pid)) process.kill(pid)
    await sleep(2000)
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch {} // a stuck installer lives in there
  }
}

main().then(() => process.exit(failed ? 1 : 0))

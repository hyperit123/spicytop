// Starts an installed copy with an old version number, clicks "Restart to update" and checks that the newest release comes back.
//   node scripts/update-test.js <path to app>
// .github/workflows/test-update.yml builds and installs such copies. Afterwards scripts/smoke.js can check the updated app.
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const isWindows = process.platform === 'win32'
const exe = path.resolve(process.argv[2])
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spicytop-update-'))
const [PAGES, MAIN] = [9790, 9791]
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function until(what, fn, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  throw new Error(`Gave up waiting: ${what}`)
}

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
const list = async port => (await fetch(`http://127.0.0.1:${port}/json`)).json()
const inStore = async code => evaluate((await list(PAGES)).find(t => t.url.endsWith('store/index.html')).webSocketDebuggerUrl, code)
const inMain = async code => evaluate((await list(MAIN))[0].webSocketDebuggerUrl,
  `(() => { const load = process.mainModule.require, { app } = load('electron'); ${code} })()`)
const running = async () => JSON.parse(await inMain('return JSON.stringify({ pid: process.pid, version: app.getVersion() })'))
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

// The Windows installer starts the new version without our debugging ports, so look from the outside
const powershell = code => execFileSync('powershell', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim()
const windowsApp = () => {
  const version = powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`)
  const pid = Number(powershell(`(Get-Process spicytop -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).Id`))
  return pid ? { pid, version: version.split('.').slice(0, 3).join('.') } : null
}

async function main() {
  let log = ''
  let now
  const app = spawn(exe, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PAGES}`, `--inspect=${MAIN}`, '--store',
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])])
  for (const s of [app.stdout, app.stderr]) s.on('data', d => { log += d })
  try {
    // Nothing is clicked up to here: it has to find and download the new version by itself. Linux restarts once for Widevine.
    const state = () => inMain(`return JSON.stringify(load(app.getAppPath() + '/updater.js').view())`).then(JSON.parse)
    const view = await until('the update is ready', async () => {
      const v = await state()
      if (v.status === 'error') console.log('     ', v.error)
      return v.status === 'ready' && v
    }, 240000).catch(async e => { throw new Error(`${e.message}; now ${JSON.stringify(await state().catch(() => 'not running'))}`) })
    const old = await running()
    console.log(`ok   ${old.version} (${view.kind}) found and downloaded ${view.latest}`)

    await until('the button', () => inStore(`document.querySelector('#update .primary').textContent === 'Restart to update'`), 20000)
    await inStore(`document.querySelector('#update .primary').click()`)
    const clicked = Date.now()
    await until('the old version closes', async () => {
      const v = await state().catch(() => null)
      if (v?.status === 'error') console.log('     ', v.error)
      return !alive(old.pid)
    }, 120000)
    console.log('ok   the old version closed')

    now = await until('the new version starts', async () => {
      const v = isWindows ? windowsApp() : await running()
      return v && v.pid !== old.pid && v
    }, 120000)
    console.log(`${now.version === view.latest ? 'ok  ' : 'FAIL'} ${now.version} started ${Math.round((Date.now() - clicked) / 1000)} s after the click`)
    if (now.version !== view.latest) process.exitCode = 1
    if (!isWindows) {
      await until('Spotify opens', async () => (await list(PAGES)).some(t => t.url.includes('open.spotify.com')), 60000)
      console.log('ok   Spotify opens in it')
    }
    await sleep(5000)
    if (!alive(now.pid)) throw new Error('The new version closed again')
    console.log('ok   it keeps running')
  } catch (e) {
    console.log('FAIL', e.message, '\n--- app output ---\n' + log.slice(-4000))
    process.exitCode = 1
  } finally {
    if (isWindows) try { execFileSync('taskkill', ['/F', '/T', '/IM', 'spicytop.exe'], { stdio: 'ignore' }) } catch {}
    else for (const pid of [app.pid, now?.pid]) if (pid && alive(pid)) process.kill(pid)
    await sleep(2000)
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

main().then(() => process.exit())

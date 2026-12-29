// Updates from the GitHub releases, the way DashHub does it: check in the background, download, and wait until the user
// clicks "Restart to update". Nothing is installed without that click.
// Not electron-updater: on macOS that needs a paid Apple certificate, which these builds don't have.
// The file has to match the checksum GitHub lists for it, both after the download and right before installing.
const { app, net, session, shell } = require('electron')
const { execFile, spawn } = require('child_process')
const crypto = require('crypto')
const fs = require('original-fs') // Electron's own fs takes the app.asar inside the new version for a folder
const path = require('path')
const { promisify } = require('util')
const { version } = require('./package.json') // app.getVersion() is Electron's own when running from source

const run = promisify(execFile)
const REPO = 'hyperit123/spicytop'
const PAGE = `https://github.com/${REPO}/releases`
const FIRST_CHECK = 15000 // let Spotify load first
const EVERY = 6 * 60 * 60 * 1000
const STALLED = 60000

// ---------- state, shown in the store and the menu ----------
const settingsFile = () => path.join(app.getPath('userData'), 'updates.json')
const automatic = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).automatic !== false } catch { return true } }

let listener = () => {}
let release = null // the newer version, once there is one
// status: idle, checking, up_to_date, available, downloading, ready, installing or error
// asked: the user started this, so also show that there's nothing new or that it didn't work
const state = { status: 'idle', asked: false, progress: 0, error: '' }
const set = change => { Object.assign(state, change); listener() }
const busy = () => ['checking', 'downloading', 'installing'].includes(state.status)
const view = () => ({ ...state, version, latest: release?.version || null, kind: installed().kind, automatic: automatic() })

// ---------- finding a newer release ----------
// Tags look like v0.0.2-beta while the app itself is 0.0.2, so only the numbers count
const numbers = v => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(v) || []).slice(1).map(Number)
function newer(a, b) {
  const [x, y] = [numbers(a), numbers(b)]
  if (!x.length || !y.length) return false
  const i = x.findIndex((n, k) => n !== y[k])
  return i >= 0 && x[i] > y[i]
}

// How this copy was installed, and the end of the file name that updates it (artifactName in electron-builder.cjs).
// No file: it can't update itself, only point to the download.
function installed() {
  const { platform, arch, env, execPath } = process
  if (!app.isPackaged) return { kind: 'source' }
  if (platform === 'win32') return { kind: 'nsis', file: `-win-${arch}.exe` }
  if (platform === 'darwin') return { kind: 'mac', file: `-mac-${arch}.dmg` }
  if (env.APPIMAGE) return { kind: 'appimage', file: `-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage` }
  if (execPath.startsWith('/opt/')) return { kind: 'deb', file: `-linux-${arch === 'x64' ? 'amd64' : arch}.deb` }
  return { kind: 'other' }
}

// The newest release above this version that has a file for this computer, or null.
// Not /releases/latest: that one leaves out betas.
async function find() {
  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000)
  })
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is getting too many requests from your network. Try again in an hour.')
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`)
  const { file } = installed()
  let best = null
  for (const r of await res.json()) {
    if (r.draft || !newer(r.tag_name, best?.version || version)) continue
    const asset = file && (r.assets || []).find(a => a.name.endsWith(file) && a.state === 'uploaded')
    if (file && !asset) continue // still being uploaded, or not made for this system
    best = { version: numbers(r.tag_name).join('.'), page: `${PAGE}/tag/${encodeURIComponent(r.tag_name)}`, asset }
  }
  return best
}

async function check(asked = false) {
  if (busy()) return
  if (state.status === 'ready') return set({ asked: asked || state.asked })
  set({ status: 'checking', asked, error: '' })
  try {
    release = await find()
  } catch (e) {
    console.error('[spicytop] update check:', e.message)
    return set({ status: 'error', error: /^(GitHub|The)/.test(e.message) ? e.message : `No connection to GitHub (${e.message})` })
  }
  if (!release) {
    cleanUp()
    return set({ status: 'up_to_date' })
  }
  set({ status: 'available' })
  if (release.asset && automatic()) await download()
}

// ---------- downloading ----------
const downloadDir = () => path.join(app.getPath('userData'), 'update')
const fileFor = asset => path.join(downloadDir(), path.basename(asset.name))
const cleanUp = () => { try { fs.rmSync(downloadDir(), { recursive: true, force: true }) } catch {} } // Windows: the installer may still be running
const checksum = asset => /^sha256:([0-9a-f]{64})$/.exec(asset.digest || '')?.[1]

async function intact(asset) {
  try {
    const hash = crypto.createHash('sha256')
    for await (const chunk of fs.createReadStream(fileFor(asset))) hash.update(chunk)
    return hash.digest('hex') === checksum(asset)
  } catch { return false }
}

async function fetchFile(asset, onProgress) {
  const stop = new AbortController()
  let timer
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error('The download stopped halfway')), STALLED) }
  const out = await fs.promises.open(fileFor(asset), 'w')
  try {
    alive()
    const res = await net.fetch(asset.browser_download_url, { signal: stop.signal })
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`)
    let done = 0
    for await (const chunk of res.body) {
      alive()
      done += chunk.length
      if (done > asset.size) break // not the file GitHub listed
      await out.writeFile(chunk) // continues where the last one ended
      onProgress(done / asset.size)
    }
  } catch (e) {
    throw stop.signal.aborted ? stop.signal.reason : e
  } finally {
    clearTimeout(timer)
    await out.close()
  }
}

// Resolves to whether the new version is ready to install
async function download() {
  const { asset } = release
  set({ status: 'downloading', progress: 0, error: '' })
  try {
    if (!checksum(asset) || !asset.browser_download_url.startsWith(`${PAGE}/download/`)) throw new Error('GitHub lists no checksum for this file')
    if (!(await intact(asset))) { // it's still there if the app was closed before updating
      cleanUp()
      fs.mkdirSync(downloadDir(), { recursive: true })
      await fetchFile(asset, p => { if (Math.floor(p * 100) > Math.floor(state.progress * 100)) set({ progress: p }) })
      if (!(await intact(asset))) throw new Error("The downloaded file is damaged: its checksum doesn't match")
    }
    set({ status: 'ready' })
    return true
  } catch (e) {
    console.error('[spicytop] update download:', e.message)
    cleanUp()
    set({ status: 'error', error: e.message })
    return false
  }
}

// ---------- installing ----------
// Every installer puts the new version in place and returns the command that starts it, or null if it starts by itself.

const args = () => process.argv.slice(1).filter(a => !['--widevine-relaunched', '--appimage-extract-and-run'].includes(a))

// The same silent update electron-builder's own updater does: waits for this copy to close, installs, starts the new one
function installNsis(file) {
  return new Promise((yes, no) => {
    const p = spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' })
    p.on('error', no)
    p.on('spawn', () => { p.unref(); yes(null) })
  })
}

const macBundle = () => path.resolve(process.execPath, '../../..')
const macNear = name => path.join(path.dirname(macBundle()), `.${path.basename(macBundle(), '.app')}-${name}.app`) // same disk, so renaming is instant
const remove = p => fs.promises.rm(p, { recursive: true, force: true })
const mustWrite = dir => { try { fs.accessSync(dir, fs.constants.W_OK) } catch { throw new Error(`Your user account can't change files in ${dir}`) } }

async function installMac(file) {
  const bundle = macBundle()
  // Started from the .dmg, or from Downloads without being moved: macOS then runs a read-only copy
  if (!bundle.endsWith('.app') || bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) {
    throw new Error('Move spicytop to your Applications folder, open it from there and try again')
  }
  mustWrite(path.dirname(bundle))
  const [fresh, old, disk] = [macNear('new'), macNear('old'), path.join(downloadDir(), 'disk')]
  await remove(fresh)
  await remove(old)
  fs.mkdirSync(disk, { recursive: true })
  await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', disk, file])
  try {
    await run('ditto', [path.join(disk, 'spicytop.app'), fresh])
  } catch (e) {
    await remove(fresh).catch(() => {})
    throw e
  } finally {
    await run('hdiutil', ['detach', '-force', disk]).catch(() => {})
  }
  fs.renameSync(bundle, old) // the new version removes it once it runs (start())
  try { fs.renameSync(fresh, bundle) } catch (e) { fs.renameSync(old, bundle); throw e }
  return ['open', '-n', bundle, '--args', ...args()]
}

// Keeps the file's own name and place, so launchers and shortcuts still find it
async function installAppImage(file) {
  const target = process.env.APPIMAGE
  const fresh = `${target}.new`
  mustWrite(path.dirname(target))
  try {
    await fs.promises.copyFile(file, fresh)
    await fs.promises.chmod(fresh, 0o755)
    await fs.promises.rename(fresh, target)
  } catch (e) {
    await remove(fresh).catch(() => {})
    throw e
  }
  return [target, '--appimage-extract-and-run', ...args()] // as in playback.js
}

// The system asks for the password
async function installDeb(file) {
  try {
    await run('pkexec', ['apt-get', 'install', '-y', file], { maxBuffer: 1 << 26 })
  } catch (e) {
    if ([126, 127, 'ENOENT'].includes(e.code)) throw new Error('The system did not allow the installation')
    throw new Error(String(e.stderr || e.message).trim().split('\n').slice(-3).join('\n'))
  }
  return [process.execPath, ...args()]
}

const installers = { nsis: installNsis, mac: installMac, appimage: installAppImage, deb: installDeb }

// Start the new version once this one is gone. app.relaunch() would do that with a helper from the program files that were
// just replaced; a shell doesn't care. An AppImage also has to clear its unpacked copy first (at most 20 s): the new one
// unpacks to the same folder.
const WAIT = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; n=0; while [ -n "$2" ] && [ -d "$2" ] && [ $n -lt 100 ]; do sleep 0.2; n=$((n+1)); done; shift 2; exec "$@"'
function restart(command, win) {
  if (command) {
    const env = { ...process.env }
    for (const k of ['CHROME_DESKTOP', 'APPDIR', 'ARGV0']) delete env[k] // CHROME_DESKTOP: see playback.js
    spawn('/bin/sh', ['-c', WAIT, 'sh', String(process.pid), process.env.APPDIR || '', ...command], { detached: true, stdio: 'ignore', cwd: '/', env }).unref()
  }
  setTimeout(() => app.exit(0), 5000) // in case something keeps it open
  if (win && !win.isDestroyed()) win.destroy() // close() would let Spotify's page object while a song plays
  app.quit()
}

async function install(win) {
  if (busy() || !release) return
  if (!release.asset) return openPage()
  if (state.status !== 'ready' && !(await download())) return // automatic downloads are off, or the last one failed
  set({ status: 'installing', error: '' })
  try {
    if (!(await intact(release.asset))) throw new Error('The downloaded file changed on the disk')
    const command = await installers[installed().kind](fileFor(release.asset))
    await session.defaultSession.cookies.flushStore().catch(() => {}) // keep the Spotify login
    restart(command, win)
  } catch (e) {
    console.error('[spicytop] update install:', e.message)
    set({ status: 'error', asked: true, error: e.message }) // this version keeps working
  }
}

const openPage = () => shell.openExternal(release?.page || PAGE)

function setAutomatic(on) {
  fs.writeFileSync(settingsFile(), JSON.stringify({ automatic: !!on }))
  listener()
  if (on) check()
}

// Shortly after the start and then every 6 hours. Copies that can't update themselves only check when asked.
function start() {
  const { file } = installed()
  if (!file) return
  setTimeout(() => {
    if (process.platform === 'darwin') remove(macNear('old')).catch(() => {}) // the last update worked
    if (automatic()) check()
  }, FIRST_CHECK)
  setInterval(() => { if (automatic()) check() }, EVERY)
}

module.exports = { start, check, install, openPage, setAutomatic, view, busy, onChange: fn => { listener = fn } }

// Everything playback depends on besides Spotify itself:
//  - Widevine, downloaded by Electron on the first start
//  - a production VMP signature on this build (macOS/Windows), or Spotify's licence server answers 403
// When one of them is missing the web player just skips every song, so say what's wrong instead.
const { app, clipboard, components, dialog, session } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')

const RELAUNCHED = '--widevine-relaunched'
const SLOW = 60000 // blocked networks can leave the download hanging
let widevineError = ''
let lastLicense = 'none requested yet'
let warned = false

// ---------- Widevine ----------
const cdmDir = () => path.join(app.getPath('userData'), 'WidevineCdm')
const widevineInstalled = () => { try { return fs.readdirSync(cdmDir()).length > 0 } catch { return false } }

const install = () => {
  let timer
  return Promise.race([
    components.whenReady([components.WIDEVINE_CDM_ID]),
    new Promise((_, no) => { timer = setTimeout(() => no(new Error('the download timed out')), SLOW) })
  ]).finally(() => clearTimeout(timer))
}

// Linux only loads Widevine while starting up, so the first install needs one restart
function relaunch() {
  const args = process.argv.slice(1).filter(a => a !== RELAUNCHED).concat(RELAUNCHED)
  // Electron sets this for itself. A copy that inherits it crashes on startup when Chromium's sandbox is on
  delete process.env.CHROME_DESKTOP
  // An AppImage unmounts itself on exit, so start the file rather than the program inside it
  const { APPIMAGE } = process.env
  app.relaunch(APPIMAGE ? { execPath: APPIMAGE, args: ['--appimage-extract-and-run', ...args] } : { args })
  app.exit(0)
}

// Resolves when Spotify can be loaded; false = the app is restarting
async function prepare(win) {
  const first = !widevineInstalled()
  for (;;) {
    try {
      await install()
      widevineError = ''
      break
    } catch (e) {
      widevineError = [e.message, ...(e.errors || []).map(x => x.message)].join('; ')
      console.error('[spicytop] Widevine:', widevineError)
      if (win.isDestroyed()) return false
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Try again', 'Continue without playback'],
        defaultId: 0,
        cancelId: 1,
        message: "Couldn't download Widevine",
        detail: `Spotify needs it to play songs. Check your internet connection, VPN or firewall and try again.\n\n${widevineError}`
      })
      if (response !== 0) return true
    }
  }
  console.log('components:', components.status())
  if (process.platform === 'linux' && first && !process.argv.includes(RELAUNCHED)) { relaunch(); return false }
  return true
}

// ---------- VMP signature ----------
const DEV_CERT = Buffer.from('2b06010401d679040102', 'hex') // OID 1.3.6.1.4.1.11129.4.1.2, only in development certificates

function signatureFile(platform = process.platform, exe = process.execPath) {
  if (platform === 'win32') return exe + '.sig'
  if (platform === 'darwin') return path.join(exe, '../../Frameworks/Electron Framework.framework/Versions/A/Resources/Electron Framework.sig')
  return null
}

function signature(file = signatureFile()) {
  if (!file) return 'not needed'
  try { return fs.readFileSync(file).includes(DEV_CERT) ? 'development' : 'production' } catch { return 'missing' }
}

function warn(win, detail) {
  if (warned || !win || win.isDestroyed()) return
  warned = true
  dialog.showMessageBox(win, { type: 'warning', message: "Songs won't play in this copy of spicytop", detail })
}

const FIX = app.isPackaged
  ? 'Install a signed build of spicytop: see "Installers" in the README.'
  : 'Close spicytop, run "npm run vmp-sign" in its folder, then start it again. The README explains the free account it needs.'

// ---------- wiring ----------
function setup(getHost) {
  session.defaultSession.webRequest.onCompleted({ urls: ['https://*.spotify.com/widevine-license/*'] }, d => {
    lastLicense = `HTTP ${d.statusCode}`
    if (d.statusCode === 403) warn(getHost(), `Spotify refused the playback licence (403). This usually means the app's DRM signature is missing or no longer matches the app.\n\n${FIX}`)
  })
}

// An unsigned build can't play anything: say so before every song gets skipped
function checkSignature(win) {
  const s = signature()
  if (s === 'missing' || s === 'development') warn(win, `This copy isn't signed for playback (signature: ${s}), so Spotify will refuse every song.\n\n${FIX}`)
}

function report() {
  const w = components.status()[components.WIDEVINE_CDM_ID] || {}
  return [
    `spicytop ${app.getVersion()}${app.isPackaged ? '' : ' (from source)'}`,
    `System: ${os.type()} ${os.release()} ${process.arch}${app.runningUnderARM64Translation ? ' (emulated)' : ''}`,
    `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`,
    `Widevine: ${w.version || 'not installed'} (${w.status || 'unknown'})${widevineError ? ', ' + widevineError : ''}`,
    `Playback signature: ${signature()}`,
    `Last playback licence: ${lastLicense}`
  ].join('\n')
}

async function showReport(win) {
  const detail = report()
  const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Copy', 'Close'], defaultId: 0, cancelId: 1, message: 'Troubleshooting info', detail })
  if (response === 0) clipboard.writeText(detail)
}

module.exports = { setup, prepare, checkSignature, showReport, signature, signatureFile, widevineInstalled }

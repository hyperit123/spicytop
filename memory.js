// Keeps memory steady on Linux. Spotify's page grows from about 200 to 400 MB while someone looks around, and most of that is leftovers
// (images and compiled code of pages that were left) which Chromium only clears out once the whole computer runs low.
// So tell it that as soon as the page has grown. Songs keep playing: what's loaded of the current one stays.
const { app } = require('electron')
const fs = require('fs')

const EVERY = 5000
const LIMIT = 230 // MB for the page's process; the others take 170 to 240 together
const GROWN = 20 // MB since the last time, or a page that really needs more would be cleared over and over
const AGAIN = 10000

const own = pid => { // the process's own memory in MB. Decoded images are in the shared part.
  try {
    const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    return ['RssAnon', 'RssShmem'].reduce((sum, k) => sum + Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)[1]), 0) / 1024
  } catch { return 0 }
}

// Neither is enough alone: the first is for the page's own process (spotify-preload.js), the second also gets the images it shares with others
function clear(wc) {
  wc.send('memory:clear')
  const mine = !wc.debugger.isAttached()
  try {
    if (mine) wc.debugger.attach()
    wc.debugger.sendCommand('Memory.simulatePressureNotification', { level: 'critical' }).catch(() => {}).then(() => { if (mine && !wc.isDestroyed()) wc.debugger.detach() }).catch(() => {})
  } catch { /* something else debugs the page; the first one still counts */ }
}

// getWindow: () => the Spotify window or null
function watch(getWindow) {
  if (process.platform !== 'linux') return
  let pid = 0, low = 0, last = 0
  const timer = setInterval(() => {
    const win = getWindow()
    if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return
    const wc = win.webContents, now = own(wc.getOSProcessId())
    if (wc.getOSProcessId() !== pid) { pid = wc.getOSProcessId(); low = 0 } // another page
    low = Math.min(low, now) // what was left after the last time
    if (now < LIMIT || now < low + GROWN || Date.now() - last < AGAIN) return
    last = Date.now()
    low = Infinity
    clear(wc)
  }, EVERY)
  app.once('will-quit', () => clearInterval(timer))
}

module.exports = { watch }

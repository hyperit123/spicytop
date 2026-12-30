// Keeps memory steady on Linux. Spotify's page grows from about 190 to 400 MB while someone looks around, and most of that is leftovers
// (images and compiled code of pages that were left) which Chromium only clears out once the whole computer runs low.
// So tell it to as soon as the page has grown. Songs keep playing: what's loaded of the current one stays.
const { app } = require('electron')
const fs = require('fs')

const EVERY = 5000
const LIMIT = 230 // MB for the page's process; the others take 170 to 240 together
const GROWN = 20 // MB since the last time, or a page that really needs more would be cleared over and over
const AGAIN = 20000

const own = pid => { // the process's own memory in MB
  try { return Number(/^RssAnon:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024 } catch { return 0 }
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
    wc.send('memory:clear') // spotify-preload.js
  }, EVERY)
  app.once('will-quit', () => clearInterval(timer))
}

module.exports = { watch }

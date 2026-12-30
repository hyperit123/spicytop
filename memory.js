// Keeps memory steady on Linux. Spotify's page grows from about 190 to 400 MB while someone looks around, and most of that is leftovers
// (images and compiled code of pages that were left) which Chromium only clears out once the whole computer runs low.
// So tell it to as soon as the page has grown. Songs keep playing: what's loaded of the current one stays.
const { app } = require('electron')
const fs = require('fs')

const EVERY = 5000
const LIMIT = 250 // MB for the page's process; the others take 170 to 240 together
const GROWN = 20 // MB since the last time, or a page that really needs more would be cleared over and over
const AGAIN = 20000

const own = pid => { // the process's own memory in MB. Decoded images are in the shared part.
  try {
    const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    return ['RssAnon', 'RssShmem'].reduce((sum, k) => sum + Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(s)[1]), 0) / 1024
  } catch { return 0 }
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
    if (process.env.SPICYTOP_MEMORY) console.log(`[memory] pid ${pid} ${now.toFixed(0)}`)
    if (now < LIMIT || now < low + GROWN || Date.now() - last < AGAIN) return
    last = Date.now()
    low = Infinity
    const how = process.env.SPICYTOP_MEMORY || 'frame'
    if (how !== 'pressure') wc.send('memory:clear')
    if (how !== 'frame') { try { wc.debugger.attach() } catch {}; wc.debugger.sendCommand('Memory.simulatePressureNotification', { level: 'critical' }).then(() => how === 'gc' && wc.debugger.sendCommand('HeapProfiler.collectGarbage')).catch(e => console.log('[memory]', e.message)) }
    if (process.env.SPICYTOP_MEMORY) { const t = Date.now(), p = pid; console.log(`[memory] ${how} at ${now.toFixed(0)}`); setTimeout(() => console.log(`[memory] ${how} after ${Date.now() - t} ms: ${own(p).toFixed(0)}`), 2500) }
  }, EVERY)
  app.once('will-quit', () => clearInterval(timer))
}

module.exports = { watch }

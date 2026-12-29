// Blocks ads and trackers with uBlock Origin Lite's filter lists. The extension itself can't run here: Electron has no
// declarativeNetRequest (and it already stops at the missing chrome.commands), so blocker-rules.js goes through its rule files.
// The lists come from scripts/fetch-ublock.js and are GPL-3.0, see THIRD-PARTY.md. Taking uBlock Origin Lite along is Rustify's idea.
const { app, protocol, session } = require('electron')
const fs = require('fs')
const path = require('path')
const { load } = require('./blocker-rules')

const DIR = path.join(__dirname, 'vendor', 'ublock')
const PAGES = ['open.spotify.com', 'accounts.spotify.com', 'www.spotify.com']
const EMPTY = 'spicytop-empty' // serves uBlock's harmless stand-ins: an audio ad becomes a second of silence, so the player moves on
const TYPES = { mainFrame: 'main_frame', subFrame: 'sub_frame', xhr: 'xmlhttprequest', cspReport: 'csp_report', webSocket: 'websocket' }
const MIME = { '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.xml': 'text/xml', '.txt': 'text/plain' }

// has to happen before the app is ready
protocol.registerSchemesAsPrivileged([{ scheme: EMPTY, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } }])

const settingsFile = () => path.join(app.getPath('userData'), 'blocker.json')
let on = true
let decide = null
let stopped = 0 // since the start, for the troubleshooting info

const host = url => { try { return new URL(url).hostname } catch { return '' } }

// The page a request comes from. Service workers have no window; the only ones around are Spotify's.
function origin(d) {
  let from = ''
  try { from = host(d.frame?.url || '') } catch { /* the frame is gone already */ }
  return from || host(d.webContents && !d.webContents.isDestroyed() ? d.webContents.getURL() : '') || PAGES[0]
}

function setup() {
  try { on = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).on !== false } catch { /* never switched: on */ }
  try { decide = load(DIR, PAGES) } catch (e) { return console.error('[spicytop] no ad and tracker blocking:', e.message) }

  protocol.handle(EMPTY, req => {
    const name = path.basename(new URL(req.url).pathname)
    let file
    try { file = fs.readFileSync(path.join(DIR, 'web_accessible_resources', name)) } catch { return new Response('', { status: 404 }) }
    return new Response(file, {
      headers: { 'Content-Type': MIME[path.extname(name)] || 'text/plain', 'Access-Control-Allow-Origin': '*' }
    })
  })
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*', 'wss://*/*'] }, (d, answer) => {
    if (!on) return answer({})
    let verdict = null
    try { verdict = decide({ url: d.url, from: origin(d), type: TYPES[d.resourceType] || d.resourceType, method: d.method }) } catch (e) { console.error('[spicytop] blocker:', e.message) }
    if (!verdict) return answer({})
    stopped++
    answer(verdict.empty ? { redirectURL: `${EMPTY}://file/${path.basename(verdict.empty)}` } : { cancel: true })
  })
}

const view = () => ({ on: on && !!decide, available: !!decide })
function set(value) {
  on = value
  fs.writeFileSync(settingsFile(), JSON.stringify({ on }))
  return view()
}
const report = () => (!decide ? 'not available' : on ? `on (${stopped} requests stopped)` : 'off')

module.exports = { setup, set, view, report }

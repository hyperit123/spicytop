// Runs Spicetify extensions in the Spotify page.
// While at least one extension is enabled:
//  - Spotify's Content-Security-Policy is removed from the page (extensions load code from other hosts).
//  - CORS response headers are rewritten for requests the Spotify page itself makes to other public https hosts.
//    Extension backends usually only allow Spotify's *desktop* origin (xpui.app.spotify.com), so the same calls
//    from open.spotify.com would be blocked.
// vendor/spicetifyWrapper.js provides the `Spicetify` API, ext/bootstrap.js feeds it the web player's platform.
const { session } = require('electron')
const fs = require('fs')
const path = require('path')
const store = require('./store')

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8')

const PAGE_ORIGIN = 'https://open.spotify.com'
let extOn = false // cached store.hasEnabledExtensions(): it reads a file, too slow for every request
let relaxed = false // does the current page load have no CSP?
let injected = new Set() // extension ids running in the current page load
// In-flight requests that came from the Spotify page -> the Origin header their current hop carried.
// After a cross-origin redirect browsers send `Origin: null`, so each hop's value is tracked.
const corsIds = new Map()

const refreshFlag = () => { extOn = store.hasEnabledExtensions() }

// Never loosen CORS for Spotify's own hosts, or for private ones (store.isPrivateHost)
const spotifyOwned = h => /(^|\.)(spotify\.com|spotifycdn\.com|scdn\.co|spotilocal\.com)$/.test(h)

const deleteHeader = (headers, re) => { for (const k of Object.keys(headers)) if (re.test(k)) delete headers[k] }
const getHeader = (headers, name) => {
  const k = Object.keys(headers).find(k => k.toLowerCase() === name)
  return k ? String([].concat(headers[k])[0]).trim() : undefined
}

function setup(getHost) {
  const ses = session.defaultSession

  // Remember which requests the Spotify page (not an iframe from another origin) is making
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, cb) => {
    if (extOn) {
      const host = getHost()
      if (host && !host.isDestroyed() && details.webContentsId === host.webContents.id) {
        const h = details.requestHeaders || {}
        const origin = h.Origin || h.origin
        if (origin === PAGE_ORIGIN || (origin && corsIds.has(details.id))) {
          if (corsIds.size > 5000) corsIds.clear()
          corsIds.set(details.id, origin)
        }
      }
    }
    cb({ requestHeaders: details.requestHeaders })
  })

  ses.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, (details, cb) => {
    const headers = details.responseHeaders || {}
    let url
    try { url = new URL(details.url) } catch { return cb({ responseHeaders: headers }) }

    if (url.origin === PAGE_ORIGIN) {
      if (details.resourceType === 'mainFrame') {
        refreshFlag()
        relaxed = extOn
        if (relaxed) deleteHeader(headers, /^content-security-policy(-report-only)?$/i)
      }
      return cb({ responseHeaders: headers })
    }

    const origin = corsIds.get(details.id)
    if (origin !== undefined) {
      if (!(details.statusCode >= 300 && details.statusCode < 400)) corsIds.delete(details.id) // keep through redirects
      // Only touch responses whose CORS would block the page. Ones that already allow it (Spotify's audio CDN on
      // akamaized.net sends `*` plus an expose list the player needs, e.g. Content-Range) are left exactly as they are.
      const acao = getHeader(headers, 'access-control-allow-origin')
      const blocked = acao !== '*' && acao !== origin
      if (blocked && extOn && !spotifyOwned(url.hostname) && !store.isPrivateHost(url.hostname)) {
        deleteHeader(headers, /^access-control-(allow-origin|allow-headers|allow-methods)$/i)
        headers['Access-Control-Allow-Origin'] = [origin] // this hop's Origin: open.spotify.com, or "null" after a redirect
        headers['Access-Control-Allow-Headers'] = ['*, authorization'] // '*' doesn't cover Authorization
        headers['Access-Control-Allow-Methods'] = ['GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS']
        if (!getHeader(headers, 'access-control-expose-headers')) headers['Access-Control-Expose-Headers'] = ['*']
        if (details.method === 'OPTIONS') return cb({ responseHeaders: headers, statusLine: 'HTTP/1.1 200 OK' }) // preflight
      }
    }
    cb({ responseHeaders: headers })
  })
}

// Static import/export means ES module; everything else is a classic script (Spicy Lyrics' loader uses import(), which works in both)
const isModule = code => /^\s*(import\s+[\w{*"']|export\s)/m.test(code)

function runner(ext) {
  const label = JSON.stringify(ext.name)
  if (isModule(ext.code)) {
    return `(async () => {
      const u = URL.createObjectURL(new Blob([${JSON.stringify(ext.code)}], { type: 'text/javascript' }))
      try { await import(u) } finally { setTimeout(() => URL.revokeObjectURL(u), 60000) }
    })().catch(e => console.error('[spictfy] extension', ${label}, 'failed:', e)); void 0`
  }
  return `${ext.code}\n;void 0`
}

// Scripts also look for Spicetify's class names, so document.querySelector('.main-nowPlayingBar-container') and the like go
// through the same translation as theme CSS. Selectors without such a name (all of Spotify's own) are passed on untouched.
const classNames = () => `(() => {
  const module = {}
  ${read('spicetify-css.js')}
  use(${JSON.stringify(store.classMap())})
  const seen = new Map()
  const tr = s => {
    if (typeof s !== 'string' || !s.includes('-') || !s.includes('.')) return s
    if (!seen.has(s)) {
      if (seen.size > 2000) seen.clear()
      seen.set(s, readable(s) ? selector(s) : s)
    }
    return seen.get(s)
  }
  for (const [proto, methods] of [[Document.prototype, ['querySelector', 'querySelectorAll']], [DocumentFragment.prototype, ['querySelector', 'querySelectorAll']], [Element.prototype, ['querySelector', 'querySelectorAll', 'closest', 'matches']]]) {
    for (const m of methods) {
      const orig = proto[m]
      proto[m] = function (s) { return orig.call(this, tr(s)) }
    }
  }
})()`

async function injectInto(wc, exts) {
  if (!exts.length || wc.isDestroyed()) return
  if (!(await wc.executeJavaScript('!!window.__spictfyBoot'))) {
    await wc.executeJavaScript(classNames() + '\n;void 0')
    await wc.executeJavaScript(read('vendor', 'spicetifyWrapper.js') + '\n;void 0')
    const { name, scheme } = store.state().theme || {}
    await wc.executeJavaScript(`window.__spicytopTheme = ${JSON.stringify({ name, scheme })}\n;void 0`)
    await wc.executeJavaScript(read('ext', 'bootstrap.js') + '\n;void 0')
  }
  const ready = await wc.executeJavaScript(
    `(async () => { for (let i = 0; i < 600 && !window.__spictfyPlatformReady; i++) await new Promise(r => setTimeout(r, 100)); return !!window.__spictfyPlatformReady })()`
  )
  if (!ready) { console.error('[spictfy] Spicetify API never became ready; extensions skipped'); return }
  for (const e of exts) {
    if (injected.has(e.id)) continue
    injected.add(e.id)
    try {
      await wc.executeJavaScript(runner(e))
      console.log('[spictfy] extension loaded:', e.name)
    } catch (err) {
      console.error('[spictfy] extension failed:', e.name, err.message)
    }
  }
}

// A new page load: nothing is running yet
function onPageLoad(wc) {
  injected = new Set()
  return injectInto(wc, store.activeExtensions())
}

// Extension list changed. New ones can start live if this page already has no CSP;
// removing/disabling one (can't unload running code) or the first install needs a reload.
async function onChange(wc) {
  refreshFlag()
  if (!wc.getURL().startsWith(PAGE_ORIGIN + '/')) return // the login page; onPageLoad follows after it
  const want = store.activeExtensions()
  const wantIds = new Set(want.map(e => e.id))
  const removed = [...injected].some(id => !wantIds.has(id))
  const added = want.filter(e => !injected.has(e.id))
  if (removed || (added.length && !relaxed)) wc.reload() // did-finish-load runs onPageLoad
  else if (added.length) await injectInto(wc, added)
}

module.exports = { setup, onPageLoad, onChange }

// Runs before Spotify's own scripts, on every page the window opens. main.rs wraps it in { } and adds CHECK.
const PASS = 30 // seconds. Without a licence a song stops after about 10: only its start isn't encrypted
const SYSTEMS = { 'com.widevine.alpha': 'Widevine', 'com.microsoft.playready': 'PlayReady', 'com.apple.fps': 'FairPlay' }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const v = f(); if (v) return v }
  return null
}
const request = navigator.requestMediaKeySystemAccess?.bind(navigator)
const createKeys = window.MediaKeySystemAccess?.prototype.createMediaKeys

// Which DRM systems this engine has, and whether they really load
async function probe() {
  const found = {}
  for (const [id, name] of Object.entries(SYSTEMS)) {
    try {
      const access = await request(id, [{ initDataTypes: ['cenc', 'sinf', 'skd'], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }])
      await createKeys.call(access)
      found[name] = 'ok'
    } catch (e) { found[name] = request ? e.name : 'no DRM support' }
  }
  return found
}
const works = drm => Object.keys(drm).filter(name => drm[name] === 'ok')
// A fresh WebView2 profile first has to download Widevine
async function probeUntilReady(ms) {
  for (const end = Date.now() + ms; ; await sleep(3000)) {
    const drm = await probe()
    if (works(drm).length || Date.now() > end) return drm
  }
}

// ---------- what Spotify does with it ----------
const now = { system: '', licence: '', key: '', title: '', played: 0, best: 0, cutOff: 0 }

function watch() {
  if (createKeys) {
    MediaKeySystemAccess.prototype.createMediaKeys = function () {
      now.system = SYSTEMS[this.keySystem] || this.keySystem
      return createKeys.call(this)
    }
    const createSession = MediaKeys.prototype.createSession
    MediaKeys.prototype.createSession = function () {
      const session = createSession.apply(this, arguments)
      session.addEventListener('keystatuseschange', () => session.keyStatuses.forEach((a, b) => { now.key = typeof a === 'string' ? a : b }))
      return session
    }
  }

  const licence = (url, status) => { if (/-license\/v\d/.test(url)) now.licence = `HTTP ${status}` }
  const fetch = window.fetch
  window.fetch = function () {
    const answer = fetch.apply(this, arguments)
    answer.then(r => licence(r.url, r.status), () => {})
    return answer
  }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function () {
    this.addEventListener('load', () => licence(this.responseURL, this.status))
    return open.apply(this, arguments)
  }

  // Spotify's player isn't part of the page, so catch it when it starts
  const players = new Map()
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    if (!players.has(this)) players.set(this, { at: this.currentTime, clock: performance.now() })
    return play.apply(this, arguments)
  }

  setInterval(() => {
    const title = navigator.mediaSession?.metadata?.title || ''
    if (title !== now.title) {
      if (now.title && now.played > 0 && now.played < 20) now.cutOff++
      now.title = title
      now.played = 0
    }
    for (const [el, last] of players) {
      const moved = el.currentTime - last.at
      const passed = (performance.now() - last.clock) / 1000
      last.at = el.currentTime
      last.clock = performance.now()
      if (el.loop || !moved) continue // the looping video next to some songs; paused
      if (moved < 0 || moved > passed * 1.5 + 1) now.played = 0 // jumped: another song, or someone moved the slider
      else now.played += moved
      if (now.key === 'usable' || el.mediaKeys || el.webkitKeys) now.best = Math.max(now.best, now.played)
    }
  }, 1000)
}

// ---------- panel ----------
function verdict(drm) {
  if (now.best >= PASS) return ['#1ed760', 'It works! Spotify plays here']
  if (now.key && now.key !== 'usable' && !/pending/.test(now.key)) return ['#ff6b6b', `DRM key refused (${now.key})`]
  if (/ [45]\d\d$/.test(now.licence)) return ['#ff6b6b', `Spotify refused the licence (${now.licence})`]
  if (now.cutOff > 1) return ['#ff6b6b', 'Songs get cut off: DRM fails']
  if (!drm) return ['#ffd166', 'Checking for DRM…']
  if (!works(drm).length) return ['#ff6b6b', 'No DRM here: songs will be skipped']
  if (now.played) return ['#ffd166', `Playing… ${Math.floor(now.played)} of ${PASS} s`]
  return ['#ffd166', `Log in and play a song for ${PASS} s`]
}

function panel() {
  let drm = null
  probeUntilReady(120000).then(d => { drm = d })
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;top:76px;right:16px;z-index:2147483647'
  const box = document.createElement('div')
  box.style.cssText = 'width:280px;padding:12px 14px;border-radius:10px;background:#000;border:1px solid #444;color:#ddd;font:13px/1.5 system-ui,sans-serif;white-space:pre-wrap;user-select:text;-webkit-user-select:text;box-shadow:0 8px 30px #000a'
  const head = document.createElement('div')
  head.style.cssText = 'font-weight:700;cursor:pointer'
  head.title = 'Click to fold'
  const info = document.createElement('div')
  info.style.marginTop = '6px'
  head.addEventListener('click', () => { info.hidden = !info.hidden })
  box.append(head, info)
  host.attachShadow({ mode: 'open' }).append(box)
  const draw = () => {
    if (!host.isConnected) document.body?.append(host) // Spotify may redraw the whole page
    const [colour, text] = verdict(drm)
    head.style.color = colour
    if (head.textContent !== text) head.textContent = text
    const lines = [
      `DRM in this engine: ${drm ? works(drm).join(', ') || 'none' : '…'}`,
      `Spotify uses: ${now.system || '-'}`,
      `Licence: ${now.licence || '-'}`,
      `Key: ${now.key || '-'}`,
      `Song: ${now.title || '-'}`,
      `Longest stretch: ${Math.floor(now.best)} s`,
      `Cut off early: ${now.cutOff}`,
      `Engine: ${navigator.userAgent.replace(/^.*?(?=AppleWebKit)/, '')}`
    ].join('\n')
    if (info.textContent !== lines) info.textContent = lines // or the text can't be selected
  }
  draw()
  setInterval(draw, 500)
}

// ---------- --check ----------
const report = o => { document.title = 'spicytop-check:' + JSON.stringify(o) }

async function checkSpotify() {
  const opened = await until(() => document.querySelector('main'), 30000)
  const drm = await probeUntilReady(60000)
  report({
    step: 'spotify',
    webPlayer: !!opened,
    url: location.href,
    drm,
    aac: !!window.MediaSource?.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'),
    userAgent: navigator.userAgent,
    text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 200)
  })
}
async function checkLicence() {
  const button = await until(() => document.getElementById('loadContentBtn'), 15000)
  button?.click()
  const status = await until(() => document.body.innerText.match(/<<[^\n]*(PLATFORM_\w+)/)?.[1], 40000)
  report({ step: 'licence', status, ...(status ? {} : { text: document.body.innerText.slice(-600) }) })
}

const ready = f => { if (document.readyState === 'loading') addEventListener('DOMContentLoaded', f); else f() }
if (location.origin === 'https://open.spotify.com') { // nothing of ours on the login page
  if (CHECK) ready(checkSpotify)
  else { watch(); ready(panel) }
} else if (CHECK && location.host === 'castlabs.github.io') ready(checkLicence)

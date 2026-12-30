// Preload for the Spotify window: adds a store button to the top bar, next to the bell.
// Runs in an isolated world: the page can't see or call anything here.
const { ipcRenderer, contextBridge, webFrame } = require('electron')

// "spicytop (<computer name>)", from main.js
const DEVICE_NAME = (() => { try { return ipcRenderer.sendSync('app:deviceName') || 'spicytop' } catch { return 'spicytop' } })()

// Spotify Connect: show this player as DEVICE_NAME instead of "Web Player (Chrome)" in device lists.
// The web player registers itself with POST /track-playback/v1/devices; rewrite the name in that request.
// Runs in the page's own world, before Spotify's scripts.
contextBridge.executeInMainWorld({
  args: [DEVICE_NAME],
  func: deviceName => {
    // Spotify offers its own app all over the web player (top bar, profile and right-click menus, Friends button, …), except
    // when it already runs as an installed app. That also brings back/forward buttons, like in the desktop app.
    const matchMedia = window.matchMedia
    window.matchMedia = function (query) {
      const list = matchMedia.call(this, query)
      if (String(query).trim() === '(display-mode: standalone)') Object.defineProperty(list, 'matches', { value: true })
      return list
    }

    const rename = (url, body) => {
      if (typeof body !== 'string' || !/\/track-playback\/v1\/devices(\?|$)/.test(String(url))) return body
      try {
        const j = JSON.parse(body)
        if (j && j.device && typeof j.device.name === 'string') {
          j.device.name = deviceName
          // "installed app" is for the page only: keep registering as the regular web player
          const id = j.device.platform_identifier
          if (typeof id === 'string') j.device.platform_identifier = id.replace(/;desktopinstall$/, ';desktop')
          return JSON.stringify(j)
        }
      } catch {}
      return body
    }
    const origFetch = window.fetch
    window.fetch = function (input, init) {
      if (init && init.body) {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const body = rename(url, init.body)
        if (body !== init.body) init = { ...init, body }
      }
      return origFetch.call(this, input, init)
    }
    const open = XMLHttpRequest.prototype.open
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.open = function (method, url) { this.__spicytopUrl = url; return open.apply(this, arguments) }
    XMLHttpRequest.prototype.send = function (body) { return send.call(this, rename(this.__spicytopUrl, body)) }
  }
})

const NS = 'http://www.w3.org/2000/svg'
// Shopping bag, drawn for a 16px grid (bell-sized) and a 24px grid (Home-sized)
const SHAPES = {
  16: { w: 1.4, d: ['M3 5.25h10l-.75 8.25h-8.5L3 5.25z', 'M5.75 7.25V4.5a2.25 2.25 0 0 1 4.5 0v2.75'] },
  24: { w: 2, d: ['M4.5 7.5h15l-1.1 12.5H5.6L4.5 7.5z', 'M8.5 10.5V6.75a3.5 3.5 0 0 1 7 0v3.75'] }
}

function icon(template, size) {
  const svg = template ? template.cloneNode(false) : document.createElementNS(NS, 'svg')
  if (!template) {
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
  }
  const { w, d } = SHAPES[size]
  for (const path of d) {
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', path)
    p.setAttribute('fill', 'none')
    p.setAttribute('stroke', 'currentColor')
    p.setAttribute('stroke-width', String(w))
    p.setAttribute('stroke-linejoin', 'round')
    p.setAttribute('stroke-linecap', 'round')
    svg.append(p)
  }
  return svg
}

// A dot on the store button while a new version waits there (main.js sends its number, or null)
let update = null
function markUpdate(btn) {
  const label = update ? `spicytop store: version ${update} is out` : 'spicytop store'
  btn.setAttribute('aria-label', label)
  btn.title = `${label} (${process.platform === 'darwin' ? '⇧⌘S' : 'Ctrl+Shift+S'})`
  btn.querySelector('[data-spicytop-dot]')?.remove()
  if (!update) return
  const dot = document.createElement('span')
  dot.dataset.spicytopDot = ''
  dot.style.cssText = 'position:absolute;top:2px;right:2px;width:10px;height:10px;border-radius:50%;background:#1ed760;border:2px solid var(--background-base,#121212);box-sizing:content-box;pointer-events:none'
  btn.style.position = 'relative'
  btn.append(dot)
}
ipcRenderer.on('update:dot', (e, version) => {
  update = version
  const btn = document.querySelector('[data-spictfy-store]')
  if (btn) markUpdate(btn)
})

function ensureButton() {
  const avatar = document.querySelector('[data-testid="user-widget-link"]')
  const bar = avatar && avatar.parentElement
  if (!bar || document.querySelector('[data-spictfy-store]')) return

  // Copy an existing button so it picks up Spotify's own styling, whatever its class names are this week:
  // the round Home button first, the bell if Home isn't there.
  const group = bar.querySelector(':scope > div') // holds the bell and friends buttons
  const bell = group && group.querySelector('button')
  const home = document.querySelector('#global-nav-bar [data-testid="home-button"]')
  const model = home || bell
  let btn
  if (model) {
    btn = model.cloneNode(false)
    btn.removeAttribute('data-testid')
    btn.removeAttribute('id')
    const svg = model.querySelector('svg')
    const wrap = svg && svg.parentElement !== model ? svg.parentElement.cloneNode(false) : null // Home wraps its icon in a span
    const size = home ? 24 : 16
    if (wrap) { wrap.append(icon(svg, size)); btn.append(wrap) } else btn.append(icon(svg, size))
  } else {
    btn = document.createElement('button')
    btn.style.cssText = 'width:32px;height:32px;border:0;border-radius:50%;background:none;color:var(--text-subdued,#b3b3b3);cursor:pointer;display:grid;place-items:center'
    btn.append(icon(null, 16))
  }
  btn.dataset.spictfyStore = ''
  markUpdate(btn)
  btn.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    ipcRenderer.send('store:toggle')
  })
  if (home) home.after(btn) // right next to Home
  else if (bell) group.insertBefore(btn, bell) // same group = same spacing as bell/friends
  else bar.insertBefore(btn, avatar)
}

// Going Home, to search or to the page that's already open doesn't always navigate, but should still bring that page to
// the front. Real navigation closes the store from the main process (did-navigate-in-page) and the lyrics below.
function showPage() {
  ipcRenderer.send('store:closeFromPage')
  closeLyrics()
}
function opensCurrentPage(t) {
  const link = t.closest('a[href]')
  if (link) return link.origin === location.origin && link.pathname === location.pathname
  // Library rows aren't links; their label holds the id: "listrow-title-spotify:playlist:<id>". Their play button is a <button>.
  const row = !t.closest('button') && t.closest('[aria-labelledby^="listrow-title-spotify:"]')
  const id = row && row.getAttribute('aria-labelledby').split(' ')[0].split(':').pop()
  return !!id && location.pathname.split('/').includes(id) // Liked Songs: ":collection" is /collection/tracks
}
document.addEventListener('click', e => {
  const t = e.target instanceof Element ? e.target : null
  if (!t) return
  if (t.closest('[data-testid="home-button"], #global-nav-bar a[href="/"], [data-testid="search-input"], #global-nav-bar form') || opensCurrentPage(t)) showPage()
}, true)
document.addEventListener('focusin', e => {
  if (e.target instanceof Element && e.target.closest('#global-nav-bar input')) showPage()
}, true)

// The web player's own "Log in" button only exists without an account: login.js then opens the login page
let loginAsked = location.origin !== 'https://open.spotify.com'
function checkLogin() {
  if (loginAsked || !document.querySelector('[data-testid="login-button"]')) return
  loginAsked = true
  ipcRenderer.send('login:needed')
}

// Spotify re-renders its UI constantly; put the button back whenever it goes missing
window.addEventListener('DOMContentLoaded', () => {
  let queued = false
  new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; ensureButton(); checkLogin() })
  }).observe(document.documentElement, { childList: true, subtree: true })
  ensureButton()
})

// ---------- built-in lyrics (LRCLIB, fetched by lyrics.js in the main process) ----------
// A button next to Spotify's own lyrics button opens a synced-lyrics view over the centre area.
// Track = navigator.mediaSession metadata; position = the progress bar's range input (ms, updated ~1/s),
// extrapolated with the clock in between.
const LY = {
  open: false, view: null, scroll: null, els: [], lines: [], kind: '', key: '', active: -2,
  anchor: { val: -1, at: 0, changedAt: 0 }, userScrollUntil: 0, raf: 0, timer: 0, req: 0
}

const progressInput = () => document.querySelector('[data-testid="playback-progressbar"] input[type="range"]')

function currentTrack() {
  const md = navigator.mediaSession && navigator.mediaSession.metadata
  const inp = progressInput()
  if (!md || !md.title) return null
  const art = [...(md.artwork || [])].sort((a, b) => parseInt(b.sizes) - parseInt(a.sizes))[0]
  return { title: md.title, artist: md.artist, album: md.album, durationMs: inp ? Number(inp.max) : 0, art: art && art.src }
}

// Playback position in ms
function position() {
  const inp = progressInput()
  if (!inp) return 0
  const now = performance.now()
  // The value *attribute* holds exact ms; the .value property snaps to the slider's 5 s step
  const attr = Number(inp.getAttribute('value'))
  const val = Number.isFinite(attr) && inp.hasAttribute('value') ? attr : Number(inp.value)
  const a = LY.anchor
  if (val !== a.val) { a.val = val; a.at = now; a.changedAt = now }
  const state = navigator.mediaSession && navigator.mediaSession.playbackState
  const playing = state === 'playing' || (state !== 'paused' && now - a.changedAt < 1600)
  return playing ? a.val + Math.min(now - a.at, 1500) : a.val
}

function seek(ms) {
  const inp = progressInput()
  if (!inp) return
  const step = inp.getAttribute('step')
  inp.setAttribute('step', 'any') // or the value snaps to the slider's 5 s steps
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, String(Math.max(0, ms)))
  inp.dispatchEvent(new Event('input', { bubbles: true }))
  inp.dispatchEvent(new Event('change', { bubbles: true }))
  if (step !== null) inp.setAttribute('step', step)
  LY.anchor.val = -1
  LY.userScrollUntil = 0
}

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

function placeView() {
  const main = document.querySelector('main')
  const r = main && main.getBoundingClientRect()
  if (!LY.view || !r || r.width < 100) return
  const s = LY.view.style
  s.left = r.left + 'px'; s.top = r.top + 'px'; s.width = r.width + 'px'; s.height = r.height + 'px'
}

function setMessage(text) {
  LY.scroll.replaceChildren()
  LY.els = []; LY.lines = []; LY.kind = ''
  LY.view.querySelector('.stl-msg').textContent = text
}

function renderHead(t) {
  const head = LY.view.querySelector('.stl-head')
  head.querySelector('.stl-title').textContent = t ? t.title : ''
  head.querySelector('.stl-artist').textContent = t ? t.artist : ''
  const img = head.querySelector('img')
  if (t && t.art) { img.src = t.art; img.style.display = '' } else img.style.display = 'none'
  for (const b of LY.view.querySelectorAll('.stl-bg img')) if (t && t.art) b.src = t.art
}

function renderLyrics(res) {
  LY.view.querySelector('.stl-msg').textContent = ''
  LY.scroll.replaceChildren()
  LY.scroll.classList.toggle('stl-plain', res.kind === 'plain')
  LY.kind = res.kind
  LY.active = -2
  LY.lines = []
  if (res.kind === 'synced') {
    // Long silences (intro, or a line with no text) become a "..." gap line
    const src = res.lines
    if (src.length && src[0].t > 3000) LY.lines.push({ t: 0, text: '', gap: true })
    for (const l of src) LY.lines.push({ t: l.t, text: l.text, gap: !l.text })
  } else LY.lines = res.lines.map(l => ({ text: l.text }))
  LY.els = LY.lines.map((l, i) => {
    const e = el('div', 'stl-line' + (l.gap ? ' stl-gap' : ''), l.gap ? null : (l.text || '\u00a0'))
    if (l.gap) for (let k = 0; k < 3; k++) e.append(el('i'))
    if (res.kind === 'synced') e.addEventListener('click', () => seek(LY.lines[i].t))
    LY.scroll.append(e)
    return e
  })
  LY.scroll.scrollTop = 0
}

async function loadTrack(t) {
  const req = ++LY.req
  renderHead(t)
  if (!t) return setMessage('Nothing playing')
  setMessage('Loading lyrics…')
  let res
  try { res = await ipcRenderer.invoke('lyrics:get', { title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs }) } catch (e) { res = { kind: 'error', message: e.message } }
  if (req !== LY.req || !LY.view) return // the track changed meanwhile
  if (res.kind === 'synced' || res.kind === 'plain') renderLyrics(res)
  else if (res.kind === 'instrumental') setMessage('♪ Instrumental ♪')
  else if (res.kind === 'error') { setMessage("Couldn't load lyrics (" + res.message + ')'); LY.key = '' /* retry on next poll */ }
  else setMessage('No lyrics found for this song')
}

function tick() {
  LY.raf = requestAnimationFrame(tick)
  if (LY.kind !== 'synced' || !LY.lines.length) return
  const pos = position() + 120 // a touch early reads better
  let i = -1
  for (let k = 0; k < LY.lines.length && LY.lines[k].t <= pos; k++) i = k
  if (i !== LY.active) {
    LY.active = i
    LY.els.forEach((e, k) => {
      e.classList.toggle('stl-active', k === i)
      e.classList.toggle('stl-past', k < i)
      e.style.setProperty('--d', String(Math.min(Math.abs(k - Math.max(i, 0)), 5)))
      if (k !== i) e.style.removeProperty('--p')
    })
    if (performance.now() > LY.userScrollUntil) {
      const target = LY.els[Math.max(i, 0)]
      const top = target.offsetTop - LY.scroll.clientHeight * 0.38 + target.offsetHeight / 2
      LY.scroll.scrollTo({ top, behavior: 'smooth' })
    }
  }
  if (i >= 0) {
    const start = LY.lines[i].t
    const end = i + 1 < LY.lines.length ? LY.lines[i + 1].t : start + 5000
    const p = Math.max(0, Math.min(1, (pos - start) / Math.max(1, Math.min(end - start, 8000))))
    const e = LY.els[i]
    e.style.setProperty('--p', p.toFixed(3))
    if (LY.lines[i].gap) [...e.children].forEach((d, k) => d.classList.toggle('stl-on', p >= (k + 1) / 3.2))
  }
}

function poll() {
  placeView()
  const t = currentTrack()
  const key = t ? [t.title, t.artist, t.album, t.durationMs].join('\u0001') : ''
  if (key !== LY.key) { LY.key = key; loadTrack(t) }
}

function openLyrics() {
  if (LY.open) return
  LY.open = true
  LY.path = location.pathname
  ipcRenderer.send('store:closeFromPage') // the lyrics take over the centre area from the store
  const v = LY.view = el('div', 'stl-view')
  const bg = el('div', 'stl-bg')
  for (let k = 0; k < 3; k++) bg.append(el('img'))
  const head = el('div', 'stl-head')
  const cover = el('img')
  const meta = el('div', 'stl-meta')
  meta.append(el('div', 'stl-title'), el('div', 'stl-artist'))
  const close = el('button', 'stl-close', '×')
  close.setAttribute('aria-label', 'Close lyrics')
  close.addEventListener('click', closeLyrics)
  head.append(cover, meta, close)
  LY.scroll = el('div', 'stl-scroll')
  const stopAuto = () => { LY.userScrollUntil = performance.now() + 3500 }
  LY.scroll.addEventListener('wheel', stopAuto, { passive: true })
  LY.scroll.addEventListener('touchmove', stopAuto, { passive: true })
  v.append(bg, LY.scroll, head, el('div', 'stl-msg'), el('div', 'stl-credit', 'Lyrics from LRCLIB'))
  document.body.append(v)
  placeView()
  requestAnimationFrame(() => v.classList.add('stl-shown'))
  LY.key = null
  poll()
  LY.timer = setInterval(poll, 400)
  LY.raf = requestAnimationFrame(tick)
  updateLyricsButton()
}

function closeLyrics() {
  if (!LY.open) return
  LY.open = false
  clearInterval(LY.timer)
  cancelAnimationFrame(LY.raf)
  LY.req++
  if (LY.view) LY.view.remove()
  LY.view = LY.scroll = null
  LY.els = []; LY.lines = []; LY.kind = ''
  updateLyricsButton()
}

const toggleLyrics = () => (LY.open ? closeLyrics() : openLyrics())

// Opening any other page (Home, a playlist, the artist in the player bar, …) takes over from the lyrics
window.navigation?.addEventListener('currententrychange', () => { if (LY.open && location.pathname !== LY.path) closeLyrics() })

// Two notes, stroked like Spotify's icons (16px grid)
function lyricsIcon(template) {
  const svg = template ? template.cloneNode(false) : document.createElementNS(NS, 'svg')
  if (!template) { svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16') }
  for (const d of ['M6 12.25a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0zM6 12.25V3.75l7.5-1.75v8.25', 'M13.5 10.25a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0zM6 6.5l7.5-1.75']) {
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', d)
    p.setAttribute('fill', 'none')
    p.setAttribute('stroke', 'currentColor')
    p.setAttribute('stroke-width', '1.4')
    p.setAttribute('stroke-linejoin', 'round')
    svg.append(p)
  }
  return svg
}

function updateLyricsButton() {
  const b = document.querySelector('[data-spicytop-lyrics]')
  if (b) {
    b.setAttribute('aria-pressed', String(LY.open))
    b.style.color = LY.open ? 'var(--text-bright-accent, #1ed760)' : ''
  }
  // Spotify's own lyrics button is greyed out (and not clickable) while ours is open
  const own = document.querySelector('[data-testid="lyrics-button"]')
  if (own) {
    const want = LY.open ? '0.3' : ''
    if (own.style.opacity !== want) {
      own.style.opacity = want
      own.style.pointerEvents = LY.open ? 'none' : ''
      if (LY.open) own.setAttribute('aria-disabled', 'true')
      else own.removeAttribute('aria-disabled')
    }
  }
}

// The player bar's row of buttons (lyrics, queue, connect, volume, mini player, full screen)
const buttonRow = model => {
  let c = model
  while (c.parentElement && c.parentElement.children.length < 3) c = c.parentElement
  return c.parentElement
}

function ensureLyricsButton() {
  const model = document.querySelector('[data-testid="lyrics-button"]') || document.querySelector('[data-testid="control-button-queue"]')
  const existing = document.querySelector('[data-spicytop-lyrics]')
  if (existing) {
    // keep it first in the row when Spotify re-renders
    const row = existing.parentElement
    if (row && row.firstElementChild !== existing) row.prepend(existing)
    updateLyricsButton()
    return
  }
  if (!model) return
  const btn = model.cloneNode(false)
  // Not the state of the original: Spotify redraws this row now and then, and while our lyrics are open its own button is
  // greyed out (updateLyricsButton). A copy of that could never be clicked again.
  for (const a of ['data-testid', 'id', 'disabled', 'aria-disabled', 'aria-describedby', 'style']) btn.removeAttribute(a)
  const svg = model.querySelector('svg')
  const wrap = svg && svg.parentElement !== model ? svg.parentElement.cloneNode(false) : null
  if (wrap) { wrap.append(lyricsIcon(svg)); btn.append(wrap) } else btn.append(lyricsIcon(svg))
  btn.dataset.spicytopLyrics = ''
  btn.setAttribute('aria-label', 'Synced lyrics (spicytop)')
  btn.title = 'Synced lyrics'
  btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); toggleLyrics() })
  const row = buttonRow(model)
  if (row) row.prepend(btn) // first in the row, before Spotify's own lyrics button
  else model.before(btn)
  updateLyricsButton()
}

window.addEventListener('DOMContentLoaded', () => {
  let queued = false
  new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; ensureLyricsButton(); renameLocalDevice() })
  }).observe(document.documentElement, { childList: true, subtree: true })
  ensureLyricsButton()
})
// Spotify's Connect menu calls this player "This web browser"; use our device name (English UI only)
let renameAt = 0
function renameLocalDevice() {
  const now = performance.now()
  if (now - renameAt < 400) { clearTimeout(renameLocalDevice.t); renameLocalDevice.t = setTimeout(renameLocalDevice, 450); return }
  renameAt = now
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (/^\s*This web browser\s*$/i.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  })
  for (let n; (n = w.nextNode());) n.nodeValue = DEVICE_NAME
}

window.addEventListener('resize', placeView)
window.addEventListener('keydown', e => { if (e.key === 'Escape' && LY.open) closeLyrics() })
ipcRenderer.on('lyrics:toggle', toggleLyrics)
ipcRenderer.on('memory:clear', () => webFrame.clearCache()) // from memory.js, Electron app only

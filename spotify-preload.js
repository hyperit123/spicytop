// Preload for the Spotify window: adds a store button to the top bar, next to the bell.
// Runs in an isolated world: the page can't see or call anything here.
const { ipcRenderer } = require('electron')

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
    btn.style.cssText = 'width:32px;height:32px;border:0;border-radius:50%;background:none;color:#b3b3b3;cursor:pointer;display:grid;place-items:center'
    btn.append(icon(null, 16))
  }
  btn.dataset.spictfyStore = ''
  btn.setAttribute('aria-label', 'spicytop store')
  btn.title = 'spicytop store (Ctrl+Shift+S)'
  btn.addEventListener('click', e => {
    e.preventDefault()
    e.stopPropagation()
    ipcRenderer.send('store:toggle')
  })
  if (home) home.after(btn) // right next to Home
  else if (bell) group.insertBefore(btn, bell) // same group = same spacing as bell/friends
  else bar.insertBefore(btn, avatar)
}

// Spotify re-renders its UI constantly; put the button back whenever it goes missing
window.addEventListener('DOMContentLoaded', () => {
  let queued = false
  new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; ensureButton() })
  }).observe(document.documentElement, { childList: true, subtree: true })
  ensureButton()
})

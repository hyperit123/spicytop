// Stands in for require('electron'), so spotify-preload.js and preload.js run here just like in the Electron app.
// src/main.rs answers. It only accepts "page" from https://open.spotify.com and "store" from the store (capabilities/).
const { palette } = require('./theme-bridge')
const { invoke } = window.__TAURI_INTERNALS__
const command = location.origin === 'https://open.spotify.com' ? 'page' : 'store'

async function call(name, args) {
  const answer = await invoke(command, { name, args })
  const data = answer?.data
  if (data && 'scheme' in data) data.colors = palette(data.scheme) // store:state
  return answer
}

const listeners = {}
Object.defineProperty(window, '__spicytop', { value: (name, data) => listeners[name]?.forEach(fn => fn({}, data)) }) // for main.rs

// Our shortcuts, in whichever view has the focus. macOS gets them from the menu.
if (process.platform !== 'darwin') {
  addEventListener('keydown', e => {
    if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return
    const letter = /^[a-z]$/i.test(e.key) ? e.key : e.code.slice(3) // non-Latin layouts: go by position
    const name = { s: 'store:toggle', l: 'lyrics:toggle' }[letter.toLowerCase()]
    if (!name) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (!e.repeat) call(name, []).catch(() => {})
  }, true)
  // Alt on its own opens the menu, like the hidden menu bar in the Electron app
  let alt = false
  addEventListener('keydown', e => { alt = e.key === 'Alt' && !e.repeat && !e.ctrlKey }, true)
  addEventListener('pointerdown', () => { alt = false }, true)
  addEventListener('keyup', e => {
    if (e.key !== 'Alt' || !alt) return
    alt = false
    e.preventDefault()
    call('menu', []).catch(() => {})
  }, true)
}

module.exports = {
  ipcRenderer: {
    invoke: (name, ...args) => call(name, args),
    send: (name, ...args) => { call(name, args).catch(e => console.error('[spicytop]', name, e)) },
    sendSync: () => process.deviceName, // app:deviceName is the only one
    on: (name, fn) => { (listeners[name] ||= []).push(fn) }
  },
  contextBridge: {
    exposeInMainWorld: (name, api) => { window[name] = api },
    executeInMainWorld: ({ func, args }) => func(...args)
  }
}

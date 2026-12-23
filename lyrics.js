// Built-in synced lyrics, from LRCLIB (https://lrclib.net): a free, open lyrics database, no account or key.
// Fetched here in the main process so Spotify's CSP and CORS don't matter. Only the Spotify page may ask.
const { ipcMain } = require('electron')

const API = 'https://lrclib.net/api'
const UA = 'spicytop/0.0.1 (Spotify web player wrapper)'
const cache = new Map() // key -> result (also caches "not found")

async function getJson(path, params) {
  const res = await fetch(`${API}/${path}?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': UA, 'Lrclib-Client': UA },
    signal: AbortSignal.timeout(10000)
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`)
  return res.json()
}

// "[01:02.34] text" -> [{ t: ms, text }], sorted. A line can carry several timestamps.
function parseLrc(lrc) {
  const out = []
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
    if (!stamps.length) continue
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const m of stamps) out.push({ t: Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text })
  }
  return out.sort((a, b) => a.t - b.t)
}

const norm = s => String(s || '').toLowerCase().replace(/\s*[([].*?[)\]]\s*/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function shape(r, source) {
  if (!r) return null
  if (r.instrumental) return { kind: 'instrumental', source }
  const lines = parseLrc(r.syncedLyrics)
  if (lines.length) return { kind: 'synced', lines, source }
  if (r.plainLyrics) return { kind: 'plain', lines: r.plainLyrics.split(/\r?\n/).map(text => ({ text: text.trim() })), source }
  return null
}

async function lookup({ title, artist, album, durationMs }) {
  title = String(title || '').trim()
  artist = String(artist || '').trim()
  if (!title) return { kind: 'none' }
  const firstArtist = artist.split(/,\s*|\s+&\s+|\s+feat\.?\s+/i)[0]
  const secs = Math.round(Number(durationMs) / 1000) || undefined

  // 1. exact match (LRCLIB allows ±2 s on duration)
  if (secs) {
    const exact = await getJson('get', { track_name: title, artist_name: firstArtist, album_name: album || '', duration: secs })
    const got = shape(exact)
    if (got) return got
  }
  // 2. search, prefer the same title/artist with the closest duration, synced over plain
  const found = (await getJson('search', { track_name: title, artist_name: firstArtist })) || []
  const t = norm(title), a = norm(firstArtist)
  const scored = found
    .filter(r => norm(r.trackName) === t || norm(r.trackName).startsWith(t) || t.startsWith(norm(r.trackName)))
    .filter(r => !a || norm(r.artistName).includes(a) || a.includes(norm(r.artistName)))
    .map(r => ({ r, d: secs ? Math.abs((r.duration || 0) - secs) : 0 }))
    .filter(x => !secs || x.d <= 5)
    .sort((x, y) => (!!y.r.syncedLyrics - !!x.r.syncedLyrics) || x.d - y.d)
  return (scored.length && shape(scored[0].r)) || { kind: 'none' }
}

function setup(getHost) {
  ipcMain.handle('lyrics:get', async (e, track) => {
    const host = getHost()
    if (!host || host.isDestroyed() || e.sender !== host.webContents) throw new Error('not allowed')
    const key = JSON.stringify([track?.title, track?.artist, track?.album, Math.round((track?.durationMs || 0) / 1000)])
    if (cache.has(key)) return cache.get(key)
    try {
      const result = await lookup(track || {})
      if (cache.size > 300) cache.clear()
      cache.set(key, result)
      return result
    } catch (err) {
      return { kind: 'error', message: err.message } // not cached: retry next time
    }
  })
}

module.exports = { setup, lookup, parseLrc }

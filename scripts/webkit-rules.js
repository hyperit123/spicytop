// Turns uBlock Origin Lite's filter lists into rules for the filtering that's built into WebKit, for the Rust app on macOS:
//   node scripts/webkit-rules.js   -> tauri/webkit/
// WebKit's engine can't load the extension itself. Its rules: https://developer.apple.com/documentation/safariservices/creating-a-content-blocker
// They only have to work on Spotify's pages, so rules for other sites are left out. There is no "replace by a harmless file": those get
// blocked, and tauri/src/page/spotify.js puts silence in place of the audio ads. The result is a converted GPL-3.0 work, see THIRD-PARTY.md.
const fs = require('fs')
const path = require('path')
const { LISTS } = require('../blocker-rules')

const dir = path.join(__dirname, '..', 'vendor', 'ublock')
const to = path.join(__dirname, '..', 'tauri', 'webkit')
const PAGES = ['open.spotify.com', 'accounts.spotify.com', 'www.spotify.com', 'spotify.com', 'com']
const TYPES = {
  script: 'script', image: 'image', stylesheet: 'style-sheet', font: 'font', media: 'media', xmlhttprequest: 'fetch',
  websocket: 'websocket', ping: 'ping', other: 'other', csp_report: 'other', sub_frame: 'document'
}
const MAX = 150000 // WebKit's limit
// WebKit gets songs as `media`, from addresses that audio ads also come from. Chromium gets them through `fetch`, and the lists count on that.
const SONGS = ['https://audio-fa.scdn.co/audio/abc?1=2', 'https://audio-fa-tls13.spotifycdn.com/audio/abc?1=2', 'https://audio-ak-spotify-com.akamaized.net/audio/abc']
const START = '^[a-z]+://([^/?#]*\\.)?'
const SEPARATOR = '[^a-zA-Z0-9_.%-]'
const escape = s => s.replace(/[.+?${}()|[\]\\*^]/g, '\\$&')

// "||ads.com^*/banner|", see blocker-rules.js. WebKit knows no "a or b", so a separator at the end is "nothing, or one and then anything".
function fromFilter(f) {
  let start = '', end = ''
  if (f.startsWith('||')) { start = START; f = f.slice(2) } else if (f.startsWith('|')) { start = '^'; f = f.slice(1) }
  if (f.endsWith('|')) { end = '$'; f = f.slice(0, -1) } else if (f.endsWith('^')) { end = `(${SEPARATOR}.*)?$`; f = f.slice(0, -1) }
  const middle = f.split('*').map(p => p.split('^').map(escape).join(SEPARATOR)).join('.*').replace(/^(\.\*)+/, start ? '.*' : '')
  return start + middle + end || '.*'
}
// Only what WebKit's small regex language has: no "a|b", {2,3}, \b or look-ahead
function fromRegex(r) {
  r = r.replace(/\\\//g, '/').replace(/\\d/g, '[0-9]').replace(/\(\?:/g, '(').replace(/(\[[^\]]*\]|\\.|[^)\\])\{(\d)\}/g, (_, x, n) => x.repeat(n))
  return /[|{}]|\\[a-z]|\(\?|\[[^\]]*\[/i.test(r) ? null : r
}

const rules = []
const left = {}
const audio = new Map() // file of silence -> addresses that Spotify's audio ads come from
const skip = why => { left[why] = (left[why] || 0) + 1 }
for (const list of LISTS) {
  for (const kind of ['main', 'regex']) {
    const file = path.join(dir, 'rulesets', kind, `${list}.json`)
    if (kind === 'regex' && !fs.existsSync(file)) continue
    for (const { action, condition: c, priority = 1 } of JSON.parse(fs.readFileSync(file, 'utf8'))) {
      const allow = action.type === 'allow'
      if (!allow && action.type !== 'block' && !action.redirect?.extensionPath) continue
      const from = c.initiatorDomains || c.topDomains
      const notFrom = c.excludedInitiatorDomains || c.excludedTopDomains
      if (c.responseHeaders || (from && !from.some(d => PAGES.includes(d))) || notFrom?.some(d => PAGES.includes(d))) continue
      if (c.excludedRequestDomains && !allow) { skip('all but some hosts'); continue }
      if (c.requestMethods && !allow) { skip('only for some methods'); continue }
      const trigger = {}
      if (c.isUrlFilterCaseSensitive) trigger['url-filter-is-case-sensitive'] = true
      if (c.domainType) trigger['load-type'] = [c.domainType === 'thirdParty' ? 'third-party' : 'first-party']
      const types = c.resourceTypes || (c.excludedResourceTypes && Object.keys(TYPES).filter(t => !c.excludedResourceTypes.includes(t)))
      if (types) {
        const known = [...new Set(types.map(t => TYPES[t]).filter(Boolean))]
        if (!known.length) continue // only whole pages or plugins
        trigger['resource-type'] = known
      }
      const filters = []
      if (!c.urlFilter && !c.regexFilter) for (const d of c.requestDomains || []) filters.push(`${START}${escape(d)}[/:]`)
      else {
        const f = c.urlFilter ? fromFilter(c.urlFilter) : fromRegex(c.regexFilter)
        if (f === null) { skip(`regex${allow ? ' (exception!)' : ''}`); continue }
        if (!c.requestDomains) filters.push(f)
        else if (f.startsWith('^')) { skip(`host and start${allow ? ' (exception!)' : ''}`); continue }
        else for (const d of c.requestDomains) filters.push(`${START}${escape(d)}[/:].*${f}`)
      }
      if (!allow && String(trigger['resource-type']) === 'media') {
        const only = filters.filter(f => !SONGS.some(url => new RegExp(f, 'i').test(url)))
        if (only.length < filters.length) skip('audio ads from where songs come from')
        filters.splice(0, filters.length, ...only)
      }
      const silence = action.redirect?.extensionPath.split('/').pop()
      if (from && types?.includes('media') && /^noop-.*\.(mp4|mp3)$/.test(silence)) audio.set(silence, [...(audio.get(silence) || []), ...filters])
      for (const f of filters) if (/^[\x20-\x7e]+$/.test(f)) rules.push({ priority, allow, rule: { trigger: { 'url-filter': f, ...trigger }, action: { type: allow ? 'ignore-previous-rules' : 'block' } } })
    }
  }
}
// The last one that fits wins there, so the most important ones go last
rules.sort((a, b) => a.priority - b.priority || a.allow - b.allow)
const seen = new Set()
const out = rules.map(r => JSON.stringify(r.rule)).filter(r => !seen.has(r) && seen.add(r))
// Whole pages always open: logging in goes through other sites
out.push(JSON.stringify({ trigger: { 'url-filter': '.*', 'resource-type': ['document'], 'load-context': ['top-frame'] }, action: { type: 'ignore-previous-rules' } }))
// Whatever Spotify needs has to get through. The last rule that fits decides.
const { through } = require('./test-blocker')
const party = url => (/(^|\.)spotify\.com$/.test(new URL(url).hostname) ? 'first-party' : 'third-party')
const fits = ({ trigger: t }, type, url) => (!t['resource-type'] || t['resource-type'].includes(type)) && (!t['load-type'] || t['load-type'].includes(party(url))) &&
  new RegExp(t['url-filter'], t['url-filter-is-case-sensitive'] ? '' : 'i').test(url)
const needed = [...through.map(([type, url]) => [TYPES[type], url]), ...SONGS.map(url => ['media', url])].filter(([type]) => type)
const lost = needed.filter(([type, url]) => rules.findLast(r => fits(r.rule, type, url))?.allow === false)
if (lost.length) throw new Error(`Blocked, but Spotify needs it: ${lost.map(l => l.join(' ')).join(', ')}`)
if (out.length > MAX) throw new Error(`${out.length} rules, and WebKit takes ${MAX}`)
if (audio.size !== 1) throw new Error(`One file of silence expected for audio ads: ${[...audio.keys()]}`)
const [[silence, ads]] = audio
fs.mkdirSync(to, { recursive: true })
fs.writeFileSync(path.join(to, 'rules.json'), `[${out.join(',\n')}]`)
fs.writeFileSync(path.join(to, 'audio-ads.json'), JSON.stringify({ ads, silence: fs.readFileSync(path.join(dir, 'web_accessible_resources', silence), 'base64') }))
for (const f of ['LICENSE.txt', 'SOURCE.txt']) fs.copyFileSync(path.join(dir, f), path.join(to, f))
console.log(`${out.length} rules for WebKit, ${ads.length} addresses of audio ads; left out:`, left)

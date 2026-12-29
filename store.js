// Theme/snippet store backend. Catalog is the Spicetify Marketplace's:
//  - themes: GitHub repos with topic `spicetify-themes` + their manifest.json
//  - snippets: resources/snippets.json in spicetify/marketplace
// Runs in the main process. Everything fetched is treated as untrusted data.
const { app, net } = require('electron')
const fs = require('fs')
const path = require('path')
const { palette } = require('./theme-bridge')

const UA = 'spicytop'
const RAW = 'https://raw.githubusercontent.com'
const MARKETPLACE = 'spicetify/marketplace'
const SNIPPETS_URL = `${RAW}/${MARKETPLACE}/main/resources/snippets.json`
const BLACKLIST_URL = `${RAW}/${MARKETPLACE}/main/resources/blacklist.json`
const PER_PAGE = 30
const MAX_BYTES = 2 * 1024 * 1024
const FETCH_HOSTS = new Set(['raw.githubusercontent.com', 'cdn.jsdelivr.net'])
const NAME_RE = /^[\w.-]+$/
const MAP_URL = `${RAW}/spicetify/cli/main/css-map.json`

const storeDir = () => path.join(app.getPath('userData'), 'store')
const file = n => path.join(storeDir(), n)

// ---------- state (userData/store/state.json) ----------
function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(file('state.json'), 'utf8'))
    return { theme: s.theme || null, snippets: s.snippets || {}, custom: s.custom || {}, extensions: s.extensions || {} }
  } catch {
    return { theme: null, snippets: {}, custom: {}, extensions: {} }
  }
}
function writeState(s) {
  fs.mkdirSync(storeDir(), { recursive: true })
  fs.writeFileSync(file('state.json'), JSON.stringify(s, null, 2))
}
function state() {
  const s = readState()
  return {
    theme: s.theme,
    colors: activePalette(), // so the store matches the theme
    snippets: Object.keys(s.snippets),
    custom: Object.entries(s.custom).map(([id, c]) => ({ id, title: c.title, code: c.code, enabled: !!c.enabled })),
    extensions: Object.values(s.extensions).map(e => ({ id: e.id, name: e.name, enabled: !!e.enabled }))
  }
}

// ---------- network ----------
// Loopback / LAN / link-local / IPv6 literals / *.local etc.
function isPrivateHost(h) {
  h = h.toLowerCase()
  if (h.startsWith('[') || h.includes(':')) return true
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  return !h.includes('.') || /\.(localhost|local|internal|lan|home|home\.arpa|corp|intranet)$/.test(h)
}

// `anyHost`: some authors keep their theme's CSS on their own site and point to it from the manifest. Any public https host
// is fine for that, without redirects.
async function text(url, { github = false, anyHost = false, max = MAX_BYTES } = {}) {
  const u = new URL(url)
  const listed = FETCH_HOSTS.has(u.host) || (github && u.host === 'api.github.com')
  const ok = u.protocol === 'https:' && (listed || (anyHost && !u.port && !isPrivateHost(u.hostname)))
  if (!ok) throw new Error(`Blocked host: ${u.host}`)
  const res = await net.fetch(url, {
    headers: { 'User-Agent': UA, Accept: github ? 'application/vnd.github+json' : '*/*' },
    redirect: listed ? 'follow' : 'error',
    signal: AbortSignal.timeout(15000)
  })
  if (!res.ok) {
    const limited = (res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0'
    throw new Error(limited ? 'GitHub rate limit hit (10 searches/min). Wait a minute and retry.' : `HTTP ${res.status} for ${u.pathname}`)
  }
  const t = await res.text()
  if (t.length > max) throw new Error('File too large')
  return t
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length)
  let i = 0
  const worker = async () => {
    while (i < items.length) {
      const k = i++
      out[k] = await fn(items[k]).catch(() => null)
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

// Preview images: only hosts the store window's CSP allows
function safeImg(url) {
  try {
    const u = new URL(url)
    const h = u.hostname
    const ok = u.protocol === 'https:' && (h === 'github.com' || h === 'cdn.jsdelivr.net' || h.endsWith('.githubusercontent.com'))
    return ok ? u.href : ''
  } catch {
    return ''
  }
}

// ---------- blacklist (same patterns the Marketplace uses) ----------
let blacklist = null
async function getBlacklist() {
  if (blacklist) return blacklist
  try {
    const j = JSON.parse(await text(BLACKLIST_URL))
    blacklist = (j.repos || []).filter(r => typeof r === 'string' && !r.startsWith('//'))
  } catch {
    blacklist = []
  }
  return blacklist
}
function isBlacklisted(url, list) {
  const u = url.toLowerCase()
  return list.some(p => {
    p = p.toLowerCase()
    if (!p.includes('*')) return u === p
    return new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+') + '$').test(u)
  })
}

// ---------- themes ----------
const themeIndex = new Map() // id -> item incl. download urls (never sent to the renderer)

// A catalog repo's manifest.json entries, each with a function turning its relative paths into raw URLs.
// `want(m)` says which entries count (themes need `usercss`, extensions need `main`).
async function repoEntries(repo, want) {
  const [user, name] = String(repo.full_name).split('/')
  const branch = String(repo.default_branch || '')
  if (!NAME_RE.test(user) || !NAME_RE.test(name) || !/^[\w./-]+$/.test(branch) || branch.includes('..')) return []
  let manifests
  try {
    manifests = JSON.parse(await text(`${RAW}/${user}/${name}/${branch}/manifest.json`))
  } catch {
    return []
  }
  if (!Array.isArray(manifests)) manifests = [manifests]
  const out = []
  for (const m of manifests) {
    if (!m || typeof m.name !== 'string' || !m.name.trim() || typeof m.description !== 'string' || !m.description.trim() || !want(m)) continue
    const b = typeof m.branch === 'string' && /^[\w./-]+$/.test(m.branch) && !m.branch.includes('..') ? m.branch : branch
    const abs = rel => (/^https:\/\//i.test(rel) ? rel : `${RAW}/${user}/${name}/${b}/${String(rel).replace(/^\.?\//, '')}`)
    const authors = Array.isArray(m.authors) ? m.authors.map(a => a && a.name).filter(a => typeof a === 'string' && a) : []
    const base = {
      name: m.name.trim(),
      description: m.description.trim(),
      authors: authors.length ? authors : [user],
      user,
      repo: name,
      stars: repo.stargazers_count | 0,
      preview: typeof m.preview === 'string' && m.preview ? safeImg(abs(m.preview)) : ''
    }
    out.push({ m, abs, base })
  }
  return out
}

async function searchRepos(topic, page) {
  page = Math.max(1, page | 0)
  const bl = await getBlacklist()
  const q = encodeURIComponent(`topic:${topic}`)
  const res = JSON.parse(await text(`https://api.github.com/search/repositories?q=${q}&per_page=${PER_PAGE}&sort=stars&order=desc&page=${page}`, { github: true }))
  return {
    repos: (res.items || []).filter(r => !r.archived && !isBlacklisted(r.html_url, bl)),
    next: page * PER_PAGE < res.total_count ? page + 1 : null
  }
}

async function repoThemes(repo) {
  const items = []
  for (const { m, abs, base } of await repoEntries(repo, m => typeof m.usercss === 'string' && m.usercss.trim())) {
    const include = (Array.isArray(m.include) ? m.include : []).filter(u => typeof u === 'string' && u.trim())
    const item = { ...base, id: `${base.user}/${base.repo}/${m.usercss}`, scripts: include.length }
    themeIndex.set(item.id, { ...item, cssUrl: abs(m.usercss), scriptUrls: include.map(abs), schemesUrl: typeof m.schemes === 'string' && m.schemes ? abs(m.schemes) : null })
    items.push(item)
  }
  return items
}

async function fetchThemes(page = 1) {
  const { repos, next } = await searchRepos('spicetify-themes', page)
  const lists = await mapLimit(repos, 6, repoThemes)
  return { items: lists.flat().filter(Boolean), next }
}

// color.ini -> { scheme: { key: 'hex' } }
function parseIni(data) {
  const out = {}
  let section = null
  for (const line of data.split(/[\r\n]+/)) {
    if (/^\s*;/.test(line)) continue
    const sec = line.match(/^\s*\[\s*([^\]]*?)\s*\]\s*$/)
    if (sec) { section = sec[1]; out[section] = {}; continue }
    const kv = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/)
    if (kv && section && !line.includes('xrdb')) out[section][kv[1]] = kv[2].split(';')[0].trim()
  }
  return out
}

function toCdn(u) {
  const m = u.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/)
  return m ? `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}` : u
}
// Make relative url()/@import paths absolute (served from jsDelivr so types are right)
function absolutizeUrls(css, base) {
  const fix = p => {
    p = p.trim()
    if (!p || /^(data:|https?:|#|\/\/)/i.test(p)) return null
    try { return toCdn(new URL(p, base).href) } catch { return null }
  }
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, p) => { const r = fix(p); return r ? `url("${r}")` : m })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, p) => { const r = fix(p); return r ? `@import "${r}"` : m })
}

// Some themes are one line that loads the real CSS from elsewhere (Hazy). It has to be adapted to the web player like any other CSS
// (spicetify-css.js), so fetch it here: when a theme is installed, and again once a day, because their authors count on that.
const importsOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])\s*;/gi)]
  .map(m => m[1] || m[2]).filter(u => /^https:\/\/[^?#]+\.css$/i.test(u))
async function fetchImports(css) {
  const old = readImports()
  const files = {}
  const queue = importsOf(css)
  while (queue.length && Object.keys(files).length < 20) {
    const url = queue.shift()
    if (Object.hasOwn(files, url)) continue
    const got = await text(url, { anyHost: true }).then(t => absolutizeUrls(t, url), () => old[url]) // offline: keep the last one
    if (got == null) continue
    files[url] = got
    queue.push(...importsOf(got))
  }
  return files
}
function readImports() {
  try { return JSON.parse(fs.readFileSync(file('theme-imports.json'), 'utf8')) } catch { return {} }
}
// Is there anything new?
async function refreshImports() {
  const css = activeCss().theme
  const f = file('theme-imports.json')
  const have = Object.keys(readImports()).length > 0 // none when that failed the last time
  if (!css || !importsOf(css).length || (have && Date.now() - fs.statSync(f).mtimeMs < 24 * 60 * 60 * 1000)) return false
  const files = await fetchImports(css)
  if (activeCss().theme !== css) return false // another theme meanwhile
  const before = JSON.stringify(readImports()), now = JSON.stringify(files)
  if (Object.keys(files).length) fs.writeFileSync(f, now)
  return now !== before
}

async function installTheme(id, scheme) {
  const item = themeIndex.get(String(id))
  if (!item) throw new Error('Theme not in the current list. Reload the store and try again.')
  let schemes = {}
  if (item.schemesUrl) {
    try { schemes = parseIni(await text(item.schemesUrl, { anyHost: true })) } catch { /* theme without usable schemes */ }
  }
  const names = Object.keys(schemes)
  const css = await text(item.cssUrl, { anyHost: true }).then(t => absolutizeUrls(t, item.cssUrl), e => {
    if (names.length && /^HTTP 404/.test(e.message)) return '' // only colours, like Spicetify's own "Default"
    throw e
  })
  const chosen = scheme && schemes[scheme] ? scheme : names[0] || null
  const imports = await fetchImports(css)
  fs.mkdirSync(storeDir(), { recursive: true })
  fs.writeFileSync(file('theme.css'), css)
  fs.writeFileSync(file('theme-imports.json'), JSON.stringify(imports))
  fs.writeFileSync(file('schemes.json'), JSON.stringify(schemes))
  const s = readState()
  dropThemeScripts()
  s.theme = { id: item.id, name: item.name, user: item.user, repo: item.repo, scheme: chosen, schemes: names, scripts: item.scriptUrls, scriptsOn: false }
  writeState(s)
  return state()
}

function removeTheme() {
  const s = readState()
  s.theme = null
  writeState(s)
  for (const f of ['theme.css', 'theme-imports.json', 'schemes.json']) fs.rmSync(file(f), { force: true })
  dropThemeScripts()
  return state()
}

// Many themes come with JavaScript of their own. Like an extension it can do anything in the Spotify session, so it stays off,
// and isn't even downloaded, until the user switches it on for that theme.
const scriptFile = i => file(`theme-script-${i}.js`)
function dropThemeScripts() {
  for (let i = 0; fs.existsSync(scriptFile(i)); i++) fs.rmSync(scriptFile(i))
}
async function setThemeScripts(on) {
  const { theme } = readState()
  if (!theme || !(theme.scripts || []).length) throw new Error('This theme has no scripts')
  if (on) {
    const code = await Promise.all(theme.scripts.map(u => text(u, { anyHost: true, max: MAX_EXT })))
    dropThemeScripts()
    code.forEach((c, i) => fs.writeFileSync(scriptFile(i), c))
  } else dropThemeScripts()
  const s = readState()
  if (s.theme?.id !== theme.id) throw new Error('The theme changed meanwhile')
  s.theme.scriptsOn = on
  writeState(s)
  return state()
}
function activeThemeScripts() {
  const { theme } = readState()
  if (!theme?.scriptsOn) return []
  return (theme.scripts || []).flatMap((u, i) => {
    try { return [{ id: `theme:${theme.id}#${i}`, name: `${theme.name} (theme script)`, code: fs.readFileSync(scriptFile(i), 'utf8') }] } catch { return [] }
  })
}

// ---------- Spicetify's class names (see spicetify-css.js) ----------
// Spotify renames its classes now and then and Spicetify's list follows, so look for a new one once a day
function classMap() {
  const bundled = JSON.parse(fs.readFileSync(path.join(__dirname, 'vendor', 'css-map.json'), 'utf8'))
  try { return { ...bundled, ...JSON.parse(fs.readFileSync(file('css-map.json'), 'utf8')) } } catch { return bundled }
}
async function refreshClassMap() {
  const f = file('css-map.json')
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 24 * 60 * 60 * 1000) return false
  const t = await text(MAP_URL)
  if (Object.keys(JSON.parse(t)).length < 1000) return false
  fs.mkdirSync(storeDir(), { recursive: true })
  fs.writeFileSync(f, t)
  return true
}

function setScheme(name) {
  const s = readState()
  if (!s.theme || !s.theme.schemes.includes(name)) throw new Error('Unknown scheme')
  s.theme.scheme = name
  writeState(s)
  return state()
}

function repoUrl(id) {
  const item = themeIndex.get(String(id)) || extIndex.get(String(id))
  if (!item) throw new Error('Unknown item')
  return `https://github.com/${item.user}/${item.repo}`
}

// ---------- snippets ----------
let snippetCache = null // { at, byId }
async function fetchSnippets() {
  if (!snippetCache || Date.now() - snippetCache.at > 10 * 60 * 1000) {
    const list = JSON.parse(await text(SNIPPETS_URL))
    const byId = new Map()
    for (const s of Array.isArray(list) ? list : []) {
      if (!s || typeof s.title !== 'string' || typeof s.code !== 'string') continue
      const id = s.title.trim().replace(/\s+/g, '-')
      const prev = typeof s.preview === 'string' && s.preview ? (/^https:\/\//i.test(s.preview) ? s.preview : `${RAW}/${MARKETPLACE}/main/${s.preview.replace(/^\.?\//, '')}`) : ''
      byId.set(id, { id, title: s.title.trim(), description: typeof s.description === 'string' ? s.description : '', code: s.code, preview: safeImg(prev) })
    }
    snippetCache = { at: Date.now(), byId }
  }
  return [...snippetCache.byId.values()]
}

async function setSnippet(id, on) {
  id = String(id)
  const s = readState()
  if (on) {
    await fetchSnippets()
    const sn = snippetCache.byId.get(id)
    if (!sn) throw new Error('Snippet not found')
    s.snippets[id] = { title: sn.title, code: sn.code }
  } else {
    delete s.snippets[id]
  }
  writeState(s)
  return state()
}

// ---------- extensions (Spicetify JS) ----------
// Code is downloaded once at install and then runs inside the Spotify page with the Spicetify API.
// That is full access to the Spotify session: only the user's explicit install ever puts anything here.
const extIndex = new Map() // id -> item incl. download url (never sent to the renderer)
const MAX_EXT = 8 * 1024 * 1024
const extFile = id => `ext-${id.replace(/[^\w.-]+/g, '_')}.js`

async function repoExtensions(repo) {
  const items = []
  for (const { m, abs, base } of await repoEntries(repo, m => typeof m.main === 'string' && m.main.trim() && typeof m.usercss !== 'string')) {
    const item = { ...base, id: `${base.user}/${base.repo}/${m.main}` }
    extIndex.set(item.id, { ...item, mainUrl: abs(m.main) })
    items.push(item)
  }
  return items
}

async function fetchExtensions(page = 1) {
  const { repos, next } = await searchRepos('spicetify-extensions', page)
  const lists = await mapLimit(repos, 6, repoExtensions)
  return { items: lists.flat().filter(Boolean), next }
}

async function installExtension(id) {
  const item = extIndex.get(String(id))
  if (!item) throw new Error('Extension not in the current list. Reload the store and try again.')
  const code = await text(item.mainUrl, { max: MAX_EXT })
  fs.mkdirSync(storeDir(), { recursive: true })
  fs.writeFileSync(file(extFile(item.id)), code)
  const s = readState()
  s.extensions[item.id] = { id: item.id, name: item.name, user: item.user, repo: item.repo, enabled: true }
  writeState(s)
  return state()
}

function removeExtension(id) {
  const s = readState()
  if (Object.hasOwn(s.extensions, id)) {
    delete s.extensions[id]
    fs.rmSync(file(extFile(id)), { force: true })
    writeState(s)
  }
  return state()
}

function setExtension(id, on) {
  const s = readState()
  if (!Object.hasOwn(s.extensions, id)) throw new Error('Extension not found')
  s.extensions[id].enabled = !!on
  writeState(s)
  return state()
}

const hasEnabledExtensions = () => { const s = readState(); return !!s.theme?.scriptsOn || Object.values(s.extensions).some(e => e.enabled) }

// Enabled extensions with their cached code, for the Spotify page; the theme's own scripts come first
function activeExtensions() {
  const out = activeThemeScripts()
  for (const e of Object.values(readState().extensions)) {
    if (!e.enabled) continue
    try { out.push({ id: e.id, name: e.name, code: fs.readFileSync(file(extFile(e.id)), 'utf8') }) } catch { /* file gone: skip */ }
  }
  return out
}

// ---------- your own snippets ----------
const MAX_CUSTOM = 200 * 1024

// Create (no id) or update (id) a snippet. New ones start switched on.
function saveCustom({ id, title, code } = {}) {
  title = String(title == null ? '' : title).trim().slice(0, 80) || 'Untitled'
  code = String(code == null ? '' : code)
  if (code.length > MAX_CUSTOM) throw new Error('Snippet too large (200 KB max)')
  const s = readState()
  if (id) {
    if (!Object.hasOwn(s.custom, id)) throw new Error('Snippet not found')
    s.custom[id] = { ...s.custom[id], title, code }
  } else {
    id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    s.custom[id] = { title, code, enabled: true }
  }
  writeState(s)
  return state()
}

function setCustomEnabled(id, on) {
  const s = readState()
  if (!Object.hasOwn(s.custom, id)) throw new Error('Snippet not found')
  s.custom[id].enabled = !!on
  writeState(s)
  return state()
}

function deleteCustom(id) {
  const s = readState()
  if (Object.hasOwn(s.custom, id)) delete s.custom[id]
  writeState(s)
  return state()
}

// ---------- what main.js injects ----------
function activeScheme() {
  const s = readState()
  if (!s.theme) return null
  try { return JSON.parse(fs.readFileSync(file('schemes.json'), 'utf8'))[s.theme.scheme] || null } catch { return null }
}
const activePalette = () => palette(activeScheme())

// The input for page-css.js
function activeCss() {
  const s = readState()
  let theme = null
  if (s.theme) {
    try { theme = fs.readFileSync(file('theme.css'), 'utf8') } catch (e) { console.error('store theme unreadable:', e.message) }
  }
  return { scheme: activeScheme(), theme, imports: theme ? readImports() : {}, snippets: [...Object.values(s.snippets), ...Object.values(s.custom).filter(c => c.enabled)] }
}

module.exports = {
  isPrivateHost, classMap, refreshClassMap, refreshImports, setThemeScripts,
  state, fetchThemes, fetchSnippets, installTheme, removeTheme, setScheme, setSnippet, repoUrl, activeCss, activePalette,
  saveCustom, setCustomEnabled, deleteCustom,
  fetchExtensions, installExtension, removeExtension, setExtension, activeExtensions, hasEnabledExtensions
}

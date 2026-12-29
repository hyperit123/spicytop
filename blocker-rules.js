// Decides what uBlock Origin Lite's filter lists say about a request. No Electron in here: scripts/test-blocker.js runs it with Node.
// The lists are rule files for Chrome's declarativeNetRequest; this does the parts of it that they use for a web page:
// https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
const fs = require('fs')
const path = require('path')

// The ones uBlock Origin Lite switches on by itself
const LISTS = ['ublock-filters', 'easylist', 'easyprivacy', 'pgl', 'ublock-badware', 'urlhaus-full']

// a.b.com -> a.b.com, b.com, com: a rule for a domain also covers everything below it
function parents(host) {
  const out = [host]
  for (let i = host.indexOf('.'); i >= 0; i = host.indexOf('.', i + 1)) out.push(host.slice(i + 1))
  return out
}
const within = (domains, list) => list.some(d => domains.has(d))

const escape = s => s.replace(/[.+?${}()|[\]\\/]/g, '\\$&')
// "||ads.com^*/banner|": || = start of a (sub)domain, | = start or end of the address, ^ = separator, * = anything
function toRegex(filter) {
  let start = '', end = ''
  if (filter.startsWith('||')) { start = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^/?#]*\\.)?'; filter = filter.slice(2) }
  else if (filter.startsWith('|')) { start = '^'; filter = filter.slice(1) }
  if (filter.endsWith('|')) { end = '$'; filter = filter.slice(0, -1) }
  return start + filter.split('*').map(p => p.split('^').map(escape).join('(?:[^a-zA-Z0-9_.%-]|$)')).join('.*') + end
}

// `pages`: the hosts whose requests get checked. Rules for other sites are dropped, which leaves little to go through.
function load(dir, pages) {
  const hosts = new Set(pages.flatMap(parents))
  const byDomain = new Map() // domain -> rules that only apply there
  const rest = [] // rules that could match any address
  const add = (domain, rule) => { const l = byDomain.get(domain); if (l) l.push(rule); else byDomain.set(domain, [rule]) }

  for (const list of LISTS) {
    for (const kind of ['main', 'regex']) {
      const file = path.join(dir, 'rulesets', kind, `${list}.json`)
      if (kind === 'regex' && !fs.existsSync(file)) continue
      for (const { action, condition: c, priority = 1 } of JSON.parse(fs.readFileSync(file, 'utf8'))) {
        const empty = action.redirect?.extensionPath // a harmless stand-in for the real file
        if (!(action.type === 'block' || action.type === 'allow' || empty)) continue // headers and tracking parameters stay as they are
        if (c.responseHeaders || (c.initiatorDomains && !within(hosts, c.initiatorDomains)) || (c.topDomains && !within(hosts, c.topDomains))) continue
        const set = l => l && new Set(l)
        const rule = {
          type: action.type, empty, priority,
          from: set(c.initiatorDomains || c.topDomains), notFrom: set(c.excludedInitiatorDomains || c.excludedTopDomains),
          to: c.urlFilter || c.regexFilter ? set(c.requestDomains) : null, notTo: set(c.excludedRequestDomains),
          types: set(c.resourceTypes), notTypes: set(c.excludedResourceTypes || (c.resourceTypes ? null : ['main_frame'])),
          methods: set(c.requestMethods), party: c.domainType,
          filter: c.urlFilter, regex: c.regexFilter, exact: !!c.isUrlFilterCaseSensitive, test: null
        }
        const host = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[\^/:?|]|$)/i.exec(c.urlFilter || '')
        // "||ads.example.co" without anything behind it also matches ads.example.com
        if (host && host[0] !== c.urlFilter) add(host[1].toLowerCase(), rule)
        else if (c.requestDomains) for (const d of c.requestDomains) add(d, rule)
        else {
          if (c.urlFilter) { // a plain piece of text that has to be in there: quicker to look for than the whole filter
            const piece = c.urlFilter.split(/[|*^]+/).sort((a, b) => b.length - a.length)[0]
            rule.piece = piece.toLowerCase()
          }
          rest.push(rule)
        }
      }
    }
  }

  const matches = (r, q) => {
    if (r.types ? !r.types.has(q.type) : r.notTypes.has(q.type)) return false
    if (r.piece && !q.lower.includes(r.piece)) return false
    if (r.methods && !r.methods.has(q.method)) return false
    if (r.party && (r.party === 'thirdParty') !== q.thirdParty) return false
    if ((r.from && !within(r.from, q.from)) || (r.notFrom && within(r.notFrom, q.from))) return false
    if ((r.to && !within(r.to, q.to)) || (r.notTo && within(r.notTo, q.to))) return false
    if (!r.filter && !r.regex) return true
    r.test ||= new RegExp(r.regex || toRegex(r.filter), r.exact ? '' : 'i')
    return r.test.test(q.url)
  }
  const RANK = { allow: 2, block: 1, redirect: 0 } // between rules of the same priority

  // url: the request; from: the page it comes from; type: declarativeNetRequest's name for what it loads
  // -> null (let it through), { type: 'block' } or { type: 'redirect', empty: '/web_accessible_resources/…' }
  return function decide({ url, from, type, method = 'get' }) {
    const { hostname } = new URL(url)
    const site = h => h.split('.').slice(-2).join('.') // good enough: Spotify's own hosts all end in .com or .co
    const q = { url, lower: url.toLowerCase(), type, method: method.toLowerCase(), from: parents(from), to: parents(hostname), thirdParty: site(from) !== site(hostname) }
    let best = null
    const look = r => {
      if (best && (r.priority < best.priority || (r.priority === best.priority && RANK[r.type] <= RANK[best.type]))) return
      if (matches(r, q)) best = r
    }
    for (const d of q.to) byDomain.get(d)?.forEach(look)
    rest.forEach(look)
    return !best || best.type === 'allow' ? null : { type: best.type, empty: best.empty }
  }
}

module.exports = { LISTS, load }

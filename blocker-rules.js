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

// What spicytop's own pages are; rules for other sites are left out
const PAGES = ['open.spotify.com', 'accounts.spotify.com', 'www.spotify.com']
const FILE = 'spotify.txt'

// While installing (scripts/fetch-ublock.js): the rules that can apply to those pages, as one text. Loading the lists themselves took
// 100 MB of memory for a moment and 20 MB for good. One line per rule: " a.com b.com " (the domains it's for, or nothing), a tab, and its JSON.
function pick(dir) {
  const hosts = new Set(PAGES.flatMap(parents))
  const ours = l => l && l.filter(d => hosts.has(d))
  const lines = []
  const plain = new Map() // rules without any condition except the domain, by what they do: one line together
  for (const list of LISTS) {
    for (const kind of ['main', 'regex']) {
      const file = path.join(dir, 'rulesets', kind, `${list}.json`)
      if (kind === 'regex' && !fs.existsSync(file)) continue
      for (const { action, condition: c, priority = 1 } of JSON.parse(fs.readFileSync(file, 'utf8'))) {
        const empty = action.redirect?.extensionPath // a harmless stand-in for the real file
        if (!(action.type === 'block' || action.type === 'allow' || empty)) continue // headers and tracking parameters stay as they are
        const [from, notFrom] = [ours(c.initiatorDomains || c.topDomains), ours(c.excludedInitiatorDomains || c.excludedTopDomains)]
        if (c.responseHeaders || from?.length === 0) continue
        const rule = {
          type: action.type, empty, priority, from, notFrom: notFrom?.length ? notFrom : undefined,
          to: c.urlFilter || c.regexFilter ? c.requestDomains : undefined, notTo: c.excludedRequestDomains,
          types: c.resourceTypes, notTypes: c.excludedResourceTypes || (c.resourceTypes ? undefined : ['main_frame']),
          methods: c.requestMethods, party: c.domainType, filter: c.urlFilter, regex: c.regexFilter, exact: c.isUrlFilterCaseSensitive || undefined
        }
        const host = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[\^/:?|]|$)/i.exec(c.urlFilter || '')
        let domains = ''
        // "||ads.example.co" without anything behind it also matches ads.example.com
        if (host && host[0] !== c.urlFilter) domains = host[1].toLowerCase()
        else if (!c.urlFilter && !c.regexFilter && c.requestDomains) domains = c.requestDomains.join(' ')
        if (domains && host && c.urlFilter === `${host[0]}^`) rule.filter = undefined // the domain says it all
        const json = JSON.stringify(rule)
        if (domains && !rule.filter && !rule.regex) plain.set(json, plain.has(json) ? `${plain.get(json)} ${domains}` : domains)
        else lines.push(`${domains && ` ${domains} `}\t${json}`)
      }
    }
  }
  for (const [json, domains] of plain) lines.push(` ${[...new Set(domains.split(' '))].join(' ')} \t${json}`)
  fs.writeFileSync(path.join(dir, FILE), `\n${lines.join('\n')}\n`)
}

function load(dir) {
  const text = fs.readFileSync(path.join(dir, FILE), 'latin1') // one byte per letter; there's nothing but ASCII in it
  const parse = json => {
    const rule = JSON.parse(json)
    for (const k of ['from', 'notFrom', 'to', 'notTo', 'types', 'notTypes', 'methods']) if (rule[k]) rule[k] = new Set(rule[k])
    if (rule.filter) rule.piece = rule.filter.split(/[|*^]+/).sort((a, b) => b.length - a.length)[0].toLowerCase() // quicker to look for than the whole filter
    return rule
  }
  const rest = [] // rules that could match any address
  for (let i = text.indexOf('\n\t'); i >= 0; i = text.indexOf('\n\t', i + 1)) rest.push(parse(text.slice(i + 2, text.indexOf('\n', i + 1))))

  // The rules for a host. A page only talks to a few dozen, so look them up when they come by.
  const known = new Map()
  function rulesFor(host) {
    let rules = known.get(host)
    if (rules) return rules
    rules = []
    for (const domain of parents(host)) {
      const word = ` ${domain} `
      for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
        const tab = text.indexOf('\t', i)
        rules.push(parse(text.slice(tab + 1, text.indexOf('\n', tab))))
      }
    }
    if (known.size > 500) known.clear()
    known.set(host, rules)
    return rules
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
    rulesFor(hostname).forEach(look)
    rest.forEach(look)
    return !best || best.type === 'allow' ? null : { type: best.type, empty: best.empty }
  }
}

module.exports = { LISTS, pick, load }

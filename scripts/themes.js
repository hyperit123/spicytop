// Installs the store's most popular themes and every snippet, one after the other, and checks that the app stays usable.
// Part of the smoke test when SPICYTOP_THEMES is set:
//   SPICYTOP_THEMES=1 npm run smoke -- [path to app]
// The catalog changes by itself, and some themes only work with their own script (off here, like after a normal install),
// so single broken ones are listed and only a bad overall result fails.

const sleep = ms => new Promise(r => setTimeout(r, ms))

// Runs in the Spotify page: how many of the item's CSS rules match something, and what's missing or out of place
const inspect = `(() => {
  const strip = s => s.replace(/::[\\w-]+(\\([^)]*\\))?/g, '').replace(/:(hover|focus|active|focus-within|focus-visible|before|after|visited|disabled|enabled|checked|link)\\b/g, '').replace(/(^|[\\s>+~,(])(?=$|[\\s>+~,)])/g, '$1*')
  let rules = 0, hits = 0
  const walk = list => {
    for (const r of list) {
      if (r instanceof CSSStyleRule) {
        rules++
        try { if (document.querySelector(strip(r.selectorText))) hits++ } catch { /* not a selector querySelector takes */ }
      } else if (r.cssRules && !(r instanceof CSSKeyframesRule)) walk(r.cssRules)
    }
  }
  const last = (window.__spicytopSheets || []).at(-1)
  if (last) walk(last.cssRules)

  const bad = []
  const see = (name, sel) => {
    const el = document.querySelector(sel)
    const r = el?.getBoundingClientRect()
    if (!r) return bad.push('no ' + name)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    if (r.width < 6 || r.height < 6 || getComputedStyle(el).visibility === 'hidden') return bad.push(name + ' hidden')
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return bad.push(name + ' off-screen')
    const top = document.elementFromPoint(x, y)
    if (top && !el.contains(top) && !top.contains(el)) bad.push(name + ' covered')
  }
  const main = document.querySelector('#main-view')?.getBoundingClientRect()
  if (!main || main.width < 380 || main.height < 280) bad.push('page area ' + (main ? Math.round(main.width) + 'x' + Math.round(main.height) : 'gone'))
  see('home button', '[data-testid="home-button"]')
  see('search', '[data-testid="search-input"]')
  see('store button', '[aria-label="spicytop store"]')
  // Room for window buttons that this window doesn't have: an empty strip above the top bar, or a box in the corner
  const bar = document.querySelector('#global-nav-bar')
  const at = bar?.getBoundingClientRect()
  if (at && at.width > innerWidth * 0.8 && at.y > 24) bad.push('empty strip of ' + Math.round(at.y) + ' px on top')
  for (const el of [document.body, bar].filter(Boolean)) {
    for (const p of ['::before', '::after']) {
      const s = getComputedStyle(el, p)
      if (s.content !== 'none' && s.position === 'absolute' && parseFloat(s.width) > 100 && parseFloat(s.width) < 200 && parseFloat(s.right) < 5) bad.push('box for window buttons')
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 5) bad.push('wider than the window')
  return { rules, hits, bad }
})()`

module.exports = async function testThemes({ view, page, check }) {
  const call = async expr => {
    const r = await view.run(`(async () => window.spictfy.${expr})()`)
    if (!r.ok) throw new Error(r.error)
    return r.data
  }
  // Nobody sees the web player logged out any more, and its Premium, Support, Download and Sign up buttons take the room that
  // the search box has with an account. Measure the bar as it is with one: a bell and a picture.
  await page.run(`document.head.insertAdjacentHTML('beforeend', '<style>#global-nav-bar button[data-encore-id="buttonTertiary"]:not([data-testid]), #global-nav-bar [data-testid="signup-button"] { display: none !important } #global-nav-bar [data-testid="login-button"] { width: 88px; padding: 0; overflow: hidden }</style>')`)
  // Themes leave the most room for window buttons on Windows, so that's what the page says it is
  await page.run(`document.documentElement.classList.remove('spotify__os--is-linux'); document.documentElement.classList.add('spotify__os--is-windows'); document.body.classList.add('windows')`)
  const list = [['none', async () => {}]]
  for (let next = 1, pages = 0; next && pages < 3; pages++) {
    const r = await call(`themes(${next})`)
    for (const t of r.items) list.push([t.name, () => call(`installTheme(${JSON.stringify(t.id)})`), 'theme'])
    next = r.next
  }
  const snippets = await call('snippets()')
  let on = null
  for (const s of snippets) {
    list.push([s.title, async () => {
      if (on) await call(`setSnippet(${JSON.stringify(on)}, false)`)
      else await call('removeTheme()')
      on = s.id
      await call(`setSnippet(${JSON.stringify(on)}, true)`)
    }, 'snippet'])
  }

  const sum = { theme: [0, 0, 0, 0], snippet: [0, 0, 0, 0] } // tried, usable, rules, rules that match
  let normal = []
  for (const [name, apply, kind] of list) {
    let r
    try {
      await apply()
      await sleep(kind === 'snippet' ? 250 : 700)
      r = await page.run(inspect)
    } catch (e) {
      r = { rules: 0, hits: 0, bad: [e.message.split('\n')[0]] }
    }
    if (!kind) { normal = r.bad; continue } // what this page looks like without any
    const bad = r.bad.filter(b => !normal.includes(b))
    sum[kind][0]++
    if (!bad.length) sum[kind][1]++
    sum[kind][2] += r.rules
    sum[kind][3] += r.hits
    if (bad.length) console.log(`     ${kind} ${name}: ${bad.join(', ')}`)
  }
  if (on) await call(`setSnippet(${JSON.stringify(on)}, false)`)
  for (const [kind, [tried, fine, rules, hits]] of Object.entries(sum)) {
    check(`${kind}s keep the app usable`, tried > 50 && fine / tried >= 0.85, `${fine} of ${tried}, ${Math.round(100 * hits / rules)}% of their CSS rules match on this page`)
  }
}

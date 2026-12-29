// Makes CSS written for Spicetify (themes, snippets) match Spotify's web player.
// Spotify's class names are hashes. The Spicetify CLI gives the desktop app readable ones (.main-trackList-trackListRow) from a
// hash -> name map, and that's what themes use. The web player shares many of those hashes, so do it the other way round:
// turn each readable name in the CSS into every hash it stands for, plus a stable attribute where the web player's hash differs.
// Plain code without Electron or Node: ext-host.js also runs it inside the page, for scripts that look for those names.

const WORD = /^-?[A-Za-z_][\w-]*$/

// Parts the web player builds under other class names, found by what stays the same between Spotify's releases
const id = v => `[data-testid="${v}"]`
const control = name => id(`control-button-${name}`)
const on = ':is([aria-checked="true"],[aria-checked="mixed"],[aria-pressed="true"])'
const trackInfo = `${id('now-playing-widget-v2')}>${id('cover-art-container')}+div`
const panel = '#Desktop_PanelContainer_Id'
const cover = `${panel} div:has(>div>${id('cover-art-slot')})` // the block with the cover, title and artist
const extra = '[data-testid="now-playing-bar"] .main-nowPlayingBar-extraControls button'
const WEB = {
  // player bar
  'main-playPauseButton-button': control('playpause'),
  'main-skipBackButton-button': control('skip-back'),
  'main-skipForwardButton-button': control('skip-forward'),
  'main-shuffleButton-button': `${control('shuffle')},.player-controls__left button:not(${control('skip-back')},${control('seek-back-15')})`,
  'main-repeatButton-button': control('repeat'),
  'main-repeatButton-active': control('repeat') + on,
  'player-controls__buttons--new-icons': id('general-controls'),
  'main-genericButton-button': extra,
  'main-genericButton-buttonActive': extra + on,
  'main-nowPlayingBar-lyricsButton': id('lyrics-button'),
  'volume-bar__icon-button': id('volume-bar-toggle-mute-button'),
  'main-coverSlotCollapsed-container': id('cover-art-container'),
  'cover-art-image': id('cover-art-image'),
  'main-nowPlayingWidget-trackInfo': trackInfo,
  'main-trackInfo-container': trackInfo,
  'main-trackInfo-name': trackInfo + '>:first-child',
  'main-trackInfo-artists': trackInfo + '>:last-child:not(:first-child)',
  // top bar
  'main-topBar-UpgradeButton': id('upgrade-button'),
  'main-topBar-buddyFeed': id('friend-activity-button'),
  'main-avatar-avatar': `${id('user-widget-avatar')},figure:has(>div>.main-image-image)`,
  'main-avatar-image': 'figure>div>.main-image-image',
  // home
  'main-home-homeHeader': `div[style*="background-color"]:has(~${id('home-page')})`,
  'main-home-filterChipsSection': `div:has(+${id('home-page')})`,
  'main-home-filterChipsContainer': `div:has(+${id('home-page')})>.contentSpacing`,
  'main-shelf-shelf': id('component-shelf'),
  'main-shelf-header': id('rich-title-row-shelf-header'),
  'main-shelf-title': `${id('rich-title-row-shelf-header')} h2`,
  'main-shelf-seeAll': id('see-all-link'),
  'main-shelf-shelfGrid': `${id('component-shelf')} ${id('grid-container')}`,
  'search-searchCategory-carouselButton': `${id('carousel-previous-button')},${id('carousel-next-button')}`,
  'main-heroCard-card': id('top-result-card'),
  'main-trackList-playingIcon': `${id('tracklist-row')} img[src*="equaliser"]`,
  // playlist, album and artist pages
  'main-entityHeader-background': `div[style*="background-image"]:has(~* ${id('entity-header')})`,
  'main-entityHeader-backgroundColor': `${id('entity-header')}>div:first-child:empty`,
  'main-actionBarBackground-background': 'main div:empty:has(+.main-actionBar-ActionBarContainer)',
  'playlist-playlist-actionBarBackground-background': 'main div:empty:has(+.main-actionBar-ActionBarContainer)',
  'playlist-playlist-playlist': id('playlist-page'),
  'artist-artistOverview-overview': id('artist-page'),
  'x-entityImage-imageContainer': '.main-entityHeader-imageContainer>.main-entityHeader-image',
  'main-moreButton-button': id('more-button'),
  'main-addButton-button': id('add-button'),
  'main-addButton-active': id('add-button') + '[aria-checked="true"]',
  'main-playButton-primary': `${id('play-button')}>span`,
  // panels
  'main-nowPlayingView-coverArtContainer': `${panel} ${id('cover-art-slot')}`,
  'main-nowPlayingView-coverArt': `${panel} ${id('cover-drop-target')}`,
  'main-nowPlayingView-nowPlayingWidget': cover,
  'main-nowPlayingView-nowPlayingGrid': cover,
  'main-nowPlayingView-contextItemInfo': cover + '>div:last-child',
  'main-nowPlayingView-section': `${panel} section,${panel} div:has(>${id('npv-artist-bio-button')})`,
  'main-nowPlayingView-aboutArtist': id('npv-artist-bio-button'),
  'main-nowPlayingView-aboutArtistButton': id('npv-artist-bio-button'),
  'main-nowPlayingView-aboutArtistV2': id('npv-artist-bio-button'),
  'main-nowPlayingView-aboutArtistV2Button': id('npv-artist-bio-button'),
  // lyrics page; the three hashes have nothing stable to go by and need a new look when Spotify changes them
  'lyrics-lyrics-container': 'main .bm5I7yGVN8NXt6vH9eiC',
  'lyrics-lyrics-background': 'main .OaXGHrbiWJI_moHj0__w',
  'lyrics-lyricsContent-active': id('lyrics-line') + '.xp5WpqjB3u9hFHWKn2aE',
  'lyrics-lyrics-contentContainer': `main div:has(>div>${id('lyrics-line')})`,
  'lyrics-lyrics-contentWrapper': `main div:has(>${id('lyrics-line')})`,
  'lyrics-lyricsContent-lyric': id('lyrics-line'),
  'lyrics-lyricsContent-text': `${id('lyrics-line')}>*`
}

// Themes also ask which system they're on, nearly always to leave room for window buttons: Spotify's own window on Windows and macOS
// has them inside the page. spicytop has a normal title bar, like Spotify's desktop app on Linux, so that's what they get to see.
// `windows` is what the scripts of Hazy and its relatives put on the body.
const FRAME = {
  'spotify__os--is-windows': false, 'spotify__os--is-macos': false, windows: false,
  'spotify__os--is-linux': true, 'spotify__container--is-desktop': true
}

let names = new Map() // readable name -> hashes
let byHash = {}
let memo = new Map()

function use(map) {
  byHash = {}
  names = new Map()
  memo = new Map()
  for (const [hash, name] of Object.entries(map)) {
    if (!WORD.test(hash) || typeof name !== 'string' || !WORD.test(name)) continue
    byHash[hash] = name
    if (names.has(name)) names.get(name).push(hash)
    else names.set(name, [hash])
  }
}

// `:where()` counts for nothing and `:is()` takes its strongest member, so the result weighs exactly one class, like the original
function expand(cls) {
  if (memo.has(cls)) return memo.get(cls)
  let out = '.' + cls
  if (Object.hasOwn(FRAME, cls)) {
    out = FRAME[cls] ? `:is(.${cls},:where(:root))` : `.${cls}:not(*)`
    memo.set(cls, out)
    return out
  }
  const component = /^e-\d+-(.+)$/.exec(cls) // Encore's version number changes: .e-9960-button -> any version
  if (component) out = `:is(.${cls},[class$="-${component[1]}"],[class*="-${component[1]} "])`
  else {
    const name = Object.hasOwn(byHash, cls) ? byHash[cls] : cls // some themes use a hash from an older Spotify
    const all = new Set([cls, name, ...(names.get(name) || [])])
    const web = Object.hasOwn(WEB, name) ? [`:where(${selector(WEB[name])})`] : []
    if (all.size > 1 || web.length) out = `:is(${[...[...all].map(c => '.' + c), ...web].join(',')})`
  }
  memo.set(cls, out)
  return out
}

// Class names in a selector, leaving strings, [attributes], comments and escapes alone
const selector = s => s.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[[^\]]*\]|\/\*[\s\S]*?\*\/|\\.|\.(-?[A-Za-z_][\w-]*)(?![\w\\-])/g, (m, cls) => (cls ? expand(cls) : m))

// Does a selector use any readable name? (one with a hash or a class of its own doesn't)
const readable = s => (s.match(/\.-?[A-Za-z_][\w-]*/g) || []).some(c => names.has(c.slice(1)) || Object.hasOwn(WEB, c.slice(1)))

function translate(css) {
  let out = ''
  let from = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '\\') i++
    else if (c === '/' && css[i + 1] === '*') i = end(css, '*/', i + 2) + 1
    else if (c === '"' || c === "'") { for (i++; i < css.length && css[i] !== c; i++) if (css[i] === '\\') i++ }
    else if (c === '(' && /url$/i.test(css.slice(i - 3, i)) && !/^\s*["']/.test(css.slice(i + 1, i + 20))) i = end(css, ')', i) // may hold ; and {
    else if (c === '{') {
      const head = css.slice(from, i)
      const at = head.replace(/\/\*[\s\S]*?\*\//g, '').trimStart()
      out += (at[0] === '@' && !/^@scope\b/i.test(at) ? head : selector(head)) + '{'
      from = i + 1
    } else if (c === '}' || c === ';') {
      out += css.slice(from, i + 1)
      from = i + 1
    }
  }
  return out + css.slice(from)
}
const end = (s, what, at) => { const i = s.indexOf(what, at); return i < 0 ? s.length : i }

// The web player's page grid has a banner row above the top bar that the desktop app doesn't. A theme that lays the grid out
// itself doesn't name that row, and the top bar, which starts in it, ends up off the grid.
const ownGrid = css => /grid-template(-areas)?\s*:[^;}]*["'][^;}]*\bglobal-nav\b/.test(css) && !/\btop-banner\b/.test(css)
// On the desktop, the top bar lies over the page's padding at the top. Here it has a row of its own, so a theme that makes that padding
// big enough for the bar gets an empty strip above it. The page's own padding there is the gap between the panels.
const px = v => Math.max(0, ...[...v.matchAll(/([\d.]+)(px|rem)/g)].map(([, n, unit]) => n * (unit === 'rem' ? 16 : 1)))
const top = v => { // the first of a padding's values
  let depth = 0
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '(') depth++
    else if (v[i] === ')') depth--
    else if (!depth && /\s/.test(v[i])) return v.slice(0, i)
  }
  return v
}
const strip = css => [...css.matchAll(/\.Root__top-container\s*(?:,[^{}]*)?\{([^{}]*)\}/g)].some(([, body]) =>
  [...body.matchAll(/(?:^|[;\s])padding(?:-top|-block|-block-start)?\s*:([^;]*)/g)].some(([, v]) => px(top(v.trim())) >= 24))
const compat = sheets => {
  const grid = sheets.some(ownGrid)
  const css = (grid ? '#global-nav-bar{grid-area:global-nav}\n.Root__top-container>div:first-child:empty{display:none}\n' : '') +
    (!grid && sheets.some(strip) ? ':root:root:root:root .Root__top-container{padding-top:var(--panel-gap,8px)!important}\n' : '')
  return css && translate('/* spicytop: desktop layout */\n' + css)
}

// Some themes are one line that loads the real CSS from elsewhere. files: { address: CSS }, what the store has fetched of that.
// Imports of anything else (mostly fonts) move to the top, the only place where they count.
const IMPORT = /@import\s+(?:url\(\s*["']?([^"')]+)["']?\s*\)|["']([^"']+)["'])\s*;/gi
function inline(css, files = {}) {
  if (!css.includes('@import')) return css
  const rest = []
  const open = (text, inside) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(IMPORT, (all, a, b) => {
    const url = a || b
    if (Object.hasOwn(files, url)) return inside.includes(url) ? '' : `${open(files[url], [...inside, url])}\n`
    rest.push(all)
    return ''
  })
  const out = open(css, [])
  return rest.join('\n') + out
}

module.exports = { translate, selector, readable, use, compat, inline }
